import { COL, FRAMES, SOURCE_NAMES, beatIncluded, coverOf, makeBuf, sparseBoost, type Beat, type Buf, type Context, type Env, type Light, type Shape } from "../beats";
import { WARM } from "../data";
import * as F from "../format";
import { C_COOL, C_INK, C_WARM, COOL_A, COOL_B, ROLE, WARM_A, WARM_B, hex, mix } from "../palette";
import * as T from "../type";
import * as Col from "../column";
import { clamp, clamp01, lerp, ramp, smooth } from "../util";
import { held, paceOf, withNote, type Pace } from "../pace";
import { QUIET_LIGHT, blendLight, copyPoints, lightAtEnd, type PlannedBeat, type Prior } from "./plan";

const TAU = Math.PI * 2;
/** From the last frame before it: the old figure lets go, your prompt lights, the run flies, lands, and settles. */
const IGNITE_AT = 620;
const LAUNCH_AT = 1450;
const FLIGHT_MS = 3700;
const ARRIVE_AT = LAUNCH_AT + FLIGHT_MS;
export const RUN_MS = 7700;
/** The run's words arrive as it launches, before it flies: the label, then when and where. */
const LABEL_AT = 900;
const SUPPORT_AT = 1080;
/** The last line to land: the end time at the run's head, as it arrives (`drawFigureLabels`). */
const SETTLE_MS = ARRIVE_AT + 300;
const TEXT_FADE = 300;
const LABEL = "the longest one agent kept working without you stepping in.";
const TRAVEL_MS = 1050;
/** How sharply the head leaves the prompt: an ease-out of this power, so the count runs fast, then slows into its last minute. */
const LAUNCH_POWER = 2.15;
const PEAK: Light = { exposure: 1.8, bloom: 1.56 };
const SETTLED: Light = { exposure: 1.14, bloom: 0.94 };
const PEAK_RISE = 560;
const PEAK_HOLD = 90;
const PEAK_FALL = 1350;

const ICE = hex("#d4ecff");
const HEAD_C = mix(hex("#f4f8ff"), COOL_B, 0.25);
const JEWEL = mix(hex("#efe9de"), COOL_B, 0.4);
const SPARK = mix(WARM_A, WARM_B, 0.35);
const C_ICE = "212, 236, 255";

type Data = Context["d"];
type V3 = [number, number, number];
type Facts = ReturnType<typeof readRun>;

/** The camera on the spiral: a spin about its own axis, a turn, a tilt, a pinhole, then a scale and a place in the frame. */
interface Pose { spin: number; yaw: number; pitch: number; zc: number; f: number; k: number; cx: number; cy: number }
type Camera = Omit<Pose, "k" | "cx" | "cy">;
type Form = ReturnType<typeof spiral> & { pose(t: number, rm: boolean): Pose };

/**
 * 3. While you were away, the Launch Spiral (locked 1 December): the longest run. A warm star
 * burns at the eye of a shallow whirlpool; the run spirals out of it toward you, a jewel for every hour, and lands on
 * the bloom. Plays only when there is a run on record. `prompt` is the point lit as your prompt, which the fleet takes
 * as you; the probes feed the checks.
 */
export function run(c: Context, shape: Shape, prior: Prior) {
  if (!beatIncluded("run", c)) return { plan: [] as PlannedBeat[], prompt: -1, probe: null };
  const { d } = c;
  const wide = shape === "wide";
  const facts = readRun(d);
  const origin = prior.origin;
  const project = projector();
  const form = fit(spiral(shape, facts), project);
  const field = starfield(d, facts, form, project, origin, shape);
  const arriveAt = (rm: boolean) => (rm ? LAUNCH_AT : ARRIVE_AT);

  const pace = runPace(facts);
  const beat: Beat = {
    textFadeMs: TEXT_FADE,
    more: ({ stateFacts }) => runMore(facts, stateFacts),
    fill(t, out, rm) {
      field.fill(out, Math.min(t, RUN_MS), rm);
    },
    light(t, rm) {
      if (t < 700) return blendLight(lightAtEnd(origin, rm, SETTLED), QUIET_LIGHT, ramp(t, 0, 700, smooth));
      const peak = arriveAt(rm) + PEAK_HOLD;
      if (t <= peak) return blendLight(QUIET_LIGHT, PEAK, ramp(t, peak - PEAK_RISE, PEAK_RISE, smooth));
      return blendLight(PEAK, SETTLED, ramp(t, peak, PEAK_FALL, smooth));
    },
    text(env, local, fade) {
      const { ctx, rm } = env;
      const t = Math.min(local, RUN_MS);
      drawFigureLabels(ctx, shape, facts, form, project, t, rm, fade);
      drawColumn(env, wide, facts, t, fade);
    },
  };

  return {
    plan: [{ id: "run", scene: "out", ms: pace.ms, beat: held(beat, pace), pace: pace }] as PlannedBeat[],
    prompt: field.prompt,
    probe: {
      facts, timing: { igniteAt: IGNITE_AT, launchAt: LAUNCH_AT, arriveAt: ARRIVE_AT, duration: RUN_MS },
      peak: PEAK, settled: SETTLED, prompt: field.prompt, head: field.head, beads: field.beads,
      headAt(t: number, rm = false) {
        return project(form.pose(t, rm), ...form.spine(headU(t, rm))).slice();
      },
      promptAt(t: number, rm = false) {
        return project(form.pose(t, rm), ...form.spine(0)).slice();
      },
      bead(k: number, t: number, rm = false) {
        return project(form.pose(t, rm), ...form.spine(facts.beads[k].u)).slice();
      },
    },
  };
}

