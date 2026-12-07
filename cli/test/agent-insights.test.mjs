import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "../lib/args.js";
import { buildFactsPack, scopedDossier } from "../lib/agent/facts-pack.js";
import { groundInsights, groundPatterns } from "../lib/agent/grounding.js";
import { runAgent } from "../lib/agent/runner.js";
import { serviceReasons } from "../lib/agent/service.js";
import { saveSetting } from "../lib/settings.js";

const sample = () => JSON.parse(readFileSync(new URL("../../fixtures/recap.sample.json", import.meta.url)));
/** The sample recap with its first two projects worked in by Claude Code alone, and the rest by Codex. */
const routed = () => {
  const r = sample();
  r.projects.forEach((p, k) => (p.sources = k < 2 ? ["claude-code"] : ["codex"]));
  return r;
};

test("the command accepts agent choice, the Pi route and caller-written notes", () => {
  const options = parseArgs(["--agent", "claude", "--facts-out", "--pi-route", "family"]);
  assert.deepEqual([options.agent, options.factsOut, options.piRoute], ["claude", true, "family"]);
  assert.match(parseArgs(["--insights", "notes.json"]).insights, /notes\.json$/);
  assert.throws(() => parseArgs(["--agent", "unknown"]), /claude.*codex.*off/);
  assert.throws(() => parseArgs(["--pi-route", "anywhere"]), /direct.*family.*off/);
});

test("project names go only to an agent that worked on them, and runs only to the agent that ran them", () => {
  const r = routed();
  const names = r.projects.map((p) => p.label);
  assert.ok(!names.some((name) => JSON.stringify(buildFactsPack(r, 0, "claude")).includes(name)), "without p, no project name goes anywhere");
  const claude = buildFactsPack(r, 1, "claude");
  assert.deepEqual(claude.givenNames, names.slice(0, 2));
  assert.deepEqual(claude.projects.slice(2).map((p) => p.label), names.slice(2).map((_, k) => `project ${k + 3}`));
  assert.ok(!names.slice(2).some((name) => JSON.stringify(claude).includes(name)));
  assert.ok("longestRun.toolCalls" in claude.facts, "Claude ran the longest run, so it reads its details");
  assert.ok(!("longestRun.toolCalls" in buildFactsPack(r, 1, "codex").facts), "Codex did not");
});

test("sibling workspaces that share a name stay apart for each agent: its own by name, the other's as numbers only", () => {
  const r = sample();
  r.projects = [
    { ...r.projects[0], label: "WorkspaceApp", group: "WorkspaceApp", sources: ["claude-code"], stack: ["html", "typescript"], prompts: 0, sessions: 2 },
    { ...r.projects[1], label: "WorkspaceApp", group: "WorkspaceApp", sources: ["codex"], stack: ["javascript", "python"], prompts: 13, sessions: 5 },
  ];
  const claude = buildFactsPack(r, 1, "claude");
  assert.deepEqual(claude.projects.map((p) => p.label), ["WorkspaceApp", "project 2"]);
  assert.ok(claude.projects.every((p) => !("group" in p)), "no group goes to an agent");
  assert.deepEqual(claude.projects[0].stack, ["html", "typescript"]);
  assert.equal(claude.projects[1].stack, undefined);
  assert.ok(!JSON.stringify(claude).includes("python"), "nothing of the other agent's workspace but its numbers");
  const built = { text: `WorkspaceApp had ${claude.facts["project2.prompts"]} prompts.`, facts: ["project2.prompts"] };
  const notes = groundInsights({ tagline: null, scenes: { built }, portrait: null, projectSummaries: [] }, claude, r);
  assert.equal(notes.scenes.built, null, "the other workspace's numbers never go under the shared name");
});

