import { CARD_MARK, CHIP, COL, FIG, brandAndYear, cardNumbers, makeBuf, sparseBoost, type Beat, type Buf, type Context, type Light, type Shape } from "../beats";
import { archetypeOf } from "../archetypes";
import { placeFigure } from "../fleet";
import * as F from "../format";
import { COOL_A, COOL_B, C_DIM, C_WARM, LOOK, ROLE, WARM_A, WARM_B, hex, mix, type RGB } from "../palette";
import { yearRing } from "../ring";
import * as T from "../type";
import { clamp, clamp01, easeInOutCubic, easeOutCubic, hashString, lerp, ramp, rng, smooth } from "../util";
import { CONSTELLATION_ROLE as S8, type Constellation } from "./constellation";
import { blendLight, copyPoints, lightAtEnd, planEnd, type PlannedBeat } from "./plan";

const TAU = Math.PI * 2;
const HALF_PI = Math.PI / 2;

/**
 * 9. The card, the Blended Dial (locked 2 December): opens on the constellation at rest and keeps every star where it
 * stands, glides the braided mark whole into the card's place while the loom's plate rim becomes a 60-tick vernier dial
 * with twelve month jewels, the year ring nested inside it. A comet sweeps the rim and crowns the zenith star on the one
 * bloom, as a ray of light leaves your warm star and runs out along every thread, kindling each star as it reaches it; at
 * rest an escapement spark glides round the dial and a fainter echo of the ray runs once more. The words sit with a
 * beaded horizon rule between the numbers and the brand, and an open `( npx wywa )` rail on CHIP, where the page's copy
 * button sits.
 */
export const CARD_MS = 6000;
const GLIDE_MS = 1300;
const NAME0 = 950;
const COUNT0 = 1080;
const COUNT_MS = 900;
const BRAND0 = 1480;
const RULE0 = 1460;
const CMD0 = 1640;
const RM_AT = 650;
const RM_SWAP = 900;
const RM_PEAK = 900;
const PEAK_AT = 2100;
/** The ray: how long it takes to run from your star to the farthest thread, and the rest-time echo. */
const RAY_MS = 1150;
const RAY_LEAD = 140;
/**
 * When the page's copy button over `npx wywa` goes live, in ms into the card: as the card starts to draw it, and with
 * reduced motion, when the stars of the scene before have also left the share actions' place (by 670 ms), since the
 * share actions show with it.
 */
export const commandAt = (rm: boolean) => (rm ? RM_AT + 50 : CMD0 + 140);
const ECHO_AFTER = 2250;
const ECHO_EVERY = 2600;
const ECHO_AMP = 0.42;
/** The dial's sweep, timed to crown the zenith star on the bloom. */
const SWEEP_MS = 1080;

const PEAK: Light = { exposure: 1.55, bloom: 1.31 };
const REST: Light = { exposure: 1.18, bloom: 0.98 };
const QUIET: Light = { exposure: 1.11, bloom: 0.93 };

const STAR = hex("#fff6ea");
const ICE = hex("#e8f4ff");
const GOLD = ROLE.you;
const WARM_CHIP = hex(LOOK.color.warm);
const DIM_RGB = hex(LOOK.color.dim);

// ───────────────────────── the card's words and where they sit

let meter: CanvasRenderingContext2D | null | undefined;
function meterCtx(): CanvasRenderingContext2D | null {
  if (meter === undefined) meter = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  return meter;
}

export interface NumRow { key: string; v: string; value: number; x: number; size: number; color: string; lines: string[]; lsize: number }
/** `npx wywa` on CHIP: its centre and baseline, and the pill-shaped box round it the rail is drawn on. */
export interface Chip { cx: number; y: number; size: number; textW: number; w: number; h: number; left: number; top: number }
export interface Layout {
  wide: boolean;
  x: number;
  align: CanvasTextAlign;
  name: { s: string; size: number; y: number };
  numY: number;
  labelY: number;
  nums: NumRow[];
  rule: { x0: number; x1: number; y: number };
  brand: { s: string; size: number; y: number };
  chip: Chip;
  textTop: number;
  /** "agent work since 8 Oct" under the numbers' labels when the records are partial, as on the share cards; else "". */
  cover: { s: string; y: number };
}

const TRACK = LOOK.type.tracking.brand;
/** The coverage line's size: an honesty line's smallest, as the earlier scenes set theirs. */
const COVER_SIZE = 30;
const CMD = LOOK.brand.command;

function layoutOf(c: Context, shape: Shape): Layout {
  const wide = shape === "wide";
  const m = meterCtx();
  const R = c.d.recap;
  const measure = (s: string, size: number, weight: number, tracking = 0) => (m ? T.measure(m, s, size, weight, tracking) : s.length * size * (0.5 + tracking));
  const numW = (s: string, size: number) => (m ? T.numberWidth(m, s, size, 280) : s.length * size * 0.56);
  const fitLine = (s: string, size: number, min: number, weight: number, w: number, tracking = 0) => {
    const at = measure(s, size, weight, tracking);
    let fitted = at > w ? Math.max(min, Math.floor((size * w) / at)) : size;
    while (fitted > min && measure(s, fitted, weight, tracking) > w) fitted--;
    return { s: m && measure(s, fitted, weight, tracking) > w ? T.clip(m, s, fitted, weight, w, false, tracking) : s, size: fitted };
  };
  const fitWrap = (s: string, size: number, min: number, w: number) => (m ? T.fitWrap(m, s, size, min, 400, w, 2) : { lines: [s], size });
  const x = wide ? COL.x : 540;
  const align: CanvasTextAlign = wide ? "left" : "center";
  const name = fitLine(archetypeOf(R.archetype?.id).name, wide ? 92 : 88, 52, 300, wide ? COL.w : 760);
  const big = cardNumbers(c);
  const one = big.length === 1;
  const numY = wide ? 462 : 1142;
  const labelY = numY + (wide ? 58 : 54);
  const nums: NumRow[] = big.map((b, k) => {
    const nx = wide ? COL.x + k * 380 : one ? 540 : k ? 780 : 300;
    const room = wide ? (one ? COL.w : 340) : one ? 900 : 420;
    const top = wide ? 150 : 140;
    const size = Math.max(84, Math.min(top, Math.floor((top * room) / Math.max(1, numW(b.v, top)))));
    const lw = fitWrap(b.label, 28, 22, wide ? (one ? COL.w : 340) : one ? 800 : 380);
    return { key: b.key, v: b.v, value: Number(b.v.replace(/[^\d]/g, "")) || 0, x: nx, size, color: ROLE.number(b.key), lines: lw.lines, lsize: lw.size };
  });
  const brand = fitLine(brandAndYear(R), wide ? 78 : 76, 28, 300, wide ? COL.w : 940, TRACK);
  const at = CHIP[shape];
  const textW = measure(CMD, at.size, LOOK.type.weight.title, TRACK);
  const pad = at.size * 0.62;
  const w = textW + 2 * pad;
  const cx = at.left ? at.x + textW / 2 + pad : at.x;
  const chip: Chip = { cx, y: at.y, size: at.size, textW, w, h: at.size * 1.6, left: cx - w / 2, top: at.y - at.size * 1.12 };
  // The rule sits midway between the labels' last line and the brand's cap line.
  const lines = Math.max(1, ...nums.map((r) => r.lines.length));
  const lsize = Math.max(22, ...nums.map((r) => r.lsize));
  const lastLabel = labelY + (lines - 1) * lsize * 1.25;
  const cover = { s: c.d.coverage.partial && !c.d.coverage.none ? c.d.coverage.label : "", y: Math.round(lastLabel + 40) };
  const labelsEnd = cover.s ? cover.y + COVER_SIZE * 0.28 : lastLabel + lsize * 0.28;
  const brandY = wide ? 716 : 1340;
  const capTop = brandY - brand.size * 0.72;
  return {
    wide, x, align,
    name: { s: name.s, size: name.size, y: wide ? 228 : 972 },
    numY, labelY, nums,
    rule: wide ? { x0: COL.x, x1: COL.x + COL.w, y: Math.round((labelsEnd + capTop) / 2) } : { x0: 300, x1: 780, y: Math.round((labelsEnd + capTop) / 2) },
    brand: { s: brand.s, size: brand.size, y: brandY },
    chip,
    textTop: wide ? 0 : 972 - 92,
    cover,
  };
}