// ───────────────────────── facts

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0);

export function readRun(d: Data) {
  const R = d.recap;
  const run = R.agentWork?.longestRun;
  const runMin = d.coverage.none ? 0 : Math.round(num(run?.minutes));
  const rawStart = run?.startedAt;
  const startDate = F.validDate(rawStart) ? rawStart.slice(0, 10) : null;
  const startClock = F.validClock(rawStart);
  const rawEnd = run?.endedAt;
  const endDateRaw = F.validDate(rawEnd) ? rawEnd.slice(0, 10) : null;
  const endClockRaw = F.validClock(rawEnd);
  const startMin = startClock ? startClock.h * 60 + startClock.m : 0;
  const endAbs = startMin + runMin;
  // The run's own end, with its own offset, where the recap records it: across a clock change the start's clock plus the
  // run's length is an hour out. Never fabricate 00:00 or 1 January when timestamps are absent or malformed.
  const endClock = endClockRaw ?? (startClock ? { h: Math.floor(endAbs / 60) % 24, m: endAbs % 60 } : null);
  const endDate = endDateRaw ?? (startDate && startClock ? F.dateFromDayNumber(F.dayNumber(startDate) + Math.floor(endAbs / 1440)) : null);
  const unit = beadUnit(runMin);
  // A jewel wherever the clock strikes the unit while the run is out: on the hour for a run of hours, so midnight is one.
  const beads: { u: number; minute: number; midnight: boolean; label: string }[] = [];
  const midnights: number[] = [];
  if (startClock) {
    for (let m = Math.floor(startMin / unit) * unit + unit; runMin > 0 && m < endAbs; m += unit) {
      const u = (m - startMin) / runMin;
      if (u < 0.035 || u > 0.965) continue;
      beads.push({ u, minute: m, midnight: m % 1440 === 0, label: F.hhmm(Math.floor(m / 60) % 24, m % 60) });
    }
    for (let m = Math.ceil(startMin / 1440) * 1440 || 1440; m < endAbs; m += 1440) {
      const u = (m - startMin) / runMin;
      if (u > 0 && u < 1) midnights.push(u);
    }
  }
  const srcKey = typeof run?.source === "string" ? run.source : "";
  return {
    runMin, unit, beads, midnights,
    mostlyAlone: runMin > 0 && num(run?.minutesAlone) > runMin / 2,
    source: Object.hasOwn(SOURCE_NAMES, srcKey) ? SOURCE_NAMES[srcKey] : "An agent",
    date: startDate ?? "",
    endDate: endDate ?? "",
    multiDay: !!startDate && !!endDate && (F.dayNumber(endDate) - F.dayNumber(startDate) >= 2 || runMin >= 1440),
    start: startClock ? F.hhmm(startClock.h, startClock.m) : "",
    end: endClock ? F.hhmm(endClock.h, endClock.m) : "",
    calls: num(run?.toolCalls),
    project: run?.projectLabel || "",
    coverage: coverOf(d.coverage),
  };
}

/** A jewel every hour on a run of hours; on a short run, every few minutes, so even 18 minutes has its marks. */
function beadUnit(min: number) {
  if (min >= 120) {
    for (const unit of [60, 120, 180, 360, 720]) if (min / unit <= 20) return unit;
    return 1440;
  }
  for (const unit of [1, 2, 5, 10, 15, 30]) if (min / unit <= 8) return unit;
  return 30;
}

function elapsed(facts: Facts, u: number) {
  return F.duration(Math.max(1, Math.round(facts.runMin * u)));
}

/** The widest value the count passes through ("2 h 06 min" on the way to "50 h"), so it is sized once to fit them all. */
function widestElapsed(facts: Facts) {
  let widest = elapsed(facts, 1);
  for (let k = 1; k < 64; k++) {
    const s = elapsed(facts, k / 64);
    if (s.length > widest.length) widest = s;
  }
  return widest;
}

/** The head's place along the run, 0 to 1. */
function headU(t: number, rm: boolean) {
  if (rm) return t >= LAUNCH_AT ? 1 : 0;
  const p = clamp01((t - LAUNCH_AT) / FLIGHT_MS);
  return 1 - Math.pow(1 - p, LAUNCH_POWER);
}

/** The moment the head passes u. */
function passTime(u: number) {
  return LAUNCH_AT + (1 - Math.pow(1 - clamp01(u), 1 / LAUNCH_POWER)) * FLIGHT_MS;
}

// ───────────────────────── the transform

