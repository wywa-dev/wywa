#!/usr/bin/env node
// Installs whileyouwereout and one platform package from their tarballs as npx would from the registry, with an empty npm cache
// and no registry to fall back on, then runs `whileyouwereout --help` and a full run on a synthetic home copied from
// engine/fixtures. It passes when both exit 0 and the full run writes the story page, the recap and the three cards.
// The home is both HOME and, on Windows, USERPROFILE, where Node finds it; npx runs through the shell there, as a
// person types it in cmd.
// usage: node scripts/release/smoke.mjs <packages-dir> <platform>     e.g. linux-x64, win32-x64
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const [dirArg, platform] = process.argv.slice(2);
if (!dirArg || !platform) {
  console.error("usage: node scripts/release/smoke.mjs <packages-dir> <platform>");
  process.exit(2);
}
const dir = resolve(dirArg);
const main = readdirSync(dir).find((f) => /^whileyouwereout-\d.*\.tgz$/.test(f));
const version = main?.slice("whileyouwereout-".length, -".tgz".length);
const plat = `wywo-${platform}-${version}.tgz`;
if (!main || !existsSync(join(dir, plat))) {
  console.error(`smoke: need whileyouwereout-<version>.tgz and ${plat} in ${dir}`);
  process.exit(2);
}

const win = process.platform === "win32";
const work = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), "wywo-smoke-"));
const home = join(work, "home");
const out = join(work, "out");
cpSync(join(repo, "engine/fixtures/claude"), join(home, ".claude"), { recursive: true });
cpSync(join(repo, "engine/fixtures/codex"), join(home, ".codex"), { recursive: true });
mkdirSync(out);

const drop = new Set(["HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "T3CODE_HOME", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "WYWO_LINK_ENDPOINT", "NPM_CONFIG_REGISTRY"]);
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !drop.has(k.toUpperCase()))),
  HOME: home,
  ...(win ? { USERPROFILE: home } : {}),
  TMPDIR: work,
  WYWO_LINK_ENDPOINT: "off",
  WYWO_LINK_TEST: "1",
  npm_config_cache: join(work, "npm"),
  npm_config_registry: "http://127.0.0.1:9/",
  npm_config_update_notifier: "false",
  npm_config_audit: "false",
  npm_config_fund: "false",
};
const quote = (a) => (/[\s"&|<>^()%!]/.test(a) ? `"${a}"` : a);

function wywo(args) {
  const homes = ["--only-dirs", "--claude-dir", join(home, ".claude"), "--codex-dir", join(home, ".codex")];
  const full = ["--yes", "--offline", `--package=${join(dir, main)}`, `--package=${join(dir, plat)}`, "whileyouwereout", ...homes, ...args];
  const o = { env, cwd: work, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 600_000, maxBuffer: 16 << 20 };
  const t0 = Date.now();
  const r = win ? spawnSync(["npx", ...full].map(quote).join(" "), { ...o, shell: true }) : spawnSync("npx", full, o);
  return { code: r.status, out: r.stdout ?? "", err: `${r.stderr ?? ""}${r.error ? `\n${r.error.message}` : ""}`, secs: Math.round((Date.now() - t0) / 1000) };
}

const node = spawnSync(process.execPath, ["--version"], { encoding: "utf8" }).stdout.trim();
const npm = spawnSync(win ? "npm --version" : "npm", win ? [] : ["--version"], { encoding: "utf8", shell: win }).stdout.trim();
console.log(`== node ${node}, npm ${npm}, whileyouwereout ${version} with wywo-${platform}`);
let fails = 0;
const tail = (s) => s.trim().split(/\r?\n/).slice(-20).map((l) => `  ${l}`).join("\n");

const help = wywo(["--help"]);
if (help.code === 0 && /whileyouwereout/.test(help.out + help.err)) console.log("PASS --help");
else {
  console.log(`FAIL --help: exit ${help.code}\n${tail(help.out + help.err)}`);
  fails = 1;
}

const run = wywo(["--agent", "off", "--no-open", "--out-dir", out]);
const written = existsSync(out) ? readdirSync(out) : [];
const cards = written.filter((f) => /-(wide|story|feed)\.png$/.test(f)).length;
if (run.code === 0 && written.includes("story.html") && written.includes("recap.json") && cards === 3) {
  console.log(`PASS run: exit 0 in ${run.secs} s; wrote ${written.join(" ")}`);
} else {
  console.log(`FAIL run: exit ${run.code} in ${run.secs} s; wrote ${written.join(" ") || "nothing"}\n${tail(run.err)}`);
  fails = 1;
}
rmSync(work, { recursive: true, force: true });
process.exitCode = fails;
