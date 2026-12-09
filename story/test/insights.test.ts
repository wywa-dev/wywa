import { expect, test } from "bun:test";
import { NOTE_SCENES as COMMAND_SCENES } from "../../cli/lib/agent/notes.js";
import { detailCardBadge, detailOf, detailPortraitNote, detailProjectsBadge, detailSceneBadge, drawnNote, NOTE_SCENES, notesFor, slotOf } from "../src/insights";
import { syntheticInsights } from "../scripts/insights-fixture";
import { sampleRecap } from "../../fixtures/gen";
import { synthesize } from "../../share-link/shared/synthesis.mjs";

const data = (over: Record<string, unknown> = {}) => ({
  schema: 2,
  tier: 1,
  recap: { generatedAt: "2026-11-26T00:00:00", hash: "h" },
  threadId: "fleet",
  tagline: { text: "A steady year.", personal: false },
  scenes: { sky: null, clock: null, out: null, fleet: null, trust: null, built: null, constellation: null },
  portrait: null,
  patterns: [],
  projectSummaries: [{ label: "atlas", summary: "Mostly tests." }],
  voices: { method: "agent-sample", agents: ["claude"], sampleSize: 300, uncertain: 4, lowPct: 9, highPct: 18 },
  ...over,
});

test("a sampled range read by no agent is not one", () => {
  expect(notesFor({ state: "ready", data: data() }, "h")?.voices?.agents).toEqual(["claude"]);
  expect(notesFor({ state: "ready", data: data({ voices: { method: "agent-sample", agents: [], sampleSize: 300, uncertain: 4, lowPct: 9, highPct: 18 } }) }, "h")?.voices).toBeNull();
});

test("a project label longer than 120 characters is dropped", () => {
  expect(notesFor({ state: "ready", data: data({ projectSummaries: [{ label: "x".repeat(121), summary: "Long." }, { label: "atlas", summary: "Mostly tests." }] }) }, "h")?.projectSummaries).toEqual([{ label: "atlas", summary: "Mostly tests." }]);
});

test("only a well-formed slot counts: a partial write or an unknown state is no news, and none is none", () => {
  expect(slotOf('{"state":"rea')).toBe("ignore");
  expect(slotOf('{"state":"later"}')).toBe("ignore");
  expect(slotOf("")).toBe("ignore");
  expect(slotOf('{"state":"none"}')).toEqual({ state: "none" });
  expect(slotOf('{"state":"pending"}')).toEqual({ state: "pending" });
  expect(slotOf(JSON.stringify({ state: "ready", data: data() }))).toEqual({ state: "ready", data: data() });
});

test("a sampled corrections range is exposed only when it is well formed and in range", () => {
  const range = { method: "agent-sample", agents: ["claude", "codex"], sampleSize: 180, uncertain: 6, lowPct: 13, highPct: 24 };
  expect(notesFor({ state: "ready", data: data({ corrections: range }) }, "h")?.corrections).toEqual(range);
  expect(notesFor({ state: "ready", data: data() }, "h")?.corrections).toBeUndefined();
  for (const bad of [
    { highPct: 29 },
    { sampleSize: 59 },
    { lowPct: 25, highPct: 24 },
    { lowPct: 13.5 },
    { lowPct: 95, highPct: 101 },
    { lowPct: -1 },
    { lowPct: "13" },
    { agents: [] },
    { agents: ["gemini"] },
    { agents: ["claude", "claude"] },
    { uncertain: 181 },
    { uncertain: -1 },
    { method: "rules" },
  ]) {
    expect(notesFor({ state: "ready", data: data({ corrections: { ...range, ...bad } }) }, "h")?.corrections).toBeUndefined();
  }
  expect(notesFor({ state: "ready", data: data({ corrections: "13-24" }) }, "h")?.corrections).toBeUndefined();
});

test("the story reads a note for exactly the scenes the command asks the agent about, in the same order", () => {
  expect([...NOTE_SCENES]).toEqual(COMMAND_SCENES);
});

