import { expect, test } from "bun:test";
import type { ModelGeneration as Generation, Recap, TimelineMonth } from "../../schema/recap";
import { rng } from "../src/util";
import { monthLabel, ratioText, runText, trendOf, verdict, yearOf } from "../src/year";
import { contradictions, yearFacts } from "../../share-link/shared/claims.mjs";
import { yearRecaps } from "../scripts/year-fixtures";

/** docs/SPEC.md, How your year changed: the numbers the rule is held to, written here rather than read from year.ts. */
const SPEC = { change: 1.5, minMonths: 3, maxMarks: 6 };
const pad = (v: number) => String(v).padStart(2, "0");
const daysIn = (y: number, m0: number) => new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();

/** A made-up year: random months, some too thin to measure, random coverage and a random scan day. */
function randomYear(seed: number): Recap {
  const r = rng(seed);
  const start = { y: 2025 + Math.floor(r() * 2), m: Math.floor(r() * 12) };
  const len = 1 + Math.floor(r() * 15);
  const months: TimelineMonth[] = [];
  const keys: string[] = [];
  for (let k = 0; k < len; k++) {
    const m0 = (start.m + k) % 12;
    const y = start.y + Math.floor((start.m + k) / 12);
    keys.push(`${y}-${pad(m0 + 1)}`);
    if (r() < 0.12) continue;
    const present = Math.round(r() < 0.25 ? r() * 1500 : 1200 + r() * 6000);
    const ratio = 0.8 + Math.pow(r(), 1.5) * 20;
    const all = { agentMinutes: Math.round(present * ratio), presentMinutes: present, longestRunMinutes: Math.round(10 + r() * 1200), longestRunStartedAt: `${keys[k]}-10T09:00:00+00:00`, maxParallel: 1 + Math.floor(r() * 30), activeDays: Math.floor(r() * 26) };
    months.push({ month: keys[k], all, sources: { "claude-code": all } });
  }
  const last = keys[keys.length - 1];
  const scanY = +last.slice(0, 4);
  const scanM = +last.slice(5) - 1 + (r() < 0.5 ? 1 : 0);
  const sy = scanY + Math.floor(scanM / 12);
  const sm = scanM % 12;
  const generatedAt = `${sy}-${pad(sm + 1)}-${pad(1 + Math.floor(r() * daysIn(sy, sm)))}T12:00:00+00:00`;
  const lost = r() < 0.3 ? keys[Math.floor(r() * keys.length)] + `-${pad(1 + Math.floor(r() * 28))}` : null;
  const generations: Generation[] = Array.from({ length: Math.floor(r() * 10) }, (_, k) => {
    const key = keys[Math.floor(r() * keys.length)];
    const [y, m] = [+key.slice(0, 4), +key.slice(5) - 1];
    const family = (["claude", "gpt", "gemini"] as const)[k % 3];
    const display = { claude: "Claude", gpt: "GPT", gemini: "Gemini" }[family];
    return { family, version: String(k), label: `${display} ${k}`, firstUsed: `${key}-${pad(1 + Math.floor(r() * daysIn(y, m)))}`, sessions: Math.floor(r() * 300) };
  });
  return {
    generatedAt,
    period: { from: `${keys[0]}-01`, to: generatedAt.slice(0, 10) },
    coverage: { promptsFrom: `${keys[0]}-01`, agentWorkFrom: `${keys[0]}-01`, partial: !!lost, promptsWithoutSession: 0 },
    sources: [{ id: "claude-code", homes: 1, sessions: 10, promptsFrom: `${keys[0]}-01`, sessionsFrom: lost ?? `${keys[0]}-01`, lastActivity: generatedAt.slice(0, 10) }],
    agentWork: { minutes: 5000, longestRun: { minutes: 1300 } },
    timeline: { months, generations },
  } as unknown as Recap;
}

const YEARS = Array.from({ length: 600 }, (_, k) => randomYear(0x5eed + k * 7919));

test("the generated years cover every case: shown and skipped, grew, held steady and eased off", () => {
  const ys = YEARS.map(yearOf);
  expect(ys.filter((y) => !y).length).toBeGreaterThan(50);
  for (const trend of ["grew", "steady", "eased"]) expect(ys.filter((y) => y?.trend === trend).length).toBeGreaterThan(20);
});

