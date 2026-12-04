// Shared by verify.mjs and the drive specs: where a run lives, its ownership file, the guards, and
// the processes a run owns. Node built-ins only.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { cpus, homedir, loadavg } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { clearGitRepoEnv } from "../../../../scripts/git-env.mjs";

clearGitRepoEnv();

export const EXIT = { ok: 0, failed: 1, usage: 2, refused: 3, prereq: 4, busy: 5 };
export class Refusal extends Error {
  constructor(message, code = EXIT.refused) {
    super(message);
    this.code = code;
  }
}

export const SCRIPTS = dirname(realpathSync(fileURLToPath(import.meta.url)));
export const SKILL = dirname(SCRIPTS);
export const REAL_HOME = realpathSync(homedir());
export const PLATFORM = `${process.platform}-${process.arch}`;
const cache = join(REAL_HOME, ".cache", "agent-wrapped");

/** Every path a run uses, from the environment the skill documents. Each is resolved before use. */
export function config(env = process.env) {
  return {
    repo: realpathSync(env.WYWO_VERIFY_REPO ?? join(SKILL, "..", "..", "..")),
    root: resolve(env.WYWO_VERIFY_ROOT ?? join(cache, "verify", "runs")),
    tmp: env.WYWO_VERIFY_TMP ?? "/tmp",
    locks: resolve(env.WYWO_VERIFY_LOCKS ?? join(cache, "verify", "locks")),
    target: resolve(env.WYWO_VERIFY_TARGET ?? join(cache, "target-verify-wywo")),
    ports: env.WYWO_VERIFY_PORTS ?? "18800-18899",
    maxRssMb: Number(env.WYWO_VERIFY_MAX_RSS_MB ?? 3072),
    maxLoad: Number(env.WYWO_VERIFY_MAX_LOAD ?? 100),
    loadWaitS: Number(env.WYWO_VERIFY_LOAD_WAIT_S ?? 900),
    minFreeGb: Number(env.WYWO_VERIFY_MIN_FREE_GB ?? 4),
  };
}

export const RUN_ID = /^v\d{8}-\d{6}-[0-9a-f]{4}$/;
export function newRunId(now = new Date()) {
  const p = (n, w = 2) => String(n).padStart(w, "0");
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return `v${stamp}-${createHash("sha256").update(`${process.pid}${now.getTime()}${Math.random()}`).digest("hex").slice(0, 4)}`;
}

export function checkRunId(id) {
  if (!id || !RUN_ID.test(id)) throw new Refusal(`a run id looks like v20261124-163012-ab12 (verify.mjs id prints one); got ${id ? "another shape" : "none"}`, EXIT.usage);
  return id;
}

/** The run's folders. The synthetic home sits under /tmp because keys.py accepts only /tmp/ homes. */
export function runPaths(id, cfg = config()) {
  const dir = join(cfg.root, id);
  const home = join(cfg.tmp, `wywo-verify-${id}`);
  return {
    id,
    dir,
    owner: join(dir, "owner.jsonl"),
    meta: join(dir, "run.json"),
    captures: join(dir, "captures"),
    src: join(dir, "src"),
    buildHome: join(dir, "buildhome"),
    npm: join(dir, "npm"),
    tmp: join(dir, "tmp"),
    shim: join(dir, "shim"),
    store: join(dir, "store"),
    pkg: join(dir, "pkg"),
    home,
    marker: join(home, ".wywo-verify.json"),
  };
}

export const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
export const writeJson = (p, v) => writeFileSync(p, JSON.stringify(v, null, 2) + "\n");
/** The real path, through symlinks such as macOS's /tmp, of a path that may not exist yet. */
export function real(p) {
  const abs = resolve(p);
  try {
    return realpathSync(abs);
  } catch {
    const parent = dirname(abs);
    return parent === abs ? abs : join(real(parent), abs.slice(parent.length + 1));
  }
}
export const inside = (child, parent) => {
  const rel = relative(real(parent), real(child));
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith(sep) && rel !== "..");
};