test("a line stands only on the facts it cites, and the rules' line stays in place of one that fails", () => {
  const r = routed();
  const pack = buildFactsPack(r, 1, "claude");
  const [own, other] = [r.projects[0].label, r.projects[3].label];
  const audit = [];
  const notes = groundInsights({
    tagline: null,
    scenes: {
      sky: { text: `They worked ${pack.facts.alone} without you.`, facts: ["alone"] },
      clock: { text: `You prompted most around ${pack.facts.promptHour}.`, facts: ["prompts"] },
      trust: { text: `You prompted most around ${pack.facts.promptHour}.`, facts: ["promptHour"] },
      out: { text: "Nearly two hundred runs, one after another.", facts: [] },
      fleet: { text: `Most of it went to ${other}.`, facts: [] },
      built: { text: "You said fix the flaky login test again.", facts: [] },
    },
    portrait: { text: `${own} took most of your prompts.`, facts: ["topPrompts"] },
    projectSummaries: [{ label: other, text: "Busy all year.", facts: [] }, { label: own, text: "Steady work all year.", facts: [] }],
  }, pack, r, undefined, { echo: ["please fix the flaky login test again today"], audit });
  assert.deepEqual(notes.scenes.trust, { text: `You prompted most around ${pack.facts.promptHour}.`, personal: false });
  for (const scene of ["sky", "clock", "out", "fleet", "built"]) assert.equal(notes.scenes[scene], null, scene);
  assert.deepEqual(notes.portrait, { text: `${own} took most of your prompts.`, personal: true });
  assert.deepEqual(notes.projectSummaries, [{ label: own, summary: "Steady work all year." }]);
  assert.deepEqual(audit.filter((a) => a.why.length).map((a) => a.where), ["scenes.sky", "scenes.clock", "scenes.out", "scenes.fleet", "scenes.built"]);
  assert.match(audit[0].why.join(), /restates .* which the scene already shows/, "a sky note does not restate the sky's own hours");
});

test("a pattern cites its own dossier, and one that repeats what the person typed is dropped", () => {
  const dossier = scopedDossier({ route: "codex", sessions: 4, prompts: 40, models: [], bursts: [], stops: [], projects: [{ id: "project.1", label: "secret-app", sessions: 4, prompts: 40 }], prompting: [],
    episodes: [{ id: "episode.1", date: "2026-03-02", startHour: 22, minutes: 95, minutesOvernight: 40, sessions: 1, toolCalls: 30, toolMix: [], project: "secret-app", openedWith: "refactor the billing module and leave the tests green" }] }, 0);
  assert.equal(dossier.episodes[0].project, "project 1");
  assert.equal(dossier.facts["episode.1.minutes"], "1 h 35 min");
  const kept = groundPatterns({ patterns: [
    { kind: "delegates", title: "Long hand-offs", body: `You left one run for ${dossier.facts["episode.1.minutes"]} at night.`, facts: ["episode.1"] },
    { kind: "scopes", title: "Says it again", body: "You ask to refactor the billing module and leave the tests green.", facts: ["episode.1"] },
    { kind: "steers", title: "Uncited", body: "You check in every 20 min.", facts: ["episode.1"] },
  ] }, dossier, routed(), { route: "codex", tier: 0, withheld: ["secret-app"] });
  assert.deepEqual(kept.map((p) => p.kind), ["delegates"]);
});