test("the scene never claims growth that didn't happen, and its words follow the 1.5× rule both ways", () => {
  for (const recap of YEARS) {
    const y = yearOf(recap);
    if (!y) continue;
    const a = y.first.ratio!;
    const b = y.last.ratio!;
    if (y.trend === "grew") expect(b).toBeGreaterThanOrEqual(a * SPEC.change);
    else expect(b).toBeLessThan(a * SPEC.change);
    if (y.trend === "eased") expect(a).toBeGreaterThanOrEqual(b * SPEC.change);
    if (y.trend === "steady") expect(a).toBeLessThan(b * SPEC.change);
  }
});

test("the claim checker reads the scene's months, numbers and words on every generated year", () => {
  for (const recap of YEARS) {
    const y = yearOf(recap);
    const f = yearFacts(recap);
    expect(!!f).toBe(!!y);
    if (!y || !f) continue;
    expect(f.trend).toBe(y.trend);
    expect(f.first).toMatchObject({ month: monthLabel(y, y.first), ratio: ratioText(y.first.ratio!) });
    expect(f.last).toMatchObject({ month: monthLabel(y, y.last), ratio: ratioText(y.last.ratio!) });
  }
});

test("the scene's lines pass the claim checker, and the same lines with another trend's word fail it", () => {
  const swap = { grew: ["It held steady: ", "."], steady: ["It grew from ", "."], eased: ["It grew from ", "."] } as const;
  for (const recap of YEARS) {
    const y = yearOf(recap);
    if (!y) continue;
    const lines = ["For every hour you were there,", "your agents worked", `hours in ${monthLabel(y, y.last)}.`, verdict(y), `${runText(y.first.longestRunMinutes)} in ${monthLabel(y, y.first, true)}`, `${runText(y.last.longestRunMinutes)} in ${monthLabel(y, y.last, true)}`];
    expect(contradictions(lines, recap)).toEqual([]);
    const [pre, post] = swap[y.trend];
    const wrong = `${pre}${ratioText(y.first.ratio!)} in ${monthLabel(y, y.first)}${post}`;
    expect(contradictions([...lines.slice(0, 3), wrong], recap).some((m) => m.startsWith("year:"))).toBe(true);
  }
});

test("a trend drawn for a year that has too few months fails, and so does a month's run longer than the year's longest", () => {
  const skipped = YEARS.find((r) => !yearOf(r))!;
  expect(contradictions(["It grew from 1.6 in May."], skipped)).toEqual(['year: "It grew from 1.6 in May." says grew; "the recap: fewer than 3 months qualify" says none']);
  const climbing = yearRecaps()[0].recap;
  const tooLong = { ...climbing, agentWork: { ...climbing.agentWork, longestRun: { ...climbing.agentWork.longestRun, minutes: 600 } } };
  expect(contradictions(["14.6 h in Nov"], tooLong)).toContain(`longest: "14.6 h in Nov" is longer than the year's longest run, 600 minutes`);
});

test("months: from the first that qualifies to the last finished one that does", () => {
  for (const recap of YEARS) {
    const y = yearOf(recap);
    if (!y) continue;
    const today = recap.generatedAt.slice(0, 10);
    const tl = recap.timeline.months;
    const q = y.months.filter((m) => m.qualifies);
    expect(q.length).toBeGreaterThanOrEqual(SPEC.minMonths);
    expect(y.first.qualifies && y.last.qualifies).toBe(true);
    for (const m of q) {
      const row = tl.find((x) => x.month === m.key)!.all;
      expect(row.activeDays).toBeGreaterThanOrEqual(5);
      expect(row.presentMinutes >= 1200 || (row.activeDays >= 20 && row.presentMinutes >= 480)).toBe(true);
      expect(m.key <= today.slice(0, 7)).toBe(true);
      if (m.key === today.slice(0, 7)) expect(+today.slice(8)).toBeGreaterThanOrEqual(21);
    }
  }
});

