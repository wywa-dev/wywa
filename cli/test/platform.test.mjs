import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import { once } from "node:events";
import fs, { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { PLATFORM, SUPPORTED } from "../lib/bins.js";
import { lockOutput } from "../lib/output-lock.js";
import { localOwner } from "../lib/output-owner.js";
import { writePage } from "../lib/page.js";
import { clearShareFiles, dropRenderTemps, renderer, shareFiles } from "../lib/render.js";

const cli = join(dirname(fileURLToPath(import.meta.url)), "..");

/** wywo.js run as if on `platform`-`arch`, with an empty home, stdin empty and stdout a pipe. */
function asIf(platform, arch) {
  const home = mkdtempSync(join(tmpdir(), "wywo-platform-"));
  const pretend = `Object.defineProperty(process,"platform",{value:${JSON.stringify(platform)}});Object.defineProperty(process,"arch",{value:${JSON.stringify(arch)}});`;
  try {
    return spawnSync(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(pretend)}`, join(cli, "bin", "wywo.js"), "--no-open"], {
      encoding: "utf8",
      input: "",
      env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: "", CODEX_HOME: "", T3CODE_HOME: "" },
      timeout: 30_000,
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test("a platform with no binaries gets one line naming it and where wywo runs, and exit 1", () => {
  for (const [platform, arch, name] of [
    ["freebsd", "x64", "FreeBSD x64"],
    ["win32", "arm64", "Windows arm64"],
    ["linux", "riscv64", "Linux riscv64"],
  ]) {
    const r = asIf(platform, arch);
    assert.equal(r.status, 1, `${name}: ${r.stderr}`);
    assert.equal(r.stdout, "");
    assert.equal(r.stderr, `wywa: while you were away doesn't run on ${name} yet. It runs on macOS (arm64, x64), Linux (x64, arm64) and Windows (x64).\n`);
  }
});

test("a platform wywa runs on, whose binary package npm left out, is told which package is missing", (t) => {
  const missing = SUPPORTED.find((p) => p !== PLATFORM && !existsSync(join(cli, "vendor", p)));
  if (!missing) return t.skip("every platform's binaries are in cli/vendor");
  const [platform, arch] = missing.split("-");
  const r = asIf(platform, arch);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, new RegExp(`^wywa: the binaries for \\S+ ${arch} are missing: npm left out wywa-${missing}, an optional dependency\\. `));
  assert.equal(r.stderr.split("\n").filter(Boolean).length, 1);
});

const template = '<script id="recap" type="application/json">null</script>';
const busy = Object.assign(new Error("file held open"), { code: "EBUSY" });

function makePageFile() {
  const dir = mkdtempSync(join(tmpdir(), "wywo-held-"));
  const file = join(dir, "story.html");
  writeFileSync(file, template);
  return file;
}

function pageFile(t) {
  const file = makePageFile();
  t.after(() => rmSync(dirname(file), { recursive: true, force: true }));
  return file;
}

