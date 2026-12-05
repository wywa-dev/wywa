import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { edgeRecaps, sampleRecap } from "../../fixtures/gen";
import { CHIP, COL, makeBuf, type Buf, type Shape } from "../src/beats";
import { playStory } from "../src/scenes";
import type { PlannedBeat } from "../src/scenes/plan";
import { contextOf } from "../src/story";
import { ratioText, yearOf } from "../src/year";
import { yearRecaps } from "../scripts/year-fixtures";
import { drawn, drawnBeat } from "./drawn";

/**
 * What each locked screen promises (docs/SPEC.md, The look, locked 2 December), as the grill's own verifiers held the
 * prototypes to it: read from each scene's probes and frames, at both stages.
 */
setDefaultTimeout(120000);
const SHAPES: Shape[] = ["portrait", "wide"];
const edge = (name: string) => JSON.parse(readFileSync(join(import.meta.dir, "../../fixtures/edge", `${name}.json`), "utf8"));
const cases = [{ name: "sample", recap: sampleRecap() }, ...edgeRecaps()];
const years = yearRecaps();
const settle = (b: PlannedBeat) => b.ms - 1;

/**
 * The last recap's stories, kept while a loop stays on it and let go when it moves on: a test process never holds
 * every fixture's stories at once (scripts/unit-tests.ts holds it under a memory limit).
 */
type Played = { c: ReturnType<typeof contextOf>; plan: PlannedBeat[]; played: ReturnType<typeof playStory>["played"] };
let kept: { recap: unknown; byShape: Partial<Record<Shape, Played>> } | null = null;
function storyFor(recap: unknown, shape: Shape): Played {
  if (kept?.recap !== recap) kept = { recap, byShape: {} };
  if (!kept.byShape[shape]) {
    const c = contextOf(recap as never);
    const { plan, played } = playStory(c, shape);
    kept.byShape[shape] = { c, plan, played };
  }
  return kept.byShape[shape]!;
}

function frame(b: PlannedBeat, t: number, n: number, rm = false, out = makeBuf(n)): Buf {
  b.beat.fill(t, out, rm);
  return out;
}

test("your clock: the latest night's gold star sits in a clearing of dark", () => {
  for (const { name, recap } of cases)
    for (const shape of SHAPES) {
      const { c, plan, played } = storyFor(recap, shape);
      const probe = (played.clock as any)?.probe;
      const last = plan.filter((b) => b.scene === "clock").at(-1)!;
      // The probes run on the scene's own clock, its animation's: a beat's added hold stands still on it (pace.ts).
      const at = plan.filter((b) => b.scene === "clock").reduce((a, b) => a + (b.pace?.animMs ?? b.ms), 0) - 1;
      const star = probe?.latest(at);
      if (!star) continue;
      const f = frame(last, settle(last), c.d.n);
      const near = Array.from({ length: c.d.n }, (_, i) => i).filter((i) => f.a[i] > 0.02 && Math.hypot(f.x[i] - star[0], f.y[i] - star[1]) < probe.clear[0]);
      const away = near.filter((i) => Math.hypot(f.x[i] - star[0], f.y[i] - star[1]) > 1.5);
      expect([name, shape, near.length > 0, away.length]).toEqual([name, shape, true, 0]);
    }
});

test("the fleet writes each time on its lanes at most once a frame", () => {
  for (const { name, recap } of cases)
    for (const shape of SHAPES) {
      const plan = storyFor(recap, shape).plan.filter((b) => b.scene === "fleet");
      for (const b of plan)
        for (const t of [b.ms * 0.55, b.ms - 1]) {
          const times = drawnBeat(b.beat, t, { rm: false }).filter((x) => x.a > 0.05 && /^\d{2}:\d{2}$/.test(x.s)).map((x) => x.s);
          expect([name, shape, b.id, times.length === new Set(times).size]).toEqual([name, shape, b.id, true]);
        }
    }
});

test("how your year changed: the headline starts on the first month's ratio and ends on the last's", () => {
  for (const { name, recap } of years)
    for (const shape of SHAPES) {
      const y = yearOf(recap as never);
      const b = storyFor(recap, shape).plan.find((x) => x.id === "year");
      if (!y || !b) continue;
      const ratios = y.months.filter((m) => m.ratio !== null).map((m) => ratioText(m.ratio!));
      const hero = (t: number) => drawnBeat(b.beat, t, { rm: false }).filter((x) => x.a > 0.05 && /^\d+(\.\d)?$/.test(x.s)).map((x) => x.s);
      const shown = [...Array(40)].flatMap((_, k) => hero((b.ms * k) / 40));
      expect([name, shape, shown[0], hero(b.ms - 1)]).toEqual([name, shape, ratios[0], [ratios.at(-1)]]);
    }
});

test("your constellation: at rest every star of the mark stands on its canonical place, and the card keeps it there", () => {
  for (const { name, recap } of cases.slice(0, 12))
    for (const shape of SHAPES) {
      const { c, played } = storyFor(recap, shape);
      const s8 = played.constellation as any;
      const s9 = played.card as any;
      const name8 = s8.plan.at(-1);
      const [f8, f9] = [frame(name8, settle(name8), c.d.n), frame(s9.plan[0], settle(s9.plan[0]), c.d.n)];
      s8.probe.vertStar.forEach((i: number, v: number) => {
        if (i < 0) return;
        expect([name, shape, v, Math.hypot(f8.x[i] - s8.geo.vx[v][0], f8.y[i] - s8.geo.vx[v][1]) < 0.01]).toEqual([name, shape, v, true]);
        expect([name, shape, v, Math.hypot(f9.x[i] - s9.cardVx[v][0], f9.y[i] - s9.cardVx[v][1]) < 0.5, f9.a[i] > 0.05]).toEqual([name, shape, v, true, true]);
      });
    }
});