function drawCard(ctx: CanvasRenderingContext2D, L: Layout, t: number, fade: number, rm: boolean) {
  const at = (s: number, ms = 560) => fade * (rm ? ramp(t, RM_AT, 400, smooth) : ramp(t, s, ms, smooth));
  T.text(ctx, L.name.s, L.x, L.name.y, { size: L.name.size, weight: 300, alpha: at(NAME0, 620), color: ROLE.name, align: L.align, rise: 12 });
  const p = rm ? 1 : easeOutCubic(clamp01((t - COUNT0) / COUNT_MS));
  const na = at(COUNT0 - 40, 420);
  const la = at(COUNT0 + 200, 520) * 0.72;
  for (const r of L.nums) {
    const shown = p >= 1 ? r.v : F.int(Math.max(Math.min(1, r.value), Math.round(r.value * p)));
    T.number(ctx, shown, r.x, L.numY, { size: r.size, weight: 280, alpha: na, color: r.color, align: L.align });
    if (r.lines.length > 1) T.joined(r.lines.join(" "), r.lines);
    r.lines.forEach((l, j) => T.text(ctx, l, r.x, L.labelY + j * r.lsize * 1.25, { size: r.lsize, weight: 400, alpha: la, align: L.align, rise: 6 }));
  }
  T.text(ctx, L.brand.s, L.x, L.brand.y, { size: L.brand.size, weight: 300, alpha: at(BRAND0, 600), tracking: TRACK, align: L.align, rise: 8 });
  if (L.cover.s) T.text(ctx, L.cover.s, L.x, L.cover.y, { size: COVER_SIZE, color: C_DIM, align: L.align, alpha: at(COUNT0 + 200, 520) * 0.82, rise: 6 });
  const c = L.chip;
  T.text(ctx, CMD, c.cx, c.y, { size: c.size, weight: LOOK.type.weight.title, alpha: at(CMD0 + 140, 520), color: C_WARM, tracking: TRACK, align: "center", literal: true });
}

// ───────────────────────── furniture in star beads

interface Pt {
  x: number; y: number; s: number; a: number; c: RGB; at: number; head: number;
  /** 0: the npx wywa rail, which answers the bloom; 1: the horizon rule. */
  group: number;
  /** Where along its piece the bead sits, for a slow shimmer. */
  u: number;
}

function addDiamond(out: Pt[], cx: number, cy: number, reach: number, coreS: number, coreA: number, c: RGB, at: number, group: number, stretchY = 1) {
  out.push({ x: cx, y: cy, s: coreS, a: coreA, c: STAR, at, head: 1, group, u: 0.5 });
  const steps = Math.max(2, Math.round(reach / 3.4));
  for (let q = 0; q < 4; q++) {
    const th = (q * TAU) / 4;
    const dx = Math.cos(th), dy = Math.sin(th) * stretchY;
    for (let k = 1; k <= steps; k++) {
      const f = k / steps;
      out.push({
        x: cx + dx * reach * Math.pow(f, 1.15), y: cy + dy * reach * Math.pow(f, 1.15),
        s: lerp(coreS * 0.62, 2.6, f), a: coreA * 0.85 * Math.pow(1 - f, 1.45), c: f < 0.35 ? STAR : c,
        at: at + f * 60, head: 0.65 * (1 - f), group, u: 0.5,
      });
    }
  }
}

/**
 * The open signature rail round npx wywa: a warm-gold beaded bar under the command and a finer crest over it, two
 * parenthesis arcs on the pill's own caps with a diamond finial at each outer end. Every bead sits on the CHIP box the
 * page's copy button covers.
 */
function railBeads(chip: Chip, t0: number, sp: number): Pt[] {
  const out: Pt[] = [];
  const r = chip.h / 2;
  const oy = chip.top + r;
  const botY = chip.top + chip.h;
  const topY = chip.top;
  const xStart = chip.left + r * 0.42;
  const xEnd = chip.left + chip.w - r * 0.42;
  const span = xEnd - xStart;
  const boost = Math.pow(sp, 0.25);
  const m = Math.max(40, Math.round(span / (2.25 * sp)));
  for (let k = 0; k <= m; k++) {
    const f0 = k / m;
    const fn = Math.abs(f0 - 0.5) * 2;
    const taper = 1 - 0.46 * fn * fn;
    out.push({
      x: xStart + span * f0, y: botY, s: 5.2 * boost * (0.84 + 0.24 * taper), a: 1.38 * boost * taper,
      c: fn < 0.28 ? mix(WARM_CHIP, STAR, 0.4 * (1 - fn / 0.28)) : WARM_CHIP, at: t0 + fn * 420, head: 0.9, group: 0, u: f0,
    });
  }
  const tx0 = chip.cx - span * 0.4, tx1 = chip.cx + span * 0.4;
  const tm = Math.max(24, Math.round((tx1 - tx0) / (2.35 * sp)));
  for (let k = 0; k <= tm; k++) {
    const f0 = k / tm;
    const fn = Math.abs(f0 - 0.5) * 2;
    const taper = Math.pow(1 - fn, 0.85);
    out.push({
      x: tx0 + (tx1 - tx0) * f0, y: topY, s: 4.1 * boost * (0.82 + 0.24 * taper), a: 0.72 * boost * taper + 0.08,
      c: mix(WARM_CHIP, STAR, 0.2 * taper), at: t0 + 90 + fn * 360, head: 0.45, group: 0, u: f0,
    });
  }
  addDiamond(out, chip.cx, topY, 8, 6.2, 1.38, WARM_CHIP, t0 + 70, 0, 0.65);
  for (const side of [-1, 1]) {
    const cxArc = side < 0 ? chip.left + r : chip.left + chip.w - r;
    const base = side < 0 ? Math.PI : 0;
    const steps = Math.max(8, Math.round(24 / sp));
    for (let k = -steps; k <= steps; k++) {
      const fn = Math.abs(k) / steps;
      const a = base + (k / steps) * 0.68;
      out.push({
        x: cxArc + Math.cos(a) * r, y: oy + Math.sin(a) * r, s: 4.6 * boost * (1 - 0.24 * fn), a: 1.18 * boost * Math.pow(1 - fn, 1.05),
        c: WARM_CHIP, at: t0 + 160 + fn * 240, head: 0.68 * (1 - fn), group: 0, u: side < 0 ? 0 : 1,
      });
    }
    addDiamond(out, side < 0 ? chip.left : chip.left + chip.w, oy, 13, 9.0, 2.0, WARM_CHIP, t0 + 140, 0, 1);
  }
  addDiamond(out, chip.cx, botY, 13, 9.0, 2.0, WARM_CHIP, t0 - 20, 0, 0.68);
  return out;
}

