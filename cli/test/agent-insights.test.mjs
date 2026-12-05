import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "../lib/args.js";
import { buildFactsPack } from "../lib/agent/facts-pack.js";
import { groundInsights } from "../lib/agent/grounding.js";
import { identifyRecap, insightsCache } from "../lib/agent/cache.js";
import { smarterMode } from "../lib/agent/mode.js";
import { CALLER_NOTES_SCHEMA, NOTES_SCHEMA } from "../lib/agent/notes.js";
import { runAgent } from "../lib/agent/runner.js";
import { saveSetting } from "../lib/settings.js";
import { fillPage } from "../lib/page.js";

const sample = () => JSON.parse(readFileSync(new URL("../../fixtures/recap.sample.json", import.meta.url)));

test("the command accepts agent choice and caller-written notes", () => {
  const options = parseArgs(["--agent", "claude", "--facts-out"]);
  assert.equal(options.agent, "claude");
  assert.equal(options.factsOut, true);
  assert.match(parseArgs(["--insights", "notes.json"]).insights, /notes\.json$/);
  assert.throws(() => parseArgs(["--agent", "unknown"]), /claude.*codex.*off/);
});

test("facts preview keeps unrecorded months unknown and only adds project details in Tier 1", () => {
  const r = sample();
  const project = r.projects[0];
  project.sources = ["claude-code"];
  project.stack = ["rust"];
  project.toolMix = [{ kind: "read", calls: 6 }, { kind: "edit", calls: 2 }];
  project.shipping = { commitsByAgents: 3, pullRequestsOpened: 1, testRuns: 4, filesEdited: 2 };
  const safe = buildFactsPack(r, 0);
  const january = safe.rhythm.monthly.find(({ month }) => month === "2026-01");
  assert.equal(january.agentHours, null);
  assert.equal(january.interruptions, null);
  assert.equal(safe.projects, undefined);
  assert.ok(!JSON.stringify(safe).includes(project.label));

  const allowed = buildFactsPack(r, 1, "claude").projects[0];
  assert.equal(allowed.label, project.label);
  assert.deepEqual(allowed.stack, ["rust"]);
  assert.deepEqual(allowed.toolMixPct, { read: 75, edit: 25 });
  assert.deepEqual(allowed.shipping, project.shipping);
});

test("the facts pack and agent notes never carry the rules' correction count", () => {
  const r = sample();
  r.trust.corrections.count = 41;
  r.trust.corrections.rate = 0.07;
  r.trust.corrections.byDay = r.trust.corrections.byDay.map(() => 3);
  r.trust.interruptions.count = 5;
  const pack = buildFactsPack(r, 1, "claude");
  assert.doesNotMatch(JSON.stringify(pack), /correction|stepIns/i);
  const trust = (text) => groundInsights({ scenes: { trust: text } }, pack, r).scenes.trust;
  assert.equal(trust("You made {trust.corrections}."), null);
  assert.equal(trust("You made {trust.totalStepIns}."), null);
  assert.equal(trust("You corrected them when it mattered."), null);
  assert.equal(trust("Corrections came early."), null);
  assert.equal(trust("You had to correct them."), null);
  for (const claim of ["You pushed back when runs drifted.", "Your pushback kept runs short.", "A push-back came early.",
    "You had to correct Claude.", "You stepped in to correct Codex.", "They had to correct us.", "You correct them fast."]) {
    assert.equal(trust(claim), null, `a correction claim: ${claim}`);
  }
  for (const line of ["You picked the correct agent.", "You stayed on the correct course."]) {
    assert.deepEqual(trust(line), { text: line, personal: false }, `not a correction claim: ${line}`);
  }
  assert.deepEqual(trust("You stopped them {trust.interruptions}."), { text: `You stopped them ${pack.facts["trust.interruptions"]}.`, personal: false, factKeys: ["trust.interruptions"] });
});

