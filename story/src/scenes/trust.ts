import { COL, FRAMES, NOTE, makeBuf, sparseBoost, type Beat, type Buf, type Context, type Light, type Shape } from "../beats";
import * as F from "../format";
import { C_DIM, C_INK, C_RED, C_WARM, COOL_A, COOL_B, RED_A, RED_B, WARM_A, WARM_B, hex, mix, type RGB } from "../palette";
import * as T from "../type";
import { trustCopy, type Records } from "../trust";
import { clamp, clamp01, easeInOutSine, lerp, ramp, smooth } from "../util";
import { QUIET_LIGHT, blendLight, copyPoints, lightAtEnd, type PlannedBeat, type Prior } from "./plan";

const TAU = Math.PI * 2;
/** A bead's size grows with nearness, but only so far, so the nearest days stay beads and never blobs. */
const vis = (s: number) => clamp(s, 0.7, 1.55);

/**
 * 6. Trust, the Crimson Rift (locked 2 December). The scene before streams into the year's days: your prompts warm, your
 * agents' work cool, and, only where session records reach, a pale thread for the record of interruptions. A front then
 * runs along the record and every interruption strikes red on its own day while the crimson count climbs with the
 * strikes; the last strike is the scene's one bloom. With no interruptions the thread stays unbroken and a calm crest of
 * light runs along it instead.
 */
const TRAVEL_MS = 700;
const TRAVEL_END = 1500;
const SWEEP_AT = 1800;
const CREST_AT = 1700;
const CREST_SPAN = 2100;
const SETTLE_MS = 2300;
const CALM_SETTLE = 2000;
const RM_AT = 700;
const RM_PEAK = 1200;
const TEXT_FADE = 300;
/** Within a day, each further interruption strikes this much later, so a heavy day builds its stack. */
const STACK_MS = 22;
const STACK_CAP = 260;

const PEAK_RED: Light = { exposure: 1.8, bloom: 1.56 };
const PEAK_CALM: Light = { exposure: 1.56, bloom: 1.36 };
const SETTLED: Light = { exposure: 1.14, bloom: 0.94 };
const PEAK_RISE = 480;
const PEAK_FALL = 1300;

const INK = hex("#efe9de");
const ICE = hex("#e8f4ff");
const HOT = hex("#ffe2d6");
const PALE = mix(INK, COOL_B, 0.35);
const TICK_C = mix(COOL_A, hex("#b0aca4"), 0.55);
const MONTH_C = mix(INK, hex("#b0aca4"), 0.35);
const CREST_C = mix(hex("#fff6ea"), WARM_B, 0.25);
const FLARE_C = mix(RED_B, HOT, 0.3);
const KEY_WARM = mix(WARM_A, WARM_B, 0.45);
const KEY_COOL = mix(COOL_A, COOL_B, 0.5);

type Data = Context["d"];
type V3 = [number, number, number];
type Box = [x0: number, y0: number, x1: number, y1: number];

/**
 * The faint sky a scene before left drifting (the run seeds it at `r1` of the frame's height and every later scene holds
 * it there), never part of a form. Matched to a hundredth of a pixel, so an origin that drew no such sky leaves nothing
 * behind.
 */
export function driftingSky(d: Data, seen: Buf, height: number): Uint8Array {
  const sky = new Uint8Array(d.n);
  for (let i = 0; i < d.n; i++) sky[i] = Number(!d.red[i] && seen.a[i] > 0.003 && seen.a[i] < 0.6 && seen.s[i] < 5 && Math.abs(seen.y[i] - d.r1[i] * height) < 0.01);
  return sky;
}

// ───────────────────────── what the records say

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0);

export interface Facts {
  interruptions: number;
  records: Records;
  tA: number;
  tB: number;
  span: number;
  days: { num: number; p: number; m: number }[];
  maxP: number;
  maxM: number;
  /** The first day the interruption records cover, or null when there are none. */
  covFrom: number | null;
  /** Each day with red points, in day order: the points, ordered as data.ts orders them. */
  red: { num: number; ids: number[] }[];
  cMax: number;
  nRed: number;
  /** Month spans inside the window: the first day shown and the last. */
  months: { a: number; b: number; m: number }[];
}

export function readTrust(d: Data): Facts {
  const R = d.recap;
  const cov = d.coverage;
  const records: Records = cov.none ? "gone" : cov.partial ? "partial" : "full";
  const redDays = new Set<number>();
  for (let i = 0; i < d.n; i++) if (d.red[i]) redDays.add(d.day[i]);
  const active = d.days.filter((x, k) => x.prompts > 0 || x.minutes > 0 || redDays.has(k));
  const tA = active.length ? active[0].num : d.days[0].num;
  const tB = active.length ? active[active.length - 1].num : tA;
  const span = Math.max(1, tB - tA + 1);
  const days = d.days.filter((x) => x.num >= tA && x.num <= tB).map((x) => ({ num: x.num, p: x.prompts, m: x.minutes }));
  const covFrom = cov.none ? null : cov.partial && F.validDate(cov.from) ? clamp(F.dayNumber(cov.from), tA, tB) : tA;
  const by = new Map<number, number[]>();
  for (let i = 0; i < d.n; i++) {
    if (!d.red[i]) continue;
    const dn = d.days[d.day[i]].num;
    (by.get(dn) ?? by.set(dn, []).get(dn)!).push(i);
  }
  const red = [...by.entries()].sort((a, b) => a[0] - b[0]).map(([dn, ids]) => ({ num: dn, ids: ids.sort((a, b) => d.redOrder[a] - d.redOrder[b] || a - b) }));
  const months: Facts["months"] = [];
  for (let dn = tA; dn <= tB; dn++) {
    const p = F.parseDate(F.dateFromDayNumber(dn));
    if (dn === tA || p.d === 1) months.push({ a: dn, b: dn, m: p.m - 1 });
    else months[months.length - 1].b = dn;
  }
  return {
    interruptions: num(R.trust?.interruptions?.count),
    records,
    tA,
    tB,
    span,
    days,
    maxP: Math.max(1e-9, ...days.map((x) => x.p)),
    maxM: Math.max(1e-9, ...days.map((x) => x.m)),
    covFrom,
    red,
    cMax: Math.max(1, ...red.map((r) => r.ids.length)),
    nRed: d.nRed,
    months,
  };
}

