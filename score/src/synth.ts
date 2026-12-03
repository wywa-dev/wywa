import { cos, exp, exp2, log2, rng, SINE, sin, table, TABLE, TAU } from "./math.ts";

/**
 * Two stereo buses, the score's length: `a` for held sounds (pads, the fleet, the bed),
 * `b` for struck ones (bells, grains, plucks, the comet). Each goes to the reverb at its own level.
 */
export interface Bus {
  sr: number;
  len: number;
  aL: Float32Array;
  aR: Float32Array;
  bL: Float32Array;
  bR: Float32Array;
}

export function makeBus(sr: number, len: number): Bus {
  return { sr, len, aL: new Float32Array(len), aR: new Float32Array(len), bL: new Float32Array(len), bR: new Float32Array(len) };
}

export function read(t: Float32Array, phase: number): number {
  const p = (phase - Math.floor(phase)) * TABLE;
  const i = p | 0;
  const a = t[i];
  return a + (t[i + 1] - a) * (p - i);
}

/** Equal-power pan, -1 left to 1 right. */
export function panGains(pan: number): [number, number] {
  const a = ((pan < -1 ? -1 : pan > 1 ? 1 : pan) + 1) * 0.25;
  return [read(SINE, a + 0.25), read(SINE, a)];
}

/** The pad's waveform: a few harmonics, more of them when brighter. */
export function padWave(brightness: number): Float32Array {
  const w = [1, 0.6 * brightness, 0.24 * brightness, 0.08 * brightness];
  const raw = table((p) => {
    let s = 0;
    for (let h = 0; h < w.length; h++) s += w[h] * sin(TAU * (h + 1) * p);
    return s;
  });
  let peak = 0;
  for (let k = 0; k <= TABLE; k++) peak = Math.max(peak, Math.abs(raw[k]));
  for (let k = 0; k <= TABLE; k++) raw[k] /= peak;
  return raw;
}

const BLOCK = 32;

/** Envelope of a held note at sample i: a sine swell, then a squared release after t1. */
function held(i: number, sr: number, t0: number, t1: number, attack: number, release: number): number {
  const t = i / sr;
  const a = (t - t0) / attack;
  let env = a <= 0 ? 0 : a >= 1 ? 1 : read(SINE, a * 0.25);
  if (t > t1) {
    const q = 1 - (t - t1) / release;
    env *= q > 0 ? q * q : 0;
  }
  return env;
}

/**
 * A soft additive pad chord: each note three detuned copies spread across the field, with its own
 * slow tremolo; the notes share a slow swell and release. One pass over the samples for the whole chord.
 * Returns a function that renders up to a sample and says whether the chord is finished, so a long
 * chord can be rendered in slices; the samples do not depend on where the slices fall.
 */