test("an expired source mid-window drops the trend when nothing is comparable, and otherwise scores only comparable sources", () => {
  let dropped = 0;
  for (const recap of YEARS) {
    const y = yearOf(recap);
    if (!y) continue;
    const late = `${y.last.key}-01`;
    const lostAll = { ...recap, coverage: { ...recap.coverage, partial: true }, sources: recap.sources.map((s) => ({ ...s, sessionsFrom: late })) } as Recap;
    expect(yearOf(lostAll)).toBeNull();
    expect(yearFacts(lostAll)).toBeNull();
    dropped++;
  }
  expect(dropped).toBeGreaterThan(100);

  // Two sources: Claude expired before 2026-08 (spiking 2026-08..2026-10), Codex stayed flat at 2.0x.
  const row = (month: string, claudeMin: number, codexMin: number, present: number): TimelineMonth => ({
    month,
    all: { agentMinutes: claudeMin + codexMin, presentMinutes: present, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 2, activeDays: 15 },
    sources: {
      ...(claudeMin > 0 ? { "claude-code": { agentMinutes: claudeMin, presentMinutes: present, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 2, activeDays: 10 } } : {}),
      codex: { agentMinutes: codexMin, presentMinutes: present, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 1, activeDays: 15 },
    },
  });
  const mixed = {
    generatedAt: "2026-11-30T10:00:00+00:00",
    period: { from: "2026-01-01", to: "2026-11-30" },
    coverage: { promptsFrom: "2026-01-01", agentWorkFrom: "2026-01-01", partial: true, promptsWithoutSession: 100 },
    sources: [
      { id: "claude-code", homes: 1, sessions: 50, promptsFrom: "2026-01-01", sessionsFrom: "2026-08-15", lastActivity: "2026-10-31" },
      { id: "codex", homes: 1, sessions: 80, promptsFrom: "2026-01-01", sessionsFrom: "2026-01-01", lastActivity: "2026-10-31" },
    ],
    agentWork: { minutes: 20000, longestRun: { minutes: 300 } },
    timeline: {
      months: [
        row("2026-05", 0, 3000, 1500),
        row("2026-06", 0, 3000, 1500),
        row("2026-09", 12000, 3000, 1500),
        row("2026-10", 12000, 3000, 1500),
      ],
      generations: [],
    },
  } as unknown as Recap;
  const ym = yearOf(mixed)!;
  expect(ym.comparableSources).toEqual(["codex"]);
  expect(ym.expiredSources).toEqual(["claude-code"]);
  expect([ym.first.ratio, ym.last.ratio]).toEqual([2, 2]);
  expect(ym.trend).toBe("steady");

  // Codex stays steady at 1200/1200 in Jan..Mar while expired Claude adds
  // 2400 disjoint present minutes in Mar. Comparable denominator must stay 1200 -> steady 1.0..1.0.
  const disjoint = {
    generatedAt: "2026-04-05T10:00:00+00:00",
    period: { from: "2026-01-01", to: "2026-04-05" },
    coverage: { promptsFrom: "2026-01-01", agentWorkFrom: "2026-01-01", partial: true, promptsWithoutSession: 50 },
    sources: [
      { id: "claude-code", homes: 1, sessions: 30, promptsFrom: "2026-01-01", sessionsFrom: "2026-03-01", lastActivity: "2026-03-31" },
      { id: "codex", homes: 1, sessions: 40, promptsFrom: "2026-01-01", sessionsFrom: "2026-01-01", lastActivity: "2026-03-31" },
    ],
    agentWork: { minutes: 4800, longestRun: { minutes: 120 } },
    timeline: {
      months: [
        { month: "2026-01", all: { agentMinutes: 1200, presentMinutes: 1200, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 1, activeDays: 10 }, sources: { codex: { agentMinutes: 1200, presentMinutes: 1200, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 1, activeDays: 10 } } },
        { month: "2026-02", all: { agentMinutes: 1200, presentMinutes: 1200, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 1, activeDays: 10 }, sources: { codex: { agentMinutes: 1200, presentMinutes: 1200, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 1, activeDays: 10 } } },
        { month: "2026-03", all: { agentMinutes: 2400, presentMinutes: 3600, longestRunMinutes: 120, longestRunStartedAt: null, maxParallel: 3, activeDays: 20 }, sources: { "claude-code": { agentMinutes: 1200, presentMinutes: 2400, longestRunMinutes: 120, longestRunStartedAt: null, maxParallel: 2, activeDays: 10 }, codex: { agentMinutes: 1200, presentMinutes: 1200, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 1, activeDays: 10 } } },
      ],
      generations: [],
    },
  } as unknown as Recap;
  const yd = yearOf(disjoint)!;
  expect([yd.first.ratio, yd.last.ratio]).toEqual([1, 1]);
  expect(yd.trend).toBe("steady");
  expect([yd.first.longestRunMinutes, yd.last.longestRunMinutes]).toEqual([60, 60]);
  expect([yd.first.maxParallel, yd.last.maxParallel]).toEqual([1, 1]);

  // expired work source + prompt-only candidate (sessions: 0) -> null.
  const promptOnly = {
    ...disjoint,
    sources: [
      { id: "claude-code", homes: 1, sessions: 30, promptsFrom: "2026-01-01", sessionsFrom: "2026-03-01", lastActivity: "2026-03-31" },
      { id: "codex", homes: 1, sessions: 0, promptsFrom: "2026-01-01", lastActivity: "2026-03-31" },
    ],
  } as unknown as Recap;
  expect(yearOf(promptOnly)).toBeNull();
  expect(ratioText(-0.0001)).toBe("0.0");

  // Exact bitmap-union `comparable` row takes precedence over summing overlapping per-source present minutes.
  const withUnion = {
    ...disjoint,
    sources: [
      { id: "claude-code", homes: 1, sessions: 30, promptsFrom: "2026-01-01", sessionsFrom: "2026-03-01", lastActivity: "2026-03-31" },
      { id: "codex", homes: 1, sessions: 40, promptsFrom: "2026-01-01", sessionsFrom: "2026-01-01", lastActivity: "2026-03-31" },
      { id: "antigravity", homes: 1, sessions: 40, promptsFrom: "2026-01-01", sessionsFrom: "2026-01-01", lastActivity: "2026-03-31" },
    ],
    timeline: {
      months: [
        {
          month: "2026-01",
          all: { agentMinutes: 2400, presentMinutes: 1200, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 2, activeDays: 10 },
          comparable: { agentMinutes: 2400, presentMinutes: 1200, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 2, activeDays: 10 },
          sources: {
            codex: { agentMinutes: 1200, presentMinutes: 1200, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 1, activeDays: 10 },
            antigravity: { agentMinutes: 1200, presentMinutes: 1200, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 1, activeDays: 10 },
          },
        },
        {
          month: "2026-02",
          all: { agentMinutes: 3600, presentMinutes: 1200, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 2, activeDays: 10 },
          comparable: { agentMinutes: 3600, presentMinutes: 1200, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 2, activeDays: 10 },
          sources: {
            codex: { agentMinutes: 1800, presentMinutes: 1200, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 1, activeDays: 10 },
            antigravity: { agentMinutes: 1800, presentMinutes: 1200, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 1, activeDays: 10 },
          },
        },
        {
          month: "2026-03",
          all: { agentMinutes: 7200, presentMinutes: 3600, longestRunMinutes: 120, longestRunStartedAt: null, maxParallel: 4, activeDays: 20 },
          comparable: { agentMinutes: 4800, presentMinutes: 1200, longestRunMinutes: 90, longestRunStartedAt: null, maxParallel: 2, activeDays: 10 },
          sources: {
            "claude-code": { agentMinutes: 2400, presentMinutes: 2400, longestRunMinutes: 120, longestRunStartedAt: null, maxParallel: 2, activeDays: 10 },
            codex: { agentMinutes: 2400, presentMinutes: 1200, longestRunMinutes: 90, longestRunStartedAt: null, maxParallel: 1, activeDays: 10 },
            antigravity: { agentMinutes: 2400, presentMinutes: 1200, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 1, activeDays: 10 },
          },
        },
      ],
      generations: [],
    },
  } as unknown as Recap;
  const yu = yearOf(withUnion)!;
  expect([yu.first.ratio, yu.last.ratio]).toEqual([2, 4]);
  expect(yu.trend).toBe("grew");
});

