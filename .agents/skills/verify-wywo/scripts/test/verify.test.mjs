// Behaviour tests for verify.mjs, through its CLI, against a scratch git repo whose build, history
// generator and link stand-in are stubs. Nothing here builds the app or reads a real home.
//   node --test .agents/skills/verify-wywo/scripts/test/
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { clearGitRepoEnv } from "../../../../../scripts/git-env.mjs";

clearGitRepoEnv();

const SCRIPTS = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const VERIFY = join(SCRIPTS, "verify.mjs");
const scratch = mkdtempSync("/tmp/wywo-verify-test-");
const repo = join(scratch, "repo");
const tools = join(scratch, "tools");
let base;

const tool = (name) => execFileSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).trim();
function cleanEnv(extra = {}) {
  const env = {
    PATH: `${tools}:/usr/bin:/bin:/usr/sbin:/sbin`,
    HOME: process.env.HOME,
    WYWO_VERIFY_REPO: repo,
    WYWO_VERIFY_ROOT: join(scratch, "runs"),
    WYWO_VERIFY_TMP: scratch,
    WYWO_VERIFY_LOCKS: join(scratch, "locks"),
    WYWO_VERIFY_TARGET: join(scratch, "target"),
    WYWO_VERIFY_PORTS: `${base}-${base + 2}`,
    WYWO_VERIFY_LOAD_WAIT_S: "0",
    WYWO_VERIFY_MAX_LOAD: "100000",
    WYWO_LINK_ENDPOINT: "off",
    WYWO_LINK_TEST: "1",
    ...extra,
  };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
  return env;
}
const v = (args, extra = {}, opts = {}) => {
  const r = spawnSync("node", [VERIFY, ...args], { env: cleanEnv(extra), encoding: "utf8", timeout: 120_000, ...opts });
  return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
};
let n = 0;
const runId = () => `v20261124-${String(120000 + n++).padStart(6, "0")}-${(0xa000 + n).toString(16)}`;
const runDir = (id) => join(scratch, "runs", id);
const homeOf = (id) => join(scratch, `wywo-verify-${id}`);
const listen = (port) => new Promise((res, rej) => { const s = createServer(); s.once("error", rej); s.listen(port, "127.0.0.1", () => res(s)); });
const close = (s) => new Promise((r) => s.close(r));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const runIdProcs = (id) => spawnSync("pgrep", ["-f", id], { encoding: "utf8" }).stdout.trim();

async function freeBase() {
  for (let p = 18950; p < 19900; p += 3) {
    try {
      const ss = [await listen(p), await listen(p + 1), await listen(p + 2)];
      await Promise.all(ss.map(close));
      return p;
    } catch {}
  }
  throw new Error("no three free ports");
}

