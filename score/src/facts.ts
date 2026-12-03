import type { Recap } from "../../schema/recap.ts";
import { yearOf } from "../../share-link/shared/year.mjs";
import { hash } from "./math.ts";

/** The numbers the score reads from a recap, each defaulted, so a sparse or odd recap still plays. */
export interface Facts {
  seed: number;
  archetype: string;
  prompts: number;
  promptsByDay: number[];
  agentMinutes: number;
  aloneMinutes: number;
  overnightMinutes: number;
  workByDay: { minutes: number; alone: number }[];
  weekdayPrompts: number[];
  weekdayAlone: number[];
  /** Local hour of the latest prompt between 00:00 and 05:00, if any. */
  latestNightHour: number | null;
  longestRunMinutes: number;
  toolKinds: string[];
  /** Interruptions on each day. The rules' correction count is never read: it finds a small share of corrections. */
  trustByDay: number[];
  interruptions: number;
  peak: number;
  /** Start of each session working at the peak moment, in minutes from the peak day's midnight, earliest first. */
  atPeak: number[];
  peakDaySessions: number;
  moons: number;
  deepest: number;
  /** Sessions in the deepest chain of parent links among the peak day's sessions drawn, 0 with none: the fleet lights it. */
  dayChain: number;
  /** Agents' share of user-role messages, lower and upper bound. */
  voices: { lo: number; hi: number };
  projectSessions: number[];
  /** Projects in all, the five the story draws as worlds and the rest. */
  projects: number;
  commits: number;
  pullRequests: number;
  testRuns: number;
  filesEdited: number;
  /** Bodies for the constellation: top-level sessions on the peak day, or busy days when that is under 6. */
  bodies: number;
  /** Agent hours for every hour the person was there, per month the year scene draws, oldest first. */
  yearRatios: number[];
  /** Months the year scene raises a tower for, 0 when it is skipped. */
  yearMonths: number;
  /** Model generations the year scene marks, at most 6. */
  generations: number;
}

const n = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);

function rows(v: unknown): number[] {
  const out = [0, 0, 0, 0, 0, 0, 0];
  arr<unknown>(v)
    .slice(0, 7)
    .forEach((row, w) => (out[w] = sum(arr<unknown>(row).map((x) => n(x)))));
  return out;
}

/** Minutes from midnight of `day` to a local date-time, read from the string itself. */
function minutesFrom(day: string, at: unknown): number | null {
  if (typeof at !== "string" || at.length < 16) return null;
  const d0 = Date.parse(day.slice(0, 10));
  const d1 = Date.parse(at.slice(0, 10));
  const hh = Number(at.slice(11, 13));
  const mm = Number(at.slice(14, 16));
  if (!Number.isFinite(d0) || !Number.isFinite(d1) || !Number.isFinite(hh) || !Number.isFinite(mm)) return null;
  return Math.round((d1 - d0) / 60000) + hh * 60 + mm;
}

/** The deepest chain of parent links among the first 500 sessions, as story/src/fleet.ts draws it: 0 with no link. */
function chainOf(sessions: { id?: unknown; parent?: unknown }[]): number {
  const list = sessions.slice(0, 500);
  const parent = list.map((x) => (typeof x?.parent === "number" && x.parent >= 0 && x.parent < list.length && x.parent !== x.id ? x.parent : -1));
  let best = 0;
  for (let k = 0; k < list.length; k++) {
    let depth = 1;
    for (let j = k; parent[j] >= 0 && depth <= list.length; j = parent[j]) depth++;
    if (depth <= list.length) best = Math.max(best, depth);
  }
  return best > 1 ? best : 0;
}

