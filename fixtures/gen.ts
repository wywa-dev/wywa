import type { ArchetypeId, FleetSession, ModelGeneration, PromptChapter, Recap, RunDetail, SourceId, Timeline, TimelineMonth, TimelineRow, ToolUse, UnattendedStretch } from "../schema/recap";
import { pick as pickArchetype } from "./archetype";

/** Seeded synthetic v1 recaps, from believable to the edges the engine can write. Nothing here comes from real history. */

export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DAY = 86400000;
/** `Recap.projects` holds at most this many, the most alone minutes first. */
const MAX_PROJECTS = 12;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => iso(Date.parse(d) + n * DAY);
const weekday = (d: string) => (new Date(d).getUTCDay() + 6) % 7;
const pad = (n: number) => String(n).padStart(2, "0");

function split(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!sum || total <= 0) return weights.map(() => 0);
  const exact = weights.map((w) => (w / sum) * total);
  const out = exact.map(Math.floor);
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = exact.map((e, k) => ({ k, f: e - Math.floor(e) })).sort((a, b) => b.f - a.f);
  for (let j = 0; left > 0; j = (j + 1) % order.length, left--) out[order[j].k]++;
  return out;
}

const WORDS = ["lantern", "orbit", "field", "tide", "copper", "harbor", "signal", "meadow", "quartz", "ember", "atlas", "pilot", "cinder", "vector", "prism", "kestrel", "basalt", "juniper"];
const KINDS = ["read", "edit", "shell", "search", "web", "agent", "other"];
const MODEL_IDS: Record<string, string[]> = {
  claude: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2", "claude-opus-5-1"],
  gpt: ["gpt-6.1-sol", "gpt-6.1-codex", "gpt-6-mini", "o7-pro"],
  gemini: ["gemini-3.5-pro", "gemini-3.5-flash"],
  other: ["glm-5.1", "qwen4-coder", "kimi-k3"],
};

export interface SourcePlan {
  id: SourceId;
  /** Share of agent work. */
  share: number;
  /** Days of session records kept, counted back from the last active day; "all" keeps every one. */
  keep: number | "all";
  homes?: number;
  /** First day this source was used at all. */
  since?: string;
}

export interface GenOptions {
  from?: string;
  to?: string;
  activeFrom?: string;
  activeTo?: string;
  prompts?: number;
  sources?: SourcePlan[];
  families?: string[];
  models?: number;
  projects?: number;
  hours?: "normal" | "night" | "weekend" | "one";
  /** Mean wall-clock hours of agent work on a covered active day. */
  load?: number;
  /** Share of agent minutes with the person away. */
  alone?: number;
  /** Share of alone minutes that fall between 00:00 and 06:00. */
  overnight?: number;
  corrections?: number;
  interruptions?: number;
  peak?: number;
  peakDaySessions?: number;
  peakDayOmitted?: { person: number; agents: number };
  /** Share of top-level peak-day sessions started by an agent. */
  agentStarted?: number;
  /** Share of peak-day sessions that are subagents. */
  subagents?: number;
  depth?: number;
  voices?: { agent: number; uncertain: number; app?: number };
  crossMidnight?: boolean;
  runMinutes?: number;
  medianRun?: number;
  shipping?: "normal" | "zero" | "huge";
  tokens?: "normal" | "zero" | "huge";
  /** An id the engine never writes, in place of the one it would, for the unknown-archetype edge. */
  unknownArchetype?: string;
  /** How many of the scores to keep. */
  scores?: number;
  latestNight?: boolean;
  names?: "normal" | "long" | "unicode" | "blank";
  tz?: string;
  spikeDay?: boolean;
  /** The most at once on a day other than the peak day; without it, a seeded share of the peak. */
  typical?: number;
  /** Nine runs in ten are this many minutes or shorter. */
  p90Run?: number;
  /** Share of runs the person stopped; without it, one run per interruption. */
  stopped?: number;
  /** Share of alone minutes inside stretches of 30 minutes or more. */
  stretches?: number;
  /** How far the year moves, first month to last, as multipliers on the most at once and on the share alone. */
  arc?: { parallel?: [number, number]; alone?: [number, number] };
  /** The lead project changes across the year. */
  drift?: boolean;
}

const DEFAULT_SOURCES: SourcePlan[] = [
  { id: "claude-code", share: 0.62, keep: 30, homes: 2 },
  { id: "codex", share: 0.3, keep: "all", since: "2026-08-17" },
  { id: "t3", share: 0.08, keep: "all", since: "2026-10-01" },
];

const rate4 = (a: number, b: number) => (b ? Math.round((a / b) * 10000) / 10000 : 0);

/** The engine's median: the middle value, or the mean of the two middle ones. */
function medianOf(xs: number[]): number {
  const v = [...xs].sort((a, b) => a - b);
  const n = v.length;
  return n === 0 ? 0 : n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2;
}

/** Model families in steady use, as the engine counts them: in a quarter of the weeks with agent work, "other" aside. */
function steadyFamilies(models: { family: string; firstUsed: string; lastUsed: string }[], workDays: string[]): string[] {
  const week = (d: string) => Math.floor(Date.parse(d) / (7 * DAY));
  const active = new Set(workDays.map(week));
  const weeks: Record<string, Set<number>> = {};
  for (const m of models) for (const d of workDays) if (d >= m.firstUsed && d <= m.lastUsed) (weeks[m.family] ??= new Set()).add(week(d));
  return Object.keys(weeks)
    .filter((f) => f !== "other" && weeks[f].size / Math.max(1, active.size) >= 0.25)
    .sort();
}