function mockWindowsFs(t, methods) {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  for (const [name, impl] of Object.entries(methods)) t.mock.method(fs, name, impl);
  t.mock.method(Atomics, "wait", () => "timed-out");
  Object.defineProperty(process, "platform", { value: "win32" });
  syncBuiltinESMExports();
  t.after(() => {
    Object.defineProperty(process, "platform", platform);
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
}

test("Windows lock publication retries a transient sharing violation", async (t) => {
  const lock = join(dirname(pageFile(t)), ".wywo-lock");
  const rename = fs.renameSync;
  let attempts = 0;
  mockWindowsFs(t, {
    renameSync(from, to) {
      if (to === lock && ++attempts === 1) throw busy;
      return rename(from, to);
    },
  });
  await lockOutput(lock);
  assert.equal(attempts, 2);
  assert.equal(JSON.parse(readFileSync(join(lock, "owner.json"), "utf8")).pid, process.pid);
});

test("Windows lock publication stops retrying when another owner appears", async (t) => {
  const lock = join(dirname(pageFile(t)), ".wywo-lock");
  const record = JSON.stringify({ pid: process.pid, startedAt: Date.now() });
  let attempts = 0;
  mockWindowsFs(t, {
    renameSync() {
      attempts++;
      mkdirSync(lock);
      writeFileSync(join(lock, "owner.json"), record);
      throw busy;
    },
  });
  await assert.rejects(lockOutput(lock), /output folder is locked/);
  assert.equal(attempts, 1);
  assert.equal(readFileSync(join(lock, "owner.json"), "utf8"), record);
});

test("the Windows page writer retries an in-place write while renames stay blocked", (t) => {
  const file = pageFile(t);
  const open = fs.openSync;
  let opens = 0;
  mockWindowsFs(t, {
    renameSync() { throw busy; },
    openSync(path, ...args) {
      if (path === file && ++opens === 1) throw busy;
      return open(path, ...args);
    },
  });
  writePage(template, { recap: { schema: 1 } }, file);
  assert.equal(opens, 2);
  assert.match(readFileSync(file, "utf8"), /"schema":1/);
  assert.deepEqual(fs.readdirSync(dirname(file)), ["story.html"]);
});

test("the Windows page writer stops after 101 rename attempts if both operations stay locked", (t) => {
  const file = pageFile(t);
  const open = fs.openSync;
  let renames = 0;
  let opens = 0;
  mockWindowsFs(t, {
    renameSync() {
      assert.ok(++renames <= 101, "continued beyond the retry limit");
      throw busy;
    },
    openSync(path, ...args) {
      if (path === file) {
        opens++;
        throw busy;
      }
      return open(path, ...args);
    },
  });
  assert.throws(() => writePage(template, { recap: { schema: 1 } }, file), (e) => e === busy);
  assert.equal(renames, 101);
  assert.equal(opens, 51);
  assert.equal(readFileSync(file, "utf8"), template);
});

test("a transient lock on the staged Windows page is retried after the in-place write", (t) => {
  const file = pageFile(t);
  const remove = fs.rmSync;
  let attempts = 0;
  mockWindowsFs(t, {
    renameSync() { throw busy; },
    rmSync(path, options) {
      if (path.startsWith(`${file}.`) && ++attempts === 1) throw busy;
      return remove(path, options);
    },
  });
  writePage(template, { recap: { schema: 1 } }, file);
  assert.match(readFileSync(file, "utf8"), /"schema":1/);
  assert.deepEqual(fs.readdirSync(dirname(file)), ["story.html"]);
});

test("a permanent lock on staging cannot fail a published page or reuse its staging path", (t) => {
  const file = pageFile(t);
  const remove = fs.rmSync;
  const staged = new Set();
  mockWindowsFs(t, {
    renameSync(path) {
      staged.add(path);
      throw busy;
    },
    rmSync(path, options) {
      if (path.startsWith(`${file}.`)) throw busy;
      return remove(path, options);
    },
  });
  writePage(template, { recap: { schema: 1 } }, file);
  writePage(template, { recap: { schema: 2 } }, file);
  assert.match(readFileSync(file, "utf8"), /"schema":2/);
  assert.equal(staged.size, 2);
  const [first, second] = staged;
  assert.match(readFileSync(first, "utf8"), /"schema":1/);
  assert.match(readFileSync(second, "utf8"), /"schema":2/);
});

test("a cleanup failure preserves the error that blocked publication", (t) => {
  const file = pageFile(t);
  const remove = fs.rmSync;
  const denied = Object.assign(new Error("could not publish"), { code: "EIO" });
  mockWindowsFs(t, {
    renameSync() { throw denied; },
    rmSync(path, options) {
      if (path.startsWith(`${file}.`)) throw busy;
      return remove(path, options);
    },
  });
  assert.throws(() => writePage(template, { recap: { schema: 1 } }, file), (e) => e === denied);
});

test("on POSIX a staged story page has mode 0600", { skip: process.platform === "win32" && "uses POSIX modes" }, (t) => {
  const file = pageFile(t);
  const rename = fs.renameSync;
  const observed = [];
  t.mock.method(fs, "renameSync", (from, to) => {
    if (to === file) observed.push(lstatSync(from).mode & 0o777);
    return rename(from, to);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  writePage(template, { recap: { schema: 1 } }, file);
  assert.deepEqual(observed, [0o600]);
});

test("a page temp symlink is never written through or removed", { skip: process.platform === "win32" && "uses a symlink" }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), "wywo-page-temp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "story.html");
  const userFile = join(dir, "notes.txt");
  const uuid = "0b4dee54-a5fc-4406-b702-f7f80c005793";
  const tmp = `${file}.${uuid}.tmp`;
  t.mock.method(crypto, "randomUUID", () => uuid);
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  writeFileSync(userFile, "synthetic notes");
  symlinkSync(userFile, tmp);
  const template = '<script id="recap" type="application/json">null</script>';
  assert.throws(() => writePage(template, { recap: {} }, file), { code: "EEXIST" });
  assert.equal(readFileSync(userFile, "utf8"), "synthetic notes");
  assert.ok(lstatSync(tmp).isSymbolicLink());
  assert.ok(!existsSync(file));
});

test("Windows page replacement refuses an in-place write through a symlink", { skip: process.platform === "win32" && "uses a symlink" }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), "wywo-page-target-"));
  const file = join(dir, "story.html");
  const userFile = join(dir, "notes.txt");
  writeFileSync(userFile, "synthetic notes");
  symlinkSync(userFile, file);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mockWindowsFs(t, { renameSync() { throw busy; } });

  const template = '<script id="recap" type="application/json">null</script>';
  assert.throws(() => writePage(template, { recap: {} }, file), /regular file/);
  assert.equal(readFileSync(userFile, "utf8"), "synthetic notes");
  assert.ok(lstatSync(file).isSymbolicLink());
});

