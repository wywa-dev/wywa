/**
 * The recap document: the only thing that crosses from the engine to the story,
 * the share renderer and the score.
 *
 * The engine writes one JSON file that matches `Recap`. Everything downstream
 * reads nothing else. Change this file first, then every side.
 *
 * Privacy classes, used by the hide-personal switch and the share files:
 *   SAFE     numbers, dates, model ids and fixed labels. May appear in share files.
 *   PERSONAL names from the person's machine (project folders, tool names).
 *            Shown on their own screen; never in a share file or a link.
 * Nothing in this document may contain prompt text, file contents, tool output,
 * code, secrets, absolute paths or the text of any message.
 *
 * v1 (2026-11-24) is the "while you were away" story: what ran, not what you
 * typed. v0's voice section, catchphrases, second act, roast, awards, streak,
 * model timeline, shell commands and languages are gone.
 */

export const RECAP_SCHEMA_VERSION = 1;

export type SourceId = "claude-code" | "codex" | "t3" | "pi" | (string & {});

/** ISO 8601 with offset, in the machine's local zone at scan time. */
export type LocalDateTime = string;
/** YYYY-MM-DD in the machine's local zone. */
export type LocalDate = string;

export interface Recap {
  schema: typeof RECAP_SCHEMA_VERSION;
  generatedAt: LocalDateTime;
  /** SAFE. */
  engine: { version: string; scanMs: number; bytesRead: number; filesRead: number; homesFound: number; machines?: number };
  /** What was asked for and what the data covers. SAFE. */
  period: { from: LocalDate; to: LocalDate; firstActivity: LocalDate; lastActivity: LocalDate };
  /** How much of the period each kind of record covers. SAFE. */
  coverage: Coverage;
  sources: SourceSummary[];
  totals: Totals;
  /** SAFE. */
  models: ModelUsage[];
  /** Your light: when you sent prompts. SAFE. */
  rhythm: Rhythm;
  /** Their light: when agents worked, and how much of it without you. SAFE. */
  agentWork: AgentWork;
  /** Where you stepped in. SAFE. */
  trust: Trust;
  fleet: Fleet;
  /** Who wrote the messages your agents received. SAFE. */
  voices: Voices;
  /** At most 12, the most alone minutes first. */
  projects: ProjectUsage[];
  shipping: Shipping;
  archetype: Archetype;
  /** Monthly work and dated model generations. All SAFE. */
  timeline: Timeline;
}

/**
 * Claude Code deletes session transcripts after 30 days by default but keeps
 * prompt history (`history.jsonl`) much longer. So prompts can cover the year
 * while agent work covers only what is still on disk. The story says so.
 */
export interface Coverage {
  /** Earliest day with a prompt on record, from any source. */
  promptsFrom: LocalDate;
  /** Earliest day with agent work on record (session transcripts), from any source. */
  agentWorkFrom: LocalDate;
  /** True when some source has prompts on days before its session records begin, or oversized records were skipped. */
  partial: boolean;
  /** Prompts whose session record is gone; counted in totals.prompts, absent from every agent-work field. */
  promptsWithoutSession: number;
  /** Records skipped because they exceeded an adapter's per-record size cap; marks coverage partial. */
  skippedRecords?: number;
  /** Prompt or text records truncated at an adapter's per-record text cap before authorship. */
  truncatedRecords?: number;
}

/**
 * One entry per client. The `t3` entry is T3 Code's own record of sessions
 * that also appear under `claude-code`, `codex` or `pi`. Use `totals.sessions`
 * to count each top-level session once.
 */
export interface SourceSummary {
  id: SourceId;
  /** Agent homes of this kind that were read, for example 3 Claude Code homes. */
  homes: number;
  sessions: number;
  promptsFrom: LocalDate;
  /** Earliest day this source still has session records for; absent when it has prompt history but no sessions. */
  sessionsFrom?: LocalDate;
  /** Earliest day this source has recorded agent work; absent when it has prompt history only. */
  agentWorkFrom?: LocalDate;
  /** Days the client keeps session records, when its config says so (Claude Code's `cleanupPeriodDays`, 30 by default). */
  retentionDays?: number;
  lastActivity: LocalDate;
  /** Merged recaps only: machines with this source's sessions in the period. */
  machinesWithRecords?: number;
  /** Merged recaps only: machines with this source's prompts in the period but none of its sessions. */
  machinesWithoutRecords?: number;
}