test("notes are asked only for the scenes the story draws, in its order, and the fleet note can carry Two Voices", () => {
  const order = ["sky", "clock", "out", "fleet", "trust", "built"];
  assert.deepEqual(Object.keys(NOTES_SCHEMA.properties.scenes.properties), order);
  assert.deepEqual(NOTES_SCHEMA.properties.scenes.required, order);
  assert.deepEqual(Object.keys(CALLER_NOTES_SCHEMA.properties.scenes.properties), order);
  const r = sample();
  const pack = buildFactsPack(r, 0);
  const result = groundInsights({ scenes: {
    voices: "Up to {voices.agentShareHighPct}.",
    fleet: "Up to {voices.agentShareHighPct}.",
  } }, pack, r);
  assert.deepEqual(Object.keys(result.scenes), order, "a voices note is dropped");
  assert.deepEqual(result.scenes.fleet, { text: `Up to ${pack.facts["voices.agentShareHighPct"]}.`, personal: false, factKeys: ["voices.agentShareHighPct"] });
});

test("notes cached before grounding kept fact keys are refreshed", () => {
  const home = mkdtempSync(join(tmpdir(), "wywo-cache-version-"));
  try {
    const r = sample();
    const recap = identifyRecap(r);
    const pref = { agent: "claude", agents: ["claude"], tier: 0 };
    const pack = buildFactsPack(r, 0, "claude");
    const fresh = groundInsights({ scenes: { trust: "You recorded {trust.interruptions}." } }, pack, r, recap);
    const old = { ...fresh, scenes: { ...fresh.scenes, trust: { text: fresh.scenes.trust.text, personal: false } } };
    const folder = join(home, ".cache", "wywo", "insights");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `${recap.hash}-claude-claude-0-v7.json`), JSON.stringify({ notes: true, insights: old }));
    const cache = insightsCache(home, recap, pref);
    assert.deepEqual(cache.read(), {});
    cache.write({ notes: true, insights: fresh });
    const saved = JSON.parse(readFileSync(join(folder, `${recap.hash}-claude-claude-0-v8.json`), "utf8"));
    assert.deepEqual(saved.insights.scenes.trust.factKeys, ["trust.interruptions"]);
    assert.deepEqual(cache.read(), saved);
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

test("grounding uses like-unit facts and allows a difference of two real counts", () => {
  const r = sample();
  r.projects[0].sessions = 148;
  r.projects[1].sessions = 99;
  for (const project of r.projects) project.sources = ["claude-code"];
  r.trust.corrections.count = 73;
  const pack = buildFactsPack(r, 1, "claude");
  const result = groundInsights({
    scenes: {
      sky: "{totals.prompts} and {agentWork.hoursAlone}.",
      clock: "Your velocity jumped 73 percent.",
      out: "That's nine hundred hours.",
      fleet: "{fleet.peakParallel} on your peak day concurrently.",
      built: "{projects.1.label} took the lead.",
    },
    projectSummaries: [{ label: r.projects[0].label, summary: "The record shows {compare.projects.sessions}." }],
    insights: [
      { title: "A close lead", body: "The record shows {compare.projects.sessions}.", personal: false },
      { title: "Invented share", body: "Your velocity jumped 73% in March.", personal: false },
    ],
  }, pack, r);
  assert.deepEqual(result.scenes.sky, { text: "8,115 prompts and 188 hours alone.", personal: false, factKeys: ["totals.prompts", "agentWork.hoursAlone"] });
  assert.deepEqual(result.scenes.fleet, { text: "21 agents on your peak day concurrently.", personal: false, factKeys: ["fleet.peakParallel"] });
  assert.equal(result.scenes.clock, null);
  assert.equal(result.scenes.out, null);
  assert.deepEqual(result.scenes.built, { text: `${r.projects[0].label} took the lead.`, personal: true, factKeys: ["projects.1.label"] });
  assert.deepEqual(result.projectSummaries, [{ label: r.projects[0].label, summary:
    `The record shows 49 more sessions for ${r.projects[0].label} than for ${r.projects[1].label}.` }]);
  assert.equal(result.insights.length, 1);
  assert.equal(result.insights[0].personal, true);
});

test("grounded taglines and scenes keep Tier 1 details with a personal flag", () => {
  const r = sample();
  r.projects[0].stack = ["swift"];
  r.projects[0].sources = ["claude-code"];
  r.projects[0].sessions = 91621;
  const tagline = `${r.projects[0].label} set the pace.`;
  const notes = { tagline: { text: "{projects.1.label} set the pace.", personal: false }, scenes: {
    built: "Swift led the way.",
    clock: "The project accounted for {projects.1.sessions}.",
    sky: { text: "A busy stretch for a project.", personal: true },
  } };
  const allowed = groundInsights(notes, buildFactsPack(r, 1, "claude"), r);
  assert.deepEqual(allowed.tagline, { text: tagline, personal: true });
  assert.deepEqual(allowed.scenes.built, { text: notes.scenes.built, personal: true });
  assert.deepEqual(allowed.scenes.clock, { text: "The project accounted for 91,621 sessions.", personal: true, factKeys: ["projects.1.sessions"] });
  assert.deepEqual(allowed.scenes.sky, notes.scenes.sky);
  const safe = groundInsights(notes, buildFactsPack(r, 0), r);
  for (const id of ["built", "clock", "sky"]) assert.equal(safe.scenes[id], null);
  assert.equal(safe.tagline, null);
});

test("an approved Unicode project label renders only through its placeholder", () => {
  const r = sample();
  const label = "Café Verde";
  Object.assign(r.projects[0], { label, sources: ["claude-code"] });
  const pack = buildFactsPack(r, 1, "claude");
  const raw = groundInsights({ tagline: `${label} set the pace.` }, pack, r);
  const approved = groundInsights({ tagline: "{projects.1.label} set the pace." }, pack, r);
  assert.equal(raw.tagline, null);
  assert.deepEqual(approved.tagline, { text: `${label} set the pace.`, personal: true });
});

test("project summaries accept a 120-character label and drop longer labels", () => {
  const r = sample();
  const labels = ["a".repeat(120), "b".repeat(121)];
  r.projects = labels.map((label, i) => ({ ...r.projects[i], label, sources: ["claude-code"] }));
  const projectSummaries = labels.map((label) => ({ label, summary: "It was a busy project." }));
  const notes = groundInsights({ projectSummaries }, buildFactsPack(r, 1, "claude"), r);
  assert.deepEqual(notes.projectSummaries, [projectSummaries[0]]);
});

test("line templates reject raw quantities and unknown placeholders", () => {
  const r = sample();
  const pack = buildFactsPack(r, 0);
  for (const text of [
    "3x", "Threefold growth.", "A third of your hours.", "A quarter of your work.",
    "One in five prompts.", "A fortnight of work.", "A week straight.", "A full day.",
    "Hundreds of prompts.", "Dozens of runs.", "Thousands of hours.", "The eleventh month.",
    "Work peaked at 7pm.", "Worked past 3am.", "21 prompts.", "1,213 hours alone.", "Fell 94%.",
    "Three days straight.", "Three evenings straight.", "21 Fridays.", "A night in a row.",
    "Few prompts.", "Many agents.", "Most sessions.", "Half the time.", "Work began at am.",
    "Your busiest day was 14 December.", "Twice as many prompts in March as in June.",
    "Half your hours came on Tuesdays.", "July brought {totals.prompts}.",
    "Work peaked at {rhythm.busiestPromptHour} pm.", "{fleet.peakParallel} prompts.",
    "{toString}", "{totals.madeUp}", "{{totals.prompts}}",
  ]) {
    assert.equal(groundInsights({ scenes: { clock: text } }, pack, r).scenes.clock, null, text);
  }
});

test("templates reject disguised quantities, frequency and misleading fact endings", () => {
  const r = sample();
  const pack = buildFactsPack(r, 0);
  for (const text of [
    ...["couple", "handful", "gross", "pair", "trio", "bunch", "ton", "myriad", "zillion"].map((word) => `A ${word} of prompts.`),
    "You stayed in single digits.", "Umpteen changes.", "Countless prompts.", "Nearly all prompts.",
    "Almost done.", "The majority came late.", "The bulk of the work.", "None of your prompts.",
    "All week long.", "Every night.", "Nightly work.", "Every other day.", "Over the weekend.",
    "At midnight.", "At noon.", "On Christmas.", "Era IV.", "Mark VII.", "Era Ⅲ.",
    "Trois nuits.", "Drei Nächte.", "Tres noches.", "你三天.", "Quattro giorni.", "Dez noites.",
    "Quinze cambios.", "Zwanzig runs.", "Cien edits.", "Mille prompts.", "Um milhão.",
    "Thir-teen changes.", "Twen ty edits.", "Twentyfour prompts.", "Twenty-four prompts.", "The th-ir-d day.",
    ...["per day", "every week", "each day", "a day", "an hour", "faster", "slower",
      "more", "less", "longer", "shorter", "higher", "lower", "sessions"].map((suffix) => `{agentWork.hoursAlone} ${suffix}.`),
    "{compare.weekdayToWeekendPrompts} faster.", "{agentWork.hoursAlone}, per day.",
  ]) {
    assert.equal(groundInsights({ tagline: text }, pack, r).tagline, null, text);
  }
});

test("duration and count claims need facts", () => {
  const r = sample();
  const pack = buildFactsPack(r, 0);
  for (const text of [
    "Your agents worked around the clock.", "They worked year-round.", "For weeks on end.",
    "A solid month of work.", "A long night of work.", "It was a long week.", "They worked long hours.",
    "The run was hours long.", "The run was hours-long.", "They worked for a long time.",
    "In the spring.", "This summer.", "Autumn brought changes.", "In the fall.", "Fall was busy.",
    "The fall season was busy.", "Through fall.", "Work continued into winter.",
    "A hat-trick of launches.", "A lone agent.", "A solo night.", "An army of agents.", "A fleet of agents.",
  ]) {
    assert.equal(groundInsights({ tagline: text }, pack, r).tagline, null, text);
  }
});

test("placeholders give exact values without approximations around them", () => {
  const r = sample();
  const pack = buildFactsPack(r, 0);
  const fact = "{totals.prompts}";
  for (const qualifier of [
    "over", "more than", "under", "fewer than", "less than", "at least", "roughly", "about", "around",
  ]) {
    for (const text of [`${qualifier} ${fact}.`, `${fact}, ${qualifier}.`]) {
      assert.equal(groundInsights({ tagline: text }, pack, r).tagline, null, text);
    }
  }
  for (const suffix of ["or so", "and counting"]) {
    const text = `${fact} ${suffix}.`;
    assert.equal(groundInsights({ tagline: text }, pack, r).tagline, null, text);
  }
  const exact = groundInsights({ tagline: `${fact} across the year.` }, pack, r);
  assert.deepEqual(exact.tagline, { text: "8,115 prompts across the year.", personal: false });
});

test("taglines keep figurative long and ordinary uses of fleet, alone and fall", () => {
  const r = sample();
  const pack = buildFactsPack(r, 0);
  for (const text of [
    "Your agents kept going after you left.",
    "The work followed a long arc.", "Your fleet got to work.", "The agents worked alone.",
    "Prompts began to fall as work wrapped up.", "The fall in prompts stood out.", "You thought about the work.",
  ]) {
    assert.deepEqual(groundInsights({ tagline: text }, pack, r).tagline, { text, personal: false }, text);
  }
});

test("the Long Leash can use its own name in the tagline", () => {
  const r = sample();
  r.archetype.id = "free-rein";
  const pack = buildFactsPack(r, 0);
  for (const text of ["The long leash let your agents roam.", "The Long Leash let your agents roam."]) {
    assert.deepEqual(groundInsights({ tagline: text }, pack, r).tagline, { text, personal: false }, text);
  }
});

test("the Foreman drops taglines that name another archetype in any case", () => {
  const r = sample();
  r.archetype.id = "foreman";
  const pack = buildFactsPack(r, 0);
  for (const text of [
    "The long leash let your agents roam.", "The Long Leash let your agents roam.",
    "The LONG LEASH let your agents roam.", "You kept the hawk flying.",
  ]) {
    assert.equal(groundInsights({ tagline: text }, pack, r).tagline, null, text);
  }
});

test("a facts pack names models only from the receiving route", () => {
  const r = sample();
  r.models = [
    { id: "claude-sonnet-4-6", sources: ["claude-code"] },
    { id: "gpt-5.3-codex", sources: ["codex"] },
    { id: "claude-opus-pi", sources: ["pi"] },
    { id: "gpt-oss-test", sources: [] },
    { id: "legacy-unproven" },
  ];
  for (const [agent, expected] of [["claude", ["claude-sonnet-4-6"]], ["codex", ["gpt-5.3-codex"]], [undefined, []]]) {
    const pack = buildFactsPack(r, 0, agent);
    assert.deepEqual(pack.models.map(({ id }) => id), expected);
    assert.equal(pack.otherModels, 5 - expected.length);
    for (const { id } of r.models.filter(({ id }) => !expected.includes(id))) assert.ok(!JSON.stringify(pack).includes(id));
  }
});

test("fact placeholders supply the quantity, unit, date and clock format", () => {
  const r = sample();
  r.rhythm.busiestDay.date = "2026-12-12";
  r.rhythm.promptsByWeekdayHour = [[0, 0, 0, 0, 0, 0, 0, 25], [], [], [], [], [5], [5]];
  r.rhythm.promptsByDay = [{ date: "2026-03-12", prompts: 123 }, { date: "2026-04-12", prompts: 865 }, { date: "2026-06-12", prompts: 1782 }];
  r.coverage.partial = false;
  r.agentWork.minutes = 1200;
  r.agentWork.minutesAlone = 600;
  const pack = buildFactsPack(r, 0);
  for (const [template, text] of [
    ["Prompts peaked at {rhythm.busiestPromptHour}.", "Prompts peaked at 07:00."],
    ["Your busiest day was {rhythm.busiestDay.date}.", "Your busiest day was 12 December 2026."],
    ["{rhythm.monthly.2026-04.month} brought {rhythm.monthly.2026-04.prompts}.", "April 2026 brought 865 prompts."],
    ["The record shows {compare.monthly.2026-03.2026-04.prompts}.",
      "The record shows 742 more prompts in April 2026 than in March 2026."],
    ["Agents worked alone for {agentWork.aloneSharePct}.", "Agents worked alone for 50% of recorded work."],
    ["Alone time was {compare.aloneToWorked}.", "Alone time was 0.5× the total agent work."],
    ["You sent {compare.weekdayToWeekendPrompts}.", "You sent 2.5× as many weekday prompts as weekend ones."],
  ]) {
    assert.deepEqual(groundInsights({ scenes: { clock: template } }, pack, r).scenes.clock, { text, personal: false, factKeys: [...template.matchAll(/\{([^}]+)\}/g)].map(([, key]) => key) });
  }
  assert.equal(groundInsights({ tagline: "{compare.monthly.2026-04.2026-06.prompts}" }, pack, r).tagline, null);
});

