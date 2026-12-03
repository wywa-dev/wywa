import { expect, setDefaultTimeout, test } from "bun:test";
import { edgeRecaps, sampleRecap } from "../../fixtures/gen";
import { makeBuf, type Buf, type Shape } from "../src/beats";
import { planStory, planStoryLazy } from "../src/scenes";
import type { PlannedBeat } from "../src/scenes/plan";
import { contextOf } from "../src/story";
import { said } from "./drawn";
import { blooms } from "../scripts/bloom.mjs";
import { yearRecaps } from "../scripts/year-fixtures";

/** The look, locked 2 December (docs/SPEC.md): every scene's own rules, held across the generated recaps at both stages. */
setDefaultTimeout(300000);
const SHAPES: Shape[] = ["portrait", "wide"];
const CASES = [{ name: "sample", recap: sampleRecap() }, ...edgeRecaps(), ...yearRecaps().slice(0, 2)];
const plans = CASES.flatMap(({ name, recap }) => SHAPES.map((shape) => ({ name, shape, n: contextOf(recap as never).d.n, plan: planStory(contextOf(recap as never), shape) })));

const frame = (b: PlannedBeat, t: number, n: number, rm = false): Buf => {
  const out = makeBuf(n);
  b.beat.fill(t, out, rm);
  return out;
};
const scenes = (plan: PlannedBeat[]) => [...new Set(plan.map((b) => b.scene))].map((id) => plan.filter((b) => b.scene === id));

/**
 * What may change across a cut in the first frames after it: a star seen on both sides moves at most this far, its
 * alpha and size change at most this much, and the light this much. At 1 ms nearly nothing; at 16 ms, one frame,
 * no more than a star in flight covers.
 */
const CUT = { 1: { move: 1.5, alpha: 0.05, size: 0.5, light: 0.02 }, 16: { move: 16, alpha: 0.35, size: 3, light: 0.1 } } as const;

test("no cut jumps: at 1 ms and 16 ms past every cut, stars, sizes and light carry on from where the beat before ended, in normal and reduced motion", () => {
  for (const { name, shape, n, plan } of plans)
    for (const rm of [false, true])
      for (let k = 1; k < plan.length; k++) {
        const [p, q] = [plan[k - 1], plan[k]];
        const a = frame(p, p.ms, n, rm);
        for (const t of [1, 16] as const) {
          const b = frame(q, t, n, rm);
          let [move, alpha, size] = [0, 0, 0];
          for (let i = 0; i < n; i++) {
            if (a.a[i] > 0.02 && b.a[i] > 0.02) move = Math.max(move, Math.hypot(a.x[i] - b.x[i], a.y[i] - b.y[i]));
            alpha = Math.max(alpha, Math.abs(a.a[i] - b.a[i]));
            if (Math.max(a.a[i], b.a[i]) > 0.02) size = Math.max(size, Math.abs(a.s[i] - b.s[i]));
          }
          const [la, lb] = [p.beat.light!(p.ms, rm), q.beat.light!(t, rm)];
          const light = Math.max(Math.abs(la.exposure - lb.exposure), Math.abs(la.bloom - lb.bloom));
          const c = CUT[t];
          const cut = `${p.id} → ${q.id} at ${t} ms${rm ? ", reduced motion" : ""}`;
          const ok = move <= c.move && alpha <= c.alpha && size <= c.size && light <= c.light;
          if (!ok) expect(`${name} ${shape} ${cut}: ${JSON.stringify({ move, alpha, size, light })}`).toBe("no jump");
        }
      }
});

test("each scene has exactly one bloom peak, and none or one with reduced motion", () => {
  for (const { name, shape, plan } of plans)
    for (const beats of scenes(plan))
      for (const rm of [false, true]) {
        const exposures = beats.flatMap((b) => Array.from({ length: Math.ceil(b.ms / 10) }, (_, k) => b.beat.light?.(k * 10, rm).exposure ?? 0));
        const peaks = blooms(exposures);
        expect([name, shape, beats[0].scene, rm, peaks, rm ? peaks <= 1 : peaks === 1]).toEqual([name, shape, beats[0].scene, rm, peaks, true]);
      }
});

test("a double bloom counts as two, and a light that only wavers at the threshold as one", () => {
  expect(blooms([1.1, 1.8, 1.55, 1.8, 1.1])).toBe(2);
  expect(blooms([1.1, 1.46, 1.44, 1.46, 1.44, 1.2])).toBe(1);
  expect(blooms([1.8, 1.2])).toBe(0);
});

