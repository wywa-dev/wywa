import { coverOf, hoursOf, makeBuf, sparseBoost, type Beat, type Buf, type Context, type Env, type Shape } from "../beats";
import * as F from "../format";
import { C_COOL, C_DIM, C_INK, C_WARM, COOL_A, COOL_B, DUST, WARM_A, WARM_B, hex, mix, type RGB } from "../palette";
import * as T from "../type";
import * as Col from "../column";
import { clamp, lerp, ramp, smooth } from "../util";
import { held, paceOf, withNote, type Pace } from "../pace";
import { QUIET_LIGHT, blendLight, copyPoints, lightAtEnd, type PlannedBeat, type Prior } from "./plan";

export const DAY_MS = 3800;
export const SINGLE_MS = 4800;
/** On a night with nothing overnight, when its line arrives: as the peak hours settle, not after them. */
const QUIET_AT = 1000;
/**
 * When each beat's last line lands, from its start: the peak hours (and on a quiet night its line, or the latest night
 * with its gold star); overnight, the latest night beside its star. Peaks fade over their last 440 ms into the overnight
 * beat, so their hold ends there.
 */
const SETTLE = { peaks: 1340, quiet: 1440, quietLatest: 2630, overnight: 1210, peaksFade: 440, lastFade: 250 };

/** The clock's frames as words, for the hold: the peak hours and their labels, then the overnight hours. */
export function clockWords(f: Facts): { peaks: (string | null)[]; overnight: (string | null)[] | null } {
  const title = f.missing ? "When you work." : "When you work, and when they work.";
  const peaks = [
    title,
    ...(f.youPeak >= 0 ? [F.hhmm(f.youPeak, 0), "your busiest hour"] : []),
    ...(f.themPeak >= 0 ? [F.hhmm(f.themPeak, 0), "theirs, without you"] : []),
  ];
  if (f.overnight <= 0) return { peaks: [...peaks, quietLine(f), f.latest?.label ?? null], overnight: null };
  const { v, unit } = hoursOf(f.overnight);
  return { peaks, overnight: [v, `${unit} ran overnight, without you.`, f.latest?.label ?? null] };
}

/** How long each of the clock's beats plays (`pace.ts`). */
export function clockPace(f: Facts): [Pace, Pace | null] {
  const w = clockWords(f);
  if (!w.overnight) return [withNote(paceOf(SINGLE_MS, f.latest ? SETTLE.quietLatest : SETTLE.quiet, w.peaks, SETTLE.lastFade)), null];
  return [paceOf(DAY_MS, SETTLE.peaks, w.peaks, SETTLE.peaksFade), withNote(paceOf(DAY_MS, SETTLE.overnight, w.overnight, SETTLE.lastFade))];
}

const quietLine = (f: Facts) => (f.missing ? "No overnight agent work on record." : f.alone ? "Nothing ran overnight without you." : "They never worked alone.");
const COUNT_MS = 950;
const TRAVEL_MS = 1100;
const DAWN = 6;
const NIGHT_PEAK = { exposure: 1.72, bloom: 1.48 };
const DAY_PEAK = { exposure: 1.56, bloom: 1.34 };
const SETTLED = { exposure: 1.14, bloom: 0.94 };
const ICE = hex("#bbdfff");
const GOLD = hex("#ffcc76");
const THREAD = mix(DUST, COOL_B, 0.45);
const WARM_SPINE = mix(DUST, WARM_B, 0.45);
/** The hours the axis names, top to bottom; 24 is the day's end, at the helix's foot. */
const CARDINAL = [0, 6, 12, 18, 24];
/** Around the gold star, other stars give way: gone inside the first radius, back by the second, in frame units. */
const CLEAR: [number, number] = [20, 34];

type Data = Context["d"];
type Facts = ReturnType<typeof readClock>;
type V3 = [u: number, v: number, w: number];
/** A point of the helix's own frame. `steady` keeps its weight on a light recap, where every point is drawn larger. */
type Part = { at: V3; size: number; alpha: number; hour: number; rung?: number; steady?: boolean; tone: RGB };

/** Where the helix sits in the frame and how it is turned: the same transform carries every star and every label. */
interface Pose { roll: number; turn: number; slant: number; cx: number; cy: number; f: number }
interface Timing { overnight: boolean; nightAt: number; duration: number }
type Helix = ReturnType<typeof helix>;