export function chord(bus: Bus, W: Float32Array, seeds: number[], t0: number, t1: number, freqs: number[], gain: number, attack: number, release: number, width = 0.55): (to: number) => boolean {
  const { sr, aL, aR } = bus;
  const i0 = Math.max(0, Math.floor(t0 * sr));
  const i1 = Math.min(bus.len, Math.ceil((t1 + release) * sr));
  const n = freqs.length;
  if (i1 <= i0 || gain <= 0 || n === 0) return () => true;
  const inc = new Float64Array(3 * n);
  const ph = new Float64Array(3 * n);
  const trem = new Float64Array(n);
  const tp = new Float64Array(n);
  freqs.forEach((f, k) => {
    const r = rng(seeds[k]);
    inc[3 * k] = (f * 0.9971) / sr;
    inc[3 * k + 1] = f / sr;
    inc[3 * k + 2] = (f * 1.0031) / sr;
    ph[3 * k] = r();
    ph[3 * k + 1] = r();
    ph[3 * k + 2] = r();
    trem[k] = 0.07 + r() * 0.08;
    tp[k] = r();
  });
  const [gl0, gr0] = panGains(-width);
  const [gl1, gr1] = panGains(0);
  const [gl2, gr2] = panGains(width);
  const g = gain * 0.33;
  const envAt = (i: number, out: Float64Array) => {
    const base = g * held(i, sr, t0, t1, attack, release);
    for (let k = 0; k < n; k++) out[k] = base === 0 ? 0 : base * (1 + 0.12 * read(SINE, tp[k] + (trem[k] * i) / sr));
    return base;
  };
  let e0 = new Float64Array(n);
  let e1 = new Float64Array(n);
  const de = new Float64Array(n);
  let b0 = envAt(i0, e0);
  let b = i0;
  return (to: number) => {
    for (; b < i1 && b < to; b += BLOCK) {
      const e = Math.min(i1, b + BLOCK);
      const b1 = envAt(e, e1);
      const len = e - b;
      if (b0 === 0 && b1 === 0) {
        for (let k = 0; k < 3 * n; k++) {
          const p = ph[k] + inc[k] * len;
          ph[k] = p - Math.floor(p);
        }
      } else {
        for (let k = 0; k < n; k++) de[k] = (e1[k] - e0[k]) / len;
        for (let i = b; i < e; i++) {
          let l = 0;
          let r = 0;
          for (let k = 0; k < n; k++) {
            const o = 3 * k;
            let p = ph[o];
            let x = p * TABLE;
            let j = x | 0;
            const v0 = W[j] + (W[j + 1] - W[j]) * (x - j);
            p += inc[o];
            ph[o] = p >= 1 ? p - 1 : p;
            p = ph[o + 1];
            x = p * TABLE;
            j = x | 0;
            const v1 = W[j] + (W[j + 1] - W[j]) * (x - j);
            p += inc[o + 1];
            ph[o + 1] = p >= 1 ? p - 1 : p;
            p = ph[o + 2];
            x = p * TABLE;
            j = x | 0;
            const v2 = W[j] + (W[j + 1] - W[j]) * (x - j);
            p += inc[o + 2];
            ph[o + 2] = p >= 1 ? p - 1 : p;
            const env = e0[k] + de[k] * (i - b);
            l += (v0 * gl0 + v1 * gl1 + v2 * gl2) * env;
            r += (v0 * gr0 + v1 * gr1 + v2 * gr2) * env;
          }
          aL[i] += l;
          aR[i] += r;
        }
      }
      const swap = e0;
      e0 = e1;
      e1 = swap;
      b0 = b1;
    }
    return b >= i1;
  };
}

/** One agent's voice in the fleet: a single pad oscillator with its own detune and place. */
export function strand(bus: Bus, W: Float32Array, seed: number, t0: number, t1: number, f: number, gain: number, attack: number, release: number, pan: number) {
  const { sr, aL, aR } = bus;
  const i0 = Math.max(0, Math.floor(t0 * sr));
  const i1 = Math.min(bus.len, Math.ceil((t1 + release) * sr));
  if (i1 <= i0 || gain <= 0) return;
  const r = rng(seed);
  const inc = (f * (1 + (r() - 0.5) * 0.006)) / sr;
  let p = r();
  const trem = 0.05 + r() * 0.1;
  const tp = r();
  const [gl, gr] = panGains(pan);
  const at = (i: number) => gain * held(i, sr, t0, t1, attack, release) * (1 + 0.15 * read(SINE, tp + trem * (i / sr)));
  let e0 = at(i0);
  for (let b = i0; b < i1; b += BLOCK) {
    const e = Math.min(i1, b + BLOCK);
    const e1 = at(e);
    const n = e - b;
    if (e0 === 0 && e1 === 0) {
      p += inc * n;
      p -= Math.floor(p);
      e0 = e1;
      continue;
    }
    const de = (e1 - e0) / n;
    let env = e0;
    for (let i = b; i < e; i++) {
      const x = p * TABLE;
      const k = x | 0;
      const v = (W[k] + (W[k + 1] - W[k]) * (x - k)) * env;
      aL[i] += v * gl;
      aR[i] += v * gr;
      env += de;
      p += inc;
      if (p >= 1) p -= 1;
    }
    e0 = e1;
  }
}

export type BellKind = "warm" | "glass" | "between";

/**
 * FM bell. Warm is harmonic; glass is inharmonic and brighter; between sits halfway, for the uncertain voices.
 * The modulation dies away by twice the decay time, after which the bell is a plain decaying sine.
 */
