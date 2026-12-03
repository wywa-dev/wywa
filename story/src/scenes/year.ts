import { COL, FRAMES, beatIncluded, makeBuf, sparseBoost, type Beat, type Buf, type Context, type Light, type Shape } from "../beats";
import * as F from "../format";
import { C_COOL, C_DIM, C_INK, COOL_A, COOL_B, WARM_A, WARM_B, hex, mix, type RGB } from "../palette";
import * as T from "../type";
import { clamp, clamp01, easeInOutSine, easeOutCubic, lerp, ramp, smooth } from "../util";
import { axisShown, markRows, monthLabel, ratioText, runText, verdict, yearOf, type Year } from "../year";
import { blendLight, copyPoints, lightAtEnd, type PlannedBeat, type Prior } from "./plan";

const TAU = Math.PI * 2;

/**
 * 5. How your year changed, the Crystal Colonnade (locked 1 December). The scene before streams down into the year:
 * first a warm foundation under every month, the hour you were there; then, month by month, the hours your agents
 * worked for each of those hours rise on top of it as a crystal tower, while the number counts along with the month
 * that is rising. The last month cresting is the scene's one bloom. Each month's longest run reaches toward you across
 * the floor to a jewel, on its own scale; model generations spark on the time axis at their dates.
 */
const SWEEP_AT = 1300;
const SWEEP_SPAN = 3300;
const TRAVEL_MS = 680;
const TRAVEL_END = 1500;
const SETTLE_MS = 2700;
const RUN_DRAW = 320;
/** With reduced motion nothing rises: the year appears whole once the stars have arrived, and then it blooms. */
const RM_AT = 700;
const RM_PEAK = 1200;
const TEXT_FADE = 300;

const QUIET: Light = { exposure: 1.12, bloom: 0.92 };
const PEAK: Light = { exposure: 1.8, bloom: 1.56 };
const SETTLED: Light = { exposure: 1.14, bloom: 0.94 };
const PEAK_RISE = 520;
const PEAK_FALL = 1350;

const ICE = hex("#e8f4ff");
const COOL_MID = mix(COOL_A, COOL_B, 0.5);
const CROWN_C = mix(COOL_B, ICE, 0.5);
const APEX_C = mix(hex("#f6f9ff"), COOL_B, 0.22);
/** The run scene's longest run, carried on: the same ice-cream jewel. */
const RUN_C = mix(hex("#efe9de"), COOL_B, 0.4);
const GEM_C = mix(hex("#fbf6ec"), COOL_B, 0.16);
const TICK_C = mix(COOL_A, hex("#b0aca4"), 0.55);
const FLOOR_C = mix(COOL_A, hex("#8f8a84"), 0.62);
const GHOST_C = mix(COOL_A, hex("#8f8a84"), 0.72);
const MARK_C = mix(hex("#cfc6de"), hex("#efe9de"), 0.35);
const SPARK = mix(WARM_A, WARM_B, 0.35);

type Data = Context["d"];
type V3 = [number, number, number];
type Box = [x0: number, y0: number, x1: number, y1: number];

// ───────────────────────── timing

/** The scene's clock for one year: its length grows with the months shown (6.4 to 8.1 s). */
export function timingOf(YR: Year) {
  const N = YR.months.length;
  const step = N > 1 ? clamp(SWEEP_SPAN / (N - 1), 150, 720) : 0;
  const grow = clamp(step * 2.2, 600, 900);
  const at = (k: number) => SWEEP_AT + k * step;
  const crest = at(N - 1) + grow;
  return {
    N, step, grow, at, crest,
    ms: crest + SETTLE_MS,
    /** Month k's crown lands. */
    done: (k: number) => at(k) + grow,
    runAt: (k: number) => at(k) + grow * 0.7,
    /** The front reaches a date u months into the window. */
    dateAt: (u: number) => Math.max(SWEEP_AT - 150, SWEEP_AT + (u - 0.5) * step),
    peak: (rm: boolean) => (rm ? RM_PEAK : crest + 90),
    verdictAt: (rm: boolean) => (rm ? RM_AT : crest + 350),
  };
}
type Timing = ReturnType<typeof timingOf>;

/** The month whose tower is rising, and the number the hero shows: counting from the month before to this one, then exact. */
function heroAt(YR: Year, tm: Timing, t: number, rm: boolean): { value: number; k: number } {
  const ms = YR.months;
  const last = ms.length - 1;
  if (rm) return { value: ms[last].ratio!, k: last };
  let k = 0;
  let prev = ms[0].ratio!;
  let before = prev;
  for (let j = 0; j < ms.length; j++) {
    if (ms[j].ratio === null) continue;
    if (t < tm.at(j)) break;
    before = prev;
    prev = ms[j].ratio!;
    k = j;
  }
  const p = easeOutCubic(clamp01((t - tm.at(k)) / (tm.grow * 0.85)));
  return { value: p >= 1 ? ms[k].ratio! : lerp(before, ms[k].ratio!, p), k };
}

// ───────────────────────── the camera

interface Cam { yaw: number; tilt: number; f: number }
interface Pose extends Cam { k: number; cx: number; cy: number }
type Proj = (x: number, y: number, z: number) => [x: number, y: number, scale: number, depth: number];