/**
 * 2. Your clock, the Binary Helix (locked 1 December): your day and theirs as two strands wound round one 24-hour axis.
 * The peak hours land first; when they ran overnight without you, the helix tips its night end forward for the bloom.
 * Returns the plan and the probes the checks read.
 */
export function clock(c: Context, shape: Shape, prior: Prior) {
  const { d } = c;
  const wide = shape === "wide";
  const facts = readClock(d);
  const split = facts.overnight > 0;
  const timing: Timing = { overnight: split, nightAt: DAY_MS, duration: split ? 2 * DAY_MS : SINGLE_MS };
  const latestAt = split ? DAY_MS + 870 : facts.latest ? 2290 : 1040;
  const peakAt = split ? DAY_MS + COUNT_MS : facts.latest ? latestAt + 340 : 1320;
  const hoursAt: [number, number] = [740, 940];
  const geometry = helix(shape, shape === "portrait" ? helixShort(facts, !split) : 0);
  const project = projector();
  const field = starfield(d, facts, geometry, project, timing, prior.origin);
  const delay = new Float32Array(d.n);
  const reveal = (t: number, start: number, ms: number, rm: boolean) => ramp(t, start, rm ? 0 : ms, smooth);

  function moment(t: number, rm: boolean) {
    return {
      focus: split ? reveal(t, DAY_MS, 1000, rm) : 0,
      late: facts.latest ? reveal(t, latestAt, 340, rm) : 0,
      warm: reveal(t, hoursAt[0], 380, rm),
      cool: reveal(t, hoursAt[1], 380, rm),
    };
  }

  function beat(start: number, last: boolean): Beat {
    return {
      textFadeMs: last ? 250 : 0,
      fill(local, out, rm) {
        const t = Math.min(start + local, timing.duration);
        const m = moment(t, rm);
        field.fill(out, t, rm, m.focus, m.warm, m.cool, m.late, t - latestAt);
      },
      light(local, rm) {
        const t = start + local;
        if (t < 670) return blendLight(lightAtEnd(prior.origin, rm), QUIET_LIGHT, ramp(t, 0, 670, smooth));
        const light = split ? NIGHT_PEAK : DAY_PEAK;
        const rise = split ? DAY_MS : peakAt - (facts.latest ? 340 : 410);
        return t <= peakAt
          ? blendLight(QUIET_LIGHT, light, ramp(t, rise, peakAt - rise, smooth))
          : blendLight(light, SETTLED, ramp(t, peakAt, split ? 1410 : 1190, smooth));
      },
      text(env, local, fade) {
        const { ctx, rm } = env;
        const t = Math.min(start + local, timing.duration);
        const m = moment(t, rm);
        const pose = { ...geometry.pose(t, rm, timing), roll: 0 };
        drawAxis(ctx, shape, geometry, project, pose, fade * reveal(t, 650, 440, rm), m.focus);
        const peaks = split ? 1 - reveal(t, DAY_MS - 440, 440, rm) : 1;
        drawPeaks(env, wide, facts, t, hoursAt, peaks * fade);
        if (split) drawOvernight(env, wide, facts, t - DAY_MS, fade, m.late);
        else drawQuietNight(env, wide, facts, fade * reveal(t, QUIET_AT, 440, rm), fade * m.late);
        drawCoverage(ctx, wide, facts, fade * reveal(t, 820, 440, rm), env.note, split);
      },
    };
  }

  const [peaksPace, nightPace] = clockPace(facts);
  const plan: PlannedBeat[] = [{ id: "peaks", scene: "clock", ms: peaksPace.ms, beat: held(beat(0, !split), peaksPace), pace: peaksPace }];
  if (nightPace) plan.push({ id: "overnight", scene: "clock", ms: nightPace.ms, beat: held(beat(DAY_MS, true), nightPace), pace: nightPace });
  return {
    plan,
    probe: {
      timing, facts, half: geometry.half,
      /** The centre line at `hour`, in the frame, at time `t`. */
      center(hour: number, t: number, rm = false) {
        return project({ ...geometry.pose(t, rm, timing), roll: 0 }, ...geometry.center(hour)).slice();
      },
      /** Where the gold star belongs at time `t`: its exact minute on your strand. */
      latest(t: number, rm = false) {
        if (!facts.latest) return null;
        return project(geometry.pose(t, rm, timing), ...geometry.latest(facts.latest.hour)).slice();
      },
      clear: CLEAR,
      /** The lone star that stands in for a sparse night: its point, hour and weekday thread (Monday 0). */
      reserve: field.reserve,
      /** A star of `hour` in a weekday lane (the middle one by default) of your strand (-1) or theirs (+1), in the frame, at time `t`. */
      star(hour: number, side: -1 | 1, t: number, rm = false, lane = 3) {
        return project(geometry.pose(t, rm, timing), ...geometry.star(hour, side, lane, 0.5)).slice();
      },
    },
  };
}

