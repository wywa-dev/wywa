import { FRAMES, NOTE, type Shape } from "./beats";
import { C_DIM, C_INK } from "./palette";
import * as T from "./type";

/**
 * Copy pass, polish round (proposal): every scene's words as one centred block. On the wide stage the block is centred
 * in the left column beside the figure; in portrait it is centred on the frame. The hero's baseline sits at one height
 * on every wide scene, and the label, support and note keep the same gaps everywhere.
 */
export const GEO = {
  wide: { cx: 490, width: 600, heroBase: 470, noteBase: FRAMES.wide[1] - 64 },
  portrait: { cx: 540, width: 900, heroBase: 430, noteBase: 1844 },
};
export const STYLE = {
  label: { wide: 44, portrait: 46, min: 34, alpha: 1, lead: 1.3 },
  support: { wide: 32, portrait: 34, min: 26, alpha: 0.8, lead: 1.32 },
  note: { size: NOTE.size, alpha: NOTE.alpha, lead: 1.4 },
};
/** Baseline to baseline: the hero's to the label's first line, the label's last to the support's first. */
export const GAP = {
  wide: { heroLabel: 108, labelSupport: 84 },
  portrait: { heroLabel: 100, labelSupport: 78 },
};

const g = (shape: Shape) => GEO[shape];
/** How wide a note may run: wider than the block above it, so a long coverage note keeps to few lines. */
const NOTE_W = { wide: 860, portrait: 960 };

let meter: CanvasRenderingContext2D | null | undefined;
function meterCtx(): CanvasRenderingContext2D | null {
  if (meter === undefined) meter = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  return meter;
}

function block(ctx: CanvasRenderingContext2D, shape: Shape, s: string | null | undefined, y: number, size: number, min: number, lead: number, alpha: number, color: string, lines: number, width = g(shape).width): number {
  if (!s) return 0;
  let f = T.fitWrap(ctx, s, size, min, 400, width, lines);
  // A word too long for the block (a project's own name) runs as wide as a note rather than being cut.
  if (f.lines.some((l) => l.endsWith("…")) && !s.includes("…")) f = T.fitWrap(ctx, s, size, min, 400, NOTE_W[shape], lines);
  if (f.lines.length > 1) T.joined(s, f.lines);
  if (alpha > 0.003) f.lines.forEach((l, k) => T.text(ctx, l, g(shape).cx, y + k * f.size * lead, { size: f.size, align: "center", alpha, color, rise: 8 }));
  return (f.lines.length - 1) * f.size * lead;
}

/**
 * The hero number, centred on its ink: sized once, for `sizeFor` (its final value unless a value it counts through is
 * wider), and placed so the final value's ink, not its digit cells, is centred, so a leading "1" doesn't sit off to the
 * right. A counting value keeps the final one's left edge, moving left only as far as it must to stay in the block.
 */
export function hero(ctx: CanvasRenderingContext2D, shape: Shape, value: string, widest: string, max: number, color: string, alpha: number, y = g(shape).heroBase, weight = 280, fitW = g(shape).width, sizeFor = widest): number {
  const size = Math.max(64, Math.min(max, Math.floor((max * fitW) / Math.max(1, T.numberWidth(ctx, sizeFor, max, weight)))));
  const total = T.numberWidth(ctx, widest, size, weight);
  const left = g(shape).cx - total / 2 - inkShift(ctx, widest, size, weight);
  const right = g(shape).cx + Math.max(fitW, total) / 2;
  T.number(ctx, value, Math.min(left, right - T.numberWidth(ctx, value, size, weight)), y, { size, weight, alpha, color, align: "left", rise: 10 });
  return size;
}

/** How far the ink's centre sits right of the digit cells' centre, for `str` drawn by T.number. */
function inkShift(ctx: CanvasRenderingContext2D, str: string, size: number, weight: number): number {
  ctx.font = T.font(weight, size);
  ctx.textAlign = "center";
  let cell = 0;
  for (let d = 0; d <= 9; d++) cell = Math.max(cell, ctx.measureText(String(d)).width);
  const chars = [...str];
  const widths = chars.map((ch) => (ch >= "0" && ch <= "9" ? cell : ctx.measureText(ch).width));
  const total = widths.reduce((a, b) => a + b, 0);
  if (!chars.length) return 0;
  const first = ctx.measureText(chars[0]);
  const last = ctx.measureText(chars[chars.length - 1]);
  const inkL = widths[0] / 2 - first.actualBoundingBoxLeft;
  const inkR = total - widths[widths.length - 1] / 2 + last.actualBoundingBoxRight;
  return (inkL + inkR) / 2 - total / 2;
}

