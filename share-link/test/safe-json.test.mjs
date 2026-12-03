import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ARCHETYPE_IDS, NUMBER_FIELDS, headlineOf, shareFromRecap, validateShare } from "../shared/safe-json.mjs";
import { REPO, sampleRecap, syntheticShare } from "./synthetic.mjs";

test("archetype ids match schema/recap.ts", () => {
  const src = readFileSync(join(REPO, "schema/recap.ts"), "utf8");
  const list = /ARCHETYPE_IDS = \[([^\]]+)\]/.exec(src)[1].match(/"([^"]+)"/g).map((s) => s.slice(1, -1));
  assert.deepEqual(ARCHETYPE_IDS, list);
});

test("the sample recap becomes a valid share with only the shown numbers", () => {
  const r = validateShare(syntheticShare());
  assert.ok(r.ok, r.errors?.join("; "));
  assert.deepEqual(Object.keys(r.share.numbers).sort(), ["agentMinutes", "aloneMinutes", "peakParallel", "prompts"]);
  assert.equal(r.share.agentWorkFrom, "2026-10-08");
});

test("every edge-case fixture becomes a valid share, except an archetype the page cannot name", () => {
  const dir = join(REPO, "fixtures/edge");
  const names = readdirSync(dir).filter((f) => f.endsWith(".json"));
  assert.ok(names.length > 20);
  for (const f of names) {
    const r = validateShare(shareFromRecap(JSON.parse(readFileSync(join(dir, f), "utf8"))));
    if (f === "unknown-archetype.json") assert.match(r.errors.join(), /archetype must be one of/);
    else assert.ok(r.ok, `${f}: ${r.errors?.join("; ")}`);
  }
});

test("a link leads with the ready post's numbers: no time alone leads with agents at once, no agent records with prompts alone", () => {
  const edge = (f) => JSON.parse(readFileSync(join(REPO, "fixtures/edge", `${f}.json`), "utf8"));
  for (const [f, want] of [
    ["partial-30", ["aloneMinutes", "peakParallel"]],
    ["one-at-a-time", ["aloneMinutes", "prompts"]],
    ["zero-alone", ["peakParallel", "agentMinutes"]],
    ["prompts-only", ["prompts"]],
  ]) {
    assert.deepEqual(headlineOf(edge(f)), want, f);
    const r = validateShare(shareFromRecap(edge(f)));
    assert.ok(r.ok, `${f}: ${r.errors?.join("; ")}`);
    assert.deepEqual(r.share.headline, want, f);
  }
  assert.ok(!("agentMinutes" in shareFromRecap(edge("prompts-only")).numbers), "no agent time is listed when there are no agent records");
});

test("headlineOf matches fixtures/lead.json, the table render-native's cards are held to as well", () => {
  const table = JSON.parse(readFileSync(join(REPO, "fixtures/lead.json"), "utf8"));
  const files = ["recap.sample.json", ...readdirSync(join(REPO, "fixtures/edge")).filter((f) => f.endsWith(".json")).map((f) => `edge/${f}`)];
  assert.deepEqual(Object.keys(table).sort(), files.sort(), "every fixture is in the table");
  for (const f of files) assert.deepEqual(headlineOf(JSON.parse(readFileSync(join(REPO, "fixtures", f), "utf8"))), table[f], f);
});

test("the share carries no correction number of any kind, even when one is asked for", () => {
  const recap = { ...sampleRecap(), trust: { corrections: { count: 412, rate: 0.05, byDay: [] }, interruptions: { count: 61, rate: 0.01, byDay: [] } } };
  const share = shareFromRecap(recap, { extra: ["corrections", "interruptions"] });
  assert.ok(!/correction/i.test(JSON.stringify(share)), JSON.stringify(share));
  assert.equal(share.numbers.interruptions, 61);
  const r = validateShare({ ...share, numbers: { ...share.numbers, corrections: 412 } });
  assert.equal(r.ok, false);
  assert.match(r.errors.join(), /numbers\.corrections is not a SAFE field/);
});

test("the share carries no string from the recap except the archetype id and a date", () => {
  const recap = sampleRecap();
  const text = JSON.stringify(validateShare(shareFromRecap(recap)).share);
  for (const p of recap.projects) assert.ok(!text.includes(p.label), "project label leaked");
  assert.ok(!text.includes(recap.agentWork.longestRun.projectLabel));
  const strings = text.match(/"[^"]*"\s*[,}\]]/g).map((s) => s.replace(/\s*[,}\]]$/, ""));
  for (const s of strings) assert.match(s, /^"(foreman|night-shift|free-rein|hawk|delegator|marathoner|sprinter|polyglot|\d{4}-\d{2}-\d{2}|[a-zA-Z]+)"$/);
});

const base = () => structuredClone(syntheticShare());

test("PERSONAL and unknown fields are refused by name", () => {
  for (const [mutate, want] of [
    [(s) => (s.projects = [{ label: "x" }]), /projects is a PERSONAL field/],
    [(s) => (s.numbers.projectLabel = 1), /numbers\.projectLabel is a PERSONAL field/],
    [(s) => (s.label = "my-repo"), /label is a PERSONAL field/],
    [(s) => (s.evidence = [{ label: "a", value: "b" }]), /evidence is a PERSONAL field/],
    [(s) => (s.tokens = 5), /tokens is not a SAFE field/],
    [(s) => (s.numbers.cost = 5), /numbers\.cost is not a SAFE field/],
  ]) {
    const s = base();
    mutate(s);
    const r = validateShare(s);
    assert.equal(r.ok, false);
    assert.match(r.errors.join("\n"), want);
  }
});

test("values must be whole numbers in range, ids from the list, dates real", () => {
  const cases = [
    (s) => (s.numbers.prompts = "8115"),
    (s) => (s.numbers.prompts = 1.5),
    (s) => (s.numbers.prompts = -1),
    (s) => (s.numbers.prompts = NUMBER_FIELDS.prompts + 1),
    (s) => (s.archetype = "The Foreman"),
    (s) => (s.headline = ["prompts", "prompts"]),
    (s) => (s.headline = ["prompts", "corrections"]),
    (s) => (s.headline = []),
    (s) => (s.headline = ["prompts", "peakParallel", "aloneMinutes"]),
    (s) => (s.agentWorkFrom = "2026-02-30"),
    (s) => (s.agentWorkFrom = "/Users/someone"),
    (s) => (s.year = "2026"),
    (s) => (s.v = 2),
    (s) => Object.assign(s.numbers, { voicesLowPct: 40, voicesHighPct: 20 }),
    (s) => Object.assign(s.numbers, { voicesLowPct: 4 }),
  ];
  for (const mutate of cases) {
    const s = base();
    mutate(s);
    assert.equal(validateShare(s).ok, false, JSON.stringify(s));
  }
});

test("a __proto__ key from JSON is refused, not merged", () => {
  const s = JSON.parse(`{"v":1,"year":2026,"archetype":"hawk","headline":["prompts","agentHours"],"numbers":{"prompts":1,"agentHours":2},"__proto__":{"x":1}}`);
  const r = validateShare(s);
  assert.equal(r.ok, false);
  assert.match(r.errors.join(), /__proto__ is not a SAFE field/);
});

test("the canonical copy has a fixed key order and nothing else", () => {
  const s = base();
  const shuffled = { numbers: s.numbers, headline: s.headline, archetype: s.archetype, year: s.year, v: 1, agentWorkFrom: s.agentWorkFrom };
  assert.equal(JSON.stringify(validateShare(shuffled).share), JSON.stringify(validateShare(s).share));
});