test("no mark sits before its first use or outside the months shown, at most 6 are chosen by sessions, and one day's marks share a place", () => {
  for (const recap of YEARS) {
    const y = yearOf(recap);
    if (!y) continue;
    const gens = recap.timeline.generations;
    const labels = y.marks.flatMap((mk) => mk.labels);
    expect(labels.length).toBeLessThanOrEqual(SPEC.maxMarks);
    expect(new Set(y.marks.map((mk) => mk.date)).size).toBe(y.marks.length);
    for (const mk of y.marks) {
      const m = y.months[mk.month];
      const day = Math.round(mk.frac * m.days) + 1;
      const placed = `${m.key}-${pad(day)}`;
      for (const label of mk.labels) {
        const g = gens.find((x) => x.label === label && x.firstUsed.slice(0, 10) === mk.date)!;
        expect(g).toBeDefined();
        expect(placed >= g.firstUsed.slice(0, 10)).toBe(true);
        expect(placed).toBe(g.firstUsed.slice(0, 10));
      }
    }
    const inWindow = gens.filter((g) => g.sessions > 0 && g.firstUsed >= `${y.first.key}-01` && g.firstUsed <= `${y.last.key}-${pad(y.last.days)}`);
    const floor = Math.min(...inWindow.map((g) => g.sessions).sort((a, b) => b - a).slice(0, SPEC.maxMarks));
    for (const g of inWindow) if (g.sessions > floor) expect(labels).toContain(g.label);
    expect(labels.length).toBe(Math.min(SPEC.maxMarks, inWindow.length));
  }
});

