import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, get } from "node:http";
import { hostname, networkInterfaces, tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { startLocal } from "../../share-link/hosts/local/server.mjs";
import { localOwner } from "../lib/output-owner.js";

const run = promisify(execFile);
const repo = fileURLToPath(new URL("../../", import.meta.url));
const cli = join(repo, "cli");
const command = join(cli, "bin", "wywo.js");

function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), "wywo-command-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_CACHE_HOME: join(home, ".cache"), WYWO_LINK_ENDPOINT: "off", WYWO_LINK_TEST: "1", WYWO_TAILSCALE_BIN: "off" };
  for (const key of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "T3CODE_HOME", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "CI", "SSH_CONNECTION", "SSH_TTY", "CODESPACES", "REMOTE_CONTAINERS", "DEVCONTAINER", "VSCODE_REMOTE_CONTAINERS_SESSION", "VSCODE_IPC_HOOK_CLI"]) delete env[key];
  mkdirSync(home);
  return { root, home, env };
}

test("--help fits 80 columns, names all nine readers, and --help all fits 80 columns and lists every option, exit codes and Cisco notice", async (t) => {
  const { env } = sandbox(t);
  const { stdout } = await run(process.execPath, [command, "--help"], { env, timeout: 10_000 });
  assert.equal(stdout.split("\n")[0], "while you were away: a short story of what your coding agents did this year");
  for (const reader of ["Claude Code", "Codex", "Pi", "Oh My Pi", "T3 Code", "Cursor", "Gemini CLI", "OpenCode", "Antigravity"]) {
    assert.ok(stdout.includes(reader), `--help must name ${reader}`);
  }
  assert.ok(stdout.includes("npx wywa --help all"));
  for (const line of stdout.split("\n")) {
    assert.ok(line.length <= 80, `--help line exceeds 80 columns (${line.length}): ${line}`);
  }
  const all = await run(process.execPath, [command, "--help", "all"], { env, timeout: 10_000 });
  for (const reader of ["Claude Code", "Codex", "Pi", "Oh My Pi", "T3 Code", "Cursor", "Gemini CLI", "OpenCode", "Antigravity"]) {
    assert.ok(all.stdout.includes(reader), `--help all must name ${reader}`);
  }
  for (const line of all.stdout.split("\n")) {
    assert.ok(line.length <= 80, `--help all line exceeds 80 columns (${line.length}): ${line}`);
  }
  assert.match(all.stdout, /Exit codes/);
  assert.match(all.stdout, /OpenH264 Video Codec provided by Cisco Systems, Inc\./);
  assert.match(all.stdout, /--openh264 off/);
  assert.match(all.stdout, /--export FILE/);
});

test("the npm description says what your coding agents ran without you", () => {
  const manifest = JSON.parse(readFileSync(join(cli, "package.json"), "utf8"));
  assert.equal(manifest.description, "while you were away: an animated story of what your coding agents ran without you. Private by default.");
});

test("flag typos get Did-you-mean and invalid dates fail before making an output folder", async (t) => {
  const { root, env } = sandbox(t);
  const out = join(root, "out");
  for (const [args, stderr] of [
    [["--form"], "wywa: --form isn't an option. Did you mean --from?\n      npx wywa --help lists the options.\n"],
    [["--from", "2026-02-29"], "wywa: 2026-02-29 isn't a date. Use YYYY-MM-DD, like --from 2026-01-01.\n"],
    [["--to", "2026-13-45"], "wywa: 2026-13-45 isn't a date. Use YYYY-MM-DD, like --to 2026-01-01.\n"],
    [["--from", "2026-03-02", "--to", "2026-03-01"], "wywa: --from is after --to\n"],
  ]) {
    await t.test(args.join(" "), () => {
      const r = spawnSync(process.execPath, [command, "--out-dir", out, ...args], { env, encoding: "utf8", timeout: 10_000 });
      assert.equal(r.status, 2);
      assert.equal(r.stderr, stderr);
      assert.equal(r.stdout, "");
      assert.ok(!existsSync(out));
    });
  }
});

function installCli(root) {
  const pkg = join(root, "package");
  mkdirSync(pkg);
  for (const name of ["bin", "lib", "package.json"]) cpSync(join(cli, name), join(pkg, name), { recursive: true });
  cpSync(join(repo, "copy"), join(pkg, "copy"), { recursive: true });
  for (const name of ["client", "shared"]) cpSync(join(repo, "share-link", name), join(pkg, "link", name), { recursive: true });
  return pkg;
}

test("--delete accepts the printed URL or an ID and sends the code as a bearer token", async (t) => {
  const { root, env } = sandbox(t);
  const entry = join(installCli(root), "bin", "wywo.js");
  const id = `--${"A".repeat(14)}`;
  const code = `--${"B".repeat(41)}`;
  const requests = [];
  const server = createServer((req, res) => {
    requests.push([req.method, req.url, req.headers.authorization]);
    res.setHeader("content-type", "application/json");
    if (req.headers.authorization === `Bearer ${code}`) return res.end(JSON.stringify({ id, deleted: true }));
    res.statusCode = 403;
    res.end(JSON.stringify({ error: "wrong delete token" }));
  });
  server.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const host = `http://127.0.0.1:${server.address().port}`;
  const invoke = (target, token, vars) => run(process.execPath, [entry, "--delete", target, token], { env: vars, timeout: 10_000 });
  const localEnv = { ...env, WYWO_LINK_ENDPOINT: host };
  for (const target of [`${host}/${id}`, id]) {
    const r = await invoke(target, code, localEnv);
    assert.equal(r.stdout, "Link deleted.\n");
    assert.equal(r.stderr, "");
  }
  await assert.rejects(invoke(`${host}/${id}`, "C".repeat(43), localEnv), (e) => {
    assert.equal(e.code, 1);
    assert.equal(e.stderr, "wywa: could not delete the link: wrong delete code\n");
    assert.equal(e.stdout, "");
    return true;
  });
  assert.deepEqual(requests, [code, code, "C".repeat(43)].map((token) => ["DELETE", `/api/links/${id}`, `Bearer ${token}`]));
});

function blockFetch(root) {
  const preload = join(root, "block-fetch.cjs");
  writeFileSync(preload, 'globalThis.fetch = () => { throw new Error("unexpected fetch in link test"); };\n');
  return ["--require", preload];
}

test("the check environment refuses to send a deletion to production", async (t) => {
  const { root, env } = sandbox(t);
  const entry = join(installCli(root), "bin", "wywo.js");
  const host = "https://whileyouwereaway.dev";
  const id = "A".repeat(16);
  const code = "B".repeat(43);
  if (process.env.WYWO_REAL_HOME) {
    assert.equal(process.env.WYWO_LINK_ENDPOINT, "off");
    assert.equal(process.env.WYWO_LINK_TEST, "1");
  }
  await assert.rejects(run(process.execPath, [...blockFetch(root), entry, "--delete", `${host}/${id}`, code], {
    env: { ...env, WYWO_LINK_ENDPOINT: "http://127.0.0.1:1" }, timeout: 10_000,
  }), { code: 1, stderr: /automated link requests must use loopback/ });
});

test("off disables deletion even with a complete link URL", async (t) => {
  const { root, env } = sandbox(t);
  const entry = join(installCli(root), "bin", "wywo.js");
  const url = `http://127.0.0.1:1/${"A".repeat(16)}`;
  await assert.rejects(run(process.execPath, [...blockFetch(root), entry, "--delete", url, "B".repeat(43)], {
    env, timeout: 10_000,
  }), { code: 1, stderr: /Sharing links is off\./ });
});

function installWithBinaries(root) {
  const pkg = installCli(root);
  mkdirSync(join(pkg, "page"));
  writeFileSync(join(pkg, "page", "story.html"), ["recap", "wywo-reading", "wywo-share", "wywo-keys"].map((id) => `<script id="${id}" type="application/json"></script>`).join("\n"));

  const binaries = join(pkg, "vendor", `${process.platform}-${process.arch}`);
  mkdirSync(binaries, { recursive: true });
  writeFileSync(join(binaries, "wrapped"), `#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
const out = process.argv[process.argv.indexOf("--out") + 1];
if (process.env.TEST_SCAN_STARTED) writeFileSync(process.env.TEST_SCAN_STARTED, "");
while (process.env.TEST_SCAN_RELEASE && !existsSync(process.env.TEST_SCAN_RELEASE)) await delay(20);
if (process.env.TEST_SCAN_EXIT) process.exit(Number(process.env.TEST_SCAN_EXIT));
const data = process.env.TEST_RECAP_FIXTURE ? JSON.parse(readFileSync(process.env.TEST_RECAP_FIXTURE)) : {
  schema: 1, period: { to: "2026-03-01" }, totals: { prompts: Number(process.env.TEST_PROMPTS ?? 0), sessions: 0 }, projects: [{ label: "café" }]
};
const sample = process.env.TEST_SAMPLE_FIXTURE ? JSON.parse(readFileSync(process.env.TEST_SAMPLE_FIXTURE)) : [];
const recap = JSON.stringify(process.argv.includes("--sample-agent") ? { recap: data, sample } : data);
if (out === "-" && process.env.TEST_SPLIT_UTF8) {
  const bytes = Buffer.from(recap + "\\n");
  const split = bytes.indexOf(0xc3) + 1;
  process.stdout.write(bytes.subarray(0, split));
  setTimeout(() => process.stdout.write(bytes.subarray(split)), 200);
} else if (out === "-") console.log(recap);
else writeFileSync(out, recap);
`, { mode: 0o755 });
  writeFileSync(join(binaries, "wywo-render"), `#!/usr/bin/env node
import { appendFileSync, copyFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
const args = process.argv.slice(2);
switch (args[0]) {
  case "probe":
    process.stdout.write("\\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\\x1b\\\\\\x1b[c");
    setTimeout(() => process.exit(process.env.TEST_PLAYS ? 0 : 3), 30);
    break;
  case "play":
    if (process.env.TEST_PLAY_RAN) appendFileSync(process.env.TEST_PLAY_RAN, "play\\n");
    process.stdout.write("\\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\\x1b\\\\\\x1b[c");
    setTimeout(() => process.exit(process.env.TEST_PLAYS ? 0 : 3), 30);
    break;
  case "cards":
    for (const [size, media] of [["1200x675", "card-wide.png"], ["1080x1920", "card-story.png"], ["1080x1350", "card-feed.png"]]) {
      if (process.env.TEST_MEDIA) copyFileSync(join(process.env.TEST_MEDIA, media), join(args[3], "card-" + size + ".png"));
      else writeFileSync(join(args[3], "card-" + size + ".png"), "");
      if (process.env.TEST_THEN_AND_NOW) writeFileSync(join(args[3], "then-and-now-" + size + ".png"), size);
    }
    if (process.env.TEST_SHARE_DONE) appendFileSync(process.env.TEST_SHARE_DONE, "cards\\n");
    break;
  case "cues": console.log("[]"); break;
  case "openh264":
    if (process.env.TEST_CODEC) console.log(process.env.TEST_CODEC);
    else process.exitCode = 1;
    break;
  case "frame": {
    if (process.env.TEST_FRAME_CALLS) appendFileSync(process.env.TEST_FRAME_CALLS, JSON.stringify(args.slice(2)) + "\\n");
    const [w, h] = args[args.indexOf("--shape") + 1] === "vertical" ? [1008, 1792] : [1080, 1350];
    const chunk = (type, data) => {
      const b = Buffer.alloc(12 + data.length);
      b.writeUInt32BE(data.length, 0);
      b.write(type, 4, "latin1");
      data.copy(b, 8);
      return b;
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr.set([8, 2, 0, 0, 0], 8);
    const raw = Buffer.alloc((w * 3 + 1) * h, 9);
    for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0;
    writeFileSync(args[args.indexOf("--out") + 1], Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
    break;
  }
  case "clip": {
    const shape = args[args.indexOf("--shape") + 1];
    const out = args[args.indexOf("--out") + 1];
    if (process.env.TEST_CLIP_CALLS) appendFileSync(process.env.TEST_CLIP_CALLS, shape + "\\n");
    if (process.env.TEST_CODEC_PATH && !args.includes(process.env.TEST_CODEC_PATH)) {
      console.error("no H.264 encoder");
      process.exit(4);
    }
    const code = Number(process.env["TEST_CLIP_EXIT_" + shape] ?? 0);
    if (code === 0 && process.env.TEST_MEDIA) copyFileSync(join(process.env.TEST_MEDIA, shape === "vertical" ? "clip-vertical.mp4" : "clip.mp4"), out);
    else if (code === 0) writeFileSync(out, "synthetic clip");
    else if (code !== 4) writeFileSync(out + ".part", "partial clip");
    if (code) console.error(code === 4 ? process.env["TEST_RENDERER_REASON_" + shape] ?? "no H.264 encoder" : shape + " encode failed");
    else if (process.env.TEST_SHARE_DONE) appendFileSync(process.env.TEST_SHARE_DONE, "clip " + shape + "\\n");
    process.exitCode = code;
    break;
  }
  default: process.exitCode = 1;
}
`, { mode: 0o755 });
  return join(pkg, "bin", "wywo.js");
}

const posixOnly = { skip: process.platform === "win32" && "the test binaries use executable scripts" };

test("--recap refuses incomplete schema 1 JSON before writing any output", posixOnly, (t) => {
  const { root, env } = sandbox(t);
  const entry = installWithBinaries(root);
  const recap = join(root, "recap.json");
  const out = join(root, "out");
  writeFileSync(recap, '{"schema":1}');
  const r = spawnSync(process.execPath, [entry, "--agent", "off", "--no-open", "--no-download",
    "--recap", recap, "--out-dir", out], { env, encoding: "utf8", timeout: 10_000 });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /recap\.json:.*needs period, totals, rhythm and agentWork\./);
  assert.equal(r.stdout, "");
  assert.ok(!existsSync(out));
});

test("--recap rejects impossible dates and reversed periods before writing any output", posixOnly, async (t) => {
  const { root, env } = sandbox(t);
  const entry = installWithBinaries(root);
  const document = JSON.parse(readFileSync(join(repo, "fixtures", "edge", "prompts-only.json"), "utf8"));
  const recap = join(root, "recap.json");
  const out = join(root, "out");
  for (const [from, to, message] of [
    ["2026-01-01", "2026-99-99", /real YYYY-MM-DD date for period\.to/],
    ["2026-02-29", "2026-03-31", /real YYYY-MM-DD date for period\.from/],
    ["2026-01-01", "2026-03-31T00:00:00Z", /real YYYY-MM-DD date for period\.to/],
    ["2026-03-02", "2026-03-01", /period\.to on or after period\.from/],
  ]) {
    await t.test(`${from} to ${to}`, () => {
      writeFileSync(recap, JSON.stringify({ ...document, period: { ...document.period, from, to } }));
      const r = spawnSync(process.execPath, [entry, "--agent", "off", "--no-open", "--no-download",
        "--recap", recap, "--out-dir", out], { env, encoding: "utf8", timeout: 10_000 });
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.match(r.stderr, message);
      assert.equal(r.stdout, "");
      assert.ok(!existsSync(out));
    });
  }
});

