import type { Recap } from "../../schema/recap";
import { allocate, rng, shuffleInPlace } from "./util";
import { clockOf, dayNumber, parseDate, shortDate, validDate } from "./format";
import type { CoverLost } from "./beats";

/** Points that stand for data; dust fills the sky so a light history still has a sky. */
export const MAX_DATA = 11000;
const DUST_TARGET = 2400;
const DUST_MIN = 600;

export const WARM = 0;
export const COOL = 1;
export const DUST = 2;

export interface Day {
  date: string;
  num: number;
  prompts: number;
  minutes: number;
  alone: number;
  warmFirst: number;
  warmPoints: number;
  coolFirst: number;
  coolPoints: number;
}

export interface Data {
  recap: Recap;
  seed: number;
  n: number;
  nWarm: number;
  nCool: number;
  nDust: number;
  /** Prompts or agent minutes per point, the same for both kinds so their proportion stays true. */
  perPoint: number;
  days: Day[];
  /** Index of the first day of agent records in `days`, or -1. */
  coolFromDay: number;
  ring: { start: number; days: number; partial: boolean };
  kind: Uint8Array;
  day: Int32Array;
  /** Rank of the point among its kind on its day. */
  dayRank: Int32Array;
  hour: Uint8Array;
  weekday: Uint8Array;
  alone: Uint8Array;
  /** 1 for an interruption, which Trust flickers red on its day. */
  red: Uint8Array;
  redOrder: Float32Array;
  nRed: number;
  lateIdx: number;
  maxWarmDay: number;
  maxCoolDay: number;
  /**
   * `lost`: each tool that lost records: the day its session records start, after its prompts do, or null when none are left.
   * `none`: no agent work to show. `gone`: with none, the records show it expired (render-native's clip, `no_records`): no
   * session on record, coverage partial, and every prompt without its session. Otherwise no work was measured.
   */
  coverage: { partial: boolean; from: string; label: string; lost: CoverLost[]; none: boolean; gone: boolean; multiMachine: boolean };
  r0: Float32Array;
  r1: Float32Array;
  r2: Float32Array;
  r3: Float32Array;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0);
/** A year with no agent work whose records expired, by render-native's clip rule (`no_records` in clip.rs). */
const recordsExpired = (R: Recap) => {
  const prompts = num(R.totals?.prompts);
  return num(R.agentWork?.minutes) <= 0 && num(R.totals?.sessions) === 0 && !!R.coverage?.partial && prompts > 0 && num(R.coverage?.promptsWithoutSession) === prompts;
};
const validGrid = (g: unknown): g is number[][] => Array.isArray(g) && g.length === 7 && g.every((r) => Array.isArray(r) && r.length === 24);

/**
 * Seeds every random choice from render-native's SAFE tuple (render-native/src/recap.rs `seed`): the same fields in the
 * same order, FNV-1a over 64 bits with a 0x1f after each, folded to 32. So a field the schema gains, the time of the
 * scan or hidden personal text never moves a star.
 */
export function seedOf(R: Recap): number {
  const h = seed64(R);
  return Number((h ^ (h >> 32n)) & 0xffffffffn);
}

/** render-native's own 64-bit seed for the recap, before the story folds it. */
export function seed64(R: Recap): bigint {
  let h = 0xcbf29ce484222325n;
  const add = (v: unknown) => {
    for (const b of [...new TextEncoder().encode(String(v ?? "")), 0x1f]) h = ((h ^ BigInt(b)) * 0x100000001b3n) & 0xffffffffffffffffn;
  };
  const whole = (v: unknown) => add(typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.trunc(v)) : 0);
  add(R.period?.from);
  add(R.period?.to);
  whole(R.totals?.prompts);
  whole(R.totals?.sessions);
  whole(R.agentWork?.minutes);
  whole(R.agentWork?.minutesAlone);
  whole(R.fleet?.peakParallel?.sessions);
  add(R.fleet?.peakParallel?.at);
  add(R.fleet?.peakDay?.date);
  for (const s of Array.isArray(R.fleet?.peakDay?.sessions) ? R.fleet.peakDay.sessions : []) {
    add(s?.start);
    add(s?.end);
  }
  add(R.archetype?.id);
  return h;
}

