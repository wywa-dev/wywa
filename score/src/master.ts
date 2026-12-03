import { cos, log2, sin } from "./math.ts";

/**
 * Loudness to ITU-R BS.1770-4 / EBU R128, true peak by 4x oversampling, and a
 * look-ahead limiter, all in plain arithmetic so the result is the same everywhere.
 */

export const TARGET_LUFS = -16;
/** Mean square, K-weighted and summed over channels, of a -16 LUFS signal: 10^((-16 + 0.691) / 10). */
const TARGET_MS = 0.02945099689996018;
/** -70 LUFS as mean square: the absolute gate. */
const ABS_GATE_MS = 1.1724653045822981e-7;
/** The limiter's ceiling, -1.3 dBTP, which leaves room for other meters' interpolators under -1 dBTP. */
export const CEILING = 0.8609937521846006;

export const lufs = (ms: number) => (ms > 0 ? -0.691 + (10 * log2(ms)) / 3.321928094887362 : -Infinity);
export const dbfs = (x: number) => (x > 0 ? (20 * log2(x)) / 3.321928094887362 : -Infinity);

interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/** The two K-weighting stages for any sample rate, as libebur128 derives them. */
function kWeighting(sr: number): [Biquad, Biquad] {
  const tan = (x: number) => sin(x) / cos(x);
  let K = tan((Math.PI * 1681.974450955533) / sr);
  const Q1 = 0.7071752369554196;
  const Vh = 1.5848647011308556;
  const Vb = 1.2587209302325617;
  let a0 = 1 + K / Q1 + K * K;
  const shelf = {
    b0: (Vh + (Vb * K) / Q1 + K * K) / a0,
    b1: (2 * (K * K - Vh)) / a0,
    b2: (Vh - (Vb * K) / Q1 + K * K) / a0,
    a1: (2 * (K * K - 1)) / a0,
    a2: (1 - K / Q1 + K * K) / a0,
  };
  K = tan((Math.PI * 38.13547087602444) / sr);
  const Q2 = 0.5003270373238773;
  a0 = 1 + K / Q2 + K * K;
  const high = { b0: 1, b1: -2, b2: 1, a1: (2 * (K * K - 1)) / a0, a2: (1 - K / Q2 + K * K) / a0 };
  return [shelf, high];
}

/**
 * Streams samples in, keeps K-weighted energy per 100 ms, and gates at the end.
 * `push` takes a slice with an optional per-sample gain curve and a fixed gain.
 */
export class Meter {
  readonly hop: number;
  private k: [Biquad, Biquad];
  private z = new Float64Array(8);
  private acc = 0;
  private filled = 0;
  readonly energy: number[] = [];

  readonly sr: number;

  constructor(sr: number) {
    this.sr = sr;
    this.hop = Math.round(sr / 10);
    this.k = kWeighting(sr);
  }

  push(L: Float32Array, R: Float32Array, from: number, to: number, gain = 1, curve?: Float32Array) {
    const [s, h] = this.k;
    const z = this.z;
    let l0 = z[0];
    let l1 = z[1];
    let l2 = z[2];
    let l3 = z[3];
    let r0 = z[4];
    let r1 = z[5];
    let r2 = z[6];
    let r3 = z[7];
    let acc = this.acc;
    let filled = this.filled;
    const hop = this.hop;
    for (let i = from; i < to; i++) {
      const g = curve ? gain * curve[i] : gain;
      let x = L[i] * g;
      let y1 = s.b0 * x + l0;
      l0 = s.b1 * x - s.a1 * y1 + l1;
      l1 = s.b2 * x - s.a2 * y1;
      let y2 = h.b0 * y1 + l2;
      l2 = h.b1 * y1 - h.a1 * y2 + l3;
      l3 = h.b2 * y1 - h.a2 * y2;
      acc += y2 * y2;
      x = R[i] * g;
      y1 = s.b0 * x + r0;
      r0 = s.b1 * x - s.a1 * y1 + r1;
      r1 = s.b2 * x - s.a2 * y1;
      y2 = h.b0 * y1 + r2;
      r2 = h.b1 * y1 - h.a1 * y2 + r3;
      r3 = h.b2 * y1 - h.a2 * y2;
      acc += y2 * y2;
      if (++filled === hop) {
        this.energy.push(acc / hop);
        acc = 0;
        filled = 0;
      }
    }
    z[0] = l0;
    z[1] = l1;
    z[2] = l2;
    z[3] = l3;
    z[4] = r0;
    z[5] = r1;
    z[6] = r2;
    z[7] = r3;
    this.acc = acc;
    this.filled = filled;
  }