/** Projects into one array it reuses, so a frame makes no garbage: read or copy the result before the next call. */
function projector() {
  const o: [x: number, y: number, scale: number, depth: number] = [0, 0, 0, 0];
  return (p: Pose, x: number, y: number, z: number): [x: number, y: number, scale: number, depth: number] => {
    const cs = Math.cos(p.spin), ss = Math.sin(p.spin);
    const x0 = x * cs - y * ss;
    const y0 = x * ss + y * cs;
    const z0 = z - p.zc;
    const cy = Math.cos(p.yaw), sy = Math.sin(p.yaw);
    const x1 = x0 * cy + z0 * sy;
    const z1 = -x0 * sy + z0 * cy;
    const cp = Math.cos(p.pitch), sp = Math.sin(p.pitch);
    const y2 = y0 * cp - z1 * sp;
    const z2 = y0 * sp + z1 * cp;
    const s = (p.k * p.f) / (p.f + z2);
    o[0] = p.cx + x1 * s;
    o[1] = p.cy + y2 * s;
    o[2] = s;
    o[3] = z2;
    return o;
  };
}
type Project = ReturnType<typeof projector>;

/** Scales and places the spiral so its settled path fills its box, whatever the run's length. */
function fit(shaper: ReturnType<typeof spiral>, project: Project): Form {
  const camera = shaper.camera(RUN_MS, false);
  const unit = { ...camera, k: 1, cx: 0, cy: 0 };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let q = 0; q <= 400; q++) {
    const [x, y] = project(unit, ...shaper.spine(q / 400));
    x0 = Math.min(x0, x); x1 = Math.max(x1, x);
    y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  const [bx0, by0, bx1, by1] = shaper.box;
  const k = Math.min((bx1 - bx0) / Math.max(1, x1 - x0), (by1 - by0) / Math.max(1, y1 - y0));
  const cx = (bx0 + bx1) / 2 - k * (x0 + x1) / 2;
  const cy = (by0 + by1) / 2 - k * (y0 + y1) / 2;
  return {
    ...shaper,
    pose: (t, rm) => ({ ...shaper.camera(t, rm), k, cx, cy }),
  };
}

// ───────────────────────── the launch spiral

/**
 * A cone of flight along the line of sight. Your prompt burns at its far, narrow end; the run winds out of it, each
 * turn wider and nearer than the last, and lands at the open mouth, closest to you. A longer run turns more times, on a
 * log scale, so 18 minutes is one sure sweep and 18 hours a deep vortex, never a knot.
 */
function spiral(shape: Shape, facts: Facts) {
  const wide = shape === "wide";
  const turns = clamp(1.2 + 0.45 * Math.log2(1 + facts.runMin / 18), 1.35, 3.4);
  const R0 = 12;
  const R1 = 330;
  // The eye sits a little deeper than the rim: a shallow whirlpool, its turns nested, seen from above and in front.
  const Z0 = 70;
  const Z1 = -50;
  const END = Math.PI / 2 - 0.42;
  const at: V3 = [0, 0, 0];
  return {
    /** The run's path, start (0) to finish (1), in the spiral's own units, in one array it reuses: read it before the next call. */
    spine(u: number): V3 {
      const th = END + TAU * turns * (1 - u);
      const r = lerp(R0, R1, Math.pow(u, 0.9));
      at[0] = r * Math.cos(th);
      at[1] = r * Math.sin(th);
      at[2] = lerp(Z0, Z1, u);
      return at;
    },
    /** The axis the ribbon's frame is taken from. */
    up: [0, 0, 1] as V3,
    /** Half the ribbon's width, and how far it has turned, at u. */
    width: (u: number) => lerp(2.2, 10, Math.pow(u, 0.7)),
    twist: (u: number) => 2.5 * TAU * u,
    /** How dim the far side is and how bright the near. */
    lit: [0.42, 1.25] as [far: number, near: number],
    depth: 300,
    /** The box in the frame the settled spiral fills. */
    box: (wide ? [960, 120, 1770, 960] : [80, 640, 1000, 1480]) as [x0: number, y0: number, x1: number, y1: number],
    camera(t: number, rm: boolean): Camera {
      const enter = rm ? 1 : ramp(t, 0, 2600, smooth);
      const spin = rm ? 0 : lerp(0.8, 0, enter) + 0.00003 * t;
      return wide
        ? { spin, yaw: -0.1, pitch: lerp(-1.12, -0.98, enter), zc: 0, f: 1400 }
        : { spin, yaw: -0.06, pitch: lerp(-0.88, -0.74, enter), zc: 0, f: 1400 };
    },
    /** The point labels stand off from, in the spiral's units: the eye. */
    anchor: (): V3 => [0, 0, Z0],
    /** Which way a label sits off the star at u, given the anchor's place in the frame. */
    away(u: number, [x, y]: [number, number], [cx, cy]: [number, number]): [number, number] {
      if (u <= 0.001) return [-1, 0];
      const dx = x - cx, dy = y - cy;
      const len = Math.hypot(dx, dy) || 1;
      return [dx / len, dy / len];
    },
  };
}

// ───────────────────────── the stars

const HIDDEN = 0, COMET = 1, PROMPT = 2, HEAD = 3, BEAD = 4, GLINT = 5, SKY = 6, BURST = 7, RAY = 8, FLARE = 9;
const ARMS = 4;
const RAY_STEPS = 5;
/** The glints round each jewel. */
const SPARKLE = 6;