// ───────────────────────── timing

export function timingOf(f: Facts) {
  const strikes = f.interruptions > 0 && f.red.length > 0;
  const r0 = f.red[0]?.num ?? f.tA;
  const r1 = f.red[f.red.length - 1]?.num ?? f.tB;
  const sweep = f.red.length > 1 ? clamp(1500 + 22 * f.red.length, 2000, 3200) : 700;
  const strikeAt = (dn: number) => (f.red.length > 1 ? SWEEP_AT + ((dn - r0) / Math.max(1, r1 - r0)) * sweep : SWEEP_AT + 350);
  const stackMs = (j: number) => Math.min(STACK_CAP, j * STACK_MS);
  const fires: number[] = [];
  for (const r of f.red) r.ids.forEach((_, j) => fires.push(strikeAt(r.num) + stackMs(j)));
  fires.sort((a, b) => a - b);
  const red = f.interruptions > 0;
  const end = strikes ? fires[fires.length - 1] : red ? SWEEP_AT + 2000 : CREST_AT + CREST_SPAN;
  const at = end + (red ? 140 : 100);
  return {
    red,
    strikes,
    r0,
    r1,
    sweep,
    strikeAt,
    stackMs,
    end,
    ms: at + (red ? SETTLE_MS : CALM_SETTLE),
    peak: (rm: boolean) => (rm ? RM_PEAK : at),
    /** How far the front has run along the days, as a day number. */
    front: (t: number) => (f.red.length > 1 ? r0 + ((t - SWEEP_AT) / sweep) * (r1 - r0) : r0 + (t >= SWEEP_AT + 350 ? 1 : -1)),
    /** The crest of a year with no interruptions, as a fraction of the window. */
    crest: (t: number) => (t - CREST_AT) / CREST_SPAN,
    /** The count shown: the interruptions whose red has struck, exact once the last has. */
    count(t: number, rm: boolean) {
      if (rm || t >= end) return f.interruptions;
      if (!strikes) return Math.round(f.interruptions * clamp01((t - SWEEP_AT) / 2000));
      let lo = 0;
      let hi = fires.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (fires[mid] <= t) lo = mid + 1;
        else hi = mid;
      }
      return Math.round((f.interruptions * lo) / fires.length);
    },
  };
}
type Timing = ReturnType<typeof timingOf>;

// ───────────────────────── the camera

interface Cam {
  yaw: number;
  tilt: number;
  f: number;
}
interface Pose extends Cam {
  k: number;
  cx: number;
  cy: number;
}
type Proj = (x: number, y: number, z: number) => [x: number, y: number, scale: number, depth: number];

/** World: x right, y down, z away. The camera turns by yaw about the vertical, then looks down by tilt. It projects into one array it reuses, so a frame makes no garbage: read or copy the result before the next call. */
function projector(p: Pose): Proj {
  const o: ReturnType<Proj> = [0, 0, 0, 0];
  const cy = Math.cos(p.yaw);
  const sy = Math.sin(p.yaw);
  const ct = Math.cos(p.tilt);
  const st = Math.sin(p.tilt);
  return (x, y, z) => {
    const x1 = x * cy + z * sy;
    const z1 = -x * sy + z * cy;
    const y2 = y * ct - z1 * st;
    const z2 = y * st + z1 * ct;
    const s = p.f / (p.f + z2);
    o[0] = p.cx + p.k * x1 * s;
    o[1] = p.cy + p.k * y2 * s;
    o[2] = s;
    o[3] = z2;
    return o;
  };
}

function fitOne(samples: V3[], cam: Cam, box: Box): Pose {
  const P = projector({ ...cam, k: 1, cx: 0, cy: 0 });
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y, z] of samples) {
    const [px, py] = P(x, y, z);
    x0 = Math.min(x0, px);
    x1 = Math.max(x1, px);
    y0 = Math.min(y0, py);
    y1 = Math.max(y1, py);
  }
  const [bx0, by0, bx1, by1] = box;
  const k = Math.min((bx1 - bx0) / Math.max(1, x1 - x0), (by1 - by0) / Math.max(1, y1 - y0));
  return { ...cam, k, cx: (bx0 + bx1) / 2 - (k * (x0 + x1)) / 2, cy: (by0 + by1) / 2 - (k * (y0 + y1)) / 2 };
}

/** The camera swings from its opening view to its closing one while the front runs, fitted at both ends. */
function camera(samples: V3[], from: Cam, to: Cam, box: Box, tm: Timing) {
  const a = fitOne(samples, from, box);
  const b = fitOne(samples, to, box);
  const end = tm.end;
  return (t: number, rm: boolean): Pose => {
    const p = rm ? 1 : easeInOutSine(clamp01((t - 150) / (end - 150)));
    return { yaw: lerp(a.yaw, b.yaw, p), tilt: lerp(a.tilt, b.tilt, p), f: lerp(a.f, b.f, p), k: lerp(a.k, b.k, p), cx: lerp(a.cx, b.cx, p), cy: lerp(a.cy, b.cy, p) };
  };
}

function boxFor(shape: Shape): Box {
  return shape === "wide" ? [900, 96, 1856, 790] : [44, 720, 1036, 1470];
}

// ───────────────────────── the rift