// ───────────────────────── facts

export function readClock(d: Data) {
  const { rhythm, agentWork } = d.recap;
  const you = new Array<number>(24).fill(0);
  const them = new Array<number>(24).fill(0);
  for (const row of rhythm.promptsByWeekdayHour ?? []) row?.forEach((count, h) => { you[h] += Math.max(0, count || 0); });
  for (const row of agentWork.aloneByWeekdayHour ?? []) row?.forEach((count, h) => { them[h] += Math.max(0, count || 0); });
  const peak = (hours: number[]) => {
    const index = hours.indexOf(Math.max(...hours));
    return hours[index] > 0 ? index : -1;
  };
  const alone = d.coverage.none ? 0 : clamp(agentWork.minutesAlone, 0, agentWork.minutes);
  const overnight = clamp(agentWork.minutesAloneOvernight ?? 0, 0, alone);
  const at = d.lateIdx < 0 ? undefined : rhythm.latestNight?.at;
  const latestClock = at && F.validDate(at) ? F.validClock(at) : null;
  return {
    alone, overnight, recordedOvernight: overnight === agentWork.minutesAloneOvernight, you, them, youPeak: peak(you), themPeak: alone > 0 ? peak(them) : -1,
    missing: d.coverage.none,
    coverage: coverOf(d.coverage),
    latest: latestClock ? { hour: latestClock.h + latestClock.m / 60, label: `Your latest night: ${F.hhmm(latestClock.h, latestClock.m)} on ${F.longDate(at!)}.` } : null,
  };
}

// ───────────────────────── the transform

/**
 * Helix units to the frame: roll about the long axis, turn about the short one, slant in the frame, then a pinhole
 * camera. The long axis runs down the frame.
 */
/** Projects into one array it reuses, so a frame makes no garbage: read or copy the result before the next call. */
function projector() {
  const o: [x: number, y: number, scale: number, depth: number] = [0, 0, 0, 0];
  return (p: Pose, u: number, v: number, w: number): [x: number, y: number, scale: number, depth: number] => {
    const cr = Math.cos(p.roll), sr = Math.sin(p.roll);
    const v1 = v * cr - w * sr;
    const w1 = v * sr + w * cr;
    const ct = Math.cos(p.turn), st = Math.sin(p.turn);
    const u2 = u * ct + w1 * st;
    const w2 = -u * st + w1 * ct;
    const cg = Math.cos(p.slant), sg = Math.sin(p.slant);
    const u4 = u2 * cg - v1 * sg;
    const v4 = u2 * sg + v1 * cg;
    const s = p.f / (p.f + w2);
    o[0] = p.cx + v4 * s;
    o[1] = p.cy + u4 * s;
    o[2] = s;
    o[3] = w2;
    return o;
  };
}
type Project = ReturnType<typeof projector>;

// ───────────────────────── the binary helix

/**
 * A standing tower: two strands, yours warm and theirs cool, wound round one axis that runs down from 00:00 to 24:00,
 * half a turn every three hours. Each strand is a ribbon of seven weekday threads set out from the axis, so it opens
 * where it faces you and closes to a line where it turns away; a fine dotted spine runs inside each, and every hour is a
 * dotted rung between them, as in a ladder of DNA. The whole helix winds in and keeps turning slowly about its axis.
 */
