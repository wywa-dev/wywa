#!/usr/bin/env node
// Launch, doctor, guards, exec and cleanup for one verify run of "while you were out".
import { spawnSync } from "node:child_process";
import { chmodSync, closeSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statfsSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  EXIT, PLATFORM, REAL_HOME, Refusal, appEnv, checkRunId, checker, claimLock, claimPort, config, countFiles, countHistoryFiles, downloadsGuard,
  downloadsSnapshot, envGuard, groupAlive, homeGuard, inside, linkGuard, loadLine, loadRun, lockHolder, needTools, newRunId, own, owned, procs,
  readGuard, readJson, releaseLock, runPaths, runProcs, sha256, sleep, startGroup, stopGroup, waitForLoad, writeJson,
} from "./lib.mjs";

const HELP = `verify.mjs: one isolated verify run of while you were out (npx whileyouwereout)

  verify.mjs id
      print a fresh run id
  verify.mjs launch --run ID [--rev REV] [--link] [--prompts 3000] [--pad 20000] [--build-wait 1200]
      clone REV (default: main) into the run folder, build it with cli/scripts/build.sh in an isolated HOME,
      make the synthetic home, write the stand-ins for open and osascript, and with --link start
      share-link's stand-in on a loopback port from WYWO_VERIFY_PORTS. Ends with doctor's checks.
  verify.mjs doctor --run ID [--rev REV]
      read-only: the run's build is at REV (default: main), its binaries and home are the ones launch made,
      the link stand-in (if any) is its own and listens on 127.0.0.1 only, and nothing else of the run runs
  verify.mjs guard --run ID [--recap FILE [--homes claude,claude-golden,codex,pi,t3]]
      the history and Downloads guards; with --recap, also that the engine read only the synthetic home's
      homes it was given (default: claude, the one --only-dirs --claude-dir <home>/.claude reads)
  verify.mjs link-guard --run ID [--endpoint URL]
      exit 0 only when URL is this run's own loopback stand-in; unset, production and unknown endpoints refuse
  verify.mjs exec --run ID --name NAME [--timeout 600] -- COMMAND [ARGS...]
      run a drive in its own process group, recorded in the ownership file, killed above
      WYWO_VERIFY_MAX_RSS_MB (3072) or after the timeout
  verify.mjs cleanup --run ID
      stop every process group the run recorded and every process carrying its id, release its locks and
      port, delete every folder it created (captures stay), then list survivors; exit 1 if any remain

Run every command through vw, which clears agent home overrides and sets WYWO_LINK_ENDPOINT=off.

Environment (all optional): WYWO_VERIFY_ROOT (runs, default ~/.cache/agent-wrapped/verify/runs),
WYWO_VERIFY_TMP (synthetic homes, default /tmp), WYWO_VERIFY_LOCKS, WYWO_VERIFY_TARGET (cargo cache,
default ~/.cache/agent-wrapped/target-verify-wywo), WYWO_VERIFY_PORTS (18800-18899), WYWO_VERIFY_REPO,
WYWO_VERIFY_MAX_RSS_MB, WYWO_VERIFY_MAX_LOAD (100), WYWO_VERIFY_LOAD_WAIT_S (900),
WYWO_VERIFY_MIN_FREE_GB (4: launch refuses with less free under HOME or the homes folder).
Prerequisites: git, node 20.1+, bun, cargo and rustc, python3, ffmpeg and ffprobe, lsof, sqlite3.

Exit codes: 0 done; 1 a check or step failed; 2 bad usage; 3 a guard refused; 4 a prerequisite is
missing; 5 busy: a lock, port or the machine's load is held by someone else.`;

function parse(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      o.cmd = argv.slice(i + 1);
      break;
    }
    if (a === "-h" || a === "--help") o.help = true;
    else if (a === "--link") o.link = true;
    else if (a.startsWith("--")) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("--")) throw new Refusal(`${a} needs a value`, EXIT.usage);
      o[a.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = v;
      i++;
    } else o._.push(a);
  }
  return o;
}

