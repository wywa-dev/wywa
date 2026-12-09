/**
 * Versioned session-level export schema for merging agent histories from
 * multiple machines inside the engine (`wrapped export` -> `wrapped scan --import`).
 *
 * Privacy contract (binding):
 *   - No prompt text, assistant replies, tool arguments, shell commands, or
 *     file contents may ever appear in this document.
 *   - No absolute or relative file paths (`cwd`, edited file paths, worktree
 *     paths, history folders) or hostnames may ever appear in this document.
 *   - Every path- or text-derived 64-bit hash (`project.key` for git/dir/runtime,
 *     `pi-file-*` and `file-id-*` session/parent/T3 IDs, `fileKeys`, `fileEdits`,
 *     `contentDigest`, `msg.key`, `msg.fp`, `msg.restFp`, `msg.short`,
 *     `msg.loopKey`, `msg.template`, `first.alt`, `sent`, `sentHeads`,
 *     `sentShort`, `abortBefore`, `responses[].key`, `responseUpdates[].key`,
 *     `t3.messages[].key`) is keyed with a per-run random 128-bit salt
 *     (SipHash-2-4), so hashes cannot be reversed by guessing paths or short
 *     prompts.
 *   - `saltCheck` is a non-secret one-way check value derived from the salt so
 *     mismatched exports are refused instead of silently double-counting.
 *   - Export-level coverage counters (`homes`, `skippedRecords`, `truncatedRecords`)
 *     are recorded for the exported period; when a wider export is clipped to a
 *     narrower scan window on import, those coverage counters (and `coverage.partial`
 *     from oversized records, plus `engine.homesFound`) still reflect the exported
 *     period rather than the clipped sub-window.
 *   - Like `recap.json`, an export file holds resolved project labels and activity
 *     records and is private (written 0600), not something to share publicly.
 */

import type { LocalDate, SourceId, TokenCounts } from "./recap";

export const EXPORT_SCHEMA_VERSION = 1;

/** Lowercase 16-character hexadecimal encoding of a keyed 64-bit hash. */
export type HashHex = string;

export type ExportOrigin = "open" | "fork" | "subagent" | "scripted";

export type ExportWho = "person" | "agent" | "system";

export interface ExportExactWindow {
  fromMs: number;
  toMs: number;
}

export interface SessionExport {
  schema: typeof EXPORT_SCHEMA_VERSION;
  engineVersion: string;
  /** Random per-machine hex identifier stored next to wywa's own state (never a hostname). */
  machineId: string;
  /** True when the exporting OS filesystem folds path case (macOS/Windows); false on case-preserving Linux. */
  caseFolding?: boolean;
  /** Non-secret one-way check value of the per-run salt so mismatched imports are refused. */
  saltCheck: HashHex;
  period: { from: LocalDate; to: LocalDate; fromMs: number; toMs: number };
  /** Present when exported with `--exact-window`; omits clipping metadata and is only valid for this exact `[fromMs, toMs]` window. */
  exactWindow?: ExportExactWindow;
  /** Count of agent homes read per source on the exporting machine. */
  homes: Partial<Record<SourceId, number>>;
  /** Configured retention days per source, when known. */
  retentionDays?: Partial<Record<SourceId, number>>;
  /** True when T3 Code's database was read on the exporting machine. */
  appRecord: boolean;
  skippedRecords: number;
  truncatedRecords: number;
  /** Session IDs excluded locally (e.g. wywa's own calls or PTY probes). */
  excluded: { source: SourceId; sessionId: string }[];
  sessions: ExportedSession[];
  history: ExportedHistoryEntry[];
  t3?: ExportedT3Record;
}

export interface ExportedProject {
  /** Keyed canonical identity (bucket:*, label:*, or salted git:/dir:/runtime:). Never a path. */
  key: string;
  /** Project display label as shown in `Recap.projects`. PERSONAL. */
  label: string;
  /** Optional display group for sibling workspaces. PERSONAL. */
  group?: string;
  bucket: boolean;
  /** Outermost-to-innermost salted `dir:` ancestor identities for cross-machine folder/container reconciliation (also emitted for `git:` checkouts ending with their main root). */
  ancestors?: string[];
  /** Dotted-sibling salted `dir:` alias identities (e.g. `foo.worktrees` -> `foo`) for cross-machine reconciliation. */
  aliases?: string[];
  /** Case-folded NFC-normalised salted `dir:` or `runtime:` key for cross-OS merging when case or Unicode form differs. */
  foldedKey?: string;
  /** Case-folded NFC-normalised salted `dir:` ancestor identities for cross-OS merging. */
  foldedAncestors?: string[];
  /** Case-folded NFC-normalised salted `dir:` alias identities for cross-OS merging. */
  foldedAliases?: string[];
}