before(async () => {
  base = await freeBase();
  mkdirSync(tools);
  for (const t of ["node", "bun", "git", "cargo", "rustc", "python3", "ffprobe", "ffmpeg", "lsof"]) symlinkSync(tool(t), join(tools, t));
  const files = {
    "cli/scripts/measure/gen-history.ts": `import { mkdirSync, writeFileSync } from "node:fs";\nimport { join } from "node:path";\nconst a = (k: string, d: string) => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : d; };\nconst out = a("out", ""), n = Math.max(1, Math.floor(Number(a("prompts", "30")) / 10));\nmkdirSync(join(out, "projects", "-p"), { recursive: true });\nfor (let i = 0; i < n; i++) writeFileSync(join(out, "projects", "-p", "s" + i + ".jsonl"), "{}\\n");\nconsole.log(JSON.stringify({ out, files: n }));\n`,
    "engine/fixtures/claude/projects/-g/golden.jsonl": "{}\n",
    "engine/fixtures/codex/sessions/2026/03/03/rollout.jsonl": "{}\n",
    "engine/fixtures/pi/agent/sessions/test/synthetic.jsonl": "{}\n",
    "engine/fixtures/t3.sql": "create table orchestration_v2_projection_threads (thread_id text primary key);\n",
    "story/package.json": JSON.stringify({ name: "s", private: true, scripts: { build: "mkdir -p dist && echo '<html></html>' > dist/index.html" } }),
    "cli/package.json": JSON.stringify({ name: "wywo", version: "0.1.0" }),
    "cli/bin/wywo.js": `
import { existsSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
const home = process.env.HOME;
const claude = args[args.indexOf("--claude-dir") + 1];
if (process.env.WYWO_LINK_ENDPOINT !== "off" || process.env.WYWO_LINK_TEST !== "1") throw new Error("doctor must run the CLI with links off");
if (args.includes("--version") && args.includes("--only-dirs") && claude === join(home, ".claude") && existsSync(join(home, ".wywo-verify.json"))) console.log("0.1.0");
`,
    "cli/scripts/build.sh": `#!/bin/sh\nset -eu\ncli=$(cd "$(dirname "$0")/.." && pwd)\n[ -n "\${FAKE_BUILD_FAIL:-}" ] && { echo "error: the stub build failed" >&2; exit 1; }\ncase "$HOME" in */buildhome) ;; *) echo "HOME is not isolated" >&2; exit 1 ;; esac\necho built >> "$HOME/.cache/agent-wrapped/target-cli/builds"\np=$(node -p 'process.platform + "-" + process.arch')\nmkdir -p "$cli/vendor/$p" "$cli/dist/local" "$cli/page"\nprintf '#!/bin/sh\\necho wrapped\\n' > "$cli/vendor/$p/wrapped"\nprintf '#!/bin/sh\\necho render\\n' > "$cli/vendor/$p/wywo-render"\nchmod +x "$cli/vendor/$p/wrapped" "$cli/vendor/$p/wywo-render"\necho tgz > "$cli/dist/local/whileyouwereout-0.1.0.tgz"\ncp "$cli/../story/dist/index.html" "$cli/page/story.html"\n`,
    "share-link/hosts/local/server.mjs": `import { createServer } from "node:http";\nconst a = process.argv, port = Number(a[a.indexOf("--port") + 1]), dir = a[a.indexOf("--dir") + 1];\nif (process.env.FAKE_SERVER_SILENT) setInterval(() => {}, 1000);\nelse createServer((q, r) => { r.statusCode = 404; r.end("{}"); }).listen(port, "127.0.0.1", () => console.log("share-link stand-in on http://127.0.0.1:" + port + ", storing under " + dir));\n`,
  };
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(join(repo, f, ".."), { recursive: true });
    writeFileSync(join(repo, f), body);
  }
  chmodSync(join(repo, "cli/scripts/build.sh"), 0o755);
  execFileSync("bun", ["install"], { cwd: join(repo, "story"), stdio: "ignore" });
  const git = (...a) => execFileSync("git", ["-C", repo, ...a], { stdio: "ignore" });
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git("add", "-A");
  git("-c", "core.hooksPath=/dev/null", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "stub app");
});

after(() => {
  for (const id of spawnSync("ls", [join(scratch, "runs")], { encoding: "utf8" }).stdout.split("\n").filter(Boolean)) v(["cleanup", "--run", id]);
  rmSync(scratch, { recursive: true, force: true });
});

test("--help, id and bad usage", () => {
  const h = v(["--help"]);
  assert.equal(h.code, 0);
  assert.match(h.out, /verify\.mjs launch --run ID/);
  assert.ok(!existsSync(join(scratch, "runs")), "--help created nothing");
  assert.match(v(["id"]).out.trim(), /^v\d{8}-\d{6}-[0-9a-f]{4}$/);
  assert.equal(v(["launch", "--run", "bad"]).code, 2);
  assert.equal(v(["frobnicate", "--run", runId()]).code, 2);
  assert.equal(v(["launch"]).code, 2);
});

