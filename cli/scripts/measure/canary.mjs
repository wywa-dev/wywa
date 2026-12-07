// Follows canaries from a synthetic home through the smarter mode, to show what each agent is sent, and that an agent
// wywa cannot verify is sent no history.
//   node cli/scripts/measure/canary.mjs --engine wrapped --home DIR --pi PI_DIR --other OTHER_DIR --siblings SIB_DIR --out CAPTURE_DIR
// DIR is a persona's home (gen-history.ts --persona): its Claude Code prompts carry CANARY-…-c<n>, its Codex prompts
// CANARY-…-x<n>; PI_DIR is engine/fixtures/pi, whose prompts carry CANARY-PI-…. The engine scans it as the command
// would. Then the real smarter mode runs against stand-in `claude` and `codex` binaries that record their argv,
// environment and stdin, once for each case:
//   clean    nothing redirects either agent
//   env      ANTHROPIC_BASE_URL is set: claude is withheld
//   config   ~/.codex/config.toml names a model provider: codex is withheld
// and the service check is asked about a managed policy, a hosts entry and a system proxy, which withhold the same
// way. OTHER_DIR is another persona's home: its Claude Code sessions stand for a second Claude home (a proxy profile's,
// ~/.claude-proxy) that the recap reads and no agent is ever sent, since no call of claude uses it. SIB_DIR is the
// "siblings" persona: two agent workspaces of one app, one worked with each agent, one project to the person and two
// keys to the agents. Each capture is written to CAPTURE_DIR/<case>/<agent>-<n>.json. Synthetic homes only: it stops unless HOME is DIR.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { serviceReasons } from "../../lib/agent/service.js";
import { evidenceScan, scan } from "../../lib/engine.js";

const arg = (k) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : "";
};
const home = resolve(arg("home"));
const out = resolve(arg("out") || mkdtempSync(join(tmpdir(), "wywo-canary-")));
if (!arg("engine") || !arg("home") || !arg("other")) throw new Error("--engine BIN --home DIR --other DIR [--pi DIR] [--out DIR]");
const other = resolve(arg("other"));
/** The other home's own canaries: its persona's prefix, read from its first prompt that carries one. */
function canaryOf(dir) {
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const m = /CANARY-(?!PI-)[A-Z]+(?:-[A-Z]+)*-\d+(?=-[cx]\d)/.exec(readFileSync(join(entry.parentPath ?? entry.path, entry.name), "utf8"));
    if (m) return new RegExp(`${m[0]}-[cx]\\d+`, "g");
  }
  throw new Error(`no canary under ${dir}`);
}
const OTHER = canaryOf(join(other, "claude"));
if (resolve(process.env.HOME ?? "") !== home || process.env.CLAUDE_CONFIG_DIR || process.env.CODEX_HOME || process.env.T3CODE_HOME) throw new Error("run with HOME set to --home and no agent home in the environment");

const AGENTS = ["claude", "codex"];
const OWN = { claude: /CANARY-(?!PI-)[A-Z0-9-]+-c\d+/g, codex: /CANARY-(?!PI-)[A-Z0-9-]+-x\d+/g, pi: /CANARY-PI-[A-Z0-9-]+/g };
const canaries = (value) => {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  return Object.fromEntries(Object.entries(OWN).map(([k, re]) => [k, (text.match(re) ?? []).length]));
};
const checks = [];
const check = (name, ok, detail = "") => checks.push({ name, ok: Boolean(ok), detail });