function starfield(d: Data, facts: Facts, form: Form, project: Project, origin: PlannedBeat, shape: Shape) {
  const n = d.n;
  const nData = d.nWarm + d.nCool;
  const boost = sparseBoost(nData);
  const [FW, FH] = FRAMES[shape];
  const role = new Uint8Array(n);
  const U = new Float32Array(n);
  const P = new Float32Array(n * 3);
  const Dv = new Float32Array(n * 3);
  const size = new Float32Array(n);
  const alpha = new Float32Array(n);
  const link = new Int32Array(n).fill(-1);
  const slot = new Int16Array(n);
  const night = new Uint8Array(n);
  const delays = new Float32Array(n);
  const tint = makeBuf(n);
  const taken = new Uint8Array(n);
  const take = (i: number, r: number) => { role[i] = r; taken[i] = 1; return i; };

  // Your one prompt: a warm star from the day the run began, never the latest night's gold star.
  const prompt = promptIndex(d, facts);
  if (prompt >= 0) take(prompt, PROMPT);
  const warmFree: number[] = [];
  for (let i = 0; i < d.nWarm; i++) if (!taken[i]) warmFree.push(i);
  const dust: number[] = [];
  for (let i = n - 1; i >= nData; i--) dust.push(i);
  const grab = (list: number[]) => list.shift() ?? dust.shift() ?? -1;

  const head = take(grab(dust), HEAD);
  // Light rays off your prompt and off the landing: four arms of fine stars, a lens's diffraction made of points.
  for (const [r, list] of [[RAY, warmFree], [FLARE, dust]] as const) {
    for (let k = 0; k < ARMS * RAY_STEPS; k++) {
      const i = grab(list as number[]);
      if (i < 0) break;
      take(i, r);
      slot[i] = k;
    }
  }
  // The ignition: a ring of warm sparks off your prompt as the run leaves it.
  for (let k = 0; k < 16; k++) {
    const i = grab(warmFree.length > 40 ? warmFree.splice(Math.floor(warmFree.length * ((k * 0.618) % 1)), 1) : dust);
    if (i < 0) break;
    take(i, BURST);
    slot[i] = k;
  }
  const beads: number[] = [];
  for (let b = 0; b < facts.beads.length && dust.length > SPARKLE + 1; b++) {
    const core = take(dust.shift()!, BEAD);
    U[core] = facts.beads[b].u;
    night[core] = facts.beads[b].midnight ? 1 : 0;
    beads.push(core);
    for (let g = 0; g < SPARKLE; g++) {
      const i = take(dust.shift()!, GLINT);
      link[i] = core;
      slot[i] = g;
    }
  }
  // A few crisp stars stay up in the sky.
  const skyWanted = Math.min(220, Math.max(60, Math.floor(dust.length * 0.06)));
  for (let k = 0; k < skyWanted && dust.length > 60; k++) {
    const i = take(dust.splice(Math.floor(((k * 0.754877) % 1) * dust.length), 1)[0], SKY);
    P[i * 3] = d.r0[i] * FW;
    P[i * 3 + 1] = d.r1[i] * FH;
    size[i] = 2 + 1.5 * d.r3[i] ** 2;
    alpha[i] = 0.08 + 0.2 * d.r2[i] ** 2;
  }
  // The comet: their minutes alone first, then their other minutes, then the sky's dust.
  const pool: number[] = [];
  for (let i = d.nWarm; i < nData; i++) if (!taken[i] && d.alone[i]) pool.push(i);
  for (let i = d.nWarm; i < nData; i++) if (!taken[i] && !d.alone[i]) pool.push(i);
  pool.push(...dust.filter((i) => !taken[i]));
  const cometN = Math.min(pool.length, 5200);
  // A light recap has fewer stars for the same path: each one burns a little brighter, so the line holds.
  const dense = clamp(Math.sqrt(4200 / Math.max(1, cometN)), 1, 1.75);
  // Spread the comet evenly along the path as it lands in the frame, so the far turns are no denser than the near.
  const table = arcTable(form, project, form.pose(RUN_MS, false));
  const after = facts.midnights[0] ?? 2;
  for (let k = 0; k < cometN; k++) {
    const i = take(pool[Math.floor((k * pool.length) / cometN)], COMET);
    const u = table.uAt((k + d.r1[i]) / cometN);
    U[i] = u;
    const [x, y, z] = form.spine(u);
    P[i * 3] = x;
    P[i * 3 + 1] = y;
    P[i * 3 + 2] = z;
    // Across the ribbon: a bright middle and two drawn edges.
    const edge = d.r2[i] < 0.34;
    const across = edge ? (d.r0[i] < 0.5 ? -1 : 1) * (0.86 + 0.14 * d.r3[i]) : 0.62 * (d.r0[i] + d.r3[i] - 1);
    const [nx, ny, nz] = ribbon(form, u);
    const w = form.width(u) * across;
    Dv[i * 3] = nx * w;
    Dv[i * 3 + 1] = ny * w;
    Dv[i * 3 + 2] = nz * w;
    size[i] = (edge ? 2.6 : 3) + 1.5 * d.r3[i] ** 2;
    alpha[i] = ((edge ? 0.66 : 0.96) + 0.3 * d.r2[i]) * dense;
    const cool = u > after ? mix(COOL_B, ICE, 0.45 + 0.3 * d.r1[i]) : mix(COOL_A, COOL_B, 0.25 + 0.55 * d.r1[i]);
    const c = mix(SPARK, cool, smooth(clamp01(u / 0.07)));
    [tint.r[i], tint.g[i], tint.b[i]] = c;
    delays[i] = 40 + 440 * d.r0[i];
  }
  for (let i = 0; i < n; i++) {
    if (role[i] === HIDDEN) delays[i] = i === d.lateIdx ? 0 : 60 + 420 * d.r1[i];
    if (role[i] === SKY) [tint.r[i], tint.g[i], tint.b[i]] = mix(COOL_B, hex("#efe9de"), 0.4 * d.r2[i]);
    if (role[i] === BEAD) [tint.r[i], tint.g[i], tint.b[i]] = night[i] ? ICE : JEWEL;
  }

  const from = makeBuf(n);
  let reduced: boolean | undefined;
  const k1 = 1 / boost.size;
  const a1 = 1 / boost.alpha;
  const keep = (out: Buf, i: number, a: number) => {
    out.x[i] = from.x[i];
    out.y[i] = from.y[i];
    out.s[i] = from.s[i];
    out.r[i] = from.r[i];
    out.g[i] = from.g[i];
    out.b[i] = from.b[i];
    out.a[i] = from.a[i] * a;
  };

  return {
    prompt, head, beads,
    fill(out: Buf, t: number, rm: boolean) {
      if (reduced !== rm) {
        origin.beat.fill(origin.ms, from, rm);
        reduced = rm;
      }
      if (t <= 0) {
        copyPoints(out, from);
        return;
      }
      const pose = form.pose(t, rm);
      const uh = headU(t, rm);
      const arriveAt = rm ? LAUNCH_AT : ARRIVE_AT;
      const arrived = t >= arriveAt;
      const [hx, hy, hz] = form.spine(uh);
      const [far, near] = form.lit;
      const lit = (depth: number) => lerp(far, near, clamp(0.5 - depth / (2 * form.depth), 0, 1));
      const glow = 1 - ramp(t, arriveAt, 1600, smooth);
      const sway = rm ? 0 : t * 0.0021;
      const [px, py] = project(pose, ...form.spine(0));
      const [ex, ey, es] = project(pose, hx, hy, hz);
      const ignite = ramp(t, IGNITE_AT - 260, 520, smooth);
      // With reduced motion the run does not fly: it fades in whole, landed, once the prompt has lit.
      const still = rm ? ramp(t, LAUNCH_AT, 700, smooth) : 1;
      const launch = rm ? 0 : Math.exp(-Math.max(0, t - LAUNCH_AT) / 460) * ramp(t, LAUNCH_AT - 200, 200, smooth);
      const land = rm || !arrived ? 0 : Math.exp(-(t - arriveAt) / 620);
      const landed = rm ? Number(arrived) : ramp(t, arriveAt - 120, 240, smooth);
      const comaN = Math.max(1, (1 - uh) * cometN);
      // Each set of rays turns so its label sits between two arms, never under one.
      const [ax, ay] = project(pose, ...form.anchor());
      const tilt = (u: number, x: number, y: number) => {
        const [dx, dy] = form.away(u, [x, y], [ax, ay]);
        return Math.atan2(dy, dx) + Math.PI / 4;
      };
      const rayTilt = tilt(0, px, py);
      const flareTilt = tilt(1, ex, ey);
      const coma = rm ? 0 : Math.min(0.5, 24 / comaN);

      for (let i = 0; i < n; i++) {
        const kind = role[i];
        out.r[i] = tint.r[i];
        out.g[i] = tint.g[i];
        out.b[i] = tint.b[i];
        switch (kind) {
          case HIDDEN:
            // The latest night's gold star bows out first, so only one warm star is ever yours here.
            keep(out, i, 1 - ramp(t, delays[i], i === d.lateIdx ? 380 : 720, smooth));
            continue;
          case SKY: {
            const hide = 1 - ramp(t, 0.5 * d.r1[i] * 600, 520, smooth);
            if (hide > 0.001) {
              keep(out, i, hide);
              continue;
            }
            out.x[i] = P[i * 3] + (rm ? 0 : t * 0.003 * (0.4 + d.r3[i]));
            out.y[i] = P[i * 3 + 1];
            out.s[i] = size[i] * k1;
            out.a[i] = alpha[i] * a1 * ramp(t, 900 + 700 * d.r0[i], 700, smooth) * (rm ? 1 : 0.8 + 0.2 * Math.cos(sway * 1.7 + d.r3[i] * 40));
            continue;
          }
          case PROMPT: {
            const breathe = rm ? 1 : 1 + 0.05 * Math.sin(t * 0.0042);
            out.x[i] = px;
            out.y[i] = py;
            out.s[i] = lerp(16, 48, ignite) * (1 + 0.4 * launch) * breathe * k1;
            out.a[i] = (lerp(0.8, 3, ignite) + 1.8 * launch) * a1;
            [out.r[i], out.g[i], out.b[i]] = ROLE.you;
            break;
          }
          case HEAD: {
            out.x[i] = ex;
            out.y[i] = ey;
            const on = rm ? still : ramp(t, LAUNCH_AT - 380, 380, smooth);
            const pulse = rm || !arrived ? 1 : 1 + 0.07 * Math.cos((t - arriveAt) * 0.005);
            const scale = Math.max(0.85, es / pose.k);
            out.s[i] = lerp(30, 32 + 26 * land, landed) * scale * pulse * k1;
            out.a[i] = on * lerp(2.6, 2.4 + 1.8 * land, landed) * a1;
            [out.r[i], out.g[i], out.b[i]] = HEAD_C;
            break;
          }
          case RAY:
          case FLARE: {
            // Four arms of stars, finer and fainter toward their tips.
            const ray = kind === RAY;
            const arm = Math.floor(slot[i] / RAY_STEPS);
            const step = (slot[i] % RAY_STEPS) + 1;
            const reach = ray ? lerp(0, 1, ignite) * (1 + 0.9 * launch) : landed * (0.6 + 1.3 * land);
            const ang = (arm / ARMS) * TAU + (ray ? rayTilt : flareTilt);
            const gap = (ray ? 12 : 13) * step * reach + 8;
            const [cx, cy] = ray ? [px, py] : [ex, ey];
            out.x[i] = cx + Math.cos(ang) * gap;
            out.y[i] = cy + Math.sin(ang) * gap;
            const fall = Math.pow(1 - (step - 1) / RAY_STEPS, 1.5);
            out.s[i] = (8 - 0.9 * step) * k1;
            out.a[i] = (ray ? ignite * (1.4 + 1.3 * launch) : landed * still * (1 + 2 * land)) * fall * a1;
            [out.r[i], out.g[i], out.b[i]] = ray ? SPARK : HEAD_C;
            break;
          }
          case BURST: {
            const age = t - LAUNCH_AT;
            if (rm || age < 0) {
              keep(out, i, 1 - ramp(t, 60 + 300 * d.r1[i], 600, smooth));
              continue;
            }
            const ang = (slot[i] / 16) * TAU + 0.2;
            const reach = (14 + 74 * (1 - Math.exp(-age / 240))) * (0.8 + 0.4 * d.r1[i]);
            out.x[i] = px + Math.cos(ang) * reach;
            out.y[i] = py + Math.sin(ang) * reach;
            out.s[i] = (3.6 + 1.6 * d.r3[i]) * k1;
            out.a[i] = 1.7 * Math.exp(-age / 280) * a1;
            [out.r[i], out.g[i], out.b[i]] = SPARK;
            break;
          }
          case BEAD:
          case GLINT: {
            const core = kind === BEAD ? i : link[i];
            const u = U[core];
            const [x, y, s, z] = project(pose, ...form.spine(u));
            const passed = uh >= u;
            const age = passed ? (rm ? 1e5 : t - passTime(u)) : -1;
            const flash = age >= 0 ? Math.exp(-age / 280) : 0;
            const scale = Math.max(0.7, s / pose.k);
            if (kind === BEAD) {
              out.x[i] = x;
              out.y[i] = y;
              out.s[i] = 26 * (1 + 0.7 * flash) * (night[core] ? 1.18 : 1) * scale * k1;
              out.a[i] = (age >= 0 ? ramp(age, 0, 140, smooth) : 0) * still * (2.1 + 2.4 * flash) * lit(z) * a1;
              break;
            }
            const ang = (slot[i] / SPARKLE) * TAU + 0.26;
            const reach = 15 * scale;
            out.x[i] = x + Math.cos(ang) * reach;
            out.y[i] = y + Math.sin(ang) * reach;
            out.s[i] = 6 * scale * k1;
            out.a[i] = (age >= 0 ? ramp(age, 60, 260, smooth) : 0) * still * 0.95 * lit(z) * a1;
            [out.r[i], out.g[i], out.b[i]] = [tint.r[core], tint.g[core], tint.b[core]];
            break;
          }
          case COMET: {
            const u = U[i];
            const j = i * 3;
            let x: number, y: number, z: number, a: number;
            if (u <= uh && uh > 0) {
              const e = rm ? 1 : smooth(clamp01((uh - u) / 0.03));
              x = P[j] + Dv[j] * e;
              y = P[j + 1] + Dv[j + 1] * e;
              z = P[j + 2] + Dv[j + 2] * e;
              a = alpha[i] + (rm ? 0 : 1.8 * glow * Math.exp(-(uh - u) / 0.065));
            } else {
              const phi = d.r0[i] * TAU + (rm ? 0 : t * 0.006 * (0.6 + d.r1[i]));
              const rho = 14 * Math.sqrt(d.r2[i]);
              x = hx + Math.cos(phi) * rho;
              y = hy + Math.sin(phi) * rho;
              z = hz + 14 * (d.r3[i] - 0.5);
              a = coma;
            }
            const [px, py, ps, pz] = project(pose, x, y, z);
            out.x[i] = px;
            out.y[i] = py;
            out.s[i] = size[i] * Math.max(0.6, ps / pose.k) * k1;
            out.a[i] = a * (rm ? still : 0.9 + 0.1 * Math.cos(sway + d.r3[i] * 30)) * lit(pz) * a1;
            break;
          }
        }
      }

      // Every star the spiral takes travels in from where the frame before left it, on a slight curve.
      if (t >= 600 + TRAVEL_MS) return;
      for (let i = 0; i < n; i++) {
        const kind = role[i];
        if (kind === HIDDEN || kind === SKY || kind === BURST) continue;
        const start = kind === PROMPT || kind === RAY ? 0 : kind === COMET ? delays[i] : 160;
        const ms = kind === PROMPT || kind === RAY ? IGNITE_AT : TRAVEL_MS;
        const p = ramp(t, start, ms, smooth);
        if (p === 1) continue;
        const dx = out.x[i] - from.x[i];
        const dy = out.y[i] - from.y[i];
        const bend = rm ? 0 : 0.16 * Math.sin(Math.PI * p) * (0.5 + 0.5 * d.r1[i]);
        const at = rm ? Number(p >= 0.5) : p;
        out.x[i] = from.x[i] + at * dx - dy * bend;
        out.y[i] = from.y[i] + at * dy + dx * bend;
        out.s[i] = lerp(from.s[i], out.s[i], p);
        out.a[i] = rm ? (p < 0.5 ? from.a[i] * (1 - 2 * p) : out.a[i] * (2 * p - 1)) : lerp(from.a[i], out.a[i], p);
        out.r[i] = lerp(from.r[i], out.r[i], p);
        out.g[i] = lerp(from.g[i], out.g[i], p);
        out.b[i] = lerp(from.b[i], out.b[i], p);
      }
    },
  };
}