/** A text hero (a name or the title): centred, one line. */
export function heroText(ctx: CanvasRenderingContext2D, shape: Shape, s: string, max: number, min: number, weight: number, color: string, alpha: number, y = g(shape).heroBase): number {
  const f = T.fitLine(ctx, s, max, min, weight, g(shape).width);
  T.text(ctx, f.s, g(shape).cx, y, { size: f.size, weight, align: "center", color, alpha, rise: 10 });
  return f.size;
}

/** Where the label's first baseline sits under a hero drawn at `heroBase`. */
export const labelY = (shape: Shape, heroBase = g(shape).heroBase) => heroBase + GAP[shape].heroLabel;

/** The hero's label: up to two lines. Returns where its last line's baseline sits. */
export function label(ctx: CanvasRenderingContext2D, shape: Shape, s: string | null | undefined, y: number, alpha: number, color = C_INK): number {
  const st = STYLE.label;
  return y + block(ctx, shape, s, y, shape === "wide" ? st.wide : st.portrait, st.min, st.lead, alpha * st.alpha, color, 2);
}

/**
 * The one supporting line, a fixed gap under the label's last line, on up to `lines` lines (a third only where a
 * project's own long name must never be cut). Returns where its last baseline sits.
 */
export function support(ctx: CanvasRenderingContext2D, shape: Shape, s: string | null | undefined, labelLast: number, alpha: number, color = C_INK, lines = 2): number {
  if (!s) return labelLast;
  const st = STYLE.support;
  const y = labelLast + GAP[shape].labelSupport;
  return y + block(ctx, shape, s, y, shape === "wide" ? st.wide : st.portrait, st.min, st.lead, alpha * st.alpha, color, lines);
}

/** Hero, label and support in one call, from the hero's baseline. */
export function stack(ctx: CanvasRenderingContext2D, shape: Shape, label_: { s: string | null | undefined; alpha: number; color?: string }, support_: { s: string | null | undefined; alpha: number; color?: string } | null, heroBase = g(shape).heroBase): number {
  const last = label(ctx, shape, label_.s, labelY(shape, heroBase), label_.alpha, label_.color);
  return support_ ? support(ctx, shape, support_.s, last, support_.alpha, support_.color) : last;
}


/**
 * Where the page's pause control sits, in the frame's units, at its largest: style.css `.playmark`, fixed in CSS pixels
 * at the bottom-left of the device's safe area, which the frame is fitted inside, as scripts/layout.ts measures it on
 * phones from 320 × 568 up, in both orientations, with safe-area insets of up to 47 px on every side (on the portrait
 * stage it reaches further right only below the frame's last line, under y 1900). Nothing at the foot may reach into it:
 * a note line that would is moved right, clear of it, and wraps narrower if it must.
 */
export const CONTROL: Record<Shape, { x: number; y: number }> = { portrait: { x: 290, y: 1785 }, wide: { x: 264, y: 884 } };

/**
 * Where the page's startup hint sits, in the frame's units, at its largest, while it shows (its first 4.5 s and its
 * fade, style.css `.hint`), measured the same way: bottom-centre on the safe area, across the frame's width on the
 * narrowest stages. The story's opening beats keep their words out of it, and hold their notes until it has gone.
 */
export const HINT: Record<Shape, { x0: number; x1: number; y0: number; y1: number }> = {
  wide: { x0: 140, x1: 1780, y0: 984, y1: 1080 },
  portrait: { x0: 0, x1: 1080, y0: 1720, y1: 1920 },
};
export const HINT_MS = 4500;
export const HINT_FADE_MS = 850;
export const HINT_REDUCED_FADE_MS = 250;
export const HINT_UNTIL_MS = HINT_MS + Math.max(HINT_FADE_MS, HINT_REDUCED_FADE_MS);