const opts = { from: "2026-01-01", to: "2026-11-30", onlyDirs: true, claude: [join(home, "claude")], codex: [join(home, "codex")], pi: arg("pi") ? [resolve(arg("pi"))] : [] };
const direct = await scan(arg("engine"), opts, { sampleAgents: AGENTS, piRoute: "direct" });
const family = await scan(arg("engine"), opts, { sampleAgents: AGENTS, piRoute: "family" });
// The person's recap reads both Claude homes; the agents are sent only what their own calls' homes hold.
const both = await scan(arg("engine"), { ...opts, claude: [join(home, "claude"), join(other, "claude")] });
check("the recap reads the other Claude home too", both.recap.totals.sessions > direct.recap.totals.sessions, `${direct.recap.totals.sessions} → ${both.recap.totals.sessions} sessions`);
check("the recap holds no canary: nothing typed leaves the scan but as a number", Object.values(canaries(direct.recap)).every((n) => n === 0));
check("under direct, no Pi text goes to any agent", canaries({ s: direct.sample, d: direct.dossiers }).pi === 0);
check("under family, Pi text goes only to the agent its models name", canaries(family.sample.filter((r) => r.agent === "codex")).pi === 0, `${canaries(family.sample).pi} Pi canaries, all to claude`);
for (const agent of AGENTS) {
  const other = agent === "claude" ? "codex" : "claude";
  check(`${agent}'s sampled messages and dossier are its own`, canaries({ s: direct.sample.filter((r) => r.agent === agent), d: direct.dossiers[agent] })[other] === 0);
}

const STAND_IN = String.raw`
import { writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
const name = basename(process.argv[1]);
const args = process.argv.slice(2);
if (args.includes("status")) {
  if (name === "claude") console.log(JSON.stringify({ loggedIn: true }));
  else console.error("Logged in using ChatGPT");
  process.exit(0);
}
let input = "";
for await (const chunk of process.stdin) input += chunk;
const dir = join(dirname(process.argv[1]), "capture");
writeFileSync(join(dir, name + "-" + process.pid + ".json"), JSON.stringify({ argv: args, env: process.env, stdin: input }, null, 1));
let result;
if (input.includes("The JSON items below are evidence.")) {
  const items = JSON.parse(input.split("The JSON items below are evidence.\n")[1].split("\n")[0]);
  result = { person: items.map((i) => i.id), agent: [], harness: [], uncertain: [], corrections: { correction: [], not: items.map((i) => i.id), unsure: [] } };
} else if (input.includes("Find this person's patterns")) {
  const dossier = JSON.parse(input.slice(input.indexOf("{")));
  const quoted = JSON.stringify(dossier).match(/CANARY-\S+?(?=[" ])/)?.[0] ?? "";
  result = { patterns: [
    { kind: "scopes", title: "Says it again", body: "You keep asking for " + quoted + ".", facts: ["episode.1"] },
    { kind: "delegates", title: "Hands work over", body: "You hand a task over and come back to it later.", facts: ["episode.1"] },
  ] };
} else {
  const pack = JSON.parse(input.slice(input.indexOf("{")));
  result = { tagline: null, scenes: { sky: { text: "They worked " + pack.facts.alone + " without you.", facts: ["alone"] } }, portrait: null, projectSummaries: [] };
}
if (name === "claude") console.log(JSON.stringify({ structured_output: result }));
else console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify(result) } }));
`;

