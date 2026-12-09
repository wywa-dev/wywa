import * as F from "./format";
import { readers, type SampledCorrections } from "./insights";

/**
 * What Trust says (docs/SPEC.md, Trust and Light users). The red flickers and the count are interruptions, from session
 * records. Corrections are only ever the smarter mode's sampled range, never placed on days and never a count; without
 * it Trust shows no correction number, and with no interruptions either it says nothing about corrections.
 */
export interface TrustCopy {
  /** The headline: the interruptions as a count that climbs with the flickers, or the correction range. */
  hero: { count: number } | { text: string } | null;
  /** In the headline's place when there is no headline. */
  statement: string | null;
  /** Under the headline, finishing its sentence. */
  label: string | null;
  /** One line under the label: what the flickers are, the corrections' range in red, or that no interruption is on record. */
  support: string | null;
  /** Whether the support is the corrections' range, drawn in red. */
  supportIsRange: boolean;
  /** The note's caveat: how far the numbers can be trusted, in one short sentence. */
  honesty: string | null;
  /** What left the frame for Read as text: the estimate in full, and what the flickers are when the range took their line. */
  more: string[];
}

/** What the agent records cover: the whole period, only its recent part (`coverage.partial`), or nothing. */
export type Records = "full" | "partial" | "gone";

export const FLICKERS = "Each red flicker is one of them.";
/** What the flickers are, said where the frame's line about them is not beside it: interruptions, never corrections. */
export const FLICKERS_SAID = "Each red flicker is a time you stopped an agent mid-turn.";
export const NEEDS_SMARTER = "Corrections need the smarter mode.";

export function trustCopy(interruptions: number, corrections: SampledCorrections | null | undefined, records: Records, multiMachine = false): TrustCopy {
  const c = corrections ?? null;
  const words = c && correctionWords(c);
  const scope = multiMachine ? " on this machine" : "";
  /** Who read the sample: the note on the frame says how many messages, so this line never says it again. */
  const estimate = c ? `Each message in that sample was read by the agent that received it: ${readers(c)}.` : null;
  const short = c ? `Corrections estimated from ${F.int(c.sampleSize)} of your messages${scope}.` : null;
  if (interruptions > 0) {
    const label = `${F.plural(interruptions, "time", "times")} you stopped an agent mid-turn.`;
    if (!words) return { hero: { count: interruptions }, statement: null, label, support: FLICKERS, supportIsRange: false, honesty: NEEDS_SMARTER, more: [] };
    const support = `${words.range} of your messages${scope} corrected an agent${words.share ? `, ${words.share}` : ""}.`;
    return { hero: { count: interruptions }, statement: null, label, support, supportIsRange: true, honesty: short, more: [FLICKERS_SAID, estimate!] };
  }
  if (words)
    return {
      hero: { text: words.range },
      statement: null,
      label: words.share ? `of your messages${scope} were corrections, ${words.share}.` : `of your messages${scope} were corrections.`,
      support: "No interruptions on record.",
      supportIsRange: false,
      honesty: short,
      more: [estimate!],
    };
  /** Records that start late may have missed an interruption, so only a full record may say there was never one. */
  return { hero: null, statement: records === "full" ? "You never had to stop an agent." : "No interruptions on record.", label: null, support: null, supportIsRange: false, honesty: null, more: [] };
}

/**
 * The range as the page writes it, "14–22%", or "up to 6%" when no correction was seen; and "about 1 in 6" from its
 * midpoint, only when that share lies inside the range and is at most a half, so the words never say more than the range.
 */
export function correctionWords(c: SampledCorrections): { range: string; share: string | null } {
  const range = c.lowPct === 0 ? `up to ${c.highPct}%` : c.lowPct === c.highPct ? `${c.lowPct}%` : `${c.lowPct}–${c.highPct}%`;
  const mid = (c.lowPct + c.highPct) / 2;
  const every = Math.round(100 / mid);
  const inside = 100 / every >= c.lowPct && 100 / every <= c.highPct;
  return { range, share: c.lowPct > 0 && mid <= 50 && inside ? `about 1 in ${every}` : null };
}