export function own(paths, entry) {
  appendFileSync(paths.owner, JSON.stringify({ ...entry, at: new Date().toISOString() }) + "\n");
}
export function owned(paths) {
  if (!existsSync(paths.owner)) return [];
  return readFileSync(paths.owner, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

export function loadRun(id, cfg = config()) {
  const paths = runPaths(checkRunId(id), cfg);
  if (!existsSync(paths.meta)) throw new Refusal(`no run ${id} under ${cfg.root}: run verify.mjs launch --run ${id} first`, EXIT.failed);
  const meta = readJson(paths.meta);
  if (meta.id !== id) throw new Refusal(`${paths.meta} names run ${meta.id}, not ${id}`, EXIT.failed);
  return { paths, meta, cfg };
}

/** Names the variables only, never their values. */
export function envGuard(paths, env = process.env) {
  const problems = [];
  for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "T3CODE_HOME", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR"]) {
    const v = env[name];
    if (v === undefined || v === "") continue;
    if (!(inside(v, paths.dir) || inside(v, paths.home))) problems.push(`${name} is set and points outside this run's folders; run with env -u ${name}`);
  }
  const link = env.WYWO_LINK_ENDPOINT;
  if (link && link !== "off") problems.push("WYWO_LINK_ENDPOINT is set in the caller's environment; use vw to set it to off. The link drive sets its own endpoint after link-guard");
  if (problems.length) throw new Refusal(`refused before touching anything:\n  ${problems.join("\n  ")}`);
}

/** The synthetic home must be this run's: its marker names the run and its files are the ones counted when it was made. */
export function homeGuard(paths) {
  if (!existsSync(paths.marker)) throw new Refusal(`${paths.home} has no .wywo-verify.json, so it is not this run's synthetic home`);
  const m = readJson(paths.marker);
  if (m.run !== paths.id) throw new Refusal(`${paths.home} belongs to run ${m.run}, not ${paths.id}`);
  const files = countHistoryFiles(paths.home);
  if (files !== m.files) throw new Refusal(`${paths.home} holds ${files} history files; it held ${m.files} when this run made it`);
  const db = m.parts?.t3?.db;
  if (db && !existsSync(join(paths.home, db))) throw new Refusal(`${paths.home} has lost the T3 Code database this run made`);
  return m;
}

/**
 * What the engine counts in recap.engine.filesRead for one home: its session files and prompt history. With
 * `notBefore` (ms), as for --from, session files last modified before it are left out, as the engine skips them;
 * history.jsonl is read whatever its time.
 */
export function countFiles(dir, notBefore = -Infinity) {
  let n = 0;
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && (e.name.endsWith(".jsonl") || e.name.endsWith(".jsonl.zst")) && (e.name === "history.jsonl" || statSync(p).mtimeMs >= notBefore)) n++;
    }
  };
  walk(dir);
  return n;
}

/** The same over every .claude* and .codex* home in a synthetic home. T3 Code's database counts as a home, not a file. */
export function countHistoryFiles(home) {
  let n = 0;
  for (const e of readdirSync(home, { withFileTypes: true })) {
    if (e.isDirectory() && (e.name === ".pi" || e.name === ".claude" || e.name.startsWith(".claude-") || e.name === ".codex" || e.name.startsWith(".codex-"))) n += countFiles(join(home, e.name));
  }
  return n;
}

/** The homes in a run's synthetic home, by name, each with its history files. A marker from before T3 and Codex holds one Claude home. */
export const homeParts = (m) => m.parts ?? { claude: { dir: ".claude", files: m.files } };

/**
 * After a scan: the engine read exactly the files of the homes the drive gave it (`read`, names from the marker's
 * parts), from exactly those homes. Drives that pass --only-dirs --claude-dir <home>/.claude read ["claude"].
 */
