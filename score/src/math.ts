/**
 * Arithmetic that gives the same bits in every JavaScript engine.
 *
 * Math.sin, Math.exp, Math.pow and Math.log may differ in the last bit between
 * V8, JavaScriptCore and SpiderMonkey. Everything that reaches a sample goes
 * through these instead, built only from +, -, *, / and Math.sqrt, which IEEE 754
 * rounds the same way everywhere. So Bun, Node and the browser write the same PCM.
 */

export const TAU = Math.PI * 2;
const HALF_PI_HI = 1.5707963267341256;
const HALF_PI_LO = 6.077100506506192e-11;

function sinPoly(r: number): number {
  const r2 = r * r;
  return r * (1 + r2 * (-1 / 6 + r2 * (1 / 120 + r2 * (-1 / 5040 + r2 * (1 / 362880 + r2 * (-1 / 39916800 + r2 * (1 / 6227020800 + r2 * (-1 / 1307674368000))))))));
}

function cosPoly(r: number): number {
  const r2 = r * r;
  return 1 + r2 * (-1 / 2 + r2 * (1 / 24 + r2 * (-1 / 720 + r2 * (1 / 40320 + r2 * (-1 / 3628800 + r2 * (1 / 479001600 + r2 * (-1 / 87178291200 + r2 * (1 / 20922789888000))))))));
}

export function sin(x: number): number {
  const k = Math.round(x / (HALF_PI_HI + HALF_PI_LO));
  const r = x - k * HALF_PI_HI - k * HALF_PI_LO;
  const q = ((k % 4) + 4) % 4;
  if (q === 0) return sinPoly(r);
  if (q === 1) return cosPoly(r);
  if (q === 2) return -sinPoly(r);
  return -cosPoly(r);
}

export function cos(x: number): number {
  return sin(x + (HALF_PI_HI + HALF_PI_LO));
}

/** 2^n for an integer n, exactly. */
function pow2i(n: number): number {
  let s = 1;
  if (n > 0) for (let k = 0; k < n; k++) s *= 2;
  else for (let k = 0; k < -n; k++) s *= 0.5;
  return s;
}

const LN2 = 0.6931471805599453;

export function exp2(x: number): number {
  if (x > 1023) return Infinity;
  if (x < -1074) return 0;
  const n = Math.floor(x + 0.5);
  const y = (x - n) * LN2;
  let term = 1;
  let sum = 1;
  for (let k = 1; k <= 14; k++) {
    term = (term * y) / k;
    sum += term;
  }
  return sum * pow2i(n);
}

export function exp(x: number): number {
  return exp2(x * Math.LOG2E);
}

export function log2(x: number): number {
  if (!(x > 0)) return -Infinity;
  let e = 0;
  let m = x;
  while (m >= 2) {
    m *= 0.5;
    e++;
  }
  while (m < 1) {
    m *= 2;
    e--;
  }
  if (m > Math.SQRT2) {
    m *= 0.5;
    e++;
  }
  const s = (m - 1) / (m + 1);
  const s2 = s * s;
  let term = s;
  let sum = 0;
  for (let k = 1; k <= 31; k += 2) {
    sum += term / k;
    term *= s2;
  }
  return e + (2 * sum) / LN2;
}

/** Seeded generator, mulberry32: integer operations only. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a over strings and numbers, for the recap's seed. */
export function hash(parts: (string | number)[]): number {
  let h = 0x811c9dc5;
  for (const p of parts) {
    const s = typeof p === "number" ? String(Number.isFinite(p) ? Math.round(p * 1000) : 0) : p;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    h ^= 0x2c;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x);

/** Wavetables read with linear interpolation; phase is in cycles. */
export const TABLE = 4096;

export function table(fn: (phase: number) => number): Float32Array {
  const t = new Float32Array(TABLE + 1);
  for (let k = 0; k <= TABLE; k++) t[k] = fn(k / TABLE);
  return t;
}

export const SINE = table((p) => sin(TAU * p));