  /** Gated mean square of 400 ms blocks every 100 ms: absolute gate, then 10 LU below the mean. */
  integrated(): number {
    const e = this.energy;
    const blocks: number[] = [];
    for (let j = 0; j + 4 <= e.length; j++) blocks.push((e[j] + e[j + 1] + e[j + 2] + e[j + 3]) / 4);
    if (!blocks.length && e.length) blocks.push(e.reduce((a, b) => a + b, 0) / e.length);
    let sum = 0;
    let n = 0;
    for (const b of blocks)
      if (b > ABS_GATE_MS) {
        sum += b;
        n++;
      }
    if (!n) return 0;
    const rel = (sum / n) * 0.1;
    sum = 0;
    n = 0;
    for (const b of blocks)
      if (b > ABS_GATE_MS && b > rel) {
        sum += b;
        n++;
      }
    return n ? sum / n : 0;
  }

  /** Short-term loudness, 3 s windows, one value per 100 ms. */
  shortTerm(): number[] {
    const e = this.energy;
    const out: number[] = [];
    let run = 0;
    for (let j = 0; j < e.length; j++) {
      run += e[j];
      if (j >= 30) run -= e[j - 30];
      out.push(lufs(run / Math.min(j + 1, 30)));
    }
    return out;
  }
}

/** Gain that brings a gated mean square to the target. */
export function gainFor(ms: number): number {
  return ms > 0 ? Math.sqrt(TARGET_MS / ms) : 1;
}

const TAPS = 12;
const HALF = TAPS / 2;
/** 4x interpolator as BS.1770-4 sizes it: phases 1 to 3 between samples, a Blackman-windowed sinc over 12 taps each, flattened. */
const H = (() => {
  const h = new Float64Array(3 * TAPS);
  for (let p = 1; p <= 3; p++) {
    let sum = 0;
    for (let j = 0; j < TAPS; j++) {
      const u = j - (HALF - 1) - p / 4;
      const x = Math.PI * u;
      const v = (u === 0 ? 1 : sin(x) / x) * (0.42 + 0.5 * cos((Math.PI * u) / HALF) + 0.08 * cos((2 * Math.PI * u) / HALF));
      h[(p - 1) * TAPS + j] = v;
      sum += v;
    }
    for (let j = 0; j < TAPS; j++) h[(p - 1) * TAPS + j] /= sum;
  }
  return h;
})();
const SPAN = Math.max(...[0, 1, 2].map((p) => H.slice(p * TAPS, (p + 1) * TAPS).reduce((a, b) => a + Math.abs(b), 0)));
const BLOCK = 64;

/** Largest of the interpolated points between i and i+1 on both channels. */
function between(L: Float32Array, R: Float32Array, i: number, n: number): number {
  let m = 0;
  const k0 = i - (HALF - 1);
  const inside = k0 >= 0 && k0 + TAPS <= n;
  for (let p = 0; p < 3; p++) {
    const o = p * TAPS;
    let yl = 0;
    let yr = 0;
    if (inside) {
      for (let j = 0; j < TAPS; j++) {
        const h = H[o + j];
        yl += L[k0 + j] * h;
        yr += R[k0 + j] * h;
      }
    } else {
      for (let j = 0; j < TAPS; j++) {
        const k = k0 + j;
        if (k < 0 || k >= n) continue;
        yl += L[k] * H[o + j];
        yr += R[k] * H[o + j];
      }
    }
    if (yl < 0) yl = -yl;
    if (yr < 0) yr = -yr;
    if (yl > m) m = yl;
    if (yr > m) m = yr;
  }
  return m;
}

function blockMax(L: Float32Array, R: Float32Array, b0: number, b1: number, n: number): number {
  let m = 0;
  const e = Math.min(n, b1 + TAPS);
  for (let k = Math.max(0, b0 - TAPS); k < e; k++) {
    const l = L[k] < 0 ? -L[k] : L[k];
    const r = R[k] < 0 ? -R[k] : R[k];
    if (l > m) m = l;
    if (r > m) m = r;
  }
  return m;
}