/** The horizon rule: a tapered line of beads under the numbers, lit from a small star at its head. */
function ruleBeads(L: Layout, sp: number): Pt[] {
  const out: Pt[] = [];
  const ink = mix(STAR, DIM_RGB, 0.2);
  const { x0, x1, y } = L.rule;
  const len = x1 - x0;
  const m = Math.round(len / (4.2 * Math.min(sp, 1.6)));
  const mid = L.wide ? x0 : (x0 + x1) / 2;
  const half = L.wide ? len : len / 2;
  for (let k = 0; k <= m; k++) {
    const x = x0 + (len * k) / m;
    const f = Math.abs(x - mid) / half;
    const taper = L.wide ? 1 - smooth(clamp01((f - 0.62) / 0.38)) : 1 - smooth(clamp01((f - 0.35) / 0.65));
    out.push({ x, y, s: 5, a: 1.5 * taper + 0.1, c: ink, at: RULE0 + 20 + f * 600, head: 0.8, group: 1, u: k / m });
  }
  out.push({ x: mid, y, s: L.wide ? 8 : 8.5, a: 1.6, c: STAR, at: RULE0, head: 1, group: 1, u: 0.5 });
  for (let q = 0; q < 4; q++) {
    const th = (q * Math.PI) / 2;
    for (let k = 1; k <= 4; k++) out.push({ x: mid + Math.cos(th) * k * 3.4, y: y + Math.sin(th) * k * 3.4 * (q % 2 ? 0.7 : 1), s: 4.2 - 0.5 * k, a: 1.1 * (1 - k / 5), c: STAR, at: RULE0, head: 0.6, group: 1, u: 0.5 });
  }
  return out;
}

interface DialBead {
  th: number; r: number; s: number; a: number; c: RGB;
  /** 0 rim, 1 minute tick, 2 month jewel, 3 cardinal diamond, 4 zenith star */
  kind: number;
}

/** The vernier dial: 60 graduations, twelve month jewels, three cardinal diamonds and the zenith star, on a double rim. */
function vernierDial(rDial: number, budget: number, worked: boolean): DialBead[] {
  const out: DialBead[] = [];
  const rimC = worked ? mix(COOL_A, COOL_B, 0.42) : mix(WARM_A, WARM_B, 0.42);
  const subRimC = worked ? mix(COOL_A, DIM_RGB, 0.22) : mix(WARM_A, DIM_RGB, 0.22);
  const tickC = worked ? mix(ICE, COOL_B, 0.24) : mix(STAR, WARM_A, 0.38);
  const jewelC = worked ? mix(ICE, STAR, 0.5) : STAR;
  const goldC = mix(STAR, WARM_A, 0.45);
  for (let q = 0; q < 4; q++) {
    const th = -HALF_PI + (q * Math.PI) / 2;
    const zenith = q === 0;
    const reach = zenith ? 26 : 15;
    out.push({ th, r: rDial, s: zenith ? 13.5 : 9.4, a: zenith ? 2.5 : 1.92, c: zenith ? GOLD : jewelC, kind: zenith ? 4 : 3 });
    const steps = zenith ? 6 : 4;
    for (let k = 1; k <= steps; k++) {
      const f = k / steps;
      const dr = reach * Math.pow(f, 1.15);
      const dt = (reach * 0.78 * Math.pow(f, 1.15)) / rDial;
      const sz = lerp(zenith ? 6.8 : 5.2, 2.9, f);
      const al = (zenith ? 2.05 : 1.5) * Math.pow(1 - f, 1.28);
      const cc = zenith ? (f < 0.44 ? STAR : goldC) : jewelC;
      const outDr = q === 2 ? dr * 0.3 : dr * 0.85;
      out.push({ th, r: rDial + outDr, s: sz, a: al, c: cc, kind: zenith ? 4 : 3 });
      out.push({ th, r: rDial - dr, s: sz, a: al, c: cc, kind: zenith ? 4 : 3 });
      out.push({ th: th + dt, r: rDial, s: sz * 0.92, a: al * 0.9, c: cc, kind: zenith ? 4 : 3 });
      out.push({ th: th - dt, r: rDial, s: sz * 0.92, a: al * 0.9, c: cc, kind: zenith ? 4 : 3 });
    }
  }
  const dense = budget >= 700;
  for (let t = 0; t < 60; t++) {
    const th = -HALF_PI + (t / 60) * TAU;
    if (t % 15 === 0) continue;
    if (t % 5 === 0) {
      out.push({ th, r: rDial, s: 8.4, a: 2.0, c: jewelC, kind: 2 });
      out.push({ th, r: rDial - 5.5, s: 5.4, a: 1.45, c: tickC, kind: 2 });
      out.push({ th, r: rDial - 11.5, s: 4.5, a: 1.1, c: tickC, kind: 2 });
      out.push({ th, r: rDial - 17.5, s: 3.7, a: 0.8, c: rimC, kind: 2 });
    } else if (dense || t % 2 === 0) {
      out.push({ th, r: rDial - 3.5, s: 4.1, a: 1.02, c: tickC, kind: 1 });
      out.push({ th, r: rDial - 8.2, s: 3.4, a: 0.68, c: rimC, kind: 1 });
    }
  }
  // A sparse year drops the faint inner track, so the rim stays one unbroken ring.
  const remain = Math.max(140, budget - out.length);
  const outerCount = Math.min(Math.round((TAU * rDial) / 2.65), Math.floor(remain * (budget < 500 ? 1 : budget < 650 ? 0.85 : 0.68)));
  const innerCount = Math.min(Math.round((TAU * (rDial - 12)) / 4.2), Math.max(0, remain - outerCount));
  for (let k = 0; k < outerCount; k++) out.push({ th: -HALF_PI + ((k + 0.5) / outerCount) * TAU, r: rDial, s: 4.3, a: 0.88, c: rimC, kind: 0 });
  for (let k = 0; k < innerCount; k++) out.push({ th: -HALF_PI + ((k + 0.5) / innerCount) * TAU, r: rDial - 12, s: 3.2, a: 0.5, c: subRimC, kind: 0 });
  return out;
}