test("impossible claims fall back independently while prompt counts stay available", () => {
  const r = JSON.parse(readFileSync(new URL("../../fixtures/edge/light-ten.json", import.meta.url)));
  r.agentWork.minutesAloneOvernight = 0;
  r.fleet.peakParallel.sessions = 1;
  const result = groundInsights({
    tagline: "Agents ran in parallel while you slept.",
    scenes: { sky: "{totals.prompts} across the year.", out: "Work ran overnight.", fleet: "Your agents worked in parallel." },
  }, buildFactsPack(r, 0), r);
  assert.equal(result.tagline, null);
  assert.deepEqual(result.scenes.sky, { text: "10 prompts across the year.", personal: false, factKeys: ["totals.prompts"] });
  assert.equal(result.scenes.out, null);
  assert.equal(result.scenes.fleet, null);
});

test("the calling-agent files are safe and grounded notes fill only the private page slot", async () => {
  const home = mkdtempSync(join(tmpdir(), "wywo-caller-test-"));
  try {
    const r = sample();
    const input = join(home, "notes.json");
    const [facts, schema] = smarterMode({ factsOut: true }, home, () => {}).attach(r, [], home);
    const pack = JSON.parse(readFileSync(facts));
    assert.equal(pack.projects, undefined);
    assert.equal(pack.recap.generatedAt, r.generatedAt);
    assert.match(pack.recap.hash, /^[a-f0-9]{64}$/);
    const raw = {
      recap: pack.recap,
      tagline: "Your timing set the tempo.",
      scenes: { built: "You made 999999 commits.", sky: "{totals.prompts} across the year." },
      voices: { method: "agent-sample", highPct: 100 },
    };
    writeFileSync(input, JSON.stringify(raw));
    const mode = smarterMode({ insights: input }, home, () => {});
    mode.attach(r, [], home);
    assert.deepEqual(await mode.sampleAgents(), []);
    assert.ok(JSON.parse(readFileSync(schema)).required.includes("recap"));
    const template = readFileSync(new URL("../../story/index.html", import.meta.url), "utf8");
    const page = fillPage(template, { recap: r, recapIdentity: mode.recapIdentity(), insights: mode.slot() });
    const read = (id) => JSON.parse(page.match(new RegExp(`<script id="${id}" type="application/json">([\\s\\S]*?)</script>`))[1]);
    const notes = read("wywo-insights").data;
    assert.deepEqual(notes.tagline, { text: "Your timing set the tempo.", personal: false });
    assert.deepEqual(notes.recap, read("wywo-recap"));
    assert.deepEqual(notes.recap, pack.recap);
    assert.equal(notes.scenes.built, null);
    assert.deepEqual(notes.scenes.sky, { text: "8,115 prompts across the year.", personal: false, factKeys: ["totals.prompts"] });
    assert.equal(notes.voices, null);
    assert.deepEqual(read("recap"), r);
    const changed = structuredClone(r);
    changed.totals.prompts++;
    const stale = smarterMode({ insights: input }, home, () => {});
    stale.attach(changed, [], home);
    assert.deepEqual(stale.slot(), { state: "none" });
  } finally {
    rmSync(home, { force: true, recursive: true });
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

test("signed-in stand-ins label only their own messages, and cached notes are ready on the next run", { skip: process.platform === "win32" }, (t) => {
  const home = mkdtempSync(join(tmpdir(), "wywo-agent-test-"));
  const log = join(home, "calls.jsonl");
  try {
    const receipt = String.raw`
import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { basename } from "node:path";
let input = "";
for await (const line of process.stdin) input += line;
const name = basename(process.argv[1]);
const args = process.argv.slice(2);
if (args.includes("status")) {
  assert.deepEqual(args, name === "claude" ? ["auth", "status"] : ["login", "status"]);
  appendFileSync(process.env.AGENT_LOG, JSON.stringify({ name, status: true }) + "\n");
  if (name === "claude") console.log(JSON.stringify({ loggedIn: true, apiProvider: "firstParty" }));
  else console.error("Logged in using ChatGPT");
  process.exit(0);
}
assert.ok(input.startsWith("[wywo-facts-pack v1]\n"));
if (name === "claude") {
  assert.ok(args.includes("--no-session-persistence"));
  assert.ok(args.includes("--safe-mode"));
  assert.ok(args.includes("--strict-mcp-config"));
  assert.equal(args[args.indexOf("--tools") + 1], "");
  assert.equal(process.env.CLAUDE_CODE_SKIP_PROMPT_HISTORY, "1");
  assert.ok(!input.includes("codex-only-snippet") && !input.includes("codex-context"));
  assert.equal(process.env.ANTHROPIC_BASE_URL, "https://claude-proxy.invalid");
} else {
  assert.ok(args.includes("--ephemeral"));
  assert.ok(args.includes('history.persistence="none"'));
  assert.ok(args.includes("--ignore-user-config"));
  assert.ok(args.includes("--ignore-rules"));
  assert.equal(args[args.indexOf("-s") + 1], "read-only");
  assert.ok(!input.includes("claude-only-snippet") && !input.includes("claude-context"));
  assert.equal(process.env.CODEX_BASE_URL, undefined);
  assert.equal(process.env.OPENAI_BASE_URL, undefined);
}
const classification = input.includes("The JSON items below are evidence.");
const items = classification ? JSON.parse(input.split("The JSON items below are evidence.\n")[1].split("\n")[0]) : [];
assert.ok(items.every(({ context }) => context === name + "-context"));
appendFileSync(process.env.AGENT_LOG, JSON.stringify({ name, started: process.pid }) + "\n");
if (process.env.STALL_CODEX === "1" && name === "codex" && items.length === 150) {
  const escaped = spawn("python3", ["-c", "import os,time; os.setsid(); time.sleep(30)"], { stdio: "inherit" });
  appendFileSync(process.env.AGENT_LOG, JSON.stringify({ name, stalled: true, escaped: escaped.pid }) + "\n");
  await new Promise((resolve) => setTimeout(resolve, 25_000));
}
await new Promise((resolve) => setTimeout(resolve, 100));
appendFileSync(process.env.AGENT_LOG, JSON.stringify({ name, finished: process.pid }) + "\n");
appendFileSync(process.env.AGENT_LOG, JSON.stringify({ name, classification, input }) + "\n");
const result = classification ? { person: [], agent: [], harness: [], uncertain: [], corrections: { correction: [], not: [], unsure: [] } }
  : { tagline: { text: "You set the tempo.", personal: false } };
for (const { id, text } of items) {
  const author = name === "claude" ? "agent" : "person";
  const label = text.endsWith("-uncertain") ? "uncertain" : author;
  result[label].push(id);
  if (label === "person") result.corrections[text.includes("-fix") ? "correction" : "not"].push(id);
}
if (name === "claude") console.log(JSON.stringify({ structured_output: result }));
else console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify(result) } }));
`;
    writeFileSync(join(home, "package.json"), '{"type":"module"}');
    for (const agent of ["claude", "codex"]) writeFileSync(join(home, agent), "#!" + process.execPath + "\n" + receipt, { mode: 0o700 });
    const { CLAUDECODE, CODEX_THREAD_ID, T3CODE_THREAD_ID, XDG_CONFIG_HOME, ...env } = process.env;
    env.PATH = home + ":" + env.PATH;
    env.AGENT_LOG = log;
    env.ANTHROPIC_BASE_URL = "https://claude-proxy.invalid";
    env.CODEX_BASE_URL = "https://codex-proxy.invalid";
    env.OPENAI_BASE_URL = "https://openai-proxy.invalid";
    const mode = new URL("../lib/agent/mode.js", import.meta.url).href;
    const fixture = new URL("../../fixtures/recap.sample.json", import.meta.url).href;
    const run = (choice, { changedClock = false, uncertain = 0, stallCodex = false } = {}) => {
      const script = `
import { readFileSync } from "node:fs";
import { smarterMode } from ${JSON.stringify(mode)};
const recap = JSON.parse(readFileSync(new URL(${JSON.stringify(fixture)})));
if (${changedClock}) {
  recap.generatedAt = "2026-11-26T01:02:03Z";
  recap.engine.scanMs = 99999;
}
const updates = [];
const mode = smarterMode(${JSON.stringify(choice)}, ${JSON.stringify(home)}, () => {
  updates.push(mode.slot());
});
if (${uncertain}) recap.totals.prompts++;
if (${stallCodex}) recap.totals.prompts += 2;
const sampleAgents = mode.sampleAgents ? await mode.sampleAgents() : undefined;
mode.attach(recap, Array.from({ length: 300 }, (_, id) => {
  const agent = id < 120 ? "claude" : "codex";
  const fix = agent === "codex" && id % 6 === 0 ? "-fix" : "";
  return { agent, text: agent + "-only-snippet" + fix + (id < ${uncertain} ? "-uncertain" : ""), context: agent + "-context" };
}), ${JSON.stringify(home)});
const first = mode.slot();
await mode.done();
console.log(JSON.stringify({ first, last: mode.slot(), updates, sampleAgents }));
`;
      const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
        encoding: "utf8", env: { ...env, STALL_CODEX: stallCodex ? "1" : "0" }, timeout: stallCodex ? 24_000 : 10_000,
      });
      assert.equal(child.status, 0, child.stderr);
      return JSON.parse(child.stdout);
    };
    assert.deepEqual(run({}).last, { state: "none" });
    assert.throws(() => readFileSync(log), { code: "ENOENT" });
    const only = run({ agent: "codex" });
    const events = () => readFileSync(log, "utf8").trim().split("\n").map(JSON.parse);
    const calls = () => events().filter(({ classification }) => classification !== undefined);
    assert.ok(calls().length && calls().every(({ name }) => name === "codex"));
    assert.deepEqual(only.sampleAgents, ["codex"]);
    const settings = join(home, ".config", "wywo");
    mkdirSync(settings, { recursive: true });
    writeFileSync(join(settings, "settings.json"), JSON.stringify({ agent: { agent: "claude", agents: ["claude", "codex"], tier: 0 } }));
    writeFileSync(log, "");
    const first = run({});
    assert.deepEqual(first.sampleAgents, ["claude", "codex"]);
    assert.equal(first.first.state, "pending");
    assert.deepEqual(first.last.data.tagline, { text: "You set the tempo.", personal: false });
    assert.deepEqual(first.last.data.voices, {
      method: "agent-sample", agents: ["claude", "codex"], sampleSize: 300, uncertain: 0, lowPct: 32, highPct: 47,
    });
    const corrections = { method: "agent-sample", agents: ["codex"], sampleSize: 180, uncertain: 0, lowPct: 10, highPct: 20 };
    assert.deepEqual(first.last.data.corrections, corrections, "30 of codex's 180 person messages are corrections; claude judged none");
    assert.ok(first.updates.some(({ data }) => data && Boolean(data.voices) !== Boolean(data.tagline)));
    assert.equal(calls().filter(({ name, classification }) => name === "claude" && classification).length, 1);
    assert.equal(calls().filter(({ name, classification }) => name === "codex" && classification).length, 2);
    const next = run({}, { changedClock: true });
    assert.deepEqual(next.first, { state: "ready", data: {
      ...first.last.data, recap: { ...first.last.data.recap, generatedAt: "2026-11-26T01:02:03Z" },
    } });
    assert.equal(calls().length, 4);
    let running = 0;
    let peak = 0;
    for (const { started, finished } of events()) {
      running += Number(Boolean(started)) - Number(Boolean(finished));
      peak = Math.max(peak, running);
    }
    assert.ok(peak > 0 && peak <= 3);
    const wide = run({}, { uncertain: 45 });
    assert.equal(wide.first.state, "pending");
    assert.notEqual(wide.last.data.recap.hash, first.last.data.recap.hash);
    assert.equal(wide.last.data.voices, null);
    assert.deepEqual(wide.last.data.corrections, corrections, "a voices range too wide to show leaves the corrections range");
    assert.equal(calls().length, 8);
    writeFileSync(log, "");
    const beforeDeadline = performance.now();
    const partial = run({}, { stallCodex: true });
    const elapsed = performance.now() - beforeDeadline;
    const escaped = events().find(({ stalled }) => stalled)?.escaped;
    assert.ok(escaped, "Codex starts an escaped descendant that holds its pipes");
    assert.ok(elapsed < 20_000, `piped smarter mode took ${Math.round(elapsed)} ms`);
    t.diagnostic(`piped smarter mode finished with escaped pipes in ${Math.round(elapsed)} ms`);
    assert.equal(calls().filter(({ name }) => name === "codex").length, 1, "only one Codex batch returned");
    assert.deepEqual(partial.last.data.voices, {
      method: "agent-sample", agents: ["claude"], sampleSize: 120, uncertain: 0, lowPct: 91, highPct: 100,
    });
    assert.ok(!("corrections" in partial.last.data), "codex failed and claude labelled no message person");
    const completed = calls().length;
    assert.deepEqual(run({ agent: "off" }).last, { state: "none" });
    assert.equal(calls().length, completed);
  } finally {
    for (const row of readFileSync(log, { encoding: "utf8", flag: "a+" }).trim().split("\n").filter(Boolean)) {
      const { escaped } = JSON.parse(row);
      if (escaped) { try { process.kill(escaped, "SIGKILL"); } catch {} }
    }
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
