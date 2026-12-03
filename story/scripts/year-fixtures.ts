import { generate } from "../../fixtures/gen";
import type { ModelGeneration as Generation, Recap, Timeline, TimelineMonth } from "../../schema/recap";

/**
 * Made-up years for "How your year changed", on generated recaps with full coverage. The climbing year's numbers have
 * the shape of a heavy year (ratio and longest run by month); nothing here comes from a real history.
 */
type Month = { month: string; ratio: number; run: number; parallel: number; days?: number; presentH?: number };

const CLIMB: Month[] = [
  { month: "2026-05", ratio: 1.6, run: 1.8, parallel: 3 },
  { month: "2026-06", ratio: 4.2, run: 8.5, parallel: 5 },
  { month: "2026-07", ratio: 2.9, run: 10.4, parallel: 6 },
  { month: "2026-08", ratio: 4.6, run: 9.7, parallel: 8 },
  { month: "2026-09", ratio: 8.5, run: 6.2, parallel: 12 },
  { month: "2026-10", ratio: 10.0, run: 18.7, parallel: 15 },
  { month: "2026-11", ratio: 12.2, run: 14.6, parallel: 21 },
];
/** Months too thin to measure: under 5 active days or 20 hours present. */
const THIN: Month[] = [
  { month: "2026-02", ratio: 3, run: 0.5, parallel: 2, days: 3, presentH: 6 },
  { month: "2026-03", ratio: 2, run: 0.8, parallel: 2, days: 6, presentH: 12 },
  { month: "2026-04", ratio: 2.5, run: 1.1, parallel: 2, days: 4, presentH: 30 },
];
const CLIMB_GENERATIONS: Generation[] = [
  { family: "claude", version: "5", label: "Claude 5", firstUsed: "2026-06-11", sessions: 140 },
  { family: "gpt", version: "5.6", label: "GPT 5.6", firstUsed: "2026-07-16", sessions: 60 },
  { family: "gpt", version: "6", label: "GPT 6", firstUsed: "2026-09-05", sessions: 90 },
  { family: "claude", version: "5.1", label: "Claude 5.1", firstUsed: "2026-09-11", sessions: 30 },
  { family: "claude", version: "5.5", label: "Claude 5.5", firstUsed: "2026-09-29", sessions: 220 },
  { family: "gpt", version: "6.1", label: "GPT 6.1", firstUsed: "2026-09-29", sessions: 110 },
  { family: "claude", version: "5.2", label: "Claude 5.2", firstUsed: "2026-11-10", sessions: 12 },
];

const row = (m: Month): TimelineMonth => {
  const present = Math.round((m.presentH ?? 70) * 60);
  const all = { agentMinutes: Math.round(present * m.ratio), presentMinutes: present, longestRunMinutes: Math.round(m.run * 60), longestRunStartedAt: `${m.month}-14T09:30:00+00:00`, maxParallel: m.parallel, activeDays: m.days ?? 18 };
  return { month: m.month, all, sources: { "claude-code": all } };
};

function yearRecap(seed: number, months: Month[], generations: Generation[], over: { generatedAt?: string } = {}): Recap {
  const base = generate(seed, { sources: [{ id: "claude-code", share: 0.7, keep: "all" }, { id: "codex", share: 0.3, keep: "all" }], runMinutes: Math.max(240, ...months.map((m) => Math.round(m.run * 60))), peak: Math.max(2, ...months.map((m) => m.parallel)) });
  const timeline: Timeline = { months: months.map(row), generations };
  return { ...base, ...(over.generatedAt ? { generatedAt: over.generatedAt, period: { ...base.period, to: over.generatedAt.slice(0, 10) } } : {}), timeline };
}

const scale = (ms: Month[], ratios: number[]) => ms.map((m, k) => ({ ...m, ratio: ratios[k] }));

/** Each case says what the scene must do with it. */
export function yearRecaps(): { name: string; recap: Recap; expect: { shown: boolean; trend?: "grew" | "steady" | "eased"; months?: string[] } }[] {
  const nov = ["2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"];
  return [
    { name: "year-climbing", recap: yearRecap(0x1e01, [...THIN, ...CLIMB], CLIMB_GENERATIONS), expect: { shown: true, trend: "grew", months: nov } },
    { name: "year-steady", recap: yearRecap(0x1e02, [...THIN, ...scale(CLIMB, [4.1, 4.4, 3.8, 4.5, 4.0, 4.3, 4.1])], CLIMB_GENERATIONS.slice(0, 3)), expect: { shown: true, trend: "steady", months: nov } },
    { name: "year-falling", recap: yearRecap(0x1e03, scale(CLIMB, [9.6, 8.2, 7.1, 6.4, 5.0, 4.4, 3.9]), CLIMB_GENERATIONS.slice(2, 5)), expect: { shown: true, trend: "eased", months: nov } },
    { name: "year-too-few", recap: yearRecap(0x1e04, [...THIN, ...CLIMB.slice(5)], CLIMB_GENERATIONS), expect: { shown: false } },
    {
      name: "year-december",
      recap: yearRecap(0x1e05, [...CLIMB, { month: "2026-12", ratio: 30, run: 20, parallel: 30, days: 6, presentH: 24 }], [...CLIMB_GENERATIONS, { family: "claude", version: "6", label: "Claude 6", firstUsed: "2026-12-03", sessions: 900 }], { generatedAt: "2026-12-08T10:00:00+00:00" }),
      expect: { shown: true, trend: "grew", months: nov },
    },
    {
      name: "year-crowded-marks",
      recap: yearRecap(0x1e06, CLIMB, [
        ...CLIMB_GENERATIONS,
        { family: "gemini", version: "4", label: "Gemini 4", firstUsed: "2026-09-29", sessions: 80 },
        { family: "gpt", version: "6.2", label: "GPT 6.2", firstUsed: "2026-10-02", sessions: 70 },
        { family: "claude", version: "4.6", label: "Claude 4.6", firstUsed: "2026-03-02", sessions: 500 },
        { family: "gemini", version: "4.5", label: "Gemini 4.5", firstUsed: "2026-10-01", sessions: 40 },
      ]),
      expect: { shown: true, trend: "grew", months: nov },
    },
    {
      name: "year-thin-middle",
      recap: yearRecap(0x1e07, CLIMB.map((m) => (m.month === "2026-08" ? { ...m, days: 3 } : m)), CLIMB_GENERATIONS.slice(0, 3)),
      expect: { shown: true, trend: "grew", months: nov },
    },
    {
      name: "year-twenty-months",
      recap: yearRecap(0x1e08, TWENTY, CLIMB_GENERATIONS),
      expect: { shown: true, trend: "grew", months: TWENTY.map((m) => m.month) },
    },
    {
      name: "year-six-marks-one-month",
      recap: yearRecap(
        0x1e09,
        CLIMB,
        ["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-09", "2026-10-20", "2026-10-29"].map((firstUsed, k) => ({ family: (["claude", "gpt", "gemini"] as const)[k % 3], version: `${6 + k}.${k}`, label: `${["Claude", "GPT", "Gemini"][k % 3]} ${6 + k}.${k}`, firstUsed, sessions: 300 - k * 20 })),
      ),
      expect: { shown: true, trend: "grew", months: nov },
    },
  ];
}

/** Twenty months, April 2025 to November 2026, climbing: an axis too long to name every month. */
const TWENTY: Month[] = Array.from({ length: 20 }, (_, k) => {
  const n = 2025 * 12 + 3 + k;
  return { month: `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`, ratio: 1.5 + k * 0.6, run: 2 + (k % 7) * 1.5, parallel: 2 + k };
});