function promptIndex(d: Data, facts: Facts) {
  if (d.nWarm <= 0) return -1;
  const target = F.dayNumber(facts.date);
  let best = -1;
  let gap = Infinity;
  for (const day of d.days) {
    if (day.warmPoints <= 0) continue;
    const g = Math.abs(day.num - target);
    if (g < gap) {
      gap = g;
      best = day.warmFirst + Math.floor(day.warmPoints / 2);
    }
  }
  if (best === d.lateIdx) best = best > 0 ? best - 1 : best + 1;
  return best >= 0 && best < d.nWarm && d.kind[best] === WARM ? best : 0;
}

/** The path's length in the frame as it lands, and its inverse: which u lies a share s of the way along. */
function arcTable(form: Form, project: Project, pose: Pose) {
  const N = 1200;
  const len = new Float32Array(N + 1);
  let [x0, y0] = project(pose, ...form.spine(0));
  for (let k = 1; k <= N; k++) {
    const [x, y] = project(pose, ...form.spine(k / N));
    len[k] = len[k - 1] + Math.hypot(x - x0, y - y0);
    x0 = x;
    y0 = y;
  }
  const total = len[N] || 1;
  return {
    uAt(s: number) {
      const target = clamp01(s) * total;
      let lo = 0, hi = N;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (len[mid] < target) lo = mid;
        else hi = mid;
      }
      const span = len[hi] - len[lo] || 1;
      return (lo + (target - len[lo]) / span) / N;
    },
  };
}