type NoteRow = { s: string; x: number; y: number; w: number; cover: boolean };

/** A note's lines, at the honesty floor's size (never smaller): up to three. */
function noteLines(ctx: CanvasRenderingContext2D | null, s: string, width: number): string[] {
  return ctx ? T.fitWrap(ctx, s, STYLE.note.size, STYLE.note.size, 400, width, 3).lines : [s];
}

const noteWidth = (ctx: CanvasRenderingContext2D | null, s: string) => (ctx ? T.measure(ctx, s, STYLE.note.size, 400) : s.length * STYLE.note.size * 0.5);

/**
 * The note's lines as placed: the coverage at the bottom, any caveat above, each centred under the block, and any that
 * reaches the pause control's corner moved right of it (the coverage's star included), the note wrapping narrower when
 * that would run off the frame.
 */
function noteRows(ctx: CanvasRenderingContext2D | null, shape: Shape, cover: string | null | undefined, extra: string | null | undefined): { rows: NoteRow[]; wraps: [string, string[]][] } {
  const [W] = FRAMES[shape];
  const st = STYLE.note;
  const place = (width: number) => {
    const rows: NoteRow[] = [];
    const wraps: [string, string[]][] = [];
    for (const [s, isCover] of [[extra, false], [cover, true]] as const) {
      if (!s) continue;
      const lines = noteLines(ctx, s, width);
      if (lines.length > 1) wraps.push([s, lines]);
      rows.push(...lines.map((l) => ({ s: l, x: g(shape).cx + (isCover ? 9 : 0), y: 0, w: noteWidth(ctx, l), cover: isCover })));
    }
    let fits = true;
    rows.forEach((r, k) => {
      r.y = g(shape).noteBase - (rows.length - 1 - k) * st.size * st.lead;
      if (r.y + 8 <= CONTROL[shape].y) return;
      const clear = CONTROL[shape].x + (r.cover ? 26 : 0);
      if (r.x - r.w / 2 < clear) r.x = clear + r.w / 2;
      if (r.x + r.w / 2 > W - 24) fits = false;
    });
    return { rows, wraps, fits };
  };
  const wide = place(NOTE_W[shape]);
  return wide.fits ? wide : place(W - 24 - CONTROL[shape].x - 26);
}

/**
 * The note at the frame's foot, centred under the block: the coverage line on the bottom line, with its star just
 * before it, and any other caveat on the line above. With no coverage the caveat takes the bottom line. A note too
 * long for one line wraps upward, so the frame's foot stays where it is; it keeps clear of the pause control.
 */
export function note(ctx: CanvasRenderingContext2D, shape: Shape, cover: string | null | undefined, extra: string | null | undefined, alpha: number) {
  if (alpha <= 0.003) return;
  const st = STYLE.note;
  const { rows, wraps } = noteRows(ctx, shape, cover, extra);
  for (const [s, lines] of wraps) T.joined(s, lines);
  for (const r of rows) T.text(ctx, r.s, r.x, r.y, { size: st.size, color: C_DIM, align: "center", alpha: alpha * st.alpha });
}

/**
 * Where the top of a note's first line sits, its baseline less its size: for a figure's labels and keys to keep clear of
 * a long note. `extraLines` reserves room for caveats above the coverage; `extra` is a caveat that will be drawn.
 */
export function noteTop(shape: Shape, cover: string | null | undefined, extraLines = 0, extra: string | null = null): number {
  const lines = noteRows(meterCtx(), shape, cover, extra).rows.length + extraLines;
  return g(shape).noteBase - Math.max(0, lines - 1) * STYLE.note.size * STYLE.note.lead - STYLE.note.size;
}

/** Where the coverage line's star sits: just before its first line's first letter, on its x-height. Off stage with none. */
export function noteDot(shape: Shape, cover: string | null | undefined, extra: string | null = null): [number, number] {
  if (!cover) return [-100, -100];
  const first = noteRows(meterCtx(), shape, cover, extra).rows.find((r) => r.cover)!;
  return [first.x - first.w / 2 - 16, first.y - 10];
}