/** World: x right, y down, z away. The camera turns by yaw about the vertical, then looks down by tilt. It projects into one array it reuses, so a frame makes no garbage: read or copy the result before the next call. */
function projector(p: Pose): Proj {
  const o: ReturnType<Proj> = [0, 0, 0, 0];
  const cy = Math.cos(p.yaw), sy = Math.sin(p.yaw), ct = Math.cos(p.tilt), st = Math.sin(p.tilt);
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

/** Scales and places a form so every sample, under this camera, fills its box. */
function fitOne(samples: V3[], cam: Cam, box: Box): Pose {
  const P = projector({ ...cam, k: 1, cx: 0, cy: 0 });
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y, z] of samples) {
    const [px, py] = P(x, y, z);
    x0 = Math.min(x0, px); x1 = Math.max(x1, px);
    y0 = Math.min(y0, py); y1 = Math.max(y1, py);
  }
  const [bx0, by0, bx1, by1] = box;
  const k = Math.min((bx1 - bx0) / Math.max(1, x1 - x0), (by1 - by0) / Math.max(1, y1 - y0));
  return { ...cam, k, cx: (bx0 + bx1) / 2 - k * (x0 + x1) / 2, cy: (by0 + by1) / 2 - k * (y0 + y1) / 2 };
}

/** The camera swings from a raking angle to square-on, fitted at both ends and eased between, landing at the crest. */
function camera(samples: V3[], from: Cam, to: Cam, box: Box, tm: Timing) {
  const a = fitOne(samples, from, box);
  const b = fitOne(samples, to, box);
  return (t: number, rm: boolean): Pose => {
    const p = rm ? 1 : easeInOutSine(clamp01((t - 150) / (tm.crest - 150)));
    return {
      yaw: lerp(a.yaw, b.yaw, p), tilt: lerp(a.tilt, b.tilt, p), f: lerp(a.f, b.f, p),
      k: lerp(a.k, b.k, p), cx: lerp(a.cx, b.cx, p), cy: lerp(a.cy, b.cy, p),
    };
  };
}

// ───────────────────────── the colonnade

const BASE = 2, RISE = 3, CROWN = 4, APEX = 5, RUNB = 6, JEWEL = 7, GLINT = 8, FLOOR = 9, AXISB = 10, MARK = 11, MGLINT = 12, THREAD = 13, KEY = 14, GHOST = 15, FLARE = 17;
const FADE = 0, SKY = 1;
type Pool = "warm" | "cool" | "dust";
interface Site { role: number; k: number; p: V3; lv: number; aux: number; dl: number; pools: Pool[] }

/** The fewest hours per ring that keeps rings a readable distance apart. */
function stepFor(hpu: number, minWorld: number) {
  return [1, 2, 5, 10, 20, 25, 50, 100, 200, 500].find((s) => s * hpu >= minWorld) ?? 1000;
}

function boxFor(shape: Shape): Box {
  return shape === "wide" ? [975, 150, 1840, 745] : [56, 722, 1024, 1330];
}

const site = (role: number, k: number, p: V3, extra: Partial<Site> = {}): Site => ({ role, k, p, lv: 0, aux: 0, dl: 0, pools: ["dust", "warm", "cool"], ...extra });
const THREAD_N = 30;

/** The floor's dotted grid, the time axis and the model marks. */
function groundSites(YR: Year, sites: Site[], x: (u: number) => number, zBack: number, zFoot: number, zAxis: number, N: number) {
  const x0 = x(0) - 26, x1 = x(N) + 26;
  for (const z of [zBack, zFoot, (zFoot + zAxis) / 2]) {
    const count = Math.round((x1 - x0) / 15);
    for (let q = 0; q <= count; q++) sites.push(site(FLOOR, -1, [lerp(x0, x1, q / count), 0, z], { dl: 380 + 240 * (q / count) }));
  }
  for (let k = 0; k <= N; k++) {
    const count = Math.max(2, Math.round((zBack - zAxis) / 16));
    for (let q = 1; q < count; q++) sites.push(site(FLOOR, -1, [x(k), 0, lerp(zBack, zAxis, q / count)], { dl: 380 + 240 * (k / N) }));
  }
  // The time axis: a bead every few units, a brighter one where each month begins.
  const per = Math.max(2, Math.round((x(1) - x(0)) / 9));
  for (let k = 0; k <= N; k++) {
    sites.push(site(AXISB, k, [x(k), 0, zAxis], { aux: 1, dl: 300 + 300 * (k / N) }));
    if (k < N) for (let q = 1; q < per; q++) sites.push(site(AXISB, k, [x(k + q / per), 0, zAxis], { dl: 300 + 300 * ((k + q / per) / N) }));
  }
  YR.marks.forEach((mk, j) => {
    const p: V3 = [x(mk.month + mk.frac), 0, zAxis];
    sites.push(site(MARK, j, p, { dl: 500 }));
    for (let g = 0; g < 4; g++) sites.push(site(MGLINT, j, p, { aux: g, dl: 500 }));
    for (let q = 0; q < THREAD_N; q++) sites.push(site(THREAD, j, p, { aux: q, dl: 500 }));
  });
  for (let q = 0; q < 4; q++) sites.push(site(KEY, q, [0, 0, 0], { dl: 600 }));
}

/**
 * One hexagonal crystal tower per month on a dotted floor, seen square-on at rest so every month stands at the same
 * distance. The foot of each tower is a warm drum one hour tall, the hour you were there; above it a ring for every
 * hour (or every few) your agents worked for it, to a crown at the month's exact ratio. Each month's longest run is a
 * runway of beads toward you across the floor, ending in a jewel, on its own scale.
 */