test("year scene ignores arbitrary generation labels and drops impossible mark dates without failing", () => {
  const climbing = yearRecaps()[0].recap;
  const poisoned: Recap = {
    ...climbing,
    timeline: {
      ...climbing.timeline,
      generations: [
        { family: "claude", version: "5", label: "POISONED SECRET LABEL", firstUsed: "2026-06-11", sessions: 200 },
        { family: "other" as any, version: "9", label: "SECRET PROVIDER", firstUsed: "2026-07-10", sessions: 300 },
        { family: "claude", version: "5.2", label: "Claude 5.2", firstUsed: "2026-05-32", sessions: 400 },
        { family: "gpt", version: "4o", label: "IGNORED RAW", firstUsed: "2026-08-12", sessions: 150 },
      ],
    },
  };
  const y = yearOf(poisoned);
  expect(y).not.toBeNull();
  const labels = y!.marks.flatMap((m) => m.labels);
  expect(labels).toEqual(["Claude 5", "GPT 4o"]);
  expect(labels.some((l) => /POISONED|SECRET|IGNORED/.test(l))).toBe(false);
});

test("each made-up year does what its case says", () => {
  for (const c of yearRecaps()) {
    const y = yearOf(c.recap);
    expect([c.name, !!y]).toEqual([c.name, c.expect.shown]);
    if (!y) continue;
    expect(y.trend).toBe(c.expect.trend!);
    expect(y.months.map((m) => m.key)).toEqual(c.expect.months!);
  }
  const crowded = yearOf(yearRecaps().find((c) => c.name === "year-crowded-marks")!.recap)!;
  expect(crowded.marks.map((mk) => [mk.date, mk.labels])).toEqual([
    ["2026-06-11", ["Claude 5"]],
    ["2026-09-05", ["GPT 6"]],
    ["2026-09-29", ["Claude 5.5", "Gemini 4", "GPT 6.1"]],
    ["2026-10-02", ["GPT 6.2"]],
  ]);
});

/** A made-up recap of months given as (YYYY-MM, agent minutes, present minutes, active days). */
const months = (rows: [string, number, number, number][], periodTo: string, generatedAt = "2026-11-30T10:00:00+00:00") =>
  ({
    generatedAt,
    period: { from: "2026-01-01", to: periodTo },
    agentWork: { minutes: 5000, longestRun: { minutes: 600 } },
    timeline: { months: rows.map(([month, agentMinutes, presentMinutes, activeDays]) => ({ month, all: { agentMinutes, presentMinutes, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 3, activeDays }, sources: {} })), generations: [] },
  }) as unknown as Recap;
