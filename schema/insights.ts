import type { LocalDateTime } from "./recap";

export type AgentCli = "claude" | "codex";

/** PERSONAL when personal is true. Hide personal text uses the rules' line in its place. */
export interface AgentLine {
  text: string;
  personal: boolean;
  /** Scene notes only. Fact-pack keys include their scope within the recap identified by the slot. */
  factKeys?: string[];
}

/** The page publishes this identity in the `wywo-recap` JSON slot beside its recap. */
export interface InsightsRecap {
  generatedAt: LocalDateTime;
  /** SHA-256 of the recap JSON excluding generatedAt and engine.scanMs, also used in the cache key. */
  hash: string;
}

/** SAFE. Estimates the agent-written share of eligible user-role messages in the sampled sessions. */
export interface SampledVoices {
  method: "agent-sample";
  /**
   * The receiving CLIs whose sessions the range covers. Each listed CLI
   * returned valid labels for all of its batches. A failed or timed-out
   * batch excludes that CLI and its messages from the estimate.
   */
  agents: [AgentCli, ...AgentCli[]];
  /** Messages labelled by the listed CLIs, including explicit uncertain labels. */
  sampleSize: number;
  /** Messages the listed CLIs labelled uncertain (confidence below 0.7). */
  uncertain: number;
  /**
   * Whole percent (0–100). A 95% Wilson lower endpoint counting uncertain
   * messages as non-agent, multiplied by the calibration precision (0.94)
   * before rounding down. Harness labels count as non-agent.
   */
  lowPct: number;
  /**
   * Whole percent (0–100). A 95% Wilson upper endpoint counting uncertain
   * messages as agent, divided by the calibration recall (0.98) before
   * rounding up and capping at 100.
   */
  highPct: number;
}

/**
 * SAFE. Estimates the share of the person's messages that were corrections: the person stepping in because the
 * agent got it wrong. The person's own CLI judged each sampled message it labelled person, reading the agent's
 * message just before it. The only correction number the story shows; the rules' count is never shown.
 */
export interface SampledCorrections {
  method: "agent-sample";
  /** The receiving CLIs whose judgements the range covers. A CLI with a failed batch is left out whole. */
  agents: [AgentCli, ...AgentCli[]];
  /** Messages the listed CLIs labelled person (n). At least 60. */
  sampleSize: number;
  /** Of those, the ones the CLIs were unsure about (u). */
  uncertain: number;
  /**
   * Whole percent (0–100). The 95% Wilson lower endpoint of the messages judged corrections (c), multiplied by
   * 0.87 (precision over recall, 0.66 / 0.76) and rounded down.
   */
  lowPct: number;
  /**
   * Whole percent (0–100), at most 15 points above lowPct. The 95% Wilson upper endpoint of c + u, multiplied by
   * 0.87 and rounded up.
   */
  highPct: number;
}

/** What a pattern is about: how the person sets a task up, steers it, corrects it, hands it on, or what changed. */
export type PatternKind = "scopes" | "steers" | "corrects" | "delegates" | "changed";

/**
 * One way the person works with their agents, as their own agent read it in the sessions it had already received.
 * PERSONAL when personal is true. `route` is the CLI that read those sessions and wrote this.
 */
export interface AgentPattern {
  kind: PatternKind;
  title: string;
  body: string;
  personal: boolean;
  route: AgentCli;
}

/** Private story data. Share files only read the recap. */
export interface AgentInsights {
  schema: 2;
  tier: 0 | 1;
  /** Apply notes only when the current page has a `wywo-recap` hash and it matches. */
  recap: InsightsRecap;
  /**
   * The thread the notes follow (share-link/shared/synthesis.mjs). The story takes an agent's scene notes only when
   * this is the thread its own rules found for the recap, so no telling follows two threads.
   */
  threadId: string;
  /** Null leaves the rules' tagline in place. */
  tagline: AgentLine | null;
  /** Null leaves the rules' note in place, scene by scene, in story order; Two voices is a line in the fleet. */
  scenes: {
    sky: AgentLine | null;
    clock: AgentLine | null;
    out: AgentLine | null;
    fleet: AgentLine | null;
    trust: AgentLine | null;
    built: AgentLine | null;
    constellation: AgentLine | null;
  };
  /** The Detail View's opening in the agent's words, two or three sentences. Null leaves the rules' portrait. */
  portrait: AgentLine | null;
  /** At most 8, at most 4 from each agent. */
  patterns: AgentPattern[];
  /** PERSONAL. Only populated when project details were allowed. Labels are at most 120 characters. */
  projectSummaries: { label: string; summary: string }[];
  /**
   * Null keeps the rules' voices line. A sample range is omitted when no CLI
   * returned a complete set of labels or the range is wider than 15
   * percentage points. At 300 messages the sampling interval
   * alone spans up to about 12 points. This cutoff also bounds the effect of
   * uncertain labels and the calibration adjustment on a range we show.
   */
  voices: SampledVoices | null;
  /**
   * Absent when no CLI returned a complete set of judgements, fewer than 60 messages were labelled person, or the
   * range is wider than 15 percentage points. Then Trust shows no correction number.
   */
  corrections?: SampledCorrections;
}

/**
 * The local page's `wywo-insights` slot. `ready` can arrive again when voices
 * or corrections arrive or the cache refreshes. `none` clears the notes.
 */
export type InsightsSlot =
  | { state: "none" | "pending" }
  | { state: "ready"; data: AgentInsights };
