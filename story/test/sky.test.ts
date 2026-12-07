import { expect, test } from "bun:test";
import { sampleRecap } from "../../fixtures/gen";
import { planStory } from "../src/scenes";
import { contextOf } from "../src/story";
import { contradictions } from "../../share-link/shared/claims.mjs";
import { drawn } from "./drawn";

const said = (r: unknown, id: string, shape: "portrait" | "wide") => {
  const b = planStory(contextOf(r as never), shape).find((x) => x.id === id)!;
  return drawn(r, id, b.ms - 1, { shape }).filter((x) => x.a > 0.05).map((x) => x.s);
};

test("your sky: a period across New Year is named by its own years, never as prompts sent this year", () => {
  const r = structuredClone(sampleRecap()) as any;
  r.period = { from: "2025-12-31", to: "2026-01-01", firstActivity: "2025-12-31", lastActivity: "2026-01-01" };
  r.totals.prompts = 2;
  r.rhythm.promptsByDay = [{ date: "2025-12-31", prompts: 1 }, { date: "2026-01-01", prompts: 1 }];
  r.agentWork.byDay = [{ minutes: 0, minutesAlone: 0 }, { minutes: 0, minutesAlone: 0 }];
  for (const shape of ["portrait", "wide"] as const) {
    expect([shape, said(r, "title", shape).includes("2025–2026")]).toEqual([shape, true]);
    const spark = said(r, "spark", shape).join(" ");
    expect([shape, spark.includes("this year"), spark.includes("prompts you sent from 2025 to 2026.")]).toEqual([shape, false, true]);
  }
  const within = sampleRecap();
  expect(said(within, "spark", "portrait")).toContain("prompts you sent this year.");
});

/** One prompt on one day, its session's transcript still on disk, and no work long enough to measure. */
function keptButBrief() {
  const r = structuredClone(sampleRecap()) as any;
  const day = "2026-11-23";
  r.period = { from: day, to: day, firstActivity: day, lastActivity: day };
  r.totals = { ...r.totals, prompts: 1, sessions: 1, subagentSessions: 0, agentStartedSessions: 0 };
  r.rhythm.promptsByDay = [{ date: day, prompts: 1 }];
  r.agentWork = { ...r.agentWork, minutes: 0, minutesAlone: 0, minutesAloneOvernight: 0, minutesSummed: 0, byDay: [{ minutes: 0, minutesAlone: 0 }] };
  r.coverage = { promptsFrom: day, agentWorkFrom: day, partial: false, promptsWithoutSession: 0 };
  r.sources = [{ id: "claude-code", homes: 1, sessions: 1, promptsFrom: day, sessionsFrom: day, lastActivity: day }];
  return r;
}

test("your sky: records are gone only when they expired, by the clip's rule; a kept session that measured no work says so, and the claims agree", () => {
  const r = keptButBrief();
  for (const shape of ["portrait", "wide"] as const) {
    const lines = said(r, "spark", shape);
    expect([shape, lines.includes("No agent work was measured."), lines.some((x) => /records (.* )?are gone/.test(x))]).toEqual([shape, true, false]);
    expect([shape, contradictions(lines, r)]).toEqual([shape, []]);
  }
  expect(contradictions(["Their records are gone."], r)).toEqual(['records: "Their records are gone." says gone; "the recap: 1 retained session" says present']);
  const noSessionButCovered = { ...r, totals: { ...r.totals, sessions: 0 } };
  expect(said(noSessionButCovered, "spark", "portrait")).toContain("No agent work was measured.");
  const expired = { ...noSessionButCovered, coverage: { ...r.coverage, partial: true, promptsWithoutSession: 1 } };
  expect(said(expired, "spark", "portrait")).toContain("Their records are gone.");
  expect(contradictions(["Their records are gone."], expired)).toEqual([]);
});

test("your sky: one prompt is one prompt you sent, this year or across New Year", () => {
  const one = structuredClone(sampleRecap()) as any;
  one.totals.prompts = 1;
  for (const shape of ["portrait", "wide"] as const) expect([shape, said(one, "spark", shape).join(" ")]).toEqual([shape, expect.stringContaining("prompt you sent this year.")]);
  expect(said(one, "spark", "portrait")).not.toContain("prompts you sent this year.");
  const across = { ...one, period: { from: "2025-12-31", to: "2026-01-01", firstActivity: "2025-12-31", lastActivity: "2026-01-01" } };
  expect(said(across, "spark", "portrait").join(" ")).toContain("prompt you sent from 2025 to 2026.");
  expect(said(sampleRecap(), "spark", "portrait")).toContain("prompts you sent this year.");
});

test("your sky: beside a kept session that measured no work, a tool whose records all expired still says so", () => {
  const r = keptButBrief();
  const day = r.period.from;
  r.sources = [...r.sources, { id: "codex", homes: 1, sessions: 0, promptsFrom: day, lastActivity: day }];
  r.totals.prompts = 2;
  r.rhythm.promptsByDay = [{ date: day, prompts: 2 }];
  r.coverage = { ...r.coverage, partial: true, promptsWithoutSession: 1 };
  for (const shape of ["portrait", "wide"] as const) {
    const lines = said(r, "spark", shape);
    expect([shape, lines.includes("No agent work was measured."), lines.includes("Codex's records are gone.")]).toEqual([shape, true, true]);
    expect([shape, contradictions(lines, r)]).toEqual([shape, []]);
  }
});