function colonnade(YR: Year, shape: Shape, tm: Timing) {
  const N = YR.months.length;
  const TW = 1000;
  const slot = TW / N;
  const x = (u: number) => -TW / 2 + u * slot;
  const rT = clamp(slot * 0.33, 10, 64);
  const HMAX = shape === "wide" ? 660 : 620;
  const hpu = HMAX / YR.maxRatio;
  const step = stepFor(hpu, 30);
  const RUNLEN = 300;
  const zFoot = -rT * 1.15;
  const zAxis = zFoot - RUNLEN - 46;
  const zBack = rT + 70;
  const th0 = -Math.PI / 2 + 0.26;
  const vx = (k: number, j: number, L: number): V3 => [x(k + 0.5) + rT * Math.cos(th0 + (j * TAU) / 6), -L * hpu, rT * Math.sin(th0 + (j * TAU) / 6)];
  const perEdge = Math.max(2, Math.round(rT / 7.5));
  const sites: Site[] = [];
  /** Each month's warm foundation in hours: one hour, or the month's whole ratio if it is under one. */
  const wTop = new Float64Array(N);
  const ring = (k: number, L: number, role: number, extra: Partial<Site>) => {
    for (let j = 0; j < 6; j++) {
      const a = vx(k, j, L), b = vx(k, j + 1, L);
      for (let q = 0; q < perEdge; q++) {
        const s = q / perEdge;
        sites.push(site(role, k, [lerp(a[0], b[0], s), a[1], lerp(a[2], b[2], s)], { lv: L, ...extra }));
      }
    }
  };
  const edges = (k: number, a: number, b: number, role: number, extra: Partial<Site>) => {
    const count = Math.max(1, Math.round(((b - a) * hpu) / 10));
    for (let j = 0; j < 6; j++) {
      for (let q = 0; q < count; q++) {
        const L = a + ((q + 0.5) / count) * (b - a);
        sites.push(site(role, k, vx(k, j, L), { lv: L, ...extra }));
      }
    }
  };
  const warmFirst: Pool[] = ["warm", "cool", "dust"];
  const coolFirst: Pool[] = ["cool", "warm", "dust"];
  // The warm foundations first: they are laid left to right as the stars arrive.
  YR.months.forEach((m, k) => {
    const dl = 160 + 520 * (k / Math.max(1, N - 1));
    if (m.ratio === null) {
      ring(k, 0, GHOST, { dl, pools: ["dust", "warm", "cool"] });
      return;
    }
    const top = Math.min(1, m.ratio);
    wTop[k] = top;
    ring(k, 0, BASE, { dl, pools: warmFirst });
    if (top * hpu >= 44) ring(k, top / 2, BASE, { dl: dl + 40, pools: warmFirst });
    ring(k, top, BASE, { dl: dl + 60, pools: warmFirst });
    edges(k, 0, top, BASE, { dl: dl + 30, pools: warmFirst });
  });
  groundSites(YR, sites, x, zBack, zFoot, zAxis, N);
  /** Where each month's longest run lands on the floor, or null. */
  const jewel: (V3 | null)[] = YR.months.map(() => null);
  YR.months.forEach((m, k) => {
    if (m.ratio === null) return;
    const dl = 260 + 520 * (k / Math.max(1, N - 1));
    ring(k, 0, CROWN, { dl, pools: coolFirst });
    sites.push(site(APEX, k, [x(k + 0.5), 0, 0], { dl, pools: coolFirst }));
    if (m.longestRunMinutes > 0) {
      const len = (RUNLEN * m.longestRunMinutes) / YR.maxRunMinutes;
      const count = Math.max(2, Math.round(len / 13));
      for (let q = 0; q < count; q++) {
        const s = (q + 0.5) / count;
        sites.push(site(RUNB, k, [x(k + 0.5), 0, zFoot - s * len], { aux: s, dl: dl + 100 }));
      }
      const j: V3 = [x(k + 0.5), 0, zFoot - len];
      jewel[k] = j;
      sites.push(site(JEWEL, k, j, { dl: dl + 100 }));
      for (let g = 0; g < 4; g++) sites.push(site(GLINT, k, j, { aux: g, dl: dl + 100 }));
    }
  });
  for (let g = 0; g < 6; g++) sites.push(site(FLARE, N - 1, [x(N - 0.5), 0, 0], { aux: g, dl: 600 }));
  // Last, the towers' rings and edges: they wait unseen and light as each crown rises past them.
  YR.months.forEach((m, k) => {
    if (m.ratio === null) return;
    const r = m.ratio, top = wTop[k];
    const dl = 300 + 520 * (k / Math.max(1, N - 1));
    for (let L = step; L < r; L += step) {
      if ((L - top) * hpu < 14 || (r - L) * hpu < 14) continue;
      ring(k, L, RISE, { dl, pools: coolFirst });
    }
    if (r > top) edges(k, top, r, RISE, { dl, pools: coolFirst });
  });

  const samples: V3[] = [];
  for (const sx of [x(0) - rT - 12, x(N) + rT + 12]) {
    for (const sz of [zBack, zAxis]) samples.push([sx, 0, sz]);
    for (const sz of [-rT, rT]) samples.push([sx, -YR.maxRatio * hpu, sz]);
  }
  const pose = camera(samples, { yaw: 0.3, tilt: 0.15, f: 1600 }, { yaw: 0, tilt: 0.36, f: 3000 }, boxFor(shape), tm);
  const apexAt: V3 = [0, 0, 0];
  return {
    N, x, hpu, step, wTop, zAxis, jewel, sites, rT, pose,
    /** Month k's apex, at a height h in hours, in one array it reuses: read it before the next call. */
    apex(k: number, h: number): V3 {
      apexAt[0] = x(k + 0.5);
      apexAt[1] = -h * hpu;
      apexAt[2] = 0;
      return apexAt;
    },
  };
}
type Geo = ReturnType<typeof colonnade>;

