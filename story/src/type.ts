import type { Rng } from "./util";
import { shuffleInPlace } from "./util";

export const FAMILY = "'Jost Variable', 'Jost', ui-sans-serif, system-ui, sans-serif";
export const INK = "239, 233, 222";
export const DIM = "176, 172, 164";

export function font(weight: number, size: number): string {
  return `${weight} ${size}px ${FAMILY}`;
}

export interface TextStyle {
  size: number;
  weight?: number;
  alpha?: number;
  color?: string;
  align?: CanvasTextAlign;
  tracking?: number;
  rise?: number;
  /** A command a person types: drawn with ligatures and kerning off, every character its own glyph. */
  literal?: boolean;
}

type Ctx = CanvasRenderingContext2D;

export interface Drawn {
  s: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  a: number;
  /** The glyphs' real ink, top and bottom, as the font measures them, where y0 and y1 are a box from the size alone. */
  ink: [number, number];
}

/**
 * Test hook: when on, every string drawn is recorded with its box so a script can check overflow and bad values,
 * and every text wrapped onto several lines is recorded whole, so a script can read what it says.
 */
export const audit: { on: boolean; draws: Drawn[]; wraps: { whole: string; lines: string[] }[] } = { on: false, draws: [], wraps: [] };

function record(ctx: Ctx, str: string, left: number, width: number, y: number, size: number, a: number, metrics?: TextMetrics) {
  if (!audit.on) return;
  const m = metrics ?? ctx.measureText(str);
  audit.draws.push({ s: str, x0: left, x1: left + width, y0: y - size * 0.78, y1: y + size * 0.22, a, ink: [y - m.actualBoundingBoxAscent, y + m.actualBoundingBoxDescent] });
}

function applyTracking(ctx: Ctx, tracking: number, size: number) {
  const c = ctx as Ctx & { letterSpacing?: string };
  if ("letterSpacing" in c) c.letterSpacing = `${(tracking * size).toFixed(2)}px`;
}

export function text(ctx: Ctx, str: string, x: number, y: number, s: TextStyle): void {
  const a = s.alpha ?? 1;
  if (a <= 0.003 || !str) return;
  ctx.font = font(s.weight ?? 400, s.size);
  ctx.textAlign = s.align ?? "center";
  ctx.textBaseline = "alphabetic";
  applyTracking(ctx, s.tracking ?? 0, s.size);
  const c = ctx as Ctx & { textRendering?: string };
  const rendering = c.textRendering;
  if (s.literal && rendering !== undefined) c.textRendering = "optimizeSpeed";
  ctx.fillStyle = `rgba(${s.color ?? INK}, ${a})`;
  ctx.fillText(str, x, y + (s.rise ?? 0) * (1 - a));
  if (s.literal && rendering !== undefined) c.textRendering = rendering;
  if (audit.on) {
    const m = ctx.measureText(str);
    const w = m.width;
    const al = s.align ?? "center";
    record(ctx, str, al === "center" ? x - w / 2 : al === "right" || al === "end" ? x - w : x, w, y, s.size, a, m);
  }
  applyTracking(ctx, 0, s.size);
}

/** Records pieces set apart on one line as the sentence they make, so the checks read "Longest run: 13 h", not its parts. */
export function joined(whole: string, parts: string[]): void {
  if (audit.on) audit.wraps.push({ whole, lines: parts });
}