const WARM = 2;
const COOL = 3;
const THREAD = 4;
const AXISB = 5;
const MONTH = 6;
const BOLT = 7;
const RED = 8;
const FLARE = 9;
const KEY = 10;
const FADE = 0;
const SKY = 1;
type Pool = "warm" | "cool" | "pale" | "dark";
const WARM_FIRST: Pool[] = ["warm", "pale", "cool", "dark"];
const COOL_FIRST: Pool[] = ["cool", "pale", "warm", "dark"];
const PALE_FIRST: Pool[] = ["pale", "cool", "warm", "dark"];
const LATER: Pool[] = ["dark", "pale", "cool", "warm"];

interface Site {
  role: number;
  p: V3;
  dn: number;
  aux: number;
  edge: number;
  dl: number;
  prefs: Pool[];
  idx: number;
}
const site = (role: number, p: V3, dn: number, extra: Partial<Site> = {}): Site => ({ role, p, dn, aux: 0, edge: 0, dl: 0, prefs: PALE_FIRST, idx: -1, ...extra });

interface Geo {
  sites: Site[];
  samples: V3[];
  from: Cam;
  to: Cam;
  /** A point on the time axis at a (fractional) day, which the month labels hang under. */
  axis(dn: number): V3;
  /** World units the screen should treat as one day, for bead sizes. */
  dayW: number;
}

/** Bead spacing that keeps the sites inside the stars there are, never closer than `min`. */
function withBudget(make: (sp: number) => Site[], sp: number, budget: number) {
  let sites = make(sp);
  for (let k = 0; k < 6 && sites.length > budget; k++) {
    sp *= Math.min(1.6, Math.max(1.12, Math.sqrt(sites.length / budget)));
    sites = make(sp);
  }
  return sites;
}

/**
 * The days run along a straight rift seen in one-point perspective, the recent months nearest, its seam the horizon the
 * whole form converges on. Above the seam stands a warm ridge, a column a day as tall as that day's prompts; below it
 * hangs a cool river, a column a day as deep as its agent minutes, in two banks. Through the seam runs the pale record
 * thread. An interruption day strikes as a jagged bolt across the seam and leaves a crimson stack, a bead per red point,
 * centred in it.
 */
function rift(f: Facts, budget: number, shape: Shape): Geo {
  const TW = shape === "wide" ? 1250 : 900;
  const dayW = TW / f.span;
  const x = (dn: number) => -TW / 2 + ((dn - f.tA + 0.5) / f.span) * TW;
  const G = 48;
  const Z = 12;
  const AW = 190;
  const AC = shape === "wide" ? 210 : 190;
  const AXY = G + AC + 24;
  const lanes = clamp(Math.floor((dayW * 0.6) / 6), 1, 6);
  const laneW = lanes > 1 ? Math.min(6.5, (dayW * 0.62) / (lanes - 1)) : 0;
  const u = (dn: number) => (dn - f.tA + 0.5) / f.span;
  const dlOf = (dn: number) => 140 + 560 * u(dn);
  const make = (sp: number) => {
    const sites: Site[] = [];
    for (const r of f.red)
      r.ids.forEach((i, j) => {
        const c = r.ids.length;
        const room = 2 * G - 16;
        const cols = c > 1 && room / (c - 1) < 3.6 ? 2 : 1;
        const per = Math.ceil(c / cols);
        const e = Math.min(7.5, room / Math.max(1, per - 1));
        const col = Math.floor(j / per);
        const row = j % per;
        const p: V3 = [x(r.num) + (cols > 1 ? (col - 0.5) * 3.4 : 0), (row - (Math.min(per, c - col * per) - 1) / 2) * e, 0];
        sites.push(site(RED, p, r.num, { idx: i, aux: j, edge: c, dl: dlOf(r.num) }));
      });
    for (const day of f.days) {
      const dl = dlOf(day.num);
      for (let l = 0; l < lanes; l++) {
        const xx = x(day.num) + (l - (lanes - 1) / 2) * laneW;
        if (day.p > 0) {
          const h = (AW * day.p) / f.maxP;
          const nb = Math.max(1, Math.round(h / sp));
          for (let j = 0; j <= nb; j++) sites.push(site(WARM, [xx, -G - (h * j) / nb, Z], day.num, { aux: j / nb, edge: j === nb ? 2 : j === 0 ? 1 : 0, dl, prefs: WARM_FIRST }));
          // The ridge's back face, a step behind, so it reads as a solid.
          const nb2 = Math.max(1, Math.round(h / (sp * 1.6)));
          for (let j = 0; j < nb2; j++) sites.push(site(WARM, [xx, -G - (h * (j + 0.5)) / nb2, Z + 12], day.num, { aux: (j + 0.5) / nb2, edge: 3, dl: dl + 30, prefs: WARM_FIRST }));
        }
        if (day.m > 0) {
          const h = (AC * day.m) / f.maxM;
          const nb = Math.max(1, Math.round(h / sp));
          for (let j = 0; j <= nb; j++) sites.push(site(COOL, [xx, G + (h * j) / nb, -Z], day.num, { aux: j / nb, edge: j === nb ? 2 : j === 0 ? 1 : 0, dl: dl + 40, prefs: COOL_FIRST }));
          const nb2 = Math.max(1, Math.round(h / (sp * 1.5)));
          for (let j = 0; j < nb2; j++) sites.push(site(COOL, [xx, G + (h * (j + 0.5)) / nb2, -Z - 12], day.num, { aux: (j + 0.5) / nb2, edge: 3, dl: dl + 60, prefs: COOL_FIRST }));
        }
      }
    }
    if (f.covFrom !== null) {
      const a = x(f.covFrom) - dayW / 2;
      const b = x(f.tB) + dayW / 2;
      const count = Math.max(2, Math.round((b - a) / 3.6));
      for (let q = 0; q <= count; q++) {
        const xx = lerp(a, b, q / count);
        const dn = f.tA - 0.5 + ((xx + TW / 2) / TW) * f.span;
        sites.push(site(THREAD, [xx, 0, 0], dn, { dl: dlOf(dn) + 80, aux: q === 0 ? 1 : 0, prefs: PALE_FIRST }));
      }
    }
    // The time axis under the form: a bead every few units, a brighter one where each month begins.
    const per = Math.max(1 / 3, 7 / dayW);
    for (let dn = f.tA - 0.5; dn <= f.tB + 0.5 + 1e-6; dn += per) sites.push(site(AXISB, [x(dn), AXY, -Z], dn, { dl: dlOf(dn) + 60, prefs: PALE_FIRST }));
    for (const m of f.months) sites.push(site(MONTH, [x(m.a - 0.5), AXY, -Z], m.a, { dl: dlOf(m.a) + 60, prefs: PALE_FIRST }));
    for (const r of f.red) {
      // A jagged bolt from the ridge's foot to the river's top, through the seam.
      const k = (r.num * 7.31) % 2 < 1 ? 1 : -1;
      const pts: V3[] = [
        [x(r.num), -G + 2, Z],
        [x(r.num) + 4 * k, -G / 3, Z / 3],
        [x(r.num) - 4 * k, G / 3, -Z / 3],
        [x(r.num), G - 2, -Z],
      ];
      const beads = 5;
      for (let s = 0; s < 3; s++)
        for (let q = 0; q < beads; q++) {
          const w = q / beads;
          const [p0, p1] = [pts[s], pts[s + 1]];
          sites.push(site(BOLT, [lerp(p0[0], p1[0], w), lerp(p0[1], p1[1], w), lerp(p0[2], p1[2], w)], r.num, { aux: (s + w) / 3, dl: dlOf(r.num), prefs: LATER }));
        }
    }
    return sites;
  };
  const sites = withBudget(make, 7, budget);
  const lastRed = f.red[f.red.length - 1];
  if (lastRed) for (let g = 0; g < 6; g++) sites.push(site(FLARE, [x(lastRed.num), 0, 0], lastRed.num, { aux: g, prefs: LATER }));
  const samples: V3[] = [];
  for (const sx of [x(f.tA) - dayW, x(f.tB) + dayW]) for (const sy of [-G - AW, AXY]) for (const sz of [-Z - 12, Z + 12]) samples.push([sx, sy, sz]);
  return {
    sites,
    samples,
    dayW,
    from: { yaw: 0.16, tilt: 0.12, f: 2200 },
    to: shape === "wide" ? { yaw: 0.8, tilt: 0.08, f: 700 } : { yaw: 0.82, tilt: 0.2, f: 640 },
    axis: (dn) => [x(dn), AXY, -Z],
  };
}