function helix(shape: Shape, short: number) {
  const wide = shape === "wide";
  // `short`: in portrait the helix stops short of a tall foot, so its words sit under "24:00".
  const L = wide ? 428 : 530 - short;
  const R = wide ? 116 : 156;
  const PITCH = wide ? 7.6 : 9;
  const BAND = wide ? 2.8 : 3.2;
  const half = R + 3.5 * PITCH;
  const spine = R - 3.5 * PITCH - 6;
  const RUNG = 11;
  const SPINE = Math.round((2 * L) / 6.2);
  const along = (hour: number) => lerp(-L, L, hour / 24);
  const theta = (hour: number) => (Math.PI * hour) / 3;
  return {
    /** Half the helix's width across its axis, in its own units. */
    half,
    /** How far forward or back a star goes, and how dim the far side gets and how bright the near. */
    depth: wide ? 160 : 210,
    lit: [0.42, 1.22] as [far: number, near: number],
    /** A star of the hour (with its fraction) on your strand (-1) or theirs (+1), in weekday lane 0..6. */
    star(hour: number, side: -1 | 1, lane: number, jitter: number): V3 {
      const r = R + (lane - 3) * PITCH + (jitter - 0.5) * BAND;
      const th = theta(hour) + (side > 0 ? Math.PI : 0);
      return [along(hour), r * Math.sin(th), r * Math.cos(th)];
    },
    center: (hour: number): V3 => [along(hour), 0, 0],
    /** The latest night's gold star: on your strand, in the middle of your lanes, at its minute. */
    latest: (hour: number): V3 => [along(hour), R * Math.sin(theta(hour)), R * Math.cos(theta(hour))],
    scaffold(facts: Facts): Part[] {
      const out: Part[] = [];
      const theirs = facts.alone > 0;
      // A fine spine along the inside of each strand: the helix keeps its shape where the hours are empty.
      for (const side of theirs ? [-1, 1] : [-1]) {
        for (let k = 0; k <= SPINE; k++) {
          const hour = (24 * k) / SPINE;
          const th = theta(hour) + (side > 0 ? Math.PI : 0);
          out.push({ at: [along(hour), spine * Math.sin(th), spine * Math.cos(th)], hour, size: 2.7, alpha: 0.5, tone: side < 0 ? WARM_SPINE : THREAD });
        }
      }
      // An hour to every rung, between the two spines; bright at 00:00, 06:00, 12:00 and 18:00.
      if (theirs) {
        for (let hour = 0; hour <= 24; hour++) {
          const major = hour % 6 === 0;
          const th = theta(hour);
          for (let k = 1; k < RUNG - 1; k++) {
            const r = lerp(-spine, spine, k / (RUNG - 1));
            out.push({
              at: [along(hour), r * Math.sin(th), r * Math.cos(th)], hour, rung: th, steady: true,
              size: major ? 4.6 : 3.8, alpha: major ? 1.5 : 0.95, tone: THREAD,
            });
          }
        }
      }
      return out;
    },
    labels: () => CARDINAL.map((hour) => ({ hour, at: [along(hour), half + (wide ? 64 : 56), 0] as V3 })),
    /** 0..1: the order a star of this hour arrives in. */
    order: (hour: number) => hour / 24,
    pose(t: number, rm: boolean, { overnight, nightAt }: Timing): Pose {
      const enter = rm ? 1 : ramp(t, 0, 1800, smooth);
      const focus = overnight ? (rm ? Number(t >= nightAt) : ramp(t, nightAt, 1100, smooth)) : 0;
      const roll = lerp(-1.7, 0, enter) + (rm ? 0 : 0.00009 * t);
      // Seen a little from below, then, for the overnight beat, from above, so the night end comes forward.
      const turn = lerp(0.5, 0.15, enter) - 0.34 * focus;
      return wide ? { roll, turn, slant: 0.07, f: 1500, cx: 1352, cy: 556 } : { roll, turn, slant: 0, f: 1900, cx: 540, cy: 1150 - short };
    },
  };
}

// ───────────────────────── the stars

const HIDDEN = 0, WARM = 1, ALONE = 2, FRAME = 3, SKY = 4;

