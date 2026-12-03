import type { Beat, Env } from "./beats";
import { audit } from "./type";

/**
 * The story's words as text, for screen readers and the text version: every string a beat draws, read from the type
 * layer's audit (`type.ts`), so the text says exactly what the canvas shows. A beat's words are the ones it draws once
 * settled, 420 ms before its end, where the checks read them (`scripts/check.ts`) and every count has landed, as drawn
 * with motion: reduced motion changes when words arrive and leave, never what they say.
 */
export const SETTLE_BEFORE_END_MS = 420;
/** How finely `settleMs` looks for the moment a beat's words have landed. */
const SCAN_MS = 250;
const STEP_MS = 50;

export const settledAt = (beatMs: number) => Math.max(0, beatMs - SETTLE_BEFORE_END_MS);

type Draw = { s: string; y0: number; y1: number };
type Wrap = { whole: string; lines: string[] };

/** Short labels that make a list when three or more of a kind are drawn in a row: month names or initials, and hours. */
const KINDS: [string, RegExp][] = [
  ["month", /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/],
  ["initial", /^[A-Z]$/],
  ["hour", /^\d{2}:\d{2}$/],
];
const kindOf = (s: string) => KINDS.find(([, re]) => re.test(s))?.[0] ?? "";

/**
 * What a beat drew, in drawing order, as a reader reads it: a text wrapped onto several lines, or set apart in pieces
 * on one line, is its whole sentence, once; three or more labels of one kind in a row at one size (month initials,
 * hour marks) are one list. Any other label stands alone, so "you" never joins the months.
 */
export function itemsOf(draws: Draw[], wraps: Wrap[]): string[] {
  const out: { s: string; label: string }[] = [];
  const wholes = new Set<string>();
  for (const d of draws) {
    const wrap = wraps.find((w) => w.lines.includes(d.s));
    if (wrap) {
      if (!wholes.has(wrap.whole)) out.push({ s: wrap.whole, label: "" });
      wholes.add(wrap.whole);
      continue;
    }
    const kind = kindOf(d.s);
    out.push({ s: d.s, label: kind && `${kind}@${Math.round(d.y1 - d.y0)}` });
  }
  const items: string[] = [];
  for (let i = 0; i < out.length; ) {
    let j = i + 1;
    while (out[i].label && j < out.length && out[j].label === out[i].label) j++;
    items.push(j - i >= 3 ? out.slice(i, j).map((o) => o.s).join(", ") : out[i].s);
    if (j - i < 3) j = i + 1;
    i = j;
  }
  return items;
}

/** The words a beat draws `t` ms into it, as the checks count them: alpha above 0.05. The audit is left as it was. */
export function wordsAt(beat: Beat, env: Env, t: number): string[] {
  const saved = { on: audit.on, draws: audit.draws.splice(0), wraps: audit.wraps.splice(0) };
  audit.on = true;
  try {
    beat.text(env, t, 1);
    return itemsOf(audit.draws.filter((d) => d.a > 0.05), audit.wraps);
  } finally {
    audit.on = saved.on;
    audit.draws.splice(0, audit.draws.length, ...saved.draws);
    audit.wraps.splice(0, audit.wraps.length, ...saved.wraps);
  }
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((s, i) => s === b[i]);

/**
 * When a beat first draws its settled words, `final`, in ms into it: from then its counts have landed. Looked for every
 * SCAN_MS, then narrowed to STEP_MS. A beat that never draws them all at once (one leaving as another arrives) is said
 * when it settles.
 */
export function settleMs(beat: Beat, env: Env, beatMs: number, final: string[]): number {
  const end = settledAt(beatMs);
  let lo = -1;
  let hi = -1;
  for (let t = 0; t <= end; t = Math.min(end, t + SCAN_MS)) {
    if (same(wordsAt(beat, env, t), final)) {
      hi = t;
      break;
    }
    lo = t;
    if (t === end) break;
  }
  if (hi < 0) return end;
  while (lo >= 0 && hi - lo > STEP_MS) {
    const mid = Math.round((lo + hi) / 2);
    if (same(wordsAt(beat, env, mid), final)) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** A beat's words not already said by the beats before it in its scene: axis labels and honesty lines are said once. */
export function fresh(items: string[], before: string[][]): string[] {
  const said = new Set(before.flat());
  return items.filter((s) => !said.has(s));
}

/** A number as the story writes it: "8,115", "12.2", "13:00", "14–22%", compact "1.5M", "4 h 38 min", "4 deep". */
const NUMBER = /^\d[\d,.:–%]*[KMBT]?(\s+(h|min|deep|\d+))*$/;

/** Words as phrases: a number runs on into the label that follows it, "8,115" into "prompts you sent this year." */
export function phrases(items: string[]): string[] {
  const out: string[] = [];
  items.forEach((s, i) => (i > 0 && NUMBER.test(items[i - 1]) && !NUMBER.test(s) ? (out[out.length - 1] += ` ${s}`) : out.push(s)));
  return out;
}

/** Words as one line to speak: its phrases, each its own sentence unless it already ends one. */
export function spoken(items: string[]): string {
  return phrases(items).reduce((all, s, i, ps) => (i === 0 ? s : /[.!?…:,]$/.test(ps[i - 1]) ? `${all} ${s}` : `${all}. ${s}`), "");
}