// ───────────────────────── labels

let meter: CanvasRenderingContext2D | null | undefined;
/** A line's width before any frame is drawn, for the stars set beside it; an estimate where there is no canvas. */
function measure(str: string, size: number, weight = 400) {
  if (meter === undefined) meter = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  return meter ? T.measure(meter, str, size, weight) : str.length * size * 0.5;
}

const LABEL = 26;
const ROW_DY = 46;
/** The key: a row under the figure, a star before each word. */
const KEY_ROW: Record<Shape, { cx: number; y: number; size: number }> = { portrait: { cx: 540, y: 1700, size: 26 }, wide: { cx: 1378, y: 930, size: 28 } };
interface Label {
  s: string;
  x: number;
  y: number;
  w: number;
}
interface Layout {
  months: Label[];
  keys: { stars: [number, number][]; items: { s: string; x: number; y: number }[] };
}

function figureSpan(shape: Shape): [number, number] {
  return shape === "wide" ? [COL.x + COL.w + 40, FRAMES.wide[0] - 40] : [40, FRAMES.portrait[0] - 40];
}

/** Month names under the axis, at each month's middle, as many as fit without touching, recent months first. */
function layoutAt(f: Facts, geo: Geo, shape: Shape, P: Proj, cover: string, keyItems: string[]): Layout {
  const [fx0, fx1] = figureSpan(shape);
  const placed: Label[] = [];
  const order = f.months
    .map((_, k) => k)
    .sort((a, b) => {
      const rank = (k: number) => (k === f.months.length - 1 ? 0 : k === 0 ? 1 : 2);
      return rank(a) - rank(b) || b - a;
    });
  for (const k of order) {
    const m = f.months[k];
    // A sliver of a month at either end is not named: it would sit on its neighbour's name.
    if (m.b - m.a < 6 && f.months.length > 1) continue;
    const s = F.monthName(m.m).slice(0, 3);
    const w = measure(s, LABEL, 500);
    const [ax, ay] = P(...geo.axis((m.a + m.b) / 2));
    const x = clamp(ax, fx0 + w / 2, fx1 - w / 2);
    if (Math.abs(x - ax) > w * 0.6) continue;
    const y = ay + ROW_DY;
    if (placed.some((l) => Math.abs(l.x - x) < (l.w + w) / 2 + 18 && Math.abs(l.y - y) < LABEL + 8)) continue;
    placed.push({ s, x, y, w });
  }
  const stars: [number, number][] = [];
  const items: { s: string; x: number; y: number }[] = [];
  const row = KEY_ROW[shape];
  const ws = keyItems.map((s) => measure(s, row.size) + 26);
  let x = row.cx - (ws.reduce((a, b) => a + b, 0) + 40 * (ws.length - 1)) / 2;
  keyItems.forEach((s, j) => {
    stars.push([x + 8, row.y - 9]);
    items.push({ s, x: x + 26, y: row.y });
    x += ws[j] + 40;
  });
  while (stars.length < 2) stars.push([-100, -100]);
  stars.push(cover ? (shape === "wide" ? [COL.x + 6, FRAMES.wide[1] - 54] : [540 - measure(cover, NOTE.size) / 2 - 16, 1846]) : [-100, -100]);
  return { months: placed, keys: { stars, items } };
}

// ───────────────────────── the scene