/** Monday is 0; day number 0 (1970-01-01) was a Thursday. */
export function weekdayOf(dn: number): number {
  return (((dn + 3) % 7) + 7) % 7;
}

export function derive(recap: Recap): Data {
  const seed = seedOf(recap);
  const rand = rng(seed);
  const R = recap;
  const pbd = Array.isArray(R.rhythm?.promptsByDay) ? R.rhythm.promptsByDay.filter((d) => d && d.date) : [];
  const awd = Array.isArray(R.agentWork?.byDay) ? R.agentWork.byDay : [];
  let rows = pbd.map((d, k) => ({ date: d.date, prompts: num(d.prompts), minutes: num(awd[k]?.minutes), alone: Math.min(num(awd[k]?.minutes), num(awd[k]?.minutesAlone)) }));
  if (!rows.length) rows = [{ date: R.period?.lastActivity || R.period?.to || "2026-01-01", prompts: num(R.totals?.prompts), minutes: num(R.agentWork?.minutes), alone: num(R.agentWork?.minutesAlone) }];

  const prompts = rows.reduce((a, d) => a + d.prompts, 0);
  const minutes = rows.reduce((a, d) => a + d.minutes, 0);
  const total = prompts + minutes;
  const perPoint = total > MAX_DATA ? total / MAX_DATA : 1;
  let nWarm = Math.round(prompts / perPoint);
  let nCool = Math.round(minutes / perPoint);
  if (prompts > 0) nWarm = Math.max(1, nWarm);
  if (minutes > 0) nCool = Math.max(1, nCool);
  const nData = nWarm + nCool;
  const nDust = Math.max(DUST_MIN, DUST_TARGET - nData);
  const n = nData + nDust;

  const warmPer = allocate(rows.map((d) => d.prompts), nWarm);
  const coolPer = allocate(rows.map((d) => d.minutes), nCool);
  const days: Day[] = [];
  let wc = 0;
  let cc = nWarm;
  rows.forEach((d, k) => {
    days.push({ date: d.date, num: dayNumber(d.date), prompts: d.prompts, minutes: d.minutes, alone: d.alone, warmFirst: wc, warmPoints: warmPer[k], coolFirst: cc, coolPoints: coolPer[k] });
    wc += warmPer[k];
    cc += coolPer[k];
  });

  const kind = new Uint8Array(n);
  const day = new Int32Array(n).fill(-1);
  const dayRank = new Int32Array(n);
  const alone = new Uint8Array(n);
  days.forEach((d, di) => {
    for (let k = 0; k < d.warmPoints; k++) {
      kind[d.warmFirst + k] = WARM;
      day[d.warmFirst + k] = di;
      dayRank[d.warmFirst + k] = k;
    }
    const aloneN = d.minutes > 0 ? Math.round((d.coolPoints * d.alone) / d.minutes) : 0;
    for (let k = 0; k < d.coolPoints; k++) {
      const i = d.coolFirst + k;
      kind[i] = COOL;
      day[i] = di;
      dayRank[i] = k;
      alone[i] = k < aloneN ? 1 : 0;
    }
  });
  for (let i = nData; i < n; i++) kind[i] = DUST;

  const r0 = new Float32Array(n);
  const r1 = new Float32Array(n);
  const r2 = new Float32Array(n);
  const r3 = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    r0[i] = rand();
    r1[i] = rand();
    r2[i] = rand();
    r3[i] = rand();
  }

  const weekday = new Uint8Array(n);
  for (let i = 0; i < nData; i++) weekday[i] = weekdayOf(days[day[i]].num);
  const hour = new Uint8Array(n);
  const pg = validGrid(R.rhythm?.promptsByWeekdayHour) ? R.rhythm.promptsByWeekdayHour : null;
  const ag = validGrid(R.agentWork?.aloneByWeekdayHour) ? R.agentWork.aloneByWeekdayHour : null;
  const flatRow = (g: number[][] | null) => Array.from({ length: 24 }, (_, h) => (g ? g.reduce((a, row) => a + num(row[h]), 0) : 0));
  const pAll = flatRow(pg);
  const aAll = flatRow(ag);
  const dayRow = Array.from({ length: 24 }, (_, h) => (h >= 9 && h <= 18 ? 1 : 0));
  const pick = (row: number[], fallback: number[]) => (row.some((v) => v > 0) ? row : fallback.some((v) => v > 0) ? fallback : dayRow);
  const assign = (idx: number[], row: number[]) => {
    if (!idx.length) return;
    const counts = allocate(row.map(num), idx.length);
    const labels: number[] = [];
    counts.forEach((c, h) => {
      for (let j = 0; j < c; j++) labels.push(h);
    });
    shuffleInPlace(labels, rand);
    idx.forEach((i, j) => (hour[i] = labels[j] ?? 12));
  };
  for (let w = 0; w < 7; w++) {
    const warmIdx: number[] = [];
    const aloneIdx: number[] = [];
    const withIdx: number[] = [];
    for (let i = 0; i < nData; i++) {
      if (weekday[i] !== w) continue;
      if (kind[i] === WARM) warmIdx.push(i);
      else if (alone[i]) aloneIdx.push(i);
      else withIdx.push(i);
    }
    assign(warmIdx, pick(pg ? pg[w].map(num) : [], pAll));
    assign(aloneIdx, pick(ag ? ag[w].map(num) : [], aAll));
    assign(withIdx, pick(pg ? pg[w].map(num) : [], pAll));
  }
  for (let i = nData; i < n; i++) hour[i] = Math.floor(r0[i] * 24);

  let lateIdx = -1;
  const lateAt = R.rhythm?.latestNight?.at;
  if (lateAt && nWarm > 0) {
    const lh = Math.min(23, Math.max(0, clockOf(lateAt).h | 0));
    const ldn = dayNumber(lateAt);
    let best = -1;
    let bestD = Infinity;
    days.forEach((d) => {
      if (d.warmPoints > 0 && Math.abs(d.num - ldn) < bestD) {
        bestD = Math.abs(d.num - ldn);
        best = d.warmFirst + d.warmPoints - 1;
      }
    });
    if (best >= 0) {
      hour[best] = lh;
      lateIdx = best;
    }
  }

  const red = new Uint8Array(n);
  const redOrder = new Float32Array(n);
  let nRed = 0;
  {
    const intr = Array.isArray(R.trust?.interruptions?.byDay) ? R.trust.interruptions.byDay : [];
    const iTotal = num(R.trust?.interruptions?.count);
    const iPts = allocate(days.map((_, k) => num(intr[k])), iTotal > 0 ? Math.max(1, Math.round(iTotal / perPoint)) : 0);
    /** A day whose interruptions outnumber its own points, as on a day with no prompt or work, borrows dust from the back of the sky: the last two stay for the sky's spark and the clock's reserve. */
    let spare = n - 3;
    days.forEach((d, k) => {
      let wantI = iPts[k];
      for (let j = d.coolPoints - 1; j >= 0 && wantI > 0; j--) {
        const i = d.coolFirst + j;
        if (!alone[i] && !red[i]) {
          red[i] = 1;
          wantI--;
        }
      }
      for (let j = d.warmPoints - 1; j >= 0 && wantI > 0; j--) {
        const i = d.warmFirst + j;
        if (!red[i]) {
          red[i] = 1;
          wantI--;
        }
      }
      for (; wantI > 0 && spare >= nData; wantI--, spare--) {
        red[spare] = 1;
        day[spare] = k;
      }
    });
    const ids: number[] = [];
    for (let i = 0; i < n; i++) if (red[i]) ids.push(i);
    ids.sort((a, b) => days[day[a]].num - days[day[b]].num || a - b);
    ids.forEach((i, k) => (redOrder[i] = (k + r1[i] * 0.8) / Math.max(1, ids.length)));
    nRed = ids.length;
  }

  const first = days.findIndex((d) => d.prompts > 0 || d.minutes > 0);
  let lastIdx = -1;
  days.forEach((d, k) => (d.prompts > 0 || d.minutes > 0 ? (lastIdx = k) : 0));
  const a0 = days[Math.max(0, first)].num;
  const a1 = days[Math.max(0, lastIdx)].num;
  const pf = parseDate(R.period?.from || days[0].date);
  const pt = parseDate(R.period?.to || days[days.length - 1].date);
  let ringStart = dayNumber(R.period?.from || days[0].date);
  let ringDays = Math.max(1, dayNumber(R.period?.to || days[days.length - 1].date) - ringStart + 1);
  if (pf.y === pt.y) {
    ringStart = dayNumber(`${pf.y}-01-01`);
    ringDays = dayNumber(`${pf.y + 1}-01-01`) - ringStart;
  }
  let ringPartial = false;
  const span = a1 - a0 + 1;
  if (span < ringDays * 0.6) {
    const margin = Math.max(2, Math.round(span * 0.06));
    const end = Math.min(ringStart + ringDays - 1, a1 + margin);
    ringStart = Math.max(ringStart, a0 - margin);
    ringDays = Math.max(7, end - ringStart + 1);
    ringPartial = true;
  }

  const coolFromDay = days.findIndex((d) => d.minutes > 0);
  const cov = R.coverage;
  const rawCovFrom = cov?.agentWorkFrom;
  const covFrom =
    typeof rawCovFrom === "string" && rawCovFrom.length > 0
      ? validDate(rawCovFrom)
        ? rawCovFrom
        : ""
      : coolFromDay >= 0 && validDate(days[coolFromDay].date)
        ? days[coolFromDay].date
        : validDate(R.period?.to)
          ? R.period.to
          : validDate(days[days.length - 1].date)
            ? days[days.length - 1].date
            : "";
  const covLabel = covFrom ? `agent work since ${shortDate(covFrom)}` : "";
  const gone = recordsExpired(R);
  /**
   * Where each tool's agent work starts. Engine hook (real-data audit, 4 December): a per-tool `agentWorkFrom`, once
   * `sources[]` records one, is the start the coverage note names; until then, the day its session records start.
   */
  const workFrom = (s: { sessionsFrom?: string; agentWorkFrom?: unknown }) => (validDate(s.agentWorkFrom) ? s.agentWorkFrom : s.sessionsFrom);
  // A tool is noted when its records start late, are all gone, or (merged recaps) are gone on some machine only.
  const late = (s: (typeof R.sources)[number]) => num(s.sessions) === 0 || (validDate(workFrom(s)) && workFrom(s)! > s.promptsFrom);
  const goneSomewhere = (s: (typeof R.sources)[number]) => num(s.sessions) > 0 && validDate(workFrom(s)) && Number.isInteger(s.machinesWithoutRecords) && s.machinesWithoutRecords! > 0;
  const lost = (Array.isArray(R.sources) ? R.sources : [])
    .filter((s) => !!s?.promptsFrom && validDate(s.promptsFrom) && (late(s) || goneSomewhere(s)))
    .map((s): CoverLost => ({
      id: String(s.id),
      from: num(s.sessions) === 0 ? null : workFrom(s)!,
      late: late(s),
      ...(Number.isInteger(s.machinesWithRecords) ? { withRecords: s.machinesWithRecords } : {}),
      ...(Number.isInteger(s.machinesWithoutRecords) ? { withoutRecords: s.machinesWithoutRecords } : {}),
    }));

  const machines = R.engine?.machines;
  const multiMachine = typeof machines === "number" && Number.isInteger(machines) && machines > 1;
  return {
    recap,
    seed,
    n,
    nWarm,
    nCool,
    nDust,
    perPoint,
    days,
    coolFromDay,
    ring: { start: ringStart, days: ringDays, partial: ringPartial },
    kind,
    day,
    dayRank,
    hour,
    weekday,
    alone,
    red,
    redOrder,
    nRed,
    lateIdx,
    maxWarmDay: Math.max(1, ...days.map((d) => d.warmPoints)),
    maxCoolDay: Math.max(1, ...days.map((d) => d.coolPoints)),
    coverage: { partial: !!cov?.partial, from: covFrom, label: covLabel, lost, none: minutes <= 0, gone, multiMachine },
    r0,
    r1,
    r2,
    r3,
  };
}