/** True peak of samples [from, to), linear, given the peak so far. Only interpolates blocks that could beat it. */
export function truePeak(L: Float32Array, R: Float32Array, from: number, to: number, peak = 0): number {
  const n = L.length;
  for (let b0 = from; b0 < to; b0 += BLOCK) {
    const b1 = Math.min(to, b0 + BLOCK);
    if (blockMax(L, R, b0, b1, n) * SPAN <= peak) continue;
    for (let i = b0; i < b1; i++) {
      const a = Math.max(Math.abs(L[i]), Math.abs(R[i]), between(L, R, i, n));
      if (a > peak) peak = a;
    }
  }
  return peak;
}

/**
 * Peak envelope of samples [from, to): each sample and the interpolated points on both sides of it.
 * Blocks that cannot reach `floor` stay at zero; the limiter never acts there.
 */
export function peakEnvelope(L: Float32Array, R: Float32Array, floor: number, out: Float32Array, from: number, to: number) {
  const n = L.length;
  for (let b0 = from; b0 < to; b0 += BLOCK) {
    const b1 = Math.min(to, b0 + BLOCK);
    if (blockMax(L, R, b0, b1, n) * SPAN < floor) {
      out.fill(0, b0, b1);
      continue;
    }
    let prev = b0 > 0 ? between(L, R, b0 - 1, n) : 0;
    for (let i = b0; i < b1; i++) {
      const next = between(L, R, i, n);
      out[i] = Math.max(Math.abs(L[i]), Math.abs(R[i]), prev, next);
      prev = next;
    }
  }
}

/**
 * Look-ahead limiter gain curve for a fixed gain `g`, built in slices: the 4 ms window minimum of
 * the needed reduction, averaged over the same window (so it never overshoots the need), then a
 * 120 ms one-pole release. `scratch` holds the window minimum.
 */
export class Limiter {
  private W: number;
  private rel: number;
  private dq: Int32Array;
  private head = 0;
  private tail = 0;
  private filled = 0;
  private j = 0;
  private i = 0;
  private run = 0;
  private cur = 1;
  /** Deepest reduction so far, as a gain. */
  deepest = 1;

  private env: Float32Array;
  private g: number;
  private out: Float32Array;
  private scratch: Float32Array;

  constructor(env: Float32Array, g: number, sr: number, out: Float32Array, scratch: Float32Array) {
    this.env = env;
    this.g = g;
    this.out = out;
    this.scratch = scratch;
    this.W = Math.max(1, Math.round(0.004 * sr));
    this.rel = 1 / (0.12 * sr);
    this.dq = new Int32Array(this.W + 1);
  }

  /** Writes the curve up to sample `to`. */
  until(to: number) {
    const { W, dq, env, scratch, out, g } = this;
    const n = env.length;
    const size = W + 1;
    const stop = Math.min(to + W - 1, n + W - 1);
    let { head, tail, filled, j } = this;
    const need = (k: number) => {
      const p = env[k] * g;
      return p > CEILING ? CEILING / p : 1;
    };
    for (; j < stop; j++) {
      if (j < n) {
        const v = need(j);
        while (filled > 0) {
          const last = tail === 0 ? size - 1 : tail - 1;
          if (need(dq[last]) >= v) {
            tail = last;
            filled--;
          } else break;
        }
        dq[tail] = j;
        tail = tail + 1 === size ? 0 : tail + 1;
        filled++;
      }
      const i = j - W + 1;
      if (i < 0) continue;
      while (filled > 0 && dq[head] < i) {
        head = head + 1 === size ? 0 : head + 1;
        filled--;
      }
      scratch[i] = filled > 0 ? need(dq[head]) : 1;
    }
    this.head = head;
    this.tail = tail;
    this.filled = filled;
    this.j = j;
    const end = Math.min(to, n);
    let { run, cur, deepest } = this;
    const rel = this.rel;
    for (let i = this.i; i < end; i++) {
      run += scratch[i];
      if (i >= W) run -= scratch[i - W];
      const box = i >= W - 1 ? run / W : (run + (W - 1 - i)) / W;
      const up = cur + (1 - cur) * rel;
      cur = box < up ? box : up;
      out[i] = cur;
      if (cur < deepest) deepest = cur;
    }
    this.deepest = deepest;
    this.i = Math.max(this.i, end);
    this.run = run;
    this.cur = cur;
  }
}