/** Trust on one recap at one shape: its one beat, and the facts and probes the checks read. */
export function trust(c: Context, shape: Shape, prior: Prior) {
  const { d } = c;
  const origin = prior.origin;
  const facts = readTrust(d);
  const tm = timingOf(facts);
  const cover = d.coverage.partial && !d.coverage.none && F.validDate(d.coverage.from) ? `interruptions since ${F.shortDate(d.coverage.from)}` : "";
  const keyItems = ["you", ...(facts.maxM > 1e-6 ? ["your agents"] : [])];

  const n = d.n;
  const [, FH] = FRAMES[shape];
  const seen = makeBuf(n);
  origin.beat.fill(origin.ms, seen, false);
  const sky = driftingSky(d, seen, FH);
  let skyCount = 0;
  for (let i = 0; i < n; i++) skyCount += sky[i];
  const budget = Math.max(200, n - skyCount - facts.nRed - 40);
  const geo = rift(facts, budget, shape);
  const pose = camera(geo.samples, geo.from, geo.to, boxFor(shape), tm);
  let cached: { t: number; rm: boolean; L: Layout } | null = null;
  const layout = (t: number, rm: boolean) => {
    if (!cached || cached.t !== t || cached.rm !== rm) cached = { t, rm, L: layoutAt(facts, geo, shape, projector(pose(t, rm)), cover, keyItems) };
    return cached.L;
  };
  const stars = cast(d, facts, geo, origin, seen, sky, tm, pose, layout);
  const wide = shape === "wide";
  const heroW = F.int(facts.interruptions);

  const beat: Beat = {
    textFadeMs: TEXT_FADE,
    fill: (t, out, rm) => stars.fill(out, Math.min(t, tm.ms), rm),
    light(t, rm) {
      if (t < 700) return blendLight(lightAtEnd(origin, rm), QUIET_LIGHT, ramp(t, 0, 700, smooth));
      const at = tm.peak(rm);
      const peak = tm.red ? PEAK_RED : PEAK_CALM;
      const from = Math.max(700, at - PEAK_RISE);
      if (t <= at) return blendLight(QUIET_LIGHT, peak, ramp(t, from, at - from, smooth));
      return blendLight(peak, SETTLED, ramp(t, at, PEAK_FALL, smooth));
    },
    text({ ctx, rm, corrections, note }, local, fade) {
      const t = Math.min(local, tm.ms);
      const at = (start: number, ms = 450) => fade * ramp(t, rm ? Math.min(start, RM_AT) : start, rm ? 0 : ms, smooth);
      const copy = trustCopy(facts.interruptions, corrections, facts.records);
      const lock = tm.peak(rm);
      /** Where the next line in the column goes. */
      let y = 0;
      if (copy.heading) say(ctx, shape, copy.heading, wide ? 232 : 236, 46, at(300, 500), C_INK, 2);
      /** The line under the headline sits 30 px clear of its ink. */
      const under = (ink: number) => Math.max(wide ? 596 : 566, ink + 30 + (wide ? 38 * COL.k : 36) * 0.82);
      if (copy.hero && "count" in copy.hero) y = under(hero(ctx, shape, F.int(tm.count(t, rm)), heroW, wide ? 520 : 476, at(SWEEP_AT - 380, 400)));
      else if (copy.hero) y = under(hero(ctx, shape, copy.hero.text, copy.hero.text, wide ? 520 : 476, at(300, 450)));
      if (copy.statement) y = (wide ? 420 : 430) + say(ctx, shape, copy.statement, wide ? 420 : 430, 64, at(400, 500), C_INK, 2, 300);
      if (copy.lines) {
        const start = copy.heading ? lock : 600;
        y += say(ctx, shape, copy.lines[0], y, wide ? 38 : 36, at(start, 450) * 0.9, C_INK, 2);
        if (copy.lines[1]) y += say(ctx, shape, copy.lines[1], y + 4, wide ? 32 : 30, at(start + 250, 450) * 0.82, C_DIM, 2);
      }
      const settled = copy.heading ? lock + 500 : 900;
      if (copy.honesty) {
        const top = wide ? Math.max(y + 18, 700) : 1608;
        y = top + honesty(ctx, shape, copy.honesty, top, at(settled, 500));
      }
      agentNote(ctx, shape, note, wide ? Math.max(y + 14, 700) : 1776, at(settled + 200, 500));
      const L = layout(t, rm);
      const axisA = at(900, 500);
      for (const l of L.months) T.text(ctx, l.s, l.x, l.y, { size: LABEL, weight: 500, color: C_DIM, align: "center", alpha: axisA * 0.74 });
      const ka = at(TRAVEL_END - 200, 500);
      for (const it of L.keys.items) T.text(ctx, it.s, it.x, it.y, { size: KEY_ROW[shape].size, weight: 400, align: "left", alpha: ka * 0.8 });
      coverage(ctx, shape, cover, at(900, 400));
    },
  };
  const plan: PlannedBeat[] = [{ id: "trust", scene: "trust", ms: tm.ms, beat }];
  return { plan, facts, tm, geo, origin, probe: { reds: stars.reds, glyphs: stars.glyphs, layout, pose } };
}