test("the card: no star but the drifting sky over the share buttons, and npx wywa where the page's copy button sits", () => {
  for (const { name, recap } of cases)
    for (const shape of SHAPES) {
      const { c, played } = storyFor(recap, shape);
      const s9 = played.card as any;
      const b = s9.plan[0];
      for (const t of [2100, 2500, 4200, b.ms - 1]) {
        const f = frame(b, t, c.d.n);
        for (let i = 0; i < c.d.n; i++) {
          if (f.a[i] < 0.01 || s9.probe.sky(i)) continue;
          const over = shape === "portrait" ? f.y[i] >= 1520 : f.x[i] >= 980 && f.y[i] > 815;
          if (over) expect([name, shape, t, i, f.x[i], f.y[i]]).toEqual([name, shape, t, i, -1, -1]);
        }
      }
      const cmd = drawnBeat(b.beat, b.ms - 1, { rm: false }).find((x) => x.s === "npx wywa")!;
      const chip = CHIP[shape];
      expect([name, shape, Math.abs(cmd.y - chip.y) < chip.size * 0.6]).toEqual([name, shape, true]);
    }
});

test("a year with no agent work lights no cool star in its mark or on its card", () => {
  const recap = edge("prompts-only");
  for (const shape of SHAPES) {
    const c = contextOf(recap);
    const { played } = playStory(c, shape);
    for (const b of [(played.constellation as any).plan.at(-1), (played.card as any).plan[0]] as PlannedBeat[]) {
      const f = frame(b, settle(b), c.d.n);
      const cool = Array.from({ length: c.d.n }, (_, i) => i).filter((i) => f.a[i] > 0.05 && f.b[i] > f.r[i] + 0.25 && f.b[i] > 0.6 && f.s[i] > 3);
      expect([shape, b.id, cool.length]).toEqual([shape, b.id, 0]);
    }
  }
});

test("your constellation: an agent's long tagline fits two lines on the frame, clear of every other line, with or without an archetype's own", () => {
  const long = "Your agents spent the autumn handing work to one another, three and four deep, while you set the course each morning and stepped back for the rest of the day.";
  expect(long.length).toBeGreaterThanOrEqual(150);
  for (const recap of [sampleRecap(), edge("unknown-archetype")])
    for (const shape of SHAPES) {
      const [FW] = shape === "wide" ? [1920] : [1080];
      const b = playStory(contextOf(recap as never), shape).plan.find((x) => x.id === "name")!;
      const said = drawn(recap, "name", b.ms - 420, { shape, tagline: long }).filter((x) => x.a > 0.05);
      const tag = said.filter((x) => long.includes(x.s.replace(/…$/, "")) && x.s.length > 12);
      expect([shape, tag.length >= 1 && tag.length <= 2]).toEqual([shape, true]);
      for (const x of tag) {
        expect([shape, x.s, x.x0 >= 14 && x.x1 <= FW - 14, x.y1 - x.y0 >= 26 * 0.99]).toEqual([shape, x.s, true, true]);
        for (const o of said) if (o !== x && !tag.includes(o)) expect([shape, x.s, o.s, Math.min(x.x1, o.x1) - Math.max(x.x0, o.x0) > 4 && Math.min(x.y1, o.y1) - Math.max(x.y0, o.y0) > 6]).toEqual([shape, x.s, o.s, false]);
      }
    }
});

test("the fleet's legend stays in the column on the wide stage and on the portrait frame, past the cap with four-digit counts", () => {
  const r = edge("fleet-500");
  const day = r.fleet.peakDay;
  for (const [person, agents] of [[301, 264], [4304, 8036]])
    for (const shape of SHAPES) {
      const recap = { ...r, fleet: { ...r.fleet, peakDay: { ...day, total: person + agents, startedByPerson: person, startedByAgents: agents } } };
      const b = playStory(contextOf(recap as never), shape).plan.find((x) => x.id === "lanes")!;
      const said = drawn(recap, "lanes", b.ms - 420, { shape }).filter((x) => x.a > 0.05);
      const legend = said.filter((x) => /started|^unclear$/.test(x.s));
      expect(legend.length).toBeGreaterThanOrEqual(2);
      const [lo, hi] = shape === "wide" ? [COL.x, COL.x + COL.w] : [14, 1080 - 14];
      for (const x of legend) {
        expect([shape, person, x.s, x.x0 >= lo - 1 && x.x1 <= hi + 1]).toEqual([shape, person, x.s, true]);
        for (const o of said) if (o !== x) expect([shape, x.s, o.s, Math.min(x.x1, o.x1) - Math.max(x.x0, o.x0) > 4 && Math.min(x.y1, o.y1) - Math.max(x.y0, o.y0) > 6]).toEqual([shape, x.s, o.s, false]);
      }
    }
});