const log = (s) => console.error(`verify: ${s}`);
function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 << 20, ...opts });
  if (r.status !== 0) throw new Refusal(`${cmd} ${args.join(" ")} failed (exit ${r.status ?? r.signal}): ${(r.stderr || r.stdout || "").trim().split("\n").slice(-4).join(" | ")}`, EXIT.failed);
  return r.stdout;
}
function resolveRev(repo, rev) {
  const r = spawnSync("git", ["-C", repo, "rev-parse", "--verify", `${rev}^{commit}`], { encoding: "utf8" });
  if (r.status !== 0) throw new Refusal(`${rev} is not a commit in ${repo}`, EXIT.usage);
  return r.stdout.trim();
}
const short = (rev) => String(rev).slice(0, 10);

function mkCreated(paths, dir, what) {
  mkdirSync(dir, { recursive: true });
  own(paths, { kind: "dir", value: dir, mark: "created", what });
}

function writeShims(paths) {
  for (const tool of ["open", "osascript", "xdg-open"]) {
    const p = join(paths.shim, tool);
    writeFileSync(p, `#!/bin/sh\nlog=\${WYWO_VERIFY_CALLS:-${paths.shim}/calls}\n{ printf '%s' '${tool}'; for a in "$@"; do printf ' [%s]' "$a"; done; echo; } >> "$log"\nexit 0\n`);
    chmodSync(p, 0o755);
  }
}

/** Runs to completion in a recorded process group, its output in a log file; stops the group on timeout. */
async function runGroup(paths, what, cmd, args, { cwd, env, logFile, timeoutS }) {
  const fd = openSync(logFile, "a");
  const child = startGroup(paths, what, cmd, args, { cwd, env, stdio: ["ignore", fd, fd] });
  closeSync(fd);
  let timedOut = false;
  const timer = setTimeout(() => ((timedOut = true), stopGroup(child.pid)), timeoutS * 1000);
  const code = await new Promise((res) => child.on("exit", (c, s) => res(c ?? 128)));
  clearTimeout(timer);
  if (groupAlive(child.pid)) await stopGroup(child.pid);
  if (timedOut) throw new Refusal(`${what} took longer than ${timeoutS} s; see ${logFile}`, EXIT.failed);
  if (code !== 0) throw new Refusal(`${what} failed (exit ${code}): ${readFileSync(logFile, "utf8").trim().split("\n").slice(-6).join(" | ")}`, EXIT.failed);
}

async function waitForBuildLock(cfg, paths, waitS) {
  const lock = join(cfg.locks, "build");
  const end = Date.now() + waitS * 1000;
  for (;;) {
    const { busy } = claimLock(lock, paths.id);
    if (!busy) {
      own(paths, { kind: "lock", value: lock, mark: "claimed", what: "build lock for the shared cargo cache" });
      return lock;
    }
    if (Date.now() > end) throw new Refusal(`the build lock ${lock} is held by run ${busy.run} (pid ${busy.pid}) for over ${waitS} s; nothing of this run was built`, EXIT.busy);
    log(`build lock held by run ${busy.run}; waiting`);
    await sleep(5000);
  }
}