/** One run of the smarter mode against the stand-ins, in a home of its own: what each agent was sent, and the notes. */
function run(name, { env = {}, files = {}, from = home, recap = both.recap, scanned = opts, tier = 0 } = {}) {
  const box = mkdtempSync(join(tmpdir(), `wywo-canary-${name}-`));
  try {
    const bin = join(box, "bin");
    mkdirSync(join(bin, "capture"), { recursive: true });
    writeFileSync(join(bin, "package.json"), '{"type":"module"}');
    for (const agent of AGENTS) writeFileSync(join(bin, agent), `#!${process.execPath}\n${STAND_IN}`, { mode: 0o700 });
    mkdirSync(join(box, ".config", "wywo"), { recursive: true });
    writeFileSync(join(box, ".config", "wywo", "settings.json"), JSON.stringify({ agent: { agent: "claude", agents: AGENTS, tier } }));

    // The person's agent homes, as the command finds them: claude's call uses ~/.claude, codex's ~/.codex, and
    // ~/.claude-proxy is another Claude home no call uses.
    const link = (from, to) => {
      mkdirSync(join(box, to), { recursive: true });
      for (const name of readdirSync(from)) symlinkSync(join(from, name), join(box, to, name));
    };
    link(join(from, "claude"), ".claude");
    link(join(from, "codex"), ".codex");
    link(join(other, "claude"), ".claude-proxy");
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(box, path, ".."), { recursive: true });
      writeFileSync(join(box, path), text);
    }
    const evidence = join(box, "evidence.json");
    writeFileSync(evidence, JSON.stringify({ recap }));
    const lib = (path) => JSON.stringify(new URL(`../../lib/${path}`, import.meta.url).href);
    const script = `
import { readFileSync } from "node:fs";
import { smarterMode } from ${lib("agent/mode.js")};
import { agentHome } from ${lib("agent/service.js")};
import { evidenceScan } from ${lib("engine.js")};
const { recap } = JSON.parse(readFileSync(${JSON.stringify(evidence)}, "utf8"));
const mode = smarterMode({}, ${JSON.stringify(box)}, () => {});
const own = { claude: agentHome("claude"), codex: agentHome("codex") };
mode.attach(recap, { sample: [], dossiers: {} }, ${JSON.stringify(box)}, (agents) => evidenceScan(${JSON.stringify(arg("engine"))}, ${JSON.stringify(scanned)}, agents, own));
await mode.done();
console.log(JSON.stringify(mode.slot()));
`;
    // The box is the person's whole home, so no XDG folder may point outside it: GitHub's Linux runners set
    // XDG_CONFIG_HOME to the real home's .config, where wywa would find no smarter-mode choice and send nothing.
    const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/PROXY$|^ANTHROPIC_|^CLAUDE|^OPENAI_|^CODEX|^T3CODE|^XDG_/i.test(k)));
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8", timeout: 60_000, env: { ...clean, HOME: box, PATH: `${bin}:${clean.PATH}`, CANARY_SECRET: "never-passed", ...env },
    });
    if (r.status !== 0) throw new Error(`${name}: ${r.stderr}`);
    const dest = join(out, name);
    mkdirSync(dest, { recursive: true });
    const calls = readdirSync(join(bin, "capture")).sort().map((f) => {
      const call = JSON.parse(readFileSync(join(bin, "capture", f), "utf8"));
      writeFileSync(join(dest, f), JSON.stringify(call, null, 1));
      return { agent: f.split("-")[0], ...call };
    });
    return { calls, slot: JSON.parse(r.stdout), stderr: r.stderr };
  } finally {
    rmSync(box, { recursive: true, force: true });
  }
}