export function bell(bus: Bus, brightness: number, t0: number, f: number, gain: number, pan: number, kind: BellKind, tau: number) {
  const { sr, bL, bR } = bus;
  const i0 = Math.max(0, Math.floor(t0 * sr));
  const n = Math.min(bus.len - i0, Math.floor(tau * 4 * sr));
  if (n <= 0 || gain <= 0) return;
  const ratio = kind === "warm" ? 2 : kind === "glass" ? 3.5 : 2.76;
  let idx = ((kind === "warm" ? 1.6 : kind === "glass" ? 0.9 : 1.2) * (0.5 + brightness)) / TAU;
  const decay = exp(-1 / (tau * sr));
  const idecay = exp(-1 / (0.35 * tau * sr));
  const att = Math.max(1, Math.round(0.006 * sr));
  const fadeFrom = Math.floor(tau * 4 * sr) - Math.round(0.03 * sr);
  const fade = Math.max(1, Math.floor(tau * 4 * sr) - fadeFrom);
  const fmEnd = Math.min(n, Math.floor(2 * tau * sr));
  const incC = f / sr;
  const incM = (f * ratio) / sr;
  const [gl, gr] = panGains(pan);
  const S = SINE;
  let pc = 0;
  let pm = 0;
  let env = gain;
  for (let k = 0; k < fmEnd; k++) {
    let x = pm * TABLE;
    let j = x | 0;
    let q = pc + idx * (S[j] + (S[j + 1] - S[j]) * (x - j));
    if (q < 0) q += 1;
    else if (q >= 1) q -= 1;
    x = q * TABLE;
    j = x | 0;
    const v = (k < att ? (k / att) * env : env) * (S[j] + (S[j + 1] - S[j]) * (x - j));
    bL[i0 + k] += v * gl;
    bR[i0 + k] += v * gr;
    env *= decay;
    idx *= idecay;
    pc += incC;
    if (pc >= 1) pc -= 1;
    pm += incM;
    if (pm >= 1) pm -= 1;
  }
  if (fmEnd >= n) return;
  const w = TAU * incC;
  const a1 = 2 * decay * cos(w);
  const a2 = decay * decay;
  let y1 = (env / decay) * sin(TAU * (pc - incC));
  let y2 = (env / (decay * decay)) * sin(TAU * (pc - 2 * incC));
  for (let k = fmEnd; k < n; k++) {
    const y = a1 * y1 - a2 * y2;
    y2 = y1;
    y1 = y;
    const v = k >= fadeFrom ? (y * (fadeFrom + fade - k)) / fade : y;
    bL[i0 + k] += v * gl;
    bR[i0 + k] += v * gr;
  }
}

/** A short Hann-windowed sine: one grain of the agents' texture. */
export function grain(bus: Bus, t0: number, f: number, dur: number, gain: number, pan: number) {
  const { sr, bL, bR } = bus;
  const i0 = Math.max(0, Math.floor(t0 * sr));
  const n = Math.min(bus.len - i0, Math.floor(dur * sr));
  if (n <= 1 || gain <= 0) return;
  const [gl, gr] = panGains(pan);
  const inc = f / sr;
  const winc = 1 / n;
  let p = 0;
  let w = 0.25;
  for (let k = 0; k < n; k++) {
    const v = gain * (0.5 - 0.5 * read(SINE, w)) * read(SINE, p);
    bL[i0 + k] += v * gl;
    bR[i0 + k] += v * gr;
    p += inc;
    if (p >= 1) p -= 1;
    w += winc;
  }
}

/** A soft pluck: a quick sine with a short tail. */
export function pluck(bus: Bus, t0: number, f: number, gain: number, pan: number) {
  const { sr, bL, bR } = bus;
  const i0 = Math.max(0, Math.floor(t0 * sr));
  const n = Math.min(bus.len - i0, Math.floor(0.7 * sr));
  if (n <= 0 || gain <= 0) return;
  const [gl, gr] = panGains(pan);
  const decay = exp(-1 / (0.09 * sr));
  const att = Math.max(1, Math.round(0.003 * sr));
  const inc1 = f / sr;
  const inc2 = (f * 2.01) / sr;
  let p1 = 0;
  let p2 = 0;
  let env = gain;
  for (let k = 0; k < n; k++) {
    const v = (k < att ? (k / att) * env : env) * (read(SINE, p1) + 0.25 * read(SINE, p2));
    bL[i0 + k] += v * gl;
    bR[i0 + k] += v * gr;
    env *= decay;
    p1 += inc1;
    if (p1 >= 1) p1 -= 1;
    p2 += inc2;
    if (p2 >= 1) p2 -= 1;
  }
}

