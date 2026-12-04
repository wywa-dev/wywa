import type { Facts } from "./facts.ts";
import { clamp, exp2, log2, rng, sin } from "./math.ts";
import type { BellKind } from "./synth.ts";

/** The key, mode and pace of one person's score. */
export interface Plan {
  /** MIDI note of the tonic, octave 3. */
  root: number;
  /** Semitones of the mode above the tonic. */
  scale: number[];
  bpm: number;
  beat: number;
  /** 0..1: upper harmonics on pads and the FM index on bells. Alone hours are brighter. */
  brightness: number;
  /** 0..1: reverb send. Overnight work adds space. */
  space: number;
  /** The name's three notes, as scale degrees, from the archetype. */
  motif: number[];
}

const LYDIAN = [0, 2, 4, 6, 7, 9, 11];
const IONIAN = [0, 2, 4, 5, 7, 9, 11];
const MIXOLYDIAN = [0, 2, 4, 5, 7, 9, 10];
const DORIAN = [0, 2, 3, 5, 7, 9, 10];
const AEOLIAN = [0, 2, 3, 5, 7, 8, 10];

const BY_ARCHETYPE: Record<string, { scale: number[]; bpm: number; motif: number[] }> = {
  foreman: { scale: LYDIAN, bpm: 0, motif: [0, 4, 7] },
  delegator: { scale: LYDIAN, bpm: 0, motif: [0, 2, 4] },
  "free-rein": { scale: IONIAN, bpm: -2, motif: [0, 4, 9] },
  polyglot: { scale: MIXOLYDIAN, bpm: 0, motif: [4, 2, 6] },
  marathoner: { scale: DORIAN, bpm: -6, motif: [0, 1, 2] },
  sprinter: { scale: IONIAN, bpm: 6, motif: [4, 7, 9] },
  "night-shift": { scale: AEOLIAN, bpm: -4, motif: [7, 4, 2] },
  hawk: { scale: DORIAN, bpm: 0, motif: [4, 5, 4] },
  "open-sky": { scale: LYDIAN, bpm: -4, motif: [0, 3, 7] },
};
const ROOTS = [48, 49, 50, 51, 52, 53];

export function plan(f: Facts): Plan {
  const a = BY_ARCHETYPE[f.archetype] ?? { scale: LYDIAN, bpm: 0, motif: [0, 4, 7] };
  const bpm = 52 + a.bpm + ((f.seed >>> 8) % 5) - 2;
  const alone = f.agentMinutes > 0 ? clamp(f.aloneMinutes / f.agentMinutes, 0, 1) : 0;
  const overnight = f.aloneMinutes > 0 ? clamp(f.overnightMinutes / f.aloneMinutes, 0, 1) : 0;
  return {
    root: ROOTS[f.seed % ROOTS.length],
    scale: a.scale,
    bpm,
    beat: 60 / bpm,
    brightness: 0.42 + 0.25 * alone,
    space: 0.5 + 0.2 * overnight,
    motif: a.motif,
  };
}

/** What a scene asks of the synths. Everything is queued, then rendered in order. */
export interface Out {
  pad(t0: number, t1: number, degrees: number[], gain: number, attack?: number, release?: number): void;
  strand(t0: number, t1: number, degree: number, gain: number, attack: number, release: number, pan: number): void;
  bell(t: number, degree: number, gain: number, pan: number, kind: BellKind, tau: number): void;
  grain(t: number, degree: number, dur: number, gain: number, pan: number): void;
  pluck(t: number, degree: number, gain: number, pan: number): void;
  glide(t0: number, t1: number, d0: number, d1: number, gain: number, tail: number): void;
}

export interface Scene {
  t0: number;
  t1: number;
  d: number;
  compact: boolean;
  r: () => number;
  f: Facts;
  p: Plan;
  o: Out;
}

/** Each scene's harmony and bed: chord as scale degrees from the tonic (7 is an octave), and pad, drone and air levels. */
export interface Palette {
  chord: number[];
  pad: number;
  drone: number;
  air: number;
  attack?: number;
  /** Swell over this share of the scene instead: the constellation's chord blooms on the name. */
  swell?: number;
}