/** All SAFE. */
export interface Totals {
  /** Messages the person typed, from session records and prompt history, each counted once. */
  prompts: number;
  /** Top-level sessions, whoever started them. */
  sessions: number;
  /**
   * Subagents whose own record is on disk for the period. Counts Claude Code transcripts
   * under `<session>/subagents/`, Codex sessions whose source names a subagent, and Pi
   * sessions in a Pi extension's subagent folders, each once.
   * The count every surface gives as subagents.
   */
  subagentSessions: number;
  /** Top-level sessions that another agent or harness started (excluding scripted runs). */
  agentStartedSessions: number;
  /** Top-level sessions driven by scripts, batch eval runners, or headless automation. */
  scriptedSessions?: number;
  toolCalls: number;
  tokens: TokenCounts;
  /** Days with a prompt or with agent work. */
  activeDays: number;
  projects: number;
}

/** `input` excludes cache reads. `reasoning` is already included in `output`. */
export interface TokenCounts {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
}

export interface ModelUsage {
  /** Raw model id as logged, for example "claude-opus-5-5". */
  id: string;
  /** "claude" | "gpt" | "gemini" | "other". */
  family: string;
  sessions: number;
  /** Pi records and sources that used this model in sessions eligible for the smarter mode. */
  sources?: SourceId[];
  tokens: TokenCounts;
  firstUsed: LocalDate;
  lastUsed: LocalDate;
}

export interface Timeline {
  /** One row per local calendar month of the period, oldest first. */
  months: TimelineMonth[];
  /**
   * Earliest recorded use days that can be dated: undated if the earliest use falls in an
   * expired source's first 14 days (unless another source on that day had 14 earlier days),
   * and dated on a non-expired source's earliest day when any source using the generation had
   * 14 earlier calendar days of coverage.
   */
  generations: ModelGeneration[];
  /** Months with prompts, oldest first. Prompt history names a folder, so these run back past the session records. */
  chapters?: PromptChapter[];
}

/** One month of prompts, from session records and prompt history alike. */
export interface PromptChapter {
  /** Local YYYY-MM. */
  month: string;
  prompts: number;
  /** PERSONAL. The projects most of them went to, at most three, most prompts first. */
  projects: { label: string; prompts: number }[];
}

export interface TimelineMonth {
  /** Local YYYY-MM. */
  month: string;
  /** Work across all sessions, with overlapping present minutes counted once. */
  all: TimelineRow;
  /** Exact union over non-expired comparable sources when another source expired mid-window. */
  comparable?: TimelineRow;
  sources: Partial<Record<SourceId, TimelineRow>>;
}

export interface TimelineRow {
  /** Sum over sessions and subagents, split at the month boundary. */
  agentMinutes: number;
  /** Wall-clock minutes with both agent work in this row and a presence window. */
  presentMinutes: number;
  /** The full length of the longest run that started in this row's month. */
  longestRunMinutes: number;
  /** Null when the longest run is less than one minute. */
  longestRunStartedAt: LocalDateTime | null;
  maxParallel: number;
  /** Local days with at least one prompt. */
  activeDays: number;
  /** The `all` row only: agent-work minutes outside every presence window. */
  aloneMinutes?: number;
  /** The `all` row only: prompts sent in the month. */
  prompts?: number;
}

export interface ModelGeneration {
  family: "claude" | "gpt" | "gemini";
  version: string;
  label: string;
  firstUsed: LocalDate;
  sessions: number;
}

export interface Rhythm {
  /** Prompts per weekday and local hour: 7 rows, Monday first, each of length 24. */
  promptsByWeekdayHour: number[][];
  /** One entry per day of the period, oldest first, zero-filled. Every `byDay` array in this file uses these dates. */
  promptsByDay: { date: LocalDate; prompts: number }[];
  busiestDay: { date: LocalDate; prompts: number };
  /** The prompt with the latest clock time between 00:00 and 05:00 local, if any; ties go to the most recent date. */
  latestNight?: { at: LocalDateTime };
  firstPrompt: { at: LocalDateTime };
}

/**
 * A minute of agent work is a wall-clock minute in which at least one session
 * was working: between a message reaching it and its last record of that turn.
 * The person is "present" from each prompt or interruption they send until
 * `presenceWindowMinutes` later. A minute of work outside every presence
 * window is a minute "alone". Covers `coverage.agentWorkFrom` onwards only.
 */
