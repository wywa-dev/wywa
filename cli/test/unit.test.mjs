import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseArgs, UsageError } from "../lib/args.js";
import { facts, postText } from "../lib/facts.js";
import { findHomes, searchedPaths } from "../lib/homes.js";
import { fillPage } from "../lib/page.js";

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, "..", "..", "fixtures");
const recaps = () => {
  const edge = join(fixtures, "edge");
  const files = [join(fixtures, "recap.sample.json"), ...readdirSync(edge).filter((f) => f.endsWith(".json")).map((f) => join(edge, f))];
  return files.map((f) => [f.split("/").pop(), JSON.parse(readFileSync(f, "utf8"))]);
};

test("finds every agent home, skips look-alikes, and --only-dirs keeps only the given ones", () => {
  const home = mkdtempSync(join(tmpdir(), "wywo-homes-"));
  try {
    for (const d of [".claude/projects", ".claude-work/projects", ".claude-empty", ".claude-hist", ".codex", ".codex-active/sessions", ".codex-old/archived_sessions", "elsewhere/projects", ".t3/userdata"]) mkdirSync(join(home, d), { recursive: true });
    writeFileSync(join(home, ".claude-hist/history.jsonl"), "");
    writeFileSync(join(home, ".codex/history.jsonl"), '{"session_id":"synthetic","ts":1772445600,"text":"Check the example"}\n');
    writeFileSync(join(home, ".t3/userdata/statev2.sqlite"), "");
    const env = { CLAUDE_CONFIG_DIR: join(home, "elsewhere") };
    const found = findHomes({ claude: [], codex: [], onlyDirs: false }, home, env);
    assert.deepEqual(found.claude.sort(), [".claude", ".claude-hist", ".claude-work", "elsewhere"].map((d) => join(home, d)).sort());
    assert.deepEqual(found.codex.sort(), [".codex", ".codex-active"].map((d) => join(home, d)).sort());
    const named = findHomes({ claude: [], codex: [], onlyDirs: false }, home, { ...env, CODEX_HOME: join(home, ".codex-old") });
    assert.deepEqual(named.codex.sort(), [...found.codex, join(home, ".codex-old")].sort());
    assert.equal(found.t3, join(home, ".t3/userdata/statev2.sqlite"));

    const only = findHomes({ claude: ["/x/claude"], codex: [], onlyDirs: true }, home, env);
    assert.deepEqual(only, { claude: ["/x/claude"], codex: [], pi: [], t3: null });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Pi appears on the reading screen with a session override or only a Pi extension's workers", () => {
  const home = mkdtempSync(join(tmpdir(), "wywo-pi-"));
  try {
    const agent = join(home, ".pi", "agent");
    const sessions = join(home, "custom sessions");
    mkdirSync(agent, { recursive: true });
    mkdirSync(sessions);
    writeFileSync(join(agent, "settings.json"), JSON.stringify({ sessionDir: sessions }));
    const homes = (args, env = {}) => findHomes(parseArgs(args), home, env).pi;
    assert.equal(homes([]).length, 1);
    assert.equal(homes([], { PI_CODING_AGENT_SESSION_DIR: join(home, "missing") }).length, 0);
    assert.equal(homes(["--session-dir", sessions], { PI_CODING_AGENT_SESSION_DIR: "." }).length, 1);
    assert.equal(homes(["--only-dirs", "--pi-dir", sessions]).length, 1);
    const named = join(home, "explicit");
    mkdirSync(join(named, "sessions"), { recursive: true });
    writeFileSync(join(named, "settings.json"), '{"sessionDir":"missing"}');
    assert.equal(homes(["--pi-dir", named], { PI_CODING_AGENT_SESSION_DIR: join(home, "missing") }).length, 1);
    assert.equal(homes(["--only-dirs", "--pi-dir", named]).length, 1);
    mkdirSync(join(agent, "sessions"));
    assert.equal(homes([], { PI_CODING_AGENT_SESSION_DIR: join(home, "missing") }).length, 1);
    rmSync(join(agent, "sessions"), { recursive: true });
    rmSync(join(agent, "settings.json"));
    mkdirSync(join(agent, "state/example-ext/subagents/sessions"), { recursive: true });
    assert.equal(homes([]).length, 1);
    rmSync(join(agent, "state"), { recursive: true });
    mkdirSync(join(agent, "state/another-tool/subagents/v2/tasks/sa-1/session"), { recursive: true });
    assert.equal(homes([]).length, 1, "any extension's subagents/ with the same layout is read");
    rmSync(join(agent, "state"), { recursive: true });
    mkdirSync(join(agent, "state/another-tool/workers/sessions"), { recursive: true });
    mkdirSync(join(agent, "state/another-tool/subagents/archive"), { recursive: true });
    assert.equal(homes([]).length, 0, "a folder laid out otherwise is not a Pi home");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// Depends on realpathSync.native in cli/lib/pi-homes.js: Node's JavaScript realpathSync before 26 drops "pivot/.." by
// name before following the link, so this failed on Node 24 with it.
test("a ~ session dir that goes through a symlink before .. is resolved on the file system, as the engine resolves it", { skip: process.platform === "win32" }, () => {
  const home = mkdtempSync(join(tmpdir(), "wywo-pi-tilde-"));
  try {
    mkdirSync(join(home, "elsewhere", "inner"), { recursive: true });
    mkdirSync(join(home, "elsewhere", "moved-store", "--Users-test-app--"), { recursive: true });
    symlinkSync(join(home, "elsewhere", "inner"), join(home, "pivot"));
    const homes = (env) => findHomes(parseArgs([]), home, env).pi;
    assert.equal(homes({ PI_CODING_AGENT_SESSION_DIR: "~/pivot/../moved-store" }).length, 1, "~/pivot/.. is elsewhere/, not the home");
    assert.equal(homes({ PI_CODING_AGENT_SESSION_DIR: "~/moved-store" }).length, 0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a Pi extension folder whose name is not UTF-8 is skipped, as the engine skips it", () => {
  const home = mkdtempSync(join(tmpdir(), "wywo-pi-bytes-"));
  try {
    const state = join(home, ".pi", "agent", "state");
    mkdirSync(state, { recursive: true });
    const odd = Buffer.concat([Buffer.from(`${state}/ext-`), Buffer.from([0xff])]);
    try {
      mkdirSync(odd);
    } catch {
      return; // the file system refuses names that are not UTF-8 (macOS), so there is nothing to tell apart
    }
    mkdirSync(Buffer.concat([odd, Buffer.from("/subagents/sessions")]), { recursive: true });
    assert.equal(findHomes(parseArgs([]), home, {}).pi.length, 0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Pi discovery still finds the home after its launch directory is deleted", { skip: process.platform === "win32" }, () => {
  const home = mkdtempSync(join(tmpdir(), "wywo-pi-deleted-"));
  const cwd = process.cwd();
  try {
    mkdirSync(join(home, ".pi/agent/sessions"), { recursive: true });
    const project = join(home, "project");
    mkdirSync(project);
    process.chdir(project);
    rmSync(project, { recursive: true });
    assert.equal(findHomes(parseArgs([]), home, {}).pi.length, 1);
  } finally {
    process.chdir(cwd);
    rmSync(home, { recursive: true, force: true });
  }
});

test("the Pi reading screen recognizes moved session folders and skips linked settings", { skip: process.platform === "win32" }, () => {
  const root = mkdtempSync(join(tmpdir(), "wywo-pi-links-"));
  const home = join(root, "home");
  try {
    const agent = join(home, ".pi", "agent");
    const target = join(root, "external");
    mkdirSync(agent, { recursive: true });
    mkdirSync(target);
    writeFileSync(join(target, "settings.json"), '{"sessionDir":"missing"}');
    symlinkSync(join(target, "settings.json"), join(agent, "settings.json"));
    symlinkSync(target, join(agent, "sessions"));
    const count = () => findHomes(parseArgs([]), home, {}).pi.length;
    assert.equal(count(), 1);
    rmSync(join(agent, "sessions"));
    const workers = join(agent, "state/example-ext/subagents");
    mkdirSync(workers, { recursive: true });
    symlinkSync(target, join(workers, "sessions"));
    assert.equal(count(), 1);
    rmSync(join(workers, "sessions"));
    mkdirSync(join(workers, "v2"));
    mkdirSync(join(target, "each-task/session"), { recursive: true });
    symlinkSync(target, join(workers, "v2/tasks"));
    assert.equal(count(), 1);
    const moved = join(root, "agent-store");
    renameSync(agent, moved);
    symlinkSync(moved, agent);
    assert.equal(count(), 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the empty-history search list follows Pi's session directory overrides", () => {
  const home = mkdtempSync(join(tmpdir(), "wywo-pi-search-"));
  try {
    const named = join(home, "named");
    mkdirSync(named);
    writeFileSync(join(named, "settings.json"), JSON.stringify({ sessionDir: "~/configured" }));
    const paths = (args, vars = {}) => {
      const o = parseArgs(args);
      return searchedPaths(o, findHomes(o, home, vars), home, vars);
    };
    assert.ok(paths([]).includes(join(home, ".pi/agent")));
    const namedEnv = { PI_CODING_AGENT_DIR: named };
    assert.ok(paths([], namedEnv).includes(join(home, "configured")));
    const env = { ...namedEnv, PI_CODING_AGENT_SESSION_DIR: "~/env-overrides" };
    assert.ok(paths([], env).includes(join(home, "env-overrides")));
    const selected = paths(["--session-dir", "~/flag"], env);
    assert.ok(selected.includes(join(home, "flag")));
    assert.ok(!selected.includes(join(home, "env-overrides")));
    assert.deepEqual(paths(["--only-dirs", "--pi-dir", join(home, "missing")], env), [join(home, "missing")]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("T3CODE_HOME names T3 Code's database as T3 Code reads it, and ~/.t3 is kept when it names none", () => {
  const root = mkdtempSync(join(tmpdir(), "wywo-t3home-"));
  try {
    const home = join(root, "home");
    const db = (h) => join(h, "userdata", "statev2.sqlite");
    for (const h of [join(home, ".t3"), join(root, "t3 elsewhere"), join(home, "t3-tilde")]) {
      mkdirSync(join(h, "userdata"), { recursive: true });
      writeFileSync(db(h), "");
    }
    mkdirSync(join(root, "empty"));
    const t3 = (T3CODE_HOME, onlyDirs = false) => findHomes({ claude: onlyDirs ? ["/x/claude"] : [], codex: [], onlyDirs }, home, { T3CODE_HOME }).t3;
    assert.equal(t3(join(root, "t3 elsewhere")), db(join(root, "t3 elsewhere")));
    assert.equal(t3(" ~/t3-tilde "), db(join(home, "t3-tilde")));
    assert.equal(t3("~\\t3-tilde"), db(join(home, "t3-tilde")));
    assert.equal(t3(join(root, "empty")), db(join(home, ".t3")));
    assert.equal(t3("  "), db(join(home, ".t3")));
    assert.equal(t3(undefined), db(join(home, ".t3")));
    assert.equal(t3(join(root, "t3 elsewhere"), true), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the recap goes into the v1 slot, and text in it cannot close the script", () => {
  const recap = { schema: 1, projects: [{ label: "</script><script>alert(1)</script>" }], note: "a b" };
  const page = fillPage('<html><head></head><body><script type="application/json" id="recap">null</script><script type="module">x</script></body></html>', { recap });
  assert.equal((page.match(/<\/script>/g) ?? []).length, 2);
  const body = page.match(/<script id="recap" type="application\/json">([\s\S]*?)<\/script>/)[1];
  assert.deepEqual(JSON.parse(body), recap);
});

test("the reading page carries counts and no recap; the story page carries the recap and the clip's state", () => {
  const template = readFileSync(join(here, "..", "..", "story", "index.html"), "utf8");
  const slotOf = (page, id) => page.match(new RegExp(`<script id="${id}" type="application/json">([\\s\\S]*?)</script>`))[1];
  const reading = fillPage(template, { reading: { state: "reading", writtenAt: 1, homes: { claude: 3, codex: 2, t3: 1 } } });
  assert.equal(slotOf(reading, "recap"), "");
  assert.deepEqual(JSON.parse(slotOf(reading, "wywo-reading")).homes, { claude: 3, codex: 2, t3: 1 });
  const story = fillPage(template, { recap: { schema: 1 }, share: { dir: "~/Downloads/while-you-were-out-2026", clip: "pending" } });
  assert.deepEqual(JSON.parse(slotOf(story, "recap")), { schema: 1 });
  assert.equal(JSON.parse(slotOf(story, "wywo-share")).clip, "pending");
  assert.equal(slotOf(story, "wywo-reading"), "");
});

test("every fixture's post carries the phrase and the command and fits on X", () => {
  for (const [name, r] of recaps()) {
    const text = postText(facts(r));
    assert.match(text, /while you were out/, name);
    assert.match(text, /npx whileyouwereout/, name);
    assert.doesNotMatch(text, /WYWO|undefined|NaN|null/, name);
    assert.ok(text.length <= 280, `${name}: ${text.length} characters`);
  }
});

test("the post names the constellation and gives the time alone and peak concurrency", () => {
  const sample = recaps()[0][1];
  assert.equal(
    postText(facts({ ...sample, agentWork: { ...sample.agentWork, minutes: 9000, minutesAlone: 5000 }, fleet: { ...sample.fleet, peakParallel: { sessions: 21 } }, archetype: { id: "foreman" } })),
    "While I was out, my agents worked 83 hours without me, 21 at once at their peak.\nMy constellation: The Conductor.\n\nWhat did yours run while you were out? npx whileyouwereout",
  );
});

test("the ready post includes total hours when agents ran concurrently with no time alone", () => {
  const f = facts({ agentWork: { minutes: 6060, minutesAlone: 0 }, fleet: { peakParallel: { sessions: 2 } } });
  assert.equal(postText(f).split("\n")[0], "My agents ran 2 at once and worked 101 hours.");
});

test("one agent at a time is not posted as 'at once'", () => {
  const f = facts({ schema: 1, totals: { prompts: 10 }, agentWork: { minutes: 40, minutesAlone: 30 }, fleet: { peakParallel: { sessions: 1 } }, coverage: { partial: false }, period: { to: "2026-11-24" } });
  assert.equal(postText(f).split("\n")[0], "While I was out, my agents worked 30 minutes without me.");
});

test("the post leads with the shared lead's first number, and every kind of lead occurs in the fixtures", () => {
  const first = { aloneMinutes: /^While I was out, my agents worked .* without me/, peakParallel: /^My agents ran [\d,]+ at once/, prompts: /^[\d,]+ prompts to my coding agents\.$/ };
  const seen = new Set();
  for (const [name, r] of recaps()) {
    const f = facts(r);
    assert.match(postText(f).split("\n")[0], first[f.lead[0]], name);
    seen.add(f.lead.join(","));
  }
  for (const k of ["aloneMinutes,peakParallel", "aloneMinutes,prompts", "peakParallel,agentMinutes", "prompts"]) assert.ok(seen.has(k), `no fixture leads with ${k}`);
});

test("flags: bad dates, an empty --only-dirs and unknown options are refused", () => {
  assert.throws(() => parseArgs(["--from", "24/11/2026"]), UsageError);
  assert.throws(() => parseArgs(["--from", "2026-12-01", "--to", "2026-01-01"]), UsageError);
  assert.throws(() => parseArgs(["--only-dirs"]), UsageError);
  assert.throws(() => parseArgs(["--second-act"]), UsageError);
  assert.deepEqual(parseArgs(["--here", "--no-open"]).here, true);
  assert.equal(parseArgs(["--from", "2024-02-29", "--to", "2024-02-29"]).from, "2024-02-29");
  assert.equal(parseArgs(["--to", "2020-02-29"]).from, "2020-01-01");
});