const PALETTES: Record<string, Palette> = {
  sky: { chord: [-7, 0, 4, 8, 11], pad: 0.3, drone: 0.26, air: 0.28 },
  clock: { chord: [-4, 3, 7, 10, 12], pad: 0.34, drone: 0.26, air: 0.26 },
  out: { chord: [-2, 5, 9, 11, 14], pad: 0.3, drone: 0.3, air: 0.28 },
  trust: { chord: [-6, 1, 5, 9], pad: 0.22, drone: 0.22, air: 0.26 },
  fleet: { chord: [], pad: 0, drone: 0.32, air: 0.26 },
  year: { chord: [-5, 2, 6, 9, 13], pad: 0.28, drone: 0.26, air: 0.24 },
  built: { chord: [-3, 4, 7, 8, 12], pad: 0.3, drone: 0.28, air: 0.22 },
  constellation: { chord: [-7, 0, 2, 4, 7, 8, 9, 11, 14, 16], pad: 0.85, drone: 0.55, air: 0.3, swell: 0.48 },
  clipConstellation: { chord: [-7, 0, 2, 4, 7, 8, 9, 11, 14, 16], pad: 0.85, drone: 0.55, air: 0.3, swell: 0.3 },
  card: { chord: [-7, 0, 4, 9, 11], pad: 0.32, drone: 0.26, air: 0.2 },
  neutral: { chord: [-7, 0, 4], pad: 0.25, drone: 0.25, air: 0.22 },
};

type Behaviour = (s: Scene) => void;

/** Positions in 0..1 where evenly spaced quantiles of a per-day series fall. Uniform when the series is empty. */
function quantiles(series: number[], count: number): number[] {
  const total = series.reduce((a, b) => a + b, 0);
  if (!total || series.length < 2) return Array.from({ length: count }, (_, k) => (k + 0.5) / count);
  const out: number[] = [];
  let acc = 0;
  let day = 0;
  for (let k = 0; k < count; k++) {
    const want = ((k + 0.5) / count) * total;
    while (day < series.length - 1 && acc + series[day] < want) acc += series[day++];
    out.push(day / (series.length - 1));
  }
  return out;
}

/** Gain per event for a layer of `count` events: louder when sparse, never louder in sum when dense. */
const thin = (count: number, ref: number) => Math.sqrt(ref / Math.max(ref, count));

/** A day index drawn in proportion to a per-day series. */
function pick(series: number[], total: number, u: number): number {
  let want = u * total;
  for (let d = 0; d < series.length; d++) {
    want -= series[d];
    if (want < 0) return d;
  }
  return series.length - 1;
}

/**
 * The clip's sky, as shares of its beat: your prompts arrive, then the agents' hours, then the hours they worked alone
 * brighten.
 */
const clipSky: Behaviour = ({ t0, d, compact, r, f, o }) => {
  const warm = clamp(Math.round(log2(f.prompts + 1)), 3, compact ? 6 : 12);
  const steps = [0, 4, 2, 7, 4, 9, 8, 11, 7, 14, 9, 11];
  const wg = 0.042 * thin(warm, 4);
  quantiles(f.promptsByDay, warm).forEach((at, k) => o.bell(t0 + d * (0.17 + 0.24 * at) + r() * 0.08, 7 + steps[k % steps.length], wg, -0.75 + r() * 0.25, "warm", 2.4));

  const hours = f.agentMinutes / 60;
  const cool = hours <= 0 ? 0 : clamp(Math.round(5 * Math.sqrt(hours)), 8, compact ? 60 : 160);
  const cg = thin(cool, 40);
  const mins = f.workByDay.map((w) => w.minutes);
  const total = mins.reduce((a, b) => a + b, 0);
  const days = Math.max(1, mins.length - 1);
  for (let k = 0; k < cool; k++) {
    const u = r();
    const day = total > 0 ? pick(mins, total, u) : Math.floor(u * mins.length);
    const x = total > 0 ? day / days : u;
    const w = f.workByDay[day];
    o.grain(t0 + d * (0.43 + 0.28 * x) + (r() - 0.5) * 0.3, 14 + Math.floor(r() * 8), 0.05 + r() * 0.1, 0.008 * cg, 0.4 + r() * 0.5);
    if (w && w.minutes > 0 && r() < (0.7 * w.alone) / w.minutes) o.grain(t0 + d * (0.74 + 0.22 * x) + (r() - 0.5) * 0.3, 21 + Math.floor(r() * 8), 0.06 + r() * 0.1, 0.012 * cg, r() * 1.6 - 0.8);
  }
  o.bell(t0 + 0.73 * d, 7, 0.04, 0, "warm", 3);
};