function cast(d: Data, f: Facts, geo: Geo, origin: PlannedBeat, seen: Buf, sky: Uint8Array, tm: Timing, pose: (t: number, rm: boolean) => Pose, layout: (t: number, rm: boolean) => Layout) {
  const n = d.n;
  const boost = sparseBoost(d.nWarm + d.nCool);
  const k1 = 1 / boost.size;
  const a1 = 1 / boost.alpha;

  const role = new Uint8Array(n);
  const W = new Float32Array(n * 3);
  const dn = new Float32Array(n);
  const aux = new Float32Array(n);
  const edge = new Float32Array(n);
  const dl = new Float32Array(n);
  const taken = new Uint8Array(n);
  const strikeT = new Float32Array(n).fill(Infinity);

  // The stars the scene before shows go first to what is seen on arrival, each to a part of its own colour, so what you
  // see streams into what is seen next; stars that light later take the rest and never fly.
  const pools: Record<Pool, number[]> = { warm: [], cool: [], pale: [], dark: [] };
  for (let i = 0; i < n; i++) {
    if (sky[i] || d.red[i]) continue;
    if (seen.a[i] <= 0.05) {
      pools.dark.push(i);
      continue;
    }
    const r = seen.r[i];
    const b = seen.b[i];
    (r > b + 0.12 ? pools.warm : b > r + 0.06 ? pools.cool : pools.pale).push(i);
  }
  for (const p of [pools.warm, pools.cool, pools.pale]) p.sort((a, b) => seen.a[b] - seen.a[a] || a - b);
  const cursor: Record<Pool, number> = { warm: 0, cool: 0, pale: 0, dark: 0 };
  const grab = (order: Pool[]) => {
    for (const p of order) {
      const list = pools[p];
      while (cursor[p] < list.length) {
        const i = list[cursor[p]++];
        if (!taken[i]) {
          taken[i] = 1;
          return i;
        }
      }
    }
    return -1;
  };
  const reds: number[] = [];
  const place = (s: Site, i: number) => {
    role[i] = s.role;
    dn[i] = s.dn;
    aux[i] = s.aux;
    edge[i] = s.edge;
    dl[i] = s.dl;
    W.set(s.p, i * 3);
  };
  for (const s of geo.sites) {
    if (s.idx >= 0) {
      taken[s.idx] = 1;
      place(s, s.idx);
      reds.push(s.idx);
      continue;
    }
    const i = grab(s.prefs);
    if (i < 0) break;
    place(s, i);
  }
  for (let q = 0; q < 3; q++) {
    const i = grab(PALE_FIRST);
    if (i < 0) break;
    role[i] = KEY;
    aux[i] = q;
  }
  for (let i = 0; i < n; i++) if (!taken[i]) role[i] = sky[i] ? SKY : FADE;
  const glyphs: number[] = [];
  for (let i = 0; i < n; i++) if (role[i] === BOLT || role[i] === FLARE) glyphs.push(i);

  // When each red point and bolt bead strikes; and where the thread is broken.
  const dayStrike = new Map<number, number>();
  for (const r of f.red) dayStrike.set(r.num, tm.strikeAt(r.num));
  const redDays = f.red.map((r) => r.num);
  const threadBreak = new Float32Array(n).fill(Infinity);
  for (let i = 0; i < n; i++) {
    if (role[i] === RED) strikeT[i] = tm.strikeAt(dn[i]) + tm.stackMs(aux[i]);
    else if (role[i] === BOLT) strikeT[i] = dayStrike.get(dn[i]) ?? Infinity;
    else if (role[i] === THREAD && redDays.length) {
      let best = Infinity;
      for (const r of redDays) if (Math.abs(r - dn[i]) <= 0.62) best = Math.min(best, dayStrike.get(r)!);
      threadBreak[i] = best;
    }
  }

  const warmC: RGB[] = [];
  const coolC: RGB[] = [];
  const redC: RGB[] = [];
  for (let i = 0; i < n; i++) {
    warmC.push(mix(WARM_A, WARM_B, 0.2 + 0.6 * d.r2[i]));
    coolC.push(mix(COOL_A, COOL_B, 0.15 + 0.7 * d.r2[i]));
    redC.push(mix(RED_A, RED_B, 0.22 * d.r1[i]));
  }
  const span = f.span;
  // Sparse strikes keep their whole bolt; where nearly every day struck, the bolts settle to scars so the stacks speak.
  const recorded = f.covFrom === null ? f.span : f.tB - f.covFrom + 1;
  const boltRest = lerp(1.25, 0.14, smooth(clamp01((f.red.length / Math.max(1, recorded) - 0.22) / 0.45)));
  const from = makeBuf(n);
  let reduced: boolean | undefined;

  const set = (out: Buf, i: number, x: number, y: number, s: number, a: number, c: RGB) => {
    out.x[i] = x;
    out.y[i] = y;
    out.s[i] = s;
    out.a[i] = a;
    out.r[i] = c[0];
    out.g[i] = c[1];
    out.b[i] = c[2];
  };
  const hold = (out: Buf, src: Buf, i: number, a: number) => {
    out.x[i] = src.x[i];
    out.y[i] = src.y[i];
    out.s[i] = src.s[i];
    out.a[i] = src.a[i] * a;
    out.r[i] = src.r[i];
    out.g[i] = src.g[i];
    out.b[i] = src.b[i];
  };
  const travel = (out: Buf, src: Buf, i: number, p: number, rm: boolean) => {
    if (p >= 1) return;
    const dx = out.x[i] - src.x[i];
    const dy = out.y[i] - src.y[i];
    const bend = rm ? 0 : 0.12 * Math.sin(Math.PI * p) * (0.5 + 0.5 * d.r1[i]);
    const at = rm ? Number(p >= 0.5) : p;
    out.x[i] = src.x[i] + at * dx - dy * bend;
    out.y[i] = src.y[i] + at * dy + dx * bend;
    out.s[i] = lerp(src.s[i], out.s[i], p);
    out.a[i] = rm ? (p < 0.5 ? src.a[i] * (1 - 2 * p) : out.a[i] * (2 * p - 1)) : lerp(src.a[i], out.a[i], p) * (1 + 0.35 * Math.sin(Math.PI * p));
    out.r[i] = lerp(src.r[i], out.r[i], p);
    out.g[i] = lerp(src.g[i], out.g[i], p);
    out.b[i] = lerp(src.b[i], out.b[i], p);
  };

  function fill(out: Buf, t: number, rm: boolean) {
    if (reduced !== rm) {
      origin.beat.fill(origin.ms, from, rm);
      reduced = rm;
    }
    if (t <= 0) {
      copyPoints(out, from);
      return;
    }
    const P = projector(pose(t, rm));
    const pk = tm.peak(rm);
    const climax = t >= pk - 90 ? Math.exp(-(t - pk + 90) / (rm ? 250 : 600)) : 0;
    const front = rm ? Infinity : tm.front(t);
    const crestU = rm ? 2 : tm.crest(t);
    const shimmer = (i: number) => (rm ? 1 : 0.93 + 0.07 * Math.cos(t * 0.0021 + d.r3[i] * 30));
    const fog = (z2: number) => clamp(1.12 - z2 / 1500, 0.62, 1.3);
    // Beads are as fine as the days are close on screen, so a dense year stays a comb and never a smear.
    const near0 = Math.round(f.tB - Math.max(1, (span - 1) / 4));
    const [ax0, ay0] = P(...geo.axis(near0));
    const [ax1, ay1] = P(...geo.axis(f.tB));
    const pxPerDay = Math.hypot(ax1 - ax0, ay1 - ay0) / Math.max(1, f.tB - near0);
    const fine = clamp(pxPerDay / 4.6, 0.6, 1);
    // With no interruptions, a calm crest runs along the window and the whole record glows as it lands.
    const crestGlow = (dd: number) => (tm.red || rm ? 0 : Math.exp(-(((dd - f.tA) / span - crestU) ** 2) / 0.0022) * Number(crestU < 1.2));
    const L = layout(t, rm);
    const keyA = rm ? Number(t >= RM_AT) : ramp(t, TRAVEL_END - 200, 500, smooth);

    for (let i = 0; i < n; i++) {
      const R = role[i];
      switch (R) {
        case FADE:
          hold(out, from, i, 1 - ramp(t, 120, 820, smooth));
          continue;
        case SKY:
          hold(out, from, i, 1);
          if (!rm) out.x[i] = from.x[i] + t * 0.003 * (0.4 + d.r3[i]);
          continue;
        case WARM: {
          const [x, y, s, z2] = P(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]);
          const top = edge[i] === 2;
          const back = edge[i] === 3;
          const glow = crestGlow(dn[i]);
          const a = ((back ? 0.5 : 1.45) + 0.3 * d.r3[i] + (top ? 0.75 : 0) + glow * (top ? 2.2 : 0.8) + climax * (tm.red ? 0 : 0.9)) * fog(z2) * shimmer(i);
          set(out, i, x, y, (top ? 6.4 : back ? 4.2 : 5.2) * fine * vis(s) * k1, a * a1, top ? mix(warmC[i], CREST_C, 0.45) : back ? mix(warmC[i], WARM_B, 0.5) : warmC[i]);
          break;
        }
        case COOL: {
          const [x, y, s, z2] = P(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]);
          const bank = edge[i] === 3;
          const bed = edge[i] === 2;
          const glow = crestGlow(dn[i]);
          const a = ((bank ? 0.55 : 1.3) + 0.3 * d.r3[i] + (bed ? 0.65 : 0) + glow * (bed ? 2.0 : 0.7) + climax * (tm.red ? 0 : 0.8)) * fog(z2) * shimmer(i);
          const c = bed ? mix(coolC[i], ICE, 0.45) : bank ? mix(coolC[i], COOL_A, 0.4) : coolC[i];
          set(out, i, x, y, (bank ? 4.2 : bed ? 6.0 : 5.0) * fine * vis(s) * k1, a * a1, c);
          break;
        }
        case THREAD: {
          const [x, y, s, z2] = P(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]);
          let a: number;
          let size: number;
          let c = PALE;
          if (tm.red) {
            // The record runs pale until the front reaches it; where an interruption struck it stays broken.
            const near = rm ? 0 : Math.exp(-Math.abs(dn[i] - front) / 2.2) * Number(dn[i] <= front + 0.5) * Number(t >= SWEEP_AT - 100 && t <= tm.end + 200);
            const broken = threadBreak[i] !== Infinity && (rm || t >= threadBreak[i]) ? 0.08 : 1;
            a = (0.62 + 1.9 * near) * broken;
            size = 4.4 + 3 * near;
            c = near > 0.3 ? mix(PALE, HOT, 0.3) : PALE;
          } else {
            const glow = crestGlow(dn[i]);
            a = 1.25 + 2.4 * glow + 1.1 * climax;
            size = 4.8 + 2.4 * glow;
            c = mix(PALE, CREST_C, Math.min(1, glow + climax * 0.6));
          }
          if (aux[i] === 1) {
            a += 0.9;
            size += 3;
          }
          set(out, i, x, y, size * fine * vis(s) * k1, a * fog(z2) * shimmer(i) * a1, c);
          break;
        }
        case AXISB:
        case MONTH: {
          const [x, y, s] = P(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]);
          const month = R === MONTH;
          set(out, i, x, y, (month ? 6.2 : 3.8) * vis(s) * k1, (month ? 1.25 : 0.5) * a1, month ? MONTH_C : TICK_C);
          break;
        }
        case BOLT: {
          const [x, y, s] = P(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]);
          const at = strikeT[i];
          // The bolt runs down from your ridge into their river in a few frames, flashes, and leaves a faint scar.
          const on = rm ? Number(t >= RM_AT) * ramp(t, RM_AT, 300) : clamp01((t - at - aux[i] * 110) / 40);
          const flash = rm || t < at ? 0 : Math.exp(-(t - at) / 260);
          const a = on * (boltRest + 2.4 * flash + 0.6 * climax);
          set(out, i, x, y, (5.0 + 2.6 * flash) * vis(s) * k1, a * a1, mix(redC[i], HOT, 0.55 * flash));
          break;
        }
        case RED: {
          const [x, y, s] = P(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]);
          const at = strikeT[i];
          const on = rm ? ramp(t, RM_AT, 300) : clamp01((t - at) / 50);
          const flash = rm || t < at ? 0 : Math.exp(-(t - at) / 300);
          const ember = rm ? 1 : 0.9 + 0.1 * Math.sin(t * 0.006 + d.r3[i] * TAU);
          const a = on * (1.2 * ember + 2.4 * flash + 0.9 * climax);
          set(out, i, x, y, (7.4 + 5 * flash + 2 * climax) * vis(s) * k1, a * a1, mix(redC[i], HOT, 0.45 * flash + 0.1 * climax));
          break;
        }
        case FLARE: {
          const [x, y, s] = P(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]);
          const ang = (aux[i] / 6) * TAU + Math.PI / 6;
          const reach = (15 + 18 * climax) * vis(s);
          const on = Number(t >= pk - 90);
          set(out, i, x + Math.cos(ang) * reach, y + Math.sin(ang) * reach, (4.6 + 2 * climax) * k1, on * (0.3 + 2.1 * climax) * a1, FLARE_C);
          break;
        }
        case KEY: {
          const q = aux[i];
          const [x, y] = L.keys.stars[q];
          const c = q === 0 ? KEY_WARM : q === 1 ? KEY_COOL : PALE;
          const on = x > -50 ? (q === 2 ? (rm ? 1 : ramp(t, 900, 400, smooth)) : keyA) : 0;
          set(out, i, x, y, (q === 2 ? 16 : 24) * k1, (q === 2 ? 1.6 : 2.3) * on * a1, c);
          break;
        }
        default:
          hold(out, from, i, 0);
      }
    }

    // What the rift shows on arrival streams in from where the scene before left it, left to right, a short flight each.
    // A star bound for something not yet lit does not fly: it fades where it was and lights in its place later.
    if (t >= TRAVEL_END) return;
    for (let i = 0; i < n; i++) {
      const r = role[i];
      if (r === FADE || r === SKY) continue;
      const p = rm ? ramp(t, 0, RM_AT * 1.6, smooth) : ramp(t, 60 + dl[i] * 0.75, TRAVEL_MS, smooth);
      if (p >= 1) continue;
      if (!rm && out.a[i] < 0.02) {
        hold(out, from, i, 1 - ramp(t, 120, 820, smooth));
        continue;
      }
      travel(out, from, i, p, rm);
    }
  }

  return { fill, reds, glyphs };
}

