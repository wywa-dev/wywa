import type { Trend, YearMonth } from "./year.mjs";

export const NOTE_SCENES: readonly ["sky", "clock", "out", "fleet", "trust", "built", "constellation"];
export type NoteScene = (typeof NOTE_SCENES)[number];
export const NOTE_MAX: number;
/** Projects as the person sees them, rows sharing a display group merged; for display and the rules' measures only. */
export function projectGroups(projects: unknown): { label: string; prompts: number; sessions: number; minutes: number; minutesAlone: number }[];
/** The fact ids each scene already states on its frames. */
export const SCENE_STATES: Record<NoteScene, string[]>;
export const THREADS: readonly string[];
export type ThreadId = "night" | "leash" | "reins" | "dispatch" | "spike" | "fleet" | "haul" | "sprint" | "relay" | "close" | "shift" | "ledger" | "prompts" | "even";
export const OVERNIGHT: [number, number];

export function int(n: number): string;
export function pct(x: number): string;
export function clock(hour: number): string;
export function duration(minutes: number): string;
export function hours(minutes: number): string;
export function monthOf(key: string): string;
export function dayOf(date: string): string;

/** A run as the recap describes one (schema/recap.ts `RunDetail`). */
export interface Run {
  minutes: number;
  minutesAlone: number;
  toolCalls: number;
  source: string;
  startedAt: string;
  endedAt?: string;
  toolKinds: string[];
  projectLabel: string;
  toolMix?: { kind: string; calls: number }[];
  endedBy?: "prompt" | "stop" | "quiet";
  minutesAloneOvernight?: number;
  maxParallel?: number;
  route?: string;
}

/** The person's own numbers; null where the recap cannot say. */
export interface Measures {
  prompts: number;
  minutes: number;
  alone: number;
  aloneShare: number;
  overnight: number;
  nightShare: number;
  promptHour: number;
  aloneHour: number;
  awayShare: number | null;
  weekendPrompts: number;
  weekendAlone: number;
  runs: number | null;
  medianRun: number;
  p90Run: number | null;
  longestRun: number;
  longestRunAlone: number;
  shortRuns: number | null;
  runsPerDay: number | null;
  mostlyAlone: number | null;
  stops: number | null;
  stopShare: number | null;
  medianStopped: number | null;
  interruptions: number;
  stopMonth: { month: string; count: number } | null;
  workDays: number;
  peak: number;
  typical: number;
  peakDays: number;
  sessionsTypical: number;
  sessionsPeakDay: number;
  startedShare: number;
  deepest: number;
  subagents: number;
  stretches: number | null;
  stretchMinutes: number | null;
  stretchShare: number | null;
  stretchMedian: number | null;
  longestStretch: number | null;
  projects: number;
  topAlone: { label: string; share: number } | null;
  topPrompts: { label: string; share: number } | null;
  chapters: number;
  leadChanges: number;
  arc: { first: YearMonth; last: YearMonth; ratio: Trend; parallel: Trend; alone: Trend | null; aloneFirst: number | null; aloneLast: number | null; times: number } | null;
  partial: boolean;
  unrecorded: number;
  workFrom: string | null;
  promptsFrom: string | null;
  longest: Partial<Run>;
  standout: { unattended?: Run; overnight?: Run };
}
export function measuresOf(recap: unknown): Measures;

export interface Fact {
  id: string;
  kind: "count" | "pct" | "minutes" | "clock" | "date" | "month" | "ratio" | "trend";
  value: number | string;
  /** As the story writes it. */
  text: string;
  /** Who it is about: the person, the agents, or neither. */
  who?: "person" | "agents" | null;
  /** "agent" for one agent's own sessions only (its dossier); otherwise every agent's. */
  scope?: "agent";
  /** For a fact of one agent's own sessions, which agent. */
  agent?: string;
}
export function factsOf(recap: unknown, measures?: Measures): Fact[];
export function fixedFacts(): Fact[];

export function threadsOf(measures: Measures): { id: ThreadId; score: number }[];

export interface Spotlight {
  kind: "longest" | "unattended" | "overnight";
  run: Run;
}
export function spotlightOf(recap: unknown, threadId?: ThreadId): Spotlight;
export function evidenceOf(recap: unknown, threadId?: ThreadId, measures?: Measures): { label: string; value: string }[];

/** A scene's note. A personal one carries `safe`: what to show with personal text hidden, or null for nothing. */
export interface Note {
  text: string;
  personal: boolean;
  safe?: string | null;
}
export interface Pattern {
  id: string;
  title: string;
  body: string;
  personal: boolean;
}
export interface Synthesis {
  threadId: ThreadId;
  threads: { id: ThreadId; score: number }[];
  measures: Measures;
  notes: Record<NoteScene, Note | null>;
  /** Two or three sentences: how the person worked. */
  portrait: string[];
  patterns: Pattern[];
  spotlight: Spotlight;
  evidence: { label: string; value: string }[];
}
export function synthesize(recap: unknown): Synthesis;
export function noteText(note: Note | null | undefined, hide: boolean): string | null;