/** Chord tones stacked upward for the fleet's voices: root, third and fifth in every octave, ninths above the first. */
const STACK = (() => {
  const s: number[] = [];
  for (let dg = -7; dg <= 35; dg++) {
    const m = ((dg % 7) + 7) % 7;
    if (m === 0 || m === 2 || m === 4 || (dg >= 7 && m === 1)) s.push(dg);
  }
  const order = [7, 0, 11, 9, 14, -7, 16, 4, 18, 15, 21, 23];
  return [...order, ...s.filter((x) => !order.includes(x))];
})();

/** The clip's fleet: the peak's voices enter as their sessions started, then the moons and the deepest chain. */
const clipFleet: Behaviour = ({ t0, t1, d, compact, r, f, o }) => {
  const root = 3;
  if (f.peak < 2) {
    o.pad(t0 - 0.4, t1 - 0.2, [-4, 3, 7, 10], 0.012);
    const count = clamp(f.peakDaySessions, 1, 6);
    const len = (0.8 * d) / count;
    for (let k = 0; k < count; k++) {
      const s = t0 + 0.4 + k * len;
      o.strand(s, s + len * 0.8, root + [7, 9, 11, 14, 11, 9][k], 0.07, 0.5, 0.9, 0);
    }
    return;
  }
  const voices = Math.min(f.peak, compact ? 24 : 40);
  const enter = (compact ? 0.32 : 0.45) * d;
  const starts = f.atPeak;
  const first = starts.length ? starts[0] : 0;
  const spread = starts.length > 1 ? starts[starts.length - 1] - first : 0;
  for (let k = 0; k < voices; k++) {
    const x = k < starts.length && spread > 0 ? (starts[k] - first) / spread : k / Math.max(1, voices - 1);
    const at = t0 + 0.4 + x * enter;
    const g = (0.06 / Math.sqrt(Math.max(voices, 4))) * (1 - (0.35 * k) / voices);
    o.strand(at, t1 + 0.2, root + STACK[k % STACK.length], g, compact ? 1 : 1.8, 2.4, (k % 2 ? 1 : -1) * (0.15 + (0.7 * k) / voices));
  }
  const moons = Math.min(f.moons, compact ? 30 : 80);
  const orbit = r() * 6.283;
  const mg = 0.01 * thin(moons, 16);
  for (let k = 0; k < moons; k++) {
    const t = t0 + 0.52 * d + r() * 0.43 * d;
    o.grain(t, 21 + Math.floor(r() * 7), 0.18, mg, 0.8 * sin(orbit + t * 1.3));
  }
  const chain = Math.min(6, f.deepest - 1);
  for (let j = 0; j < chain; j++) o.bell(t0 + 0.62 * d + j * (compact ? 0.25 : 0.42), 14 - 2 * j, 0.04, 0.35, "warm", 2.5);
};

/** The clip's constellation: a bell for each star as the mark joins, then the name's motif. */
const clipConstellation: Behaviour = ({ t0, d, compact, f, p, o }) => {
  const stars = clamp(f.bodies, 6, compact ? 10 : 16);
  const steps = [0, 2, 4, 7, 8, 9, 11, 14, 15, 16, 18, 21];
  const sg = 0.034 * thin(stars, 8);
  for (let k = 0; k < stars; k++) {
    const x = k / stars;
    o.bell(t0 + d * (0.04 + 0.31 * x), 7 + steps[k % steps.length] - (k >= steps.length ? 5 : 0), sg, -0.7 + 1.4 * x, "warm", 2.6);
  }
  const at = t0 + 0.38 * d;
  p.motif.forEach((m, k) => o.bell(at + k * (p.beat / 2), 14 + m, 0.045, -0.2 + 0.2 * k, k % 2 ? "glass" : "warm", 3));
};

const clipCard: Behaviour = ({ t0, d, o }) => {
  o.bell(t0 + 0.15 * d, 11, 0.045, 0.2, "warm", 3);
  o.bell(t0 + 0.35 * d, 9, 0.04, -0.1, "warm", 4);
};