/** The ribbon's direction across the path at u: round the tangent, by the spiral's twist. */
function ribbon(form: Form, u: number): V3 {
  const e = 0.002;
  const a = form.spine(Math.max(0, u - e)).slice();
  const b = form.spine(Math.min(1, u + e));
  const tl = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) || 1;
  const tx = (b[0] - a[0]) / tl, ty = (b[1] - a[1]) / tl, tz = (b[2] - a[2]) / tl;
  const [ux, uy, uz] = form.up;
  let nx = uy * tz - uz * ty;
  let ny = uz * tx - ux * tz;
  let nz = ux * ty - uy * tx;
  const nl = Math.hypot(nx, ny, nz) || 1;
  nx /= nl; ny /= nl; nz /= nl;
  const bx = ty * nz - tz * ny;
  const by = tz * nx - tx * nz;
  const bz = tx * ny - ty * nx;
  const c = Math.cos(form.twist(u)), s = Math.sin(form.twist(u));
  return [nx * c + bx * s, ny * c + by * s, nz * c + bz * s];
}

// ───────────────────────── type

function drawFigureLabels(ctx: CanvasRenderingContext2D, shape: Shape, facts: Facts, form: Form, project: Project, t: number, rm: boolean, fade: number) {
  const pose = form.pose(t, rm);
  const size = shape === "wide" ? 27 : 30;
  const uh = headU(t, rm);
  const [ax, ay] = project(pose, ...form.anchor());
  const place = (u: number, gap: number): [number, number] => {
    const [x, y, s] = project(pose, ...form.spine(u));
    const [dx, dy] = form.away(u, [x, y], [ax, ay]);
    // Nearer stars are larger and their ribbon wider, so their labels stand further off.
    const far = gap * clamp(s / pose.k, 1, 1.45);
    return [x + dx * far, y + dy * far + size * 0.36];
  };
  // A label never leaves the frame, and on the wide stage never crosses into the column.
  const [FW, FH] = FRAMES[shape];
  type Box = { x0: number; x1: number; y0: number; y1: number };
  const boxOf = (text: string, x: number, y: number, style: T.TextStyle): { x: number; y: number; box: Box } => {
    const w = T.measure(ctx, text, style.size, style.weight);
    const left = style.align === "right" ? x - w : style.align === "left" ? x : x - w / 2;
    const lo = shape === "wide" ? COL.x + COL.w + 40 : 48;
    const shift = clamp(left, lo, FW - 48 - w) - left;
    const yy = clamp(y, 48 + style.size, FH - 60);
    return { x: x + shift, y: yy, box: { x0: left + shift - 6, x1: left + shift + w + 6, y0: yy - style.size, y1: yy + style.size * 0.3 } };
  };
  const meets = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
  const startStyle: T.TextStyle = { size, weight: 500, color: C_WARM, align: "right", alpha: fade * 0.95 * ramp(t, IGNITE_AT, rm ? 0 : 420, smooth) };
  const arrive = rm ? LAUNCH_AT : ARRIVE_AT;
  const endStyle: T.TextStyle = { size, weight: 500, color: C_COOL, alpha: fade * ramp(t, arrive - 60, rm ? 0 : 360, smooth) };
  const start = facts.start ? boxOf(facts.start, ...place(0, 30), startStyle) : null;
  const end = facts.end ? boxOf(facts.end, ...place(1, shape === "wide" ? 62 : 66), endStyle) : null;
  if (start) T.text(ctx, facts.start, start.x, start.y, startStyle);
  // Each midnight's 00:00 gives way to the run's own start and end times, and to another midnight's.
  const taken: Box[] = [...(start ? [start.box] : []), ...(end ? [end.box] : [])];
  for (const b of facts.beads) {
    if (!b.midnight) continue;
    const on = uh >= b.u ? (rm ? 1 : ramp(t, passTime(b.u), 360, smooth)) : 0;
    const style: T.TextStyle = { size, weight: 500, color: C_ICE, alpha: fade * 0.92 * on };
    const m = boxOf(b.label, ...place(b.u, shape === "wide" ? 58 : 62), style);
    if (taken.some((x) => meets(x, m.box))) continue;
    taken.push(m.box);
    T.text(ctx, b.label, m.x, m.y, style);
  }
  if (end) T.text(ctx, facts.end, end.x, end.y, endStyle);
}