test("an inherited CLAUDE_CONFIG_DIR, CODEX_HOME or T3CODE_HOME refuses before anything is made, naming the variable only", () => {
  const id = runId();
  const r = v(["launch", "--run", id], { CLAUDE_CONFIG_DIR: "/somewhere/private-home" });
  assert.equal(r.code, 3);
  assert.match(r.err, /CLAUDE_CONFIG_DIR is set/);
  assert.doesNotMatch(r.all, /private-home/);
  assert.equal(v(["launch", "--run", id], { CODEX_HOME: "/x" }).code, 3);
  const t3 = v(["launch", "--run", id], { T3CODE_HOME: "/somewhere/private-t3" });
  assert.equal(t3.code, 3);
  assert.match(t3.err, /T3CODE_HOME is set/);
  assert.doesNotMatch(t3.all, /private-t3/);
  assert.equal(v(["launch", "--run", id], { WYWO_LINK_ENDPOINT: "https://whileyouwereout.dev" }).code, 3);
  assert.ok(!existsSync(runDir(id)) && !existsSync(homeOf(id)));
});

test("vw removes the inherited variables, so the same launch the guard refuses goes ahead through it", () => {
  const vw = join(SCRIPTS, "vw");
  const run = (args, extra) => spawnSync(vw, args, { env: cleanEnv(extra), encoding: "utf8", timeout: 120_000 });
  assert.equal(run(["--help"]).status, 0);
  assert.equal(run([]).status, 2);
  assert.match(run(["nope"]).stderr, /no script nope\.mjs/);
  const inherited = { CLAUDE_CONFIG_DIR: "/somewhere/private-home", CODEX_HOME: "/x", T3CODE_HOME: "/somewhere/private-t3", PI_CODING_AGENT_DIR: "/private-pi", PI_CODING_AGENT_SESSION_DIR: "/private-pi-sessions", WYWO_LINK_ENDPOINT: "https://whileyouwereout.dev" };
  const id = runId();
  assert.equal(v(["launch", "--run", id], inherited).code, 3);
  const r = run(["verify", "launch", "--run", id], inherited);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(run(["verify", "cleanup", "--run", id], inherited).status, 0);
});

test("a missing prerequisite exits 4 with its name and setup command", () => {
  const bare = join(scratch, "tools-no-ffprobe");
  mkdirSync(bare);
  for (const t of ["node", "bun", "git", "cargo", "rustc", "python3", "ffmpeg", "lsof"]) symlinkSync(tool(t), join(bare, t));
  const r = v(["launch", "--run", runId()], { PATH: `${bare}:/usr/bin:/bin` });
  assert.equal(r.code, 4);
  assert.match(r.err, /missing prerequisite: ffprobe \(brew install ffmpeg\)/);
});

test("too little free disk refuses with exit 5 before anything is made", () => {
  const id = runId();
  const r = v(["launch", "--run", id], { WYWO_VERIFY_MIN_FREE_GB: "1000000" });
  assert.equal(r.code, 5);
  assert.match(r.err, /GB free under .*a run needs 1000000 GB/);
  assert.ok(!existsSync(runDir(id)) && !existsSync(homeOf(id)));
});