export interface AgentWork {
  presenceWindowMinutes: number;
  /** Wall-clock minutes with at least one agent working. When 0, `longestRun`, `fleet.peakParallel.at` and `fleet.peakDay.date` hold zeros and the period start, and must not be shown. */
  minutes: number;
  /** Of those, minutes with the person not present. */
  minutesAlone: number;
  /** Alone minutes between 00:00 and 06:00 local. */
  minutesAloneOvernight: number;
  /** Sum over sessions of minutes worked; larger than `minutes` when agents overlap. */
  minutesSummed: number;
  /** Aligned with rhythm.promptsByDay. */
  byDay: { minutes: number; minutesAlone: number }[];
  /** Alone minutes per weekday and local hour: 7 rows, Monday first, each of length 24. */
  aloneByWeekdayHour: number[][];
  /** The longest stretch one session worked with no prompt from the person. */
  longestRun: RunDetail;
  medianRunMinutes: number;
  /** How long runs last and what ends them. Absent in recaps before 6 December. */
  runs?: RunStats;
  /** Runs that tell the year better than the longest where it turns on time away or the night; never the longest itself. */
  standoutRuns?: { unattended?: RunDetail; overnight?: RunDetail };
  /** Every tool call on record, by kind, most first. */
  toolMix?: ToolUse[];
  /** Stretches of 30 minutes or more alone: a pause of up to 5 minutes joins two pieces, a prompt never does. */
  unattended?: {
    stretches: number;
    minutes: number;
    minutesOvernight: number;
    medianMinutes: number;
    /** The longest, at most 12. */
    longest: UnattendedStretch[];
  };
}

export interface UnattendedStretch {
  startedAt: LocalDateTime;
  endedAt: LocalDateTime;
  minutes: number;
  minutesOvernight: number;
  /** Sessions and subagents that worked in it. */
  sessions: number;
  maxParallel: number;
  toolCalls: number;
  toolMix: ToolUse[];
  /** PERSONAL. The project its sessions worked in longest, or empty. */
  projectLabel: string;
  /** The agent whose own sessions made up all of it. Never Pi. */
  route?: SourceId;
}

/** Tool calls of one kind: "read" | "edit" | "shell" | "search" | "web" | "agent" | "other". */
export interface ToolUse {
  kind: string;
  calls: number;
}

export interface RunDetail {
  minutes: number;
  /** Of those, minutes outside every presence window. */
  minutesAlone: number;
  toolCalls: number;
  source: SourceId;
  startedAt: LocalDateTime;
  /** The recorded end instant, at or after `startedAt`. May be absent in older recaps or when there is no run. */
  endedAt?: LocalDateTime;
  /** Tool kinds in call order, at most 200: "read" | "edit" | "shell" | "search" | "web" | "agent" | "other". SAFE. */
  toolKinds: string[];
  /** PERSONAL. */
  projectLabel: string;
  toolMix?: ToolUse[];
  /** The person's next prompt, the person stopping the agent, or the work going quiet. */
  endedBy?: "prompt" | "stop" | "quiet";
  /** Of the minutes alone, those between 00:00 and 06:00 local. */
  minutesAloneOvernight?: number;
  /** The most sessions and subagents working at once during the run, this one included. */
  maxParallel?: number;
  /** The agent whose own sessions made up the run, when they passed its route's allowlist. Never Pi. */
  route?: SourceId;
}

/** A run is a stretch one session worked with no prompt or stop from the person in between. */
export interface RunStats {
  count: number;
  medianMinutes: number;
  /** Nine in ten runs last this long or less. */
  p90Minutes: number;
  /** Runs under 2, 10, 30 and 120 minutes, then the rest (no `underMinutes`). */
  bins: { underMinutes?: number; runs: number; minutes: number; minutesAlone: number }[];
  endedBy: { prompt: number; stop: number; quiet: number };
  medianStoppedMinutes: number;
  /** Runs of a minute or more with the person away for more than half of them. */
  mostlyAlone: number;
}

/**
 * Both rates divide by prompts in sessions that still have records, so both
 * cover `coverage.agentWorkFrom` onwards, as do `voices` and `fleet`.
 */
export interface Trust {
  /** Prompts that push back on what the agent just did, found by fixed rules. */
  corrections: { count: number; rate: number; byDay: number[] };
  /** Times the person stopped an agent mid-turn. */
  interruptions: { count: number; rate: number; byDay: number[] };
}

