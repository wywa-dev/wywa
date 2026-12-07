import { expect, test } from "bun:test";
import { sampleRecap } from "../../fixtures/gen";
import { planStory } from "../src/scenes";
import { contextOf } from "../src/story";
import { drawn } from "./drawn";
import { saidIn } from "../../share-link/shared/claims.mjs";
import { audit } from "../src/type";

/** The run's settled words, each wrapped line joined into its sentence. */
const settled = (r: unknown, shape: "portrait" | "wide") => {
  const b = planStory(contextOf(r as never), shape).find((x) => x.id === "run")!;
  return saidIn(drawn(r, "run", b.ms - 1, { shape }).filter((x) => x.a > 0.05), audit.wraps);
};

/** A 90-minute run from 00:30 on 25 October 2026 in London, as the clocks go back at 02:00 BST: it ends at 01:00 GMT. */
function acrossFallBack(endedAt?: string) {
  const r = structuredClone(sampleRecap()) as any;
  r.agentWork.longestRun = { ...r.agentWork.longestRun, minutes: 90, minutesAlone: 0, startedAt: "2026-10-25T00:30:00+01:00", endedAt };
  if (!endedAt) delete r.agentWork.longestRun.endedAt;
  r.agentWork.medianRunMinutes = 0;
  return r;
}

test("while you were out: the longest run ends on the clock the recap recorded for its end, across a clock change", () => {
  const r = acrossFallBack("2026-10-25T01:00:00+00:00");
  for (const shape of ["portrait", "wide"] as const) {
    const lines = settled(r, shape);
    expect([shape, lines.includes("01:00"), lines.includes("02:00"), lines.some((x) => x.startsWith("25 October, 00:30 to 01:00, in "))]).toEqual([shape, true, false, true]);
  }
});

test("while you were out: a recap from before the recorded end keeps the start's clock plus the run's length", () => {
  const r = acrossFallBack();
  for (const shape of ["portrait", "wide"] as const) {
    const lines = settled(r, shape);
    expect([shape, lines.includes("02:00"), lines.some((x) => x.startsWith("25 October, 00:30 to 02:00, in "))]).toEqual([shape, true, true]);
  }
});

test("while you were out: a run that ends two calendar days after it starts names both days, across spring-forward", () => {
  // 23:30 GMT on 28 March 2026, 23 h 30 min: the clocks go forward on the 29th, so it ends at 00:00 BST on the 30th.
  const r = structuredClone(sampleRecap()) as any;
  r.agentWork.longestRun = { ...r.agentWork.longestRun, minutes: 1410, minutesAlone: 0, startedAt: "2026-03-28T23:30:00+00:00", endedAt: "2026-03-30T00:00:00+01:00" };
  r.agentWork.medianRunMinutes = 0;
  for (const shape of ["portrait", "wide"] as const) {
    const lines = settled(r, shape);
    expect([shape, lines.some((x) => x.startsWith("28 March, 23:30 to 30 March, 00:00, in "))]).toEqual([shape, true]);
  }
});