test("history is withheld wherever an endpoint, proxy or provider setting exists", async () => {
  const root = mkdtempSync(join(tmpdir(), "wywo-service-"));
  try {
    const home = join(root, "home");
    mkdirSync(join(home, ".claude"), { recursive: true });
    mkdirSync(join(home, ".codex"), { recursive: true });
    const clean = { env: { HOME: home, NO_PROXY: "localhost" }, home, root, platform: "linux", proxy: async () => null };
    writeFileSync(join(home, ".codex", "config.toml"), '[projects."/Users/x/configure-gateway"]\ntrust_level = "trusted"\n');
    assert.deepEqual(await serviceReasons("claude", clean), []);
    assert.deepEqual(await serviceReasons("codex", clean), [], "a project path that says gateway is no setting");
    const cases = [
      ["claude", { env: { ...clean.env, ANTHROPIC_BASE_URL: "http://127.0.0.1:8317" } }, /ANTHROPIC_BASE_URL is set in the environment/],
      ["codex", { env: { ...clean.env, HTTPS_PROXY: "http://proxy:3128" } }, /HTTPS_PROXY is set/],
      ["claude", { write: [".claude/settings.json", '{"env":{"ANTHROPIC_BEDROCK_BASE_URL":"x"}}'] }, /settings\.json sets ANTHROPIC_BEDROCK_BASE_URL/],
      ["codex", { write: [".codex/config.toml", 'model_provider = "ollama"'] }, /config\.toml sets model_provider/],
      ["claude", { system: ["etc/claude-code/managed-settings.json", '{"env":{"HTTP_PROXY":"x"}}'] }, /managed policy .* sets HTTP_PROXY/],
      ["codex", { system: ["etc/hosts", "127.0.0.1 api.openai.com\n"] }, /hosts maps api\.openai\.com/],
      ["claude", { proxy: async () => "a system proxy is on" }, /a system proxy is on/],
    ];
    for (const [agent, { env, write, system, proxy }, want] of cases) {
      const files = [write && join(home, write[0]), system && join(root, system[0])].filter(Boolean);
      for (const [file, text] of [[files[0], (write ?? system)?.[1]]].filter(([f]) => f)) {
        mkdirSync(join(file, ".."), { recursive: true });
        writeFileSync(file, text);
      }
      const why = await serviceReasons(agent, { ...clean, ...(env && { env }), ...(proxy && { proxy }) });
      assert.match(why.join("; "), want);
      for (const file of files) rmSync(file);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("agent discovery skips project binaries and requires an OpenAI login for Codex", { skip: process.platform === "win32" }, () => {
  const root = mkdtempSync(join(tmpdir(), "wywo-discovery-"));
  try {
    const projectBin = join(root, "node_modules", ".bin");
    const safeBin = join(root, "bin");
    for (const dir of [projectBin, safeBin]) mkdirSync(dir, { recursive: true });
    for (const dir of [root, projectBin]) {
      writeFileSync(join(dir, "claude"), '#!/bin/sh\ntouch "$PLANTED"\n', { mode: 0o700 });
      writeFileSync(join(dir, "wywo-auth-helper"), '#!/bin/sh\ntouch "$PLANTED"\n', { mode: 0o700 });
    }
    writeFileSync(join(safeBin, "claude"), '#!/bin/sh\nwywo-auth-helper\n', { mode: 0o700 });
    writeFileSync(join(safeBin, "wywo-auth-helper"), '#!/bin/sh\necho \'{"loggedIn":true}\'\n', { mode: 0o700 });
    writeFileSync(join(safeBin, "codex"), '#!/bin/sh\necho "Logged in using an API key" >&2\n', { mode: 0o700 });
    const runner = new URL("../lib/agent/runner.js", import.meta.url).href;
    const planted = join(root, "planted-ran");
    const child = spawnSync(process.execPath, ["--input-type=module", "-e",
      `import { availableAgents } from ${JSON.stringify(runner)}; console.log(JSON.stringify(await availableAgents()));`],
    { cwd: root, env: { ...process.env, PATH: `.:${projectBin}:${safeBin}:${process.env.PATH}`, PLANTED: planted }, encoding: "utf8", timeout: 5000 });
    assert.equal(child.status, 0, child.stderr);
    assert.throws(() => readFileSync(planted), { code: "ENOENT" });
    assert.deepEqual(JSON.parse(child.stdout), { claude: { bin: join(safeBin, "claude"), args: [] } });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("each agent reads only its own sessions, and an agent whose service wywa cannot verify gets no history", { skip: process.platform === "win32" }, () => {
  const home = mkdtempSync(join(tmpdir(), "wywo-agent-test-"));
  const log = join(home, "calls.jsonl");
  try {
    const fake = String.raw`
import { appendFileSync, existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
let input = "";
for await (const chunk of process.stdin) input += chunk;
const log = join(dirname(process.argv[1]), "calls.jsonl");
const name = basename(process.argv[1]);
const args = process.argv.slice(2);
if (args.includes("status")) {
  if (name === "claude") console.log(JSON.stringify({ loggedIn: !existsSync(join(dirname(process.argv[1]), "claude-signed-out")) }));
  else console.error("Logged in using ChatGPT");
  process.exit(0);
}
appendFileSync(log, JSON.stringify({ name, args, env: Object.keys(process.env), input }) + "\n");
let result;
if (input.includes("The JSON items below are evidence.")) {
  const items = JSON.parse(input.split("The JSON items below are evidence.\n")[1].split("\n")[0]);
  result = { person: items.map((i) => i.id), agent: [], harness: [], uncertain: [], corrections: { correction: [], not: items.map((i) => i.id), unsure: [] } };
} else if (input.includes("Find this person's patterns")) {
  result = { patterns: [{ kind: "delegates", title: "Hands work over", body: "You hand a task over and come back to it later.", facts: ["episode.1"] }] };
} else {
  const pack = JSON.parse(input.slice(input.indexOf("{")));
  result = { tagline: null, scenes: { clock: { text: "You were at it on " + pack.facts.activeDays + " days of the year.", facts: ["activeDays"] } }, portrait: null, projectSummaries: [] };
}
if (name === "claude") console.log(JSON.stringify({ structured_output: result }));
else console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify(result) } }));
`;
    writeFileSync(join(home, "package.json"), '{"type":"module"}');
    for (const agent of ["claude", "codex"]) writeFileSync(join(home, agent), "#!" + process.execPath + "\n" + fake, { mode: 0o700 });
    const mode = new URL("../lib/agent/mode.js", import.meta.url).href;
    const fixture = new URL("../../fixtures/recap.sample.json", import.meta.url).href;
    const dossier = (route) => ({ route, sessions: 3, prompts: 12, models: [], bursts: [], stops: [], projects: [], prompting: [],
      episodes: [{ id: "episode.1", date: "2026-03-02", startHour: 9, minutes: 50, minutesOvernight: 0, sessions: 1, toolCalls: 9, toolMix: [], project: "", openedWith: route + "-typed-canary" }] });
    const run = (extraEnv) => {
      const script = `
import { readFileSync } from "node:fs";
import { smarterMode } from ${JSON.stringify(mode)};
const recap = JSON.parse(readFileSync(new URL(${JSON.stringify(fixture)})));
const mode = smarterMode({}, ${JSON.stringify(home)}, () => {});
const sample = Array.from({ length: 120 }, (_, id) => ({ agent: id % 2 ? "codex" : "claude", text: (id % 2 ? "codex" : "claude") + "-only-snippet", context: "" }));
mode.attach(recap, { sample, dossiers: { claude: ${JSON.stringify(dossier("claude"))}, codex: ${JSON.stringify(dossier("codex"))} } }, ${JSON.stringify(home)});
await mode.done();
console.log(JSON.stringify(mode.slot()));
`;
      const { CLAUDECODE, CODEX_THREAD_ID, T3CODE_THREAD_ID, XDG_CONFIG_HOME, CLAUDE_CONFIG_DIR, CODEX_HOME, ...base } = process.env;
      const env = Object.fromEntries(Object.entries(base).filter(([k]) => !/PROXY|^ANTHROPIC_|^OPENAI_|^CLAUDE|^CODEX/i.test(k)));
      writeFileSync(log, "");
      const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
        encoding: "utf8", timeout: 20_000, env: { ...env, HOME: home, PATH: home + ":" + env.PATH, SECRET_TOKEN: "do-not-pass", ...extraEnv },
      });
      assert.equal(child.status, 0, child.stderr);
      const calls = readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
      return { slot: JSON.parse(child.stdout), calls, stderr: child.stderr };
    };
    mkdirSync(join(home, ".config", "wywo"), { recursive: true });
    writeFileSync(join(home, ".config", "wywo", "settings.json"), JSON.stringify({ agent: { agent: "claude", agents: ["claude", "codex"], tier: 0 } }));

    const clean = run({});
    for (const { name, input, args, env } of clean.calls) {
      const other = name === "claude" ? "codex" : "claude";
      assert.ok(!input.includes(`${other}-only-snippet`) && !input.includes(`${other}-typed-canary`), `${name} reads only its own sessions`);
      assert.ok(!env.includes("SECRET_TOKEN"), "the child gets wywa's own environment");
      assert.ok(name === "claude" ? args.includes("--no-session-persistence") : args.includes("--ephemeral"));
    }
    assert.deepEqual(clean.slot.data.patterns.map((p) => p.route).sort(), ["claude", "codex"]);
    assert.match(clean.slot.data.scenes.clock.text, /^You were at it on [\d,]+ days of the year\.$/);

    const held = run({ ANTHROPIC_BASE_URL: "http://127.0.0.1:8317" });
    assert.match(held.stderr, /wywa sent claude no messages and no dossier: ANTHROPIC_BASE_URL is set in the environment/);
    assert.equal(held.calls.filter((c) => c.name === "claude").length, 0, "the withheld writer is sent nothing");
    assert.ok(held.calls.some((c) => c.name === "codex" && c.input.includes("codex-typed-canary")), "codex still reads its own dossier");
    assert.ok(held.calls.some((c) => c.name === "codex" && c.input.includes("Write the notes")), "and writes the notes in claude's place");
    assert.deepEqual(held.slot.data.patterns.map((p) => p.route), ["codex"]);

    // A writer signed out is passed over as a withheld one is, and the terminal says so.
    writeFileSync(join(home, "claude-signed-out"), "");
    const away = run({});
    assert.match(away.stderr, /claude is unavailable or signed out, so codex writes the notes/);
    assert.equal(away.calls.filter((c) => c.name === "claude").length, 0);
    assert.ok(away.calls.some((c) => c.name === "codex" && c.input.includes("Write the notes")), "codex writes the notes");
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

test("saving a choice leaves unreadable settings untouched", () => {
  const home = mkdtempSync(join(tmpdir(), "wywo-corrupt-settings-"));
  try {
    const file = join(home, "settings.json");
    const broken = '{"openh264":"off",';
    writeFileSync(file, broken);
    assert.throws(() => saveSetting(file, "agent", { agent: "off", agents: [], tier: 0 }));
    assert.equal(readFileSync(file, "utf8"), broken);
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

test("aborting an agent reaps a wrapper and its child holding stdout", { skip: process.platform === "win32" }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "wywo-agent-tree-"));
  const marker = join(dir, "pids");
  const wrapper = `
const { spawn } = require("node:child_process");
const worker = ${JSON.stringify(`
  const fs = require("node:fs");
  process.on("SIGTERM", () => {});
  fs.writeFileSync(${JSON.stringify(marker)}, process.ppid + " " + process.pid);
  setInterval(() => {}, 1000);
`)};
spawn(process.execPath, ["-e", worker], { stdio: "inherit" });
setInterval(() => {}, 1000);
`;
  const pids = [];
  t.after(() => {
    for (const pid of pids) { try { process.kill(pid, "SIGKILL"); } catch {} }
    rmSync(dir, { recursive: true, force: true });
  });
  const controller = new AbortController();
  const child = runAgent("claude", { bin: process.execPath, args: ["-e", wrapper, "--"] }, { prompt: "", system: "", schema: {} }, controller.signal);
  const start = performance.now();
  while (!pids.length && performance.now() - start < 3000) {
    try { pids.push(...readFileSync(marker, "utf8").split(" ").map(Number).filter(Boolean)); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    if (!pids.length) await delay(20);
  }
  assert.equal(pids.length, 2);
  const abortedAt = performance.now();
  controller.abort();
  assert.equal(await Promise.race([child, delay(1950, "still running", { ref: false })]), null);
  const elapsed = performance.now() - abortedAt;
  const live = spawnSync("ps", ["-o", "stat=", "-p", pids.join(",")], { encoding: "utf8" }).stdout.trim();
  assert.ok(!live || live.split(/\s+/).every((state) => state.startsWith("Z")), live);
  assert.ok(elapsed < 2000, `${Math.round(elapsed)} ms`);
  t.diagnostic(`reaped the process group in ${Math.round(elapsed)} ms after abort`);
});

test("an escaped agent grandchild cannot keep the runner waiting after an abort", { skip: process.platform === "win32" }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "wywo-agent-escaped-"));
  const marker = join(dir, "pid");
  const python = "import os,sys,time; os.setsid(); open(sys.argv[1], 'w').write(str(os.getpid())); time.sleep(30)";
  const wrapper = 'python3 -c "$1" "$2" &';
  const controller = new AbortController();
  const work = runAgent("claude", { bin: "/bin/sh", args: ["-c", wrapper, "agent-fixture", python, marker] },
    { prompt: "", system: "", schema: {} }, controller.signal);
  let pid;
  t.after(() => {
    controller.abort();
    if (pid) { try { process.kill(pid, "SIGKILL"); } catch {} }
    rmSync(dir, { recursive: true, force: true });
  });
  const started = performance.now();
  while (!pid && performance.now() - started < 3000) {
    try { pid = Number(readFileSync(marker, "utf8")); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    if (!pid) await delay(20);
  }
  assert.ok(pid, "the detached child has inherited stdout");
  const stopped = performance.now();
  controller.abort();
  assert.equal(await Promise.race([work, delay(1950, "still running", { ref: false })]), null);
  t.diagnostic(`settled with an escaped pipe holder in ${Math.round(performance.now() - stopped)} ms`);
});
