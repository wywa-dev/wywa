import type { Beat } from "./beats";

/**
 * How long a beat holds its settled frame (owner, 4 December): max(1.0 s, 0.4 s + 0.2 s per word on the frame), counted
 * from the moment its last line has landed. Animation keeps today's speed; only the still hold before the words fade
 * grows.
 */
export const HOLD = { minMs: 1000, baseMs: 400, perWordMs: 200 };

/**
 * A scene's note, on its last beat, is read like its other words: as 64 characters' worth of words (a word as six
 * characters, its space included), whatever note it gets, so a beat's length never depends on which note it is given.
 */
export const NOTE_WORDS = Math.round(64 / 6);

export const holdMs = (words: number): number => Math.max(HOLD.minMs, HOLD.baseMs + HOLD.perWordMs * Math.max(0, words));

/** A number as the frame writes it, read as one word: "8,115", "4 h 38 min", "14–22%", "13:00", "20.8". */
const NUMBER = /^\d[\d,.:–%]*(\s*(h|min|deep))?$/;

/**
 * The words on a frame, from its hero, label and support: a number is one word however it is written ("4 h 38 min"
 * included), and so is a range. Notes and the labels drawn on the figure (hours, months, keys, names) are not counted.
 */
export function wordsOf(lines: (string | null | undefined)[]): number {
  let n = 0;
  for (const line of lines) {
    if (!line) continue;
    const s = line.replace(/(\d[\d,.:]*)\s+h\s+(\d+)\s+min/g, "$1h$2min").replace(/(\d[\d,.:]*)\s+(h|min|deep)\b/g, "$1$2");
    for (const w of s.split(/\s+/)) if (w && /[\p{L}\p{N}]/u.test(w)) n++;
  }
  return n;
}

/** Whether `s` is a number as the frame writes it. */
export const isNumber = (s: string) => NUMBER.test(s.trim());

/**
 * A beat's pace: how long its animation runs (`animMs`, today's length), when its label and support have arrived
 * (`readMs`, from the beat's start, while its hero may still be counting), when every line has landed (`settleMs`), the
 * lines its frame says (hero, label and support) and their words, and so how long it plays: long enough to give its
 * words `holdMs(words)` from the moment they can be read before they fade, and never shorter than its animation
 * (owner, 4 December: the hold starts once the label and support are in).
 */
export interface Pace {
  /** Words held for beyond those its lines say: a scene note's slot. */
  extra?: number;
  animMs: number;
  readMs: number;
  settleMs: number;
  lines: string[];
  words: number;
  fadeMs: number;
  ms: number;
}

export function paceOf(animMs: number, settleMs: number, lines: (string | null | undefined)[], fadeMs: number, readMs = settleMs, extra = 0): Pace {
  const said = lines.filter((l): l is string => !!l);
  const words = wordsOf(said) + extra;
  const read = Math.min(readMs, settleMs);
  const ms = Math.max(animMs, Math.ceil(read + holdMs(words) + fadeMs));
  return { ...(extra > 0 && { extra }), animMs, readMs: read, settleMs, lines: said, words, fadeMs, ms };
}

/** `p` for a scene's last beat: held as long again as its words and a scene note's slot need. */
export const withNote = (p: Pace): Pace => paceOf(p.animMs, p.settleMs, p.lines, p.fadeMs, p.readMs, (p.extra ?? 0) + NOTE_WORDS);

/**
 * `p` with lines that land after the rest have settled, at `atMs` from the beat's start (a note held back while the
 * page's startup hint shows): the frame's words are held from then, theirs included.
 */
export function paceFrom(p: Pace, atMs: number, lines: (string | null | undefined)[]): Pace {
  const said = [...p.lines, ...lines.filter((l): l is string => !!l)];
  const words = wordsOf(said) + (p.extra ?? 0);
  const read = Math.max(p.readMs, atMs);
  return { ...p, readMs: read, lines: said, words, ms: Math.max(p.animMs, Math.ceil(read + holdMs(words) + p.fadeMs)) };
}

/**
 * Where the added hold goes, in the beat's own time: as late as it can, just before the words fade (and never before
 * they have all landed). The animation plays as it always did up to there, light and drift included, so the frame that
 * holds is the one the beat always settled on.
 */
export const holdAt = (p: Pace) => Math.max(p.settleMs, p.animMs - p.fadeMs);

/**
 * The beat's own time at `t` ms into its paced length: as before up to `holdAt`; still there for the added hold; then
 * the rest of the animation as it was, so whatever the beat did in its last moments (its words fading, its stars leaving
 * for the next beat) it still does, and its last frame is the one it always ended on.
 */
export function heldTime(p: Pace, t: number): number {
  const extra = p.ms - p.animMs;
  const at = holdAt(p);
  if (extra <= 0 || t <= at) return t;
  return t <= at + extra ? at : t - extra;
}

/** `beat` played at `p.ms`: every part of it (stars, light and words) on the held time. */
export function held(beat: Beat, p: Pace): Beat {
  if (p.ms === p.animMs) return beat;
  const at = (t: number) => heldTime(p, t);
  return {
    textFadeMs: beat.textFadeMs,
    more: beat.more,
    fill: (t, out, rm) => beat.fill(at(t), out, rm),
    light: beat.light ? (t, rm) => beat.light!(at(t), rm) : undefined,
    text: (env, t, fade) => beat.text(env, at(t), fade),
  };
}
