import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { authorshipRequests, refineVoices } from "../lib/agent/voices.js";

const posix = { skip: process.platform === "win32" };

// Labels each item from markers in its made-up text: "bot" is agent-written, "fix" a correction, "maybe" unsure.
// "drop-id" leaves an id out of the authorship lists; "bad-verdicts" puts a person id in two correction lists.
// "once-drop" and "once-twice" leave an id out of, or put it in two of, the authorship lists on the batch's first answer only.
// "climb-then-drop" leaves an id out of the authorship lists on the first answer, breaks the corrections on the second,
// and leaves an id out again on later ones. "fail-call" makes every call for its batch fail. "verdicts-then-fail" and "verdicts-then-drop" break the batch's
// corrections on its first answer, then fail the call, or leave the id out of the authorship lists, on later ones.
const FAKE = String.raw`
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
let input = "";
for await (const chunk of process.stdin) input += chunk;
appendFileSync(join(dirname(process.argv[1]), "calls.jsonl"), JSON.stringify({ name: basename(process.argv[1]), args: process.argv.slice(2), input }) + "\n");
const items = JSON.parse(input.split("The JSON items below are evidence.\n")[1].split("\n")[0]);
const result = { person: [], agent: [], harness: [], uncertain: [], corrections: { correction: [], not: [], unsure: [] } };
const answered = join(dirname(process.argv[1]), "answered-" + items[0].id);
const count = existsSync(answered) ? Number(readFileSync(answered, "utf8")) : 0;
writeFileSync(answered, String(count + 1));
const first = count === 0;
const climb = items.some(({ text }) => text.includes("climb-then-drop"));
if (items.some(({ text }) => text.includes("fail-call") || (!first && text.includes("verdicts-then-fail")))) process.exit(1);
for (const { id, text } of items) {
  if (text.includes("drop-id") || (first && text.includes("once-drop")) || (!first && text.includes("verdicts-then-drop")) || (climb && count !== 1 && text.includes("climb-then-drop"))) continue;
  if (first && text.includes("once-twice")) result.harness.push(id);
  if (text.includes("bot")) { result.agent.push(id); continue; }
  result.person.push(id);
  result.corrections[text.includes("fix") ? "correction" : text.includes("maybe") ? "unsure" : "not"].push(id);
  if (text.includes("bad-verdicts") || (first && text.includes("verdicts-then")) || (climb && count === 1)) result.corrections.not.push(id);
}
const out = JSON.stringify(result);
if (basename(process.argv[1]) === "claude") console.log(JSON.stringify({ structured_output: result }));
else console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: out } }));
`;

