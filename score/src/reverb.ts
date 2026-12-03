import type { Bus } from "./synth.ts";

/**
 * Freeverb-style stereo reverb: eight damped combs into four allpasses per side.
 * Sends each bus at its own level and sums dry and wet into bus `a`. Runs in slices; state carries over.
 * The filters are written out one by one so their state stays in locals.
 */
export interface Reverb {
  process(bus: Bus, sendA: number, sendB: number, from: number, to: number): void;
}

const COMBS = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const ALLPASSES = [556, 441, 341, 225];

export function reverb(sr: number, wet: number, feedback = 0.86, damp = 0.35): Reverb {
  const scale = sr / 44100;
  const side = (spread: number) => ({
    comb: COMBS.map((n) => new Float32Array(Math.max(1, Math.round((n + spread) * scale)))),
    combAt: [0, 0, 0, 0, 0, 0, 0, 0],
    combLp: [0, 0, 0, 0, 0, 0, 0, 0],
    ap: ALLPASSES.map((n) => new Float32Array(Math.max(1, Math.round((n + spread) * scale)))),
    apAt: [0, 0, 0, 0],
  });
  const sides = [side(0), side(23)];
  const keep = 1 - damp;
  return {
    process(bus, sendA, sendB, from, to) {
      for (let ch = 0; ch < 2; ch++) {
        const side = sides[ch];
        const A = ch === 0 ? bus.aL : bus.aR;
        const B = ch === 0 ? bus.bL : bus.bR;
        const c0 = side.comb[0];
        const n0 = c0.length;
        let j0 = side.combAt[0];
        let f0 = side.combLp[0];
        const c1 = side.comb[1];
        const n1 = c1.length;
        let j1 = side.combAt[1];
        let f1 = side.combLp[1];
        const c2 = side.comb[2];
        const n2 = c2.length;
        let j2 = side.combAt[2];
        let f2 = side.combLp[2];
        const c3 = side.comb[3];
        const n3 = c3.length;
        let j3 = side.combAt[3];
        let f3 = side.combLp[3];
        const c4 = side.comb[4];
        const n4 = c4.length;
        let j4 = side.combAt[4];
        let f4 = side.combLp[4];
        const c5 = side.comb[5];
        const n5 = c5.length;
        let j5 = side.combAt[5];
        let f5 = side.combLp[5];
        const c6 = side.comb[6];
        const n6 = c6.length;
        let j6 = side.combAt[6];
        let f6 = side.combLp[6];
        const c7 = side.comb[7];
        const n7 = c7.length;
        let j7 = side.combAt[7];
        let f7 = side.combLp[7];
        const a0 = side.ap[0];
        const m0 = a0.length;
        let q0 = side.apAt[0];
        const a1 = side.ap[1];
        const m1 = a1.length;
        let q1 = side.apAt[1];
        const a2 = side.ap[2];
        const m2 = a2.length;
        let q2 = side.apAt[2];
        const a3 = side.ap[3];
        const m3 = a3.length;
        let q3 = side.apAt[3];
        for (let i = from; i < to; i++) {
          const x = A[i] * sendA + B[i] * sendB;
          let s = 0;
          let y = 0;
          y = c0[j0];
          f0 = y * keep + f0 * damp;
          c0[j0] = x + f0 * feedback;
          if (++j0 === n0) j0 = 0;
          s += y;
          y = c1[j1];
          f1 = y * keep + f1 * damp;
          c1[j1] = x + f1 * feedback;
          if (++j1 === n1) j1 = 0;
          s += y;
          y = c2[j2];
          f2 = y * keep + f2 * damp;
          c2[j2] = x + f2 * feedback;
          if (++j2 === n2) j2 = 0;
          s += y;
          y = c3[j3];
          f3 = y * keep + f3 * damp;
          c3[j3] = x + f3 * feedback;
          if (++j3 === n3) j3 = 0;
          s += y;
          y = c4[j4];
          f4 = y * keep + f4 * damp;
          c4[j4] = x + f4 * feedback;
          if (++j4 === n4) j4 = 0;
          s += y;
          y = c5[j5];
          f5 = y * keep + f5 * damp;
          c5[j5] = x + f5 * feedback;
          if (++j5 === n5) j5 = 0;
          s += y;
          y = c6[j6];
          f6 = y * keep + f6 * damp;
          c6[j6] = x + f6 * feedback;
          if (++j6 === n6) j6 = 0;
          s += y;
          y = c7[j7];
          f7 = y * keep + f7 * damp;
          c7[j7] = x + f7 * feedback;
          if (++j7 === n7) j7 = 0;
          s += y;
          y = a0[q0];
          a0[q0] = s + y * 0.5;
          s = y - s;
          if (++q0 === m0) q0 = 0;
          y = a1[q1];
          a1[q1] = s + y * 0.5;
          s = y - s;
          if (++q1 === m1) q1 = 0;
          y = a2[q2];
          a2[q2] = s + y * 0.5;
          s = y - s;
          if (++q2 === m2) q2 = 0;
          y = a3[q3];
          a3[q3] = s + y * 0.5;
          s = y - s;
          if (++q3 === m3) q3 = 0;
          A[i] = A[i] + B[i] + s * wet;
        }
        side.combAt[0] = j0;
        side.combLp[0] = f0;
        side.combAt[1] = j1;
        side.combLp[1] = f1;
        side.combAt[2] = j2;
        side.combLp[2] = f2;
        side.combAt[3] = j3;
        side.combLp[3] = f3;
        side.combAt[4] = j4;
        side.combLp[4] = f4;
        side.combAt[5] = j5;
        side.combLp[5] = f5;
        side.combAt[6] = j6;
        side.combLp[6] = f6;
        side.combAt[7] = j7;
        side.combLp[7] = f7;
        side.apAt[0] = q0;
        side.apAt[1] = q1;
        side.apAt[2] = q2;
        side.apAt[3] = q3;
      }
    },
  };
}