/**
 * The story's scenes follow their locked beats (story/src/scenes/): each behaviour lays its scene's beats out in seconds by
 * the scene's own rules, then fits them to the cue it is given, so a cue a little longer or shorter keeps every sound on
 * its moment. Each scene's one bloom also swells the top of its chord.
 */
function fit(t0: number, d: number, total: number) {
  const k = total > 0 ? d / total : 1;
  return (s: number) => t0 + s * k;
}

/** A swell of the scene's chord, its top three tones, round the scene's bloom at `at`. */
function bloom(o: Out, scene: string, at: number, gain = 0.014) {
  swell(o, PALETTES[scene].chord.slice(-3), at, gain);
}
function swell(o: Out, degrees: number[], at: number, gain = 0.014) {
  if (degrees.length) o.pad(at - 0.7, at + 1.8, degrees, gain, 0.6, 1.6);
}
/** The fleet has no pad of its own; its bloom swells the root, fifth and ninth its voices stand on. */
const FLEET_SWELL = [3, 10, 14];

/**
 * Your sky: the title, the warm fuse round the year as the prompts count (1.5 s), the cool launch (0.75 s) as the
 * agents' hours count, then lights-out on the hours without you, the bloom a second into it. With no time alone the
 * bloom lands on the launch; with no agent records, on the prompt count.
 */
const sky: Behaviour = ({ t0, d, r, f, o }) => {
  const missing = f.agentMinutes <= 0;
  const alone = !missing && f.aloneMinutes > 0;
  const spark = 1.4;
  const launch = spark + (missing ? 3.6 : 2.8);
  const dark = launch + (alone ? 2.5 : 3.4);
  const at = fit(t0, d, missing ? launch : alone ? dark + 3.2 : dark);
  o.bell(at(0.15), 7, 0.026, 0, "warm", 2.6);

  const warm = clamp(Math.round(log2(f.prompts + 1)), 3, 12);
  const steps = [0, 4, 2, 7, 4, 9, 8, 11, 7, 14, 9, 11];
  const wg = 0.042 * thin(warm, 4);
  quantiles(f.promptsByDay, warm).forEach((x, k) => o.bell(at(spark + 1.5 * x) + r() * 0.05, 7 + steps[k % steps.length], wg, -0.75 + 1.5 * x, "warm", 2.4));
  if (missing) {
    o.bell(at(spark + 1.55), 7, 0.045, 0, "warm", 3);
    bloom(o, "sky", at(spark + 1.55));
    return;
  }

  const hours = f.agentMinutes / 60;
  const cool = clamp(Math.round(5 * Math.sqrt(hours)), 8, 160);
  const cg = thin(cool, 40);
  const mins = f.workByDay.map((w) => w.minutes);
  const total = mins.reduce((a, b) => a + b, 0);
  const days = Math.max(1, mins.length - 1);
  for (let k = 0; k < cool; k++) {
    const u = r();
    const day = total > 0 ? pick(mins, total, u) : Math.floor(u * mins.length);
    const x = total > 0 ? day / days : u;
    const w = f.workByDay[day];
    o.grain(at(launch + 0.75 * x + 0.25 * r()), 14 + Math.floor(r() * 8), 0.05 + r() * 0.1, 0.008 * cg, 0.4 + r() * 0.5);
    if (alone && w && w.minutes > 0 && r() < (0.7 * w.alone) / w.minutes) o.grain(at(dark + 0.12 + 0.88 * x) + (r() - 0.5) * 0.1, 21 + Math.floor(r() * 8), 0.06 + r() * 0.1, 0.012 * cg, r() * 1.6 - 0.8);
  }
  const peak = (alone ? dark : launch) + 1;
  o.bell(at(peak), 7, 0.045, 0, "warm", 3);
  bloom(o, "sky", at(peak));
};

/**
 * Your clock: the helix winds in and each weekday's busiest hours ring as their threads light; with overnight work it
 * tips forward at 3.8 s, the overnight hours count up to the bloom and the latest night's gold star sounds.
 */
