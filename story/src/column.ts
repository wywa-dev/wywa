import { FRAMES, NOTE, type Shape } from "./beats";
import { C_DIM, C_INK, C_WARM } from "./palette";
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

/** How many lines `support` sets `s` on, up to `lines`. */
export function supportLines(ctx: CanvasRenderingContext2D, shape: Shape, s: string | null | undefined, lines = 2): number {
  if (!s) return 0;
  const st = STYLE.support;
  return T.fitWrap(ctx, s, shape === "wide" ? st.wide : st.portrait, st.min, 400, g(shape).width, lines).lines.length;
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
 * a line stays centred and keeps clear of it by wrapping narrower or rising above it (on the wide stage the coverage and
 * caveat step right of it instead).
 */
export const CONTROL: Record<Shape, { x: number; y: number }> = { portrait: { x: 290, y: 1785 }, wide: { x: 264, y: 884 } };

/**
 * How high the frame's words reach, in its units, as scripts/layout.ts measures them on every beat: in portrait the top
 * of the title (scenes/sky.ts), on the wide stage the clock's top hour over the figure. Where the page's top row of
 * toggles would reach them, on a short phone or one turned sideways, the page starts the frame below the row (main.ts
 * `clearTopRow`).
 */
export const WORDS_TOP: Record<Shape, number> = { portrait: 168, wide: 84 };

/**
 * Where the frame's foot begins, in its units: below it the page's own controls sit in CSS pixels, the end screen's
 * actions (style.css .end-controls, from 78.4% down in portrait, under the card dial's rim on the wide stage), the
 * Paused control and the hint. Where the page starts the frame below the top row, the frame shrinks about this line, so
 * all of that keeps its place on the screen and moves no higher on the frame.
 */
export const FOOT: Record<Shape, number> = { portrait: 1505, wide: 802 };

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

type NoteRow = { s: string; x: number; y: number; w: number; cover: boolean; size: number };

const noteWidth = (ctx: CanvasRenderingContext2D | null, s: string, size = STYLE.note.size) => (ctx ? T.measure(ctx, s, size, 400) : s.length * size * 0.5);

/**
 * A scene's note: warm, at the note's size, on up to two lines, a line's height of blank space above the foot's own lines. On
 * the wide stage, where its column's words leave no room to rise above the pause control, it may go down to `min`.
 */
export const SCENE_NOTE = { alpha: 0.9, lines: 2, min: 28 };
/** How far in from the frame's sides a foot line keeps on portrait. */
const EDGE = 48;
/** The coverage line's star sits just before it, so its centred text sits this much right of the column's centre. */
const STAR_SHIFT = 9;
/** Room in place of a scene note not yet known: as many lines as one may take, each as wide as a line may be. */
export const RESERVE = Symbol("scene note");

/**
 * The foot, bottom up, every line centred on the column (the coverage's with its star before it): the coverage on the
 * bottom line, any other caveat above it, and the scene's note above those after a line's height of space, never lower
 * than `above` (the top of a line a scene sets at the foot itself). A piece whose lines would reach into the pause
 * control's corner either wraps narrower or rises above the control, whichever needs less height, so nothing is cut;
 * the scene's note never moves sideways. On the wide stage only the coverage and caveat step right of the control, as
 * they did before the scene note.
 */
function footOf(ctx: CanvasRenderingContext2D | null, shape: Shape, cover: string | null | undefined, extra: string | null | undefined, scene: string | typeof RESERVE | null, above = Infinity, under = -Infinity) {
  const st = STYLE.note;
  const lead = st.size * st.lead;
  const cx = g(shape).cx;
  const full = Math.min(NOTE_W[shape], FRAMES[shape][0] - 2 * EDGE);
  const top = CONTROL[shape].y - 9;
  /** Lines centred on `x` that clear the control's corner when their baseline is in its band. */
  const clear = (y: number, w: number, x: number) => y <= top || x - w / 2 >= CONTROL[shape].x;
  function piece(s: string, max: number, bottom: number, isCover: boolean) {
    const x = cx + (isCover ? STAR_SHIFT : 0);
    const pad = isCover ? 2 * 26 : 0;
    const wrap = (width: number) => (ctx ? T.fitWrap(ctx, s, st.size, st.size, 400, width, max).lines : [s]);
    const at = (lines: string[], b: number, size = st.size) => lines.map((l, k): NoteRow => ({ s: l, x, y: b - (lines.length - 1 - k) * lead, w: noteWidth(ctx, l, size), cover: isCover, size }));
    const here = at(wrap(full), bottom);
    if (here.every((r) => clear(r.y, r.w + pad, x))) return here;
    // On the wide stage the coverage and caveat keep their step right of the control, as before (owner, 6 December).
    if (shape === "wide" && max === 3) {
      for (const r of here) if (!clear(r.y, r.w + pad, x)) r.x = CONTROL[shape].x + pad / 2 + r.w / 2;
      return here;
    }
    const risen = at(wrap(full), Math.min(bottom, top));
    // Narrower only if nothing is cut and it stands no higher than rising would.
    const cut = (lines: string[]) => lines.some((l) => l.endsWith("…")) && !s.includes("…");
    const narrowW = 2 * (x - CONTROL[shape].x) - pad;
    const lines = wrap(narrowW);
    const narrow = cut(lines) ? null : at(lines, bottom);
    // On the wide stage a scene note may keep beside the control at a smaller size, where that stands lower than rising.
    const small = shape === "wide" && max === SCENE_NOTE.lines && ctx ? T.fitWrap(ctx, s, st.size, SCENE_NOTE.min, 400, narrowW, max) : null;
    const smaller = small && !cut(small.lines) ? at(small.lines, bottom, small.size) : null;
    return [narrow, smaller].find((c) => c && c[0].y >= risen[0].y) ?? risen;
  }
  const rows: NoteRow[] = [];
  const wraps: [string, string[]][] = [];
  let bottom = g(shape).noteBase;
  for (const [s, isCover] of [[cover, true], [extra, false]] as const) {
    if (!s) continue;
    const placed = piece(s, 3, bottom, isCover);
    if (placed.length > 1) wraps.push([s, placed.map((r) => r.s)]);
    rows.unshift(...placed);
    bottom = placed[0].y - lead;
  }
  let own: NoteRow[] = [];
  if (scene) {
    const b = Math.min(rows.length ? rows[0].y - lead - st.size : g(shape).noteBase, above - st.size * 0.6);
    // Room for a note not yet known. In portrait a note of at most NOTE_MAX characters (about 900 px) takes one line at
    // full width, above the control's band; on the wide stage two, beside the control, at down to SCENE_NOTE.min.
    const room = shape === "wide" ? SCENE_NOTE.lines : 1;
    own = scene === RESERVE
      ? Array.from({ length: room }, (_, k): NoteRow => ({ s: "", x: cx, y: (shape === "wide" ? b : Math.min(b, top)) - (room - 1 - k) * lead, w: full, cover: false, size: st.size }))
      : piece(scene, SCENE_NOTE.lines, b, false);
    // On the wide stage a note that would reach the column's last line (`under`, its baseline) takes a line fewer at a
    // smaller size, where that fits.
    if (shape === "wide" && ctx && typeof scene === "string" && own.length > 1 && own[0].y - own[0].size * 0.78 < under + 24) {
      const bottom = own.at(-1)!.y;
      const f = T.fitWrap(ctx, scene, SCENE_NOTE.min, SCENE_NOTE.min, 400, bottom <= top ? full : 2 * (cx - CONTROL[shape].x), own.length - 1);
      if (!f.lines.some((l) => l.endsWith("…")) || scene.includes("…")) own = f.lines.map((l, k) => ({ s: l, x: cx, y: bottom - (f.lines.length - 1 - k) * lead, w: noteWidth(ctx, l, f.size), cover: false, size: f.size }));
    }
  }
  return { rows, wraps, own };
}

/**
 * The note at the frame's foot, centred under the block (`footOf`): the coverage line on the bottom line, with its star
 * just before it, any other caveat above, and on a scene's last beat its note above those. `under` is the baseline of
 * the column's last line above the foot, for a wide note to keep clear of.
 */
export function note(ctx: CanvasRenderingContext2D, shape: Shape, cover: string | null | undefined, extra: string | null | undefined, alpha: number, scene: string | null = null, above = Infinity, under = -Infinity) {
  if (alpha <= 0.003) return;
  const st = STYLE.note;
  const { rows, wraps, own } = footOf(ctx, shape, cover, extra, scene, above, under);
  for (const [s, lines] of wraps) T.joined(s, lines);
  for (const r of rows) T.text(ctx, r.s, r.x, r.y, { size: st.size, color: C_DIM, align: "center", alpha: alpha * st.alpha });
  if (!scene) return;
  if (own.length > 1) T.joined(scene, own.map((r) => r.s));
  for (const r of own) T.text(ctx, r.s, r.x, r.y, { size: r.size, color: C_WARM, align: "center", alpha: alpha * SCENE_NOTE.alpha });
}

/** The baseline of the foot's top line, coverage and caveat only: where a line a scene sets at its foot goes above. */
export function footTop(shape: Shape, cover: string | null | undefined, extra: string | null = null): number {
  const { rows } = footOf(meterCtx(), shape, cover, extra, null);
  return rows.length ? rows[0].y : g(shape).noteBase + STYLE.note.size * STYLE.note.lead;
}

/**
 * Where the top of a note's first line sits, its baseline less its size: for a figure's labels and keys to keep clear of
 * a long note. `extraLines` reserves room above it for lines not yet known; `extra` is a caveat that will be drawn;
 * `scene` reserves room for the scene's note on its last beat.
 */
export function noteTop(shape: Shape, cover: string | null | undefined, extraLines = 0, extra: string | null = null, scene = false): number {
  const lead = STYLE.note.size * STYLE.note.lead;
  const { rows, own } = footOf(meterCtx(), shape, cover, extra, scene ? RESERVE : null);
  const first = [...own, ...rows][0]?.y ?? g(shape).noteBase + lead;
  return Math.min(g(shape).noteBase, first - extraLines * lead) - STYLE.note.size;
}

/** Where the coverage line's star sits: just before its first line's first letter, on its x-height. Off stage with none. */
export function noteDot(shape: Shape, cover: string | null | undefined, extra: string | null = null): [number, number] {
  if (!cover) return [-100, -100];
  const first = footOf(meterCtx(), shape, cover, extra, null).rows.find((r) => r.cover)!;
  return [first.x - first.w / 2 - 16, first.y - 10];
}