test("media cleanup retries Windows sharing violations and tolerates a temp folder held after rendering", { skip: process.platform === "win32" && "uses a script for the renderer" }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "wywo-held-media-"));
  const files = shareFiles(dir, 2026);
  const clip = files.clips[0];
  let tmp;
  writeFileSync(clip.path, "old clip");
  writeFileSync(join(dir, "wywo-render"), `#!/usr/bin/env node
require("node:fs").writeFileSync(process.argv[process.argv.indexOf("--out") + 1], "new clip")
`, { mode: 0o700 });
  const render = renderer(dir);
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  const busy = (code) => Object.assign(new Error("file held open"), { code });
  const { renameSync, rmSync: remove } = fs;
  let removalHeld = true;
  let promotionHeld = true;
  let tempHeld = true;
  let directoryNotEmpty = true;
  t.mock.method(fs, "rmSync", (path, ...args) => {
    if (path === clip.path && removalHeld) {
      removalHeld = false;
      throw busy("EPERM");
    }
    if (path === tmp && tempHeld) throw busy("EACCES");
    if (path !== tmp && fs.existsSync(path) && fs.lstatSync(path).isDirectory() && directoryNotEmpty) {
      directoryNotEmpty = false;
      throw busy("ENOTEMPTY");
    }
    return remove(path, ...args);
  });
  t.mock.method(fs, "renameSync", (from, to) => {
    if (to === clip.path && promotionHeld) {
      tmp = dirname(from);
      promotionHeld = false;
      throw busy("EBUSY");
    }
    return renameSync(from, to);
  });
  t.mock.method(Atomics, "wait", () => "timed-out");
  Object.defineProperty(process, "platform", { value: "win32" });
  syncBuiltinESMExports();
  t.after(() => {
    Object.defineProperty(process, "platform", platform);
    t.mock.restoreAll();
    syncBuiltinESMExports();
    dropRenderTemps(files);
    rmSync(dir, { recursive: true, force: true });
  });

  await clearShareFiles(dir, files);
  assert.ok(!existsSync(clip.path));
  await render.clip(join(dir, "recap.json"), null, clip);
  assert.equal(readFileSync(clip.path, "utf8"), "new clip");
  assert.ok(existsSync(tmp), "the simulated lock still holds the temp folder");
  await render.clip(join(dir, "recap.json"), null, files.clips[1]);
  assert.equal(readFileSync(files.clips[1].path, "utf8"), "new clip");
  assert.equal(directoryNotEmpty, false);
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name.startsWith(".clip-")), [basename(tmp)]);
  tempHeld = false;
  dropRenderTemps(files);
  assert.ok(!existsSync(tmp));
});