const clock: Behaviour = ({ t0, d, f, p, o }) => {
  const split = f.overnightMinutes > 0;
  const at = fit(t0, d, split ? 7.6 : 4.8);
  const steps = [10, 12, 14, 15, 17, 19, 21];
  const maxP = Math.max(1, ...f.weekdayPrompts);
  const maxA = Math.max(1, ...f.weekdayAlone);
  for (let w = 0; w < 7; w++) {
    const s = 0.74 + (w / 7) * 2.4;
    if (f.weekdayPrompts[w] > 0) o.bell(at(s), steps[w], 0.014 + 0.024 * Math.sqrt(f.weekdayPrompts[w] / maxP), -0.7 + w * 0.2, "warm", 2);
    if (f.weekdayAlone[w] > 0) o.bell(at(s + 0.2), steps[w] + 7, 0.01 + 0.016 * Math.sqrt(f.weekdayAlone[w] / maxA), 0.7 - w * 0.2, "glass", 1.8);
  }
  const latest = split ? 3.8 + 0.87 : 2.29;
  if (f.latestNightHour !== null) o.bell(at(latest), 4 - Math.min(4, f.latestNightHour) + 7, 0.04, 0, "glass", 3.2 * (p.beat / 1.1));
  if (!split) {
    bloom(o, "clock", at(f.latestNightHour !== null ? latest + 0.34 : 1.32));
    return;
  }
  const hours = f.overnightMinutes / 60;
  const share = f.aloneMinutes > 0 ? f.overnightMinutes / f.aloneMinutes : 0;
  const night = clamp(Math.round(1.5 * log2(1 + hours)), 1, 8);
  const nights = [0, 2, 4, 1, 3, 5, 2, 4];
  for (let k = 0; k < night; k++) o.bell(at(3.8 + (k / night) * 0.95), 7 + nights[k], 0.024 + 0.02 * share, -0.6 + (1.2 * k) / Math.max(1, night - 1), "glass", 2.6);
  bloom(o, "clock", at(3.8 + 0.95));
};

const KIND_STEP: Record<string, number> = { read: 0, search: 1, web: 2, other: 3, edit: 4, shell: 5, agent: 7 };

/** While you were away: your prompt ignites, the run spirals out from 1.45 s, rising as it cools, and lands at 5.15 s, the bloom. */
const out: Behaviour = ({ t0, d, f, o }) => {
  const at = fit(t0, d, 7.7);
  o.bell(at(0.62), 7, 0.03, 0, "warm", 2.2);
  if (f.longestRunMinutes <= 0) return;
  const rise = clamp(3 + Math.round(2.2 * log2(1 + f.longestRunMinutes / 20)), 3, 11);
  const [g0, g1] = [at(1.45), at(5.15)];
  o.glide(g0, g1, -3, -3 + rise, 0.05, 2.4);
  const kinds = f.toolKinds;
  const count = Math.min(14, kinds.length);
  for (let k = 0; k < count; k++) {
    const x = (k + 0.5) / count;
    o.grain(g0 + x * (g1 - g0), 11 + (KIND_STEP[kinds[Math.floor((k * kinds.length) / count)]] ?? 3) + Math.floor(rise * x), 0.12, 0.008, -0.4 + 0.9 * x);
  }
  o.bell(at(5.24), 7 + rise, 0.032, 0.2, "glass", 2.6);
  bloom(o, "out", at(5.24));
};

/**
 * The fleet: the lanes' front sweeps the busiest day from 0.95 s to its busiest minute at 3.3 s, each voice entering as
 * its session started; with moons the wall folds into a star system at 5.2 s and the deepest chain lights hop by hop
 * from 7 s, the bloom on its last hop. A single lane plays one at a time.
 */