test("with reduced motion each beat holds its settled state still once it has arrived: place, light, size, colour and its numbers", () => {
  for (const { name, shape, n, plan } of plans)
    for (const b of plan) {
      const [t0, t1] = [Math.min(b.ms * 0.7, b.ms - 900), b.ms - 500];
      const [a, z] = [frame(b, t0, n, true), frame(b, t1, n, true)];
      const moved: string[] = [];
      for (let i = 0; i < n; i++) {
        const top = Math.max(a.a[i], z.a[i]);
        if (top <= 0.02) continue;
        if (Math.hypot(a.x[i] - z.x[i], a.y[i] - z.y[i]) > 0.5) moved.push(`star ${i} moved`);
        if (Math.abs(a.a[i] - z.a[i]) / top > 0.03) moved.push(`star ${i} changed its light`);
        if (Math.abs(a.s[i] - z.s[i]) / Math.max(a.s[i], z.s[i]) > 0.03) moved.push(`star ${i} changed its size`);
        if (Math.max(Math.abs(a.r[i] - z.r[i]), Math.abs(a.g[i] - z.g[i]), Math.abs(a.b[i] - z.b[i])) > 0.02) moved.push(`star ${i} changed its colour`);
      }
      const numbers = (t: number) => said(b.beat, t, true).filter((x) => /\d/.test(x));
      if (numbers(t0).join("|") !== numbers(t1).join("|")) moved.push(`the numbers changed: ${numbers(t0).join(", ")} → ${numbers(t1).join(", ")}`);
      expect([name, shape, b.id, moved.slice(0, 3)]).toEqual([name, shape, b.id, []]);
    }
});

test("a full year plays 55 to 90 seconds, and every scene in order", () => {
  const order = ["sky", "clock", "out", "fleet", "year", "trust", "built", "constellation", "card"];
  for (const { name, shape, plan } of plans) {
    const s = scenes(plan).map((b) => b[0].scene);
    expect(s).toEqual(order.filter((x) => s.includes(x)));
    if (s.length === order.length) {
      const ms = plan.reduce((a, b) => a + b.ms, 0);
      expect([name, shape, ms >= 55000 && ms <= 90000]).toEqual([name, shape, true]);
    }
  }
});

test("lazy story matches eager story on every fixture, both shapes, and several access orders", () => {
  const allCases = [{ name: "sample", recap: sampleRecap() }, ...edgeRecaps(), ...yearRecaps()];
  const orders = ["forward", "reverse", "jump-end-then-mid", "warm-then-read"] as const;
  for (const { name, recap } of allCases) {
    const c = contextOf(recap as never);
    const n = c.d.n;
    for (const shape of SHAPES) {
      const eager = planStory(c, shape);
      const eagerSig = eager.map((b) => ({ id: b.id, scene: b.scene, ms: b.ms }));
      for (const order of orders) {
        const lazy = planStoryLazy(c, shape);
        expect(lazy.plan.map((b) => ({ id: b.id, scene: b.scene, ms: b.ms }))).toEqual(eagerSig);
        let indices: number[];
        if (order === "forward") {
          indices = eager.map((_, i) => i);
        } else if (order === "reverse") {
          indices = eager.map((_, i) => eager.length - 1 - i);
        } else if (order === "jump-end-then-mid") {
          const mid = Math.floor(eager.length / 2);
          indices = [...new Set([eager.length - 1, mid, 0, Math.max(0, mid - 1), Math.min(eager.length - 1, mid + 1)])];
        } else {
          while (lazy.warmNext()) {
            // drain all scenes incrementally
          }
          indices = eager.map((_, i) => i);
        }
        for (const i of indices) {
          const eb = eager[i];
          const lb = lazy.plan[i];
          const t = Math.round(eb.ms * 0.6);
          const ef = frame(eb, t, n, false);
          const lf = frame(lb, t, n, false);
          expect(lf.x).toEqual(ef.x);
          expect(lf.y).toEqual(ef.y);
          expect(lf.s).toEqual(ef.s);
          expect(lf.a).toEqual(ef.a);
          expect(lf.r).toEqual(ef.r);
          expect(lf.g).toEqual(ef.g);
          expect(lf.b).toEqual(ef.b);
          expect(lb.beat.light?.(t, false)).toEqual(eb.beat.light?.(t, false));
          expect(lb.beat.textFadeMs).toEqual(eb.beat.textFadeMs);
          if (order === "forward") {
            expect(said(lb.beat, t, false)).toEqual(said(eb.beat, t, false));
          }
        }
      }
    }
  }
});