/** `str` centred on x inside a thin rounded outline: the command's chip, as render-native draws it on its end card. */
export function chip(ctx: Ctx, str: string, x: number, y: number, s: TextStyle): void {
  const a = s.alpha ?? 1;
  if (a <= 0.003 || !str) return;
  const pad = s.size * 0.62;
  const w = measure(ctx, str, s.size, s.weight ?? 400, s.tracking ?? 0) + 2 * pad;
  const h = s.size * 1.6;
  const left = x - w / 2;
  const top = y - s.size * 1.12;
  const r = h / 2;
  ctx.beginPath();
  ctx.moveTo(left + r, top);
  ctx.lineTo(left + w - r, top);
  ctx.arc(left + w - r, top + r, r, -Math.PI / 2, Math.PI / 2);
  ctx.lineTo(left + r, top + h);
  ctx.arc(left + r, top + r, r, Math.PI / 2, (3 * Math.PI) / 2);
  ctx.closePath();
  ctx.lineWidth = 2;
  ctx.strokeStyle = `rgba(${s.color ?? INK}, ${a * 0.55})`;
  ctx.stroke();
  text(ctx, str, x, y, { ...s, align: "center", literal: true });
}

/** How far `str` reaches below the baseline beyond what the digits do: the descenders of a number set in words. */
export function descentPastDigits(ctx: Ctx, str: string, size: number, weight = 300): number {
  ctx.font = font(weight, size);
  return Math.max(0, ctx.measureText(str).actualBoundingBoxDescent - ctx.measureText("0123456789").actualBoundingBoxDescent);
}

export function measure(ctx: Ctx, str: string, size: number, weight = 400, tracking = 0): number {
  ctx.font = font(weight, size);
  applyTracking(ctx, tracking, size);
  const w = ctx.measureText(str).width;
  applyTracking(ctx, 0, size);
  return w;
}

/** Fit a font size so `str` is at most `maxWidth` wide. */
export function fitSize(ctx: Ctx, str: string, size: number, maxWidth: number, weight = 400): number {
  const w = measure(ctx, str, size, weight);
  return w > maxWidth ? Math.floor((size * maxWidth) / w) : size;
}