// ───────────────────────── labels

let meter: CanvasRenderingContext2D | null | undefined;
/** A line's width before any frame is drawn, for the stars set beside it; an estimate where there is no canvas. */
function measure(str: string, size: number, weight = 400) {
  if (meter === undefined) meter = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  return meter ? T.measure(meter, str, size, weight) : str.length * size * 0.5;
}

interface Label { s: string; x: number; y: number; w: number; align: CanvasTextAlign; color: string; tone: number; at: number }
interface Layout {
  axis: (u: number) => [number, number];
  months: Label[];
  runs: Label[];
  marks: (Label & { row: number; spark: [number, number] })[];
  /** Boxes the marks' threads must not pass through: [x0, y0, x1, y1]. */
  blocks: Box[];
  keys: { stars: [number, number][]; items: { s: string; x: number; y: number }[] };
}

function figureSpan(shape: Shape): [number, number] {
  return shape === "wide" ? [COL.x + COL.w + 40, FRAMES.wide[0] - 48] : [48, FRAMES.portrait[0] - 48];
}

const LABEL = 26;
const ROW_DY = 44;
const MARK_DY = 48;
const MARK_ROW = 36;

function legendItems(YR: Year, geo: Geo) {
  const each = geo.step === 1 ? "a ring each" : `a ring every ${geo.step}`;
  const items: { s: string; c: RGB }[] = [
    { s: "an hour you were there", c: mix(WARM_A, WARM_B, 0.4) },
    { s: `your agents' hours, ${each}`, c: COOL_MID },
  ];
  if (YR.months.some((m) => m.ratio !== null && m.longestRunMinutes > 0)) items.push({ s: "longest run", c: RUN_C });
  return items;
}

function layoutAt(YR: Year, geo: Geo, shape: Shape, P: Proj, cover: string): Layout {
  const wide = shape === "wide";
  const [fx0, fx1] = figureSpan(shape);
  const N = geo.N;
  const axis = (u: number): [number, number] => {
    const [px, py] = P(geo.x(u), 0, geo.zAxis);
    return [px, py];
  };
  const slotPx = N > 1 ? Math.hypot(axis(N - 0.5)[0] - axis(0.5)[0], axis(N - 0.5)[1] - axis(0.5)[1]) / (N - 1) : 240;
  const fit = (cx: number, w: number) => clamp(cx, fx0 + w / 2, fx1 - w / 2);
  // The first and last months' longest runs are named under their jewels, in the axis's row, so the month is said once.
  const runs: Label[] = [];
  const runSaid = new Set<number>();
  for (const k of N > 1 ? [0, N - 1] : [0]) {
    const m = YR.months[k];
    if (m.ratio === null || m.longestRunMinutes <= 0 || !geo.jewel[k]) continue;
    const s = `${runText(m.longestRunMinutes)} in ${monthLabel(YR, m, true)}`;
    const w = measure(s, LABEL, 500);
    const [ax, ay] = axis(k + 0.5);
    runs.push({ s, x: fit(ax, w), y: ay + ROW_DY, w, align: "center", color: C_INK, tone: 1, at: k });
    runSaid.add(k);
  }
  const names = YR.months.map((m) => F.monthName(m.m).slice(0, 3));
  const nameW = Math.max(...names.map((s) => measure(s, LABEL, 500)));
  const months: Label[] = [];
  const clash = (cx: number, w: number) => runs.some((r) => Math.abs(cx - r.x) < (w + r.w) / 2 + 16);
  for (const k of axisShown(N, slotPx, nameW)) {
    if (runSaid.has(k)) continue;
    const w = measure(names[k], LABEL, 500);
    const [ax, ay] = axis(k + 0.5);
    const cx = fit(ax, w);
    if (clash(cx, w)) continue;
    months.push({ s: names[k], x: cx, y: ay + ROW_DY, w, align: "center", color: C_DIM, tone: 0.95, at: k });
  }
  // The marks hang below the axis's row, each label beside its own thread, in the fewest rows that keep them clear.
  const labels = YR.marks.map((mk) => mk.labels.join(" · "));
  const sparks = YR.marks.map((mk) => axis(mk.month + mk.frac));
  const rows = markRows(sparks.map(([sx], j) => ({ at: sx, w: measure(labels[j], LABEL, 500) })), fx0, fx1);
  const rowY0 = Math.max(...[...months, ...runs].map((l) => l.y), axis(N / 2)[1] + ROW_DY) + MARK_DY;
  const marks = rows.map((r, j) => ({ s: labels[j], x: r.x, y: rowY0 + r.row * MARK_ROW, w: r.w, align: "left" as CanvasTextAlign, color: C_DIM, tone: 1, at: j, row: r.row, spark: sparks[j] }));
  const blocks: Box[] = [...months, ...runs].map((l) => [l.x - l.w / 2 - 7, l.y - LABEL - 2, l.x + l.w / 2 + 7, l.y + 9]);
  // The key: stars, never strokes. On the wide stage a list under the verdict; in portrait one centred row, or two.
  const items = legendItems(YR, geo);
  const stars: [number, number][] = [];
  const placed: { s: string; x: number; y: number }[] = [];
  if (wide) {
    items.forEach((it, j) => {
      const y = 792 + j * 44;
      stars.push([COL.x + 8, y - 9]);
      placed.push({ s: it.s, x: COL.x + 28, y });
    });
  } else {
    const ws = items.map((it) => measure(it.s, 26) + 26);
    const rowsOf = ws.reduce((a, b) => a + b, 0) + 34 * (ws.length - 1) > 980 ? [[0, 1], items.length > 2 ? [2] : []] : [items.map((_, j) => j)];
    rowsOf.forEach((row, r) => {
      let x = 540 - (row.reduce((a, j) => a + ws[j], 0) + 34 * (row.length - 1)) / 2;
      const y = 1660 + r * 44;
      for (const j of row) {
        stars.push([x + 8, y - 9]);
        placed.push({ s: items[j].s, x: x + 26, y });
        x += ws[j] + 34;
      }
    });
  }
  while (stars.length < 3) stars.push([-100, -100]);
  if (cover) stars.push(wide ? [COL.x + 6, FRAMES.wide[1] - 54] : [540 - measure(cover, 30) / 2 - 11, 1846]);
  else stars.push([-100, -100]);
  return { axis, months, runs, marks, blocks, keys: { stars, items: placed } };
}