async function launch(o) {
  const cfg = config();
  const paths = runPaths(checkRunId(o.run), cfg);
  envGuard(paths);
  needTools(["git", "bun", "node", "cargo", "rustc", "python3", "ffprobe", "ffmpeg", "lsof", "sqlite3"]);
  if (existsSync(paths.dir) || existsSync(paths.home)) throw new Refusal(`run ${paths.id} already has folders; pick a new id with verify.mjs id`, EXIT.busy);
  const rev = resolveRev(cfg.repo, o.rev ?? "main");
  const generator = join(cfg.repo, "cli", "scripts", "measure", "gen-history.ts");
  if (!existsSync(generator)) throw new Refusal(`the history generator ${generator} is missing from the checkout`, EXIT.prereq);
  const free = (p) => {
    const s = statfsSync(p);
    return (s.bavail * s.bsize) / 2 ** 30;
  };
  for (const p of [REAL_HOME, cfg.tmp]) {
    if (free(p) < cfg.minFreeGb) throw new Refusal(`only ${free(p).toFixed(1)} GB free under ${p}; a run needs ${cfg.minFreeGb} GB (AGENTS.md)`, EXIT.busy);
  }
  await waitForLoad(cfg, log);

  mkdirSync(paths.dir, { recursive: true });
  own(paths, { kind: "dir", value: paths.dir, mark: "kept", what: "run folder: keeps captures/, run.json and owner.jsonl" });
  mkdirSync(paths.captures, { recursive: true });
  const meta = { id: paths.id, rev, repo: cfg.repo, platform: PLATFORM, created: new Date().toISOString(), home: paths.home, downloads: downloadsSnapshot() };
  writeJson(paths.meta, meta);
  const logs = join(paths.captures, "launch");
  mkdirSync(logs, { recursive: true });
  log(`run ${paths.id}: ${short(rev)} from ${cfg.repo}; ${loadLine()}`);

  mkCreated(paths, paths.home, "synthetic home");
  const prompts = Number(o.prompts ?? 3000);
  const pad = Number(o.pad ?? 20000);
  sh("bun", [generator, "--out", join(paths.home, ".claude"), "--prompts", String(prompts), "--pad", String(pad)], { timeout: 120_000 });
  if (!countHistoryFiles(paths.home)) throw new Refusal("the generator wrote no history files", EXIT.failed);

  for (const [dir, what] of [[paths.buildHome, "isolated HOME for build.sh"], [paths.npm, "npm cache"], [paths.tmp, "TMPDIR for drives and browsers"], [paths.shim, "stand-ins for open, osascript and xdg-open"], [paths.store, "link stand-in storage"]]) mkCreated(paths, dir, what);
  writeShims(paths);
  own(paths, { kind: "dir", value: paths.src, mark: "created", what: `clone at ${short(rev)}` });
  sh("git", ["clone", "--quiet", "--no-checkout", cfg.repo, paths.src], { timeout: 300_000 });
  sh("git", ["-C", paths.src, "checkout", "--quiet", "--detach", rev], { timeout: 120_000 });
  const parts = addSources(paths);
  const files = countHistoryFiles(paths.home);
  writeJson(paths.marker, { run: paths.id, files, homes: Object.keys(parts).length, parts, generator: "cli/scripts/measure/gen-history.ts", prompts, pad, fixtures: "engine/fixtures at the built revision" });
  log(`synthetic home ${paths.home}: ${files} history files in ${Object.entries(parts).map(([k, p]) => `${k} (${p.files ?? "database"})`).join(", ")}`);

  const realEnv = { ...process.env };
  await runGroup(paths, "story install", "bun", ["install", "--frozen-lockfile"], { cwd: join(paths.src, "story"), env: realEnv, logFile: join(logs, "story-install.log"), timeoutS: 300 });
  await runGroup(paths, "story build", "bun", ["run", "build"], { cwd: join(paths.src, "story"), env: realEnv, logFile: join(logs, "story-build.log"), timeoutS: 300 });

  const lock = await waitForBuildLock(cfg, paths, Number(o.buildWait ?? 1200));
  try {
    mkdirSync(cfg.target, { recursive: true });
    mkdirSync(join(paths.buildHome, ".cache", "agent-wrapped"), { recursive: true });
    symlinkSync(cfg.target, join(paths.buildHome, ".cache", "agent-wrapped", "target-cli"));
    const buildEnv = {
      ...process.env,
      HOME: paths.buildHome,
      CARGO_HOME: process.env.CARGO_HOME ?? join(REAL_HOME, ".cargo"),
      RUSTUP_HOME: process.env.RUSTUP_HOME ?? join(REAL_HOME, ".rustup"),
      BUN_INSTALL_CACHE_DIR: process.env.BUN_INSTALL_CACHE_DIR ?? join(REAL_HOME, ".bun", "install", "cache"),
      npm_config_cache: paths.npm,
      npm_config_update_notifier: "false",
    };
    const t0 = Date.now();
    await runGroup(paths, "cli/scripts/build.sh", "sh", [join(paths.src, "cli", "scripts", "build.sh")], { cwd: paths.src, env: buildEnv, logFile: join(logs, "build.log"), timeoutS: 1800 });
    log(`built in ${Math.round((Date.now() - t0) / 1000)} s`);
  } finally {
    releaseLock(lock, paths.id);
    own(paths, { kind: "release", value: lock });
  }

  const cli = join(paths.src, "cli");
  const version = readJson(join(cli, "package.json")).version;
  const vendor = join(cli, "vendor", PLATFORM);
  const tarball = join(cli, "dist", "local", `whileyouwereout-${version}.tgz`);
  for (const f of [join(vendor, "wrapped"), join(vendor, "wywo-render"), tarball, join(cli, "page", "story.html")]) {
    if (!existsSync(f)) throw new Refusal(`the build did not make ${f}`, EXIT.failed);
  }
  meta.version = version;
  meta.tarball = tarball;
  meta.binaries = { wrapped: sha256(join(vendor, "wrapped")), "wywo-render": sha256(join(vendor, "wywo-render")), tarball: sha256(tarball) };

  if (o.link) {
    const { port, lock: portLock } = await claimPort(cfg, paths.id);
    own(paths, { kind: "port", value: port, mark: "claimed", what: "link stand-in port", lock: portLock });
    const url = `http://127.0.0.1:${port}`;
    meta.link = { url, port, store: paths.store };
    writeJson(paths.meta, meta);
    const logFile = join(logs, "link-standin.log");
    const fd = openSync(logFile, "a");
    const child = startGroup(paths, "link stand-in", "node", [join(paths.src, "share-link", "hosts", "local", "server.mjs"), "--port", String(port), "--dir", paths.store], { cwd: paths.src, env: realEnv, stdio: ["ignore", fd, fd] });
    closeSync(fd);
    child.unref();
    meta.link.pgid = child.pid;
    writeJson(paths.meta, meta);
    if (!(await linkReady(meta.link, logFile, 20_000))) throw new Refusal(`the link stand-in did not answer on ${url} within 20 s; see ${logFile}`, EXIT.failed);
    log(`link stand-in on ${url}, group ${child.pid}`);
  }
  writeJson(paths.meta, meta);
  return doctor({ run: paths.id, rev });
}

