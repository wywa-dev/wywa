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
const sample = sampleRecap();
const edges = edgeRecaps();
const years = yearRecaps();
const CASES = [{ name: "sample", recap: sample }, ...edges, ...years.slice(0, 2)];
const contextCache = new WeakMap<object, ReturnType<typeof contextOf>>();
const cachedContext = (recap: unknown) => {
  let c = contextCache.get(recap as object);
  if (!c) {
    c = contextOf(recap as never);
    contextCache.set(recap as object, c);
  }
  return c;
};
const plans = CASES.flatMap(({ name, recap }) => {
  const c = cachedContext(recap);
  return SHAPES.map((shape) => ({ name, recap, shape, n: c.d.n, plan: planStory(c, shape) }));
});
const eagerByRecap = new WeakMap<object, Partial<Record<Shape, PlannedBeat[]>>>();
for (const p of plans) {
  let byShape = eagerByRecap.get(p.recap as object);
  if (!byShape) {
    byShape = {};
    eagerByRecap.set(p.recap as object, byShape);
  }
  byShape[p.shape] = p.plan;
}

function zeroBuf(out: Buf) {
  out.x.fill(0);
  out.y.fill(0);
  out.s.fill(0);
  out.a.fill(0);
  out.r.fill(0);
  out.g.fill(0);
  out.b.fill(0);
}

const frame = (b: PlannedBeat, t: number, n: number, rm = false, out?: Buf): Buf => {
  const buf = out ?? makeBuf(n);
  if (out) zeroBuf(buf);
  b.beat.fill(t, buf, rm);
  return buf;
};
const scenes = (plan: PlannedBeat[]) => [...new Set(plan.map((b) => b.scene))].map((id) => plan.filter((b) => b.scene === id));

function assertFloat32Equal(got: Float32Array, want: Float32Array) {
  if (got.length === want.length) {
    // `!==` matches Bun's Float32Array toEqual: +0 === -0, while any NaN (even identical payload bits) fails and falls back.
    let same = true;
    for (let k = 0; k < got.length; k++) {
      if (got[k] !== want[k]) {
        same = false;
        break;
      }
    }
    if (same) return;
  }
  expect(got).toEqual(want);
}

test("float32 equality helper matches Bun's toEqual on NaN payloads, signed zero, lengths and offset views", () => {
  const f = (bits: number[]) => new Float32Array(new Uint32Array(bits).buffer);
  const outcome = (fn: () => void) => {
    try {
      fn();
      return "equal";
    } catch {
      return "different";
    }
  };
  const samples = [
    ["signedZero", f([0]), f([0x80000000]), "equal"],
    ["nanPayload", f([0x7fc00000]), f([0x7fc00001]), "different"],
    ["identicalNaN", f([0x7fc00001]), f([0x7fc00001]), "different"],
    ["length", f([0]), f([0, 0]), "different"],
    ["offset", f([0x3f800000, 0]).subarray(1), f([0, 0x3f800000]).subarray(0, 1), "equal"],
  ] as const;
  for (const [name, a, b, expected] of samples) {
    expect([name, outcome(() => expect(a).toEqual(b))]).toEqual([name, expected]);
    expect([name, outcome(() => assertFloat32Equal(a, b))]).toEqual([name, expected]);
  }
});

/**
 * What may change across a cut in the first frames after it: a star seen on both sides moves at most this far, its
 * alpha and size change at most this much, and the light this much. At 1 ms nearly nothing; at 16 ms, one frame,
 * no more than a star in flight covers.
 */
const CUT = { 1: { move: 1.5, alpha: 0.05, size: 0.5, light: 0.02 }, 16: { move: 16, alpha: 0.35, size: 3, light: 0.1 } } as const;

test("no cut jumps: at 1 ms and 16 ms past every cut, stars, sizes and light carry on from where the beat before ended, in normal and reduced motion", () => {
  for (const { name, shape, n, plan } of plans) {
    const a = makeBuf(n);
    const b = makeBuf(n);
    for (const rm of [false, true])
      for (let k = 1; k < plan.length; k++) {
        const [p, q] = [plan[k - 1], plan[k]];
        frame(p, p.ms, n, rm, a);
        for (const t of [1, 16] as const) {
          frame(q, t, n, rm, b);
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
  for (const { name, shape, n, plan } of plans) {
    const a = makeBuf(n);
    const z = makeBuf(n);
    for (const b of plan) {
      const [t0, t1] = [Math.min(b.ms * 0.7, b.ms - 900), b.ms - 500];
      frame(b, t0, n, true, a);
      frame(b, t1, n, true, z);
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
  const allCases = [{ name: "sample", recap: sample }, ...edges, ...years];
  const orders = ["forward", "reverse", "jump-end-then-mid", "warm-then-read"] as const;
  for (const { recap } of allCases) {
    const c = cachedContext(recap);
    const n = c.d.n;
    const lf = makeBuf(n);
    for (const shape of SHAPES) {
      const eager = eagerByRecap.get(recap as object)?.[shape] ?? planStory(c, shape);
      const eagerSig = eager.map((b) => ({ id: b.id, scene: b.scene, ms: b.ms }));
      const eagerData = eager.map((eb) => {
        const t = Math.round(eb.ms * 0.6);
        return {
          t,
          ef: frame(eb, t, n, false),
          light: eb.beat.light?.(t, false),
          textFadeMs: eb.beat.textFadeMs,
          words: said(eb.beat, t, false),
        };
      });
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
          const ed = eagerData[i];
          const lb = lazy.plan[i];
          frame(lb, ed.t, n, false, lf);
          assertFloat32Equal(lf.x, ed.ef.x);
          assertFloat32Equal(lf.y, ed.ef.y);
          assertFloat32Equal(lf.s, ed.ef.s);
          assertFloat32Equal(lf.a, ed.ef.a);
          assertFloat32Equal(lf.r, ed.ef.r);
          assertFloat32Equal(lf.g, ed.ef.g);
          assertFloat32Equal(lf.b, ed.ef.b);
          expect(lb.beat.light?.(ed.t, false)).toEqual(ed.light);
          expect(lb.beat.textFadeMs).toEqual(ed.textFadeMs);
          if (order === "forward") {
            expect(said(lb.beat, ed.t, false)).toEqual(ed.words);
          }
        }
      }
    }
  }
});
