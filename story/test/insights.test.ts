import { expect, test } from "bun:test";
import { NOTE_SCENES as COMMAND_SCENES } from "../../cli/lib/agent/notes.js";
import { NOTE_SCENES, notesFor, slotOf } from "../src/insights";

const data = (over: Record<string, unknown> = {}) => ({
  schema: 1,
  tier: 1,
  recap: { generatedAt: "2026-11-26T00:00:00", hash: "h" },
  tagline: { text: "A steady year.", personal: false },
  scenes: { sky: null, clock: null, out: null, fleet: null, trust: null, built: null },
  projectSummaries: [{ label: "atlas", summary: "Mostly tests." }],
  insights: [],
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
