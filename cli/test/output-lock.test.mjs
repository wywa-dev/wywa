import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { localOwner } from "../lib/output-owner.js";

const moduleUrl = new URL("../lib/output-lock.js", import.meta.url).href;
const ownerUrl = new URL("../lib/output-owner.js", import.meta.url).href;

function lockPath(t) {
  const folder = mkdtempSync(join(tmpdir(), "wywo-lock-test-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return join(folder, ".wywo-lock");
}

function runLock(lock, beforeImport = "", afterLock = "", debug = "") {
  return spawnSync(process.execPath, ["--input-type=module", "-e", `
    ${beforeImport}
    const { lockOutput } = await import(${JSON.stringify(moduleUrl)});
    const lock = process.argv[1];
    await lockOutput(lock);
    ${afterLock}
  `, lock], { encoding: "utf8", timeout: 5000, killSignal: "SIGKILL", env: { ...process.env, NODE_DEBUG: debug } });
}

test("an output lock with a 250-character hostname is removed on exit", (t) => {
  const lock = lockPath(t);
  const r = runLock(lock, `
    import os from "node:os";
    import { syncBuiltinESMExports } from "node:module";
    os.hostname = () => "h".repeat(250);
    syncBuiltinESMExports();
  `);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readdirSync(join(lock, "..")), []);
  const next = runLock(lock);
  assert.equal(next.status, 0, next.stderr);
});

const failedProbe = `
  import cp from "node:child_process";
  import fs from "node:fs/promises";
  import { syncBuiltinESMExports } from "node:module";
  const unavailable = () => { throw Object.assign(new Error("synthetic unavailable probe"), { code: "EACCES" }); };
  cp.spawn = unavailable;
  const read = fs.readlink;
  fs.readlink = (file, ...args) => file === "/proc/self/ns/pid" ? unavailable() : read(file, ...args);
  syncBuiltinESMExports();
`;

function windowsProbe(firmware, bootId, secondsSinceBoot, { trace = "", hangingProbe } = {}) {
  return `
    import cp from "node:child_process";
    import os from "node:os";
    import { EventEmitter } from "node:events";
    import { PassThrough } from "node:stream";
    import { appendFileSync } from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    cp.spawn = (file, args) => {
      const value = args.at(-1);
      const trace = ${JSON.stringify(trace)};
      if (trace) appendFileSync(trace, value + "\\n");
      const probe = file.endsWith("powershell.exe") ? "firmware" : value;
      const output = probe === "MachineGuid"
        ? "MachineGuid    REG_SZ    11111111-1111-4111-8111-111111111111"
        : probe === "BootId" ? "BootId    REG_DWORD    " + ${JSON.stringify(bootId)}
        : probe === "firmware" ? ${JSON.stringify(firmware)} : undefined;
      if (output === undefined) throw new Error("unexpected process: " + file);
      if (!output) throw Object.assign(new Error("synthetic firmware timeout"), { code: "ETIMEDOUT" });
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(), stderr: new PassThrough(),
        kill: () => child.emit("exit", null, "SIGKILL"), unref() {},
      });
      if (probe !== ${JSON.stringify(hangingProbe)}) queueMicrotask(() => {
        child.stdout.end(output);
        child.stderr.end();
        child.emit("close", 0);
      });
      return child;
    };
    os.uptime = () => ${secondsSinceBoot};
    syncBuiltinESMExports();
    Object.defineProperty(process, "platform", { value: "win32" });
  `;
}

test("output lock reclaim decisions", async (t) => {
  const dead = spawnSync(process.execPath, ["-e", ""], { timeout: 5000 });
  assert.equal(dead.status, 0);
  const now = Date.now();
  const old = now - (6 * 60 + 1) * 60_000;
  const live = process.pid;
  const local = await localOwner();
  const { host, machine, namespace } = local;
  const runId = "11111111-1111-4111-8111-111111111111";
  const firmware = "22222222-2222-4222-8222-222222222222";
  const clone = "33333333-3333-4333-8333-333333333333";
  const windows = (probe) => {
    const r = runLock(lockPath(t), probe, `
      const { localOwner } = await import(${JSON.stringify(ownerUrl)});
      console.log(JSON.stringify(await localOwner()));
    `);
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const beforeBoot = { ...windows(windowsProbe(firmware, "0x20", 3600)), runId };
  const registryOnly = { ...windows(windowsProbe("", "0x20", 3600)), runId };
  const olderThanTwoBeats = now - 7 * 60_000;
  const canProveUnixReboot = process.platform !== "win32" && machine && (!namespace || namespace === "4026531836");

  const cases = [
    ["crash before identity", { host, runId }, dead.pid, "", "after MAX_AGE"],
    ["container restart", { ...local, namespace: "4026999999", runId }, dead.pid, "", "after MAX_AGE"],
    ["same host, different machine", { host, machine: "other-machine", boot: "other-boot", runId }, dead.pid, "", "after MAX_AGE"],
    ["different host", { host: "another-device", machine: "other-machine", boot: "other-boot", runId }, dead.pid, "", "after MAX_AGE"],
    ["Windows matching firmware on the same boot with clock drift", beforeBoot, dead.pid, windowsProbe(firmware, "0x20", 3596), "immediate"],
    ["Windows earlier boot with firmware", beforeBoot, live, windowsProbe(firmware, "0x21", 60), "immediate", olderThanTwoBeats],
    ["Windows earlier boot waits for two missed heartbeats", beforeBoot, live, windowsProbe(firmware, "0x21", 60), "after two missed heartbeats", now - 2 * 60_000, olderThanTwoBeats],
    ["Windows reboot with registry only", registryOnly, dead.pid, windowsProbe("", "0x21", 60), "after MAX_AGE"],
    ["Windows clone with a fresh heartbeat and current firmware timeout", beforeBoot, dead.pid, windowsProbe("", "0x20", 3300), "after two missed heartbeats", now, olderThanTwoBeats],
    ["Windows clone with a fresh heartbeat and missing recorded firmware", registryOnly, dead.pid, windowsProbe(clone, "0x20", 3600), "after two missed heartbeats", now, olderThanTwoBeats],
    ["Windows registry-only boot counter matches but boot times differ", registryOnly, dead.pid, windowsProbe("", "0x20", 60), "after MAX_AGE"],
    ["Windows clone with a different firmware UUID", beforeBoot, dead.pid, windowsProbe(clone, "0x20", 3600), "after MAX_AGE"],
    ["Windows clock step forward with a live run", beforeBoot, live, windowsProbe(firmware, "0x20", 60), "after MAX_AGE", now - 2 * 60_000],
    ["Windows registry probe killed with pipes still open", beforeBoot, dead.pid, windowsProbe(firmware, "0x20", 3600, { hangingProbe: "MachineGuid" }), "after MAX_AGE"],
    ["Windows firmware probe killed with pipes still open", beforeBoot, dead.pid, windowsProbe(firmware, "0x20", 3600, { hangingProbe: "firmware" }), "after MAX_AGE"],
    ["unknown local identity, record with machine", { host, machine: "made-up", boot: "made-up", runId }, dead.pid, failedProbe, "after MAX_AGE"],
    ["legacy record without run ID and dead PID", { host }, dead.pid, failedProbe, "after MAX_AGE"],
    ["legacy record without run ID and live PID", { host }, live, failedProbe, "after MAX_AGE"],
    ["identity-less record with a reused own PID", { host, runId }, "self", failedProbe, "after two missed heartbeats", now, olderThanTwoBeats],
    ["same machine and boot, dead PID", { ...local, runId }, dead.pid, "", "immediate"],
    ["same machine and boot, live PID", { ...local, runId }, live, "", "after MAX_AGE"],
  ];
  if (canProveUnixReboot) {
    const tenMinutesSinceBoot = `
      import os from "node:os";
      import { syncBuiltinESMExports } from "node:module";
      os.uptime = () => 600;
      syncBuiltinESMExports();
    `;
    const otherBoot = { ...local, runId, boot: "another-boot" };
    cases.push(
      ["Unix clone with a fresh heartbeat", otherBoot, live, tenMinutesSinceBoot, "after MAX_AGE"],
      ["Unix earlier boot on this machine", otherBoot, live, tenMinutesSinceBoot, "immediate", now - 12 * 60_000],
    );
  }
  let childTimedOut = false;
  for (const [name, identity, pid, probe, expected, firstBeat = now, retryBeat = old] of cases) {
    await t.test(`${name}: ${expected}`, (t) => {
      const lock = lockPath(t);
      mkdirSync(lock);
      const owner = join(lock, "owner.json");
      const data = JSON.stringify({ ...identity, pid: pid === "self" ? dead.pid : pid, startedAt: old });
      const attempt = (heartbeat, accepted) => {
        writeFileSync(owner, data);
        utimesSync(owner, new Date(heartbeat), new Date(heartbeat));
        const inject = pid === "self" ? `
          import { readFileSync, writeFileSync, utimesSync } from "node:fs";
          const file = process.argv[1] + "/owner.json";
          writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), pid: process.pid }));
          const heartbeat = new Date(${heartbeat});
          utimesSync(file, heartbeat, heartbeat);
        ` : "";
        const result = runLock(lock, probe + inject, `
          import assert from "node:assert/strict";
          await assert.rejects(lockOutput(lock), (e) => e.exitCode === 4 && e.code === "output_locked");
        `, probe === failedProbe ? "wywo" : "");
        childTimedOut = result.error?.code === "ETIMEDOUT";
        assert.equal(result.error, undefined, `${name}: ${result.error?.message}`);
        if (!accepted) assert.match(result.stderr, /(?:output folder is locked|another wywa run)/);
        assert.equal(result.status, accepted ? 0 : 1, result.stderr);
        assert.equal(existsSync(lock), !accepted);
        if (!accepted && pid !== "self") assert.equal(readFileSync(owner, "utf8"), data);
      };
      attempt(firstBeat, expected === "immediate");
      if (expected !== "immediate") attempt(retryBeat, true);
    });
    if (childTimedOut) break;
  }
});

test("an expired Windows lock is reclaimed before the firmware probe", (t) => {
  const lock = lockPath(t);
  const trace = join(lock, "..", "probes");
  mkdirSync(lock);
  const owner = join(lock, "owner.json");
  const old = Date.now() - 7 * 60 * 60_000;
  writeFileSync(owner, JSON.stringify({
    host: hostname(), pid: process.pid, startedAt: old, runId: "11111111-1111-4111-8111-111111111111",
    machine: "old machine", boot: "0x20", firmware: "old firmware",
  }));
  utimesSync(owner, new Date(old), new Date(old));
  const result = runLock(lock, windowsProbe("", "0x21", 60, { trace }), `
    import { existsSync, readFileSync } from "node:fs";
    import assert from "node:assert/strict";
    const trace = ${JSON.stringify(trace)};
    assert.doesNotMatch(existsSync(trace) ? readFileSync(trace, "utf8") : "", /Get-CimInstance/);
  `);
  assert.equal(result.status, 0, result.stderr);
});

test("the heartbeat refreshes the same lock after a reclaimer moves it", (t) => {
  const lock = lockPath(t);
  const r = runLock(lock, `
    import assert from "node:assert/strict";
    import { readFileSync, renameSync, statSync, utimesSync } from "node:fs";
    import { join } from "node:path";
    let tick;
    const interval = globalThis.setInterval;
    globalThis.setInterval = (callback, ms) => {
      assert.ok(ms > 0 && ms <= 5 * 60_000);
      tick = callback;
      return interval(callback, ms);
    };
  `, `
    const retired = lock + ".retired-11111111-1111-4111-8111-111111111111";
    const file = join(retired, "owner.json");
    renameSync(lock, retired);
    const old = new Date(Date.now() - 7 * 60 * 60_000);
    utimesSync(file, old, old);
    const record = readFileSync(file, "utf8");
    tick();
    assert.ok(statSync(file).mtimeMs > old.getTime());
    assert.equal(readFileSync(file, "utf8"), record);
  `);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readdirSync(join(lock, "..")), []);
});