/** When the run happened and where: "9 November, 21:34 to 02:12, in copper-lantern." */
function whenWhere(facts: Facts, hide: boolean) {
  const project = hide || !facts.project ? "one project" : facts.project;
  // Only what the recap records: a missing or malformed start or end is left out, never made up as 00:00 or 1 January.
  const when =
    facts.date && facts.start && facts.endDate && facts.end
      ? facts.multiDay
        ? `${F.longDate(facts.date)}, ${facts.start} to ${F.longDate(facts.endDate)}, ${facts.end}`
        : `${F.longDate(facts.date)}, ${facts.start} to ${facts.end}`
      : facts.endDate && facts.end
        ? `Ended ${F.longDate(facts.endDate)}, ${facts.end}`
        : facts.date
          ? F.longDate(facts.date)
          : facts.endDate
            ? `Ended ${F.longDate(facts.endDate)}`
            : "";
  return when ? `${when}, in ${project}.` : `In ${project}.`;
}

/** How long the run plays: its words held for their count once the run has landed (`pace.ts`). */
export function runPace(facts: Facts): Pace {
  return withNote(paceOf(RUN_MS, SETTLE_MS, [elapsed(facts, 1), LABEL, whenWhere(facts, false)], TEXT_FADE, SUPPORT_AT + 420));
}