// ───────────────────────── who plays which star

const GONE = 0, SKY = 1, VERT = 2, HALO = 3, ARM = 4, FIL = 5, RING = 6, RING_NEW = 7, RING_GONE = 8, RAIL = 9, RAIL_NEW = 10, DIAL = 11, DIAL_NEW = 12, COMET = 13;

// ───────────────────────── the scene

/**
 * The card, the story's last beat, opening on the frame the constellation `s8` ends on. Returns the beat with what the
 * checks read: the layout, the card's mark and rings, the bloom, and each star's role in `probe`.
 */
export function card(c: Context, shape: Shape, s8: Constellation) {
  const { d, fig } = c;
  const n = d.n;
  const wide = shape === "wide";
  const last = s8.plan[s8.plan.length - 1];
  const s8End = planEnd(s8.plan);
  const geo = s8.geo;
  const role8 = s8.probe.role;
  const worked = s8.facts.worked;
  const boost = sparseBoost(d.nWarm + d.nCool);
  const k1 = 1 / boost.size, a1 = 1 / boost.alpha;

  const CARD = wide ? { cx: FIG.cx, cy: 440, size: 520 } : CARD_MARK;
  const cardVx = placeFigure(fig, CARD.cx, CARD.cy, CARD.size, 0, 0).vx;
  const K = CARD.size / geo.size;
  const KS = Math.pow(K, 0.72);
  /** The dial's rim; the year nests inside its graduations, clear of the ticks. */
  const R_DIAL = wide ? 362 : 322;
  const YEAR_MAX = R_DIAL - 25;
  /** The year ring's radius: the share cards' (0.59 of the mark), tucked so its outer agent hours clear the dial's ticks. */
  const R9 = Math.min(0.59 * CARD.size, YEAR_MAX / 1.315);
  const L = layoutOf(c, shape);
  const ringOuter = R9 * 1.32;
  const frameOuter = R_DIAL + 26;

  const seen = makeBuf(n);
  last.beat.fill(last.ms, seen, false);
  const role = new Uint8Array(n);
  const idx = new Int32Array(n).fill(-1);
  const pool: number[] = [];
  const ring8: number[] = [];
  const bullets: number[] = [];
  for (let i = 0; i < n; i++) {
    const r = role8[i];
    const lit = seen.a[i] > 0.004;
    if (r === S8.VERT) role[i] = VERT;
    else if (r === S8.HALO) role[i] = HALO;
    else if (r === S8.ARM) role[i] = ARM;
    else if (r === S8.FIL) role[i] = FIL;
    else if ((r === S8.PLATE || r === S8.MERID) && lit) ring8.push(i);
    else if (r === S8.BULLET && lit) bullets.push(i);
    else if (lit && (r === S8.SKY_KEEP || r === S8.SKY_NEW)) role[i] = SKY;
    else if (!lit) pool.push(i);
    else role[i] = GONE;
  }
  s8.probe.vertStar.forEach((i, v) => { if (i >= 0) idx[i] = v; });

  // The mark, as the constellation leaves it: each thread's beads by edge, distance along it and offset from it; each flare by star.
  const M = { x: geo.cx, y: geo.cy };
  const fe = new Int32Array(n), fAlong = new Float32Array(n), fOff = new Float32Array(n), fDist = new Float32Array(n);
  const edges = geo.edges;
  for (let i = 0; i < n; i++) {
    if (role[i] !== FIL) continue;
    const px = seen.x[i] - M.x, py = seen.y[i] - M.y;
    let best = Infinity, be = 0, bAlong = 0, bOff = 0;
    edges.forEach(([a, b], e) => {
      const len = geo.elen[e];
      const tx = (geo.rx[b] - geo.rx[a]) / len, ty = (geo.ry[b] - geo.ry[a]) / len;
      const qx = px - geo.rx[a], qy = py - geo.ry[a];
      const along = qx * tx + qy * ty;
      const off = -qx * ty + qy * tx;
      const outside = along < 0 ? -along : along > len ? along - len : 0;
      const dd = Math.hypot(outside, off);
      if (dd < best) { best = dd; be = e; bAlong = along; bOff = off; }
    });
    fe[i] = be;
    fAlong[i] = bAlong;
    fOff[i] = bOff;
    const [a, b] = edges[be];
    fDist[i] = Math.min(geo.arrive[a] + bAlong, geo.arrive[b] + geo.elen[be] - bAlong);
  }
  let maxDist = 1;
  for (let i = 0; i < n; i++) if (role[i] === FIL) maxDist = Math.max(maxDist, fDist[i]);
  for (let v = 0; v < geo.NV; v++) if (Number.isFinite(geo.arrive[v])) maxDist = Math.max(maxDist, geo.arrive[v]);
  const armV = new Int32Array(n).fill(-1);
  s8.probe.arms.forEach((i, k) => { if (i >= 0) armV[i] = s8.probe.armVert[k]; });

  // 1. Furniture first: the rail and the rule take the constellation's evidence bullets, then beads from the dark sky.
  const sp = pool.length < 1800 ? clamp(1800 / Math.max(250, pool.length), 1, 2.8) : 1;
  const rail = railBeads(L.chip, CMD0, sp);
  const rule = ruleBeads(L, sp);
  const fixed: Pt[] = [...rail, ...rule];
  const pt = new Int32Array(n).fill(-1);
  let cursor = 0;
  bullets.forEach((i, k) => {
    if (k < rail.length) { role[i] = RAIL; pt[i] = k; } else role[i] = GONE;
  });
  for (let k = Math.min(bullets.length, rail.length); k < fixed.length && cursor < pool.length; k++) {
    const i = pool[cursor++];
    role[i] = RAIL_NEW;
    pt[i] = k;
  }

  // 2. The dial's sweep and escapement spark.
  const cometIdx = new Int32Array(n).fill(-1);
  let cometCount = 0;
  for (let k = 0; k < 38 && cursor < pool.length; k++) {
    const i = pool[cursor++];
    role[i] = COMET;
    cometIdx[i] = k;
    cometCount++;
  }

  const th8 = new Float32Array(n), r8 = new Float32Array(n);
  for (const i of ring8) {
    th8[i] = Math.atan2(seen.y[i] - M.y, seen.x[i] - M.x);
    r8[i] = Math.hypot(seen.x[i] - M.x, seen.y[i] - M.y);
  }
  const ang = (a: number) => ((a % TAU) + TAU) % TAU;

  // 3. The loom's plate rim becomes the dial, each plate star matched to a dial bead by angle.
  const dialIdx = new Int32Array(n).fill(-1);
  const budget = clamp(Math.floor((ring8.length + (pool.length - cursor)) * 0.4), 360, 1560);
  const dialBeads = vernierDial(R_DIAL, budget, worked);
  {
    const dOrder = dialBeads.map((_, j) => j).sort((p, q) => ang(dialBeads[p].th + HALF_PI) - ang(dialBeads[q].th + HALF_PI));
    const plate: number[] = [];
    for (let q = ring8.length - 1; q >= 0; q--) {
      if (role8[ring8[q]] === S8.PLATE) { plate.push(ring8[q]); ring8.splice(q, 1); }
    }
    plate.sort((p, q) => ang(th8[p] + HALF_PI) - ang(th8[q] + HALF_PI));
    const used = new Uint8Array(dOrder.length);
    const P = plate.length, D = dOrder.length;
    if (P >= D) {
      for (let j = 0; j < D; j++) {
        const s = Math.min(P - 1, Math.floor(((j + 0.5) * P) / D));
        role[plate[s]] = DIAL;
        dialIdx[plate[s]] = dOrder[j];
      }
      for (let s = 0; s < P; s++) if (role[plate[s]] !== DIAL) ring8.push(plate[s]);
    } else {
      for (let s = 0; s < P; s++) {
        const j = Math.min(D - 1, Math.floor(((s + 0.5) * D) / P));
        role[plate[s]] = DIAL;
        dialIdx[plate[s]] = dOrder[j];
        used[j] = 1;
      }
      for (let j = 0; j < D && cursor < pool.length; j++) {
        if (used[j]) continue;
        const i = pool[cursor++];
        role[i] = DIAL_NEW;
        dialIdx[i] = dOrder[j];
      }
    }
  }

  // 4. The year ring (ring.ts), its stars first from what is left of the loom's rings, matched by angle.
  const rnd = rng(hashString("screen-09-final-ring") ^ d.seed);
  let acc = 0;
  let targets = yearRing(d.recap, R9)
    .filter((q) => {
      if (q.warm) return true;
      const before = Math.floor(acc);
      acc += 0.62;
      return Math.floor(acc) > before;
    })
    .map((q) => (q.r > YEAR_MAX ? { ...q, r: YEAR_MAX - Math.min(10, (q.r - YEAR_MAX) * 0.2) } : q));
  const room = ring8.length + (pool.length - cursor);
  if (targets.length > room) targets = Array.from({ length: room }, (_, j) => targets[Math.floor(((j + 0.5) * targets.length) / room)]);
  const tOrder = targets.map((_, j) => j).sort((p, q) => ang(targets[p].a + HALF_PI) - ang(targets[q].a + HALF_PI));
  const sOrder = [...ring8].sort((p, q) => ang(th8[p] + HALF_PI) - ang(th8[q] + HALF_PI));
  const tq = new Int32Array(n).fill(-1);
  const S = sOrder.length, TT = tOrder.length;
  const taken = new Uint8Array(TT);
  if (S >= TT) {
    const usedStar = new Uint8Array(S);
    for (let j = 0; j < TT; j++) {
      const s = Math.min(S - 1, Math.floor(((j + 0.5) * S) / TT));
      usedStar[s] = 1;
      tq[sOrder[s]] = tOrder[j];
      role[sOrder[s]] = RING;
      taken[j] = 1;
    }
    sOrder.forEach((i, s) => { if (!usedStar[s]) role[i] = RING_GONE; });
  } else {
    sOrder.forEach((i, s) => {
      const j = Math.min(TT - 1, Math.floor(((s + 0.5) * TT) / S));
      tq[i] = tOrder[j];
      role[i] = RING;
      taken[j] = 1;
    });
    for (let j = 0; j < TT && cursor < pool.length; j++) {
      if (taken[j]) continue;
      const i = pool[cursor++];
      tq[i] = tOrder[j];
      role[i] = RING_NEW;
    }
  }
  const tTh = new Float32Array(targets.length), tR = new Float32Array(targets.length), tS = new Float32Array(targets.length), tA = new Float32Array(targets.length);
  const tC: RGB[] = [];
  const sk = Math.max(R9 / 300, 0.75);
  const warmP = LOOK.points.warm, coolP = LOOK.points.cool;
  targets.forEach((q, j) => {
    tTh[j] = q.a;
    tR[j] = q.r;
    const p = q.warm ? warmP : coolP;
    tS[j] = (p.size[0] + (p.size[1] - p.size[0]) * rnd()) * sk * (q.warm ? 1 : 0.9);
    tA[j] = (q.warm ? 0.95 : 0.5) * (0.5 + 0.5 * rnd());
    tC.push(mix(hex(p.from), hex(p.to), rnd()));
  });
  const inner = R9 + 26 * (R9 / 300);

  // The sky stays where the constellation left it, dimmed where the card's type and its frame sit and over the share buttons.
  const nameY8 = s8.layouts.normal.name.y;
  const safe8 = (x: number, y: number) => {
    if (wide) return x < 880 ? 0.5 + 0.5 * smooth(clamp01((x - 700) / 180)) : 1;
    if (y < 300) return 0.55 + 0.45 * smooth(clamp01((y - 160) / 140));
    const top = nameY8 - 150;
    return y > top ? 0.5 + 0.5 * (1 - smooth(clamp01((y - top) / 120))) : 1;
  };
  const safe9 = (x: number, y: number) => {
    let f = 1;
    const dm = Math.hypot(x - CARD.cx, y - CARD.cy);
    f *= 0.42 + 0.58 * smooth(clamp01((dm - frameOuter + 30) / 90));
    if (wide) {
      f *= x < 900 ? 0.42 + 0.58 * smooth(clamp01((x - 860) / 60)) : 1;
      if (x > 960 && y > 800) f *= 0.3;
    } else {
      if (y > L.textTop) f *= 0.4;
      if (y > 1500) f *= 0.7;
    }
    return f;
  };
  const skyBase = new Float32Array(n), skyTo = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (role[i] !== SKY) continue;
    skyBase[i] = safe8(seen.x[i], seen.y[i]);
    skyTo[i] = safe9(seen.x[i], seen.y[i]);
  }

  const from = makeBuf(n);
  let reduced: boolean | undefined;
  const tw8 = (T0: number, i: number, rm: boolean) => (rm ? 1 : 0.84 + 0.16 * Math.sin(T0 * 0.0027 + d.r0[i] * 50));
  const breathe8 = (T0: number, v: number, rm: boolean) => (rm ? 1 : 1 + 0.05 * Math.sin(T0 * 0.0036 + v * 1.7));
  const tint: RGB = [0, 0, 0];
  const blend = (a: ArrayLike<number>, b: ArrayLike<number>, f: number): RGB => {
    tint[0] = a[0] + (b[0] - a[0]) * f;
    tint[1] = a[1] + (b[1] - a[1]) * f;
    tint[2] = a[2] + (b[2] - a[2]) * f;
    return tint;
  };
  const fromC: RGB = [0, 0, 0];
  const set = (out: Buf, i: number, x: number, y: number, s: number, a: number, c: ArrayLike<number>) => {
    out.x[i] = x; out.y[i] = y; out.s[i] = s; out.a[i] = a;
    out.r[i] = c[0]; out.g[i] = c[1]; out.b[i] = c[2];
  };
  const rayC = mix(STAR, GOLD, 0.22);
  const cometTail = worked ? mix(STAR, COOL_B, 0.5) : WARM_A;

  // The ray runs from your star at RAY speed: each thread bead lights as the front passes, each star kindles on arrival.
  const raySpeed = maxDist / RAY_MS;
  const vRay = new Float32Array(geo.NV);
  const vArrive = new Float32Array(geo.NV);
  for (let v = 0; v < geo.NV; v++) vArrive[v] = Number.isFinite(geo.arrive[v]) ? geo.arrive[v] : maxDist;
  const vAng = new Float64Array(geo.NV);
  for (let v = 0; v < geo.NV; v++) vAng[v] = Math.atan2(cardVx[v][1] - CARD.cy, cardVx[v][0] - CARD.cx);
  const behind = (th: number, sweep: number) => {
    let a = (sweep - th) % TAU;
    if (a < 0) a += TAU;
    return a;
  };

  /** Reduced motion: each star fades where it stood, then in where it rests. */
  function swap(out: Buf, i: number, t: number) {
    const p = clamp01(t / RM_SWAP);
    if (p >= 1) return;
    const sw = 0.25 + 0.5 * d.r0[i];
    if (p < sw) {
      const f = 1 - p / sw;
      set(out, i, from.x[i], from.y[i], from.s[i], from.a[i] * f, fromC);
    } else out.a[i] *= (p - sw) / (1 - sw);
  }

  function fill(t: number, out: Buf, rm: boolean) {
    if (reduced !== rm) {
      last.beat.fill(last.ms, from, rm);
      reduced = rm;
    }
    if (t <= 0) {
      copyPoints(out, from);
      return;
    }
    const T8 = s8End + t;
    const e = rm ? 1 : easeInOutCubic(clamp01(t / GLIDE_MS));
    const k = lerp(1, K, e), ks = lerp(1, KS, e);
    const cx = lerp(M.x, CARD.cx, e), cy = lerp(M.y, CARD.cy, e);
    const offK = lerp(1, 0.9, e);
    const rest = rm ? 0 : smooth(clamp01((t - 2600) / 900));
    const peakT = rm ? RM_PEAK : PEAK_AT;
    const glint = rm ? 0.5 * Math.exp(-(((t - peakT) / 420) ** 2)) : t > peakT - 120 ? Math.exp(-(t - peakT + 120) / 520) * clamp01((t - peakT + 120) / 120) : 0;
    const skyMix = rm ? clamp01(t / RM_SWAP) : smooth(clamp01(t / 1200));
    const breath = rm ? 1 : 1 + 0.07 * rest * Math.sin((TAU * t) / 5200);

    // The ray, then its echo at rest: a front position (thread distance) and a strength.
    let wave = -1e9, amp = 0;
    if (!rm) {
      const t0 = peakT - RAY_LEAD;
      if (t >= t0 && t < t0 + RAY_MS * 1.8) { wave = (t - t0) * raySpeed; amp = 1; }
      const e0 = peakT + ECHO_AFTER;
      if (t >= e0) {
        const local = (t - e0) % ECHO_EVERY;
        if (local < RAY_MS * 1.8) { wave = local * raySpeed * 0.9; amp = ECHO_AMP * rest; }
      }
    }
    const width = raySpeed * 70;
    for (let v = 0; v < geo.NV; v++) {
      if (amp <= 0) { vRay[v] = 0; continue; }
      const ms = (wave - vArrive[v]) / raySpeed;
      vRay[v] = amp * clamp01((ms + 50) / 50) * Math.exp(-Math.max(0, ms) / 340);
    }

    // A comet sweeps the rim and crowns the zenith on the bloom; at rest an escapement spark glides round.
    const sweep0 = peakT - SWEEP_MS;
    const sweepP = !rm ? clamp01((t - sweep0) / SWEEP_MS) : 0;
    const sweeping = !rm && t >= sweep0 && t < sweep0 + SWEEP_MS + 700;
    const sweepAng = -HALF_PI + easeInOutCubic(sweepP) * TAU;
    const sweepDone = easeInOutCubic(sweepP) * TAU;
    const sweepFade = sweeping ? 1 - clamp01((t - sweep0 - SWEEP_MS) / 700) : 0;
    const escAng = !rm && t > peakT + 280 ? -HALF_PI + ((t - (peakT + 280)) / 16000) * TAU : -HALF_PI;
    const escOn = !rm ? smooth(clamp01((t - (peakT + 600)) / 900)) : 0;
    const sweptAt = (th: number) => {
      if (!sweeping) return 0;
      const b = behind(th, sweepAng);
      return b <= sweepDone + 0.02 ? Math.exp(-b / 0.52) * sweepFade : 0;
    };
    const escAt = (th: number) => (escOn <= 0.001 ? 0 : Math.exp(-behind(th, escAng) / 0.22) * escOn);

    for (let i = 0; i < n; i++) {
      fromC[0] = from.r[i]; fromC[1] = from.g[i]; fromC[2] = from.b[i];
      switch (role[i]) {
        case SKY: {
          const tw = rm ? 1 : tw8(T8, i, rm) / tw8(s8End, i, rm);
          set(out, i, from.x[i], from.y[i], from.s[i], from.a[i] * tw * lerp(1, skyTo[i] / skyBase[i], skyMix), fromC);
          continue;
        }
        case VERT: {
          const v = idx[i];
          const root = v === geo.root;
          const x = e >= 1 ? cardVx[v][0] : cx + (geo.vx[v][0] - M.x) * k;
          const y = e >= 1 ? cardVx[v][1] : cy + (geo.vx[v][1] - M.y) * k;
          const br = breathe8(T8, v, rm) / breathe8(s8End, v, rm);
          const flash = (root ? glint : glint * 0.3) + vRay[v] * (root ? 0.3 : 0.9) + sweptAt(vAng[v]) * 0.35;
          const sz = from.s[i] * ks * br * (1 + 0.38 * flash);
          set(out, i, x, y, sz, from.a[i] * (1 + 0.95 * flash), flash > 0.01 ? blend(fromC, root ? GOLD : rayC, clamp01(0.4 * flash)) : fromC);
          if (rm) swap(out, i, t);
          continue;
        }
        case HALO: {
          const x = e >= 1 ? cardVx[geo.root][0] : cx + (geo.vx[geo.root][0] - M.x) * k;
          const y = e >= 1 ? cardVx[geo.root][1] : cy + (geo.vx[geo.root][1] - M.y) * k;
          set(out, i, x, y, from.s[i] * ks * (1 + 0.25 * glint), from.a[i] * (1 + 0.8 * glint) * breath, fromC);
          if (rm) swap(out, i, t);
          continue;
        }
        case ARM: {
          const v = armV[i];
          if (v < 0) { set(out, i, from.x[i], from.y[i], from.s[i], 0, fromC); continue; }
          const vx = geo.vx[v][0], vy = geo.vx[v][1];
          const root = v === geo.root;
          const lit = (root ? 0.3 : 0.12) * glint + 0.22 * vRay[v];
          const x = cx + (vx - M.x) * k + (from.x[i] - vx) * k * (1 + lit);
          const y = cy + (vy - M.y) * k + (from.y[i] - vy) * k * (1 + lit);
          set(out, i, x, y, from.s[i] * ks, from.a[i] * (1 + 0.6 * glint + 1.1 * vRay[v]), vRay[v] > 0.05 ? blend(fromC, rayC, clamp01(0.5 * vRay[v])) : fromC);
          if (rm) swap(out, i, t);
          continue;
        }
        case FIL: {
          const ed = fe[i];
          const [a, b] = edges[ed];
          const len = geo.elen[ed];
          const tx = (geo.rx[b] - geo.rx[a]) / len, ty = (geo.ry[b] - geo.ry[a]) / len;
          const along = fAlong[i] * k, off = fOff[i] * offK;
          const x = cx + geo.rx[a] * k + tx * along - ty * off;
          const y = cy + geo.ry[a] * k + ty * along + tx * off;
          let a2 = from.a[i], sz = from.s[i] * ks;
          let col: ArrayLike<number> = fromC;
          if (!rm) {
            const tw = 1 + 0.09 * rest * Math.sin(t * 0.0023 + d.r1[i] * 40);
            let ray = 0;
            if (amp > 0) {
              const dd = wave - fDist[i];
              const front = Math.exp(-((dd / width) ** 2));
              const tail = dd > 0 ? 0.42 * Math.exp(-dd / (width * 2.6)) : 0;
              ray = amp * Math.max(front, tail);
            }
            a2 *= tw * (1 + 2.8 * ray);
            sz *= 1 + 0.55 * ray;
            if (ray > 0.04) col = blend(fromC, rayC, clamp01(0.85 * ray));
          }
          set(out, i, x, y, sz, a2, col);
          if (rm) swap(out, i, t);
          continue;
        }
        case DIAL:
        case DIAL_NEW: {
          const db = dialBeads[dialIdx[i]];
          const p = rm ? 1 : easeInOutCubic(clamp01((t - 140 - 160 * d.r1[i]) / 1280));
          const th = db.th;
          const rr = db.r * (k / K);
          const sw = sweptAt(th);
          const es = escAt(th);
          const crown = db.kind === 4 ? glint * 1.15 : db.kind >= 2 ? glint * 0.4 : glint * 0.18;
          const wake = rm ? 1 : db.kind >= 2 ? lerp(0.55, 1, clamp01((t - (sweep0 + (ang(th + HALF_PI) / TAU) * SWEEP_MS)) / 180)) : 1;
          const tw = rm ? 1 : 1 + rest * 0.06 * Math.sin(t * 0.002 + d.r0[i] * 60);
          const targetS = db.s * k1 * (1 + 0.45 * sw + 0.25 * es + 0.28 * crown);
          const targetA = db.a * a1 * wake * tw * (1 + 1.35 * sw + 0.7 * es + 0.8 * crown);
          const col = sw > 0.08 || es > 0.12 ? blend(db.c, STAR, clamp01(0.65 * sw + 0.45 * es)) : db.c;
          if (role[i] === DIAL_NEW) {
            const on = rm ? ramp(t, 280, 520, smooth) : smooth(clamp01((t - 560 - 460 * d.r0[i]) / 520));
            set(out, i, cx + Math.cos(th) * rr, cy + Math.sin(th) * rr, targetS, targetA * on, col);
          } else if (rm) {
            set(out, i, CARD.cx + Math.cos(th) * db.r, CARD.cy + Math.sin(th) * db.r, targetS, targetA, col);
            swap(out, i, t);
          } else {
            let dt = th - th8[i];
            dt -= TAU * Math.round(dt / TAU);
            const curTh = th8[i] + dt * p;
            const curR = lerp(r8[i] * k, rr, p);
            set(out, i, cx + Math.cos(curTh) * curR, cy + Math.sin(curTh) * curR, lerp(from.s[i] * ks, targetS, p), lerp(from.a[i], targetA, p), blend(fromC, col, p));
          }
          continue;
        }
        case COMET: {
          const ck = cometIdx[i];
          if (rm) {
            set(out, i, CARD.cx, CARD.cy - R_DIAL, 2, 0, STAR);
            continue;
          }
          if (t >= sweep0 && t <= sweep0 + SWEEP_MS + 360) {
            const lt = t - sweep0 - ck * 6.5;
            if (lt <= 0 || lt > SWEEP_MS + 120) { set(out, i, CARD.cx, CARD.cy - R_DIAL, 2, 0, STAR); continue; }
            const th = -HALF_PI + easeInOutCubic(clamp01(lt / SWEEP_MS)) * TAU;
            const rr = R_DIAL * (k / K);
            const tail = Math.pow(1 - ck / Math.max(1, cometCount), 1.7);
            const env = clamp01(lt / 60) * (1 - clamp01((lt - SWEEP_MS + 50) / 170));
            const head = ck === 0;
            set(out, i, cx + Math.cos(th) * rr, cy + Math.sin(th) * rr, (head ? 12.5 : 3.4 + 5.4 * tail) * k1, (head ? 3.0 : 1.75 * tail) * env * a1, head ? STAR : mix(STAR, cometTail, ck / cometCount));
          } else if (escOn > 0.001 && ck < 9) {
            const tail = Math.pow(1 - ck / 9, 1.65);
            const th = escAng - ck * 0.016;
            const head = ck === 0;
            set(out, i, CARD.cx + Math.cos(th) * R_DIAL, CARD.cy + Math.sin(th) * R_DIAL, (head ? 8.8 : 3.2 + 3.2 * tail) * k1, (head ? 1.9 : 0.9 * tail) * escOn * a1, head ? STAR : WARM_CHIP);
          } else set(out, i, CARD.cx, CARD.cy - R_DIAL, 2, 0, STAR);
          continue;
        }
        case RING:
        case RING_NEW: {
          const j = tq[i];
          const r0 = d.r0[i];
          const sw = sweptAt(tTh[j]) * 0.6 + escAt(tTh[j]) * 0.18;
          const tw = rm ? 1 : 1 + rest * 0.08 * Math.sin(t * 0.0019 + r0 * 70);
          if (rm) {
            set(out, i, CARD.cx + Math.cos(tTh[j]) * tR[j], CARD.cy + Math.sin(tTh[j]) * tR[j], tS[j] * k1, tA[j] * a1, tC[j]);
            if (role[i] === RING) swap(out, i, t);
            else out.a[i] *= clamp01((t - 300 - 400 * r0) / 500);
            continue;
          }
          const warm = tR[j] < inner - 4;
          if (role[i] === RING) {
            const p = easeInOutCubic(clamp01((t - 260 - 220 * d.r1[i]) / 1450));
            let dt = tTh[j] - th8[i];
            dt -= TAU * Math.round(dt / TAU);
            const th = th8[i] + dt * p;
            const rr = lerp(r8[i] * k, tR[j] * (k / K), p);
            const col = sw > 0.08 ? blend(tC[j], STAR, 0.4 * sw) : blend(fromC, tC[j], p);
            set(out, i, cx + Math.cos(th) * rr, cy + Math.sin(th) * rr, lerp(from.s[i] * ks, tS[j] * k1, p) * (1 + 0.22 * sw), lerp(from.a[i], tA[j] * a1, p) * tw * (1 + sw), col);
            continue;
          }
          const start = warm ? 620 + 520 * r0 : 900 + 700 * clamp01((tR[j] - inner) / Math.max(1, ringOuter - inner)) + 200 * r0;
          const p = clamp01((t - start) / (warm ? 600 : 760));
          const rr = (warm ? tR[j] : lerp(inner, tR[j], easeOutCubic(p))) * (k / K);
          const col = sw > 0.08 ? blend(tC[j], STAR, 0.4 * sw) : tC[j];
          set(out, i, cx + Math.cos(tTh[j]) * rr, cy + Math.sin(tTh[j]) * rr, tS[j] * k1 * (0.7 + 0.3 * p) * (1 + 0.22 * sw), tA[j] * a1 * smooth(p) * tw * (1 + sw), col);
          continue;
        }
        case RING_GONE: {
          const fade = rm ? 1 - clamp01(t / (RM_SWAP * 0.6)) : 1 - smooth(clamp01((t - 300) / 800));
          set(out, i, rm ? from.x[i] : cx + Math.cos(th8[i]) * r8[i] * k, rm ? from.y[i] : cy + Math.sin(th8[i]) * r8[i] * k, rm ? from.s[i] : from.s[i] * ks, from.a[i] * fade, fromC);
          continue;
        }
        case RAIL:
        case RAIL_NEW: {
          const q = fixed[pt[i]];
          const at = rm ? RM_AT : q.at;
          const on = rm ? ramp(t, RM_AT, 400, smooth) : clamp01((t - at) / 70);
          const head = rm || t < at ? 0 : Math.exp(-(t - at) / 85) * q.head;
          const shimmer = rm ? 1 : 1 + rest * (0.07 * Math.sin(t * 0.0021 + d.r2[i] * 60) + (q.group === 0 ? 0.12 * Math.pow(Math.max(0, Math.sin(q.u * Math.PI - t * 0.0009)), 4) : 0));
          const pulse = q.group === 0 ? 1 + 0.3 * glint : 1 + 0.18 * glint;
          set(out, i, q.x, q.y, q.s * k1 * (1 + 0.65 * head), (q.a * on + 1.5 * head) * a1 * shimmer * pulse, head > 0.05 ? blend(q.c, STAR, clamp01(head)) : q.c);
          if (role[i] === RAIL && !rm) {
            const p = easeInOutCubic(clamp01((t - (at - 700)) / 700));
            if (p < 1) {
              const bend = 0.12 * Math.sin(Math.PI * p);
              const dx = out.x[i] - from.x[i], dy = out.y[i] - from.y[i];
              out.x[i] = from.x[i] + dx * p - dy * bend;
              out.y[i] = from.y[i] + dy * p + dx * bend;
              out.a[i] = Math.max(out.a[i], from.a[i] * (1 - p));
              out.s[i] = lerp(from.s[i], out.s[i], p);
            }
          }
          if (role[i] === RAIL && rm) swap(out, i, t);
          continue;
        }
        case GONE: {
          const f = rm ? 1 - clamp01(t / (RM_SWAP * 0.6)) : 1 - smooth(clamp01(t / 600));
          set(out, i, from.x[i], from.y[i], from.s[i], from.a[i] * f, fromC);
          continue;
        }
        default:
          set(out, i, from.x[i], from.y[i], from.s[i], 0, fromC);
      }
    }
  }

  /** The scene's one bloom, gentle: from the constellation's settled light to the peak on the zenith, then rest. */
  function light(t: number, rm: boolean): Light {
    const start = lightAtEnd(last, rm);
    const at = rm ? RM_PEAK : PEAK_AT;
    const rise = rm ? 600 : 520;
    if (t <= at) return blendLight(blendLight(start, QUIET, ramp(t, 0, rm ? 300 : 700, smooth)), PEAK, ramp(t, at - rise, rise, smooth));
    return blendLight(PEAK, REST, ramp(t, at, rm ? 1800 : 1500, smooth));
  }

  const beat: Beat = {
    textFadeMs: 0,
    fill: (t, o, rm) => fill(Math.min(t, CARD_MS), o, rm),
    light: (t, rm) => light(Math.min(t, CARD_MS), rm),
    text: ({ ctx, rm }, t, fade) => drawCard(ctx, L, Math.min(t, CARD_MS), fade, rm),
  };
  const plan: PlannedBeat[] = [{ id: "card", scene: "card", ms: CARD_MS, beat }];
  return {
    plan, layout: L, card: CARD, cardVx, R9, R_DIAL, ringOuter, worked,
    /** When the bloom peaks, from the start of the card. */
    peakAt: (rm: boolean) => (rm ? RM_PEAK : PEAK_AT),
    peak: PEAK,
    probe: { vertStar: s8.probe.vertStar, role, sky: (i: number) => role[i] === SKY, rail: rail.length, rule: rule.length, ring: targets.length, dial: dialBeads.length },
  };
}