function starfield(d: Data, facts: Facts, geometry: Helix, project: Project, timing: Timing, origin: PlannedBeat) {
  const n = d.n;
  const nData = d.nWarm + d.nCool;
  const reserve = reserveOvernight(d, facts);
  const role = new Uint8Array(n);
  const U = new Float32Array(n);
  const V = new Float32Array(n);
  const W = new Float32Array(n);
  const hourOf = new Float32Array(n);
  const rung = new Float32Array(n).fill(NaN);
  const size = new Float32Array(n);
  const alpha = new Float32Array(n);
  const tint = makeBuf(n);
  const flare = new Float32Array(n);
  const ice = new Uint8Array(n);
  const delays = new Float32Array(n);

  // How many stars share each strand's hour, so the busiest hours glow without going to white.
  const crowd = [new Float32Array(24), new Float32Array(24)];
  for (let i = 0; i < nData; i++) {
    if (i < d.nWarm) crowd[0][d.hour[i]]++;
    else if (d.alone[i] && facts.alone > 0) crowd[1][d.hour[i]]++;
  }
  const calm = (side: 0 | 1, hour: number) => Math.min(1, Math.sqrt(240 / Math.max(1, crowd[side][Math.floor(hour) % 24])));

  for (let i = 0; i < nData; i++) {
    const warm = i < d.nWarm;
    const reserved = reserve?.index === i;
    const alone = reserved || (!warm && !!d.alone[i] && facts.alone > 0);
    if (!warm && !alone) continue;
    const hour = reserved ? reserve!.hour + 0.5 : d.hour[i] + Math.min(d.r0[i], 0.999);
    const lane = reserved ? reserve!.lane : d.weekday[i];
    [U[i], V[i], W[i]] = geometry.star(hour, warm ? -1 : 1, lane, d.r1[i]);
    role[i] = warm ? WARM : ALONE;
    hourOf[i] = hour;
    [tint.r[i], tint.g[i], tint.b[i]] = warm ? mix(WARM_A, WARM_B, d.r2[i] * 0.7) : mix(COOL_A, COOL_B, 0.2 + 0.5 * d.r2[i]);
    size[i] = warm ? 4 + 2.8 * d.r3[i] ** 2 : 3.6 + 3 * d.r3[i] ** 2;
    alpha[i] = warm ? (0.74 + 0.26 * d.r2[i]) * calm(0, hour) : (1.15 + 0.35 * d.r2[i]) * calm(1, hour);
    if (reserved) {
      size[i] = Math.max(12, size[i]);
      alpha[i] = Math.max(1.1, alpha[i]);
    }
    const peak = warm ? facts.youPeak : facts.themPeak;
    flare[i] = peak >= 0 && Math.floor(hour) === peak ? 1 : 0;
    ice[i] = alone && hour < DAWN ? 1 : 0;
    delays[i] = 380 * geometry.order(hour) + 140 * d.r2[i];
  }

  // The frame, from the sky's own dust: the last two stay back, for the fuse and a reserve.
  const boost = sparseBoost(nData);
  const frame = geometry.scaffold(facts).slice(0, Math.max(0, n - 2 - nData));
  frame.forEach((part, k) => {
    const i = nData + k;
    role[i] = FRAME;
    [U[i], V[i], W[i]] = part.at;
    hourOf[i] = part.hour;
    size[i] = part.steady ? part.size / boost.size : part.size;
    alpha[i] = part.steady ? part.alpha / boost.alpha : part.alpha;
    if (part.rung !== undefined) rung[i] = part.rung;
    [tint.r[i], tint.g[i], tint.b[i]] = part.tone;
    ice[i] = part.hour < DAWN + 0.01 ? 1 : 0;
    delays[i] = 380 * geometry.order(part.hour % 24) + 60 * d.r1[i];
  });
  for (let i = nData + frame.length; i < n; i++) {
    role[i] = SKY;
    delays[i] = 200 * d.r0[i];
  }

  const from = makeBuf(n);
  const gold = facts.latest && d.lateIdx >= 0 ? geometry.latest(facts.latest.hour) : null;
  let maxDelay = 0;
  for (let i = 0; i < n; i++) maxDelay = Math.max(maxDelay, delays[i]);
  let reduced: boolean | undefined;

  return {
    reserve,
    fill(out: Buf, t: number, rm: boolean, focus: number, warmIn: number, coolIn: number, late: number, lateAge: number) {
      if (reduced !== rm) {
        origin.beat.fill(origin.ms, from, rm);
        reduced = rm;
      }
      if (t === 0) {
        copyPoints(out, from);
        return;
      }
      const pose = geometry.pose(t, rm, timing);
      const sway = rm ? 0 : t * 0.0024;
      const [far, near] = geometry.lit;
      for (let i = 0; i < n; i++) {
        const kind = role[i];
        if (kind === HIDDEN || kind === SKY) {
          out.x[i] = from.x[i];
          out.y[i] = from.y[i];
          out.s[i] = from.s[i];
          out.a[i] = kind === SKY ? from.a[i] * 0.4 : 0;
          out.r[i] = from.r[i];
          out.g[i] = from.g[i];
          out.b[i] = from.b[i];
          continue;
        }
        const [px, py, ps, pz] = project(pose, U[i], V[i], W[i]);
        out.x[i] = px;
        out.y[i] = py;
        const depthLit = lerp(far, near, clamp(0.5 - pz / (2 * geometry.depth), 0, 1));
        // In the overnight beat the night's own stars hold their light on the far side too.
        const lit = ice[i] ? Math.max(depthLit, 0.85 * focus) : depthLit;
        out.r[i] = tint.r[i];
        out.g[i] = tint.g[i];
        out.b[i] = tint.b[i];
        if (kind === FRAME) {
          const open = Number.isNaN(rung[i]) ? 1 : Math.abs(Math.sin(rung[i] + pose.roll)) ** 1.6;
          out.a[i] = alpha[i] * lit * open * (ice[i] ? lerp(1, 1.6, focus) : lerp(1, 0.5, focus));
          out.s[i] = size[i] * ps;
          if (ice[i] && focus > 0) tintTo(out, i, ICE, focus * 0.8);
          continue;
        }
        const twinkle = rm ? 1 : 0.93 + 0.07 * Math.cos(sway + d.r3[i] * 32);
        const accent = flare[i] * (kind === WARM ? warmIn : coolIn);
        const a = alpha[i] * (1 + 1.5 * accent * (1 - focus));
        const night = ice[i] ? Math.max(alpha[i] * 2.3, 1.12) : hourOf[i] >= DAWN ? Math.min(a, 0.12) : a * 0.4;
        out.a[i] = lerp(a, night, focus) * twinkle * lit;
        out.s[i] = size[i] * ps * (1 + 0.3 * accent * (1 - focus) + (ice[i] ? 0.3 * focus : 0));
        if (ice[i] && focus > 0) tintTo(out, i, ICE, focus * 0.85);
      }
      if (gold) {
        const i = d.lateIdx;
        if (late === 0) {
          out.a[i] *= 1 - ramp(lateAge, -160, 160, smooth);
        } else {
          // The gold star takes its minute on your strand, and the stars round it give way, so it sits in clear dark.
          const [x, y, s] = project(pose, ...gold);
          for (let j = 0; j < n; j++) {
            if (j === i) continue;
            const dx = out.x[j] - x;
            const dy = out.y[j] - y;
            if (Math.abs(dx) > CLEAR[1] || Math.abs(dy) > CLEAR[1]) continue;
            out.a[j] *= 1 - late * (1 - smooth(clamp((Math.hypot(dx, dy) - CLEAR[0]) / (CLEAR[1] - CLEAR[0]), 0, 1)));
          }
          const pulse = rm ? 1 : 1 + 0.13 * Math.cos((lateAge - 340) * 0.0055);
          out.x[i] = x;
          out.y[i] = y;
          [out.r[i], out.g[i], out.b[i]] = GOLD;
          out.a[i] = 2.55 * late;
          out.s[i] = 28 * s * pulse * lerp(0.84, 1, late);
        }
      }

      if (t >= maxDelay + TRAVEL_MS) return;
      for (let i = 0; i < n; i++) {
        const p = ramp(t, delays[i], TRAVEL_MS, smooth);
        if (p === 1) continue;
        const dx = out.x[i] - from.x[i];
        const dy = out.y[i] - from.y[i];
        const arc = rm ? 0 : 0.13 * Math.sin(Math.PI * p) * (0.55 + 0.45 * d.r1[i]);
        const position = rm ? Number(p >= 0.5) : p;
        out.x[i] = from.x[i] + position * dx - dy * arc;
        out.y[i] = from.y[i] + position * dy + dx * arc;
        out.s[i] = lerp(from.s[i], out.s[i], p);
        out.a[i] = rm ? (p < 0.5 ? from.a[i] * (1 - 2 * p) : out.a[i] * (2 * p - 1)) : lerp(from.a[i], out.a[i], p);
        out.r[i] = lerp(from.r[i], out.r[i], p);
        out.g[i] = lerp(from.g[i], out.g[i], p);
        out.b[i] = lerp(from.b[i], out.b[i], p);
      }
    },
  };
}