/** Add the golden source homes available at the revision under test. */
function addSources(paths) {
  const fx = join(paths.src, "engine", "fixtures");
  for (const f of ["claude", "codex", "t3.sql"]) if (!existsSync(join(fx, f))) throw new Refusal(`the clone has no engine/fixtures/${f} to make the Codex and T3 homes from`, EXIT.failed);
  cpSync(join(fx, "claude"), join(paths.home, ".claude-golden"), { recursive: true });
  if (existsSync(join(fx, "pi"))) cpSync(join(fx, "pi"), join(paths.home, ".pi"), { recursive: true });
  cpSync(join(fx, "codex"), join(paths.home, ".codex"), { recursive: true });
  const db = join(paths.home, ".t3", "userdata", "statev2.sqlite");
  mkdirSync(join(paths.home, ".t3", "userdata"), { recursive: true });
  sh("sqlite3", [db], { input: readFileSync(join(fx, "t3.sql"), "utf8"), timeout: 60_000 });
  return {
    claude: { dir: ".claude", files: countFiles(join(paths.home, ".claude")) },
    "claude-golden": { dir: ".claude-golden", files: countFiles(join(paths.home, ".claude-golden")) },
    codex: { dir: ".codex", files: countFiles(join(paths.home, ".codex")) },
    ...(existsSync(join(paths.home, ".pi")) ? { pi: { dir: ".pi", files: countFiles(join(paths.home, ".pi")) } } : {}),
    t3: { db: ".t3/userdata/statev2.sqlite" },
  };
}