export function readGuard(paths, recapFile, read = ["claude"], notBefore) {
  const m = homeGuard(paths);
  const parts = homeParts(m);
  const unknown = read.filter((k) => !parts[k]);
  if (unknown.length) throw new Refusal(`this run's synthetic home has no ${unknown.join(", ")} home; it has ${Object.keys(parts).join(", ")}`, EXIT.usage);
  const files = read.reduce((n, k) => n + (notBefore === undefined || !parts[k].dir ? (parts[k].files ?? 0) : countFiles(join(paths.home, parts[k].dir), notBefore)), 0);
  const e = readJson(recapFile).engine ?? {};
  if (e.filesRead !== files || e.homesFound !== read.length) {
    throw new Refusal(`the engine read ${e.filesRead} files from ${e.homesFound} homes; the ${read.join(", ")} home(s) it was given hold ${files} files in ${read.length}. Something else was read: stop and report it`);
  }
  return { filesRead: e.filesRead, homesFound: e.homesFound };
}

/** Names and modification times of ~/Downloads/while-you-were-away-*, so a run can prove it wrote nothing there. */
export function downloadsSnapshot(home = REAL_HOME) {
  const dir = join(home, "Downloads");
  const out = {};
  try {
    for (const name of readdirSync(dir)) if (name.startsWith("while-you-were-away-")) out[name] = statSync(join(dir, name)).mtimeMs;
  } catch {}
  return out;
}
export function downloadsGuard(meta, home = REAL_HOME) {
  const now = downloadsSnapshot(home);
  const before = meta.downloads ?? {};
  const changed = [...new Set([...Object.keys(now), ...Object.keys(before)])].filter((k) => now[k] !== before[k]);
  if (changed.length) throw new Refusal(`~/Downloads changed during this run: ${changed.join(", ")}`, EXIT.failed);
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
/** The link may go only to this run's own stand-in. Unset, unparsable, production or any other host refuses. */
export function linkGuard(meta, endpoint) {
  if (!endpoint) throw new Refusal("no link endpoint is set; a link drive names this run's stand-in, nothing else");
  let u;
  try {
    u = new URL(endpoint);
  } catch {
    throw new Refusal("the link endpoint is not a URL");
  }
  if (/(^|\.)(whileyouwere(?:away|out)\.dev|wywa\.dev|wywo\.app)$/i.test(u.hostname)) throw new Refusal(`${u.hostname} is production; no verify run may upload there`);
  if (!LOOPBACK.has(u.hostname)) throw new Refusal(`${u.hostname} is not loopback; a verify run uploads only to its own stand-in`);
  const mine = meta.link?.url;
  if (!mine) throw new Refusal("this run started no link stand-in (launch --link)");
  if (`${u.protocol}//${u.host}` !== mine) throw new Refusal(`${u.host} is not this run's stand-in (${new URL(mine).host}); unknown endpoints are refused`);
  return mine;
}

/** A lock is a folder: mkdir succeeds for one claimant only. Its holder.json names the run that holds it. */
export function claimLock(path, runId) {
  mkdirSync(dirname(path), { recursive: true });
  try {
    mkdirSync(path);
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    return { busy: lockHolder(path) ?? { run: "unknown" } };
  }
  writeJson(join(path, "holder.json"), { run: runId, pid: process.pid, at: new Date().toISOString() });
  return { busy: null };
}
export function lockHolder(path) {
  try {
    return readJson(join(path, "holder.json"));
  } catch {
    return null;
  }
}
export function releaseLock(path, runId) {
  if (lockHolder(path)?.run !== runId) return false;
  rmSync(path, { recursive: true, force: true });
  return true;
}

const bindable = (port) =>
  new Promise((res) => {
    const s = createServer();
    s.once("error", () => res(false));
    s.listen(port, "127.0.0.1", () => s.close(() => res(true)));
  });
const answers = (port) =>
  new Promise((res) => {
    const c = connect({ port, host: "127.0.0.1" });
    c.setTimeout(500);
    c.once("connect", () => (c.destroy(), res(true)));
    c.once("error", () => res(false));
    c.once("timeout", () => (c.destroy(), res(false)));
  });

/** The first port in the range that no verify run has locked, nothing answers on, and this process can bind on loopback. */
export async function claimPort(cfg, runId) {
  const m = /^(\d+)-(\d+)$/.exec(cfg.ports);
  if (!m) throw new Refusal(`WYWO_VERIFY_PORTS must look like 18800-18899`, EXIT.usage);
  for (let p = Number(m[1]); p <= Number(m[2]); p++) {
    const lock = join(cfg.locks, `port-${p}`);
    if (claimLock(lock, runId).busy) continue;
    if (!(await answers(p)) && (await bindable(p))) return { port: p, lock };
    releaseLock(lock, runId);
  }
  throw new Refusal(`no free port in WYWO_VERIFY_PORTS (${cfg.ports}): every one is locked by another verify run or in use`, EXIT.busy);
}

export function procs() {
  const out = execFileSync("ps", ["-A", "-o", "pid=,ppid=,pgid=,rss=,args="], { encoding: "utf8", maxBuffer: 64 << 20 });
  return out
    .split("\n")
    .map((l) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(l))
    .filter(Boolean)
    .map(([, pid, ppid, pgid, rss, args]) => ({ pid: +pid, ppid: +ppid, pgid: +pgid, rssKb: +rss, args }));
}
function ancestors(list) {
  const byPid = new Map(list.map((p) => [p.pid, p]));
  const out = new Set();
  for (let p = process.pid; p > 1 && !out.has(p); p = byPid.get(p)?.ppid ?? 0) out.add(p);
  return out;
}
/** Every process this run owns: in a group it recorded, or carrying its run id in its arguments, never this process or its parents. */
export function runProcs(runId, groups = [], list = procs()) {
  const mine = ancestors(list);
  const g = new Set(groups);
  return list.filter((p) => !mine.has(p.pid) && (g.has(p.pgid) || p.args.includes(runId)));
}
export function groupAlive(pgid) {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** SIGINT first, then SIGTERM, then SIGKILL, waiting between, so a recorder can finish its file. */
export async function stopGroup(pgid, log = () => {}) {
  for (const [sig, waitMs] of [["SIGINT", 5000], ["SIGTERM", 3000], ["SIGKILL", 1000]]) {
    if (!groupAlive(pgid)) return true;
    try {
      process.kill(-pgid, sig);
      log(`sent ${sig} to process group ${pgid}`);
    } catch {}
    const end = Date.now() + waitMs;
    while (Date.now() < end && groupAlive(pgid)) await sleep(100);
  }
  return !groupAlive(pgid);
}

/** Starts a command in a process group of its own and records the group before anything else can happen. */
export function startGroup(paths, what, cmd, args, opts = {}) {
  const child = spawn(cmd, args, { ...opts, detached: true });
  if (!child.pid) throw new Error(`could not start ${cmd}`);
  const groupOf = (pid) => Number(spawnSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim());
  const pgid = groupOf(child.pid) || child.pid;
  if (pgid !== child.pid || pgid === groupOf(process.pid)) {
    try {
      process.kill(child.pid, "SIGKILL");
    } catch {}
    throw new Error(`${what} did not get a process group of its own (pid ${child.pid}, group ${pgid})`);
  }
  own(paths, { kind: "group", value: pgid, mark: "created", what });
  return child;
}

/** Waits while the one-minute load is above the limit, as AGENTS.md asks; refuses after the wait. */
export async function waitForLoad(cfg, log = console.error) {
  const end = Date.now() + cfg.loadWaitS * 1000;
  while (loadavg()[0] > cfg.maxLoad) {
    if (Date.now() > end) throw new Refusal(`the one-minute load stayed above ${cfg.maxLoad} for ${cfg.loadWaitS} s; try later`, EXIT.busy);
    log(`load ${loadavg()[0].toFixed(0)} is above ${cfg.maxLoad}; waiting`);
    await sleep(30_000);
  }
}
export const loadLine = () => `load ${loadavg()[0].toFixed(2)} on ${cpus().length} cores`;

export function which(tool, env = process.env) {
  for (const d of (env.PATH ?? "").split(":")) {
    if (!d) continue;
    const p = join(d, tool);
    try {
      if (statSync(p).isFile()) return p;
    } catch {}
  }
  return null;
}
export const SETUP = {
  git: "xcode-select --install",
  bun: "brew install oven-sh/bun/bun",
  node: "install Node 18 or later",
  cargo: "install rustup, then rustup default stable",
  rustc: "install rustup, then rustup default stable",
  python3: "brew install python",
  ffprobe: "brew install ffmpeg",
  ffmpeg: "brew install ffmpeg",
  lsof: "part of macOS; on Linux apt install lsof",
  sqlite3: "part of macOS; on Linux apt install sqlite3",
  "sandbox-exec": "part of macOS (the no-network drive runs only there)",
  osascript: "part of macOS",
};
export function needTools(tools, env = process.env) {
  const missing = tools.filter((t) => !which(t, env));
  if (missing.length) throw new Refusal(`missing prerequisite: ${missing.map((t) => `${t} (${SETUP[t] ?? "install it"})`).join(", ")}`, EXIT.prereq);
}

export const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

/** The environment the app runs in: the synthetic home as HOME, the stand-ins first on PATH, nothing that names a real history. */
export function appEnv(paths, extra = {}) {
  const env = { ...process.env };
  for (const k of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "T3CODE_HOME", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "CI"]) delete env[k];
  return {
    ...env,
    HOME: paths.home,
    PATH: `${paths.shim}:${process.env.PATH}`,
    TMPDIR: paths.tmp,
    npm_config_cache: paths.npm,
    npm_config_update_notifier: "false",
    WYWO_LINK_ENDPOINT: "off",
    ...extra,
    WYWO_LINK_TEST: "1",
  };
}

/** A fresh output folder for one drive, inside the synthetic home, named so keys.py's recap search finds it. */
export function outDir(paths, name, year = new Date().getFullYear()) {
  const parent = join(paths.home, "out", name);
  if (existsSync(parent)) rmSync(parent, { recursive: true, force: true });
  const dir = join(parent, `while-you-were-away-${year}`);
  if (!inside(dir, paths.home)) throw new Refusal(`${dir} is outside the synthetic home`);
  return dir;
}

/** A new folder for one drive's captures, with what made them: feature, then feature-2, feature-3, so a rerun never overwrites. */
export function captureDir(run, feature, entry) {
  let dir = join(run.paths.captures, feature);
  for (let n = 2; existsSync(dir); n++) dir = join(run.paths.captures, `${feature}-${n}`);
  mkdirSync(dir, { recursive: true });
  console.log(`captures: ${dir}`);
  writeJson(join(dir, "meta.json"), { run: run.paths.id, rev: run.meta.rev, feature, entry, at: new Date().toISOString(), load: loadLine() });
  return dir;
}

/** Prints PASS or FAIL per check and remembers failures; `done()` exits 0 only with checks run and none failed. */
export function checker(prefix = "") {
  const results = [];
  let refused = false;
  const check = (name, ok, detail = "") => {
    results.push({ name, ok: Boolean(ok), detail });
    console.log(`${ok ? "PASS" : "FAIL"} ${prefix}${name}${detail ? `: ${detail}` : ""}`);
    return Boolean(ok);
  };
  return {
    results,
    check,
    /** The read guard as a check: a recap that read anything but the synthetic home fails it and makes the drive exit 3. */
    read(name, paths, recapFile, homes = ["claude"], notBefore) {
      try {
        const g = readGuard(paths, recapFile, homes, notBefore);
        return check(`${name}: the engine read only the synthetic home`, true, `${g.filesRead} files, ${g.homesFound} home${g.homesFound === 1 ? "" : "s"}: ${homes.join(", ")}`);
      } catch (e) {
        if (e instanceof Refusal) refused = true;
        return check(`${name}: the engine read only the synthetic home`, false, e.message);
      }
    },
    done() {
      const failed = results.filter((r) => !r.ok).length;
      console.log(`${results.length - failed}/${results.length} pass`);
      if (refused) return EXIT.refused;
      return results.length > 0 && failed === 0 ? EXIT.ok : EXIT.failed;
    },
  };
}