test("the output lock can be acquired under the macOS network-denial sandbox", {
  skip: process.platform !== "darwin" && "uses sandbox-exec",
}, async (t) => {
  const { root, env } = sandbox(t);
  const entry = installWithBinaries(root);
  const recap = join(root, "recap.json");
  const out = join(root, "out");
  writeFileSync(recap, JSON.stringify({ schema: 1, period: { from: "2026-01-01", to: "2026-03-31" }, totals: { prompts: 1 }, rhythm: {}, agentWork: { minutes: 0 } }));
  const profile = "(version 1)(allow default)(deny network* (with send-signal SIGKILL))";
  await run("sandbox-exec", ["-p", profile, process.execPath, entry, "--recap", recap, "--out-dir", out, "--agent", "off", "--no-open", "--no-download"], { env, timeout: 10_000 });
  assert.ok(existsSync(join(out, "story.html")));
  assert.ok(readdirSync(out).every((name) => !name.startsWith(".wywo-lock")));
});

test("a live output lock names its owner and a dead owner's lock is recovered", posixOnly, async (t) => {
  const { root, env, home } = sandbox(t);
  const entry = installWithBinaries(root);
  const out = join(root, "out");
  const lock = join(out, ".wywo-lock");
  const args = [entry, "--agent", "off", "--no-open", "--no-download", "--only-dirs", "--claude-dir", join(home, ".claude"), "--out-dir", out];
  mkdirSync(out);
  const startedAt = Date.now();
  const held = JSON.stringify({ pid: process.pid, startedAt });
  writeFileSync(lock, held);
  await assert.rejects(run(process.execPath, args, { env, timeout: 10_000 }), (error) => {
    assert.equal(error.code, 4);
    assert.ok(error.stderr.includes(lock));
    assert.match(error.stderr, new RegExp(`\\b${process.pid}\\b`));
    assert.ok(error.stderr.includes(new Date(startedAt).toISOString()));
    assert.match(error.stderr, /safe to delete .* if no wywa is running/);
    return true;
  });
  assert.equal(readFileSync(lock, "utf8"), held);

  const started = join(root, "scan-started");
  const release = join(root, "release-scan");
  rmSync(lock);
  const owner = run(process.execPath, args, { env: { ...env, TEST_SCAN_STARTED: started, TEST_SCAN_RELEASE: release }, timeout: 10_000 });
  owner.catch(() => {});
  try {
    const deadline = Date.now() + 3000;
    while (!existsSync(started) && Date.now() < deadline) await delay(20);
    assert.ok(existsSync(started), "the lock owner reached the scan");
    const record = JSON.parse(readFileSync(join(lock, "owner.json"), "utf8"));
    assert.equal(record.pid, owner.child.pid);
    assert.equal(record.host, hostname());
    assert.ok(record.startedAt > 0);
    const identityFile = join(lock, `identity-${record.runId}.json`);
    while (!existsSync(identityFile) && Date.now() < deadline) await delay(20);
    assert.ok(existsSync(identityFile), "the running command recorded the machine and boot identity");
    const exited = once(owner.child, "exit");
    owner.child.kill("SIGKILL");
    await exited;
    writeFileSync(release, "");
    await assert.rejects(owner, { signal: "SIGKILL" });
    assert.ok(existsSync(lock), "the killed owner could not remove its lock");
  } finally {
    writeFileSync(release, "");
    await owner.catch(() => {});
  }
  await run(process.execPath, args, { env: { ...env, TEST_PROMPTS: "1" }, timeout: 10_000 });
  assert.ok(existsSync(join(out, "recap.json")));
  assert.ok(!existsSync(lock));
});

test("two commands cannot both reclaim the same stale output lock", posixOnly, async (t) => {
  const { root, env, home } = sandbox(t);
  const entry = installWithBinaries(root);
  const out = join(root, "out");
  const lock = join(out, ".wywo-lock");
  const reclaiming = join(root, "reclaiming");
  const release = join(root, "release");
  const dead = spawnSync(process.execPath, ["-e", ""], { env, timeout: 5000 });
  assert.equal(dead.status, 0);
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, "owner.json"), JSON.stringify({ ...await localOwner(), pid: dead.pid, startedAt: Date.now(), runId: randomUUID() }));
  const scanning = join(root, "scanning");
  const finishScan = join(root, "finish-scan");
  const preload = join(root, "hold-reclaim.mjs");
  writeFileSync(preload, `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const rename = fs.renameSync;
fs.renameSync = (path, ...args) => {
  if (path === process.env.TEST_LOCK && !fs.existsSync(process.env.TEST_RECLAIMING)) {
    fs.writeFileSync(process.env.TEST_RECLAIMING, "");
    const wait = new Int32Array(new SharedArrayBuffer(4));
    const deadline = Date.now() + 5000;
    while (!fs.existsSync(process.env.TEST_RELEASE) && Date.now() < deadline) Atomics.wait(wait, 0, 0, 20);
  }
  return rename(path, ...args);
};
syncBuiltinESMExports();
`);
  const args = [entry, "--agent", "off", "--no-open", "--no-download", "--only-dirs", "--claude-dir", join(home, ".claude"), "--out-dir", out];
  const first = run(process.execPath, ["--import", preload, ...args], {
    env: { ...env, TEST_PROMPTS: "1", TEST_LOCK: lock, TEST_RECLAIMING: reclaiming, TEST_RELEASE: release }, timeout: 10_000,
  });
  first.catch(() => {});
  let second;
  try {
    const deadline = Date.now() + 3000;
    while (!existsSync(reclaiming) && Date.now() < deadline) await delay(20);
    assert.ok(existsSync(reclaiming), "the first command read the stale lock");
    second = run(process.execPath, args, {
      env: { ...env, TEST_PROMPTS: "2", TEST_SCAN_STARTED: scanning, TEST_SCAN_RELEASE: finishScan }, timeout: 10_000,
    });
    second.catch(() => {});
    while (!existsSync(scanning) && Date.now() < deadline) await delay(20);
    assert.ok(existsSync(scanning), "the second command reached the scan");
    writeFileSync(release, "");
    const refused = async (command) => assert.rejects(command, (error) => {
      assert.equal(error.code, 4);
      assert.ok(error.stderr.includes(lock));
      return true;
    });
    await refused(first);
    await refused(run(process.execPath, args, { env: { ...env, TEST_PROMPTS: "3" }, timeout: 5000 }));
  } finally {
    writeFileSync(release, "");
    writeFileSync(finishScan, "");
    await Promise.allSettled([first, second]);
  }
  await second;
  assert.equal(JSON.parse(readFileSync(join(out, "recap.json"), "utf8")).totals.prompts, 2);
  assert.ok(readdirSync(out).every((name) => !name.startsWith(".wywo-lock")));
});

test("unreadable output locks are left in place with manual recovery instructions", posixOnly, async (t) => {
  const { root, env } = sandbox(t);
  const entry = installWithBinaries(root);
  const recap = join(root, "recap.json");
  const target = join(root, "user-file");
  writeFileSync(recap, JSON.stringify({ schema: 1, period: { from: "2026-01-01", to: "2026-03-31" }, totals: { prompts: 1 }, rhythm: {}, agentWork: { minutes: 0 } }));
  const userData = JSON.stringify({ pid: process.pid, startedAt: 1 });
  writeFileSync(target, userData);
  for (const [name, content] of [["legacy empty", ""], ["malformed", "broken JSON"], ["symlink", null]]) {
    await t.test(name, async () => {
      const out = join(root, name);
      const lock = join(out, ".wywo-lock");
      mkdirSync(out);
      if (content === null) symlinkSync(target, lock);
      else writeFileSync(lock, content);
      const args = [entry, "--recap", recap, "--out-dir", out, "--agent", "off", "--no-open", "--no-download"];
      await assert.rejects(run(process.execPath, args, { env, timeout: 10_000 }), (error) => {
        assert.equal(error.code, 4);
        assert.ok(error.stderr.includes(lock));
        assert.match(error.stderr, /pid unknown, started unknown/);
        assert.match(error.stderr, /safe to delete .* if no wywa is running/);
        return true;
      });
      assert.deepEqual(readdirSync(out), [".wywo-lock"]);
      if (content === null) assert.ok(lstatSync(lock).isSymbolicLink());
      assert.equal(readFileSync(lock, "utf8"), content ?? userData);
      assert.equal(readFileSync(target, "utf8"), userData);
    });
  }
});

test("link consent and terminal actions use the configured host", posixOnly, async (t) => {
  if (spawnSync("python3", ["-c", "import pty"]).status !== 0) return t.skip("python3 pty module unavailable");
  if (spawnSync("ffmpeg", ["-version"]).status !== 0) return t.skip("ffmpeg unavailable");
  const { root, env } = sandbox(t);
  const entry = installWithBinaries(root);
  const media = join(root, "media");
  await run(process.execPath, [join(repo, "scripts", "link-media.mjs"), media], { timeout: 120_000 });
  const recap = join(root, "recap.json");
  writeFileSync(recap, JSON.stringify({
    schema: 1, period: { from: "2026-01-01", to: "2026-03-01" }, totals: { prompts: 17 }, rhythm: {},
    agentWork: { minutes: 6060, minutesAlone: 120 }, fleet: { peakParallel: { sessions: 2 } },
    archetype: { id: "foreman" }, coverage: { partial: true, agentWorkFrom: "2026-02-01" },
  }));

  const preload = blockFetch(root);
  async function terminal(name, endpoint, keys, flags = []) {
    const transcript = join(root, name + ".txt");
    const vars = { ...env, NO_COLOR: "1", TEST_MEDIA: media };
    if (endpoint === undefined) delete vars.WYWO_LINK_ENDPOINT;
    else vars.WYWO_LINK_ENDPOINT = endpoint;
    const result = await run("python3", [join(cli, "scripts", "measure", "pty-term.py"),
      "--mode", "none", "--transcript", transcript, "--timeout", "8", ...keys,
      "--", process.execPath, ...preload, entry, "--recap", recap, "--out-dir", join(root, name),
      "--agent", "off", "--no-open", "--no-download", ...flags,
    ], { env: vars, timeout: 10_000 });
    const output = readFileSync(transcript, "utf8");
    assert.equal(JSON.parse(result.stdout).exit, 0, output);
    return output;
  }

  const decline = ["--send-on", "n to cancel.", "n", "--quit-after", "Nothing was uploaded."];
  await t.test("the stock command asks before uploading to the public host", async () => {
    const output = await terminal("default", undefined, decline, ["--link"]);
    assert.match(output, /Make a share link\? This uploads to whileyouwereaway\.dev:/);
    assert.match(output, /Press v to see the exact upload, y to upload, n to cancel\./);
    assert.match(output, /Nothing was uploaded\./);
  });
  await t.test("the override appears in the prompt alongside the numbers and v opens the exact upload manifest", async () => {
    const pagerOut = join(root, "link-pager.txt");
    const pagerBin = join(root, "link-pager");
    writeFileSync(pagerBin, `#!/bin/sh\ncat "$1" > "${pagerOut}"\n`, { mode: 0o755 });
    const transcript = join(root, "override.txt");
    const vars = { ...env, NO_COLOR: "1", TEST_MEDIA: media, WYWO_LINK_ENDPOINT: "http://127.0.0.1:1", PAGER: pagerBin };
    const result = await run("python3", [join(cli, "scripts", "measure", "pty-term.py"),
      "--mode", "none", "--transcript", transcript, "--timeout", "8",
      "--send-on", "n to cancel.", "v",
      "--send-on", "n to cancel.", "n@150",
      "--quit-after", "Nothing was uploaded.",
      "--", process.execPath, ...preload, entry, "--recap", recap, "--out-dir", join(root, "override"),
      "--agent", "off", "--no-open", "--no-download", "--link",
    ], { env: vars, timeout: 10_000 });
    const output = readFileSync(transcript, "utf8");
    assert.equal(JSON.parse(result.stdout).exit, 0, output);
    assert.match(output, /Make a share link\? This uploads to 127\.0\.0\.1:1:/);
    assert.match(output, /2 hours without you · 2 at once · The Conductor · 2026/);
    const exact = readFileSync(pagerOut, "utf8");
    const payload = exact.match(/and these numbers, which the link page shows:\s*(\{[\s\S]+?\})\s+No history,/);
    assert.ok(payload, exact);
    assert.deepEqual(JSON.parse(payload[1]), {
      v: 1, year: 2026, archetype: "foreman", headline: ["aloneMinutes", "peakParallel"],
      numbers: { prompts: 17, agentMinutes: 6060, aloneMinutes: 120, peakParallel: 2 }, agentWorkFrom: "2026-02-01",
    });
  });
  await t.test("the share menu hides l when links are off", async () => {
    const output = await terminal("off", "off", ["--send-on", "What did yours run", "l@150,q@700"]);
    assert.match(output, /q quit/);
    assert.doesNotMatch(output, /\bl link\b/);
    assert.match(output, /Sharing links is off\. Nothing was uploaded\./);
  });
});

test("clip failures identify each attempted shape and preserve successful share files", posixOnly, async (t) => {
  const { root, env, home } = sandbox(t);
  const entry = installWithBinaries(root);
  for (const [name, feed, vertical, status, calls, errors] of [
    ["vertical fails", 0, 2, 1, ["feed", "vertical"], ["some share files failed: vertical: vertical encode failed"]],
    ["vertical unavailable", 0, 4, 0, ["feed", "vertical"], ["no clip: vertical:"]],
    ["feed unavailable", 4, 0, 0, ["feed", "vertical"], ["no clip: 4:5:"]],
    ["both fail", 2, 2, 1, ["feed", "vertical"], ["some share files failed: 4:5: feed encode failed", "some share files failed: vertical: vertical encode failed"]],
    ["encoder unavailable", 4, 4, 0, ["feed", "vertical"], ["no clip:"]],
  ]) {
    await t.test(name, () => {
      const out = join(root, name);
      const log = join(out, "clips.log");
      const r = spawnSync(process.execPath, [entry, "--agent", "off", "--no-open", "--no-download", "--only-dirs", "--claude-dir", join(home, ".claude"), "--out-dir", out], {
        env: { ...env, TEST_PROMPTS: "1", TEST_CLIP_CALLS: log, TEST_CLIP_EXIT_feed: String(feed), TEST_CLIP_EXIT_vertical: String(vertical) },
        encoding: "utf8",
        timeout: 10_000,
      });
      assert.equal(r.status, status, r.stderr);
      assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), calls);
      for (const error of errors) assert.ok(r.stderr.includes(error), r.stderr);
      const files = readdirSync(out);
      assert.ok(!files.some((f) => f.startsWith(".clip-") || f.endsWith(".part")), "no partial render stays behind");
      assert.equal(files.filter((f) => f.endsWith(".png")).length, 3);
      const rendered = [
        ...(vertical === 0 ? ["while-you-were-away-2026-vertical.mp4"] : []),
        ...(feed === 0 ? ["while-you-were-away-2026.mp4"] : []),
      ];
      assert.deepEqual(files.filter((f) => f.endsWith(".mp4")), rendered);
      assert.match(readFileSync(join(out, "story.html"), "utf8"), rendered.length ? /"clip":"made"/ : /"clip":"none"/);
    });
  }
});