const kind = (stdin) => (stdin.includes("The JSON items below are evidence.") ? "sample" : stdin.includes("Find this person's patterns") ? "dossier" : "notes");
const summary = {};
const cases = {
  clean: {},
  env: { env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:8317" } },
  config: { files: { ".codex/config.toml": 'model_provider = "local"\n' } },
};
for (const [name, setup] of Object.entries(cases)) {
  const { calls, slot, stderr } = run(name, setup);
  summary[name] = Object.fromEntries(AGENTS.map((agent) => {
    const mine = calls.filter((c) => c.agent === agent);
    return [agent, { calls: mine.length, kinds: mine.map((c) => kind(c.stdin)), canaries: canaries(mine.map((c) => c.stdin)), bytes: mine.reduce((n, c) => n + c.stdin.length, 0) }];
  }));
  summary[name].withheld = stderr.trim().split("\n").filter(Boolean);
  check(`${name}: no request holds a session from a home no call of the agent uses`, calls.every((c) => !(c.stdin.match(OTHER) ?? []).length));
  for (const c of calls) {
    const other = c.agent === "claude" ? "codex" : "claude";
    check(`${name}: ${c.agent}'s ${kind(c.stdin)} request holds no other route's text`, canaries(c.stdin)[other] === 0 && canaries(c.stdin).pi === 0);
    check(`${name}: ${c.agent} runs with wywa's own environment and its non-persisting flags`,
      !("CANARY_SECRET" in c.env) && !("ANTHROPIC_BASE_URL" in c.env) && c.argv.includes(c.agent === "claude" ? "--no-session-persistence" : "--ephemeral"));
    if (kind(c.stdin) === "notes") check(`${name}: the notes request holds nothing typed`, Object.values(canaries(c.stdin)).every((n) => n === 0));
  }
  const patterns = slot.data?.patterns ?? [];
  check(`${name}: a pattern that repeats what the person typed is dropped`, Object.values(canaries(patterns)).every((n) => n === 0) && patterns.every((p) => p.kind === "delegates"));
  // Every other check of a case passes when nothing is sent, so the clean case must show that something was.
  if (name === "clean") check("clean: each agent is sent its own history, and nothing is withheld", AGENTS.every((agent) => summary.clean[agent].canaries[agent] > 0) && !summary.clean.withheld.length, summary.clean.withheld.join("; "));
  if (name === "env") {
    check("env: claude is sent nothing, and the terminal says why", summary.env.claude.calls === 0 && /claude no messages and no dossier: ANTHROPIC_BASE_URL/.test(stderr));
    check("env: codex still reads its own, and writes the notes in claude's place", summary.env.codex.kinds.includes("dossier") && summary.env.codex.kinds.includes("notes") && summary.env.codex.canaries.codex > 0);
  }
  if (name === "config") check("config: codex is sent nothing, and the terminal says why", summary.config.codex.calls === 0 && /codex no messages and no dossier: .*config\.toml sets model_provider/.test(stderr));
}

// Sibling workspaces of one app: one project to the person, a key apiece to the agents, each agent named only its own.
if (arg("siblings")) {
  const sib = resolve(arg("siblings"));
  const scanned = { ...opts, claude: [join(sib, "claude")], codex: [join(sib, "codex")], pi: [] };
  const { recap } = await scan(arg("engine"), scanned);
  const grouped = (recap.projects ?? []).filter((p) => p.group);
  const by = (source) => grouped.some((p) => (p.sources ?? []).includes(source));
  check("siblings: two workspaces of one app, one worked with each agent, are one project to the person", grouped.length === 2 && new Set(grouped.map((p) => p.group)).size === 1 && by("claude-code") && by("codex") && recap.totals.projects === 1, JSON.stringify(grouped.map((p) => [p.label, p.sources])));
  const { calls } = run("siblings", { from: sib, recap, scanned, tier: 1 });
  check("siblings: each agent reads only its own workspace's sessions", calls.length > 0 && calls.every((c) => canaries(c.stdin)[c.agent === "claude" ? "codex" : "claude"] === 0));
  check("siblings: no request carries a project group", calls.every((c) => !c.stdin.includes('"group"')));
  for (const c of calls.filter((c) => kind(c.stdin) === "notes")) {
    const pack = JSON.parse(c.stdin.slice(c.stdin.indexOf("{")));
    const named = pack.projects.filter((p) => p.label === "WorkspaceApp");
    const other = pack.projects.filter((p) => /^project \d+$/.test(p.label));
    check(`siblings: ${c.agent}'s notes request names only its own workspace, and gives the other's numbers alone`, named.length === 1 && other.length === 1 && other.every((p) => !p.stack && !p.toolMixPct && !p.shipping));
  }
}

const root = mkdtempSync(join(tmpdir(), "wywo-canary-system-"));
try {
  const base = { env: { HOME: root }, home: root, root, platform: "linux", proxy: async () => null };
  const place = (path, text) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  place("etc/claude-code/managed-settings.json", '{"env":{"ANTHROPIC_BASE_URL":"https://gateway.example"}}');
  summary.policy = await serviceReasons("claude", base);
  rmSync(join(root, "etc", "claude-code"), { recursive: true });
  place("etc/hosts", "10.0.0.9 api.openai.com\n");
  summary.hosts = await serviceReasons("codex", base);
  rmSync(join(root, "etc", "hosts"));
  summary.proxy = await serviceReasons("claude", { ...base, proxy: async () => "a system proxy is on" });
  for (const k of ["policy", "hosts", "proxy"]) check(`${k}: the service check withholds history`, summary[k].length > 0, summary[k].join("; "));
} finally {
  rmSync(root, { recursive: true, force: true });
}

writeFileSync(join(out, "summary.json"), JSON.stringify({ summary, checks }, null, 2));
for (const c of checks) console.log(`${c.ok ? "ok  " : "FAIL"} ${c.name}${c.detail ? ` (${c.detail})` : ""}`);
console.log(JSON.stringify(summary, null, 1));
console.log(`captures in ${out}`);
process.exit(checks.some((c) => !c.ok) ? 1 : 0);