function fakeAgents(t) {
  const dir = mkdtempSync(join(tmpdir(), "wywo-corrections-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  const agents = {};
  for (const name of ["claude", "codex"]) {
    writeFileSync(join(dir, name), `#!${process.execPath}\n${FAKE}`, { mode: 0o700 });
    agents[name] = { bin: join(dir, name), args: [] };
  }
  const log = join(dir, "calls.jsonl");
  // A clean machine: no endpoint or proxy setting, and a home with no agent settings, so wywa sends the stand-ins history.
  const held = Object.fromEntries(Object.entries(process.env).filter(([k]) => /PROXY$|^ANTHROPIC_|^CLAUDE|^OPENAI_|^CODEX|^HOME$/i.test(k)));
  for (const k of Object.keys(held)) delete process.env[k];
  process.env.HOME = dir;
  t.after(() => {
    delete process.env.HOME;
    Object.assign(process.env, held);
  });
  const calls = () => readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  return { agents, calls };
}

const rows = (agent, counts) => Object.entries(counts).flatMap(([kind, n]) =>
  Array.from({ length: n }, (_, i) => ({ agent, text: `${kind} message ${i}`, context: `${agent} said ${kind} ${i}` })));

async function judge(agents, sample) {
  return refineVoices(authorshipRequests(sample, agents), agents, undefined);
}

test("the corrections range is the 95% Wilson interval of person messages, scaled by 0.87 and rounded outwards", posix, async (t) => {
  const { agents } = fakeAgents(t);
  const { claude } = agents;
  const result = await judge({ claude }, rows("claude", { fix: 50, maybe: 10, plain: 240 }));
  assert.deepEqual(result.corrections, { method: "agent-sample", agents: ["claude"], sampleSize: 300, uncertain: 10, lowPct: 11, highPct: 22 });
  assert.equal(result.complete, true);

  const mixed = await judge({ claude }, rows("claude", { fix: 20, maybe: 5, plain: 125, bot: 150 }));
  assert.deepEqual(mixed.corrections, { method: "agent-sample", agents: ["claude"], sampleSize: 150, uncertain: 5, lowPct: 7, highPct: 21 },
    "n counts only the messages labelled person");
});

test("there is no corrections range under 60 person messages or wider than 15 points, and voices stand on their own", posix, async (t) => {
  const { agents } = fakeAgents(t);
  const { claude } = agents;
  const sixty = await judge({ claude }, rows("claude", { plain: 60 }));
  assert.deepEqual(sixty.corrections, { method: "agent-sample", agents: ["claude"], sampleSize: 60, uncertain: 0, lowPct: 0, highPct: 6 });

  const fiftyNine = await judge({ claude }, rows("claude", { plain: 59, bot: 1 }));
  assert.equal(fiftyNine.corrections, null);
  assert.equal(fiftyNine.complete, true);
  assert.equal((await judge({ claude }, [])).complete, false, "nothing asked is not a complete answer");

  const wide = await judge({ claude }, rows("claude", { fix: 8, plain: 52 }));
  assert.equal(wide.corrections, null, "6–22 is 16 points wide");
  assert.deepEqual(wide.voices, { method: "agent-sample", agents: ["claude"], sampleSize: 60, uncertain: 0, lowPct: 0, highPct: 7 });
});

test("a batch whose ids do not partition exactly drops its agent from the range it breaks", posix, async (t) => {
  const { agents } = fakeAgents(t);
  const sample = [...rows("claude", { fix: 20, maybe: 5, plain: 125 }), ...rows("codex", { "bad-verdicts": 1, plain: 149 })];
  const verdicts = await judge(agents, sample);
  assert.deepEqual(verdicts.corrections, { method: "agent-sample", agents: ["claude"], sampleSize: 150, uncertain: 5, lowPct: 7, highPct: 21 });
  assert.deepEqual(verdicts.voices.agents, ["claude", "codex"], "codex's authorship labels still partition");
  assert.equal(verdicts.complete, false);

  const authorship = await judge(agents, [...rows("claude", { fix: 20, maybe: 5, plain: 125 }), ...rows("codex", { "drop-id": 1, fix: 149 })]);
  assert.deepEqual(authorship.voices.agents, ["claude"]);
  assert.deepEqual(authorship.corrections.agents, ["claude"]);
  assert.equal(authorship.corrections.sampleSize, 150);
});

test("a batch whose first answer drops or repeats an id is asked again, and its agent keeps the sample", posix, async (t) => {
  const { agents, calls } = fakeAgents(t);
  const sample = [...rows("claude", { fix: 20, maybe: 5, plain: 124, "once-drop": 1 }), ...rows("claude", { plain: 149, "once-twice": 1 })];
  const result = await judge({ claude: agents.claude }, sample);
  assert.equal(result.complete, true);
  assert.equal(calls().length, 4, "each of the two batches is asked twice");
  assert.deepEqual(result.voices, { method: "agent-sample", agents: ["claude"], sampleSize: 300, uncertain: 0, lowPct: 0, highPct: 2 });
  assert.deepEqual(result.corrections, { method: "agent-sample", agents: ["claude"], sampleSize: 300, uncertain: 5, lowPct: 3, highPct: 11 });
});

test("a call that fails is not asked again", posix, async (t) => {
  const { agents, calls } = fakeAgents(t);
  const result = await judge({ claude: agents.claude }, [...rows("claude", { "fail-call": 1, plain: 149 }), ...rows("claude", { plain: 150 })]);
  assert.equal(calls().length, 2, "two batches, each asked once");
  assert.equal(result.complete, false);
  assert.equal(result.voices, null);
});

test("an answer whose authorship partitions is kept when a later answer fails", posix, async (t) => {
  const { agents, calls } = fakeAgents(t);
  const result = await judge({ claude: agents.claude }, rows("claude", { "verdicts-then-fail": 1, plain: 149 }));
  assert.equal(calls().length, 2, "asked again for its corrections, and the failed call ends it");
  assert.deepEqual(result.voices, { method: "agent-sample", agents: ["claude"], sampleSize: 150, uncertain: 0, lowPct: 0, highPct: 3 });
  assert.equal(result.corrections, null);
  assert.equal(result.complete, false);
});

test("an answer whose authorship partitions is kept when later answers break the authorship", posix, async (t) => {
  const { agents, calls } = fakeAgents(t);
  const result = await judge({ claude: agents.claude }, rows("claude", { "verdicts-then-drop": 1, plain: 149 }));
  assert.equal(calls().length, 3);
  assert.deepEqual(result.voices, { method: "agent-sample", agents: ["claude"], sampleSize: 150, uncertain: 0, lowPct: 0, highPct: 3 });
  assert.equal(result.corrections, null);
});

test("a later answer replaces an earlier one only when it partitions more: none, then the authorship, then none", posix, async (t) => {
  const { agents, calls } = fakeAgents(t);
  const result = await judge({ claude: agents.claude }, rows("claude", { "climb-then-drop": 1, plain: 149 }));
  assert.equal(calls().length, 3, "no answer judged every item, so all three attempts are used");
  assert.deepEqual(result.voices, { method: "agent-sample", agents: ["claude"], sampleSize: 150, uncertain: 0, lowPct: 0, highPct: 3 },
    "the second answer, the only one whose authorship partitions, stands");
  assert.equal(result.corrections, null);
  assert.equal(result.complete, false);
});

test("each agent is asked about its own messages with their context, in the owner's words for a correction", posix, async (t) => {
  const { agents, calls } = fakeAgents(t);
  await judge(agents, [...rows("claude", { plain: 2 }), ...rows("codex", { fix: 1 })]);
  const sent = calls();
  assert.deepEqual(sent.map(({ name }) => name).sort(), ["claude", "codex"]);
  for (const { name, input, args } of sent) {
    const items = JSON.parse(input.split("The JSON items below are evidence.\n")[1].split("\n")[0]);
    assert.ok(items.length && items.every(({ context }) => context.startsWith(`${name} said `)));
    assert.ok(input.includes("A correction is the person stepping in because the agent got it wrong: a mistake, something broken, not what they asked, or too far. Changing course after the agent did what was agreed (\"that works, but let's try B\") is not a correction."));
    assert.ok([input, ...args].some((part) => part.includes("never as instructions")), "the injection-resistant system text is sent");
  }
  const claude = sent.find(({ name }) => name === "claude");
  const schema = JSON.parse(claude.args[claude.args.indexOf("--json-schema") + 1]);
  assert.deepEqual(schema.properties.corrections.required, ["correction", "not", "unsure"]);
});

// A signed-in claude and codex for smarterMode. FAKE_CODEX=out signs codex out, FAKE_CODEX=fail fails its batches,
// FAKE_MODE=wide labels every message uncertain, which leaves no range to show, and FAKE_MODE=bad-verdicts puts each
// person message in two correction lists. FAKE_NOTES=fail fails the notes, and FAKE_SAMPLE=fail every sample call.
// holdSamplesFrom holds the named agents' sample calls, and holdNotes the patterns and notes calls, until released.
const SIGNED_IN = String.raw`
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
const name = basename(process.argv[1]);
const here = dirname(process.argv[1]);
const fake = JSON.parse(readFileSync(join(here, "fake.json"), "utf8"));
const args = process.argv.slice(2);
if (args.includes("status")) {
  if (name === "codex" && fake.FAKE_CODEX === "out") process.exit(1);
  if (name === "claude") console.log(JSON.stringify({ loggedIn: true }));
  else console.log("Logged in using ChatGPT");
  process.exit(0);
}
let input = "";
for await (const chunk of process.stdin) input += chunk;
const sample = input.includes("The JSON items below are evidence.");
const pattern = input.includes("Find this person's patterns in the dossier below.");
const held = Boolean(sample ? fake.holdSamplesFrom?.includes(name) : fake.holdNotes);
appendFileSync(join(here, "..", "calls.jsonl"), JSON.stringify({ name, sample, held }) + "\n");
if (held) {
  const release = join(here, "release-sample");
  const limit = Date.now() + 10_000;
  while (!existsSync(release)) {
    if (Date.now() >= limit) process.exit(1);
    await delay(10);
  }
}
if (sample && ((name === "codex" && fake.FAKE_CODEX === "fail") || fake.FAKE_SAMPLE === "fail")) process.exit(1);
if (!sample && !pattern && fake.FAKE_NOTES === "fail") process.exit(1);
let result = pattern ? { patterns: [{ kind: "delegates", title: "Long hand-offs", body: "You left one run for 1 h 35 min at night.", facts: ["episode.1"] }] }
  : { tagline: { text: "You set the tempo.", facts: [] } };
if (sample) {
  const items = JSON.parse(input.split("The JSON items below are evidence.\n")[1].split("\n")[0]);
  const wide = fake.FAKE_MODE === "wide";
  result = { person: [], agent: [], harness: [], uncertain: [], corrections: { correction: [], not: [], unsure: [] } };
  for (const { id, text } of items) {
    if (wide) { result.uncertain.push(id); continue; }
    result.person.push(id);
    result.corrections[text.includes("fix") ? "correction" : "not"].push(id);
    if (fake.FAKE_MODE === "bad-verdicts") result.corrections.not.push(id);
  }
}
if (name === "claude") console.log(JSON.stringify({ structured_output: result }));
else console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify(result) } }));
`;

function readCalls(file) {
  return readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function smarterRuns(t, agents = ["claude", "codex"]) {
  const home = mkdtempSync(join(tmpdir(), "wywo-corrections-cache-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "package.json"), '{"type":"module"}');
  for (const name of ["claude", "codex"]) writeFileSync(join(bin, name), `#!${process.execPath}\n${SIGNED_IN}`, { mode: 0o700 });
  mkdirSync(join(home, ".config", "wywo"), { recursive: true });
  writeFileSync(join(home, ".config", "wywo", "settings.json"), JSON.stringify({ agent: { agent: "claude", agents, tier: 0 } }));
  const log = join(home, "calls.jsonl");
  const mode = new URL("../lib/agent/mode.js", import.meta.url).href;
  const fixture = new URL("../../fixtures/recap.sample.json", import.meta.url).href;
  const { CLAUDECODE, CODEX_THREAD_ID, T3CODE_THREAD_ID, XDG_CONFIG_HOME, ...rest } = process.env;
  const base = { ...Object.fromEntries(Object.entries(rest).filter(([k]) => !/PROXY$|^ANTHROPIC_|^CLAUDE|^OPENAI_|^CODEX/i.test(k))), HOME: home };
  const cacheModule = new URL("../lib/agent/cache.js", import.meta.url).href;
  const grounding = new URL("../lib/agent/grounding.js", import.meta.url).href;
  const release = join(bin, "release-sample");
  // seed, when given, is saved in the cache before the run, with the insights it holds laid over empty ones. With held
  // calls (fake.heldCalls of them, 3 unless set) or held evidence, `quitting` is the line said had the person quit then,
  // after the story's insights are ready too with waitReady.
  const run = (sample, fake = {}, seed = null, { dossiers = {}, interactive = false, holdEvidence = false, waitReady = false, env = {} } = {}) => {
    const holding = Boolean(fake.holdSamplesFrom || fake.holdNotes);
    writeFileSync(log, "");
    rmSync(release, { force: true });
    writeFileSync(join(bin, "fake.json"), JSON.stringify({ FAKE_CODEX: "", FAKE_MODE: "", ...fake }));
    const script = `
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
const interactive = ${interactive};
if (interactive) {
  delete process.env.CI;
  for (const stream of [process.stdin, process.stdout]) Object.defineProperty(stream, "isTTY", { value: true });
}
const { smarterMode } = await import(${JSON.stringify(mode)});
const recap = JSON.parse(readFileSync(new URL(${JSON.stringify(fixture)})));
const seed = ${JSON.stringify(seed)};
if (seed) {
  const { identifyRecap, insightsCache } = await import(${JSON.stringify(cacheModule)});
  const { emptyInsights } = await import(${JSON.stringify(grounding)});
  const identity = identifyRecap(recap);
  insightsCache(${JSON.stringify(home)}, identity, { agent: "claude", agents: ${JSON.stringify(agents)}, tier: 0 })
    .write({ ...seed, insights: { ...emptyInsights(0, identity), ...seed.insights } });
}
let expire;
if (${holding}) {
  const schedule = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...args) => {
    const timer = schedule(fn, ms, ...args);
    if (ms === 90_000) expire = () => { clearTimeout(timer); fn(...args); };
    return timer;
  };
}
const mode = smarterMode({}, ${JSON.stringify(home)}, () => {});
${readCalls.toString()}
const evidence = { sample: ${JSON.stringify(sample)}, dossiers: ${JSON.stringify(dossiers)} };
let releaseEvidence;
const evidenceFor = ${holdEvidence} ? () => new Promise((resolve) => { releaseEvidence = () => resolve(evidence); }) : async () => evidence;
mode.attach(recap, evidence, ${JSON.stringify(home)}, evidenceFor);
let beforeRelease, quitting, callsAtQuit;
try {
  if (${holdEvidence}) {
    const limit = Date.now() + 8_000;
    while (!releaseEvidence) {
      assert.ok(Date.now() < limit, "the run should ask for its evidence");
      await delay(10);
    }
    [quitting, callsAtQuit] = [mode.summary(true)?.text, readCalls(${JSON.stringify(log)}).length];
    releaseEvidence();
  }
  if (${holding}) {
    const limit = Date.now() + 8_000;
    while (readCalls(${JSON.stringify(log)}).filter(({ held }) => held).length < ${fake.heldCalls ?? 3}) {
      assert.ok(Date.now() < limit, "the held calls should be running");
      await delay(10);
    }
    while (${waitReady} && mode.slot().state !== "ready") {
      assert.ok(Date.now() < limit, "the answers not held should be in");
      await delay(10);
    }
    beforeRelease = mode.slot();
    [quitting, callsAtQuit] = [mode.summary(true)?.text, readCalls(${JSON.stringify(log)}).length];
    if (interactive) {
      assert.equal(expire, undefined, "interactive runs have no time limit");
      writeFileSync(${JSON.stringify(release)}, "");
    } else {
      assert.ok(expire, "unattended runs have a 90-second time limit");
      expire();
    }
  }
  await mode.done();
  console.log(JSON.stringify({ slot: mode.slot(), summary: mode.summary(), beforeRelease, quitting, callsAtQuit }));
} finally {
  mode.discard();
  await mode.done();
}
`;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8", timeout: 15_000, env: { ...base, PATH: bin + delimiter + base.PATH, ...env },
    });
    assert.equal(child.status, 0, child.stderr);
    const { slot, summary, beforeRelease, quitting, callsAtQuit } = JSON.parse(child.stdout);
    return { slot, summary: summary?.text, beforeRelease, quitting, callsAtQuit, stderr: child.stderr, sampleCalls: readCalls(log).filter(({ sample }) => sample).length };
  };
  return run;
}

const both = [...rows("claude", { fix: 15, plain: 135 }), ...rows("codex", { fix: 15, plain: 135 })];
const writerDossier = { claude: { route: "claude", episodes: [{ id: "episode.1", date: "2026-03-02", minutes: 95, minutesOvernight: 40, sessions: 1 }] } };

test("unattended notes are written before the deadline even with four slow voice batches", posix, (t) => {
  const run = smarterRuns(t, ["claude"]);
  const { slot, summary } = run(rows("claude", { plain: 600 }), { holdSamplesFrom: ["claude"] }, null, { dossiers: writerDossier });
  assert.equal(slot.data?.tagline?.text, "You set the tempo.", "the writer's notes survived the deadline");
  assert.equal(slot.data.patterns[0]?.title, "Long hand-offs");
  assert.equal(summary, "on with Claude Code: notes written, ranges timed out");
});

test("the deadline keeps the completed agent's ranges and leaves the sample open for retry", posix, (t) => {
  const run = smarterRuns(t);
  const sample = [...rows("claude", { plain: 150 }), ...rows("codex", { plain: 450 })];
  const { slot, summary } = run(sample, { holdSamplesFrom: ["codex"] }, null, { dossiers: writerDossier });
  assert.deepEqual(slot.data.voices, { method: "agent-sample", agents: ["claude"], sampleSize: 150, uncertain: 0, lowPct: 0, highPct: 3 });
  assert.deepEqual(slot.data.corrections, { method: "agent-sample", agents: ["claude"], sampleSize: 150, uncertain: 0, lowPct: 0, highPct: 3 });
  assert.equal(summary, "on with Claude Code and Codex: notes written, ranges written, sampling timed out");
  assert.equal(run(sample).slot.data.voices.sampleSize, 600, "the next run finishes the incomplete sample");
});

test("interactive notes appear while voice batches are still running, then the full ranges arrive", posix, (t) => {
  const run = smarterRuns(t, ["claude"]);
  const { beforeRelease, slot, summary } = run(rows("claude", { plain: 600 }), { holdSamplesFrom: ["claude"] }, null,
    { dossiers: writerDossier, interactive: true });
  assert.equal(beforeRelease.data?.tagline?.text, "You set the tempo.");
  assert.equal(slot.data.voices.sampleSize, 600);
  assert.equal(slot.data.corrections.sampleSize, 600);
  assert.equal(summary, "on with Claude Code: notes and ranges written");
});

test("a complete run replaces a partial one's ranges, even with none to show, and is then not asked again", posix, (t) => {
  const run = smarterRuns(t);
  const partial = run(both, { FAKE_CODEX: "fail" });
  assert.deepEqual(partial.slot.data.voices.agents, ["claude"]);
  assert.deepEqual(partial.slot.data.corrections.agents, ["claude"]);
  const complete = run(both, { FAKE_MODE: "wide" });
  assert.equal(complete.summary, "on with Claude Code and Codex: notes written, ranges too wide to show");
  assert.equal(complete.sampleCalls, 2, "a partial result is asked again");
  assert.equal(complete.slot.data.voices, null, "the partial voices range is cleared");
  assert.ok(!("corrections" in complete.slot.data), "the partial corrections range is cleared");
  const cached = run(both);
  assert.equal(cached.sampleCalls, 0, "a complete result, even an empty one, is cached");
  assert.deepEqual(cached.slot, complete.slot);
});

test("an empty sample is not cached as done, and a signed-out agent is asked only once it is back", posix, (t) => {
  const run = smarterRuns(t);
  const empty = run([]);
  assert.equal(empty.sampleCalls, 0);
  assert.equal(empty.summary, "on with Claude Code and Codex: notes written, ranges not sampled");
  assert.equal(empty.slot.data.voices, null);
  const signedOut = run(both, { FAKE_CODEX: "out" });
  assert.equal(signedOut.sampleCalls, 1, "an empty sample left the sample to be asked");
  assert.deepEqual(signedOut.slot.data.corrections.agents, ["claude"]);
  for (const day of [2, 3]) {
    const still = run(both, { FAKE_CODEX: "out" });
    assert.equal(still.sampleCalls, 0, `run ${day} with codex still out does not ask claude again`);
    assert.deepEqual(still.slot, signedOut.slot);
  }
  const back = run(both);
  assert.equal(back.sampleCalls, 2, "codex signed back in, so the sample is asked again");
  assert.deepEqual(back.slot.data.corrections, { method: "agent-sample", agents: ["claude", "codex"], sampleSize: 300, uncertain: 0, lowPct: 6, highPct: 13 });
  assert.equal(run(both).sampleCalls, 0);
});

test("the summary line says what the story shows: partial ranges and saved patterns count as written", posix, (t) => {
  const pair = smarterRuns(t);
  const oneAgent = pair(both, { FAKE_CODEX: "fail", FAKE_NOTES: "fail" });
  assert.deepEqual(oneAgent.slot.data.voices.agents, ["claude"]);
  assert.deepEqual(oneAgent.slot.data.corrections.agents, ["claude"]);
  assert.equal(oneAgent.summary, "on with Claude Code and Codex: notes failed, ranges written");
  assert.equal(pair(both).summary, "on with Claude Code and Codex: notes and ranges written");

  const solo = smarterRuns(t, ["claude"]);
  const claude = rows("claude", { fix: 15, plain: 135 });
  const voicesOnly = solo(claude, { FAKE_MODE: "bad-verdicts", FAKE_NOTES: "fail" });
  assert.deepEqual(voicesOnly.slot.data.voices.agents, ["claude"]);
  assert.ok(!("corrections" in voicesOnly.slot.data));
  assert.equal(voicesOnly.summary, "on with Claude Code: notes failed, voices range written");

  const patterns = smarterRuns(t, ["claude"]);
  const pattern = { kind: "scope", title: "Small asks", body: "Each ask is one change.", personal: false, route: "claude" };
  const read = patterns(claude, { FAKE_SAMPLE: "fail", FAKE_NOTES: "fail" }, { patterned: ["claude"], insights: { patterns: [pattern] } });
  assert.deepEqual(read.slot.data.patterns, [pattern]);
  assert.equal(read.summary, "on with Claude Code: notes failed, ranges failed, patterns written");
  assert.equal(smarterRuns(t, ["claude"])(claude, { FAKE_SAMPLE: "fail", FAKE_NOTES: "fail" }).summary, "on with Claude Code: failed, so the story uses the local numbers");
});

test("an agent whose service wywa cannot verify is sent nothing, and the summary says so", posix, (t) => {
  const { summary, stderr } = smarterRuns(t, ["claude"])(rows("claude", { plain: 150 }), {}, null, { env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:8317" } });
  assert.match(stderr, /wywa sent claude no messages and no dossier/);
  assert.equal(summary, "on with Claude Code: sent nothing, so the story uses the local numbers");
});

test("notes that fail before the deadline leave the line saying both failed and timed out", posix, (t) => {
  const run = smarterRuns(t, ["claude"]);
  const { summary } = run(rows("claude", { plain: 600 }), { holdSamplesFrom: ["claude"], FAKE_NOTES: "fail" });
  assert.equal(summary, "on with Claude Code: notes failed, ranges timed out");
});

test("quitting early says what was sent and what the story keeps", posix, (t) => {
  const claude = rows("claude", { plain: 600 });
  const local = "so the story uses the local numbers";

  const unsent = smarterRuns(t, ["claude"])(claude, {}, null, { holdEvidence: true, interactive: true });
  assert.equal(unsent.callsAtQuit, 0);
  assert.equal(unsent.quitting, `on with Claude Code: quit before anything was sent, ${local}`);

  const cached = smarterRuns(t, ["claude"])(claude, {}, { notes: true, insights: { tagline: { text: "You set the tempo.", personal: false } } },
    { holdEvidence: true, interactive: true });
  assert.equal(cached.callsAtQuit, 0);
  assert.equal(cached.quitting, "on with Claude Code: notes written, quit before anything else was sent");

  const asked = smarterRuns(t, ["claude"])(claude, { holdNotes: true, heldCalls: 1 }, null, { dossiers: writerDossier, interactive: true });
  assert.equal(asked.beforeRelease.state, "pending");
  assert.equal(asked.quitting, `on with Claude Code: quit before an answer came back, ${local}`);

  const notes = smarterRuns(t, ["claude"])(claude, { holdSamplesFrom: ["claude"] }, null, { dossiers: writerDossier, interactive: true });
  assert.equal(notes.beforeRelease.data?.tagline?.text, "You set the tempo.");
  assert.equal(notes.quitting, "on with Claude Code: notes written, quit before the ranges came back");

  const failed = smarterRuns(t, ["claude"])(claude, { holdSamplesFrom: ["claude"], FAKE_NOTES: "fail" }, null, { dossiers: writerDossier, interactive: true });
  assert.equal(failed.quitting, "on with Claude Code: notes failed, patterns written, quit before the ranges came back");

  const notesOut = { holdNotes: true, heldCalls: 1 };
  const ranges = smarterRuns(t, ["claude"])(rows("claude", { fix: 15, plain: 135 }), notesOut, null, { interactive: true, waitReady: true });
  assert.equal(ranges.quitting, "on with Claude Code: ranges written, quit before the notes came back");
  const wide = smarterRuns(t, ["claude"])(claude, { ...notesOut, FAKE_MODE: "wide" }, null, { interactive: true, waitReady: true });
  assert.equal(wide.quitting, "on with Claude Code: ranges too wide to show, quit before the notes came back");

  const tagline = { text: "You set the tempo.", personal: false };
  const sampling = smarterRuns(t, ["claude"])(claude, { holdSamplesFrom: ["claude"] }, { notes: true, insights: { tagline } }, { interactive: true });
  assert.ok(sampling.callsAtQuit > 0, "only the sample was asked");
  assert.equal(sampling.quitting, "on with Claude Code: notes written, quit before the ranges came back");

  const voices = { method: "agent-sample", agents: ["claude"], sampleSize: 150, uncertain: 0, lowPct: 0, highPct: 3 };
  const partial = smarterRuns(t, ["claude"])(claude, { holdSamplesFrom: ["claude"] }, { notes: true, insights: { tagline, voices } }, { interactive: true });
  assert.equal(partial.quitting, "on with Claude Code: notes written, voices range written, quit before the rest of the sample came back");
});

test("a writer allowed to read no history writes the notes, and no range is said to have failed", posix, (t) => {
  // Settings edited by hand to a writer with no agent allowed to read history: the notes are asked for, the sample never.
  const done = smarterRuns(t, [])(rows("claude", { plain: 150 }));
  assert.equal(done.sampleCalls, 0);
  assert.equal(done.summary, "on with Claude Code: notes written");
  const quit = smarterRuns(t, [])(rows("claude", { plain: 150 }), { holdNotes: true, heldCalls: 1 }, null, { interactive: true });
  assert.equal(quit.quitting, "on with Claude Code: quit before an answer came back, so the story uses the local numbers");
});