const fleet: Behaviour = ({ t0, t1, d, r, f, o }) => {
  const moons = f.moons > 0;
  const at = fit(t0, d, moons ? 10.6 : 5.2);
  const root = 3;
  if (f.peak < 2) {
    o.pad(t0 - 0.4, t1 - 0.2, [-4, 3, 7, 10], 0.012);
    const count = clamp(f.peakDaySessions, 1, 6);
    const len = 2.35 / count;
    for (let k = 0; k < count; k++) {
      const s = 0.95 + k * len;
      o.strand(at(s), at(s + len * 0.8), root + [7, 9, 11, 14, 11, 9][k], 0.07, 0.5, 0.9, 0);
    }
  } else {
    const voices = Math.min(f.peak, 40);
    const starts = f.atPeak;
    const first = starts.length ? starts[0] : 0;
    const spread = starts.length > 1 ? starts[starts.length - 1] - first : 0;
    for (let k = 0; k < voices; k++) {
      const x = k < starts.length && spread > 0 ? (starts[k] - first) / spread : k / Math.max(1, voices - 1);
      const g = (0.06 / Math.sqrt(Math.max(voices, 4))) * (1 - (0.35 * k) / voices);
      o.strand(at(0.95 + 2.35 * x), t1 + 0.2, root + STACK[k % STACK.length], g, 1.8, 2.4, (k % 2 ? 1 : -1) * (0.15 + (0.7 * k) / voices));
    }
  }
  o.bell(at(3.3), 14, 0.03, 0, "glass", 2.4);
  if (!moons) {
    swell(o, FLEET_SWELL, at(3.39));
    return;
  }
  const count = Math.min(f.moons, 80);
  const orbit = r() * 6.283;
  const mg = 0.01 * thin(count, 16);
  for (let k = 0; k < count; k++) {
    const t = at(5.2 + 1.15 + r() * 3.6);
    o.grain(t, 21 + Math.floor(r() * 7), 0.18, mg, 0.8 * sin(orbit + t * 1.3));
  }
  // The peak day's deepest chain lights hop by hop, as the story's fleet times it, and blooms on its last hop.
  const hops = Math.max(1, f.dayChain);
  const step = clamp(1.9 / hops, 0.15, 0.42);
  for (let j = 0; j < Math.min(6, hops); j++) o.bell(at(5.2 + 1.75 + (hops - Math.min(6, hops) + j + 1) * step), 14 - 2 * j, 0.04, 0.35, "warm", 2.5);
  swell(o, FLEET_SWELL, at(5.2 + 1.75 + hops * step + 0.09));
};

/**
 * How your year changed: from 1.3 s one tower a month rises, its crown ringing as it lands, higher the more agent hours
 * it had for each hour the person was there; the bloom on the last crown, then a glass bell for each model generation.
 */
const year: Behaviour = ({ t0, d, r, f, p, o }) => {
  const months = f.yearRatios;
  if (!months.length) {
    o.bell(t0 + 0.3 * d, 9, 0.035, 0, "warm", 3);
    return;
  }
  const n = Math.max(months.length, f.yearMonths);
  const step = n > 1 ? clamp(3.3 / (n - 1), 0.15, 0.72) : 0;
  const grow = clamp(step * 2.2, 0.6, 0.9);
  const crest = 1.3 + (n - 1) * step + grow;
  const at = fit(t0, d, crest + 2.7);
  const top = Math.max(...months);
  const g = 0.04 * thin(months.length, 6);
  months.forEach((v, k) => {
    const x = months.length > 1 ? k / (months.length - 1) : 0.5;
    o.bell(at(1.3 + x * (n - 1) * step + grow) + r() * 0.03, 7 + Math.round((7 * log2(1 + v)) / log2(1 + Math.max(top, 1e-6))), g, -0.7 + 1.4 * x, "warm", 2.2);
  });
  bloom(o, "year", at(crest + 0.09));
  const gap = Math.min(p.beat / 2, 1.6 / Math.max(1, f.generations));
  for (let k = 0; k < f.generations; k++) o.bell(at(crest + 0.35) + k * gap, 16 + (k % 3), 0.026, -0.4 + 0.16 * k, "glass", 2);
};

/**
 * Trust: from 1.8 s a front runs down the rift and each day you stepped in strikes, a pluck per strike, the bloom on the
 * last; with no interruptions a calm crest of glass runs along the thread from 1.7 s.
 */