function tintTo(out: Buf, i: number, color: RGB, p: number) {
  out.r[i] = lerp(out.r[i], color[0], p);
  out.g[i] = lerp(out.g[i], color[1], p);
  out.b[i] = lerp(out.b[i], color[2], p);
}

/**
 * The allocator can leave no lone point before 06:00 when the overnight minutes are few: one lone point then takes the
 * recorded overnight hour, on a weekday thread that recorded work at that hour, so a night that ran always shows at
 * least one star, and on a day it ran.
 */
function reserveOvernight(d: Data, facts: Facts) {
  if (!facts.overnight) return;
  const grid = d.recap.agentWork.aloneByWeekdayHour;
  const hour = facts.them.indexOf(Math.max(...facts.them.slice(0, DAWN)));
  const recorded = hour >= 0 && hour < DAWN && facts.them[hour] > 0;
  const ran = (w: number) => recorded && grid?.[w]?.[hour] > 0;
  let alternate = -1;
  let matching = -1;
  for (let i = d.nWarm; i < d.nWarm + d.nCool; i++) {
    if (!d.alone[i]) continue;
    if (d.hour[i] < DAWN && (facts.them[d.hour[i]] > 0 || !recorded)) return;
    if (alternate < 0) alternate = i;
    if (matching < 0 && ran(d.weekday[i])) matching = i;
  }
  const index = matching >= 0 ? matching : alternate >= 0 ? alternate : d.n - 2;
  let lane = matching >= 0 ? d.weekday[matching] : 3;
  if (matching < 0 && recorded) for (let w = 0, most = 0; w < 7; w++) if ((grid?.[w]?.[hour] ?? 0) > most) [lane, most] = [w, grid[w][hour]];
  return { index, hour: recorded ? hour : 0, lane };
}