// ───────────────────────── the scene

/**
 * How your year changed on one recap at one shape: its one beat (none when fewer than three months qualify), the year
 * and timing it was drawn from, and probes the checks read.
 */
export function year(c: Context, shape: Shape, prior: Prior) {
  const YR = beatIncluded("year", c) ? yearOf(c.d.recap) : null;
  if (!YR) return { plan: [] as PlannedBeat[] };
  const { d } = c;
  const origin = prior.origin;
  const tm = timingOf(YR);
  const geo = colonnade(YR, shape, tm);
  const cover = d.coverage.partial && !d.coverage.none ? d.coverage.label : "";
  let cached: { t: number; rm: boolean; L: Layout } | null = null;
  const layout = (t: number, rm: boolean) => {
    if (!cached || cached.t !== t || cached.rm !== rm) cached = { t, rm, L: layoutAt(YR, geo, shape, projector(geo.pose(t, rm)), cover) };
    return cached.L;
  };
  const stars = cast(d, YR, geo, origin, shape, tm, layout);
  const wide = shape === "wide";
  const heroW = YR.months.filter((m) => m.ratio !== null).map((m) => ratioText(m.ratio!)).sort((a, b) => b.length - a.length)[0];

  const beat: Beat = {
    textFadeMs: TEXT_FADE,
    fill: (t, out, rm) => stars.fill(out, Math.min(t, tm.ms), rm),
    light(t, rm) {
      if (t < 700) return blendLight(lightAtEnd(origin, rm), QUIET, ramp(t, 0, 700, smooth));
      const at = tm.peak(rm);
      const from = Math.max(700, at - PEAK_RISE);
      if (t <= at) return blendLight(QUIET, PEAK, ramp(t, from, at - from, smooth));
      return blendLight(PEAK, SETTLED, ramp(t, at, PEAK_FALL, smooth));
    },
    text({ ctx, rm }, local, fade) {
      const t = Math.min(local, tm.ms);
      const at = (start: number, ms = 450) => fade * ramp(t, rm ? Math.min(start, RM_AT) : start, rm ? 0 : ms, smooth);
      say(ctx, shape, "For every hour you were there,", 250, 40, at(450) * 0.9);
      say(ctx, shape, "your agents worked", wide ? 306 : 304, 40, at(SWEEP_AT - 250) * 0.9);
      const h = heroAt(YR, tm, t, rm);
      hero(ctx, shape, ratioText(h.value), heroW, 500, at(SWEEP_AT - 150, 400));
      say(ctx, shape, `hours in ${monthLabel(YR, YR.months[h.k])}.`, wide ? 600 : 594, 40, at(SWEEP_AT, 400) * 0.9);
      say(ctx, shape, verdict(YR), wide ? 672 : 656, 32, at(tm.verdictAt(rm)) * 0.8, C_DIM, 2);
      const L = layout(t, rm);
      const axisA = at(900, 500);
      for (const l of L.months) T.text(ctx, l.s, l.x, l.y, { size: LABEL, weight: 500, color: l.color, align: l.align, alpha: axisA * 0.72 });
      for (const l of L.runs) {
        const ra = at(rm ? RM_AT : tm.runAt(l.at) + RUN_DRAW, 380);
        T.text(ctx, l.s, l.x, l.y, { size: LABEL, weight: 500, color: l.color, align: l.align, alpha: ra * 0.95 });
      }
      L.marks.forEach((l) => {
        const mk = YR.marks[l.at];
        const ma = at(rm ? RM_AT : tm.dateAt(mk.month + mk.frac) + 120, 380);
        T.text(ctx, l.s, l.x, l.y, { size: LABEL, weight: 500, color: l.color, align: "left", alpha: ma * 0.86 });
      });
      const ka = at(rm ? RM_AT : tm.crest + 500, 500);
      for (const it of L.keys.items) T.text(ctx, it.s, it.x, it.y, { size: wide ? 28 : 26, weight: 400, align: "left", alpha: ka * 0.8 });
      coverage(ctx, shape, cover, at(900, 400));
    },
  };
  return {
    plan: [{ id: "year", scene: "year", ms: tm.ms, beat }] as PlannedBeat[],
    YR, tm, geo,
    probe: { apexes: stars.apexes, jewels: stars.jewels, layout },
  };
}