const trust: Behaviour = ({ t0, d, r, f, p, o }) => {
  if (f.interruptions <= 0) {
    const at = fit(t0, d, 1.7 + 2.1 + 0.1 + 2.0);
    o.bell(at(1.7), 14, 0.035, -0.3, "glass", 4);
    o.bell(at(1.7) + p.beat, 18, 0.03, 0.3, "glass", 4);
    bloom(o, "trust", at(3.9), 0.012);
    return;
  }
  const days = f.trustByDay.filter((x) => x > 0).length;
  const sweep = days > 1 ? clamp(1.5 + 0.022 * f.interruptions, 2, 3.2) : 0;
  const end = 1.8 + (days > 1 ? sweep : 0.35) + Math.min(0.26, 0.022 * f.interruptions);
  const at = fit(t0, d, end + 0.14 + 2.3);
  const count = clamp(Math.round(1.6 * Math.sqrt(f.interruptions)), 3, 12);
  const g = thin(count, 6);
  quantiles(f.trustByDay, count).forEach((x) => o.pluck(at(1.8 + (days > 1 ? sweep * x : 0.35)) + r() * 0.04, 7 + Math.floor(r() * 3), 0.05 * g, -0.8 + 1.6 * x));
  bloom(o, "trust", at(end + 0.14));
};

/**
 * What it built: the worlds ignite one by one from about 1.45 s, the biggest last, with the bloom when ship does not
 * follow; then the step ziggurat, each counter's layer from 1.05 s, 0.3 s apart, counting up for 1.25 s: commits as
 * grains, pull requests as glass, test runs as plucks, and the bloom on its summit.
 */
const built: Behaviour = ({ t0, d, r, f, o }) => {
  const counters = [f.commits, f.pullRequests, f.testRuns, f.filesEdited].filter((v) => v > 0).length;
  const ship = f.agentMinutes > 0 && counters >= 2;
  const shipMs = ship ? Math.max(4.7, 1.05 + 0.3 * (counters - 1) + 1.25 + 1.75) : 0;
  const bodies = f.projectSessions.slice(0, 5);
  const projMs = bodies.length ? Math.max(d - shipMs, 0) : 0;
  const k = d > 0 && projMs + shipMs > 0 ? d / (projMs + shipMs) : 1;
  const at = (s: number) => t0 + s * k;
  const steps = [0, 4, 7, 2, 9];
  const all = bodies.reduce((a, b) => a + b, 0);
  const W = bodies.length;
  // The other projects light as a belt of moons first; the worlds wait for it (story/src/scenes/built.ts, projTiming).
  const Q = Math.min(Math.max(0, f.projects - W), 240);
  const belt = Q > 1 ? clamp(0.38 + 0.007 * Q, 0.52, 0.9) : Q ? 0.24 : 0;
  const first = Math.max(1.45, Q > 0 ? 1.15 + belt + 0.2 : 0);
  const step = W > 1 ? clamp(1.3 / (W - 1), 0.28, 0.4) : 0;
  const last = first + (W - 1) * step;
  bodies
    .slice()
    .reverse()
    .forEach((s, j) => o.bell(at(first + j * step), steps[W - 1 - j], 0.03 + 0.035 * Math.sqrt(all ? s / all : 0), -0.5 + 0.25 * j, "warm", 3));
  if (!ship) {
    if (!W) o.bell(at(0.4), 7, 0.045, 0, "warm", 3);
    else bloom(o, "built", at(last + 0.06));
    return;
  }
  const s0 = projMs;
  const lock = 1.05 + 0.3 * (counters - 1) + 1.25;
  /** Each counter's layer, counting only those above 0 in the ziggurat's order, by name, so equal counts keep their own. */
  const shown = (["commits", "pullRequests", "testRuns", "filesEdited"] as const).filter((k) => f[k] > 0);
  const layer = (k: (typeof shown)[number]) => shown.indexOf(k);
  const commits = clamp(Math.round(2.5 * log2(1 + f.commits)), 0, 30);
  const kg = 0.009 * thin(commits, 8);
  const c0 = s0 + 1.05 + 0.3 * Math.max(0, layer("commits"));
  for (let j = 0; j < commits; j++) o.grain(at(c0 + r() * 1.25), 14 + Math.floor(r() * 8), 0.08 + r() * 0.06, kg, r() * 1.6 - 0.8);
  const prs = clamp(Math.round(log2(1 + f.pullRequests) / 2), 0, 4);
  const p0 = s0 + 1.05 + 0.3 * Math.max(0, layer("pullRequests"));
  for (let j = 0; j < prs; j++) o.bell(at(p0 + (j * 1.25) / Math.max(1, prs)), 11 + 2 * j, 0.028, 0.4 - 0.15 * j, "glass", 1.8);
  const tests = clamp(Math.round(log2(1 + f.testRuns) / 2.5), 0, 5);
  const q0 = s0 + 1.05 + 0.3 * Math.max(0, layer("testRuns"));
  for (let j = 0; j < tests; j++) o.pluck(at(q0 + (j * 1.25) / Math.max(1, tests)), 4 + (j % 3), 0.022, -0.3 + 0.08 * j);
  o.bell(at(s0 + lock + 0.04), 14, 0.032, 0, "glass", 2.6);
  bloom(o, "built", at(s0 + lock + 0.04));
};

