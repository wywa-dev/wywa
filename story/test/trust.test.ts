import { expect, test } from "bun:test";
import { sampleRecap } from "../../fixtures/gen";
import { makeBuf } from "../src/beats";
import * as F from "../src/format";
import { planStory } from "../src/scenes";
import { readTrust } from "../src/scenes/trust";
import { contextOf } from "../src/story";
import { notesFor, type SampledCorrections } from "../src/insights";
import { correctionWords, trustCopy } from "../src/trust";

const range = (lowPct: number, highPct: number): SampledCorrections => ({ method: "agent-sample", agents: ["claude"], sampleSize: 280, uncertain: 9, lowPct, highPct });
const ESTIMATE = "Each message in that sample was read by the agent that received it: claude.";

test("with the range, Trust leads with interruptions and adds the share of messages that were corrections, in red, as its support", () => {
  expect(trustCopy(61, range(14, 22), "full")).toEqual({
    hero: { count: 61 },
    statement: null,
    label: "times you stopped an agent mid-turn.",
    support: "14–22% of your messages corrected an agent, about 1 in 6.",
    supportIsRange: true,
    honesty: "Corrections estimated from 280 of your messages.",
    more: ["Each red flicker is a time you stopped an agent mid-turn.", ESTIMATE],
  });
});
test("with the range and no interruptions, the range is the headline and no flicker is claimed", () => {
  expect(trustCopy(0, range(14, 22), "full")).toEqual({
    hero: { text: "14–22%" },
    statement: null,
    label: "of your messages were corrections, about 1 in 6.",
    support: "No interruptions on record.",
    supportIsRange: false,
    honesty: "Corrections estimated from 280 of your messages.",
    more: [ESTIMATE],
  });
});
test("without the range, Trust shows no correction number and its note says corrections need the smarter mode", () => {
  const c = trustCopy(1, null, "full");
  expect([c.label, c.support, c.honesty, c.more]).toEqual(["time you stopped an agent mid-turn.", "Each red flicker is one of them.", "Corrections need the smarter mode.", []]);
  expect(JSON.stringify(c)).not.toMatch(/\d+ corrections?/i);
});
test("a light year never had to stop an agent and says nothing about corrections", () => {
  for (const c of [trustCopy(0, null, "full"), trustCopy(0, undefined, "full")]) {
    expect(c).toEqual({ hero: null, statement: "You never had to stop an agent.", label: null, support: null, supportIsRange: false, honesty: null, more: [] });
  }
  expect(trustCopy(0, null, "gone").statement).toBe("No interruptions on record.");
});
test("1 in N is said only where it lies inside the range and is at most a half; with none seen, the range is 'up to'", () => {
  const words = (l: number, h: number) => correctionWords(range(l, h));
  expect(words(0, 1)).toEqual({ range: "up to 1%", share: null });
  expect(words(0, 6)).toEqual({ range: "up to 6%", share: null });
  expect(words(14, 22)).toEqual({ range: "14–22%", share: "about 1 in 6" });
  expect(words(1, 3)).toEqual({ range: "1–3%", share: "about 1 in 50" });
  expect(words(8, 8)).toEqual({ range: "8%", share: null });
  expect(words(60, 72)).toEqual({ range: "60–72%", share: null });
  expect(words(60, 74)).toEqual({ range: "60–74%", share: null });
  expect(words(75, 87)).toEqual({ range: "75–87%", share: null });
  expect(words(100, 100)).toEqual({ range: "100%", share: null });
});

test("Trust says a range with no gloss, or 'up to', in both its shapes", () => {
  expect(trustCopy(0, range(0, 6), "full").hero).toEqual({ text: "up to 6%" });
  expect([trustCopy(0, range(0, 6), "full").label, trustCopy(0, range(0, 6), "full").support]).toEqual(["of your messages were corrections.", "No interruptions on record."]);
  expect(trustCopy(0, range(60, 74), "full").label).toBe("of your messages were corrections.");
  expect(trustCopy(4, range(0, 6), "full").support).toBe("up to 6% of your messages corrected an agent.");
  expect(trustCopy(4, range(75, 87), "full").support).toBe("75–87% of your messages corrected an agent.");
});
test("a range of 0–0% is not one: Trust shows no correction number", () => {
  const slot = (corrections: unknown) => ({ state: "ready", data: { schema: 2, tier: 0, recap: { generatedAt: "2026-11-29T00:00:00", hash: "h" }, threadId: "", tagline: null, scenes: {}, portrait: null, patterns: [], projectSummaries: [], voices: null, corrections } });
  expect(notesFor(slot(range(0, 0)), "h")?.corrections).toBeUndefined();
  expect(notesFor(slot(range(0, 1)), "h")?.corrections).toEqual(range(0, 1));
});

test("with records that start late, a year with no interruptions says only that none are on record", () => {
  expect(trustCopy(0, null, "partial")).toEqual({ hero: null, statement: "No interruptions on record.", label: null, support: null, supportIsRange: false, honesty: null, more: [] });
});
/** Two days: a prompt and work on the first, and one interruption alone on the second. */
function interruptionOnItsOwnDay() {
  const r = structuredClone(sampleRecap()) as any;
  r.period = { from: "2026-11-22", to: "2026-11-23", firstActivity: "2026-11-22", lastActivity: "2026-11-23" };
  r.totals.prompts = 1;
  r.rhythm.promptsByDay = [{ date: "2026-11-22", prompts: 1 }, { date: "2026-11-23", prompts: 0 }];
  r.agentWork = { ...r.agentWork, minutes: 30, minutesAlone: 10, minutesAloneOvernight: 0, minutesSummed: 30, byDay: [{ minutes: 30, minutesAlone: 10 }, { minutes: 0, minutesAlone: 0 }] };
  r.trust = { ...r.trust, interruptions: { ...r.trust.interruptions, count: 1, byDay: [0, 1] } };
  return r;
}

test("trust: an interruption on a day with no prompt or work still strikes red on its own day", () => {
  const r = interruptionOnItsOwnDay();
  const c = contextOf(r);
  const f = readTrust(c.d);
  const second = F.dayNumber("2026-11-23");
  expect([f.tB, f.red.map((x) => [x.num, x.ids.length])]).toEqual([second, [[second, 1]]]);
  for (const shape of ["portrait", "wide"] as const) {
    const b = planStory(c, shape).find((x) => x.id === "trust")!;
    const out = makeBuf(c.d.n);
    b.beat.fill(b.ms - 1, out, true);
    const i = f.red[0].ids[0];
    expect([shape, out.a[i] > 0.3, out.r[i] > out.b[i] + 0.2]).toEqual([shape, true, true]);
  }
});

test("multi-machine recaps qualify sampled corrections with 'on this machine'", () => {
  const withStops = trustCopy(61, range(14, 22), "full", true);
  expect(withStops.support).toBe("14–22% of your messages on this machine corrected an agent, about 1 in 6.");
  expect(withStops.honesty).toBe("Corrections estimated from 280 of your messages on this machine.");
  const noStops = trustCopy(0, range(14, 22), "full", true);
  expect(noStops.label).toBe("of your messages on this machine were corrections, about 1 in 6.");
  expect(noStops.honesty).toBe("Corrections estimated from 280 of your messages on this machine.");
  const noGloss = trustCopy(0, range(0, 6), "full", true);
  expect(noGloss.label).toBe("of your messages on this machine were corrections.");
});
