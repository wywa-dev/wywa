import * as F from "./format";
import { readers, type SampledCorrections } from "./insights";

/**
 * What Trust says (docs/SPEC.md, Trust and Light users). The red flickers and the count are interruptions, from session
 * records. Corrections are only ever the smarter mode's sampled range, never placed on days and never a count; without
 * it Trust shows no correction number, and with no interruptions either it says nothing about corrections.
 */
export interface TrustCopy {
  /** Over the flickers; only when there are flickers. */
  heading: string | null;
  /** The headline: the interruptions as a count that climbs with the flickers, or the correction range. */
  hero: { count: number } | { text: string } | null;
  /** In the headline's place when there is no headline. */
  statement: string | null;
  /** Under the headline: the sentence it belongs to, then a quieter second line. */
  lines: [string, string | null] | null;
  /** How far the numbers can be trusted. */
  honesty: string | null;
}

/** What the agent records cover: the whole period, only its recent part (`coverage.partial`), or nothing. */
export type Records = "full" | "partial" | "gone";

export function trustCopy(interruptions: number, corrections: SampledCorrections | null | undefined, records: Records): TrustCopy {
  const c = corrections ?? null;
  const words = c && correctionWords(c);
  const estimate = c && `Corrections: an estimate from ${F.int(c.sampleSize)} of your messages to ${readers(c)}, each read by the agent that received it.`;
  if (interruptions > 0)
    return {
      heading: "Every red flicker is you stepping in.",
      hero: { count: interruptions },
      statement: null,
      lines: [`${F.plural(interruptions, "time", "times")} you stopped an agent mid-turn.`, words && (words.share ? `Corrections: ${words.share} of your messages, ${words.range}` : `Corrections: ${words.range} of your messages`)],
      honesty: estimate ?? "Corrections need the smarter mode.",
    };
  if (words)
    return {
      heading: null,
      hero: { text: words.range },
      statement: null,
      lines: [words.share ? `of your messages were corrections, ${words.share}.` : "of your messages were corrections.", "No interruptions on record."],
      honesty: estimate,
    };
  /** Records that start late may have missed an interruption, so only a full record may say there was never one. */
  return { heading: null, hero: null, statement: records === "full" ? "You never had to stop an agent." : "No interruptions on record.", lines: null, honesty: null };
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