// ───────────────────────── type

/** Lines in the column: left-aligned on the wide stage, centred in portrait. Returns the height used. */
function say(ctx: CanvasRenderingContext2D, shape: Shape, str: string, y: number, size: number, alpha: number, color = C_INK, lines = 1, weight = 400): number {
  if (shape === "wide") {
    const big = Math.round(size * COL.k);
    const w = T.fitWrap(ctx, str, big, Math.max(22, Math.round(big * 0.8)), weight, COL.w, lines);
    if (alpha > 0.003) w.lines.forEach((l, k) => T.text(ctx, l, COL.x, y + k * w.size * 1.25, { size: w.size, weight, alpha, color, rise: 8, align: "left" }));
    return w.lines.length * w.size * 1.25;
  }
  const w = T.fitWrap(ctx, str, size, Math.max(22, Math.round(size * 0.72)), weight, 980, lines);
  if (alpha > 0.003) w.lines.forEach((l, k) => T.text(ctx, l, 540, y + k * w.size * 1.25, { size: w.size, weight, alpha, color, rise: 8 }));
  return w.lines.length * w.size * 1.25;
}

/** The crimson count, sized once for the final number so it never jumps as it climbs. */
/** The headline number; returns where its ink ends below the baseline, so the line under it keeps clear of a descender. */
function hero(ctx: CanvasRenderingContext2D, shape: Shape, str: string, widest: string, y: number, alpha: number): number {
  const wide = shape === "wide";
  const size = wide ? Math.round(190 * COL.k) : 190;
  const maxW = wide ? COL.w : 960;
  const s = Math.max(96, Math.min(size, Math.floor((size * maxW) / Math.max(1, T.numberWidth(ctx, widest, size, 280)))));
  if (alpha > 0.003) T.number(ctx, str, wide ? COL.x : 540, y, { size: s, weight: 280, alpha, color: C_RED, align: wide ? "left" : "center", rise: 10 });
  ctx.font = T.font(280, s);
  return y + ctx.measureText(widest).actualBoundingBoxDescent;
}

