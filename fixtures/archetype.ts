import type { Recap } from "../schema/recap";

/**
 * engine/src/archetype.rs in TypeScript, operation for operation, so the generator names its recaps as the engine
 * would. archetype-cases.json holds the engine's own answers; the engine's test and check.ts both hold to it.
 */

export const FLOOR = 0.15;
export const HOURS_DEEP = 120;
export const IDS = ["foreman", "night-shift", "free-rein", "hawk", "delegator", "marathoner", "sprinter", "polyglot"] as const;

export interface Features {
  minutes: number;
  prompts: number;
  promptsWithoutSession: number;
  activeDays: number;
  peakParallel: number;
  medianParallel: number;
  minutesAlone: number;
  minutesAloneOvernight: number;
  longestRunMinutes: number;
  medianRunMinutes: number;
  runs: number;
  activeWorkDays: number;
  promptsWithSession: number;
  interruptions: number;
  sessions: number;
  agentStarted: number;
  deepest: number;
  families: string[];
  sourcesInUse: number;
}

type Evidence = { label: string; value: string };
type Scale = (x: number) => number;

const c: Scale = (x) => (Number.isNaN(x) ? 0 : Math.min(1, Math.max(0, x)));
const past: Scale = (x) => (Number.isNaN(x) ? 0 : Math.max(0, x));
const r = (a: number, b: number) => (b === 0 ? 0 : a / b);
const pct = (x: number) => `${Math.round(x * 100)}%`;
const ev = (label: string, value: string): Evidence => ({ label, value });
const thousands = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

export function duration(minutes: number): string {
  if (!(minutes > 0)) return "none";
  if (minutes < 1) return "under a minute";
  const m = Math.round(minutes);
  const [h, rest] = [Math.floor(m / 60), m % 60];
  if (h === 0) return `${rest} min`;
  return rest === 0 ? `${h} h` : `${h} h ${rest} min`;
}

export function scores(f: Features): { id: string; score: number; strength: number; evidence: Evidence[] }[] {
  const interruptionRate = r(f.interruptions, f.promptsWithSession);
  const nightShare = r(f.minutesAloneOvernight, f.minutesAlone);
  const startedShare = r(f.agentStarted, f.sessions);
  const runsADay = r(f.runs, f.activeWorkDays);
  const volume = c(f.promptsWithSession / 50);
  const [longest, typical] = [f.longestRunMinutes, f.medianRunMinutes];
  const holds = (claim: boolean) => (claim ? 1 : 0);
  const value = (id: string, k: Scale): number => {
    switch (id) {
      case "foreman":
        return 0.5 * k((f.peakParallel - 1) / 9) + 0.5 * k((f.medianParallel - 1) / 4);
      case "night-shift":
        return k(nightShare / 0.35) * k(f.minutesAloneOvernight / 300);
      case "free-rein":
        return holds(f.minutesAlone > 0) * (0.5 * k(longest / 180) + 0.5 * k(typical / 20)) * (1 - c(interruptionRate / 0.2)) * Math.max(volume, c(f.runs / 50));
      case "hawk":
        return k(interruptionRate / 0.2) * volume;
      case "delegator":
        return 0.6 * k(startedShare / 0.5) + 0.4 * k((f.deepest - 1) / 3);
      case "marathoner":
        return holds(f.longestRunMinutes >= HOURS_DEEP) * (0.6 * k(longest / 240) + 0.4 * k(typical / 30));
      case "sprinter":
        return k(runsADay / 40) * (1 - c(typical / 15));
      case "polyglot":
        return 0.5 * k((f.families.length - 1) / 2) + 0.5 * k(f.sourcesInUse - 1);
    }
    return 0;
  };
  const evidence: Record<(typeof IDS)[number], Evidence[]> = {
    foreman: [ev("Most at once", String(f.peakParallel)), ev("At once on a typical day", String(Math.round(f.medianParallel)))],
    "night-shift": [ev("Alone time overnight", pct(nightShare)), ev("Overnight hours alone", duration(f.minutesAloneOvernight))],
    "free-rein": [ev("Longest run", duration(longest)), ev("Prompts stopped mid-turn", pct(interruptionRate))],
    hawk: [ev("Prompts stopped mid-turn", pct(interruptionRate)), ev("Interruptions", String(f.interruptions))],
    delegator: [ev("Whole sessions agents started", pct(startedShare)), ev("Deepest chain", String(f.deepest))],
    marathoner: [ev("Longest run", duration(longest)), ev("Typical run", duration(typical))],
    sprinter: [ev("Runs a day", String(Math.round(runsADay))), ev("Typical run", duration(typical))],
    polyglot: [ev("Model families", f.families.join(", ")), ev("Sources in steady use", String(f.sourcesInUse))],
  };
  return IDS.map((id) => ({ id, score: value(id, c), strength: value(id, past), evidence: evidence[id] }));
}

export function pick(f: Features): Recap["archetype"] {
  const all = scores(f).map((a) => ({ ...a, score: Math.round(a.score * 1000) / 1000 }));
  all.sort((a, b) => b.score - a.score || b.strength - a.strength);
  const ranked = all.map((a) => ({ id: a.id, score: a.score })) as Recap["archetype"]["scores"];
  const tied = all.length > 1 && all[1].score === all[0].score && all[1].strength === all[0].strength;
  if (f.minutes === 0 || all[0].score < FLOOR || tied) {
    const evidence = [ev("Prompts", thousands(f.prompts)), ev("Active days", thousands(f.activeDays))];
    if (f.minutes === 0 && f.promptsWithoutSession > 0) evidence.push(ev("Agent records", "gone"));
    return { id: "open-sky", evidence, scores: ranked };
  }
  return { id: all[0].id as Recap["archetype"]["id"], evidence: all[0].evidence, scores: ranked };
}