/**
 * Your constellation: your star lights at 0.9 s and the threads weave out hop by hop from 1.15 s, a bell for each star
 * as it lifts off the plate; on the name, at 4.6 s, the bloom and the name's motif.
 */
const constellation: Behaviour = ({ t0, d, f, p, o }) => {
  const at = fit(t0, d, 9.6);
  const stars = clamp(f.bodies, 6, 16);
  const steps = [0, 2, 4, 7, 8, 9, 11, 14, 15, 16, 18, 21];
  const sg = 0.034 * thin(stars, 8);
  o.bell(at(0.89), 7, 0.04, 0, "warm", 3);
  for (let k = 1; k < stars; k++) {
    const x = k / stars;
    o.bell(at(1.15 + 1.45 * x), 7 + steps[k % steps.length] - (k >= steps.length ? 5 : 0), sg, -0.7 + 1.4 * x, "warm", 2.6);
  }
  const name = at(4.6);
  p.motif.forEach((m, k) => o.bell(name + k * (p.beat / 2), 14 + m, 0.045, -0.2 + 0.2 * k, k % 2 ? "glass" : "warm", 3));
};

/** The card: the mark glides in, the ray runs from your star down every thread on the bloom (2.1 s), and echoes at 4.35 s. */
const card: Behaviour = ({ t0, d, p, o }) => {
  const at = fit(t0, d, 6);
  o.bell(at(0.95), 11, 0.04, 0.2, "warm", 3);
  o.bell(at(2.1), 9, 0.045, -0.1, "warm", 4);
  o.bell(at(2.1) + p.beat / 2, 14, 0.03, 0.15, "glass", 3);
  bloom(o, "card", at(2.1), 0.012);
  o.bell(at(4.35), 14, 0.018, 0.15, "glass", 3);
};

const BEHAVIOURS: Record<string, { act?: Behaviour; palette: Palette; compact?: boolean }> = {
  sky: { act: sky, palette: PALETTES.sky },
  clock: { act: clock, palette: PALETTES.clock },
  out: { act: out, palette: PALETTES.out },
  trust: { act: trust, palette: PALETTES.trust },
  fleet: { act: fleet, palette: PALETTES.fleet },
  year: { act: year, palette: PALETTES.year },
  built: { act: built, palette: PALETTES.built },
  constellation: { act: constellation, palette: PALETTES.constellation },
  card: { act: card, palette: PALETTES.card },
  "clip-sky": { act: clipSky, palette: PALETTES.sky, compact: true },
  "clip-fleet": { act: clipFleet, palette: PALETTES.fleet, compact: true },
  "clip-constellation": { act: clipConstellation, palette: PALETTES.clipConstellation, compact: true },
  "clip-end": { act: clipCard, palette: PALETTES.card, compact: true },
};

export function behaviour(scene: string): { act?: Behaviour; palette: Palette; compact: boolean } {
  const b = BEHAVIOURS[scene];
  return b ? { act: b.act, palette: b.palette, compact: !!b.compact } : { palette: PALETTES.neutral, compact: false };
}

export function sceneRng(seed: number, index: number, scene: string): () => number {
  let h = seed ^ Math.imul(index + 1, 0x9e3779b1);
  for (let i = 0; i < scene.length; i++) h = Math.imul(h ^ scene.charCodeAt(i), 0x01000193);
  return rng(h >>> 0);
}

/** Frequency of a scale degree in a plan; 7 degrees make an octave. */
export function degreeHz(p: Plan, degree: number): number {
  const k = p.scale.length;
  const semis = p.scale[((degree % k) + k) % k] + 12 * Math.floor(degree / k);
  return 440 * exp2((p.root + semis - 69) / 12);
}