/** SAFE except where marked. */
export interface Fleet {
  /**
   * Sessions working at once: inside a turn, between a message reaching them and their last record of it.
   * Open but idle sessions don't count, so more `peakDay.sessions` spans can overlap than `sessions`.
   * `sessionIds` are the `id`s in `peakDay.sessions` that were working at `at`; draw those as the peak.
   */
  peakParallel: { sessions: number; at: LocalDateTime; sessionIds: number[]; scripted?: number };
  /** Most sessions working at once, per day, aligned with rhythm.promptsByDay. */
  maxParallelByDay: number[];
  /**
   * Calls to a tool that starts another agent (Agent, Task, spawn_agent, T3 Code's delegate_task,
   * Pi's subagent_spawn and subagent, also MCP-prefixed), in every session and subagent. Not a count
   * of sessions: a delegation starts a whole session, already among `totals.agentStartedSessions`.
   * No surface shows it; show `totals.subagentSessions` as subagents.
   */
  subagentsSpawned: number;
  /** Longest chain of a session starting a session. 1 means nothing was started by an agent. */
  deepestDelegation: number;
  /** Sessions and subagents working on each day, aligned with rhythm.promptsByDay. */
  sessionsByDay?: number[];
  /** Of those, the ones another agent or harness started. */
  agentStartedByDay?: number[];
  peakDay: {
    date: LocalDate;
    /** Every session active on this day, including sessions outside the drawing cap. */
    total: number;
    /** Sessions started by the person (or remainder when startedByScript/startedByUnknown are absent). */
    startedByPerson: number;
    startedByAgents: number;
    startedByScript?: number;
    startedByUnknown?: number;
    /** At most 500 sessions for drawing the fleet. */
    sessions: FleetSession[];
  };
}

export interface FleetSession {
  /** Index in this array. */
  id: number;
  start: LocalDateTime;
  end: LocalDateTime;
  source: SourceId;
  kind: "session" | "subagent";
  startedBy: "person" | "agent" | "script" | "unknown";
  /** `id` of the session that started this one, when the record links them. */
  parent?: number;
  /** How startedBy was decided. */
  decidedBy: "app-record" | "structure" | "rules";
}

/**
 * User-role messages split by who wrote them, leaving out prompts from scripted
 * launches (`codex exec`, `claude -p`). Rules are uncertain, so the story shows
 * the agents' share as a range: from agent / all to (agent + uncertain) / all.
 */
export interface Voices {
  person: number;
  agent: number;
  uncertain: number;
  /** Share of all user-role messages decided by an app's own record rather than rules, 0 to 1. */
  appRecordShare: number;
}

export interface ProjectUsage {
  /** Folder name of the working directory, never the full path. PERSONAL. */
  label: string;
  /**
   * Display group shared by rows that belong to one local app or folder group
   * (e.g. sibling runtime agent workspaces). Personal listing surfaces merge rows
   * with the same group and `totals.projects` counts distinct groups; smarter-mode
   * packs keep each row separate.
   */
  group?: string;
  sessions: number;
  prompts: number;
  /** All agent minutes in this project, alone or not. */
  minutes: number;
  minutesAlone: number;
  firstActivity: LocalDate;
  lastActivity: LocalDate;
  /** Sources with sessions that passed the smarter mode's route allowlist. Without this field the facts pack withholds the label. */
  sources?: SourceId[];
  /**
   * Tier 1 extras (v1, 26 November), for the facts pack the person's own agent reads.
   * Inferred locally from file types and manifest names the agents touched, e.g. ["rust", "typescript", "swift"];
   * lowercase, at most 6, most-used first. Never a file path or file content.
   */
  stack?: string[];
  /** Tool calls in this project by kind ("read" | "edit" | "shell" | "search" | "web" | "agent" | "other"), most first. */
  toolMix?: { kind: string; calls: number }[];
  /** Shipping counted from this project's commands, with the same rules as `Recap.shipping`. */
  shipping?: Shipping;
}

/** Best effort, counted from the commands agents ran. All SAFE. */
export interface Shipping {
  commitsByAgents: number;
  pullRequestsOpened: number;
  testRuns: number;
  filesEdited: number;
}

/**
 * The name the constellation gets: how the person works with agents, scored
 * from fleet, trust and agent-work measurements only. Never from words.
 */
export interface Archetype {
  /** Stable id, one of ARCHETYPE_IDS. SAFE. */
  id: ArchetypeId;
  /** The measurements that earned it, in the order to show them. SAFE. */
  evidence: { label: string; value: string }[];
  /** The eight scored archetypes' scores, 0 to 1, highest first. `open-sky` is never scored: it is given when none reaches the floor. SAFE. */
  scores: { id: ArchetypeId; score: number }[];
}

export const ARCHETYPE_IDS = [
  "foreman",
  "night-shift",
  "free-rein",
  "hawk",
  "delegator",
  "marathoner",
  "sprinter",
  "polyglot",
  /** Given when nothing else scores at least the floor, or there is no agent work on record. */
  "open-sky",
] as const;
export type ArchetypeId = (typeof ARCHETYPE_IDS)[number];