test("a directory at the 4:5 clip path leaves the vertical clip and the publication error", posixOnly, (t) => {
  const { root, env, home } = sandbox(t);
  const entry = installWithBinaries(root);
  const recap = join(root, "recap.json");
  writeFileSync(recap, JSON.stringify({
    schema: 1, period: { from: "2026-01-01", to: "2026-03-01" }, totals: { prompts: 1 }, rhythm: {}, agentWork: { minutes: 0 },
  }));
  const out = join(root, "out");
  const feed = "while-you-were-away-2026.mp4";
  const vertical = "while-you-were-away-2026-vertical.mp4";
  mkdirSync(join(out, feed), { recursive: true });
  writeFileSync(join(out, feed, "keep.txt"), "this directory belongs to the user");
  const r = spawnSync(process.execPath, [entry, "--agent", "off", "--no-open", "--no-download",
    "--only-dirs", "--claude-dir", join(home, ".claude"), "--recap", recap, "--out-dir", out],
  { env, encoding: "utf8", timeout: 10_000 });
  assert.equal(r.status, 1, r.stderr);
  assert.ok(existsSync(join(out, vertical)), "vertical clip must remain on disk");
  assert.match(r.stdout, /1 clip \(MP4\)/, r.stdout);
  assert.match(r.stderr, /some share files failed: 4:5: .*rename/);
  assert.equal(readFileSync(join(out, feed, "keep.txt"), "utf8"), "this directory belongs to the user");
  assert.ok(!readdirSync(out).some((path) => path.endsWith(".part") || path.startsWith(".clip-")));
});

test("the story reports a made clip and missing cards when card publication fails", posixOnly, (t) => {
  const { root, env } = sandbox(t);
  const entry = installWithBinaries(root);
  const out = join(root, "out");
  mkdirSync(join(out, "while-you-were-away-2026-wide.png"), { recursive: true });
  const r = spawnSync(process.execPath, [entry, "--agent", "off", "--no-open", "--no-download",
    "--recap", join(repo, "fixtures", "edge", "one-day.json"), "--out-dir", out],
  { env, encoding: "utf8", timeout: 10_000 });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /some share files failed: .*wide\.png/);
  assert.ok(existsSync(join(out, "while-you-were-away-2026.mp4")));
  const page = readFileSync(join(out, "story.html"), "utf8");
  const share = JSON.parse(/<script id="wywo-share" type="application\/json">([^<]*)<\/script>/.exec(page)[1]);
  assert.equal(share.clip, "made");
  assert.equal(share.cards, "none");
  assert.equal(share.linksEnabled, false);
  assert.equal(share.interactive, false);
});

test("the link key offers the vertical clip and a matching poster after a 4:5 encode failure", posixOnly, async (t) => {
  if (spawnSync("ffmpeg", ["-version"]).status !== 0) return t.skip("ffmpeg unavailable");
  const { root, env } = sandbox(t);
  const entry = installWithBinaries(root);
  const media = join(root, "media");
  await run(process.execPath, [join(repo, "scripts", "link-media.mjs"), media], { timeout: 120_000 });
  const out = join(root, "out");
  const frames = join(root, "frames.log");
  const transcript = join(root, "terminal.txt");
  const recap = join(root, "recap.json");
  writeFileSync(recap, JSON.stringify({
    schema: 1, period: { from: "2026-01-01", to: "2026-03-01" }, totals: { prompts: 1 }, rhythm: {}, agentWork: { minutes: 0 },
    archetype: { id: "open-sky" },
  }));
  const result = spawnSync("python3", [join(cli, "scripts", "measure", "pty-term.py"),
    "--mode", "none", "--transcript", transcript, "--timeout", "8",
    "--send-on", "What did yours run while you were away?", "l",
    "--send-on", "n to cancel.", "n", "--send-on", "Nothing was uploaded.", "q@100",
    "--quit-after", "this machine made none",
    "--", process.execPath, entry, "--recap", recap,
    "--out-dir", out, "--agent", "off", "--no-open", "--no-download",
  ], { env: { ...env, NO_COLOR: "1", WYWO_LINK_ENDPOINT: "http://127.0.0.1:1", TEST_CLIP_EXIT_feed: "4", TEST_FRAME_CALLS: frames, TEST_MEDIA: media }, encoding: "utf8", timeout: 10_000 });
  const page = readFileSync(join(out, "story.html"), "utf8");
  const share = JSON.parse(/<script id="wywo-share" type="application\/json">([^<]*)<\/script>/.exec(page)[1]);
  assert.equal(share.clip, "made");
  assert.equal(share.cards, "made");
  assert.equal(share.linksEnabled, true);
  assert.equal(share.interactive, false, "after q the saved story no longer offers the terminal key");
  const screen = readFileSync(transcript, "utf8");
  assert.equal(result.status, 0, screen + result.stdout + result.stderr);
  assert.equal(JSON.parse(result.stdout).exit, 0, screen);
  assert.match(screen, /Make a share link\? This uploads to 127\.0\.0\.1:1:/);
  assert.match(screen, /while-you-were-away-2026-vertical\.mp4/);
  assert.deepEqual(JSON.parse(readFileSync(frames, "utf8")).slice(0, 4), ["--at", "0", "--shape", "vertical"]);
  assert.match(screen, /Nothing was uploaded\./);
});

test("--no-download help agrees with a Linux run using the verified cache", { skip: process.platform !== "linux" && "Linux only" }, async (t) => {
  const { root, env } = sandbox(t);
  const entry = installWithBinaries(root);
  const bytes = Buffer.from("synthetic codec bytes, for the renderer stand-in");
  const spec = { file: "libopenh264-test.so", sha256: createHash("sha256").update(bytes).digest("hex") };
  const cache = join(env.XDG_CACHE_HOME, "wywo", "openh264");
  mkdirSync(cache, { recursive: true });
  const lib = join(cache, spec.file);
  writeFileSync(lib, bytes);
  const out = join(root, "out");
  const clip = await run(process.execPath, [entry, "--agent", "off", "--no-open", "--no-download", "--recap",
    join(repo, "fixtures", "recap.sample.json"), "--out-dir", out],
  { env: { ...env, TEST_CODEC: JSON.stringify(spec), TEST_CODEC_PATH: lib }, timeout: 10_000 });
  assert.match(clip.stdout, /2 clips \(MP4\)/, clip.stdout);
  assert.ok(existsSync(join(out, "while-you-were-away-2026.mp4")), clip.stderr);
  const help = await run(process.execPath, [entry, "--help", "all"], { env, timeout: 10_000 });
  assert.match(help.stdout, /^  --no-download\s+.*use a verified cached copy/m);
  assert.match(help.stdout, /^  --openh264 off\s+.*no clips/m);
});

