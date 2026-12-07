import type { Recap } from "../schema/recap";
import { generate, type GenOptions, type SourcePlan } from "./gen";

/**
 * Made-up people who work with their agents in ways a reader could tell apart, for checking that the story tells
 * them apart too. `traits` is how each one works, as the generators are told to make them and never as measured
 * from a recap. Two pairs are twins: the same seed and the same headline numbers, and opposite habits.
 */
export interface Traits {
  /** Where the agents' time alone falls: mostly between midnight and 06:00, or not at all. */
  night: boolean;
  /** How the person leaves them: for long stretches, in short gaps, or never. */
  away: "long" | "short" | "never";
  /** Whether the person often stops a run. */
  stops: boolean;
  /** How many run at once: one, several every day, or several on one day only. */
  fleet: "one" | "many" | "spike";
  /** Whether agents start much of the work themselves. */
  dispatch: boolean;
  /** Whether the agents' records cover the year, or only its last 30 days under a year of prompts. */
  records: "full" | "partial";
  /** How the year moved: more at once with no more alone, or not at all. */
  arc: "none" | "hands";
}

export interface Persona {
  name: string;
  /** The other of a pair with the same headline numbers. */
  twin?: string;
  traits: Traits;
  options: GenOptions;
}

const YEAR: SourcePlan[] = [{ id: "claude-code", share: 1, keep: "all" }];
const QUIET = { corrections: 0.01, interruptions: 0.004, stopped: 0.004, agentStarted: 0.04, subagents: 0.04, depth: 2, families: ["claude"], models: 2, voices: { agent: 0.02, uncertain: 0.02 } } satisfies GenOptions;
const base: Traits = { night: false, away: "short", stops: false, fleet: "one", dispatch: false, records: "full", arc: "none" };

export const PERSONAS: Persona[] = [
  {
    name: "night-leash", twin: "day-relay",
    traits: { ...base, night: true, away: "long" },
    options: { ...QUIET, sources: YEAR, prompts: 4200, peak: 1, peakDaySessions: 3, typical: 1, alone: 0.6, overnight: 0.72, stretches: 0.88, runMinutes: 420, medianRun: 14, p90Run: 95 },
  },
  {
    name: "day-relay", twin: "night-leash",
    traits: { ...base, away: "short" },
    options: { ...QUIET, sources: YEAR, prompts: 4200, peak: 1, peakDaySessions: 3, typical: 1, alone: 0.6, overnight: 0, stretches: 0.06, runMinutes: 44, medianRun: 5, p90Run: 14 },
  },
  {
    name: "steady-fleet", twin: "one-big-day",
    traits: { ...base, away: "never", fleet: "many" },
    options: { ...QUIET, sources: YEAR, prompts: 5200, peak: 8, peakDaySessions: 36, typical: 6, alone: 0, runMinutes: 150, medianRun: 8 },
  },
  {
    name: "one-big-day", twin: "steady-fleet",
    traits: { ...base, away: "never", fleet: "spike" },
    options: { ...QUIET, sources: YEAR, prompts: 5200, peak: 8, peakDaySessions: 36, typical: 1, alone: 0, runMinutes: 150, medianRun: 8 },
  },
  {
    name: "hawk",
    traits: { ...base, stops: true },
    options: { ...QUIET, sources: YEAR, prompts: 6100, peak: 1, peakDaySessions: 3, typical: 1, alone: 0.22, overnight: 0.03, stretches: 0.1, runMinutes: 70, medianRun: 5, interruptions: 0.2, stopped: 0.17 },
  },
  {
    name: "dispatcher",
    traits: { ...base, fleet: "many", dispatch: true },
    options: { ...QUIET, sources: YEAR, prompts: 3800, peak: 3, peakDaySessions: 40, typical: 3, alone: 0.42, overnight: 0.08, stretches: 0.3, runMinutes: 160, medianRun: 9, agentStarted: 0.85, subagents: 0.45, depth: 5 },
  },
  {
    name: "claude-30",
    traits: { ...base, records: "partial" },
    options: { ...QUIET, sources: [{ id: "claude-code", share: 1, keep: 30 }], prompts: 3600, peak: 1, peakDaySessions: 3, typical: 1, alone: 0.36, overnight: 0.04, stretches: 0.32, runMinutes: 95, medianRun: 7, drift: true },
  },
  {
    name: "more-hands",
    traits: { ...base, away: "never", fleet: "many", arc: "hands" },
    options: { ...QUIET, sources: [{ id: "claude-code", share: 0.5, keep: 30 }, { id: "codex", share: 0.5, keep: "all" }], families: ["claude", "gpt"], prompts: 7400, load: 11, peak: 9, peakDaySessions: 30, typical: 4, alone: 0, runMinutes: 60, medianRun: 4, arc: { parallel: [0.3, 1.9] } },
  },
];

/** Each persona's recap for `seeds` seeds: twins share a seed, so they share their headline numbers. */
export function personaRecaps(seeds = 1): { name: string; seed: number; persona: Persona; recap: Recap }[] {
  const pair = (p: Persona) => [p.name, p.twin ?? p.name].sort()[0];
  return PERSONAS.flatMap((persona) => Array.from({ length: seeds }, (_, k) => {
    const seed = 0x9e37 + 7919 * k + 104729 * PERSONAS.findIndex((p) => p.name === pair(persona));
    return { name: persona.name, seed, persona, recap: generate(seed, persona.options) };
  }));
}