/** Greedy word wrap. */
export function wrap(ctx: Ctx, str: string, size: number, weight: number, maxWidth: number): string[] {
  ctx.font = font(weight, size);
  const words = str.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (ctx.measureText(next).width > maxWidth && line) {
      lines.push(line);
      line = w;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

/** Wrap, then narrow the measure until the lines are as even as they can be. */
export function wrapBalanced(ctx: Ctx, str: string, size: number, weight: number, maxWidth: number): string[] {
  const lines = wrap(ctx, str, size, weight, maxWidth);
  if (lines.length < 2) return lines;
  let lo = maxWidth * 0.4;
  let hi = maxWidth;
  for (let k = 0; k < 14; k++) {
    const mid = (lo + hi) / 2;
    if (wrap(ctx, str, size, weight, mid).length > lines.length) lo = mid;
    else hi = mid;
  }
  return wrap(ctx, str, size, weight, hi);
}

/**
 * Wrap `str` into a box: shrink from `size` toward `minSize` until it fits `maxLines`,
 * then cut at the last whole word that fits and close with an ellipsis. The audit keeps the whole text of any that
 * wraps or is cut, so the checks read what was meant, not its fragments.
 */
export function fitWrap(ctx: Ctx, str: string, size: number, minSize: number, weight: number, maxWidth: number, maxLines: number): { lines: string[]; size: number } {
  const clean = (str || "").replace(/\s+/g, " ").trim();
  if (!clean) return { lines: [], size };
  const out = fitWrapLines(ctx, clean, size, minSize, weight, maxWidth, maxLines);
  if (audit.on && (out.lines.length > 1 || out.lines[0] !== clean)) audit.wraps.push({ whole: clean, lines: out.lines });
  return out;
}

function fitWrapLines(ctx: Ctx, clean: string, size: number, minSize: number, weight: number, maxWidth: number, maxLines: number): { lines: string[]; size: number } {
  for (let s = size; s >= minSize; s -= 2) {
    const lines = wrapBalanced(ctx, clean, s, weight, maxWidth);
    if (lines.length <= maxLines && lines.every((l) => measure(ctx, l, s, weight) <= maxWidth)) return { lines, size: s };
  }
  const lines = wrap(ctx, clean, minSize, weight, maxWidth).map((l) => clip(ctx, l, minSize, weight, maxWidth));
  if (lines.length <= maxLines) return { lines, size: minSize };
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = clip(ctx, `${kept[maxLines - 1]}…`, minSize, weight, maxWidth, true);
  return { lines: kept, size: minSize };
}

/** Shorten one line to `maxWidth`, ending in an ellipsis when cut. */
export function clip(ctx: Ctx, str: string, size: number, weight: number, maxWidth: number, forceEllipsis = false, tracking = 0): string {
  if (measure(ctx, str, size, weight, tracking) <= maxWidth && !(forceEllipsis && !str.endsWith("…"))) return str;
  let s = str.replace(/…$/, "");
  while (s.length > 1 && measure(ctx, `${s}…`, size, weight, tracking) > maxWidth) s = s.slice(0, -1);
  return `${s.replace(/[\s,.;:]+$/, "")}…`;
}

/** Fit a single line: shrink to `minSize`, then cut with an ellipsis. */
export function fitLine(ctx: Ctx, str: string, size: number, minSize: number, weight: number, maxWidth: number, tracking = 0): { s: string; size: number } {
  const w = measure(ctx, str, size, weight, tracking);
  let fitted = w > maxWidth ? Math.max(minSize, Math.floor((size * maxWidth) / w)) : size;
  while (fitted > minSize && measure(ctx, str, fitted, weight, tracking) > maxWidth) fitted--;
  return { s: clip(ctx, str, fitted, weight, maxWidth, false, tracking), size: fitted };
}

/**
 * Numbers drawn with every digit in a fixed-width cell, so a counting number never jitters.
 * Returns the drawn width.
 */
export function number(ctx: Ctx, str: string, x: number, y: number, s: TextStyle): number {
  const a = s.alpha ?? 1;
  ctx.font = font(s.weight ?? 300, s.size);
  ctx.textBaseline = "alphabetic";
  applyTracking(ctx, 0, s.size);
  let cell = 0;
  for (let d = 0; d <= 9; d++) cell = Math.max(cell, ctx.measureText(String(d)).width);
  const widths = [...str].map((ch) => (ch >= "0" && ch <= "9" ? cell : ctx.measureText(ch).width));
  const total = widths.reduce((p, w) => p + w, 0);
  if (a <= 0.003) return total;
  const align = s.align ?? "center";
  let cx = align === "center" ? x - total / 2 : align === "right" || align === "end" ? x - total : x;
  record(ctx, str, cx, total, y, s.size, a);
  ctx.textAlign = "center";
  ctx.fillStyle = `rgba(${s.color ?? INK}, ${a})`;
  const yy = y + (s.rise ?? 0) * (1 - a);
  [...str].forEach((ch, i) => {
    ctx.fillText(ch, cx + widths[i] / 2, yy);
    cx += widths[i];
  });
  return total;
}

export function numberWidth(ctx: Ctx, str: string, size: number, weight = 300): number {
  return number(ctx, str, 0, 0, { size, weight, alpha: 0 });
}

/** Draw `str` with each character arriving in turn. */
export function stagger(ctx: Ctx, str: string, x: number, y: number, s: TextStyle, t: number, start: number, step = 38, dur = 520): void {
  ctx.font = font(s.weight ?? 400, s.size);
  applyTracking(ctx, s.tracking ?? 0, s.size);
  const chars = [...str];
  const widths = chars.map((c) => ctx.measureText(c).width + (s.tracking ?? 0) * s.size);
  const total = widths.reduce((p, w) => p + w, 0) - (s.tracking ?? 0) * s.size;
  applyTracking(ctx, 0, s.size);
  let cx = (s.align ?? "center") === "center" ? x - total / 2 : s.align === "right" ? x - total : x;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  const base = s.alpha ?? 1;
  if (t >= start) record(ctx, str, cx, total, y, s.size, base);
  chars.forEach((c, i) => {
    const p = Math.min(1, Math.max(0, (t - start - i * step) / dur));
    const e = 1 - Math.pow(1 - p, 4);
    if (e > 0.003) {
      ctx.fillStyle = `rgba(${s.color ?? INK}, ${e * base})`;
      ctx.fillText(c, cx, y + (1 - e) * (s.rise ?? 14));
    }
    cx += widths[i];
  });
}

export function hairline(ctx: Ctx, pts: [number, number][], alpha: number, width = 1.25, color = INK, progress = 1): void {
  if (alpha <= 0.003 || pts.length < 2 || progress <= 0) return;
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  let budget = total * Math.min(1, progress);
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length && budget > 0; i++) {
    const [ax, ay] = pts[i - 1];
    const [bx, by] = pts[i];
    const l = Math.hypot(bx - ax, by - ay);
    if (l <= budget) ctx.lineTo(bx, by);
    else {
      const f = budget / l;
      ctx.lineTo(ax + (bx - ax) * f, ay + (by - ay) * f);
    }
    budget -= l;
  }
  ctx.strokeStyle = `rgba(${color}, ${alpha})`;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke();
}

export interface Samples {
  x: Float32Array;
  y: Float32Array;
}

/**
 * Sample `n` points inside the rendered shape of `str`, sorted left to right.
 * The glyph is stroked thick around a thin weight so the light gathers around the filament
 * the type will later draw.
 */
export function sampleText(str: string, opts: { size: number; weight: number; x: number; y: number; stroke: number; n: number; rnd: Rng; digits?: boolean }): Samples {
  const W = 1080;
  const H = 1920;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.fillStyle = "#fff";
  ctx.strokeStyle = "#fff";
  ctx.lineJoin = "round";
  ctx.lineWidth = opts.stroke;
  if (opts.digits) {
    number(ctx, str, opts.x, opts.y, { size: opts.size, weight: opts.weight, color: "255,255,255" });
    ctx.font = font(opts.weight, opts.size);
    let cell = 0;
    for (let d = 0; d <= 9; d++) cell = Math.max(cell, ctx.measureText(String(d)).width);
    const widths = [...str].map((ch) => (ch >= "0" && ch <= "9" ? cell : ctx.measureText(ch).width));
    const total = widths.reduce((p, w) => p + w, 0);
    let cx = opts.x - total / 2;
    ctx.textAlign = "center";
    [...str].forEach((ch, i) => {
      ctx.strokeText(ch, cx + widths[i] / 2, opts.y);
      cx += widths[i];
    });
  } else {
    ctx.font = font(opts.weight, opts.size);
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(str, opts.x, opts.y);
    ctx.strokeText(str, opts.x, opts.y);
  }
  const img = ctx.getImageData(0, 0, W, H).data;
  const cand: number[] = [];
  for (let y = 0; y < H; y += 2) {
    for (let x = 0; x < W; x += 2) {
      if (img[(y * W + x) * 4 + 3] > 140) cand.push(y * W + x);
    }
  }
  const xs = new Float32Array(opts.n);
  const ys = new Float32Array(opts.n);
  if (cand.length === 0) {
    for (let i = 0; i < opts.n; i++) {
      xs[i] = opts.x;
      ys[i] = opts.y;
    }
    return { x: xs, y: ys };
  }
  shuffleInPlace(cand, opts.rnd);
  const picked: [number, number][] = [];
  for (let i = 0; i < opts.n; i++) {
    const p = cand[i % cand.length];
    const jx = i >= cand.length ? (opts.rnd() - 0.5) * 2 : opts.rnd() * 2 - 1;
    picked.push([(p % W) + jx, Math.floor(p / W) + opts.rnd() * 2 - 1]);
  }
  picked.sort((a, b) => a[0] - b[0]);
  picked.forEach(([x, y], i) => {
    xs[i] = x;
    ys[i] = y;
  });
  return { x: xs, y: ys };
}