test("the Detail View tells the rules' year from the first frame, and an agent's words take a place only on the same thread", () => {
  const base = synthesize(sampleRecap());
  const plain = detailOf(base, null, false);
  expect([plain.portrait, plain.portraitBy]).toEqual([base.portrait.join(" "), "rules"]);
  expect(plain.scenes.length).toBeGreaterThan(3);
  const pattern = { kind: "delegates", title: "Long hand-offs", body: "You leave a run and come back to it.", personal: false, route: "codex" };
  const theirs = notesFor({ state: "ready", data: data({ threadId: base.threadId, portrait: { text: "You ran a fleet most days.", personal: false }, patterns: [pattern], scenes: { ...data().scenes, sky: { text: "Their own sky line.", personal: false } } }) }, "h")!;
  const told = detailOf(base, theirs, false);
  expect([told.portrait, told.portraitBy, told.cards[0].by, told.scenes[0].text]).toEqual(["You ran a fleet most days.", "agent", "codex", "Their own sky line."]);
  const other = detailOf(base, { ...theirs, threadId: "night" }, false);
  expect(other.scenes[0].text).not.toBe("Their own sky line.");
  expect(detailOf(base, theirs, true).projects).toEqual([]);
});

test("a frame draws an agent's note only on the rules' thread and within the 64 characters it keeps room for, else the rules' own", () => {
  const recap = sampleRecap();
  const base = synthesize(recap);
  const film = { ...syntheticInsights(recap, "drawn"), threadId: base.threadId };
  const rules = base.notes.clock!.text;
  const at = (text: string, threadId = base.threadId) => drawnNote(base, { ...film, threadId, scenes: { ...film.scenes, clock: { text, personal: false } } }, "clock", false);
  expect(at("Their own line about the clock.")).toBe("Their own line about the clock.");
  expect(at("x".repeat(64))).toBe("x".repeat(64));
  expect(at("x".repeat(65))).toBe(rules);
  expect(at("Their own line about the clock.", "not-this-year")).toBe(rules);
});

test("multi-machine Detail View marks smarter-mode portrait, patterns, and project summaries as 'on this machine'", () => {
  const base = synthesize(sampleRecap());
  const pattern = { kind: "delegates", title: "Long hand-offs", body: "You leave a run and come back to it.", personal: false, route: "codex" };
  const theirs = notesFor({ state: "ready", data: data({ threadId: base.threadId, portrait: { text: "You ran a fleet most days.", personal: false }, patterns: [pattern] }) }, "h")!;
  const single = detailOf(base, theirs, false, false);
  const multi = detailOf(base, theirs, false, true);
  expect(detailPortraitNote(single)).toBe("In your own agent's words, from the sessions it already had.");
  expect(detailPortraitNote(multi)).toBe("In your own agent's words, from the sessions it already had on this machine.");
  expect(detailPortraitNote(detailOf(base, null, false, true))).toBe("Read from your recap by fixed rules.");
  expect(detailCardBadge(multi.cards[0], true)).toBe("codex · on this machine");
  expect(detailCardBadge(single.cards[0], false)).toBe("codex");
  const rulesCard = multi.cards.find((c) => c.by === "rules")!;
  expect(detailCardBadge(rulesCard, true)).not.toContain("on this machine");
  expect(detailProjectsBadge(false)).toBe("personal");
  expect(detailProjectsBadge(true)).toBe("on this machine · personal");
});

test("multi-machine Detail View marks the smarter mode's scene notes as 'on this machine', never the rules' own", () => {
  const base = synthesize(sampleRecap());
  const scenes = { ...data().scenes, clock: { text: "Their own line about the clock.", personal: false }, trust: { text: "Their own line about the stops.", personal: true } };
  const theirs = notesFor({ state: "ready", data: data({ threadId: base.threadId, scenes }) }, "h")!;
  const multi = detailOf(base, theirs, false, true);
  const single = detailOf(base, theirs, false, false);
  const clock = multi.scenes.find((x) => x.scene === "clock")!;
  expect(clock.agent).toBe(true);
  expect(detailSceneBadge(clock, true)).toBe("on this machine");
  expect(detailSceneBadge(multi.scenes.find((x) => x.scene === "trust")!, true)).toBe("on this machine · personal");
  expect(detailSceneBadge(single.scenes.find((x) => x.scene === "clock")!, false)).toBe("");
  const rules = detailOf(base, null, false, true).scenes;
  expect(rules.length).toBeGreaterThan(0);
  expect(rules.every((x) => !x.agent && !detailSceneBadge(x, true).includes("on this machine"))).toBe(true);
});