const keys = (r: Recap) => yearOf(r)?.months.map((m) => m.key) ?? null;

test("the month the period ends in counts from its 21st day, whatever day the scan ran", () => {
  const rows: [string, number, number, number][] = [["2026-05", 3000, 1500, 10], ["2026-06", 4000, 1500, 10], ["2026-07", 5000, 1500, 10], ["2026-08", 9000, 1500, 10]];
  expect(keys(months(rows, "2026-08-20"))).toEqual(["2026-05", "2026-06", "2026-07"]);
  expect(keys(months(rows, "2026-08-21"))).toEqual(["2026-05", "2026-06", "2026-07", "2026-08"]);
  expect(keys(months(rows, "2026-08-10", "2026-11-30T10:00:00+00:00"))).toEqual(["2026-05", "2026-06", "2026-07"]);
  expect(keys(months(rows, "2026-08-24", "2026-08-02T10:00:00+00:00"))).toEqual(["2026-05", "2026-06", "2026-07", "2026-08"]);
});

test("a month qualifies at exactly 5 active days and 20 hours present, and not a day or a minute less", () => {
  const at = (days: number, present: number) => keys(months([["2026-05", 3000, 1500, 10], ["2026-06", 3000, present, days], ["2026-07", 3000, 1500, 10]], "2026-11-30"));
  expect(at(5, 1200)).toEqual(["2026-05", "2026-06", "2026-07"]);
  expect(at(4, 1200)).toBeNull();
  expect(at(5, 1199)).toBeNull();
});

test("the 1.5x rule reads the unrounded ratios: 1.64 to 2.41 holds steady though it is drawn 1.6 to 2.4", () => {
  const r = months([["2026-05", 1.64 * 1500, 1500, 10], ["2026-06", 3000, 1500, 10], ["2026-07", 2.41 * 1500, 1500, 10]], "2026-11-30");
  const y = yearOf(r)!;
  expect([ratioText(y.first.ratio!), ratioText(y.last.ratio!)]).toEqual(["1.6", "2.4"]);
  expect(y.trend).toBe("steady");
  expect(trendOf(1.64, 2.41)).toBe("steady");
  expect(trendOf(2, 3)).toBe("grew");
});

test("years with no agent hours in their first and last months hold steady, and the scale never divides by zero", () => {
  expect(trendOf(0, 0)).toBe("steady");
  const y = yearOf(months([["2026-05", 0, 1500, 10], ["2026-06", 0, 1500, 10], ["2026-07", 0, 1500, 10]], "2026-11-30"))!;
  expect(y.trend).toBe("steady");
  expect(Number.isFinite(y.maxRatio) && y.maxRatio > 0).toBe(true);
});

test("a month listed twice counts as its last row, and a period end that is not a date falls back to the scan's day", () => {
  const base: [string, number, number, number][] = [["2026-05", 3000, 1500, 10], ["2026-06", 3000, 1500, 10], ["2026-07", 3000, 1500, 10]];
  expect(keys(months([...base, ["2026-07", 3000, 100, 2]], "2026-11-30"))).toBeNull();
  expect(keys(months([...base.slice(0, 2), ["2026-07", 3000, 100, 2], base[2]], "2026-11-30"))).toEqual(["2026-05", "2026-06", "2026-07"]);
  expect(keys(months([...base, ["2026-08", 3000, 1500, 10]], "2026", "2026-08-10T10:00:00+00:00"))).toEqual(["2026-05", "2026-06", "2026-07"]);
  expect(keys(months([...base, ["2026-13", 3000, 1500, 10]], "2026-11-30"))).toEqual(["2026-05", "2026-06", "2026-07"]);
});

test("a month's run equal to the year's longest never reads as longer once both are rounded to the tenth", () => {
  for (const minutes of [495, 963, 1929]) {
    const r = { agentWork: { minutes: 9000, longestRun: { minutes } } };
    expect(contradictions([`${runText(minutes)} in May`], r)).toEqual([]);
    expect(contradictions([`${runText(minutes + 6)} in May`], r)).toEqual([`longest: "${runText(minutes + 6)} in May" is longer than the year's longest run, ${minutes} minutes`]);
  }
});