/** How far the numbers can be trusted: up to three lines in the wide column, two across the portrait stage. Returns the height used. */
function honesty(ctx: CanvasRenderingContext2D, shape: Shape, str: string, y: number, alpha: number): number {
  const wide = shape === "wide";
  const w = T.fitWrap(ctx, str, NOTE.size, NOTE.size, 400, wide ? COL.w : 980, wide ? 3 : 2);
  if (alpha > 0.003) w.lines.forEach((l, k) => T.text(ctx, l, wide ? COL.x : 540, y + k * 39, { size: NOTE.size, weight: 400, alpha: alpha * NOTE.alpha, color: C_DIM, rise: 6, align: wide ? "left" : "center" }));
  return w.lines.length * 39;
}

/** The smarter mode's note: warm, under the column's lines on the wide stage, between the key and the coverage in portrait. */
function agentNote(ctx: CanvasRenderingContext2D, shape: Shape, str: string | null | undefined, y: number, alpha: number) {
  if (!str || alpha <= 0.003) return;
  const wide = shape === "wide";
  const f = T.fitWrap(ctx, str, wide ? 30 : 28, 24, 400, wide ? COL.w : 920, wide ? 2 : 1);
  f.lines.forEach((l, k) => T.text(ctx, l, wide ? COL.x : 540, y + k * f.size * 1.28, { size: f.size, weight: 400, alpha: alpha * 0.82, color: C_WARM, rise: 6, align: wide ? "left" : "center" }));
}

function coverage(ctx: CanvasRenderingContext2D, shape: Shape, cover: string, alpha: number) {
  if (!cover || alpha <= 0.003) return;
  const style = { size: NOTE.size, weight: 400, alpha: alpha * NOTE.alpha, color: C_DIM };
  if (shape === "wide") T.text(ctx, cover, COL.x + 22, FRAMES.wide[1] - 44, { ...style, align: "left" });
  else T.text(ctx, cover, 540, 1856, style);
}