function cast(d: Data, YR: Year, geo: Geo, origin: PlannedBeat, shape: Shape, tm: Timing, layout: (t: number, rm: boolean) => Layout) {
  const n = d.n;
  const nData = d.nWarm + d.nCool;
  const [, FH] = FRAMES[shape];
  const boost = sparseBoost(nData);
  const k1 = 1 / boost.size;
  const a1 = 1 / boost.alpha;
  const N = geo.N;

  const role = new Uint8Array(n);
  const mk = new Int32Array(n).fill(-1);
  const W = new Float32Array(n * 3);
  const lv = new Float32Array(n);
  const aux = new Float32Array(n);
  const dl = new Float32Array(n);
  const taken = new Uint8Array(n);

  // The faint sky the scene before left keeps drifting through: its stars sit at the rows they were seeded at.
  const seen = makeBuf(n);
  origin.beat.fill(origin.ms, seen, false);
  const sky = (i: number) => seen.a[i] > 0.003 && seen.a[i] < 0.6 && seen.s[i] < 5 && Math.abs(seen.y[i] - d.r1[i] * FH) < 0.5;
  // The stars the scene before shows, whatever their kind, go first to what is seen on arrival, so what you see streams
  // into what is seen next; the rings that light later take the rest.
  const byLight = (a: number, b: number) => seen.a[b] - seen.a[a] || a - b;
  const pools: Record<Pool | "lit", number[]> = { lit: [], warm: [], cool: [], dust: [] };
  for (let i = 0; i < n; i++) {
    if (sky(i)) continue;
    (i < d.nWarm ? pools.warm : i < nData ? pools.cool : pools.dust).push(i);
    if (seen.a[i] > 0.05) pools.lit.push(i);
  }
  for (const p of Object.values(pools)) p.sort(byLight);
  const cursor: Record<Pool | "lit", number> = { lit: 0, warm: 0, cool: 0, dust: 0 };
  const grab = (order: (Pool | "lit")[]) => {
    for (const p of order) {
      const list = pools[p];
      while (cursor[p] < list.length) {
        const i = list[cursor[p]++];
        if (!taken[i]) { taken[i] = 1; return i; }
      }
    }
    return -1;
  };
  const apexes = new Int32Array(N).fill(-1);
  const jewels = new Int32Array(N).fill(-1);
  for (const s of geo.sites) {
    const i = grab(s.role === RISE ? s.pools : ["lit", ...s.pools]);
    if (i < 0) break;
    role[i] = s.role; mk[i] = s.k; lv[i] = s.lv; aux[i] = s.aux; dl[i] = s.dl;
    W.set(s.p, i * 3);
    if (s.role === APEX) apexes[s.k] = i;
    if (s.role === JEWEL) jewels[s.k] = i;
  }
  for (let i = 0; i < n; i++) if (!taken[i]) role[i] = sky(i) ? SKY : FADE;

  const warmC: RGB[] = [];
  const coolC: RGB[] = [];
  for (let i = 0; i < n; i++) {
    warmC.push(mix(WARM_A, WARM_B, 0.15 + 0.6 * d.r2[i]));
    coolC.push(mix(COOL_A, COOL_B, 0.15 + 0.7 * d.r2[i]));
  }
  const keyColors = legendItems(YR, geo).map((it) => it.c);
  const from = makeBuf(n);
  let reduced: boolean | undefined;
  const C = new Float64Array(N);
  const G = new Float64Array(N);
  const started = new Float64Array(N);
  const flash = new Float64Array(N);
  const zc = new Float64Array(N);

  const set = (out: Buf, i: number, x: number, y: number, s: number, a: number, c: RGB) => {
    out.x[i] = x; out.y[i] = y; out.s[i] = s; out.a[i] = a;
    out.r[i] = c[0]; out.g[i] = c[1]; out.b[i] = c[2];
  };
  const hold = (out: Buf, src: Buf, i: number, a: number) => {
    out.x[i] = src.x[i]; out.y[i] = src.y[i]; out.s[i] = src.s[i]; out.a[i] = src.a[i] * a;
    out.r[i] = src.r[i]; out.g[i] = src.g[i]; out.b[i] = src.b[i];
  };
  const travel = (out: Buf, src: Buf, i: number, p: number, rm: boolean) => {
    if (p >= 1) return;
    const dx = out.x[i] - src.x[i], dy = out.y[i] - src.y[i];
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
    const pose = geo.pose(t, rm);
    const P = projector(pose);
    for (let k = 0; k < N; k++) {
      const r = YR.months[k].ratio;
      const g = rm ? 1 : easeOutCubic(clamp01((t - tm.at(k)) / tm.grow));
      G[k] = g;
      C[k] = r === null ? NaN : lerp(geo.wTop[k], r, g);
      started[k] = rm ? 1 : clamp01((t - tm.at(k) + 120) / 220);
      const done = tm.done(k);
      flash[k] = !rm && t >= done ? Math.exp(-(t - done) / 380) : 0;
      zc[k] = P(geo.x(k + 0.5), -0.5 * (r ?? 1) * geo.hpu, 0)[3];
    }
    const pk = tm.peak(rm);
    const climax = t >= pk - 90 ? Math.exp(-(t - pk + 90) / 560) : 0;
    const front = rm ? N + 1 : (t - SWEEP_AT) / Math.max(1, tm.step) + 0.5;
    const sway = rm ? 0 : t * 0.0021;
    const L = layout(t, rm);
    const ka = rm ? Number(t >= RM_AT) : ramp(t, tm.crest + 500, 500, smooth);
    const fine = clamp((geo.x(1) - geo.x(0)) * pose.k / 80, 0.62, 1);
    const shimmer = (i: number) => (rm ? 1 : 0.93 + 0.07 * Math.cos(sway + d.r3[i] * 30));
    /** Front faces of a tower brighter than its back, so each crystal reads as a solid. */
    const facing = (i: number, z2: number) => clamp(1.02 - (0.42 * (z2 - zc[mk[i]])) / geo.rT, 0.5, 1.3);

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
        case BASE: {
          const [x, y, s, z2] = P(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]);
          // A brief glow as each warm star lands.
          const land = 60 + dl[i] * 0.75 + TRAVEL_MS;
          const pulse = rm ? 0 : 0.35 * Math.exp(-Math.max(0, t - land) / 420) * Number(t >= land - TRAVEL_MS * 0.2);
          set(out, i, x, y, 6.2 * fine * Math.max(0.7, s) * k1, (1.75 + 0.3 * d.r3[i] + pulse) * facing(i, z2) * shimmer(i) * a1, warmC[i]);
          break;
        }
        case GHOST: {
          const [x, y, s] = P(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]);
          set(out, i, x, y, 4.4 * fine * Math.max(0.7, s) * k1, 0.5 * a1, GHOST_C);
          break;
        }
        case RISE: {
          const k = mk[i];
          const h = C[k];
          const [x, y, s, z2] = P(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]);
          let a = 0;
          if (h >= lv[i]) {
            const head = G[k] < 1 && !rm ? Math.exp(-((h - lv[i]) * geo.hpu * pose.k) / 26) : 0;
            a = 1.55 + 0.4 * d.r3[i] + 1.6 * head + 0.4 * flash[k] + 0.6 * climax * Number(k === N - 1);
          }
          const c = mix(coolC[i], ICE, 0.5 * clamp01(lv[i] / YR.maxRatio));
          set(out, i, x, y, 5.6 * fine * Math.max(0.7, s) * k1, a * facing(i, z2) * shimmer(i) * a1, c);
          break;
        }
        case CROWN: {
          const k = mk[i];
          const [x, y, s, z2] = P(W[i * 3], -C[k] * geo.hpu, W[i * 3 + 2]);
          const a = started[k] * (2.0 + 1.2 * flash[k] + (k === N - 1 ? 1.3 * climax : 0));
          set(out, i, x, y, (6.8 + 1.8 * flash[k]) * fine * Math.max(0.7, s) * k1, a * facing(i, z2) * a1, CROWN_C);
          break;
        }
        case APEX: {
          const k = mk[i];
          const [x, y, s] = P(...geo.apex(k, C[k]));
          const last = k === N - 1;
          const f = flash[k] + (last ? 1.5 * climax : 0);
          const a = started[k] * (2.4 + 2.4 * f);
          set(out, i, x, y, (11 + 7 * f) * fine * Math.max(0.75, s) * k1, a * a1, APEX_C);
          break;
        }
        case FLARE: {
          const k = N - 1;
          const [x, y, s] = P(...geo.apex(k, C[k]));
          const ang = (aux[i] / 6) * TAU + Math.PI / 6;
          const reach = (14 + 16 * climax) * Math.max(0.8, s) * fine;
          const on = rm ? Number(t >= RM_PEAK - 90) : Number(t >= pk - 90);
          set(out, i, x + Math.cos(ang) * reach, y + Math.sin(ang) * reach, (4.6 + 2 * climax) * fine * k1, on * (0.35 + 1.9 * climax) * a1, mix(APEX_C, SPARK, 0.18));
          break;
        }
        case RUNB: {
          const k = mk[i];
          const [x, y, s, z2] = P(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]);
          const on = rm ? 1 : clamp01((t - tm.runAt(k) - aux[i] * RUN_DRAW) / 90);
          set(out, i, x, y, 4.8 * fine * Math.max(0.7, s) * k1, on * 1.15 * clamp(1.1 - z2 / 1400, 0.7, 1.3) * a1, RUN_C);
          break;
        }
        case JEWEL: {
          const k = mk[i];
          const [x, y, s] = P(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]);
          const landAt = tm.runAt(k) + RUN_DRAW;
          const on = rm ? 1 : clamp01((t - landAt) / 80);
          const f = !rm && t >= landAt ? Math.exp(-(t - landAt) / 320) : 0;
          set(out, i, x, y, (11 + 7 * f) * Math.max(0.8, fine) * Math.max(0.75, s) * k1, on * (2.6 + 2 * f) * a1, GEM_C);
          break;
        }
        case GLINT: {
          const k = mk[i];
          const [x, y, s] = P(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]);
          const landAt = tm.runAt(k) + RUN_DRAW;
          const on = rm ? 1 : clamp01((t - landAt) / 80);
          const f = !rm && t >= landAt ? Math.exp(-(t - landAt) / 320) : 0;
          const ang = (aux[i] / 4) * TAU + Math.PI / 4;
          const reach = (14 + 5 * f) * Math.max(0.8, s) * Math.max(0.8, fine);
          set(out, i, x + Math.cos(ang) * reach, y + Math.sin(ang) * reach * 0.8, 3.8 * Math.max(0.8, fine) * k1, on * (1.05 + 1.3 * f) * a1, GEM_C);
          break;
        }
        case FLOOR: {
          const [x, y, s, z2] = P(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]);
          set(out, i, x, y, 3.8 * Math.max(0.7, s) * k1, 0.36 * clamp(1.15 - z2 / 1200, 0.6, 1.3) * a1, FLOOR_C);
          break;
        }
        case AXISB: {
          const [x, y, s] = P(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]);
          const passed = rm || aux[i] ? 1 : clamp01((front - (mk[i] + 0.5)) * 2 + 1);
          set(out, i, x, y, (aux[i] ? 5.2 : 4.0) * Math.max(0.7, s) * k1, (aux[i] ? 1.0 : 0.5 + 0.3 * passed) * a1, TICK_C);
          break;
        }
        case MARK:
        case MGLINT: {
          const j = mk[i];
          const m = YR.marks[j];
          const [x, y] = L.marks[j].spark;
          const tAt = tm.dateAt(m.month + m.frac);
          const on = rm ? 1 : clamp01((t - tAt) / 120);
          const f = !rm && t >= tAt ? Math.exp(-(t - tAt) / 300) : 0;
          if (R === MARK) set(out, i, x, y, (13 + 7 * f) * k1, on * (2.5 + 1.8 * f) * a1, MARK_C);
          else {
            // A four-pointed spark: the axis's own beads are round, so a mark reads at a glance.
            const ang = (aux[i] / 4) * TAU;
            const reach = 13 + 6 * f;
            set(out, i, x + Math.cos(ang) * reach, y + Math.sin(ang) * reach * 0.9, 3.8 * k1, on * (1.1 + 1.2 * f) * a1, MARK_C);
          }
          break;
        }
        case THREAD: {
          // Down from the spark to its label, a bead every 10 px, broken around every label in its way.
          const j = mk[i];
          const lab = L.marks[j];
          const m = YR.marks[j];
          const [sx, sy] = lab.spark;
          const y0 = sy + 14, y1 = lab.y - LABEL - 4;
          const y = y0 + aux[i] * 10;
          const blocked = y > y1 || L.blocks.some(([bx0, by0, bx1, by1]) => sx > bx0 && sx < bx1 && y > by0 && y < by1)
            || L.marks.some((o) => o !== lab && o.row < lab.row && sx > o.x - 6 && sx < o.x + o.w + 6 && y > o.y - LABEL - 4 && y < o.y + 9);
          const tAt = tm.dateAt(m.month + m.frac) + 60 + aux[i] * 14;
          const on = rm ? 1 : clamp01((t - tAt) / 100);
          set(out, i, sx, y, 4.4 * k1, blocked ? 0 : on * 1.05 * a1, MARK_C);
          break;
        }
        case KEY: {
          const q = mk[i];
          const [x, y] = L.keys.stars[q];
          const c = q < 3 ? keyColors[q] ?? COOL_MID : COOL_B;
          const on = x > -50 ? (q === 3 ? (rm ? 1 : ramp(t, 900, 400, smooth)) : ka) : 0;
          set(out, i, x, y, (q === 2 ? 22 : 25) * k1, (q === 2 ? 2.6 : 2.4) * on * a1, q === 2 ? GEM_C : c);
          break;
        }
        default:
          hold(out, from, i, 0);
      }
    }

    // What the year shows on arrival streams in from where the scene before left it, left to right, a short flight
    // each, so few stars are ever in the air at once. A star bound for a ring not yet lit does not fly: it fades where
    // it was, and lights in its place when its month rises.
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

  return { fill, apexes, jewels };
}