test("rendering and cleanup leave a user-owned staging path alone", { skip: process.platform === "win32" && "uses a symlink and a script for the renderer" }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "wywo-staging-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = shareFiles(dir, 2026);
  const clip = files.clips[0];
  const userDir = join(dir, "user");
  const staging = join(dir, `.clip-${process.pid}`);
  mkdirSync(userDir);
  symlinkSync(userDir, staging);
  writeFileSync(join(userDir, "notes.txt"), "personal notes");
  writeFileSync(join(dir, "wywo-render"), `#!/usr/bin/env node
require("node:fs").writeFileSync(process.argv[process.argv.indexOf("--out") + 1], "synthetic clip")
`, { mode: 0o700 });
  await renderer(dir).clip(join(dir, "recap.json"), null, clip);
  assert.equal(readFileSync(clip.path, "utf8"), "synthetic clip");
  dropRenderTemps(files);
  assert.ok(lstatSync(staging).isSymbolicLink());
  assert.deepEqual(fs.readdirSync(userDir), ["notes.txt"]);
});

const windowsOnly = { skip: process.platform !== "win32" && "Windows only", timeout: 15_000 };

test("Windows identifies this machine and boot for output recovery", windowsOnly, async (t) => {
  const { machine, firmware, boot } = await localOwner();
  assert.ok(machine, "Windows provides MachineGuid");
  assert.match(boot ?? "", /^0x[0-9a-f]+$/i, "Windows provides the BootId counter");
  // Hosted runners do not always expose a firmware UUID; output-owner.js then uses MachineGuid and BootId,
  // and output-lock.test.mjs covers both shapes with a stubbed probe.
  t.diagnostic(firmware ? "Firmware UUID and MachineGuid" : "MachineGuid only");
});

async function holdPage(t, share) {
  const file = makePageFile();
  const hold = `$f = [IO.File]::Open('${file.replaceAll("'", "''")}', 'Open', 'Read', '${share}'); [Console]::Out.WriteLine('held'); [Console]::Out.Flush(); $null = [Console]::In.ReadLine(); $f.Close()`;
  const holder = spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", hold], { stdio: ["pipe", "pipe", "inherit"] });
  const exited = once(holder, "exit");
  const output = createInterface({ input: holder.stdout });
  const release = async () => {
    if (!holder.stdin.writableEnded) holder.stdin.end("\n");
    const [code] = await exited;
    assert.equal(code, 0);
  };
  t.after(async () => {
    try { await release(); }
    finally { rmSync(dirname(file), { recursive: true, force: true }); }
  });
  const [ready] = await Promise.race([once(output, "line"), exited]);
  assert.equal(ready, "held");
  return { file, holder, release };
}

test("on Windows the page is written in place while a program holds it open as Chrome does, sharing writes but not deletes", windowsOnly, async (t) => {
  const { file, holder } = await holdPage(t, "ReadWrite");
  writePage(template, { recap: { schema: 1 } }, file);
  assert.match(readFileSync(file, "utf8"), /"schema":1/);
  assert.equal(holder.exitCode, null, "written while the file was still held");
});

test("on Windows the page is written once a program lets go of its FileShare.Read lock", windowsOnly, async (t) => {
  const { file, release } = await holdPage(t, "Read");
  const unlocked = new Int32Array(new SharedArrayBuffer(4));
  const writer = new Worker(`
    const { parentPort, workerData } = require("node:worker_threads");
    const { syncBuiltinESMExports } = require("node:module");
    const fs = require("node:fs");
    const open = fs.openSync;
    const { file, template, unlocked, page } = workerData;
    fs.openSync = (path, ...args) => {
      try {
        return open(path, ...args);
      } catch (e) {
        if (path !== file || !["EPERM", "EACCES", "EBUSY"].includes(e.code)) throw e;
        parentPort.postMessage("blocked");
        if (Atomics.wait(unlocked, 0, 0, 10_000) === "timed-out") throw new Error("holder did not release the file");
        throw e;
      }
    };
    syncBuiltinESMExports();
    import(page).then(({ writePage }) => writePage(template, { recap: { schema: 1 } }, file));
  `, {
    eval: true,
    workerData: { file, template, unlocked, page: new URL("../lib/page.js", import.meta.url).href },
  });
  t.after(() => writer.terminate());
  const exited = once(writer, "exit");
  const [blocked] = await Promise.race([once(writer, "message"), exited]);
  assert.equal(blocked, "blocked");
  await release();
  Atomics.store(unlocked, 0, 1);
  Atomics.notify(unlocked, 0);
  assert.deepEqual(await exited, [0]);
  assert.match(readFileSync(file, "utf8"), /"schema":1/);
});
