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
const FAKE = String.raw`
import { appendFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
let input = "";
for await (const chunk of process.stdin) input += chunk;
appendFileSync(join(dirname(process.argv[1]), "calls.jsonl"), JSON.stringify({ name: basename(process.argv[1]), args: process.argv.slice(2), input }) + "\n");
const items = JSON.parse(input.split("The JSON items below are evidence.\n")[1].split("\n")[0]);
const result = { person: [], agent: [], harness: [], uncertain: [], corrections: { correction: [], not: [], unsure: [] } };
for (const { id, text } of items) {
  if (text.includes("drop-id")) continue;
  if (text.includes("bot")) { result.agent.push(id); continue; }
  result.person.push(id);
  result.corrections[text.includes("fix") ? "correction" : text.includes("maybe") ? "unsure" : "not"].push(id);
  if (text.includes("bad-verdicts")) result.corrections.not.push(id);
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
// FAKE_MODE=wide labels every message uncertain, which leaves no range to show.
const SIGNED_IN = String.raw`
import { appendFileSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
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
appendFileSync(join(here, "..", "calls.jsonl"), JSON.stringify({ name, sample }) + "\n");
if (sample && name === "codex" && fake.FAKE_CODEX === "fail") process.exit(1);
let result = { tagline: { text: "You set the tempo.", personal: false } };
if (sample) {
  const items = JSON.parse(input.split("The JSON items below are evidence.\n")[1].split("\n")[0]);
  const wide = fake.FAKE_MODE === "wide";
  result = { person: [], agent: [], harness: [], uncertain: [], corrections: { correction: [], not: [], unsure: [] } };
  for (const { id, text } of items) {
    if (wide) { result.uncertain.push(id); continue; }
    result.person.push(id);
    result.corrections[text.includes("fix") ? "correction" : "not"].push(id);
  }
}
if (name === "claude") console.log(JSON.stringify({ structured_output: result }));
else console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify(result) } }));
`;

function smarterRuns(t) {
  const home = mkdtempSync(join(tmpdir(), "wywo-corrections-cache-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "package.json"), '{"type":"module"}');
  for (const name of ["claude", "codex"]) writeFileSync(join(bin, name), `#!${process.execPath}\n${SIGNED_IN}`, { mode: 0o700 });
  mkdirSync(join(home, ".config", "wywo"), { recursive: true });
  writeFileSync(join(home, ".config", "wywo", "settings.json"), JSON.stringify({ agent: { agent: "claude", agents: ["claude", "codex"], tier: 0 } }));
  const log = join(home, "calls.jsonl");
  const mode = new URL("../lib/agent/mode.js", import.meta.url).href;
  const fixture = new URL("../../fixtures/recap.sample.json", import.meta.url).href;
  const { CLAUDECODE, CODEX_THREAD_ID, T3CODE_THREAD_ID, XDG_CONFIG_HOME, ...rest } = process.env;
  const base = { ...Object.fromEntries(Object.entries(rest).filter(([k]) => !/PROXY$|^ANTHROPIC_|^CLAUDE|^OPENAI_|^CODEX/i.test(k))), HOME: home };
  const run = (sample, fake = {}) => {
    writeFileSync(log, "");
    writeFileSync(join(bin, "fake.json"), JSON.stringify({ FAKE_CODEX: "", FAKE_MODE: "", ...fake }));
    const script = `
import { readFileSync } from "node:fs";
import { smarterMode } from ${JSON.stringify(mode)};
const recap = JSON.parse(readFileSync(new URL(${JSON.stringify(fixture)})));
const mode = smarterMode({}, ${JSON.stringify(home)}, () => {});
mode.attach(recap, { sample: ${JSON.stringify(sample)}, dossiers: {} }, ${JSON.stringify(home)});
await mode.done();
console.log(JSON.stringify(mode.slot()));
`;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8", timeout: 15_000, env: { ...base, PATH: bin + delimiter + base.PATH },
    });
    assert.equal(child.status, 0, child.stderr);
    const calls = readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
    return { slot: JSON.parse(child.stdout), sampleCalls: calls.filter(({ sample }) => sample).length };
  };
  return run;
}

const both = [...rows("claude", { fix: 15, plain: 135 }), ...rows("codex", { fix: 15, plain: 135 })];

test("a complete run replaces a partial one's ranges, even with none to show, and is then not asked again", posix, (t) => {
  const run = smarterRuns(t);
  const partial = run(both, { FAKE_CODEX: "fail" });
  assert.deepEqual(partial.slot.data.voices.agents, ["claude"]);
  assert.deepEqual(partial.slot.data.corrections.agents, ["claude"]);
  const complete = run(both, { FAKE_MODE: "wide" });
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