test("on Linux a missing codec is checked once, but a cached codec reports both shape failures", { skip: process.platform !== "linux" && "Linux only" }, async (t) => {
  const { root, env } = sandbox(t);
  const entry = installWithBinaries(root);
  const bytes = Buffer.from("synthetic codec bytes");
  const file = "libopenh264-test.so";
  const spec = { file, sha256: createHash("sha256").update(bytes).digest("hex") };
  const cache = join(env.XDG_CACHE_HOME, "wywo", "openh264");
  const lib = join(cache, file);
  for (const cached of [false, true]) {
    await t.test(cached ? "verified cache" : "known absent", async () => {
      if (cached) {
        mkdirSync(cache, { recursive: true });
        writeFileSync(lib, bytes);
      }
      const out = join(root, cached ? "cached" : "absent");
      const calls = join(root, cached ? "cached.log" : "absent.log");
      const { stderr } = await run(process.execPath, [entry, "--agent", "off", "--no-open", "--no-download", "--verbose",
        "--recap", join(repo, "fixtures", "recap.sample.json"), "--out-dir", out],
      { env: { ...env, TEST_CODEC: JSON.stringify(spec), TEST_CODEC_PATH: cached ? lib : "",
        TEST_CLIP_CALLS: calls, TEST_CLIP_EXIT_feed: "4", TEST_CLIP_EXIT_vertical: "4",
        TEST_RENDERER_REASON_feed: "feed encoder refused the format", TEST_RENDERER_REASON_vertical: "vertical encoder refused the format" }, timeout: 10_000 });
      assert.deepEqual(readFileSync(calls, "utf8").trim().split("\n"), cached ? ["feed", "vertical"] : ["feed"]);
      assert.match(stderr, /^wywa: the renderer said: 4:5: feed encoder refused the format$/m);
      if (cached) assert.match(stderr, /^wywa: the renderer said: vertical: vertical encoder refused the format$/m);
      else assert.match(stderr, /^wywa: no clip: --no-download left out Cisco's OpenH264/m);
    });
  }
});

test("the then-and-now cards go beside the others in the output folder, and a year without them leaves none behind", posixOnly, async (t) => {
  const { root, env, home } = sandbox(t);
  const entry = installWithBinaries(root);
  const out = join(root, "out");
  const make = (extra) => spawnSync(process.execPath, [entry, "--agent", "off", "--no-open", "--no-download", "--only-dirs", "--claude-dir", join(home, ".claude"), "--out-dir", out], {
    env: { ...env, TEST_PROMPTS: "1", ...extra },
    encoding: "utf8",
    timeout: 10_000,
  });
  const pngs = () => readdirSync(out).filter((f) => f.endsWith(".png")).sort();
  const cards = ["while-you-were-away-2026-feed.png", "while-you-were-away-2026-story.png", "while-you-were-away-2026-wide.png"];
  const thenAndNow = { feed: "1080x1350", story: "1080x1920", wide: "1200x675" };

  assert.equal(make({ TEST_THEN_AND_NOW: "1" }).status, 0);
  assert.deepEqual(pngs(), [...cards, ...Object.keys(thenAndNow).map((k) => `while-you-were-away-2026-then-and-now-${k}.png`)].sort());
  for (const [k, size] of Object.entries(thenAndNow)) assert.equal(readFileSync(join(out, `while-you-were-away-2026-then-and-now-${k}.png`), "utf8"), size);

  assert.equal(make({}).status, 0);
  assert.deepEqual(pngs(), cards);
});

test("a link lists the clip's first frame on its own line, made from the uploaded clip, and a no, Ctrl-D or Ctrl-C leaves nothing behind", posixOnly, async (t) => {
  if (spawnSync("python3", ["-c", "import pty"]).status !== 0) return t.skip("python3 pty module unavailable");
  if (spawnSync("ffmpeg", ["-version"]).status !== 0) return t.skip("ffmpeg unavailable");
  const { root, env, home } = sandbox(t);
  const entry = installWithBinaries(root);
  const media = join(root, "media");
  await run(process.execPath, [join(repo, "scripts", "link-media.mjs"), media], { timeout: 120_000 });
  const pty = String.raw`
import errno, os, pty, select, sys, time
answer = {"no": b"n", "eof": b"\x04", "interrupt": b"\x03"}[sys.argv[1]]
pid, fd = pty.fork()
if pid == 0:
    os.execvpe(sys.argv[2], sys.argv[2:], os.environ)
seen = b""
answered = quit = False
deadline = time.monotonic() + 20
while time.monotonic() < deadline:
    if not select.select([fd], [], [], 0.1)[0]:
        continue
    try:
        data = os.read(fd, 65536)
    except OSError as e:
        if e.errno != errno.EIO: raise
        break
    if not data: break
    seen += data
    if not answered and b"n to cancel." in seen:
        os.write(fd, answer)
        answered = True
    if not quit and b"Nothing was uploaded" in seen:
        time.sleep(0.2)
        os.write(fd, b"q")
        quit = True
else:
    os.kill(pid, 9)
_, code = os.waitpid(pid, 0)
sys.stdout.buffer.write(seen)
sys.exit(os.waitstatus_to_exitcode(code))
`;
  for (const [how, status, said] of [["no", 0, /Nothing was uploaded\./], ["eof", 0, /Nothing was uploaded\./], ["interrupt", 130, /Stopped\./]]) {
    await t.test(how, () => {
      const out = join(root, `out-${how}`);
      const frames = join(root, `frames-${how}.log`);
      const r = spawnSync("python3", ["-c", pty, how, process.execPath, entry, "--agent", "off", "--no-open", "--no-download", "--link", "--only-dirs", "--claude-dir", join(home, ".claude"), "--out-dir", out], {
        env: { ...env, NO_COLOR: "1", WYWO_LINK_ENDPOINT: "http://127.0.0.1:9", TEST_FRAME_CALLS: frames, TEST_MEDIA: media, TEST_RECAP_FIXTURE: join(repo, "fixtures", "recap.sample.json") },
        encoding: "utf8",
        timeout: 30_000,
      });
      const screen = r.stdout.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
      assert.equal(r.status, status, screen);
      assert.ok(!screen.includes("The link failed"), screen);
      assert.match(screen, /Make a share link\? This uploads to /);
      assert.match(screen, /poster\s+the clip's first frame\s+\d+ KB/, "the still has its own line, with its size in KB");
      assert.match(screen, said);
      const [call] = readFileSync(frames, "utf8").trim().split("\n").map((l) => JSON.parse(l));
      assert.deepEqual(call.slice(0, 4), ["--at", "0", "--shape", "feed"], "the still is the first frame in the uploaded clip's shape");
      assert.deepEqual(readdirSync(out).filter((f) => f.startsWith(".still-")), [], "no still is left behind");
    });
  }
  await t.test("an empty card is refused before the prompt, with its size", async () => {
    writeFileSync(join(media, "card-wide.png"), "");
    const result = await run("python3", ["-c", pty, "no", process.execPath, entry,
      "--link", "--agent", "off", "--no-open", "--no-download",
      "--only-dirs", "--claude-dir", join(home, ".claude"), "--out-dir", join(root, "out-bad-card"),
    ], { env: { ...env, NO_COLOR: "1", WYWO_LINK_ENDPOINT: "http://127.0.0.1:9", TEST_MEDIA: media, TEST_RECAP_FIXTURE: join(repo, "fixtures", "recap.sample.json") }, timeout: 10_000 });
    const output = result.stdout;
    assert.doesNotMatch(output, /n to cancel\./);
    assert.match(output, /wide: not a PNG file \(0 KB\).*Nothing was uploaded/);
  });
});

test("a link uploads the listed card bytes even if a card is replaced at confirmation", posixOnly, async (t) => {
  if (spawnSync("python3", ["-c", "import pty"]).status !== 0) return t.skip("python3 pty module unavailable");
  const { root, env, home } = sandbox(t);
  const entry = installWithBinaries(root);
  const got = { slots: [], bodies: [], share: null };
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const base = `http://127.0.0.1:${server.address().port}`;
      const body = Buffer.concat(chunks);
      const json = (o) => (res.writeHead(200, { "content-type": "application/json" }), res.end(JSON.stringify(o)));
      if (req.url === "/api/links") {
        const asked = JSON.parse(body.toString());
        got.share = asked.share;
        return json({ id: "AAAAAAAAAAAAAAAA", url: `${base}/AAAAAAAAAAAAAAAA`, deleteToken: "d", uploads: asked.files.map((f) => ({ slot: f.slot, url: `${base}/put/${f.slot}`, method: "PUT" })), commit: { url: `${base}/commit` } });
      }
      if (req.url.startsWith("/put/")) {
        got.slots.push(req.url.slice(5));
        got.bodies.push(body.toString("latin1"));
        return json({});
      }
      return json({ url: `${base}/AAAAAAAAAAAAAAAA`, expiresAt: "2027-01-01" });
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const pty = String.raw`
import errno, os, pty, select, shutil, sys, time
pid, fd = pty.fork()
if pid == 0:
    os.execvpe(sys.argv[1], sys.argv[1:], os.environ)
seen = b""
answered = quit = False
deadline = time.monotonic() + 25
while time.monotonic() < deadline:
    if not select.select([fd], [], [], 0.1)[0]:
        continue
    try:
        data = os.read(fd, 65536)
    except OSError as e:
        if e.errno != errno.EIO: raise
        break
    if not data: break
    seen += data
    if not answered and b"n to cancel." in seen:
        shutil.copyfile(os.environ["TEST_WIDE_REPLACEMENT"], os.environ["TEST_WIDE_OUTPUT"])
        os.write(fd, b"y")
        answered = True
    if answered and not quit and b"keep their own copy" in seen:
        time.sleep(0.2)
        os.write(fd, b"q")
        quit = True
else:
    os.kill(pid, 9)
_, code = os.waitpid(pid, 0)
sys.stdout.buffer.write(seen)
sys.exit(os.waitstatus_to_exitcode(code))
`;
  const media = join(root, "media");
  if (spawnSync("ffmpeg", ["-version"]).status !== 0) return t.skip("ffmpeg unavailable");
  spawnSync(process.execPath, [join(repo, "scripts", "link-media.mjs"), media], { stdio: "ignore", timeout: 120_000 });
  const out = join(root, "out");
  const replacement = join(repo, "share-link", "home", "wide.png");
  const output = join(out, "while-you-were-away-2026-wide.png");
  const r = await run("python3", ["-c", pty, process.execPath, entry, "--agent", "off", "--no-open", "--no-download", "--link", "--only-dirs", "--claude-dir", join(home, ".claude"), "--out-dir", out], {
    env: { ...env, NO_COLOR: "1", WYWO_LINK_ENDPOINT: `http://127.0.0.1:${server.address().port}`, TEST_THEN_AND_NOW: "1", TEST_MEDIA: media, TEST_RECAP_FIXTURE: join(repo, "fixtures", "recap.sample.json"), TEST_WIDE_REPLACEMENT: replacement, TEST_WIDE_OUTPUT: output },
    timeout: 30_000,
  });
  const screen = r.stdout.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
  assert.ok(readdirSync(out).some((f) => f.includes("then-and-now")), "the cards were made");
  assert.match(screen, /cards\s+wide, story and feed/, screen);
  assert.ok(!screen.includes("then-and-now"), screen);
  assert.ok(screen.includes("npx wywa --delete"), screen);
  assert.ok(got.slots.length > 0, "something was uploaded");
  assert.ok(readFileSync(output).equals(readFileSync(replacement)), "the card on disk was replaced at the prompt");
  assert.ok(Buffer.from(got.bodies[got.slots.indexOf("wide")], "latin1").equals(readFileSync(join(media, "card-wide.png"))), "the uploaded wide card must be the one listed");
  for (const size of ["1200x675", "1080x1920", "1080x1350"]) assert.ok(!got.bodies.includes(size), `the ${size} then-and-now card was uploaded`);
  assert.ok(!JSON.stringify(got.share).includes("then-and-now"));
});

test("Ctrl-C after the host publishes a link leaves a usable delete command", posixOnly, async (t) => {
  if (spawnSync("python3", ["-c", "import pty"]).status !== 0) return t.skip("python3 pty module unavailable");
  if (spawnSync("ffmpeg", ["-version"]).status !== 0) return t.skip("ffmpeg unavailable");
  const { root, env, home } = sandbox(t);
  const entry = installWithBinaries(root);
  const media = join(root, "media");
  await run(process.execPath, [join(repo, "scripts", "link-media.mjs"), media], { timeout: 120_000 });
  const server = await startLocal({ dir: join(root, "links"), home: null });
  const published = join(root, "published");
  let release;
  const reply = new Promise((resolve) => { release = resolve; });
  const handle = server.handler.fetch;
  server.handler.fetch = async (request) => {
    const response = await handle(request);
    if (request.url.endsWith("/commit") && response.ok) {
      writeFileSync(published, (await response.clone().json()).url);
      await reply;
    }
    return response;
  };
  t.after(async () => { release(); await server.close(); });
  const pty = String.raw`
import errno, os, pty, select, sys, time
marker, *command = sys.argv[1:]
pid, fd = pty.fork()
if pid == 0:
    os.execvp(command[0], command)
seen = b""
answered = stopped = False
deadline = time.monotonic() + 20
while time.monotonic() < deadline:
    if not stopped and os.path.exists(marker):
        os.write(fd, b"\x03")
        stopped = True
    if not select.select([fd], [], [], 0.05)[0]:
        continue
    try:
        data = os.read(fd, 65536)
    except OSError as e:
        if e.errno != errno.EIO: raise
        break
    if not data: break
    seen += data
    if not answered and b"n to cancel." in seen:
        os.write(fd, b"y")
        answered = True
else:
    os.kill(pid, 9)
_, status = os.waitpid(pid, 0)
sys.stdout.buffer.write(seen)
sys.exit(os.waitstatus_to_exitcode(status))
`;
  const r = await run("python3", ["-c", pty, published, process.execPath, entry,
    "--link", "--agent", "off", "--no-open", "--no-download", "--only-dirs", "--claude-dir", join(home, ".claude"), "--out-dir", join(root, "out"),
  ], { env: { ...env, NO_COLOR: "1", WYWO_LINK_ENDPOINT: server.url, TEST_MEDIA: media, TEST_RECAP_FIXTURE: join(repo, "fixtures", "recap.sample.json") }, timeout: 30_000 }).catch((e) => e);
  assert.equal(r.code, 130);
  const url = readFileSync(published, "utf8");
  assert.equal((await fetch(url)).status, 200, "the host published before Ctrl-C");
  const commands = [...r.stdout.matchAll(/npx wywa --delete (\S+) ([A-Za-z0-9_-]{43})/g)];
  assert.equal(commands.length, 1, "the terminal prints a delete command once");
  assert.equal(commands[0][1], url);
  await run(process.execPath, [entry, "--delete", url, commands[0][2]], { env: { ...env, WYWO_LINK_ENDPOINT: server.url }, timeout: 10_000 });
  assert.equal((await fetch(url)).status, 404);
});

test("a failed link commit reports whether the link might still be live", posixOnly, async (t) => {
  if (spawnSync("python3", ["-c", "import pty"]).status !== 0) return t.skip("python3 pty module unavailable");
  if (spawnSync("ffmpeg", ["-version"]).status !== 0) return t.skip("ffmpeg unavailable");
  const { root, env, home } = sandbox(t);
  const entry = installWithBinaries(root);
  const media = join(root, "media");
  await run(process.execPath, [join(repo, "scripts", "link-media.mjs"), media], { timeout: 120_000 });
  for (const mode of ["rejected", "deleted", "absent", "unconfirmed", "499"]) {
    await t.test(mode, async () => {
      const server = await startLocal({ dir: join(root, mode, "links"), home: null });
      const handle = server.handler.fetch;
      let cleanupStatus;
      const stillLive = mode === "unconfirmed" || mode === "499";
      server.handler.fetch = async (request) => {
        if (request.url.endsWith("/commit")) {
          if (mode === "rejected") return new Response(null, { status: 422 });
          assert.equal((await handle(request)).status, 200);
          return new Response(null, { status: mode === "499" ? 499 : 503 });
        }
        if (request.method === "DELETE") {
          if (mode === "rejected" || stillLive) return new Response(null, { status: cleanupStatus = 503 });
          if (mode === "absent") assert.equal((await handle(request)).status, 200);
          const response = await handle(request);
          cleanupStatus = response.status;
          return response;
        }
        return handle(request);
      };
      try {
        const transcript = join(root, `${mode}.txt`);
        const result = await run("python3", [join(cli, "scripts", "measure", "pty-term.py"),
          "--mode", "none", "--transcript", transcript, "--timeout", "8",
          "--send-on", "n to cancel.", "y", "--send-on", "The link failed", "q@100",
          "--", process.execPath, entry, "--link", "--agent", "off", "--no-open", "--no-download",
          "--only-dirs", "--claude-dir", join(home, ".claude"), "--out-dir", join(root, mode, "out"),
        ], { env: { ...env, NO_COLOR: "1", WYWO_LINK_ENDPOINT: server.url, TEST_MEDIA: media, TEST_RECAP_FIXTURE: join(repo, "fixtures", "recap.sample.json") }, timeout: 10_000 });
        assert.equal(JSON.parse(result.stdout).exit, 0);
        assert.equal(cleanupStatus, { rejected: 503, deleted: 200, absent: 404, unconfirmed: 503, 499: 503 }[mode]);
        const output = readFileSync(transcript, "utf8");
        const command = /npx wywa --delete (\S+) [A-Za-z0-9_-]{43}/.exec(output);
        assert.ok(command, "the delete command is printed before the failure");
        assert.equal((await fetch(command[1])).status, stillLive ? 200 : 404);
        const outcome = mode === "deleted" ? "The link was removed." : stillLive ? "Cleanup could not be confirmed; if the link went live, run the delete command above once you're back online." : "No link was published.";
        assert.ok(output.slice(command.index).includes(outcome), outcome);
      } finally {
        await server.close();
      }
    });
  }
});

function browserShim(root, env) {
  const shim = join(root, "browser");
  const snapshot = join(root, "opened.html");
  mkdirSync(shim);
  for (const launcher of ["open", "xdg-open"]) {
    writeFileSync(join(shim, launcher), '#!/bin/sh\ncp "$1" "$TEST_BROWSER_SNAPSHOT.tmp" && mv "$TEST_BROWSER_SNAPSHOT.tmp" "$TEST_BROWSER_SNAPSHOT"\n', { mode: 0o755 });
  }
  return { snapshot, env: { ...env, PATH: `${shim}${delimiter}${env.PATH}`, DISPLAY: ":9", TEST_BROWSER_SNAPSHOT: snapshot } };
}

async function proveReadingStartup(t, contended) {
  const { root, env, home } = sandbox(t);
  const entry = installWithBinaries(root);
  const out = join(home, "out");
  mkdirSync(join(home, ".claude", "projects"), { recursive: true });
  mkdirSync(out);
  writeFileSync(join(out, "story.html"), "previous story");
  if (contended) {
    const dead = spawnSync(process.execPath, ["-e", ""], { env, timeout: 5000 });
    assert.equal(dead.status, 0);
    writeFileSync(join(out, ".wywo-lock"), JSON.stringify({ ...await localOwner(), pid: dead.pid, startedAt: Date.now(), runId: randomUUID() }));
  }
  const browser = browserShim(root, env);
  const release = join(root, "release-scan");
  const trace = join(root, "startup-order");
  const preload = join(root, "trace-startup.mjs");
  writeFileSync(preload, `
    import cp from "node:child_process";
    import fs from "node:fs";
    import promises from "node:fs/promises";
    import { syncBuiltinESMExports } from "node:module";
    const watch = (call, event, matches) => (file, ...args) => {
      if (matches(file)) fs.appendFileSync(${JSON.stringify(trace)}, event + "\\n");
      return call(file, ...args);
    };
    fs.readFileSync = watch(fs.readFileSync, "prepare-page", (file) => String(file).endsWith("/page/story.html"));
    const nativeProbe = (file) => /\\/(ioreg|sysctl)$/.test(file);
    cp.execFileSync = watch(cp.execFileSync, "identity", nativeProbe);
    const namespace = (file) => file === "/proc/self/ns/pid";
    fs.readlinkSync = watch(fs.readlinkSync, "identity", namespace);
    promises.readlink = watch(promises.readlink, "identity", namespace);
    const spawn = watch(watch(cp.spawn, "identity", nativeProbe), "open", (file) => file === "open" || file === "xdg-open");
    cp.spawn = (file, ...args) => {
      const child = spawn(file, ...args);
      if (nativeProbe(file)) child.once("close", () => fs.appendFileSync(${JSON.stringify(trace)}, "probe-complete\\n"));
      return child;
    };
    if (process.platform === "linux") {
      const readlink = promises.readlink;
      promises.readlink = async (...args) => {
        const result = await readlink(...args);
        fs.appendFileSync(${JSON.stringify(trace)}, "probe-complete\\n");
        return result;
      };
    }
    syncBuiltinESMExports();
  `);
  const start = performance.now();
  const running = run(process.execPath, ["--import", preload, entry, "--out-dir", out, "--only-dirs", "--claude-dir", join(home, ".claude"), "--no-download", "--agent", "off"], { env: { ...browser.env, TEST_SCAN_RELEASE: release, TEST_PROMPTS: "1" }, timeout: 10_000 });
  running.catch(() => {});
  try {
    while (!existsSync(browser.snapshot) && performance.now() - start < 3000) await delay(20);
    const openedMs = Math.round(performance.now() - start);
    assert.ok(existsSync(browser.snapshot) && openedMs <= 3000, "the browser opener must run before the scan finishes and within 3 seconds");
    assert.match(readFileSync(browser.snapshot, "utf8"), /"state":"reading"/);
    assert.equal(readFileSync(join(out, "story.html"), "utf8"), "previous story");
    t.diagnostic(`reading page handed to the browser opener in ${openedMs} ms`);
  } finally {
    writeFileSync(release, "");
    await running;
  }
  assert.match(readFileSync(join(out, "story.html"), "utf8"), /"prompts":1/);
  const events = readFileSync(trace, "utf8").trim().split("\n");
  if (contended) {
    const prepare = events.indexOf("prepare-page");
    assert.ok(events.indexOf("identity") < prepare && prepare < events.indexOf("probe-complete"), events.join(", "));
    assert.ok(events.indexOf("open") > events.indexOf("probe-complete"), "the old lock is checked before opening");
  } else {
    assert.ok(events.indexOf("open") < events.indexOf("identity"), "the browser opens before identity is needed");
  }
  assert.ok(events.includes("identity"), "the run still records its identity");
  assert.ok(readdirSync(out).every((name) => !name.startsWith(".wywo-")), "successful rerun removed its reading page and lock");
}

test("a repeat run prepares the reading page while checking a contended lock", posixOnly, async (t) => {
  await t.test("uncontended output", (t) => proveReadingStartup(t, false));
  await t.test("existing dead output lock", (t) => proveReadingStartup(t, true));
});

test("empty or interrupted reruns and failed scans leave the previous run intact", posixOnly, async (t) => {
  const { root, env, home } = sandbox(t);
  const entry = installWithBinaries(root);
  const out = join(root, "out");
  const claude = join(home, ".claude");
  mkdirSync(join(claude, "projects"), { recursive: true });
  const args = [entry, "--from", "2026-01-01", "--to", "2026-03-31", "--agent", "off", "--no-download", "--only-dirs", "--claude-dir", claude, "--out-dir", out];
  const runCli = (vars, extra = []) => run(process.execPath, [...args, ...extra], { env: vars, timeout: 10_000 });
  await runCli({ ...env, TEST_PROMPTS: "1", TEST_THEN_AND_NOW: "1" }, ["--no-open"]);
  const original = readdirSync(out).map((name) => [name, readFileSync(join(out, name))]);
  const assertPreserved = () => {
    for (const [name, bytes] of original) assert.ok(readFileSync(join(out, name)).equals(bytes), name);
    assert.deepEqual(readdirSync(out), original.map(([name]) => name));
  };
  const browser = browserShim(root, env);
  const assertReading = async (running, state) => {
    const deadline = Date.now() + 2000;
    let path;
    while (Date.now() < deadline && running.child.exitCode === null) {
      const name = readdirSync(out).find((name) => /^\.wywo-reading-.*\.html$/.test(name));
      const file = name && join(out, name);
      let page;
      try { if (file) page = readFileSync(file, "utf8"); }
      catch (e) { if (e.code !== "ENOENT") throw e; }
      if (page?.includes(`"state":"${state}"`)) {
        path = file;
        break;
      }
      await delay(20);
    }
    assert.ok(path, `the browser can still read the ${state} state`);
    await delay(400);
    assert.match(readFileSync(path, "utf8"), new RegExp(`"state":"${state}"`));
  };
  await t.test("empty", async () => {
    const running = runCli(browser.env);
    running.catch(() => {});
    try { await assertReading(running, "failed"); }
    finally { await assert.rejects(running, (e) => e.code === 3 && /no coding-agent history found/.test(e.stderr)); }
    assertPreserved();
  });
  await t.test("empty imported recap", async () => {
    const imported = join(root, "empty.json");
    writeFileSync(imported, JSON.stringify({ schema: 1, period: { from: "2026-01-01", to: "2026-03-31" }, totals: { prompts: 0, sessions: 0 }, rhythm: {}, agentWork: { minutes: 0 } }));
    await assert.rejects(runCli(env, ["--recap", imported, "--no-open"]), { code: 3, stderr: "wywa: the recap has no coding-agent activity\n" });
    assertPreserved();
  });
  await t.test("failed", async () => {
    const running = runCli({ ...browser.env, TEST_SCAN_EXIT: "9" });
    running.catch(() => {});
    try { await assertReading(running, "failed"); }
    finally { await assert.rejects(running, (e) => e.code === 1 && /wywa: the scan failed \(exit 9\)\n$/.test(e.stderr)); }
    assertPreserved();
  });
  await t.test("interrupted", async () => {
    const started = join(root, "scan-started");
    const release = join(root, "release-scan");
    const running = runCli({ ...browser.env, TEST_SCAN_STARTED: started, TEST_SCAN_RELEASE: release });
    running.catch(() => {});
    try {
      const deadline = Date.now() + 3000;
      while (!existsSync(started) && Date.now() < deadline) await delay(20);
      assert.ok(existsSync(started));
      running.child.kill("SIGINT");
      await assertReading(running, "stopped");
      await assert.rejects(running, { code: 130 });
      assertPreserved();
    } finally {
      writeFileSync(release, "");
      await running.catch(() => {});
    }
  });
});

test("a locked run sweeps only files left by dead local owners", posixOnly, async (t) => {
  const { root, home, env } = sandbox(t);
  const entry = installWithBinaries(root);
  const out = join(root, "out");
  mkdirSync(out);
  const dead = spawnSync(process.execPath, ["-e", ""], { env, timeout: 5000 });
  assert.equal(dead.status, 0);
  const hostId = createHash("sha256").update(hostname()).digest("hex").slice(0, 16);
  const owner = `${hostId}-${dead.pid}`;
  const uuid = "11111111-1111-4111-8111-111111111111";
  const score = `.score-${owner}-abcdef`;
  const lock = `.wywo-lock.new-${owner}-abcdef`;
  const reading = `.wywo-reading-${owner}-${uuid}.html`;
  mkdirSync(join(out, score));
  writeFileSync(join(out, score, "score.wav"), "temporary data");
  const local = { ...await localOwner(), pid: dead.pid, startedAt: Date.now(), runId: randomUUID() };
  const legacyLock = join(out, ".wywo-lock.new-abcdef");
  const foreignLock = join(out, `.wywo-lock.new-${owner}-remote`);
  for (const [path, record] of [
    [join(out, lock), { pid: dead.pid, host: hostname(), startedAt: Date.now(), runId: uuid }],
    [legacyLock, { pid: dead.pid, host: hostname(), startedAt: Date.now() }],
    [foreignLock, { ...local, machine: "another-machine" }],
  ]) {
    mkdirSync(path);
    writeFileSync(join(path, "owner.json"), JSON.stringify(record));
  }
  writeFileSync(join(out, reading), "reading");
  writeFileSync(join(out, `${reading}.${uuid}.tmp`), "page staging");
  const live = `.score-${hostId}-${process.pid}-abcdef`;
  const foreignId = createHash("sha256").update("another-device").digest("hex").slice(0, 16);
  const remote = `.wywo-reading-${foreignId}-${dead.pid}-${uuid}.html`;
  const unknown = `.wywo-reading-${uuid}.html`;
  const user = `.score-${owner}-user12`;
  const alias = `.score-${owner}-symlnk`;
  mkdirSync(join(out, live));
  mkdirSync(join(out, user));
  writeFileSync(join(out, user, "notes.txt"), "user notes");
  writeFileSync(join(out, remote), "remote page");
  writeFileSync(join(out, unknown), "unknown owner");
  symlinkSync(join(out, user), join(out, alias));
  await assert.rejects(
    run(process.execPath, [entry, "--agent", "off", "--no-open", "--no-download",
      "--only-dirs", "--claude-dir", join(home, ".claude"), "--out-dir", out], { env, timeout: 10_000 }),
    (e) => e.code === 3 && /no coding-agent history found/.test(e.stderr),
  );
  assert.deepEqual(readdirSync(out), [live, remote, unknown, user, alias, ".wywo-lock.new-abcdef", basename(foreignLock)].sort());
  assert.ok(lstatSync(join(out, alias)).isSymbolicLink());
  assert.equal(readFileSync(join(out, user, "notes.txt"), "utf8"), "user notes");
});

test("replaying a recap replaces the stale recap and keeps other years and user files", posixOnly, async (t) => {
  const { root, env } = sandbox(t);
  const entry = installWithBinaries(root);
  const out = join(root, "out");
  const recap = join(root, "incoming.json");
  const document = { schema: 1, period: { from: "2026-01-01", to: "2026-03-31" }, totals: { prompts: 275 }, rhythm: {}, agentWork: { minutes: 0 } };
  writeFileSync(recap, JSON.stringify(document));
  mkdirSync(out);
  const keep = ["while-you-were-away-2025.mp4", "while-you-were-away-2025-then-and-now-wide.png", "while-you-were-away-2026-notes.png", "notes.txt", ".cards-1234"];
  for (const name of keep) writeFileSync(join(out, name), name);
  mkdirSync(join(out, ".still-1234"));
  writeFileSync(join(out, ".still-1234", "while-you-were-away-2025-first-frame.jpg"), "other year still");
  mkdirSync(join(out, ".clip-1234"));
  writeFileSync(join(out, ".clip-1234", "notes.txt"), "user notes");
  const dead = spawnSync(process.execPath, ["-e", ""], { env, timeout: 5000 });
  assert.equal(dead.status, 0);
  const orphan = `.cards-${dead.pid}-orphan`;
  const owner = { ...await localOwner(), pid: dead.pid };
  const partial = [
    [`.cards-${dead.pid}-part11`, ["card-1200x675.png.part", "then-and-now-1080x1920.png.part"]],
    [`.still-${dead.pid}-part11`, ["frame.png.part"]],
  ];
  const archives = [
    [".cards-999999"],
    [`.cards-${dead.pid}-legacy`],
    [`.cards-${process.pid}-active`, { ...owner, pid: process.pid }],
    [`.cards-${dead.pid}-remote`, { ...owner, host: "another-device" }],
    [`.cards-${dead.pid}-samehs`, { ...owner, machine: "another-machine" }],
    [`.cards-${dead.pid}-noiden`, { pid: dead.pid, host: hostname() }],
  ];
  const previousBoot = { ...owner, pid: process.pid, boot: "previous-boot" };
  const expired = [
    [`.cards-${dead.pid}-oldrem`, { ...owner, host: "another-device" }],
    [`.cards-${dead.pid}-oldunk`, { pid: dead.pid, host: hostname() }],
  ];
  for (const [dir, record] of [[orphan, owner], ...archives, ...expired]) {
    mkdirSync(join(out, dir));
    writeFileSync(join(out, dir, "card-1200x675.png"), dir);
    if (record) writeFileSync(join(out, dir, ".wywo-render-owner"), JSON.stringify(record));
  }
  const old = new Date(Date.now() - 25 * 60 * 60_000);
  for (const [dir] of expired) utimesSync(join(out, dir, ".wywo-render-owner"), old, old);
  const liveClip = join(out, `.clip-${process.pid}-asleep`);
  mkdirSync(liveClip);
  const liveClipFile = join(liveClip, "while-you-were-away-2026.mp4.part");
  writeFileSync(liveClipFile, "partial clip");
  const liveClipOwner = join(liveClip, ".wywo-render-owner");
  writeFileSync(liveClipOwner, JSON.stringify({ ...owner, pid: process.pid }));
  utimesSync(liveClipOwner, old, old);
  for (const [dir, names] of partial) {
    mkdirSync(join(out, dir));
    for (const name of names) writeFileSync(join(out, dir, name), "interrupted render");
    writeFileSync(join(out, dir, ".wywo-render-owner"), JSON.stringify(owner));
  }
  const reboots = [
    [`.cards-${process.pid}-reboot`, "card-1200x675.png"],
    [`.still-${process.pid}-reboot`, "frame.png.part"],
  ];
  const beforeBoot = new Date(Date.now() - 12 * 60_000);
  for (const [dir, name] of reboots) {
    mkdirSync(join(out, dir));
    writeFileSync(join(out, dir, name), "interrupted render from a previous boot");
    writeFileSync(join(out, dir, ".wywo-render-owner"), JSON.stringify(previousBoot));
    utimesSync(join(out, dir, ".wywo-render-owner"), beforeBoot, beforeBoot);
  }
  writeFileSync(join(out, "recap.json"), "old recap");
  writeFileSync(join(out, "while-you-were-away-2026-then-and-now-wide.png"), "old card");
  const userFile = join(out, "notes.txt");
  const legacyTemp = `data:text/javascript,${encodeURIComponent(`
    import { symlinkSync } from "node:fs";
    import os from "node:os";
    import { syncBuiltinESMExports } from "node:module";
    os.uptime = () => 600;
    syncBuiltinESMExports();
    const file = ${JSON.stringify(join(out, "recap.json"))};
    symlinkSync(${JSON.stringify(userFile)}, file + "." + process.pid + ".tmp");
  `)}`;
  const running = run(process.execPath, ["--import", legacyTemp, entry, "--recap", recap, "--out-dir", out, "--agent", "off", "--no-open", "--no-download"], { env, timeout: 10_000 });
  await running;
  await t.test("a live same-boot run keeps render scratch older than a day", () => {
    assert.ok(existsSync(liveClipFile), "the other run must keep its partial clip");
    assert.equal(readFileSync(liveClipFile, "utf8"), "partial clip");
  });
  assert.ok(lstatSync(join(out, `recap.json.${running.child.pid}.tmp`)).isSymbolicLink());
  for (const name of keep) assert.equal(readFileSync(join(out, name), "utf8"), name);
  assert.equal(readFileSync(join(out, ".still-1234", "while-you-were-away-2025-first-frame.jpg"), "utf8"), "other year still");
  assert.equal(readFileSync(join(out, ".clip-1234", "notes.txt"), "utf8"), "user notes");
  for (const [dir] of archives) assert.equal(readFileSync(join(out, dir, "card-1200x675.png"), "utf8"), dir);
  assert.ok(!existsSync(join(out, orphan)), "dead local render scratch is reclaimed");
  for (const [dir] of expired) assert.ok(!existsSync(join(out, dir)), "owned scratch older than 24 hours is reclaimed");
  const container = owner.namespace && owner.namespace !== "4026531836";
  for (const [dir] of reboots) {
    assert.equal(existsSync(join(out, dir)), Boolean(container), "only the machine's own PID namespace can reclaim scratch from a previous boot");
  }
  for (const [dir] of partial) assert.ok(!existsSync(join(out, dir)), `interrupted render scratch ${dir} is reclaimed`);
  assert.ok(!existsSync(join(out, "while-you-were-away-2026-then-and-now-wide.png")));
  assert.deepEqual(JSON.parse(readFileSync(join(out, "recap.json"), "utf8")), document);
  assert.deepEqual(JSON.parse(readFileSync(recap, "utf8")), document);
});

test("an empty scan exits 3 and leaves only a stopped page if a browser was opened", posixOnly, async (t) => {
  const { root, env, home } = sandbox(t);
  const entry = installWithBinaries(root);
  const claude = join(home, ".claude");
  const out = join(root, "new", "out");
  const quiet = join(root, "no-browser");
  const browser = browserShim(root, env);
  mkdirSync(join(claude, "projects"), { recursive: true });
  let errOpen;
  await assert.rejects(
    run(process.execPath, [entry, "--out-dir", out], { env: browser.env, timeout: 10_000 }),
    (e) => { errOpen = e; return e.code === 3; },
  );
  assert.equal(errOpen.stdout, "");
  assert.match(errOpen.stderr, /wywa: no coding-agent history found for \d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}\n      Try --from \d{4}-01-01/);
  assert.deepEqual(readdirSync(out), ["story.html"]);
  assert.match(readFileSync(join(out, "story.html"), "utf8"), /"state":"failed"/);

  let errQuiet;
  await assert.rejects(
    run(process.execPath, [entry, "--no-open", "--out-dir", quiet], { env, timeout: 10_000 }),
    (e) => { errQuiet = e; return e.code === 3; },
  );
  assert.equal(errQuiet.stdout, "");
  assert.equal(errQuiet.stderr, errOpen.stderr);
  assert.ok(!existsSync(quiet));

  if (spawnSync("python3", ["-c", "import pty"]).status !== 0) return;
  const transcript = join(root, "empty.txt");
  const terminal = await run("python3", [join(cli, "scripts", "measure", "pty-term.py"), "--mode", "none", "--transcript", transcript, "--", process.execPath, entry, "--no-open", "--only-dirs", "--claude-dir", claude, "--pi-dir", join(home, "missing-pi"), "--out-dir", quiet], { env: { ...env, NO_COLOR: "1" }, timeout: 10_000 });
  assert.equal(JSON.parse(terminal.stdout).exit, 3);
  const output = readFileSync(transcript, "utf8");
  assert.match(output, /No coding-agent history found for/);
  assert.match(output, /wywa looked in ~\/\.claude, ~\/missing-pi\./);
  assert.match(output, /--claude-dir/);
  assert.ok(!output.includes("~/.codex"));
});

test("a prompts-only scan preserves a project name split across engine output chunks", posixOnly, async (t) => {
  const { root, env, home } = sandbox(t);
  const entry = installWithBinaries(root);
  const out = join(home, "out");
  await run(process.execPath, [entry, "--no-open", "--out-dir", out], { env: { ...env, TEST_PROMPTS: "4", TEST_SPLIT_UTF8: "1" }, timeout: 10_000 });
  const recap = JSON.parse(readFileSync(join(out, "recap.json"), "utf8"));
  assert.deepEqual(recap.totals, { prompts: 4, sessions: 0 });
  assert.equal(recap.projects[0].label, "café");
  assert.ok(existsSync(join(out, "story.html")));
});

test("over SSH it serves the story by default and offers one-key terminal playback only when the terminal draws images", posixOnly, async (t) => {
  if (spawnSync("python3", ["-c", "import pty"]).status !== 0) return t.skip("python3 pty module unavailable");
  const { root, env, home } = sandbox(t);
  const entry = installWithBinaries(root);
  mkdirSync(join(home, ".claude", "projects"), { recursive: true });
  for (const [name, ssh, flags, queries, expectPrompt, pressP] of [
    ["connection", { SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22" }, [], 1, false, false],
    ["tty", { SSH_TTY: "/dev/pts/3" }, [], 1, false, false],
    ["images", { SSH_TTY: "/dev/pts/3", TEST_PLAYS: "1" }, [], 2, true, true],
    ["here", { SSH_TTY: "/dev/pts/3" }, ["--here"], 1, false, false],
  ]) {
    await t.test(name, async () => {
      const out = join(home, name);
      const transcript = join(root, `${name}.txt`);
      const playLog = join(root, `${name}.play.log`);
      const ptyArgs = pressP
        ? [
          "--mode", "none",
          "--send-on", "What did yours run", "",
          "--send-on", "p  play here", "p",
          "--send-on", "a=q,t=d", "",
          "--send-on", "Back. Press a key.", "q",
          "--transcript", transcript,
          "--late-reply-ms", "700",
        ]
        : [
          "--mode", "none",
          "--quit-after", "What did yours run",
          "--transcript", transcript,
          "--late-reply-ms", "700",
        ];
      const r = await run("python3", [join(cli, "scripts", "measure", "pty-term.py"), ...ptyArgs, "--", process.execPath, entry, "--no-download", "--out-dir", out, ...flags], {
        env: { ...env, ...ssh, TEST_PLAY_RAN: playLog, WYWO_TAILSCALE_BIN: "off", TEST_PROMPTS: "1", NO_COLOR: "1" },
        timeout: 10_000,
      });
      const result = JSON.parse(r.stdout);
      assert.equal(result.exit, 0);
      const bytes = readFileSync(transcript);
      const drainMark = pressP ? bytes.lastIndexOf("Back. Press a key.") : bytes.indexOf("  Your story is ready");
      assert.ok(Number.isInteger(result.lateReplyAtByte) && result.lateReplyAtByte <= drainMark, "the reply must drain before the terminal returns to the next screen");
      const output = bytes.toString("utf8");
      assert.equal(output.split("a=q,t=d").length - 1, queries, name);
      assert.doesNotMatch(output, /\?62;4c|6;20;10t/);
      assert.match(output, /recap\.json is private: it holds your project names/);
      assert.match(output, /Two ways to watch it from your laptop:/, name);
      assert.match(output, /ssh -N -L \d+:127\.0\.0\.1:\d+ [^\s@]+@[^\s]+/, name);
      assert.match(output, /http:\/\/127\.0\.0\.1:\d+\/\?t=t[A-Za-z0-9_-]+/, name);
      assert.match(output, /Stopped sharing the story\./, name);
      if (expectPrompt) {
        assert.match(output, /press p to play the clip in this terminal instead/, name);
        assert.match(output, /p  play here/, name);
        assert.ok(existsSync(playLog) && readFileSync(playLog, "utf8").includes("play"), "pressing p must play the clip in the terminal");
      } else {
        assert.doesNotMatch(output, /press p to play the clip in this terminal instead/, name);
        assert.doesNotMatch(output, /p  play here/, name);
        assert.equal(existsSync(playLog) && name !== "here", false, "must not launch player without graphics or --here");
      }
      assert.ok(existsSync(join(out, "story.html")));
    });
  }
});

test("consent leaves the key bar and share work running, and only a yes starts model calls", posixOnly, async (t) => {
  if (spawnSync("python3", ["-c", "import pty"]).status !== 0) return t.skip("python3 pty module unavailable");
  const { root, env } = sandbox(t);
  const entry = installWithBinaries(root);
  const agents = join(root, "agents");
  mkdirSync(agents);
  for (const agent of ["claude", "codex"]) {
    const auth = agent === "claude" ? "auth status" : "login status";
    writeFileSync(join(agents, agent), `#!/bin/sh
. "$(dirname "$0")/control"
if [ "$*" = "${auth}" ]; then
  if [ -n "$TEST_AGENT_AUTH" ]; then touch "$TEST_AGENT_AUTH"; fi
  if [ -n "$TEST_SCAN_STARTED" ]; then
    for i in 1 2 3 4 5 6 7 8 9 10; do
      [ ! -f "$TEST_SCAN_STARTED" ] || break
      sleep 0.1
    done
    [ -f "$TEST_SCAN_STARTED" ] || exit 1
  fi
  echo '${agent === "claude" ? '{"loggedIn":true}' : "Logged in using ChatGPT"}'
  exit 0
fi
if [ -n "$TEST_AGENT_PIDS" ]; then
  exec python3 -c 'import os, signal; signal.signal(signal.SIGTERM, signal.SIG_IGN); open(os.environ["TEST_AGENT_PIDS"], "a").write(str(os.getpid()) + "\\n"); signal.pause()'
fi
if [ -n "$TEST_FACTS_SENT" ]; then
  cat > "$TEST_FACTS_SENT"
  echo '{"structured_output":{"tagline":{"text":"Paper Moon set the pace.","facts":[]},"scenes":{"out":{"text":"Orchard Bells ran the longest.","facts":[]},"built":{"text":"project 3 took the lead.","facts":[]}},"portrait":null,"projectSummaries":[{"label":"Paper Moon","text":"It set the pace.","facts":[]},{"label":"Orchard Bells","text":"There was a long run.","facts":[]},{"label":"project 3","text":"There was a long run.","facts":[]}]}}'
  exit 0
fi
touch "$TEST_AGENT_CALLED"
exit 1
`, { mode: 0o755 });
  }
  const pager = join(agents, "preview-pager");
  writeFileSync(pager, `#!/usr/bin/env python3
import os, stat, sys
assert stat.S_IMODE(os.stat(sys.argv[1]).st_mode) == 0o600
with open(sys.argv[1]) as f:
    text = f.read()
assert "Instructions" in text
if os.environ.get("TEST_CODEX_PREVIEW"):
    assert "Message sample for codex to codex, only if wywa verifies its service when it is sent" in text
    assert '"context":"The settings page now has a dark mode."' in text, "the preview shows the context sent with each message"
if "TEST_FACTS_VIEWED" in os.environ:
    with open(os.environ["TEST_FACTS_VIEWED"], "w") as f:
        f.write(text)
print("Preview pager started", flush=True)
assert sys.stdin.readline().strip() == "q"
print("Preview pager closed", flush=True)
`, { mode: 0o755 });
  const pty = String.raw`
import errno, os, pty, select, sys, termios, time
mode, *cmd = sys.argv[1:]
pid, fd = pty.fork()
if pid == 0:
    os.execvpe(cmd[0], cmd, os.environ)
seen = b""
pressed = False
quit = False
closed_pager = False
approved_tier = False
interrupted = False
picked = False
declined = False
deadline = time.monotonic() + 8
while time.monotonic() < deadline:
    if mode in ("active-interrupt", "active-quit") and pressed and not interrupted:
        pids = os.environ["TEST_AGENT_PIDS"]
        if os.path.exists(pids) and len(open(pids).read().splitlines()) >= 3:
            os.write(fd, b"\x03" if mode == "active-interrupt" else b"q")
            interrupted = True
    # B1: answer only once the cards and both clips are made, with the question still the last thing on screen.
    if mode == "share-first" and not pressed and b"Choose y, p, n or v. Enter means no." in seen:
        done = os.environ["TEST_SHARE_DONE"]
        lines = open(done).read().split() if os.path.exists(done) else []
        if lines.count("cards") == 1 and lines.count("clip") == 2:
            assert b"What did yours run" not in seen, "the summary must wait for the answer"
            os.write(fd, b"n")
            pressed = True
    if not select.select([fd], [], [], 0.1)[0]:
        continue
    try:
        data = os.read(fd, 65536)
    except OSError as e:
        if e.errno != errno.EIO: raise
        break
    if not data: break
    seen += data
    if not pressed and b"Choose y, p, n or v. Enter means no." in seen:
        key = {"esc":b"\x1b", "enter":b"\r", "empty":b"v", "interrupt":b"\x03", "active-interrupt":b"y", "active-quit":b"y", "pager":b"v", "tier-1":b"v"}.get(mode)
        if key:
            os.write(fd, key)
            if mode == "empty": open(os.environ["TEST_SCAN_RELEASE"], "w").close()
            pressed = True
        elif mode == "here" and b"What did yours run" in seen:
            pressed = True
    if mode == "saved-off" and not pressed and b"a  agent notes" in seen and b"What did yours run" in seen:
        assert not os.path.exists(os.environ["TEST_AGENT_AUTH"]), "signed-in status ran while agent notes was off"
        os.write(fd, b"a")
        pressed = True
    if mode == "saved-off" and pressed and not picked and b"Choose 1, 2 or n." in seen:
        os.write(fd, b"1")
        picked = True
    if picked and not declined and b"Choose y, p, n or v. Enter means no." in seen:
        os.write(fd, b"n")
        declined = True
    if declined and not quit and b"Agent notes: off.\r\n" in seen:
        time.sleep(0.1)
        os.write(fd, b"q")
        quit = True
    if mode in ("pager", "tier-1") and not closed_pager and b"Preview pager started" in seen:
        time.sleep(0.2)
        os.write(fd, b"q\r")
        closed_pager = True
    if closed_pager and b"Preview pager closed" in seen and b"Choose y, p, n or v. Enter means no." in seen.split(b"Preview pager closed", 1)[1] and not approved_tier:
        os.write(fd, b"p" if mode == "tier-1" else b"n")
        approved_tier = True
    if mode == "tier-1" and approved_tier and not quit:
        story = os.path.join(os.environ["HOME"], "out", "story.html")
        if os.path.exists(story) and b"Paper Moon set the pace." in open(story, "rb").read() and b"What did yours run" in seen:
            os.write(fd, b"q")
            quit = True
    if mode == "pager" and approved_tier and not quit and b"What did yours run" in seen:
        time.sleep(0.15)
        os.write(fd, b"q")
        quit = True
    if pressed and not quit and mode in ("esc", "enter", "here", "share-first") and b"What did yours run" in seen:
        time.sleep(0.15)
        os.write(fd, b"q")
        quit = True
else:
    os.kill(pid, 9)
_, code = os.waitpid(pid, 0)
sys.stdout.buffer.write(seen)
if mode in ("interrupt", "active-interrupt", "active-quit"):
    canonical_and_echo = termios.ICANON | termios.ECHO
    assert termios.tcgetattr(fd)[3] & canonical_and_echo == canonical_and_echo, "terminal left in raw mode"
    assert b"\x1b[?25h" in seen, "cursor not restored"
sys.exit(os.waitstatus_to_exitcode(code))
`;
  for (const name of ["esc", "enter", "here", "empty", "interrupt", "active-interrupt", "active-quit", "pipe", "pager", "tier-1", "saved-off", "share-first"]) {
    await t.test(name, (t) => {
      const home = join(root, name);
      const out = join(home, "out");
      const release = join(home, "release-scan");
      const call = join(home, "model-was-called");
      mkdirSync(join(home, ".claude", "projects"), { recursive: true });
      const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !/PROXY$|^ANTHROPIC_|^CLAUDE|^OPENAI_|^CODEX/i.test(k)));
      const vars = { ...clean, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, ".config"),
        PATH: agents + delimiter + env.PATH, TEST_AGENT_CALLED: call, NO_COLOR: "1", TEST_PROMPTS: name === "empty" ? "0" : "1" };
      for (const key of ["CLAUDECODE", "CODEX_THREAD_ID", "T3CODE_THREAD_ID"]) delete vars[key];
      if (name === "empty" || name === "interrupt") vars.TEST_SCAN_RELEASE = release;
      if (name === "enter") vars.TEST_SCAN_STARTED = join(home, "scan-started");
      // B1: the cards and both clips are made while the smarter-mode question is still open; the driver answers only then.
      if (name === "share-first") vars.TEST_SHARE_DONE = join(home, "share-done");
      if (name === "pager" || name === "tier-1") {
        vars.PAGER = pager;
        vars.TEST_RECAP_FIXTURE = join(repo, "fixtures", "recap.sample.json");
      }
      if (name === "pager") {
        vars.TEST_CODEX_PREVIEW = "1";
        vars.TEST_SAMPLE_FIXTURE = join(home, "sample.json");
        writeFileSync(vars.TEST_SAMPLE_FIXTURE, JSON.stringify([{ agent: "codex", text: "Could you update the settings page?", context: "The settings page now has a dark mode." }]));
      }
      const settings = join(vars.XDG_CONFIG_HOME, "wywo", "settings.json");
      if (name === "saved-off") {
        vars.TEST_AGENT_AUTH = join(home, "auth-probed");
        mkdirSync(join(vars.XDG_CONFIG_HOME, "wywo"), { recursive: true });
        writeFileSync(settings, JSON.stringify({ agent: { agent: "off", agents: [], tier: 0 } }));
      }
      if (name === "tier-1") {
        const recap = JSON.parse(readFileSync(vars.TEST_RECAP_FIXTURE, "utf8"));
        recap.projects = [
          { ...recap.projects[0], label: "Paper Moon", sources: ["claude-code"] },
          { ...recap.projects[1], label: "Orchard Bells", sources: ["codex"], stack: ["swift"] },
          { ...recap.projects[1], label: "project 2", sources: ["pi"] },
          { ...recap.projects[1], label: "A Legacy Project" },
        ];
        recap.agentWork.longestRun.projectLabel = "Orchard Bells";
        vars.TEST_RECAP_FIXTURE = join(home, "recap-fixture.json");
        vars.TEST_FACTS_VIEWED = join(home, "viewed.txt");
        vars.TEST_FACTS_SENT = join(home, "sent.txt");
        writeFileSync(vars.TEST_RECAP_FIXTURE, JSON.stringify(recap));
      }
      if (name.startsWith("active-")) {
        vars.TMPDIR = join(home, "tmp");
        vars.TMP = vars.TEMP = vars.TMPDIR;
        mkdirSync(vars.TMPDIR);
        vars.TEST_RECAP_FIXTURE = join(repo, "fixtures", "recap.sample.json");
        vars.TEST_SAMPLE_FIXTURE = join(home, "sample.json");
        vars.TEST_AGENT_PIDS = join(home, "agent-pids");
        writeFileSync(vars.TEST_SAMPLE_FIXTURE, JSON.stringify(Array.from({ length: 300 }, (_, i) => ({
          agent: i < 151 ? "claude" : "codex",
          text: "Could you update the settings page?",
        }))));
      }
      // The agents run with wywa's own environment, so they read what this run tells them from a file beside them.
      writeFileSync(join(agents, "control"), Object.entries(vars).filter(([k]) => k.startsWith("TEST_")).map(([k, v]) => `export ${k}=${JSON.stringify(v)}\n`).join(""));
      const args = [process.execPath, entry, "--no-open", "--no-download", "--out-dir", out];
      if (name === "here") args.push("--here");
      const r = name === "pipe" ? spawnSync(args[0], args.slice(1), { env: vars, encoding: "utf8", timeout: 10_000 })
        : spawnSync("python3", ["-c", pty, name, ...args], { env: vars, encoding: "utf8", timeout: 10_000 });
      if (name.startsWith("active-")) {
        const pids = readFileSync(vars.TEST_AGENT_PIDS, "utf8").trim().split("\n").map(Number);
        t.after(() => {
          for (const pid of pids) { try { process.kill(pid, "SIGKILL"); } catch {} }
        });
        assert.equal(pids.length, 3, "the queued call must never start");
        for (const pid of pids) assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
        assert.deepEqual(readdirSync(vars.TMPDIR), [], "the agent working folders and response schemas must be gone");
        assert.ok(!existsSync(join(home, ".cache", "wywo")), "an interrupted response must never be cached");
      }
      assert.equal(r.status, name.endsWith("interrupt") ? 130 : name === "empty" ? 3 : 0, r.stderr + r.stdout);
      assert.ok(!existsSync(call));
      if (name === "saved-off") assert.ok(existsSync(vars.TEST_AGENT_AUTH));
      if (name === "pipe") assert.doesNotMatch(r.stdout, /Choose y, p, n or v/);
      else assert.match(r.stdout, /Claude Code and Codex are signed in here\./);
      if (name === "pager") assert.match(r.stdout, /Preview pager closed/);
      if (["enter", "pager", "saved-off", "share-first"].includes(name)) assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")).agent, { agent: "off", agents: [], tier: 0 });
      else if (name === "tier-1") {
        assert.match(r.stdout, /if wywa can't confirm that service, it sends nothing/);
        const viewed = readFileSync(vars.TEST_FACTS_VIEWED, "utf8").split("Facts for claude with project names (p)")[1];
        const sent = readFileSync(vars.TEST_FACTS_SENT, "utf8");
        assert.equal(viewed.split("\n\nInput\n")[1].split("\n\nResponse schema\n")[0], sent);
        assert.doesNotMatch(sent, /Orchard Bells|A Legacy Project|swift|"project 2"/);
        const pack = JSON.parse(sent.split("\n\n").at(-1));
        assert.deepEqual(pack.projects.map(({ label }) => label), ["Paper Moon", "project 3", "project 4", "project 5"]);
        assert.deepEqual(Object.keys(pack.projects[1]).sort(), ["aloneSharePct", "facts", "hoursWorked", "label", "prompts", "sessions"]);
        const page = readFileSync(join(out, "story.html"), "utf8");
        const { data } = JSON.parse(page.match(/<script id="wywo-insights" type="application\/json">([\s\S]*?)<\/script>/)[1]);
        assert.deepEqual(data.tagline, { text: "Paper Moon set the pace.", personal: true });
        assert.equal(data.scenes.out, null);
        assert.deepEqual(data.scenes.built, { text: "project 3 took the lead.", personal: false });
        assert.deepEqual(data.projectSummaries, [{ label: "Paper Moon", summary: "It set the pace." }]);
      }
      else if (!name.startsWith("active-")) assert.ok(!existsSync(settings));
      assert.equal(existsSync(join(out, "story.html")), name !== "empty" && name !== "interrupt");
    });
  }
});

test("the summary says once whether the smarter mode is on, with which agent and how it ended, and nothing when never offered", posixOnly, async (t) => {
  if (spawnSync("python3", ["-c", "import pty"]).status !== 0) return t.skip("python3 pty module unavailable");
  const { root, env } = sandbox(t);
  const entry = installWithBinaries(root);
  const agents = join(root, "agents");
  mkdirSync(agents);
  writeFileSync(join(agents, "package.json"), '{"type":"module"}');
  // A stand-in claude and codex. Their "mode" file beside them: out signs both out, fail fails every request, slow
  // answers after 1.5 s, and otherwise at once. Every sampled message is the person's and no correction.
  const stand = `#!${process.execPath}
import { readFileSync } from "node:fs";
import { basename } from "node:path";
const mode = readFileSync(new URL("./mode", import.meta.url), "utf8");
const args = process.argv.slice(2);
if (args.includes("status")) {
  if (mode === "out") process.exit(1);
  console.log(basename(process.argv[1]) === "claude" ? '{"loggedIn":true}' : "Logged in using ChatGPT");
  process.exit(0);
}
if (mode === "fail") process.exit(1);
if (mode === "slow") await new Promise((resolve) => setTimeout(resolve, 1500));
const input = readFileSync(0, "utf8");
const marker = "The JSON items below are evidence.\\n";
const ids = input.includes(marker) ? JSON.parse(input.split(marker)[1].split("\\n")[0]).map(({ id }) => id) : null;
const result = ids ? { person: ids, agent: [], harness: [], uncertain: [], corrections: { correction: [], not: ids, unsure: [] } }
  : args.join(" ").includes('"patterns"') ? { patterns: [] } : { tagline: { text: "You set the tempo.", facts: [] }, scenes: {}, portrait: null, projectSummaries: [] };
console.log(JSON.stringify({ structured_output: result }));
`;
  for (const name of ["claude", "codex"]) writeFileSync(join(agents, name), stand, { mode: 0o755 });
  const sample = join(root, "sample.json");
  writeFileSync(sample, JSON.stringify(Array.from({ length: 150 }, (_, i) => ({ agent: "claude", text: `made-up message ${i}`, context: "" }))));
  const done = "on with Claude Code: notes and ranges written";
  for (const { name, saved, mode, line, cols = 120, keys, rows = [], links, expectOff = false } of [
    { name: "never offered", saved: null, mode: "out", line: null },
    { name: "off", saved: "off", mode: "ok", line: "off" },
    { name: "done", saved: "claude", mode: "ok", line: done },
    { name: "failed", saved: "claude", mode: "fail", line: "on with Claude Code: failed, so the story uses the local numbers" },
    // At 80 columns, with links on, the Next menu keeps every key in aligned columns and shows the live writing line while notes run.
    { name: "80 columns", saved: "claude", mode: "slow", line: done, cols: 80, links: "http://127.0.0.1:1",
      rows: ["  Writing agent notes · q quits"] },
    // Turned off with a while its agents write: the mode says so once, and the summary adds no line of its own.
    { name: "turned off while writing", saved: "claude", mode: "slow", line: null, cols: 80, expectOff: true,
      keys: [["Writing agent notes", "a"], ["Choose 1, 2 or n.", "n"], ["Agent notes are off.", "q"]] },
    // Pressing Enter at the two-agent picker keeps the current setting instead of turning notes off.
    { name: "Enter keeps current setting", saved: "claude", mode: "slow", line: done, cols: 80,
      keys: [["Writing agent notes", "a"], ["Choose 1, 2 or n.", "\r"], ["Agent notes  ", "q"]] },
  ]) {
    await t.test(name, async () => {
      const home = join(root, name.replaceAll(" ", "-"));
      const config = join(home, ".config");
      mkdirSync(join(config, "wywo"), { recursive: true });
      if (saved) writeFileSync(join(config, "wywo", "settings.json"), JSON.stringify({ agent: { agent: saved, agents: saved === "off" ? [] : [saved], tier: 0 } }));
      writeFileSync(join(agents, "mode"), mode);
      const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !/PROXY$|^ANTHROPIC_|^CLAUDE|^OPENAI_|^CODEX|^T3CODE_THREAD_ID$/i.test(k)));
      const vars = { ...clean, HOME: home, XDG_CONFIG_HOME: config, XDG_CACHE_HOME: join(home, ".cache"), PATH: agents + delimiter + env.PATH, NO_COLOR: "1",
        TEST_RECAP_FIXTURE: join(repo, "fixtures", "recap.sample.json"), TEST_SAMPLE_FIXTURE: sample, ...(links && { WYWO_LINK_ENDPOINT: links }) };
      const transcript = join(home, "terminal.txt");
      const send = keys ?? (mode === "slow" ? [[line ? "Agent notes  " : "Press a key.", "q"], ["Press q again", "q"]] : [["Press a key.", "q@300"]]);
      const r = await run("python3", [join(cli, "scripts", "measure", "pty-term.py"), "--mode", "none", "--transcript", transcript, "--timeout", "15", "--cols", String(cols),
        ...send.flatMap(([text, key]) => ["--send-on", text, key]),
        "--", process.execPath, entry, "--no-open", "--no-download", "--out-dir", join(home, "out")], { env: vars, timeout: 20_000 }).catch((e) => e);
      assert.equal(JSON.parse(r.stdout).exit, 0, readFileSync(transcript, "utf8"));
      const output = readFileSync(transcript, "utf8");
      // What each row of the terminal last showed: the status row is redrawn in place after a carriage return.
      const shown = output.split("\n").flatMap((l) => l.split("\r").filter(Boolean).map((part) => part.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").trimEnd()));
      const said = output.split("\n").map((l) => l.split("\r").filter(Boolean).at(-1)?.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").trimEnd() ?? "").filter((l) => l.includes("  Agent notes  ")).map((l) => l.slice(l.indexOf("  Agent notes  ")));
      assert.deepEqual(said, line ? [`  Agent notes  ${line}`] : [], output);
      assert.equal(output.includes("a  agent notes"), name !== "never offered", "the a key is named agent notes");
      assert.doesNotMatch(output, /smarter mode/i, "terminal output never says smarter mode");
      for (const row of rows) assert.ok(shown.includes(row), `${row}\n${shown.filter((l) => l.includes("Writing agent notes")).join("\n")}`);
      assert.deepEqual(shown.filter((l) => l.includes("Writing agent notes") && l.length >= cols), [], "live rows that would wrap");
      if (keys) {
        for (const l of shown.filter((row) => row.includes("Choose 1, 2 or n.") || row.includes("Agent notes are on with"))) {
          assert.ok(l.length <= cols, `picker line exceeds ${cols} cols: ${l}`);
        }
      }
      if (expectOff) assert.equal(output.split("Agent notes are off.").length - 1, 1, output);
    });
  }
});

test("the post keys upload just the wide card, reuse links, and fall back without waiting on an unavailable host", posixOnly, async (t) => {
  if (spawnSync("ffmpeg", ["-version"]).status !== 0) return t.skip("ffmpeg unavailable");
  if (spawnSync("python3", ["-c", "import pty"]).status !== 0) return t.skip("Python PTY unavailable");
  const { root, env } = sandbox(t);
  const entry = installWithBinaries(root);
  const media = join(root, "media");
  const shim = join(root, "shims");
  mkdirSync(shim);
  for (const name of ["open", "xdg-open"]) {
    writeFileSync(join(shim, name), '#!/bin/sh\nprintf "%s\\n" "$1" >> "$TEST_OPENED"\n', { mode: 0o755 });
  }
  for (const name of ["osascript", "xclip"]) {
    writeFileSync(join(shim, name), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$TEST_COPIED"\n', { mode: 0o755 });
  }
  await run(process.execPath, [join(repo, "scripts/link-media.mjs"), media], { timeout: 120_000 });
  const recap = join(root, "recap.json");
  writeFileSync(recap, JSON.stringify({
    schema: 1, period: { from: "2026-01-01", to: "2026-03-01" }, totals: { prompts: 17 }, rhythm: {},
    agentWork: { minutes: 6060, minutesAlone: 120 }, fleet: { peakParallel: { sessions: 2 } },
    archetype: { id: "foreman" }, coverage: { partial: true, agentWorkFrom: "2026-02-01" },
  }));
  const post = "While I was AFK, my agents worked 2 hours without me, 2 at once at their peak.\nMy constellation: The Conductor.\n\nWhat did yours run while you were away? npx wywa";

  for (const mode of ["card", "card-no", "card-enter", "l", "--link", "rejected", "timeout", "off", "non-TTY"]) {
    await t.test(mode, async () => {
      const out = join(root, mode);
      const transcript = `${out}.txt`;
      const opened = `${out}.opened`;
      const copied = `${out}.copied`;
      const full = mode === "l" || mode === "--link";
      const declinedPreview = mode === "card-no" || mode === "card-enter";
      const live = mode === "card" || full;
      const requests = [];
      let local;
      const endpoint = createServer(async (req, res) => {
        const parts = [];
        for await (const chunk of req) parts.push(chunk);
        const data = Buffer.concat(parts);
        requests.push({ path: req.url, method: req.method, data });
        if (mode === "rejected") return res.writeHead(503).end();
        if (mode === "timeout") return;
        const result = await local.handler.fetch(new Request(`${host}${req.url}`, {
          method: req.method, headers: req.headers, ...(data.length ? { body: data } : {}),
        }));
        res.writeHead(result.status, Object.fromEntries(result.headers)).end(Buffer.from(await result.arrayBuffer()));
      });
      await new Promise((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
      const host = `http://127.0.0.1:${endpoint.address().port}`;
      const vars = {
        ...env, DISPLAY: ":9", WAYLAND_DISPLAY: "", NO_COLOR: "1", TERM: "xterm",
        PATH: shim + delimiter + env.PATH, WYWO_LINK_ENDPOINT: mode === "off" ? "off" : host,
        TEST_OPENED: opened, TEST_COPIED: copied, TEST_MEDIA: media,
      };
      const args = [entry, "--recap", recap, "--out-dir", out, "--agent", "off", "--no-open", "--no-download"];
      try {
        if (live || declinedPreview) local = await startLocal({ dir: `${out}.links`, home: null, origin: host });
        if (mode === "non-TTY") {
          await run(process.execPath, args, { env: vars, timeout: 10_000 });
          const page = readFileSync(join(out, "story.html"), "utf8");
          assert.doesNotMatch(page, /"postPort"/);
          assert.deepEqual(requests, []);
          assert.equal(existsSync(opened), false);
          return;
        }
        const previewAnswer = mode === "card-no" ? "n" : mode === "card-enter" ? "\r" : "y";
        const keys = full
          ? [
              ...(mode === "l" ? ["--send-on", "What did yours run", "l"] : []),
              "--send-on", "n to cancel.", "y",
              "--send-on", "keep their own copy", "x@100",
            ]
          : mode === "off"
            ? ["--send-on", "What did yours run", "x"]
            : ["--send-on", "What did yours run", "x", "--send-on", "Enter means no.", previewAnswer];
        const alsoB = live || declinedPreview;
        const result = await run("python3", [join(cli, "scripts/measure/pty-term.py"), "--mode", "none",
          "--transcript", transcript, "--timeout", "12", ...keys,
          ...(alsoB ? ["--send-on", "X is open with your post written.", "b"] : []),
          "--quit-after", `${alsoB ? "Bluesky" : "X"} is open with your post written.`,
          "--", process.execPath, ...args, ...(mode === "--link" ? ["--link"] : []),
        ], { env: vars, timeout: 15_000 });
        const screen = readFileSync(transcript, "utf8");
        assert.equal(JSON.parse(result.stdout).exit, 0, screen);
        const targets = readFileSync(opened, "utf8").trim().split("\n");
        if (declinedPreview) {
          assert.equal(requests.length, 0, "declining preview must upload nothing");
          assert.equal([...screen.matchAll(/Post with a preview card\?/g)].length, 1, "preview question asked only once per run");
          assert.deepEqual(targets, [
            `https://x.com/intent/post?text=${encodeURIComponent(post)}`,
            `https://bsky.app/intent/compose?text=${encodeURIComponent(post)}`,
          ]);
          assert.match(readFileSync(copied, "utf8"), /2026-wide\.png/);
          assert.doesNotMatch(screen, /npx wywa --delete/);
          return;
        }
        if (!live) {
          assert.deepEqual(targets, [`https://x.com/intent/post?text=${encodeURIComponent(post)}`]);
          assert.match(readFileSync(copied, "utf8"), /2026-wide\.png/);
          assert.match(screen, /Paste the card: it's on your clipboard\./);
          assert.equal(requests.length, mode === "off" ? 0 : 1);
          assert.doesNotMatch(screen, /npx wywa --delete/);
          return;
        }
        const [created] = requests;
        assert.equal(created.method, "POST");
        assert.equal(created.path, "/api/links");
        const upload = JSON.parse(created.data);
        assert.equal(upload.kind, full ? undefined : "card");
        assert.deepEqual(upload.files.map(({ slot }) => slot), full ? ["clip", "still", "wide", "story", "feed"] : ["wide"]);
        if (!full) {
          assert.deepEqual(upload.share, {
            v: 1, year: 2026, archetype: "foreman", headline: ["aloneMinutes", "peakParallel"],
            numbers: { aloneMinutes: 120, peakParallel: 2 },
          });
          assert.deepEqual(requests[1].data, readFileSync(join(media, "card-wide.png")));
          assert.equal([...screen.matchAll(/Post with a preview card\?/g)].length, 1, "preview question asked only once per run");
        } else {
          assert.doesNotMatch(screen, /Post with a preview card\?/, "full link already exists so x/b does not ask again");
        }
        assert.equal(requests.filter(({ path }) => path === "/api/links").length, 1);
        const commands = [...screen.matchAll(/npx wywa --delete (http:\/\/127\.0\.0\.1:\d+\/[\w-]+) ([\w-]+)/g)];
        assert.equal(commands.length, 1, screen);
        assert.match(screen, /To delete it later \(this code is shown only once\):\r?\n\s+npx wywa --delete/);
        const [, url, code] = commands[0];
        const text = encodeURIComponent(post + "\n" + url);
        assert.deepEqual(targets, [`https://x.com/intent/post?text=${text}`, `https://bsky.app/intent/compose?text=${text}`]);
        assert.equal(existsSync(copied), false);
        await run(process.execPath, [entry, "--delete", url, code], { env: vars, timeout: 10_000 });
        const deleted = await local.handler.fetch(new Request(url));
        assert.equal(deleted.status, 404);
      } finally {
        endpoint.closeAllConnections();
        endpoint.close();
        await local?.close();
      }
    });
  }
});

test("the CLI handoff rejects invalid requests and speculation, redirects Safari, and stops listening on quit", posixOnly, async (t) => {
  if (spawnSync("python3", ["-c", "import pty"]).status !== 0) return t.skip("Python PTY unavailable");
  const { root, env } = sandbox(t);
  const entry = installWithBinaries(root);
  const out = join(root, "out");
  const page = join(out, "story.html");
  const transcript = join(root, "pty.txt");
  const args = [entry, "--recap", join(repo, "fixtures/recap.sample.json"), "--out-dir", out, "--agent", "off", "--no-open", "--no-download"];
  const media = join(root, "media");
  mkdirSync(media);
  cpSync(join(repo, "share-link/home/wide.png"), join(media, "card-wide.png"));
  cpSync(join(media, "card-wide.png"), join(media, "card-story.png"));
  cpSync(join(media, "card-wide.png"), join(media, "card-feed.png"));
  writeFileSync(join(media, "clip.mp4"), "");
  writeFileSync(join(media, "clip-vertical.mp4"), "");
  const worker = await startLocal({ dir: join(root, "links"), home: null });
  t.after(() => worker.close());
  const terminal = run("python3", [join(cli, "scripts/measure/pty-term.py"), "--mode", "none",
    "--transcript", transcript, "--timeout", "10", "--send-on", "What did yours run", "q@3500",
    "--", process.execPath, ...args,
  ], { env: { ...env, WYWO_LINK_ENDPOINT: worker.url, TEST_MEDIA: media, NO_COLOR: "1" }, timeout: 13_000 });
  const slot = (id) => existsSync(page) && JSON.parse(new RegExp(`<script id="${id}" type="application/json">([^<]*)</script>`).exec(readFileSync(page, "utf8"))[1]);
  try {
    for (let i = 0; i < 50 && slot("wywo-share")?.cards !== "made"; i++) await delay(100);
    const share = slot("wywo-share");
    assert.ok(share.postPort);
    assert.ok(!JSON.stringify(share).includes(slot("wywo-keys").postToken));
    const url = new URL(`http://127.0.0.1:${share.postPort}/post?token=${slot("wywo-keys").postToken}&to=x`);
    const bad = new URL(url);
    bad.searchParams.set("token", "incorrect");
    for (const [target, init] of [
      [bad, {}], [url, { method: "POST" }], [new URL(url.href.replace("/post?", "/other?")), {}],
    ]) assert.equal((await fetch(target, init)).status, 404);
    const nonLoopback = Object.values(networkInterfaces()).flat().find((address) => address.family === "IPv4" && !address.internal);
    if (nonLoopback) {
      const external = new URL(url);
      external.hostname = nonLoopback.address;
      await assert.rejects(fetch(external, { signal: AbortSignal.timeout(1200) }), (error) => error.cause?.code === "ECONNREFUSED");
    }
    const safari = { "Sec-Fetch-Dest": "document", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Site": "cross-site" };
    const navigate = (headers, targetUrl = url) => new Promise((resolve, reject) => get(targetUrl, {
      signal: AbortSignal.timeout(2000),
      headers,
    }, resolve).once("error", reject));
    for (const headers of [
      { "Sec-Purpose": "prefetch" },
      { "Sec-Purpose": "prefetch;prerender" },
      { Purpose: "prefetch" },
    ]) {
      const blocked = await navigate({ ...safari, ...headers });
      assert.equal(blocked.statusCode, 403);
      let message = "";
      for await (const chunk of blocked) message += chunk;
      assert.match(message, /Go back to the story and choose Copy card and open post\./);
    }
    const draft = "While I was AFK, my agents worked 188 hours without me, 21 at once at their peak.\nMy constellation: The Conductor.\n\nWhat did yours run while you were away? npx wywa";
    // Unconsented navigation does not upload a preview card.
    const unconsented = await navigate(safari);
    unconsented.resume();
    assert.equal(unconsented.statusCode, 302);
    assert.equal(unconsented.headers.location, `https://x.com/intent/post?text=${encodeURIComponent(draft)}`);
    // Consented navigation (?preview=1) uploads the preview card once and caches the consent.
    const consentedUrl = new URL(url);
    consentedUrl.searchParams.set("preview", "1");
    const response = await navigate(safari, consentedUrl);
    response.resume();
    assert.equal(response.statusCode, 302);
    assert.equal(response.headers["access-control-allow-origin"], undefined);
    const legacy = await navigate({});
    legacy.resume();
    assert.equal(legacy.statusCode, 302);
    assert.equal(legacy.headers.location, response.headers.location);
    assert.equal(JSON.parse((await terminal).stdout).exit, 0);
    const screen = readFileSync(transcript, "utf8");
    const link = /npx wywa --delete (http:\/\/127\.0\.0\.1:\d+\/[\w-]+) [\w-]+/.exec(screen)?.[1];
    assert.ok(link, screen);
    assert.equal(response.headers.location, `https://x.com/intent/post?text=${encodeURIComponent(draft + "\n" + link)}`);
    assert.equal((await fetch(link)).status, 200);
    assert.equal(slot("wywo-share").postPort, undefined);
    await assert.rejects(fetch(url, { redirect: "manual" }), (error) => error.cause?.code === "ECONNREFUSED");
  } finally {
    await terminal;
  }
});

test("terminal n answer blocks preview uploads through the story page handoff", posixOnly, async (t) => {
  if (spawnSync("python3", ["-c", "import pty"]).status !== 0) return t.skip("Python PTY unavailable");
  const { root, env } = sandbox(t);
  const entry = installWithBinaries(root);
  const out = join(root, "out-no-preview");
  const page = join(out, "story.html");
  const transcript = join(root, "pty-no-preview.txt");
  const args = [entry, "--recap", join(repo, "fixtures/recap.sample.json"), "--out-dir", out, "--agent", "off", "--no-open", "--no-download"];
  const media = join(root, "media-no-preview");
  mkdirSync(media);
  cpSync(join(repo, "share-link/home/wide.png"), join(media, "card-wide.png"));
  cpSync(join(media, "card-wide.png"), join(media, "card-story.png"));
  cpSync(join(media, "card-wide.png"), join(media, "card-feed.png"));
  writeFileSync(join(media, "clip.mp4"), "");
  writeFileSync(join(media, "clip-vertical.mp4"), "");
  const worker = await startLocal({ dir: join(root, "links-no-preview"), home: null });
  t.after(() => worker.close());
  const terminal = run("python3", [join(cli, "scripts/measure/pty-term.py"), "--mode", "none",
    "--transcript", transcript, "--timeout", "10",
    "--send-on", "Press a key.", "x",
    "--send-on", "Post with a preview card?", "n",
    "--send-on", "Open X to post:", "q@2500",
    "--", process.execPath, ...args,
  ], { env: { ...env, SSH_CONNECTION: "192.0.2.1 54321 192.0.2.2 22", WYWO_TAILSCALE_BIN: "off", WYWO_LINK_ENDPOINT: worker.url, TEST_MEDIA: media, NO_COLOR: "1" }, timeout: 13_000 });
  const slot = (id) => existsSync(page) && JSON.parse(new RegExp(`<script id="${id}" type="application/json">([^<]*)</script>`).exec(readFileSync(page, "utf8"))[1]);
  try {
    for (let i = 0; i < 60 && slot("wywo-share")?.previewConsent !== false; i++) await delay(100);
    const share = slot("wywo-share");
    assert.equal(share.previewConsent, false);
    const url = new URL(`http://127.0.0.1:${share.postPort}/post?token=${slot("wywo-keys").postToken}&to=x&preview=1`);
    const response = await new Promise((resolve, reject) => get(url, {
      signal: AbortSignal.timeout(2000),
      headers: { "Sec-Fetch-Dest": "document", "Sec-Fetch-Mode": "navigate" },
    }, resolve).once("error", reject));
    response.resume();
    assert.equal(response.statusCode, 302);
    const draft = "While I was AFK, my agents worked 188 hours without me, 21 at once at their peak.\nMy constellation: The Conductor.\n\nWhat did yours run while you were away? npx wywa";
    assert.equal(response.headers.location, `https://x.com/intent/post?text=${encodeURIComponent(draft)}`);
    assert.equal(JSON.parse((await terminal).stdout).exit, 0);
    assert.doesNotMatch(readFileSync(transcript, "utf8"), /npx wywa --delete/);
  } finally {
    await terminal;
  }
});