/** A sustained tone gliding between two pitches, panning as it goes: the comet. Pitch and pan move per block. */
export function glide(bus: Bus, t0: number, t1: number, f0: number, f1: number, gain: number, tail: number) {
  const { sr, bL, bR } = bus;
  const i0 = Math.max(0, Math.floor(t0 * sr));
  const i1 = Math.min(bus.len, Math.floor((t1 + tail) * sr));
  if (i1 <= i0 || gain <= 0 || t1 <= t0) return;
  const span = log2(f1 / f0);
  let p = 0;
  for (let b = i0; b < i1; b += BLOCK) {
    const e = Math.min(i1, b + BLOCK);
    const t = b / sr;
    const x = (t - t0) / (t1 - t0);
    const u = x < 0 ? 0 : x > 1 ? 1 : x;
    const ease = 0.5 - 0.5 * read(SINE, u * 0.5 + 0.25);
    const inc = (f0 * exp2(span * ease)) / sr;
    const a = (t - t0) / 1.5;
    let env = a >= 1 ? 1 : read(SINE, a * 0.25);
    if (t > t1) {
      const q = 1 - (t - t1) / tail;
      env *= q > 0 ? q * q : 0;
    }
    const [gl, gr] = panGains(-0.4 + 0.9 * ease);
    const g = gain * env;
    for (let i = b; i < e; i++) {
      const v = g * (read(SINE, p) + 0.18 * read(SINE, 2 * p) + 0.06 * read(SINE, 3 * p));
      bL[i] += v * gl;
      bR[i] += v * gr;
      p += inc;
      if (p >= 1) p -= 1;
    }
  }
}

/** Filters and noise for the bed, carried from one slice to the next. */
export interface BedState {
  noise: number;
  lp: [number, number];
  hp: [number, number];
  hpIn: [number, number];
}

export function bedState(seed: number): BedState {
  return { noise: seed >>> 0 || 1, lp: [0, 0], hp: [0, 0], hpIn: [0, 0] };
}

export const BED_BLOCK = 128;

/** The drone's waveform at its lowest note: that note, its octave and the fifth above, in just intonation. */
export function droneWave(): Float32Array {
  return table((p) => (0.12 * sin(TAU * p) + 0.6 * sin(TAU * 2 * p + 0.6) + 0.4 * sin(TAU * 3 * p + 1.1)) / 1.12);
}

/**
 * The bed under everything, samples [from, to): a low drone with a slowly beating upper octave,
 * and air (noise through a band of one-pole filters), their levels given per block.
 */
export function bed(bus: Bus, st: BedState, from: number, to: number, low: number, D: Float32Array, drone: Float32Array, air: Float32Array) {
  const { sr, aL, aR } = bus;
  const lpA = 1 - exp((-TAU * 2400) / sr);
  const hpA = exp((-TAU * 280) / sr);
  const S = SINE;
  const inc0 = low / sr;
  const inc1 = (low * 4.006) / sr;
  let p0 = inc0 * from;
  let p1 = inc1 * from + 0.31;
  p0 -= Math.floor(p0);
  p1 -= Math.floor(p1);
  let [lp0, lp1] = st.lp;
  let [hp0, hp1] = st.hp;
  let [hi0, hi1] = st.hpIn;
  let x = st.noise;
  for (let b = from; b < to; ) {
    const blk = (b / BED_BLOCK) | 0;
    const e = Math.min(to, (blk + 1) * BED_BLOCK);
    const d = drone[blk] * 0.16 * (1 + 0.1 * read(S, (0.05 / sr) * b));
    const a = air[blk] * 0.05;
    for (let i = b; i < e; i++) {
      let y = p0 * TABLE;
      let j = y | 0;
      let s = D[j] + (D[j + 1] - D[j]) * (y - j);
      y = p1 * TABLE;
      j = y | 0;
      s += 0.12 * (S[j] + (S[j + 1] - S[j]) * (y - j));
      p0 += inc0;
      if (p0 >= 1) p0 -= 1;
      p1 += inc1;
      if (p1 >= 1) p1 -= 1;
      const v = d * s;
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      lp0 += ((x >>> 0) / 2147483648 - 1 - lp0) * lpA;
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      lp1 += ((x >>> 0) / 2147483648 - 1 - lp1) * lpA;
      hp0 = hpA * (hp0 + lp0 - hi0);
      hi0 = lp0;
      hp1 = hpA * (hp1 + lp1 - hi1);
      hi1 = lp1;
      aL[i] += v + a * hp0;
      aR[i] += v + a * hp1;
    }
    b = e;
  }
  st.noise = x;
  st.lp = [lp0, lp1];
  st.hp = [hp0, hp1];
  st.hpIn = [hi0, hi1];
}