// ───────────────────────── type

function drawAxis(ctx: CanvasRenderingContext2D, shape: Shape, geometry: Helix, project: Project, pose: Pose, alpha: number, focus: number) {
  if (alpha <= 0.003) return;
  const size = shape === "wide" ? 30 : 34;
  for (const { hour, at } of geometry.labels()) {
    const [x, y] = project(pose, ...at);
    const night = hour === 0 || hour === DAWN;
    T.text(ctx, hour === 24 ? "24:00" : F.hhmm(hour, 0), x, y + size * 0.36, {
      size, weight: 500, align: "center", color: night && focus > 0.45 ? C_COOL : C_DIM,
      alpha: alpha * (night ? lerp(0.8, 1, focus) : 0.8 * (1 - focus)),
    });
  }
}

function drawPeaks(env: Env, wide: boolean, facts: Facts, t: number, starts: [number, number], alpha: number) {
  const { ctx, rm, stateFacts } = env;
  if (alpha <= 0.003) return;
  const shape = wide ? "wide" : "portrait";
  const paired = facts.themPeak >= 0;
  const title = facts.missing ? "When you work." : "When you work, and when they work.";
  const cx = Col.GEO[shape].cx;
  const y = wide ? Col.GEO.wide.heroBase : 449;
  Col.label(ctx, shape, title, wide ? y - 214 : 248, alpha * ramp(t, 160, rm ? 0 : 440, smooth));
  function peak(hour: number, label: string, pos: number, color: string, start: number) {
    if (hour < 0) return;
    const fade = alpha * ramp(t, start, rm ? 0 : 400, smooth);
    T.number(ctx, F.hhmm(hour, 0), pos, y, { size: wide ? 104 : 130, weight: 280, align: "center", color, alpha: fade, rise: 12 });
    line(ctx, label, pos, y + (wide ? 60 : 64), wide ? 34 : 40, wide ? 280 : 415, "center", C_INK, fade * 0.85);
  }
  const dx = wide ? 160 : 240;
  if (alpha > 0.05 && facts.youPeak >= 0) stateFacts?.("rhythm.busiestPromptHour");
  peak(facts.youPeak, "your busiest hour", paired ? cx - dx : cx, C_WARM, starts[0]);
  if (alpha > 0.05 && facts.themPeak >= 0) stateFacts?.("rhythm.busiestAloneHour");
  peak(facts.themPeak, "theirs, without you", cx + dx, C_COOL, starts[1]);
}