export function modelGeneration(name: string): Pick<ModelGeneration, "family" | "version"> | undefined {
  const id = name.toLowerCase().split("/").at(-1)!;
  const match = /(?:^|\.)(claude|gpt|gemini)-(.*)$/.exec(id);
  if (!match) return;
  const family = match[1] as ModelGeneration["family"];
  const rest = family === "claude" ? match[2].replace(/^(opus|sonnet|haiku|fable)-/, "") : match[2];
  if (family === "gpt" && /^4o(?=$|[-\[@:.])/.test(rest)) return { family, version: "4o" };
  const versionNumber = /^(0|[1-9]\d?)(?=$|[-\[@:.])/;
  const major = versionNumber.exec(rest)?.[0];
  if (!major) return;
  const suffix = rest.slice(major.length);
  const minor = (suffix.startsWith(".") || (family === "claude" && suffix.startsWith("-")))
    ? versionNumber.exec(suffix.slice(1))?.[0]
    : undefined;
  if (suffix.startsWith(".") && minor === undefined) return;
  const version = minor === undefined || minor === "0" ? major : `${major}.${minor}`;
  return { family, version };
}

const TOOL_WEIGHTS: [string, number][] = [["read", 0.28], ["shell", 0.27], ["edit", 0.22], ["search", 0.13], ["agent", 0.05], ["web", 0.03], ["other", 0.02]];

/** Calls by kind, most first, zeros left out, as the engine writes a tool mix. */
function mixOf(total: number, weights: [string, number][]): ToolUse[] {
  const calls = split(total, weights.map(([, w]) => w));
  return weights.map(([kind], k) => ({ kind, calls: calls[k] })).filter((x) => x.calls > 0).sort((a, b) => b.calls - a.calls);
}

/** The standard normal's cumulative share below z (Abramowitz and Stegun 26.2.17). */
function below(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - p : p;
}

function syntheticTimeline(r: Omit<Recap, "timeline">, plans: SourcePlan[], chapters: PromptChapter[]): Timeline {
  const { agentWork: work, rhythm, fleet } = r;
  const emptyRow = (): TimelineRow => ({
    agentMinutes: 0,
    presentMinutes: 0,
    longestRunMinutes: 0,
    longestRunStartedAt: null,
    maxParallel: 0,
    activeDays: 0,
    aloneMinutes: 0,
    prompts: 0,
  });

  const longest = work.longestRun;
  const runOffset = longest.startedAt.slice(19);
  const exampleRun = (row: TimelineRow, date: string, minutes: number, prompts: number, parallel: number) => {
    const estimate = Math.min(longest.minutes, Math.ceil(minutes / Math.max(1, prompts + parallel)));
    if (estimate > row.longestRunMinutes) {
      row.longestRunMinutes = estimate;
      row.longestRunStartedAt = `${date}T09:00:00${runOffset}`;
    }
  };

  const months = new Map<string, TimelineMonth>();
  const extra = split(work.minutesSummed - work.minutes, work.byDay.map((day) => day.minutes));
  rhythm.promptsByDay.forEach(({ date, prompts }, i) => {
    const month = date.slice(0, 7);
    let bucket = months.get(month);
    if (!bucket) {
      bucket = { month, all: emptyRow(), sources: Object.fromEntries(plans.map(({ id }) => [id, emptyRow()])) };
      months.set(month, bucket);
    }

    const day = work.byDay[i];
    const parallel = fleet.maxParallelByDay[i];
    const minutes = day.minutes + extra[i];
    const present = day.minutes - day.minutesAlone;
    bucket.all.agentMinutes += minutes;
    bucket.all.presentMinutes += present;
    bucket.all.aloneMinutes! += day.minutesAlone;
    bucket.all.prompts! += prompts;
    bucket.all.activeDays += Number(prompts > 0);
    bucket.all.maxParallel = Math.max(bucket.all.maxParallel, parallel);
    exampleRun(bucket.all, date, minutes, prompts, parallel);

    const workWeights = plans.map((plan, j) => r.sources[j].sessions > 0 && date >= r.sources[j].sessionsFrom! ? plan.share : 0);
    const minutesBySource = split(minutes, workWeights);
    const presentBySource = split(present, minutesBySource);
    const aloneBySource = split(day.minutesAlone, minutesBySource);
    const parallelBySource = split(parallel, minutesBySource);
    const promptsBySource = split(prompts, plans.map((plan, j) => date >= r.sources[j].promptsFrom ? plan.share : 0));
    plans.forEach(({ id }, j) => {
      const row = bucket.sources[id]!;
      row.agentMinutes += minutesBySource[j];
      row.presentMinutes += presentBySource[j];
      row.aloneMinutes! += aloneBySource[j];
      row.prompts! += promptsBySource[j];
      row.activeDays += Number(promptsBySource[j] > 0);
      row.maxParallel = Math.max(row.maxParallel, parallelBySource[j]);
      exampleRun(row, date, minutesBySource[j], promptsBySource[j], parallelBySource[j]);
    });
  });

  const month = months.get(longest.startedAt.slice(0, 7));
  if (month && longest.minutes > 0) {
    for (const row of [month.all, month.sources[longest.source]]) {
      if (!row) continue;
      row.longestRunMinutes = longest.minutes;
      row.longestRunStartedAt = longest.startedAt;
    }
  }
  for (const { all, sources } of months.values()) {
    for (const row of Object.values(sources)) {
      if (row) row.longestRunMinutes = Math.min(row.longestRunMinutes, all.longestRunMinutes);
    }
  }

  const sessionsFrom = r.sources.flatMap((s) => s.sessions > 0 && s.sessionsFrom ? [s.sessionsFrom] : []).sort()[0];
  const generations = new Map<string, ModelGeneration>();
  for (const model of r.models) {
    const generation = modelGeneration(model.id);
    if (!generation || !model.sessions || !sessionsFrom || sessionsFrom > model.firstUsed) continue;
    const { family, version } = generation;
    const label = `${{ claude: "Claude", gpt: "GPT", gemini: "Gemini" }[family]} ${version}`;
    const earlier = generations.get(label);
    const sessions = (earlier?.sessions ?? 0) + model.sessions;
    const firstUsed = earlier && earlier.firstUsed < model.firstUsed ? earlier.firstUsed : model.firstUsed;
    generations.set(label, { family, version, label, firstUsed, sessions });
  }
  return {
    months: [...months.values()],
    generations: [...generations.values()]
      .filter(({ firstUsed }) => sessionsFrom && firstUsed >= addDays(sessionsFrom, 14))
      .sort((a, b) => a.firstUsed.localeCompare(b.firstUsed) || a.label.localeCompare(b.label)),
    chapters,
  };
}

export function generate(seed: number, o: GenOptions = {}): Recap {
  const r = rng(seed);
  const pick = <T>(a: T[]) => a[Math.floor(r() * a.length)];
  const word = () => pick(WORDS);
  const tz = o.tz ?? "+00:00";
  const at = (date: string, minute: number) => {
    const d = addDays(date, Math.floor(minute / 1440));
    const m = ((minute % 1440) + 1440) % 1440;
    return `${d}T${pad(Math.floor(m / 60))}:${pad(m % 60)}:00${tz}`;
  };
  const label = (k: number) => {
    if (o.names === "blank" && k === 0) return "";
    const base = `${word()}-${word()}${k > 8 ? k : ""}`;
    if (o.names === "long") return `${base}-${Array.from({ length: 6 }, word).join("-")}`;
    if (o.names === "unicode") return `${base} 日本語 ✦ ñandú`;
    return base;
  };

  const to = o.to ?? "2026-11-23";
  const from = o.from ?? `${to.slice(0, 4)}-01-01`;
  const aFrom = o.activeFrom ?? (o.from ? from : addDays(from, 4));
  const aTo = o.activeTo ?? to;
  const days: string[] = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += DAY) days.push(iso(t));
  const D = days.length;
  const promptsTotal = Math.max(1, Math.round(o.prompts ?? 6000 + r() * 4000));

  const dayW: number[] = days.map((d): number => {
    if (d < aFrom || d > aTo) return 0;
    const wd = weekday(d);
    if (o.hours === "weekend") return wd >= 5 ? 1 + r() : 0;
    const growth = 0.5 + (Date.parse(d) - Date.parse(aFrom)) / Math.max(DAY, Date.parse(aTo) - Date.parse(aFrom));
    return r() < 0.2 && D > 4 ? 0 : (wd >= 5 ? 0.35 : 1) * growth * (0.2 + r() * r() * 3);
  });
  if (o.spikeDay) dayW[Math.floor(D * 0.6)] = dayW.reduce((a, b) => a + b, 0) * 1.5;
  if (!dayW.some((w) => w !== 0)) dayW[Math.max(0, days.indexOf(aTo))] = 1;
  const perDay = split(promptsTotal, dayW);
  const promptsByDay = days.map((date, k) => ({ date, prompts: perDay[k] }));

  const hourW = Array.from({ length: 24 }, (_, h) => {
    if (o.hours === "night") return h < 5 ? 1 + r() : h === 23 ? 0.5 : 0;
    if (o.hours === "one") return h === 14 ? 1 : 0;
    return h >= 9 && h <= 18 ? 1 + r() * 0.8 : h >= 19 && h <= 23 ? 0.35 + 0.3 * r() : h < 3 ? 0.08 * r() : 0.03 * r();
  });
  const promptsByWeekdayHour = Array.from({ length: 7 }, () => new Array(24).fill(0));
  promptsByDay.forEach((p) => {
    const row = split(p.prompts, hourW.map((w) => w * (0.6 + r() * 0.8)));
    row.forEach((v, h) => (promptsByWeekdayHour[weekday(p.date)][h] += v));
  });
  const promptDays = promptsByDay.filter((p) => p.prompts > 0);
  const busiest = promptDays.reduce((a, b) => (b.prompts > a.prompts ? b : a), promptDays[0]);

  const plans = o.sources ?? DEFAULT_SOURCES;
  const firstPromptDay = promptDays[0].date;
  const lastDay = promptDays[promptDays.length - 1].date;
  const startOf = (p: SourcePlan) => (p.since && p.since > firstPromptDay ? p.since : firstPromptDay);
  const planFrom = plans.map((p) => {
    if (p.keep === "all") return startOf(p);
    if (p.keep <= 0) return null;
    const d = addDays(lastDay, -(p.keep - 1));
    return d < startOf(p) ? startOf(p) : d;
  });
  const covered = planFrom.filter((d): d is string => !!d);
  const agentWorkFrom = covered.length ? covered.reduce((a, b) => (a < b ? a : b)) : to;
  const coverOf = (d: string) => plans.reduce((acc, p, k) => (planFrom[k] && d >= planFrom[k]! ? acc + p.share : acc), 0);

  const load = o.load ?? 9;
  const aloneShare = o.alone ?? 0.55;
  const overnightShare = o.overnight ?? (o.hours === "night" ? 0.7 : 0.18);
  const meanPrompts = promptsTotal / Math.max(1, promptDays.length);
  /** Where a day stands in the active span, 0 at its start to 1 at its end, for the year's arcs. */
  const span = Math.max(DAY, Date.parse(aTo) - Date.parse(aFrom));
  const along = (date: string) => Math.min(1, Math.max(0, (Date.parse(date) - Date.parse(aFrom)) / span));
  const arcOf = (pair: [number, number] | undefined, date: string) => (pair ? pair[0] + (pair[1] - pair[0]) * along(date) : 1);
  const byDay = promptsByDay.map((p) => {
    const c = coverOf(p.date);
    if (!c) return { minutes: 0, minutesAlone: 0 };
    let minutes = 0;
    if (p.prompts > 0) minutes = Math.round(load * 60 * c * (0.4 + 0.6 * Math.min(2.2, p.prompts / meanPrompts)) * (0.7 + 0.6 * r()));
    else if (load >= 3 && r() < 0.35 && aloneShare > 0) minutes = Math.round(30 + 200 * r() * c);
    minutes = Math.min(1440, minutes);
    const share = (p.prompts > 0 ? aloneShare : aloneShare > 0 ? 1 : 0) * arcOf(o.arc?.alone, p.date);
    const alone = Math.min(minutes, Math.round(minutes * Math.min(1, share * (0.75 + 0.5 * r()))));
    return { minutes, minutesAlone: aloneShare >= 1 ? minutes : alone };
  });

  const aloneByWeekdayHour = Array.from({ length: 7 }, () => new Array(24).fill(0));
  const dayW24 = Array.from({ length: 24 }, (_, h) => (h < 6 ? overnightShare / 6 : (1 - overnightShare) / 18) * (0.8 + 0.4 * r()));
  byDay.forEach((b, k) => {
    if (!b.minutesAlone) return;
    let cells = split(b.minutesAlone, dayW24);
    let carry = 0;
    cells = cells.map((v) => {
      const want = v + carry;
      const put = Math.min(60, want);
      carry = want - put;
      return put;
    });
    for (let h = 0; carry > 0 && h < 24; h++) {
      const room = 60 - cells[h];
      const put = Math.min(room, carry);
      cells[h] += put;
      carry -= put;
    }
    cells.forEach((v, h) => (aloneByWeekdayHour[weekday(days[k])][h] += v));
  });
  const minutes = byDay.reduce((a, b) => a + b.minutes, 0);
  const minutesAlone = byDay.reduce((a, b) => a + b.minutesAlone, 0);
  const minutesAloneOvernight = aloneByWeekdayHour.reduce((a, row) => a + row.slice(0, 6).reduce((x, y) => x + y, 0), 0);

  const workDays = days.map((d, k) => ({ d, k, m: byDay[k].minutes })).filter((x) => x.m > 0);
  const peakDayInfo = workDays.length ? workDays.reduce((a, b) => (b.m > a.m ? b : a)) : null;
  const peakDate = peakDayInfo?.d ?? busiest.date;

  const sessionsN = workDays.length ? Math.max(1, Math.round(o.peakDaySessions ?? 20 + r() * 50)) : 0;
  const peakTarget = Math.min(sessionsN, Math.max(sessionsN ? 1 : 0, o.peak ?? Math.round(4 + r() * 16)));
  const peakMin = o.crossMidnight ? 23 * 60 + 40 : 15 * 60 + 16;
  const lenOf = () => 3 + Math.round(r() * r() * 260);
  const spans: { s: number; e: number }[] = [];
  for (let k = 0; k < sessionsN; k++) {
    if (k < peakTarget) {
      const before = 2 + Math.round(r() * r() * 200);
      const after = 2 + Math.round(r() * r() * 200);
      spans.push({ s: Math.max(0, peakMin - before), e: peakMin + after });
    } else {
      const len = lenOf();
      let s = o.crossMidnight ? 18 * 60 + Math.round(r() * 330) : 7 * 60 + Math.round(r() * 15 * 60);
      if (s <= peakMin && peakMin < s + len) s = r() < 0.5 ? peakMin - len - 1 - Math.round(r() * 60) : peakMin + 1 + Math.round(r() * 60);
      s = Math.max(0, s);
      spans.push({ s, e: s + len });
    }
  }
  if (peakTarget === 1) {
    let cursor = o.crossMidnight ? 18 * 60 : 7 * 60;
    for (const sp of spans) {
      const len = Math.min(sp.e - sp.s, 90);
      sp.s = cursor;
      sp.e = cursor + len;
      cursor = sp.e + 5 + Math.round(r() * 40);
    }
  }
  spans.sort((a, b) => a.s - b.s || a.e - b.e);
  const subShare = o.subagents ?? 0.3;
  const agentShare = o.agentStarted ?? 0.25;
  const sources = plans.filter((_, k) => planFrom[k] && planFrom[k]! <= peakDate);
  const sessions: FleetSession[] = [];
  const depthOf: number[] = [];
  spans.forEach((sp, id) => {
    const alive = sessions.filter((p) => {
      const ps = Date.parse(p.start), pe = Date.parse(p.end);
      const t = Date.parse(at(peakDate, sp.s));
      return ps <= t && t < pe;
    });
    const src = sources.length ? pick(sources).id : "claude-code";
    const roll = r();
    let s: FleetSession;
    if (alive.length && roll < subShare) {
      const parent = pick(alive);
      s = { id, start: at(peakDate, sp.s), end: at(peakDate, sp.e), source: parent.source, kind: "subagent", startedBy: "agent", parent: parent.id, decidedBy: "structure" };
    } else if (roll < subShare + agentShare * (1 - subShare)) {
      const parent = alive.length && r() < 0.7 ? pick(alive) : undefined;
      s = { id, start: at(peakDate, sp.s), end: at(peakDate, sp.e), source: src, kind: "session", startedBy: "agent", decidedBy: src === "t3" ? "app-record" : parent ? "structure" : "rules" };
      if (parent) s.parent = parent.id;
    } else {
      s = { id, start: at(peakDate, sp.s), end: at(peakDate, sp.e), source: src, kind: "session", startedBy: r() < 0.05 ? "unknown" : "person", decidedBy: src === "t3" ? "app-record" : "rules" };
    }
    sessions.push(s);
    depthOf.push(s.parent !== undefined ? depthOf[s.parent] + 1 : 1);
  });

  const events: [number, number][] = [];
  sessions.forEach((s) => {
    events.push([Date.parse(s.start), 1]);
    events.push([Date.parse(s.end), -1]);
  });
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let cur = 0;
  let peak = 0;
  let peakAt = Date.parse(at(peakDate, peakMin));
  for (const [t, d] of events) {
    cur += d;
    if (cur > peak) {
      peak = cur;
      peakAt = t;
    }
  }
  const wallMinute = (str: string) => (Date.parse(str.slice(0, 10)) - Date.parse(peakDate)) / 60000 + Number(str.slice(11, 13)) * 60 + Number(str.slice(14, 16));
  const peakAtStr = (() => {
    const offMin = tz === "Z" ? 0 : (tz[0] === "-" ? -1 : 1) * (Number(tz.slice(1, 3)) * 60 + Number(tz.slice(4, 6)));
    const local = new Date(peakAt + offMin * 60000).toISOString();
    return `${local.slice(0, 16)}:00${tz}`;
  })();
  const peakMinute = peak ? wallMinute(peakAtStr) : -1;
  const sessionIds = sessions.filter((s) => wallMinute(s.start) <= peakMinute && peakMinute < Math.max(wallMinute(s.end), wallMinute(s.start) + 1)).map((s) => s.id);
  const maxParallelByDay = byDay.map((b, k) => {
    if (!b.minutes) return 0;
    if (days[k] === peakDate) return peak;
    const seeded = Math.max(1, Math.min(peak, Math.round(peak * (0.15 + 0.7 * r()) * Math.min(1, b.minutes / (peakDayInfo?.m || 1) + 0.2))));
    if (o.typical === undefined && !o.arc?.parallel) return seeded;
    return Math.max(1, Math.min(peak, Math.round((o.typical ?? seeded) * arcOf(o.arc?.parallel, days[k]))));
  });
  const peakDepth = depthOf.reduce((a, b) => Math.max(a, b), 1);
  const peakSubagents = sessions.filter((s) => s.kind === "subagent").length;
  const subagentSessions = sessions.length ? Math.max(peakSubagents, Math.round(peakSubagents * Math.max(1, workDays.length) * (0.25 + 0.2 * r()))) : 0;
  const deepestDelegation = Math.max(peakDepth, o.depth ?? (subagentSessions || agentShare > 0 ? peakDepth : 1));

  const promptsCovered = promptsByDay.reduce((a, p) => (p.date >= agentWorkFrom && coverOf(p.date) > 0 ? a + p.prompts : a), 0);
  const promptsWithoutSession = promptsTotal - promptsCovered;
  const corrRate = o.corrections ?? 0.06;
  const intRate = o.interruptions ?? 0.035;
  const correctionsByDay = split(Math.round(promptsCovered * corrRate), promptsByDay.map((p, k) => {
    const w = p.prompts * (0.5 + r());
    return byDay[k].minutes ? w : 0;
  }));
  const interruptionsByDay = split(Math.round(promptsCovered * intRate), promptsByDay.map((p, k) => (byDay[k].minutes ? p.prompts * (0.5 + r()) : 0)));
  const corrCount = correctionsByDay.reduce((a, b) => a + b, 0);
  const intCount = interruptionsByDay.reduce((a, b) => a + b, 0);

  const sessionsTotal = workDays.length ? Math.max(sessions.length, Math.round(promptsCovered / 4.2)) : 0;
  const peakAgentStarted = sessions.filter((s) => s.kind === "session" && (s.startedBy === "agent" || s.parent !== undefined)).length;
  const agentStartedSessions = Math.max(peakAgentStarted, Math.round(sessionsTotal * agentShare * (1 - subShare)));
  const nModels = Math.max(1, o.models ?? 4);
  const famList = o.families ?? ["claude", "gpt", "claude", "gemini", "other"];
  const famUse: Record<string, number> = {};
  const modelSessions = split(Math.max(sessionsTotal, 1), Array.from({ length: nModels }, (_, k) => 1 / (k + 1)));
  const models = Array.from({ length: nModels }, (_, k) => {
    const family = famList[k % famList.length];
    const n = (famUse[family] = (famUse[family] ?? -1) + 1);
    const ids = MODEL_IDS[family] ?? MODEL_IDS.other;
    const id = n < ids.length ? ids[n] : `${ids[n % ids.length]}-${n}`;
    const span = workDays.length ? workDays : [{ d: lastDay }];
    const first = span[Math.min(span.length - 1, Math.floor((k / nModels) * span.length * 0.7))].d;
    const tk = o.tokens === "zero" ? 0 : o.tokens === "huge" ? 1e4 : 1;
    const w = modelSessions[k] / Math.max(1, sessionsTotal);
    return {
      id: o.names === "long" ? `${id}-${Array.from({ length: 4 }, word).join("-")}` : id,
      family,
      sessions: modelSessions[k],
      tokens: { input: Math.round(1.1e8 * w * tk), output: Math.round(2.8e7 * w * tk), cacheRead: Math.round(6.4e9 * w * tk), cacheWrite: Math.round(2.6e8 * w * tk), reasoning: Math.round((family === "gpt" ? 9e6 : 3e6) * w * tk) },
      firstUsed: first,
      lastUsed: span[span.length - 1].d,
    };
  });
  const tokens = models.reduce(
    (a, m) => ({ input: a.input + m.tokens.input, output: a.output + m.tokens.output, cacheRead: a.cacheRead + m.tokens.cacheRead, cacheWrite: a.cacheWrite + m.tokens.cacheWrite, reasoning: a.reasoning + m.tokens.reasoning }),
    { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
  );

  // A prompt names its project when its session is on record, or when Claude Code's prompt history kept its folder.
  const claudePlan = plans.findIndex((p) => p.id === "claude-code");
  const namedByDay = promptsByDay.map((p) => {
    const bySource = split(p.prompts, plans.map((plan) => (p.date >= startOf(plan) ? plan.share : 0)));
    return bySource.reduce((a, n, k) => a + ((planFrom[k] && p.date >= planFrom[k]!) || k === claudePlan ? n : 0), 0);
  });
  const monthKeys = [...new Set(days.map((d) => d.slice(0, 7)))];
  const namedByMonth = monthKeys.map((m) => days.reduce((a, d, k) => a + (d.startsWith(m) ? namedByDay[k] : 0), 0));
  const nProj = Math.max(1, o.projects ?? 7);
  const projW = Array.from({ length: nProj }, (_, k) => 1 / (k + 1) ** 0.9);
  const activeMonths = monthKeys.map((_, k) => k).filter((k) => namedByMonth[k] > 0);
  const lean = (k: number, month: number) => {
    if (!o.drift || activeMonths.length < 2 || k > 1) return 1;
    const pos = (month - activeMonths[0]) / Math.max(1, activeMonths[activeMonths.length - 1] - activeMonths[0]);
    return k === 0 ? 0.15 + 2.2 * pos : 2.6 - 2.4 * pos;
  };
  const promptsByMonthProject = namedByMonth.map((n, month) => split(n, projW.map((w, k) => w * lean(k, month))));
  const projPrompts = projW.map((_, k) => promptsByMonthProject.reduce((a, row) => a + row[k], 0));
  const projAlone = split(minutesAlone, projW.map((w) => w * (0.5 + r())));
  const projWithOthers = split(minutes - minutesAlone, projW);
  const projSessions = split(sessionsTotal, projW);
  const projectLabels: string[] = [];
  const projects = Array.from({ length: nProj }, (_, k) => ({
    label: (projectLabels[k] = label(k)),
    sessions: projSessions[k],
    prompts: projPrompts[k],
    minutes: projAlone[k] + projWithOthers[k],
    minutesAlone: projAlone[k],
    firstActivity: promptDays[Math.floor(r() * promptDays.length * 0.6)].date,
    lastActivity: promptDays[promptDays.length - 1 - Math.floor(r() * Math.min(5, promptDays.length))].date,
  }))
    .map((p) => (p.firstActivity > p.lastActivity ? { ...p, firstActivity: p.lastActivity, lastActivity: p.firstActivity } : p))
    .map((p, k) => ({ p, k }))
    .sort((a, b) => b.p.minutesAlone - a.p.minutesAlone || a.k - b.k)
    .slice(0, MAX_PROJECTS)
    .map((x) => x.p);

  const runDay = workDays.length ? workDays.reduce((a, b) => (byDay[b.k].minutesAlone > byDay[a.k].minutesAlone ? b : a)).d : lastDay;
  const runStartMinute = 21 * 60 + 34;
  const runMinutes = workDays.length ? Math.max(0, Math.min(Math.round(o.runMinutes ?? 60 + r() * 300), 5 + minutesAlone)) : 0;
  const runMinutesAlone = Math.min(minutesAlone, Math.round(runMinutes * aloneShare));
  const toolCount = Math.round(runMinutes * (2.5 + 2 * r()));
  const toolKinds: string[] = [];
  let kind = "read";
  for (let k = 0; k < Math.min(200, toolCount); k++) {
    if (r() < 0.35) kind = r() < 0.04 ? pick(["web", "agent", "other"]) : pick(["read", "read", "edit", "edit", "shell", "search"]);
    toolKinds.push(kind);
  }
  // Everything below this line draws from its own stream, so the fields above keep their seeded values.
  const rx = rng(seed ^ 0x2f6e2b1);
  const routeOf = (source: SourceId): { route?: SourceId } => (source === "claude-code" || source === "codex" ? { route: source } : {});
  const runSource = sources[0]?.id ?? plans[0].id;
  const dayIndex = new Map(days.map((d, k) => [d, k]));
  const kindCounts = KINDS.map((kind) => toolKinds.filter((x) => x === kind).length);
  const mixWeights = (KINDS.map((kind, k) => [kind, kindCounts[k]]) as [string, number][]).filter(([, n]) => n > 0);
  const runsCount = workDays.length && runMinutes > 0 ? promptsCovered + agentStartedSessions : 0;
  const medianRun = workDays.length ? Math.min(runMinutes, o.medianRun ?? 9) : 0;
  const p90Run = runsCount ? Math.round(Math.min(Math.max(runMinutes, medianRun), Math.max(medianRun, o.p90Run ?? medianRun * 4.5)) * 10) / 10 : 0;
  const runSigma = Math.max(0.2, Math.log(Math.max(p90Run, medianRun * 1.2, 0.1) / Math.max(medianRun, 0.05)) / 1.2816);
  const underShare = (edge: number) => below((Math.log(edge) - Math.log(Math.max(medianRun, 0.05))) / runSigma);
  const edges = [2, 10, 30, 120];
  const binShares = edges.map((e, k) => underShare(e) - (k ? underShare(edges[k - 1]) : 0)).concat(1 - underShare(120)).map((x, k) => (k < edges.length && edges[k - 1] >= runMinutes ? 0 : Math.max(0, x)));
  const binRuns = split(Math.max(0, runsCount - 1), binShares);
  if (runsCount) binRuns[Math.min(edges.length, edges.findIndex((e) => runMinutes < e) < 0 ? edges.length : edges.findIndex((e) => runMinutes < e))]++;
  const typicalLength = [Math.min(1, medianRun || 1), 5, 17, 55, Math.max(120, Math.min(runMinutes, 200))];
  const runSummed = Math.round(minutes * (1 + Math.max(0, peak - 1) * 0.12));
  const binRaw = binRuns.map((n, k) => n * typicalLength[k]);
  const binMinutes = split(Math.min(runSummed, Math.round(binRaw.reduce((a, b) => a + b, 0))), binRaw);
  const stoppedRuns = Math.min(runsCount, o.stopped !== undefined ? Math.round(runsCount * o.stopped) : intCount);
  const promptEnded = Math.round((runsCount - stoppedRuns) * 0.72);
  const runStats = {
    count: runsCount,
    medianMinutes: medianRun,
    p90Minutes: p90Run,
    bins: [...edges, undefined].map((underMinutes, k) => ({ ...(underMinutes !== undefined && { underMinutes }), runs: binRuns[k], minutes: binMinutes[k], minutesAlone: Math.round(binMinutes[k] * Math.min(1, aloneShare) * (minutes ? Math.min(1, minutesAlone / Math.max(1, minutes * aloneShare)) : 0)) })),
    endedBy: { prompt: promptEnded, stop: stoppedRuns, quiet: runsCount - stoppedRuns - promptEnded },
    medianStoppedMinutes: stoppedRuns ? Math.round(Math.min(runMinutes, Math.max(0.4, medianRun * 0.7)) * 10) / 10 : 0,
    mostlyAlone: Math.min(runsCount, Math.round(runsCount * Math.min(1, aloneShare) * 0.85)),
  };

  /** Minutes of `from..from+length`, on one evening and the morning after, that fall between 00:00 and 06:00. */
  const nightPart = (startMinute: number, length: number) => {
    let n = 0;
    for (let day = 0; day <= Math.floor((startMinute + length) / 1440); day++) n += Math.max(0, Math.min(startMinute + length, day * 1440 + 360) - Math.max(startMinute, day * 1440));
    return n;
  };
  const runParallel = (date: string) => Math.max(1, maxParallelByDay[dayIndex.get(date) ?? -1] ?? 1);
  const runAloneNight = Math.min(minutesAloneOvernight, runMinutesAlone, Math.round(nightPart(runStartMinute, runMinutes) * (runMinutes ? runMinutesAlone / runMinutes : 0)));
  const longestExtras = runMinutes > 0
    ? { toolMix: mixOf(toolCount, mixWeights), endedBy: "quiet" as const, minutesAloneOvernight: runAloneNight, maxParallel: runParallel(runDay), ...routeOf(runSource) }
    : { toolMix: [] as ToolUse[], minutesAloneOvernight: 0, maxParallel: 0 };
  const otherDay = (skip: string) => workDays.map((w) => w.d).filter((d) => d !== skip && byDay[dayIndex.get(d)!].minutesAlone > 0).sort((a, b) => byDay[dayIndex.get(b)!].minutesAlone - byDay[dayIndex.get(a)!].minutesAlone)[0];
  const standout = (startMinute: number, length: number, endedBy: RunDetail["endedBy"]): RunDetail | undefined => {
    const date = otherDay(runDay);
    if (!date || length < 1) return undefined;
    const calls = Math.round(length * 3.2);
    const night = Math.min(minutesAloneOvernight, nightPart(startMinute, length));
    return {
      minutes: length, minutesAlone: length, toolCalls: calls, source: runSource, startedAt: at(date, startMinute), endedAt: at(date, startMinute + length),
      toolKinds: Array.from({ length: Math.min(200, calls) }, (_, k) => mixWeights[k % Math.max(1, mixWeights.length)]?.[0] ?? "read"), projectLabel: projectLabels[Math.min(1, projectLabels.length - 1)],
      toolMix: mixOf(calls, mixWeights.length ? mixWeights : TOOL_WEIGHTS), endedBy, minutesAloneOvernight: night, maxParallel: runParallel(date), ...routeOf(runSource),
    };
  };
  const mostAlone = runMinutes > 1 && runMinutesAlone * 2 <= runMinutes && minutesAlone >= 20 ? standout(13 * 60 + 10, Math.min(runMinutes, Math.max(runMinutesAlone + 1, Math.round(runMinutes * 0.7)), minutesAlone), "prompt") : undefined;
  const mostNight = runMinutes > 1 && minutesAloneOvernight >= 20 ? standout(40, Math.min(300, minutesAloneOvernight, Math.max(1, runMinutes - 1)), "quiet") : undefined;
  const standoutRuns = {
    ...(mostAlone && mostAlone.minutesAlone > runMinutesAlone && { unattended: mostAlone }),
    ...(mostNight && mostNight.minutesAloneOvernight! > Math.max(runAloneNight, mostAlone?.minutesAloneOvernight ?? 0) && { overnight: mostNight }),
  };

  const stretchShare = o.stretches ?? (aloneShare >= 1 ? 0.95 : 0.55);
  const stretchTotal = Math.max(runMinutesAlone >= 30 ? runMinutesAlone : 0, Math.round(minutesAlone * stretchShare));
  const stretchCount = stretchTotal >= 30 ? Math.max(1, Math.round(stretchTotal / Math.max(45, Math.min(240, runMinutesAlone || 60)))) : 0;
  const stretchW = Array.from({ length: stretchCount }, (_, k) => 1 / (k + 1) ** 0.7);
  const stretchLengths = stretchCount ? split(stretchTotal - 30 * stretchCount, stretchW).map((n) => n + 30) : [];
  const aloneDays = workDays.map((w) => w.d).filter((d) => byDay[dayIndex.get(d)!].minutesAlone > 0).sort((a, b) => byDay[dayIndex.get(b)!].minutesAlone - byDay[dayIndex.get(a)!].minutesAlone || a.localeCompare(b));
  const nightBudget = Math.min(minutesAloneOvernight, stretchTotal);
  const stretchNight = split(nightBudget, stretchLengths.map((n) => n));
  const longestStretches: UnattendedStretch[] = stretchLengths.slice(0, 12).map((n, k) => {
    const date = aloneDays[k % Math.max(1, aloneDays.length)] ?? runDay;
    const start = stretchNight[k] > n / 2 ? 23 * 60 + 5 : 10 * 60 + 20 + Math.round(rx() * 240);
    const calls = Math.round(n * (2.4 + rx()));
    const most = runParallel(date);
    return {
      startedAt: at(date, start), endedAt: at(date, start + n + Math.round(n * 0.04)), minutes: n, minutesOvernight: stretchNight[k], sessions: Math.max(most, 1 + Math.round(rx() * most)), maxParallel: most, toolCalls: calls,
      toolMix: mixOf(calls, mixWeights.length ? mixWeights : TOOL_WEIGHTS), projectLabel: projectLabels[k % projectLabels.length], ...routeOf(runSource),
    };
  });
  const unattended = {
    stretches: stretchCount,
    minutes: stretchTotal >= 30 ? stretchTotal : 0,
    minutesOvernight: stretchCount ? nightBudget : 0,
    medianMinutes: stretchCount ? medianOf(stretchLengths) : 0,
    longest: longestStretches,
  };

  const drawnSubagents = sessions.filter((x) => x.kind === "subagent").length;
  const drawnUnknown = sessions.filter((x) => x.startedBy === "unknown" && x.kind === "session" && x.parent === undefined).length;
  const peakTotal = sessions.length + (o.peakDayOmitted?.person ?? 0) + (o.peakDayOmitted?.agents ?? 0);
  const peakAgents = sessions.filter((x) => x.startedBy === "agent" || x.kind === "subagent" || x.parent !== undefined).length + (o.peakDayOmitted?.agents ?? 0);
  const perSession = peakTotal / Math.max(1, peak);
  const sessionsByDay = byDay.map((b, k) => (!b.minutes ? 0 : days[k] === peakDate ? peakTotal : Math.max(maxParallelByDay[k], Math.round(maxParallelByDay[k] * perSession * (0.5 + 0.4 * rx())))));
  const agentStartedByDay = sessionsByDay.map((n, k) => (days[k] === peakDate ? peakAgents : Math.min(n, Math.round(n * (peakTotal ? peakAgents / peakTotal : 0) * (0.7 + 0.5 * rx())))));

  const chapters: PromptChapter[] = monthKeys.flatMap((month, mi) => {
    const prompts = days.reduce((a, d, k) => a + (d.startsWith(month) ? promptsByDay[k].prompts : 0), 0);
    if (!prompts) return [];
    const rows = promptsByMonthProject[mi].map((n, k) => ({ label: projectLabels[k], prompts: n })).filter((x) => x.prompts > 0 && x.label);
    return [{ month, prompts, projects: rows.sort((a, b) => b.prompts - a.prompts || a.label.localeCompare(b.label)).slice(0, 3) }];
  });

  const voices = (() => {
    const v = o.voices ?? { agent: 0.12, uncertain: 0.07, app: 0.18 };
    const all = workDays.length ? promptsCovered + Math.round(promptsCovered * (v.agent + v.uncertain) / Math.max(0.01, 1 - v.agent - v.uncertain)) : 0;
    const agent = Math.round(all * v.agent);
    const uncertain = Math.round(all * v.uncertain);
    return { person: all - agent - uncertain, agent, uncertain, appRecordShare: all ? (v.app ?? 0.18) : 0 };
  })();

  const ship: number[] = o.shipping === "zero" || !workDays.length ? [0, 0, 0, 0] : o.shipping === "huge" ? [1_234_567, 98_765, 4_567_890, 12_345_678] : [Math.round(minutes / 9), Math.round(minutes / 140), Math.round(minutes / 4), Math.round(minutes / 2.2)];

  let latestNight: Recap["rhythm"]["latestNight"];
  if (o.latestNight !== false) {
    for (let h = 4; h >= 0 && !latestNight; h--) {
      const wds = promptsByWeekdayHour.map((row, wd) => (row[h] > 0 ? wd : -1)).filter((x) => x >= 0);
      if (!wds.length) continue;
      const cand = promptDays.filter((p) => wds.includes(weekday(p.date)));
      if (cand.length) latestNight = { at: at(cand[cand.length - 1].date, h * 60 + 12 + Math.floor(r() * 40)) };
    }
  }
  const firstHour = promptsByWeekdayHour[weekday(firstPromptDay)].findIndex((v) => v > 0);

  const activeDays = days.filter((d, k) => promptsByDay[k].prompts > 0 || byDay[k].minutes > 0).length;
  const sourceSessions = split(sessionsTotal, plans.map((p, k) => (planFrom[k] ? p.share : 0)));
  const features = {
    minutes,
    prompts: promptsTotal,
    promptsWithoutSession,
    activeDays,
    peakParallel: peak,
    medianParallel: medianOf(maxParallelByDay.filter((x, k) => byDay[k].minutes > 0)),
    minutesAlone,
    minutesAloneOvernight,
    longestRunMinutes: runMinutes,
    medianRunMinutes: medianRun,
    runs: runsCount,
    activeWorkDays: workDays.length,
    promptsWithSession: promptsCovered,
    interruptions: intCount,
    sessions: sessionsTotal,
    agentStarted: agentStartedSessions,
    deepest: deepestDelegation,
    families: steadyFamilies(models, workDays.map((w) => w.d)),
    sourcesInUse: plans.filter((p, k) => (p.id === "claude-code" || p.id === "codex") && sessionsTotal > 0 && sourceSessions[k] / sessionsTotal >= 0.1).length,
  };
  const picked = pickArchetype(features);
  const archetype = o.unknownArchetype ? { ...picked, id: o.unknownArchetype as ArchetypeId } : picked;
  const r2 = rng(seed ^ 0x5bd1e995);
  const subagentsSpawned = Math.round(subagentSessions * (0.85 + 0.25 * r2())) + (plans.some((p) => p.id === "t3") ? Math.round(agentStartedSessions * 0.6 * r2()) : 0);
  const omitted = o.peakDayOmitted ?? { person: 0, agents: 0 };
  const drawnAgents = sessions.filter((s) => s.startedBy === "agent" || s.kind === "subagent" || s.parent !== undefined).length;

  const recap: Omit<Recap, "timeline"> = {
    schema: 1,
    generatedAt: `${to}T21:04:00${tz}`,
    engine: { version: "0.1.0-synthetic", scanMs: 400 + Math.round(r() * 6000), bytesRead: Math.round(promptsTotal * 2.1e6), filesRead: Math.round(sessionsTotal * 1.3 + 12), homesFound: plans.reduce((a, p) => a + (p.homes ?? 1), 0) },
    period: { from, to, firstActivity: firstPromptDay, lastActivity: lastDay },
    coverage: { promptsFrom: firstPromptDay, agentWorkFrom, partial: plans.some((p, k) => planFrom[k] !== startOf(p)), promptsWithoutSession },
    sources: plans.map((p, k) => ({
      id: p.id,
      homes: p.homes ?? 1,
      sessions: sourceSessions[k],
      promptsFrom: startOf(p),
      sessionsFrom: planFrom[k] ?? lastDay,
      ...(p.id === "claude-code" && typeof p.keep === "number" && p.keep > 0 ? { retentionDays: p.keep } : {}),
      lastActivity: lastDay,
    })),
    totals: { prompts: promptsTotal, sessions: sessionsTotal, subagentSessions, agentStartedSessions, toolCalls: Math.round(minutes * 3.1), tokens, activeDays, projects: nProj + Math.round(r() * 4) },
    models,
    rhythm: {
      promptsByWeekdayHour,
      promptsByDay,
      busiestDay: { date: busiest.date, prompts: busiest.prompts },
      latestNight,
      firstPrompt: { at: at(firstPromptDay, Math.max(0, firstHour) * 60 + 7) },
    },
    agentWork: {
      presenceWindowMinutes: 5,
      minutes,
      minutesAlone,
      minutesAloneOvernight,
      minutesSummed: Math.round(minutes * (1 + Math.max(0, peak - 1) * 0.12)),
      byDay,
      aloneByWeekdayHour,
      runs: runStats,
      standoutRuns,
      unattended,
      toolMix: mixOf(Math.round(minutes * 3.1), TOOL_WEIGHTS.map(([kind, w], k) => [kind, w * (0.8 + 0.4 * rng(seed ^ (0x51 + k))())] as [string, number])),
      longestRun: {
        minutes: runMinutes, minutesAlone: runMinutesAlone, toolCalls: toolCount, source: sources[0]?.id ?? plans[0].id,
        startedAt: at(runDay, runStartMinute),
        ...(runMinutes > 0 ? { endedAt: at(runDay, runStartMinute + runMinutes) } : {}),
        // The seeded stream draws a label here, as it always has; the run's project is the first project's.
        toolKinds, projectLabel: (label(0), projectLabels[0]),
        ...longestExtras,
      },
      medianRunMinutes: features.medianRunMinutes,
    },
    trust: {
      corrections: { count: corrCount, rate: rate4(corrCount, promptsCovered), byDay: correctionsByDay },
      interruptions: { count: intCount, rate: rate4(intCount, promptsCovered), byDay: interruptionsByDay },
    },
    fleet: { peakParallel: { sessions: peak, at: peak ? peakAtStr : at(peakDate, 0), sessionIds }, maxParallelByDay, sessionsByDay, agentStartedByDay, subagentsSpawned, deepestDelegation, peakDay: {
      date: peakDate,
      total: sessions.length + omitted.person + omitted.agents,
      startedByPerson: sessions.length - drawnAgents + omitted.person,
      startedByAgents: drawnAgents + omitted.agents,
      sessions,
    } },
    voices,
    projects,
    shipping: { commitsByAgents: ship[0], pullRequestsOpened: ship[1], testRuns: ship[2], filesEdited: ship[3] },
    archetype: { ...archetype, scores: archetype.scores.slice(0, o.scores ?? archetype.scores.length) },
  };
  if (!latestNight) delete recap.rhythm.latestNight;
  return { ...recap, timeline: syntheticTimeline(recap, plans, chapters) };
}

const ONE_CLAUDE: SourcePlan[] = [{ id: "claude-code", share: 1, keep: 30 }];

/** Every edge the SPEC names, and the ones the v0 set taught us. */
export const CASES: [string, GenOptions][] = [
  ["light-ten", { prompts: 10, sources: ONE_CLAUDE, models: 1, families: ["claude"], projects: 1, peak: 1, peakDaySessions: 1, agentStarted: 0, subagents: 0, depth: 1, voices: { agent: 0, uncertain: 0 }, corrections: 0, interruptions: 0, load: 0.6, runMinutes: 18, medianRun: 4, from: "2026-11-02", activeFrom: "2026-11-02" }],
  ["single-prompt", { prompts: 1, sources: ONE_CLAUDE, models: 1, projects: 1, peak: 1, peakDaySessions: 1, agentStarted: 0, subagents: 0, voices: { agent: 0, uncertain: 0 }, corrections: 0, interruptions: 0, load: 0.3 }],
  ["one-day", { from: "2026-11-23", to: "2026-11-23", prompts: 40, models: 1, projects: 1 }],
  ["one-at-a-time", { peak: 1, peakDaySessions: 9, subagents: 0, agentStarted: 0 }],
  ["no-moons", { peak: 6, peakDaySessions: 14, subagents: 0, agentStarted: 0, depth: 1 }],
  ["voices-under-5", { voices: { agent: 0.01, uncertain: 0.03 } }],
  ["voices-at-5", { voices: { agent: 0.02, uncertain: 0.031 } }],
  ["no-trust", { corrections: 0, interruptions: 0 }],
  ["corrections-only", { interruptions: 0 }],
  ["interruptions-only", { corrections: 0 }],
  ["partial-30", {}],
  ["two-weeks", { sources: [{ id: "claude-code", share: 1, keep: 14 }] }],
  ["full-coverage", { sources: [{ id: "claude-code", share: 0.7, keep: "all" }, { id: "codex", share: 0.3, keep: "all" }] }],
  ["prompts-only", { sources: [{ id: "claude-code", share: 1, keep: 0 }] }],
  ["zero-alone", { alone: 0 }],
  ["all-alone", { alone: 1, corrections: 0.01 }],
  ["fleet-500", { peak: 64, peakDaySessions: 500, peakDayOmitted: { person: 40, agents: 25 } }],
  ["fleet-200-peak", { peak: 200, peakDaySessions: 300 }],
  ["few-bodies", { peak: 2, peakDaySessions: 4 }],
  ["twin-a", { peak: 9, peakDaySessions: 30 }],
  ["twin-b", { peak: 9, peakDaySessions: 31 }],
  ["deep-chain", { peakDaySessions: 60, peak: 22, subagents: 0.55, agentStarted: 0.5, depth: 7 }],
  ["codex-only", { sources: [{ id: "codex", share: 1, keep: "all" }], families: ["gpt"], models: 2 }],
  ["t3-only", { sources: [{ id: "t3", share: 1, keep: "all" }], models: 2, voices: { agent: 0.2, uncertain: 0.02, app: 0.97 } }],
  ["200k-prompts", { prompts: 200_000, peakDaySessions: 180, peak: 40 }],
  ["50k-prompts", { prompts: 50_000, models: 9, projects: 40 }],
  ["25-models", { models: 25 }],
  ["90-projects", { projects: 90 }],
  ["long-names", { names: "long", models: 8 }],
  ["unicode", { names: "unicode" }],
  ["blank-labels", { names: "blank" }],
  ["night-owl", { hours: "night", overnight: 0.8 }],
  ["weekends-only", { hours: "weekend" }],
  ["one-hour", { hours: "one" }],
  ["cross-midnight", { crossMidnight: true }],
  ["huge-numbers", { shipping: "huge", tokens: "huge", runMinutes: 3000 }],
  ["zero-everything", { shipping: "zero", tokens: "zero", runMinutes: 0, corrections: 0, interruptions: 0, subagents: 0, agentStarted: 0 }],
  ["multi-year", { from: "2025-03-01", activeFrom: "2025-03-10" }],
  ["unknown-archetype", { unknownArchetype: "lighthouse-keeper", scores: 3 }],
  ["no-scores", { scores: 0 }],
  ["no-late-night", { latestNight: false }],
  ["spike-day", { spikeDay: true, prompts: 9000 }],
  ["tz-east", { tz: "+05:30" }],
  ["tz-west", { tz: "-08:00", crossMidnight: true }],
  ["arch-foreman", { peak: 31, peakDaySessions: 90 }],
  ["arch-night-shift", { overnight: 0.6 }],
  ["arch-free-rein", { corrections: 0.01, interruptions: 0.005, runMinutes: 410, medianRun: 20, alone: 0.8, families: ["claude"] }],
  ["arch-hawk", { corrections: 0.2, interruptions: 0.25, alone: 0.25, families: ["claude"] }],
  ["arch-delegator", { subagents: 0.5, agentStarted: 0.6, depth: 5, families: ["claude"] }],
  ["arch-marathoner", { runMinutes: 780, medianRun: 48 }],
  ["arch-sprinter", { runMinutes: 22, medianRun: 2, families: ["claude"] }],
  ["arch-polyglot", { models: 7, families: ["claude", "gpt", "gemini", "other"], sources: [{ id: "claude-code", share: 0.4, keep: 30 }, { id: "codex", share: 0.35, keep: "all" }, { id: "t3", share: 0.25, keep: "all" }] }],
  // No agent records left and a five- or six-digit prompt count: the widest headline the clip's sky draws inside its ring.
  ["prompts-only-50k", { prompts: 50_000, sources: [{ id: "claude-code", share: 1, keep: 0 }] }],
  ["prompts-only-200k", { prompts: 200_000, sources: [{ id: "claude-code", share: 1, keep: 0 }] }],
];

/** Recaps the engine itself wrote, from synthetic homes, kept beside the generated ones (fixtures/README.md). */
export const ENGINE_MADE = ["expired-records"];

export function edgeRecaps(): { name: string; recap: Recap }[] {
  const { readFileSync } = require("node:fs") as typeof import("node:fs");
  const made = ENGINE_MADE.map((name) => ({ name, recap: JSON.parse(readFileSync(`${import.meta.dir}/edge/${name}.json`, "utf8")) as Recap }));
  return [...CASES.map(([name, o], k) => ({ name, recap: generate(1000 + k * 7919, o) })), ...made];
}

/**
 * A Claude Code home whose transcripts have all been cleaned up and whose prompt history is kept, as Claude Code
 * leaves most people's older months: history.jsonl lines only, with made-up text and four made-up project folders.
 */
export function expiredHistory(): string {
  const r = rng(0xe4b1);
  const projects = ["lantern", "tide-pool", "copper", "meadow"];
  const lines: string[] = [];
  let session = 0;
  for (let t = Date.parse("2026-02-09T00:00:00Z"); t < Date.parse("2026-09-26T00:00:00Z"); t += DAY) {
    if (r() < 0.62) continue;
    const project = projects[Math.floor(r() * r() * projects.length)];
    let at = t + (9 * 60 + Math.floor(r() * 9 * 60)) * 60000;
    for (let k = 1 + Math.floor(r() * r() * 9); k > 0; k--) {
      if (r() < 0.3) session++;
      const id = `00000000-0000-4000-8000-${String(100000000000 + session).slice(-12)}`;
      lines.push(JSON.stringify({ display: `synthetic prompt ${lines.length}`, pastedContents: {}, project: `/Users/someone/code/${project}`, sessionId: id, timestamp: at }));
      at += (2 + Math.floor(r() * 40)) * 60000;
    }
  }
  return lines.join("\n") + "\n";
}

/** The believable sample: a heavy year on three sources, Claude Code transcripts kept for 30 days. */
export function sampleRecap(): Recap {
  return generate(0x77790, {
    prompts: 8115,
    peak: 21,
    peakDaySessions: 75,
    depth: 3,
    load: 11,
    sources: [
      { id: "claude-code", share: 0.62, keep: 30, homes: 2 },
      { id: "codex", share: 0.3, keep: "all", since: "2026-10-08" },
      { id: "t3", share: 0.08, keep: "all", since: "2026-10-19" },
    ],
  });
}

if (import.meta.main) {
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const dir = import.meta.dir;
  writeFileSync(resolve(dir, "recap.sample.json"), JSON.stringify(sampleRecap(), null, 1) + "\n");
  const out = resolve(dir, "edge");
  mkdirSync(out, { recursive: true });
  const list = edgeRecaps().filter((c) => !ENGINE_MADE.includes(c.name));
  for (const { name, recap } of list) writeFileSync(resolve(out, `${name}.json`), JSON.stringify(recap) + "\n");
  mkdirSync(resolve(dir, "expired-home/claude"), { recursive: true });
  writeFileSync(resolve(dir, "expired-home/claude/history.jsonl"), expiredHistory());
  console.log(`recap.sample.json, ${list.length} edge recaps in ${out} and expired-home/; the engine writes ${ENGINE_MADE.join(", ")} (README.md)`);
}