test("launch reaches doctor's usable state; cleanup deletes what it made, keeps captures, and runs twice", () => {
  const id = runId();
  const l = v(["launch", "--run", id]);
  assert.equal(l.code, 0, l.all);
  assert.match(l.out, /\/\d+ pass/);
  assert.match(readFileSync(join(scratch, "target", "builds"), "utf8"), /built/, "the build used the shared cargo cache through the isolated HOME");
  assert.equal(v(["doctor", "--run", id]).code, 0);
  const m = JSON.parse(readFileSync(join(homeOf(id), ".wywo-verify.json"), "utf8"));
  assert.deepEqual(Object.keys(m.parts), ["claude", "claude-golden", "codex", "pi", "t3"], "Claude Code, a second Claude home, Codex, Pi and T3 Code");
  assert.equal(m.homes, 5);
  assert.deepEqual([m.parts["claude-golden"].files, m.parts.codex.files], [1, 1], "the golden fixtures at the built revision");
  assert.match(execFileSync("sqlite3", [join(homeOf(id), ".t3/userdata/statev2.sqlite"), ".tables"], { encoding: "utf8" }), /orchestration_v2_projection_threads/);
  rmSync(join(homeOf(id), ".t3"), { recursive: true });
  assert.match(v(["doctor", "--run", id]).out, /FAIL doctor: the synthetic home .*lost the T3 Code database/);
  assert.equal(v(["launch", "--run", id]).code, 5, "a second launch of the same run refuses");
  const c = v(["cleanup", "--run", id]);
  assert.equal(c.code, 0, c.all);
  assert.match(c.out, /survivors: none/);
  for (const d of ["src", "buildhome", "npm", "tmp", "shim", "store"]) assert.ok(!existsSync(join(runDir(id), d)), d);
  assert.ok(!existsSync(homeOf(id)));
  assert.ok(existsSync(join(runDir(id), "captures", "launch", "build.log")));
  assert.ok(existsSync(join(scratch, "target", "builds")), "the shared cache is not the run's to delete");
  assert.equal(v(["cleanup", "--run", id]).code, 0);
  assert.equal(v(["doctor", "--run", id]).code, 1, "doctor fails on a cleaned-up (stopped) run");
});