/** What left the run's frame for Read as text: which tool ran it, and how many tool calls it made. */
function runMore(facts: Facts, stateFacts: Env["stateFacts"]): string[] {
  if (!facts.calls) return facts.source === "An agent" ? [] : [`It ran in ${facts.source}.`];
  stateFacts?.("agentWork.longestRun.toolCalls");
  const calls = `${F.int(facts.calls)} ${facts.calls === 1 ? "tool call" : "tool calls"}`;
  return [facts.source === "An agent" ? `It made ${calls}.` : `It ran in ${facts.source} and made ${calls}.`];
}

function drawColumn({ ctx, rm, hide, stateFacts, note }: Env, wide: boolean, facts: Facts, t: number, fade: number) {
  stateFacts?.("agentWork.longestRun.minutes");
  if (!hide && facts.project) stateFacts?.("agentWork.longestRun.projectLabel");
  const at = (start: number, ms = 420) => fade * ramp(t, start, rm ? 0 : ms, smooth);
  const shape = wide ? "wide" : "portrait";
  const y = wide ? Col.GEO.wide.heroBase : 430;
  Col.hero(ctx, shape, elapsed(facts, headU(t, rm)), elapsed(facts, 1), wide ? 180 : 196, ROLE.number("agentMinutes"), at(LAUNCH_AT - 260, 360), y, 270, undefined, widestElapsed(facts));
  const last = Col.label(ctx, shape, LABEL, Col.labelY(shape, y), at(LABEL_AT));
  // In portrait the run's when-and-where sits under the spiral, rising only as far as a tall foot below it needs.
  const where = whenWhere(facts, hide);
  const room = Col.noteTop(shape, null, 0, facts.coverage, true) - 20 - Col.GAP.portrait.labelSupport - Math.max(0, Col.supportLines(ctx, shape, where, 3) - 1) * Col.STYLE.support.portrait * Col.STYLE.support.lead;
  Col.support(ctx, shape, where, wide ? last : Math.min(1560, room), at(SUPPORT_AT), C_INK, 3);
  Col.note(ctx, shape, null, facts.coverage, at(900), note ?? null);
}

