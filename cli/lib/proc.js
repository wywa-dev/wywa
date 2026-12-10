import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { constants as osConstants, setPriority } from "node:os";
import { delimiter, join } from "node:path";

const children = new Map();
let interrupted = false;
const INTERRUPT_GRACE_MS = 1750;
const KILL_GRACE_MS = 250;
const EXIT_GRACE_MS = 25;

/** Runs a command to completion and keeps the tail of its stderr. `background` lowers its priority so the browser keeps the CPU. */
export function run(cmd, args, { background = false, stdout = "ignore", input, cwd, env, signal, timeout = 0, maxOutput = Infinity, processGroup = false } = {}) {
  return new Promise((resolve) => {
    if (interrupted || signal?.aborted) return resolve({ code: -1, err: "", out: "" });
    let child;
    try {
      child = spawn(cmd, args, {
        stdio: [input === undefined ? "ignore" : "pipe", stdout, "pipe"],
        cwd, env, windowsHide: true, detached: processGroup && process.platform !== "win32",
      });
    } catch (e) {
      return resolve({ code: -1, err: e.message, out: "" });
    }
    let exited;
    let exitGrace;
    let forced = false;
    let settled = false;
    const settleAfterExit = () => {
      if (forced && exited && !settled && !exitGrace) {
        exitGrace = setTimeout(() => finish(...exited), EXIT_GRACE_MS);
      }
    };
    const closePipes = () => {
      child.stdin?.destroy();
      child.stdout?.destroy();
      child.stderr?.destroy();
    };
    const group = processGroup && child.pid ? childGroup(child, () => {
      forced = true;
      closePipes();
      settleAfterExit();
    }) : null;
    children.set(child, { group });
    const stop = () => {
      if (settled) return;
      if (group) {
        if (!interrupted) group.stop();
        return;
      }
      // A descendant can keep the pipes open after the probe process dies.
      forced = true;
      try { child.kill("SIGKILL"); } catch {}
      closePipes();
      child.unref();
      finish(-1);
    };
    const release = () => {
      clearTimeout(timer);
      clearTimeout(exitGrace);
      signal?.removeEventListener("abort", stop);
      group?.close();
      children.delete(child);
    };
    const timer = timeout ? setTimeout(stop, timeout) : null;
    signal?.addEventListener("abort", stop, { once: true });
    if (input !== undefined) {
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    }
    if (background && child.pid) {
      try {
        setPriority(child.pid, 15);
      } catch {}
    }
    let err = "";
    let out = "";
    child.stderr.on("data", (d) => (err = (err + d).slice(-4000)));
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (d) => {
      out += d;
      if (out.length > maxOutput) {
        out = "";
        stop();
      }
    });
    const finish = (code, exitSignal) => {
      if (settled) return;
      settled = true;
      release();
      resolve({ code: forced ? -1 : code ?? (exitSignal ? 128 : -1), err, out });
    };
    child.on("error", (e) => {
      err = e.message;
      finish(-1);
    });
    child.on("exit", (code, exitSignal) => {
      exited = [code, exitSignal];
      settleAfterExit();
    });
    child.on("close", finish);
  });
}

/** Runs a command on this terminal, as the clip player does, keeping its stderr aside. Resolves with its exit code and stderr. */
export function runHere(cmd, args, { timeoutMs = 0 } = {}) {
  return new Promise((resolve) => {
    if (interrupted) return resolve({ code: -1, err: "" });
    const child = spawn(cmd, args, { stdio: ["inherit", "inherit", "pipe"] });
    children.set(child, { onTerminal: true });
    let err = "";
    let settled = false;
    let killTimer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      children.delete(child);
      resolve(result);
    };
    const timer = timeoutMs > 0
      ? setTimeout(() => {
          try { child.kill("SIGTERM"); } catch {}
          killTimer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 200);
          finish({ code: -1, err: "timed out", timedOut: true });
        }, timeoutMs)
      : null;
    child.stderr.on("data", (d) => (err = (err + d).slice(-2000)));
    child.on("error", (e) => finish({ code: -1, err: e.message }));
    child.on("close", (code, signal) => finish({ code: code ?? (signal ? 128 + osConstants.signals[signal] : -1), err }));
  });
}

export function isInterrupted() {
  return interrupted;
}

export function trackChild(child, opts = {}) {
  children.set(child, opts);
  return () => children.delete(child);
}