test("with --link: a busy port is skipped, doctor sees loopback only, and fails once the stand-in stops or the build is stale", async () => {
  const blocker = await listen(base);
  const id = runId();
  try {
    const l = v(["launch", "--run", id, "--link"]);
    assert.equal(l.code, 0, l.all);
    const meta = JSON.parse(readFileSync(join(runDir(id), "run.json"), "utf8"));
    assert.equal(meta.link.port, base + 1, "took the next port after the busy one");
    assert.match(v(["doctor", "--run", id]).out, new RegExp(`PASS doctor: port ${base + 1} listens on 127\\.0\\.0\\.1 only`));

    writeFileSync(join(repo, "story", "later.txt"), "x");
    execFileSync("git", ["-C", repo, "add", "-A"]);
    execFileSync("git", ["-C", repo, "-c", "core.hooksPath=/dev/null", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "later"]);
    const stale = v(["doctor", "--run", id]);
    assert.equal(stale.code, 1);
    assert.match(stale.out, /FAIL doctor: the build is at the expected revision: built at \w+ but main is \w+: stale/);
    assert.equal(v(["doctor", "--run", id, "--rev", meta.rev]).code, 0, "pinned to the built revision it passes");

    const marker = join(homeOf(id), ".wywo-verify.json");
    const m = readFileSync(marker, "utf8");
    writeFileSync(marker, m.replace(id, "v20261124-000000-ffff"));
    assert.match(v(["doctor", "--run", id, "--rev", meta.rev]).out, /FAIL doctor: the synthetic home is this run's.*belongs to run v20261124-000000-ffff/);
    writeFileSync(marker, m);

    process.kill(-meta.link.pgid, "SIGKILL");
    await new Promise((r) => setTimeout(r, 300));
    const stopped = v(["doctor", "--run", id, "--rev", meta.rev]);
    assert.equal(stopped.code, 1);
    assert.match(stopped.out, /FAIL doctor: the link stand-in's process group is running: group \d+ is gone: stopped/);
  } finally {
    await close(blocker);
    const c = v(["cleanup", "--run", id]);
    assert.equal(c.code, 0, c.all);
    assert.ok(!existsSync(join(scratch, "locks", `port-${base + 1}`)), "the port lock is released");
  }
});

test("an exhausted port range refuses with exit 5, and cleanup after that partial launch leaves nothing", async () => {
  const blocker = await listen(base);
  const id = runId();
  try {
    const r = v(["launch", "--run", id, "--link"], { WYWO_VERIFY_PORTS: `${base}-${base}` });
    assert.equal(r.code, 5);
    assert.match(r.err, /no free port in WYWO_VERIFY_PORTS/);
  } finally {
    await close(blocker);
  }
  const c = v(["cleanup", "--run", id]);
  assert.equal(c.code, 0, c.all);
  assert.ok(!existsSync(homeOf(id)) && !existsSync(join(runDir(id), "src")));
});

test("a stand-in that never answers fails launch, and cleanup stops it", () => {
  const id = runId();
  const r = v(["launch", "--run", id, "--link"], { FAKE_SERVER_SILENT: "1" });
  assert.equal(r.code, 1);
  assert.match(r.err, /did not answer .* within 20 s/);
  assert.ok(runIdProcs(id), "the silent stand-in is still running before cleanup");
  const c = v(["cleanup", "--run", id]);
  assert.equal(c.code, 0, c.all);
  assert.equal(runIdProcs(id), "");
});

test("a failed build fails launch and releases the build lock; a held build lock refuses with its holder's name", () => {
  const id = runId();
  const r = v(["launch", "--run", id], { FAKE_BUILD_FAIL: "1" });
  assert.equal(r.code, 1);
  assert.match(r.err, /build\.sh failed .*the stub build failed/);
  assert.ok(!existsSync(join(scratch, "locks", "build")));
  assert.equal(v(["cleanup", "--run", id]).code, 0);

  mkdirSync(join(scratch, "locks", "build"), { recursive: true });
  writeFileSync(join(scratch, "locks", "build", "holder.json"), JSON.stringify({ run: "v20261124-000000-beef", pid: 1 }));
  const id2 = runId();
  const busy = v(["launch", "--run", id2, "--build-wait", "1"]);
  rmSync(join(scratch, "locks", "build"), { recursive: true });
  assert.equal(busy.code, 5);
  assert.match(busy.err, /held by run v20261124-000000-beef/);
  assert.equal(v(["cleanup", "--run", id2]).code, 0);
});

test("exec: a timeout stops the drive's group with 124; the memory limit stops it with 137", () => {
  const id = runId();
  assert.equal(v(["launch", "--run", id]).code, 0);
  const t0 = Date.now();
  const t = v(["exec", "--run", id, "--name", "slow", "--timeout", "1", "--", "sh", "-c", `sleep 30 & sleep 30; echo ${id}`]);
  assert.equal(t.code, 124);
  assert.ok(Date.now() - t0 < 15_000);
  assert.equal(runIdProcs(id), "");
  const m = v(["exec", "--run", id, "--name", "big", "--", "sleep", "20"], { WYWO_VERIFY_MAX_RSS_MB: "0" });
  assert.equal(m.code, 137);
  assert.match(m.err, /over WYWO_VERIFY_MAX_RSS_MB/);
  assert.equal(v(["exec", "--run", id, "--name", "ok", "--", "true"]).code, 0);
  assert.equal(v(["exec", "--run", id, "--name", "no", "--", "false"]).code, 1);
  assert.equal(v(["cleanup", "--run", id]).code, 0);
});

test("cleanup stops a running drive and a process that escaped its group, and leaves another run alone", async () => {
  const a = runId();
  const b = runId();
  assert.equal(v(["launch", "--run", a]).code, 0);
  assert.equal(v(["launch", "--run", b]).code, 0);
  const escape = `import os, sys, time\nif os.fork() == 0:\n    os.setsid()\n    time.sleep(300)\nelse:\n    time.sleep(300)\n`;
  const drive = (id) => spawn("node", [VERIFY, "exec", "--run", id, "--name", "long", "--", "python3", "-c", escape, id], { env: cleanEnv(), stdio: "ignore", detached: true });
  const da = drive(a);
  const db = drive(b);
  await new Promise((r) => setTimeout(r, 1500));
  assert.ok(runIdProcs(a).split("\n").length >= 3, "the drive, its child and the escaped child are running");
  const c = v(["cleanup", "--run", a]);
  assert.equal(c.code, 0, c.all);
  assert.equal(runIdProcs(a), "");
  assert.ok(runIdProcs(b).split("\n").length >= 3, "the other run's processes are untouched");
  assert.ok(existsSync(homeOf(b)) && existsSync(join(runDir(b), "src")), "and its folders");
  assert.equal(v(["cleanup", "--run", b]).code, 0);
  assert.equal(runIdProcs(b), "");
  for (const d of [da, db]) if (alive(d.pid)) process.kill(d.pid, "SIGKILL");
});

test("guard and link-guard refuse what they should", () => {
  const id = runId();
  assert.equal(v(["launch", "--run", id, "--link"]).code, 0);
  const meta = JSON.parse(readFileSync(join(runDir(id), "run.json"), "utf8"));
  const marker = JSON.parse(readFileSync(join(homeOf(id), ".wywo-verify.json"), "utf8"));
  const files = marker.parts.claude.files;
  const recap = join(scratch, "recap.json");
  writeFileSync(recap, JSON.stringify({ engine: { filesRead: files, homesFound: 1 } }));
  assert.equal(v(["guard", "--run", id, "--recap", recap]).code, 0);
  writeFileSync(recap, JSON.stringify({ engine: { filesRead: files + 1, homesFound: 2 } }));
  const g = v(["guard", "--run", id, "--recap", recap]);
  assert.equal(g.code, 3);
  assert.match(g.err, /read \d+ files from 2 homes/);
  writeFileSync(recap, JSON.stringify({ engine: { filesRead: marker.files, homesFound: 5 } }));
  assert.equal(v(["guard", "--run", id, "--recap", recap, "--homes", "claude,claude-golden,codex,pi,t3"]).code, 0, "every home, as a drive with no --only-dirs reads them");
  assert.equal(v(["guard", "--run", id, "--recap", recap, "--homes", "claude,codex"]).code, 3, "a scan that read more homes than it was given");
  writeFileSync(join(homeOf(id), ".claude", "projects", "-p", "extra.jsonl"), "{}\n");
  assert.match(v(["guard", "--run", id]).err, /holds \d+ history files; it held \d+/);
  assert.equal(v(["link-guard", "--run", id]).code, 3);
  assert.match(v(["link-guard", "--run", id, "--endpoint", "https://whileyouwereout.dev"]).err, /production/);
  assert.match(v(["link-guard", "--run", id, "--endpoint", "https://share.whileyouwereout.dev/x"]).err, /production/);
  assert.match(v(["link-guard", "--run", id, "--endpoint", "http://10.0.0.5:8787"]).err, /not loopback/);
  assert.match(v(["link-guard", "--run", id, "--endpoint", "http://127.0.0.1:1"]).err, /unknown endpoints are refused/);
  assert.match(v(["link-guard", "--run", id, "--endpoint", "not a url"]).err, /not a URL/);
  assert.equal(v(["link-guard", "--run", id, "--endpoint", meta.link.url]).code, 0);
  assert.equal(v(["cleanup", "--run", id]).code, 0);
});

test("runs through a symlink, from another folder, with homes under the /tmp symlink", () => {
  const link = join(scratch, "linked-scripts");
  symlinkSync(SCRIPTS, link);
  const id = runId();
  const r = spawnSync("node", [join(link, "verify.mjs"), "launch", "--run", id], { env: cleanEnv(), encoding: "utf8", cwd: "/", timeout: 120_000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.notEqual(realpathSync(homeOf(id)), homeOf(id), "the home's /tmp path is a symlink on this machine");
  const c = spawnSync("node", [join(link, "verify.mjs"), "cleanup", "--run", id], { env: cleanEnv(), encoding: "utf8", cwd: "/" });
  assert.equal(c.status, 0, c.stdout);
});