export function facts(recap: Recap): Facts {
  const r = (recap ?? {}) as Partial<Recap>;
  const totals = r.totals ?? ({} as Recap["totals"]);
  const rhythm = r.rhythm ?? ({} as Recap["rhythm"]);
  const work = r.agentWork ?? ({} as Recap["agentWork"]);
  const trust = r.trust ?? ({} as Recap["trust"]);
  const fleet = r.fleet ?? ({} as Recap["fleet"]);
  const voices = r.voices ?? ({} as Recap["voices"]);
  const shipping = r.shipping ?? ({} as Recap["shipping"]);
  /** The months and generations the story's year scene draws (share-link/shared/year.mjs). */
  const year = yearOf(r);

  const promptsByDay = arr<{ prompts?: number }>(rhythm.promptsByDay).map((d) => n(d?.prompts));
  const workByDay = arr<{ minutes?: number; minutesAlone?: number }>(work.byDay).map((d) => ({ minutes: n(d?.minutes), alone: n(d?.minutesAlone) }));
  const trustByDay = arr<number>(trust.interruptions?.byDay).map((x) => n(x));

  const peakDay = fleet.peakDay ?? ({ date: "", sessions: [] } as Recap["fleet"]["peakDay"]);
  const sessions = arr<Recap["fleet"]["peakDay"]["sessions"][number]>(peakDay.sessions);
  const day = typeof peakDay.date === "string" ? peakDay.date : "";
  const peakAt = minutesFrom(day, fleet.peakParallel?.at);
  const spans = sessions
    .map((s) => ({ s: minutesFrom(day, s?.start), e: minutesFrom(day, s?.end) }))
    .filter((x): x is { s: number; e: number } => x.s !== null && x.e !== null);
  const atPeak = (peakAt === null ? spans : spans.filter((x) => x.s <= peakAt && x.e >= peakAt)).map((x) => x.s).sort((a, b) => a - b);
  const moons = sessions.filter((s) => s?.kind === "subagent" || s?.startedBy === "agent").length;
  const roots = sessions.length - moons;
  const busyDays = promptsByDay.filter((p) => p > 0).length;

  const person = n(voices.person);
  const agent = n(voices.agent);
  const uncertain = n(voices.uncertain);
  const all = person + agent + uncertain;

  const night = rhythm.latestNight?.at;
  const hour = typeof night === "string" ? Number(night.slice(11, 13)) : NaN;
  const archetype = typeof r.archetype?.id === "string" ? r.archetype.id : "";

  const f: Omit<Facts, "seed"> = {
    archetype,
    prompts: n(totals.prompts),
    promptsByDay,
    agentMinutes: n(work.minutes),
    aloneMinutes: n(work.minutesAlone),
    overnightMinutes: n(work.minutesAloneOvernight),
    workByDay,
    weekdayPrompts: rows(rhythm.promptsByWeekdayHour),
    weekdayAlone: rows(work.aloneByWeekdayHour),
    latestNightHour: Number.isFinite(hour) && hour >= 0 && hour < 6 ? hour : null,
    longestRunMinutes: n(work.longestRun?.minutes),
    toolKinds: arr<unknown>(work.longestRun?.toolKinds).filter((k): k is string => typeof k === "string"),
    trustByDay,
    interruptions: n(trust.interruptions?.count),
    peak: n(fleet.peakParallel?.sessions),
    atPeak,
    peakDaySessions: sessions.length,
    moons,
    deepest: Math.max(1, n(fleet.deepestDelegation, 1)),
    dayChain: chainOf(sessions),
    voices: all > 0 ? { lo: agent / all, hi: (agent + uncertain) / all } : { lo: 0, hi: 0 },
    projectSessions: arr<{ sessions?: number }>(r.projects)
      .map((p) => n(p?.sessions))
      .sort((a, b) => b - a),
    projects: Math.max(n(totals.projects), arr(r.projects).length),
    commits: n(shipping.commitsByAgents),
    pullRequests: n(shipping.pullRequestsOpened),
    testRuns: n(shipping.testRuns),
    filesEdited: n(shipping.filesEdited),
    bodies: roots >= 6 ? roots : Math.max(roots, Math.min(12, busyDays)),
    yearRatios: year ? year.months.filter((m) => m.ratio !== null).map((m) => m.ratio!) : [],
    yearMonths: year ? year.months.length : 0,
    generations: year ? year.generations.length : 0,
  };
  const seed = hash([
    f.archetype,
    f.prompts,
    n(totals.sessions),
    n(totals.subagentSessions),
    n(totals.agentStartedSessions),
    n(totals.toolCalls),
    f.agentMinutes,
    f.aloneMinutes,
    f.peak,
    day,
    r.period?.from ?? "",
    r.period?.to ?? "",
    f.deepest,
    f.interruptions,
  ]);
  return { seed, ...f };
}