async function linkReady(link, logFile, waitMs) {
  const end = Date.now() + waitMs;
  while (Date.now() < end) {
    if (!groupAlive(link.pgid)) return false;
    if (readFileSync(logFile, "utf8").includes(`stand-in on ${link.url}`) && (await httpStatus(`${link.url}/aaaaaaaaaaaaaaaa`))) return true;
    await sleep(200);
  }
  return false;
}
async function httpStatus(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(1000), redirect: "manual" });
    await r.arrayBuffer();
    return r.status;
  } catch {
    return 0;
  }
}

function listeners(port) {
  const r = spawnSync("lsof", ["-nP", "-a", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpn"], { encoding: "utf8" });
  const out = [];
  let pid = 0;
  for (const line of (r.stdout ?? "").split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n")) out.push({ pid, name: line.slice(1) });
  }
  return out;
}

async function doctor(o) {
  const run = loadRun(o.run);
  const { paths, meta, cfg } = run;
  const c = checker("doctor: ");
  const guard = (name, fn) => {
    try {
      fn();
      c.check(name, true);
      return true;
    } catch (e) {
      c.check(name, false, e.message);
      return false;
    }
  };
  guard("agent home overrides stay inside the run and the inherited link endpoint is unset or off", () => envGuard(paths));
  const expected = resolveRev(cfg.repo, o.rev ?? "main");
  c.check("the build is at the expected revision", meta.rev === expected, meta.rev === expected ? short(expected) : `built at ${short(meta.rev)} but ${o.rev ?? "main"} is ${short(expected)}: stale, launch a new run`);
  const head = existsSync(paths.src) ? spawnSync("git", ["-C", paths.src, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim() : "";
  c.check("the clone is checked out at that revision", head === meta.rev, head ? short(head) : `${paths.src} is gone: stopped, launch a new run`);
  const vendor = join(paths.src, "cli", "vendor", PLATFORM);
  for (const [name, file] of [["wrapped", join(vendor, "wrapped")], ["wywo-render", join(vendor, "wywo-render")], ["tarball", meta.tarball ?? ""]]) {
    const ok = existsSync(file) && meta.binaries?.[name] === sha256(file);
    c.check(`${name} is the one this run built`, ok, ok ? "" : existsSync(file) ? "its bytes changed since launch: stale" : `${file || name} is missing: stopped or never built`);
  }
  const synthetic = guard("the synthetic home is this run's, with the files it was made with", () => homeGuard(paths));
  const ver = synthetic && existsSync(paths.src) ? spawnSync("node",
    [join(paths.src, "cli", "bin", "wywo.js"), "--version", "--only-dirs", "--claude-dir", join(paths.home, ".claude")],
    { env: appEnv(paths), encoding: "utf8", timeout: 20_000 }) : { stdout: "" };
  c.check("the built CLI (cli/bin/wywo.js --version) answers with the built version", ver.stdout?.trim() === meta.version, ver.stdout?.trim() || "no answer");
  guard("nothing changed in ~/Downloads", () => downloadsGuard(meta));
  const groups = [];
  if (meta.link) {
    const alive = groupAlive(meta.link.pgid);
    c.check("the link stand-in's process group is running", alive, alive ? `group ${meta.link.pgid}` : `group ${meta.link.pgid} is gone: stopped`);
    const ls = listeners(meta.link.port);
    const inGroup = new Set(procs().filter((p) => p.pgid === meta.link.pgid).map((p) => p.pid));
    const okListen = ls.length > 0 && ls.every((l) => l.name === `127.0.0.1:${meta.link.port}` && inGroup.has(l.pid));
    c.check(`port ${meta.link.port} listens on 127.0.0.1 only, from that group`, okListen, ls.map((l) => `${l.name} pid ${l.pid}${inGroup.has(l.pid) ? "" : " (not this run's)"}`).join(", ") || "nothing listens");
    const endpoint = `http://127.0.0.1:${Number(meta.link.port)}`;
    const status = okListen && meta.link.url === endpoint ? await httpStatus(`${endpoint}/aaaaaaaaaaaaaaaa`) : 0;
    c.check("the stand-in answers HTTP", status > 0, status ? `status ${status} for an unknown link` : "no answer");
    c.check("its storage is in the run folder", inside(meta.link.store, paths.dir), meta.link.store);
    if (alive) groups.push(meta.link.pgid);
  }
  const strays = runProcs(paths.id, []).filter((p) => !groups.includes(p.pgid));
  c.check("nothing else of this run is running", strays.length === 0, strays.map((p) => `${p.pid} ${p.args.slice(0, 80)}`).join("; "));
  console.log(`doctor: ${loadLine()}`);
  return c.done();
}

function guardCmd(o) {
  const { paths, meta } = loadRun(o.run);
  envGuard(paths);
  homeGuard(paths);
  downloadsGuard(meta);
  if (o.recap) {
    const r = readGuard(paths, o.recap, o.homes ? String(o.homes).split(",") : undefined);
    console.log(`guard: the engine read ${r.filesRead} files from ${r.homesFound} home${r.homesFound === 1 ? "" : "s"}, all of them the synthetic home's`);
  }
  console.log("guard: ok");
  return EXIT.ok;
}

function linkGuardCmd(o) {
  const { meta } = loadRun(o.run);
  const url = linkGuard(meta, o.endpoint);
  console.log(`link-guard: ${new URL(url).host} is this run's stand-in`);
  return EXIT.ok;
}

async function exec(o) {
  if (!o.name || !o.cmd?.length) throw new Refusal("exec needs --name NAME and -- COMMAND", EXIT.usage);
  const { paths, meta, cfg } = loadRun(o.run);
  envGuard(paths);
  homeGuard(paths);
  await waitForLoad(cfg, log);
  const child = startGroup(paths, `drive ${o.name}`, o.cmd[0], o.cmd.slice(1), {
    stdio: ["ignore", "inherit", "inherit"],
    env: { ...process.env, TMPDIR: paths.tmp, WYWO_LINK_ENDPOINT: "off", WYWO_LINK_TEST: "1" },
  });
  const limitKb = cfg.maxRssMb * 1024;
  let killedFor = null;
  const watch = setInterval(() => {
    const big = runProcs(paths.id, [child.pid]).find((p) => p.rssKb > limitKb);
    if (big && !killedFor) {
      killedFor = `pid ${big.pid} reached ${Math.round(big.rssKb / 1024)} MB, over WYWO_VERIFY_MAX_RSS_MB (${cfg.maxRssMb})`;
      log(`stopping drive ${o.name}: ${killedFor}`);
      stopGroup(child.pid);
      for (const p of runProcs(paths.id, [])) if (p.pid !== process.pid) try { process.kill(p.pid, "SIGKILL"); } catch {}
    }
  }, 1000);
  let timedOut = false;
  const timer = setTimeout(() => ((timedOut = true), log(`drive ${o.name} passed its ${o.timeout ?? 600} s timeout`), stopGroup(child.pid)), Number(o.timeout ?? 600) * 1000);
  const code = await new Promise((res) => child.on("exit", (c, s) => res(c ?? 128)));
  clearInterval(watch);
  clearTimeout(timer);
  if (groupAlive(child.pid)) {
    log(`drive ${o.name} left processes in its group; stopping them`);
    await stopGroup(child.pid);
  }
  try {
    downloadsGuard(meta);
  } catch (e) {
    log(e.message);
    return EXIT.refused;
  }
  if (killedFor) return 137;
  if (timedOut) return 124;
  return code;
}

async function cleanup(o) {
  const cfg = config();
  const paths = runPaths(checkRunId(o.run), cfg);
  const entries = owned(paths);
  const groups = [...new Set(entries.filter((e) => e.kind === "group").map((e) => e.value))];
  console.log(`cleanup: run ${paths.id}: ${entries.length} ownership entries, ${groups.length} process groups`);
  for (const g of groups) {
    if (!groupAlive(g)) continue;
    const ok = await stopGroup(g, (s) => console.log(`cleanup: ${s}`));
    console.log(`cleanup: group ${g} ${ok ? "stopped" : "still running"}`);
  }
  for (const p of runProcs(paths.id, [])) {
    console.log(`cleanup: stopping ${p.pid} carrying the run id: ${p.args.slice(0, 100)}`);
    try {
      process.kill(p.pid, "SIGTERM");
    } catch {}
  }
  await sleep(1000);
  for (const p of runProcs(paths.id, [])) try { process.kill(p.pid, "SIGKILL"); } catch {}
  const released = new Set(entries.filter((e) => e.kind === "release").map((e) => e.value));
  for (const e of entries.filter((x) => x.kind === "lock" || x.kind === "port")) {
    const lock = e.kind === "port" ? e.lock : e.value;
    if (released.has(lock)) continue;
    console.log(`cleanup: ${releaseLock(lock, paths.id) ? "released" : "not held by this run:"} ${lock}`);
  }
  const created = [...new Map(entries.filter((e) => e.kind === "dir" && e.mark === "created").map((e) => [e.value, e])).values()];
  console.log("cleanup: created by this run, before:");
  for (const e of created) console.log(`  ${existsSync(e.value) ? "exists " : "absent "} ${e.value}  (${e.what})`);
  for (const e of created) {
    if (!e.value.includes(paths.id) || inside(e.value, paths.captures)) {
      console.log(`cleanup: refusing to delete ${e.value}: its name does not carry the run id or it holds captures`);
      continue;
    }
    rmSync(e.value, { recursive: true, force: true });
  }
  console.log("cleanup: after:");
  for (const e of created) console.log(`  ${existsSync(e.value) ? "EXISTS " : "gone   "} ${e.value}`);
  const capFiles = existsSync(paths.captures) ? walk(paths.captures) : [];
  const capBytes = capFiles.reduce((n, f) => n + statSync(f).size, 0);
  console.log(`cleanup: captures kept: ${capFiles.length} files, ${capBytes} bytes in ${paths.captures}`);
  const survivors = [
    ...runProcs(paths.id, groups).map((p) => `process ${p.pid} (group ${p.pgid}): ${p.args.slice(0, 100)}`),
    ...entries.filter((e) => e.kind === "port").flatMap((e) => listeners(e.value).map((l) => `listener ${l.name} pid ${l.pid}`)),
    ...created.filter((e) => existsSync(e.value)).map((e) => `folder ${e.value}`),
    ...entries.filter((e) => (e.kind === "lock" || e.kind === "port") && lockHolder(e.kind === "port" ? e.lock : e.value)?.run === paths.id).map((e) => `lock ${e.kind === "port" ? e.lock : e.value}`),
  ];
  console.log(`cleanup: survivors: ${survivors.length ? "" : "none"}`);
  for (const s of survivors) console.log(`  ${s}`);
  return survivors.length ? EXIT.failed : EXIT.ok;
}
function walk(d) {
  return readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : e.isFile() ? [join(d, e.name)] : []));
}

async function main(argv) {
  const o = parse(argv);
  const cmd = o._[0];
  if (o.help || !cmd) {
    console.log(HELP);
    return o.help ? EXIT.ok : EXIT.usage;
  }
  if (cmd === "id") return console.log(newRunId()), EXIT.ok;
  if (!["launch", "doctor", "guard", "link-guard", "exec", "cleanup"].includes(cmd)) throw new Refusal(`unknown command ${cmd}\n\n${HELP}`, EXIT.usage);
  checkRunId(o.run);
  return { launch, doctor, guard: guardCmd, "link-guard": linkGuardCmd, exec, cleanup }[cmd](o);
}

process.on("SIGINT", () => process.exit(130));
process.on("SIGTERM", () => process.exit(143));
main(process.argv.slice(2))
  .then((code) => (process.exitCode = code))
  .catch((e) => {
    if (e instanceof Refusal) {
      console.error(`verify: ${e.message}`);
      process.exitCode = e.code;
    } else {
      console.error(e?.stack ?? String(e));
      process.exitCode = EXIT.failed;
    }
  });