// ───────────────────────── type

/** One line in the column: left-aligned on the wide stage, centred in portrait. */
function say(ctx: CanvasRenderingContext2D, shape: Shape, str: string, y: number, size: number, alpha: number, color = C_INK, lines = 1, weight = 400) {
  if (alpha <= 0.003) return;
  if (shape === "wide") {
    const big = Math.round(size * COL.k);
    const w = T.fitWrap(ctx, str, big, Math.max(22, Math.round(big * 0.8)), weight, COL.w, lines);
    w.lines.forEach((l, k) => T.text(ctx, l, COL.x, y + k * w.size * 1.25, { size: w.size, weight, alpha, color, rise: 8, align: "left" }));
    return;
  }
  const w = T.fitWrap(ctx, str, size, Math.max(22, Math.round(size * 0.72)), weight, 980, lines);
  w.lines.forEach((l, k) => T.text(ctx, l, 540, y + k * w.size * 1.25, { size: w.size, weight, alpha, color, rise: 8 }));
}

/** The hero ratio, sized once for the widest month so it never jumps as it counts. */
function hero(ctx: CanvasRenderingContext2D, shape: Shape, str: string, widest: string, y: number, alpha: number) {
  const wide = shape === "wide";
  const size = wide ? Math.round(190 * COL.k) : 190;
  const maxW = wide ? COL.w : 960;
  const s = Math.max(96, Math.min(size, Math.floor((size * maxW) / Math.max(1, T.numberWidth(ctx, widest, size, 280)))));
  T.number(ctx, str, wide ? COL.x : 540, y, { size: s, weight: 280, alpha, color: C_COOL, align: wide ? "left" : "center", rise: 10 });
}

function coverage(ctx: CanvasRenderingContext2D, shape: Shape, cover: string, alpha: number) {
  if (!cover || alpha <= 0.003) return;
  const style = { size: 30, weight: 400, alpha: alpha * 0.78, color: C_DIM };
  if (shape === "wide") T.text(ctx, cover, COL.x + 22, FRAMES.wide[1] - 44, { ...style, align: "left" });
  else T.text(ctx, cover, 540 + 9, 1856, style);
}