export function killAll() {
  for (const [child, { group }] of children) {
    if (group) group.force();
    else child.kill();
  }
}

/** Resolves once every tracked child has exited, or after `ms`, whichever comes first. */
export function childrenExited(ms) {
  const active = [...children.keys()].filter(running);
  if (!active.length) return Promise.resolve();
  let timer;
  const all = Promise.all(active.map((child) => new Promise((resolve) => {
    if (!running(child)) return resolve();
    child.once("close", resolve);
    child.once("error", resolve);
  })));
  return Promise.race([all, new Promise((resolve) => { timer = setTimeout(resolve, ms); })]).finally(() => clearTimeout(timer));
}

export function interruptChildren() {
  interrupted = true;
  const active = [...children].filter(([child, { group }]) => group || running(child));
  const finishers = [];
  const exits = active.map(([child, { group, onTerminal }]) => new Promise((resolve) => {
    const finish = () => {
      child.off("close", finish);
      child.off("error", finish);
      resolve();
    };
    finishers.push(finish);
    child.once("close", finish);
    child.once("error", finish);
    try {
      if (group) group.stop();
      else child.kill(onTerminal ? "SIGINT" : "SIGTERM");
    } catch {
      finish();
    }
  }));
  let forced = false;
  let deadline;
  const force = () => {
    if (forced) return;
    forced = true;
    clearTimeout(deadline);
    const roots = [];
    for (const [child, { group }] of active) {
      if (!children.has(child)) continue;
      if (group) group.force();
      else if (running(child)) roots.push(child);
    }
    killTrees(roots);
    deadline = setTimeout(() => finishers.forEach((finish) => finish()), KILL_GRACE_MS);
  };
  deadline = setTimeout(force, INTERRUPT_GRACE_MS);
  const done = Promise.all(exits).then(() => {
    clearTimeout(deadline);
    return forced;
  });
  return { done, force };
}

function childGroup(child, onForce) {
  const win = process.platform === "win32";
  let timer;
  let forced = false;
  const send = (signal) => {
    try { process.kill(-child.pid, signal); } catch {}
  };
  const force = () => {
    if (forced) return;
    forced = true;
    clearTimeout(timer);
    if (win) {
      const taskkill = join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
      const result = spawnSync(taskkill, ["/PID", String(child.pid), "/T", "/F"], { timeout: 1000, windowsHide: true });
      if (result.status !== 0) child.kill("SIGKILL");
    } else send("SIGKILL");
    onForce();
  };
  return {
    force,
    stop() {
      if (forced || timer) return;
      if (win) force();
      else {
        send("SIGTERM");
        timer = setTimeout(force, KILL_GRACE_MS);
      }
    },
    close() {
      if (timer) force();
    },
  };
}

function running(child) {
  return child.pid !== undefined && child.exitCode === null && child.signalCode === null;
}

function killTrees(roots) {
  if (!roots.length) return;
  const descendants = new Map();
  if (process.platform !== "win32") {
    const ps = spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8", timeout: KILL_GRACE_MS });
    for (const row of (ps.stdout ?? "").trim().split("\n")) {
      const [pid, parent] = row.trim().split(/\s+/).map(Number);
      if (!pid) continue;
      if (!descendants.has(parent)) descendants.set(parent, []);
      descendants.get(parent).push(pid);
    }
  }
  const killBelow = (parent) => {
    for (const pid of descendants.get(parent) ?? []) {
      killBelow(pid);
      try { process.kill(pid, "SIGKILL"); } catch {}
    }
  };
  for (const child of roots) {
    killBelow(child.pid);
    try { child.kill("SIGKILL"); } catch {}
  }
}

/** Starts a browser, file manager or similar. True once it exits cleanly, or is still running after a few seconds. */
export function launch(cmd, args) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { stdio: "ignore", detached: true, windowsHide: true });
    } catch {
      return resolve(false);
    }
    const timer = setTimeout(() => {
      child.unref();
      resolve(true);
    }, 3000);
    child.on("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}

export function which(cmd, path = process.env.PATH ?? "") {
  const win = process.platform === "win32";
  const exts = win ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of path.split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = join(dir, cmd + ext);
      try {
        accessSync(p, constants.X_OK);
        if (statSync(p).isFile()) return p;
      } catch {}
    }
  }
  return null;
}