function drawOvernight({ ctx, rm, stateFacts }: Env, wide: boolean, facts: Facts, t: number, fade: number, late: number) {
  if (t < 0) return;
  const shape = wide ? "wide" : "portrait";
  const y = wide ? Col.GEO.wide.heroBase : 350;
  const { v } = hoursOf(facts.overnight);
  const { unit } = hoursOf(facts.overnight);
  const target = facts.overnight < 60 ? facts.overnight : Math.round(facts.overnight / 60);
  const progress = ramp(t, 0, rm ? 0 : COUNT_MS, (p) => p);
  const value = progress >= 1 ? v : F.int(Math.floor(target * progress));
  const alpha = fade * ramp(t, 0, rm ? 0 : 370, smooth);
  Col.hero(ctx, shape, value, v, wide ? 180 : 200, C_COOL, alpha, y, 270);
  if (facts.recordedOvernight) stateFacts?.(facts.overnight < 60 ? "agentWork.minutesAloneOvernight" : "agentWork.hoursAloneOvernight");
  const last = Col.label(ctx, shape, `${unit} ran overnight, without you.`, Col.labelY(shape, y), alpha);
  if (facts.latest) {
    stateFacts?.("rhythm.latestNight.time", "rhythm.latestNight.date");
    Col.support(ctx, shape, facts.latest.label, last, fade * late, C_WARM);
  }
}

function drawQuietNight({ ctx, stateFacts }: Env, wide: boolean, facts: Facts, alpha: number, late: number) {
  if (facts.latest) stateFacts?.("rhythm.latestNight.time", "rhythm.latestNight.date");
  const shape = wide ? "wide" : "portrait";
  const label = quietLine(facts);
  if (wide) {
    const last = Col.label(ctx, shape, label, Col.GEO.wide.heroBase + 60 + 96, alpha, C_COOL);
    if (facts.latest) Col.support(ctx, shape, facts.latest.label, last, late, C_WARM);
    return;
  }
  // In portrait the helix fills the middle: the latest night sits above it, near its gold star, and the line under
  // "24:00", clear of the note at the foot.
  Col.label(ctx, shape, label, quietLineY(facts), alpha, C_COOL);
  if (facts.latest) Col.support(ctx, shape, facts.latest.label, 592 - Col.GAP.portrait.labelSupport, late, C_WARM);
}

/** In portrait the quiet night's line sits under the helix, just above the foot's coverage. */
const quietLineY = (facts: Facts) => Math.min(1772, Col.footTop("portrait", null, facts.coverage) - 72);

/**
 * How much shorter the portrait helix runs, so "24:00" keeps clear of the words under it: on a quiet night a two-line
 * scene note above the quiet line, else the foot's coverage. Its label's baseline stands at 1709 at full length and
 * rises 2 for each unit taken off.
 */
const helixShort = (facts: Facts, quiet: boolean) => {
  const note = Col.STYLE.note;
  const below = quiet
    ? quietLineY(facts) - Col.STYLE.label.portrait - note.size * 0.6 - (Col.SCENE_NOTE.lines - 1) * note.size * note.lead
    : Col.footTop("portrait", null, facts.coverage);
  return Math.max(0, Math.ceil((1709 - (below - (quiet ? 66 : 44))) / 2));
};

/** The foot: the coverage line, and on the scene's last beat its note, kept above a quiet night's line in portrait. */
function drawCoverage(ctx: CanvasRenderingContext2D, wide: boolean, facts: Facts, fade: number, note: string | null | undefined, split: boolean) {
  Col.note(ctx, wide ? "wide" : "portrait", null, facts.coverage, fade, note ?? null, wide || split ? Infinity : quietLineY(facts) - Col.STYLE.label.portrait);
}

/**
 * The smarter mode's note: warm, in the column under the night's lines on the wide stage; on the portrait stage under
 * the helix when the night tipped forward, else between the peak hours and the helix, where the night's lines take the foot.
 */
function line(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, size: number, width: number, align: CanvasTextAlign, color: string, alpha: number) {
  if (!text || alpha <= 0.003) return;
  T.text(ctx, text, x, y, { size: T.fitSize(ctx, text, size, width), align, color, alpha });
}