export interface ExportedMsg {
  /** UTC Unix epoch milliseconds. */
  ts: number;
  key: HashHex;
  sidechain?: boolean;
  quoted?: boolean;
  chatRelay?: boolean;
  machine?: string;
  fp?: HashHex;
  restFp?: HashHex;
  short?: HashHex;
  loopKey?: HashHex;
  template?: HashHex;
  correction?: boolean;
  /** Opening-message measurements for this prompt so clipping at the start edge stays exact. */
  first?: ExportedFirstMessage;
}

export interface ExportedFirstMessage {
  words: number;
  lines: number;
  structuredLines: number;
  alt: HashHex[];
}

export interface ExportedRedactedModel {
  family: "claude" | "gpt" | "gemini" | "other";
  version?: string;
  /** Salted 16-hex identifier derived from the raw model string so distinct unlisted models keep exact counts without leaking their names. */
  id: HashHex;
}

export type ExportedModel = string | ExportedRedactedModel;

export interface ExportedResponse {
  ts: number;
  key?: HashHex;
  model: number;
  tokens: TokenCounts;
}

/**
 * Compact activity record:
 *   [ts, "start" | "end" | "stop" | "other"]
 *   [ts, "msg", msgIndex]
 *   [ts, "tool" | "done", toolKindIndex]
 */
export type ExportedAct =
  | [number, "start" | "end" | "stop" | "other"]
  | [number, "msg" | "tool" | "done", number];

export interface ExportedSession {
  source: SourceId;
  id: string;
  /** Original session UUID for Pi/Oh My Pi sessions (for cross-machine deduplication). */
  dedupId?: string;
  /** Content hash of this session's measurements for cross-machine copy pairing. */
  contentHash: HashHex;
  /** Keyed content digest of the underlying transcript lines so same-ID files with different text stay distinct. */
  contentDigest?: HashHex;
  parent?: string;
  origin: ExportOrigin;
  originRule?: string;
  sampleRoute: boolean;
  project?: ExportedProject;
  msgs: ExportedMsg[];
  first: ExportedFirstMessage;
  sent: [HashHex, number][];
  sentHeads: [HashHex, number][];
  sentShort: [HashHex, number][];
  sentCalls: number[];
  interruptions: number[];
  abortBefore: [HashHex, number][];
  models: ExportedModel[];
  responses: ExportedResponse[];
  /** Timestamped usage updates for responses that streamed across multiple timestamps, for exact window clipping. */
  responseUpdates?: ExportedResponse[];
  toolCalls: number;
  spawns: number;
  commits: number;
  pullRequests: number;
  testRuns: number;
  /** Timestamps of spawn tool calls for exact window clipping. */
  spawnTs?: number[];
  /** Timestamped commit counts `[ts, count]` for exact window clipping. */
  commitTs?: [number, number][];
  /** Timestamped pull request counts `[ts, count]` for exact window clipping. */
  prTs?: [number, number][];
  /** Timestamped test run counts `[ts, count]` for exact window clipping. */
  testTs?: [number, number][];
  /** Keyed file identities for edited files (no paths). */
  fileKeys: HashHex[];
  /** Case-folded keyed file identities for cross-OS merges when any participating machine folds case. */
  fileKeysFolded?: HashHex[];
  /** Timestamped edited file keys `[fileKey, ts]` for exact window clipping. */
  fileEdits?: [HashHex, number][];
  /** Case-folded timestamped edited file keys `[fileKeyFolded, ts]` for cross-OS clipping. */
  fileEditsFolded?: [HashHex, number][];
  stack: Record<string, number>;
  /** Timestamped stack touches `[ts, tag, count]` for exact window clipping. */
  stackTs?: [number, string, number][];
  intervals: [number, number][];
  acts: ExportedAct[];
  bytes: number;
}

export interface ExportedHistoryEntry {
  source: SourceId;
  session: string;
  msg: ExportedMsg;
  /** Resolved non-bucket project label, when known. PERSONAL, never a path. */
  projectLabel?: string;
}

export interface ExportedT3Msg {
  /** Keyed message identity so distinct T3 messages at the same millisecond never collapse. */
  key: HashHex;
  ts: number;
  who: ExportWho;
  correction?: boolean;
}

export interface ExportedT3Session {
  startedBy: ExportWho;
  subagent?: boolean;
  parent?: string;
  messages: ExportedT3Msg[];
  stops: number[];
}

export interface ExportedT3Record {
  sessions: Record<string, ExportedT3Session>;
  unplaced: ExportedT3Msg[];
}
