import { spawn, spawnSync } from "node:child_process";
import { fstatSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { isatty } from "node:tty";

/** Parses `/proc/<pid>/stat` safely even when comm contains spaces or parentheses. */
export function parseLinuxProcStat(text) {
  const open = text.indexOf("(");
  const close = text.lastIndexOf(")");
  if (open < 0 || close <= open) return null;
  const comm = text.slice(open + 1, close);
  const fields = text.slice(close + 2).trim().split(/\s+/);
  const ppid = Number(fields[1]);
  if (!Number.isInteger(ppid) || ppid < 0) return null;
  return { comm, ppid };
}

/** True when a process name identifies an OpenSSH daemon or per-session worker (`sshd` or `sshd-session`). */
export function isSshdComm(comm) {
  if (!comm) return false;
  const trimmed = String(comm).trim().split(/\s+/)[0].replace(/^-/, "");
  const base = basename(trimmed).replace(/:.*$/, "");
  return /^sshd(?:-session)?$/i.test(base);
}

function readParentProcess(pid, platform) {
  if (platform === "linux") {
    try {
      return parseLinuxProcStat(readFileSync(`/proc/${pid}/stat`, "utf8"));
    } catch {
      return null;
    }
  }
  const r = spawnSync("ps", ["-o", "ppid=,comm=", "-p", String(pid)], {
    encoding: "utf8",
    timeout: 500,
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (r.status !== 0 || !r.stdout) return null;
  const line = r.stdout.trim();
  const m = line.match(/^(\d+)\s+(.+)$/);
  if (!m) return null;
  return { ppid: Number(m[1]), comm: m[2].trim() };
}

/** Walks up the process tree once to find the nearest `sshd` / `sshd-session` ancestor, or `null` if none. */
export function findSshdAncestor({
  startPid = process.ppid,
  platform = process.platform,
  readParent = (pid) => readParentProcess(pid, platform),
} = {}) {
  if (platform === "win32" || !Number.isInteger(startPid) || startPid <= 1) return null;
  const seen = new Set();
  let pid = startPid;
  for (let depth = 0; depth < 32 && pid > 1 && !seen.has(pid); depth++) {
    seen.add(pid);
    const info = readParent(pid);
    if (!info) return null;
    if (isSshdComm(info.comm)) return pid;
    pid = info.ppid;
  }
  return null;
}

/** True when `fd` is still attached to a pipe, socket, or terminal rather than redirected to a file or `/dev/null`. */
export function isStreamFd(fd) {
  try {
    const st = fstatSync(fd);
    return st.isFIFO() || st.isSocket() || isatty(fd);
  } catch {
    return false;
  }
}

/** Stoppers of every running FIFO watcher, so `stopLinuxFifoWatches` can end them on any way out. */
const fifoWatches = new Set();

/** Stops every running FIFO watcher. Safe to call from a `process.on("exit")` hook. */
export function stopLinuxFifoWatches() {
  for (const stop of [...fifoWatches]) stop();
}

/**
 * On Linux, a zero-byte write to a closed FIFO returns 0 instead of EPIPE.
 * Starts one idle `select.poll()` watcher on the given FIFO fds and invokes `onClosed` on POLLERR/POLLHUP.
 *
 * The watcher holds the write end of each watched pipe, and sshd waits for every writer to close before the client's
 * `ssh` command returns, so it must never outlive this process. It gets the watched fds as extra descriptors (3, 4, …),
 * never as its own stdout or stderr, and a stdin pipe from this process: when this process ends in any way, SIGKILL
 * included, that pipe closes and the watcher exits.
 */
export function startLinuxFifoWatch(fds, onClosed) {
  if (process.platform !== "linux") return () => {};
  const fifoFds = fds.filter((fd) => {
    try {
      return fstatSync(fd).isFIFO();
    } catch {
      return false;
    }
  });
  if (!fifoFds.length) return () => {};

  const watched = fifoFds.map((_, i) => 3 + i);
  const py = [
    "import select, sys",
    `fds = ${JSON.stringify(watched)}`,
    "p = select.poll()",
    "p.register(0, select.POLLIN | select.POLLHUP)",
    "for fd in fds: p.register(fd, 0)",
    "while True:",
    "    for fd, flag in p.poll():",
    "        if fd == 0: sys.exit(1)",
    "        if flag & (select.POLLERR | select.POLLHUP): sys.exit(0)",
  ].join("\n");

  let child;
  try {
    child = spawn("python3", ["-c", py], { stdio: ["pipe", "ignore", "ignore", ...fifoFds], windowsHide: true });
  } catch {
    return () => {};
  }
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    fifoWatches.delete(stop);
    try { child.kill("SIGTERM"); } catch {}
    try { child.stdin?.destroy(); } catch {}
  };
  fifoWatches.add(stop);
  child.unref();
  child.stdin?.on("error", () => {});
  child.stdin?.unref?.();
  child.on("error", () => fifoWatches.delete(stop));
  child.on("exit", (code) => {
    fifoWatches.delete(stop);
    if (!stopped && code === 0) onClosed();
  });
  return stop;
}
