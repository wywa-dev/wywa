import { expect, test } from "bun:test";
import type { Recap } from "../../schema/recap";
import { AXIS, type Shape } from "../src/beats";
import { planStory } from "../src/scenes";
import { contextOf } from "../src/story";
import * as T from "../src/type";
import { monthLabel, ratioText, yearOf } from "../src/year";
import { yearRecaps } from "../scripts/year-fixtures";

type Box = { x0: number; x1: number; y0: number; y1: number };
type Op = ({ kind: "text"; s: string } & Box) | { kind: "stroke"; pts: [number, number][] } | ({ kind: "rect" } & Box);

/**
 * A stand-in for the type layer's canvas, so the year scene's text can be drawn without a browser: text is 0.52 of its
 * size wide per character, and every text, stroke and filled rectangle is kept in drawing order with its box. The scene
 * measures its labels through the same stand-in, so its layout and these boxes agree.
 */
function recorder() {
  const ops: Op[] = [];
  let path: [number, number][] = [];
  const state: Record<string, unknown> = { font: "400 10px x", textAlign: "left" };
  const size = () => Number(/(\d+(?:\.\d+)?)px/.exec(String(state.font))?.[1] ?? 10);
  const methods: Record<string, (...a: any[]) => unknown> = {
    measureText: (s: string) => ({ width: s.length * size() * 0.52, actualBoundingBoxAscent: size() * 0.72, actualBoundingBoxDescent: size() * 0.2 }),
    fillText: (s: string, x: number, y: number) => {
      const w = s.length * size() * 0.52;
      const x0 = state.textAlign === "center" ? x - w / 2 : state.textAlign === "right" || state.textAlign === "end" ? x - w : x;
      ops.push({ kind: "text", s, x0, x1: x0 + w, y0: y - size() * 0.72, y1: y + size() * 0.2 });
    },
    beginPath: () => (path = []),
    moveTo: (x: number, y: number) => path.push([x, y]),
    lineTo: (x: number, y: number) => path.push([x, y]),
    stroke: () => ops.push({ kind: "stroke", pts: [...path] }),
    fillRect: (x: number, y: number, w: number, h: number) => ops.push({ kind: "rect", x0: x, x1: x + w, y0: y, y1: y + h }),
  };
  const ctx = new Proxy(state, {
    get: (t, k: string) => (k in methods ? methods[k] : k in t ? t[k] : () => {}),
    set: (t, k: string, v) => ((t[k] = v), true),
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, ops };
}

/** The year beat's type layer at `at` ms (from its end when negative): the recorded ops, and what the story's own audit saw. */
function drawYear(recap: Recap, shape: Shape, at: number, rm = false) {
  const year = planStory(contextOf(recap), shape).find((b) => b.id === "year")!;
  const { ctx, ops } = recorder();
  T.audit.on = true;
  T.audit.draws.length = 0;
  T.audit.wraps.length = 0;
  year.beat.text({ ctx, hide: false, rm }, at < 0 ? year.ms + at : at, 1);
  const draws = [...T.audit.draws];
  T.audit.on = false;
  return { ops, draws, ms: year.ms };
}

const byName = (name: string) => yearRecaps().find((c) => c.name === name)!.recap;
const SETTLED = -420;
const SHAPES: Shape[] = ["portrait", "wide"];
const MONTH = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/;
const texts = (ops: Op[]) => ops.filter((o): o is Extract<Op, { kind: "text" }> => o.kind === "text");
const meet = (a: Box, b: Box) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 2 && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 2;

test("a month too thin to measure still names itself on the axis at full strength", () => {
  for (const shape of SHAPES) {
    const months = drawYear(byName("year-thin-middle"), shape, SETTLED).draws.filter((d) => MONTH.test(d.s));
    expect(months.map((d) => d.s)).toContain("Aug");
    for (const d of months) expect([shape, d.s, d.a >= AXIS.alpha - 1e-9]).toEqual([shape, d.s, true]);
  }
});

test("no label meets another, however crowded the marks; the colonnade draws them all as text and stars", () => {
  for (const name of ["year-climbing", "year-crowded-marks", "year-six-marks-one-month", "year-twenty-months"])
    for (const shape of SHAPES) {
      const { ops } = drawYear(byName(name), shape, SETTLED);
      expect(ops.filter((o) => o.kind !== "text")).toEqual([]);
      const t = texts(ops);
      expect(t.some((o) => /^(Claude|GPT|Gemini) /.test(o.s))).toBe(true);
      for (let i = 0; i < t.length; i++) for (let j = i + 1; j < t.length; j++) expect([name, shape, t[i].s, t[j].s, meet(t[i], t[j])]).toEqual([name, shape, t[i].s, t[j].s, false]);
    }
});

test("on an axis too long to name every month, the names never meet and the last month is named at the row's end", () => {
  for (const shape of SHAPES) {
    const t = texts(drawYear(byName("year-twenty-months"), shape, SETTLED).ops);
    const row = t.find((o) => MONTH.test(o.s))!.y0;
    const named = t.filter((o) => Math.abs(o.y0 - row) < 1).sort((a, b) => a.x0 - b.x0);
    expect(named.filter((o) => MONTH.test(o.s)).length).toBeLessThan(20);
    expect(named.at(-1)!.s).toMatch(/\bNov\b/);
    for (let k = 1; k < named.length; k++) expect([shape, named[k].x0 - named[k - 1].x1 >= 8]).toEqual([shape, true]);
  }
});

test("the headline counts up month by month and settles on the last month shown, with its exact ratio", () => {
  for (const name of ["year-climbing", "year-falling", "year-twenty-months"])
    for (const shape of SHAPES) {
      const y = yearOf(byName(name))!;
      const last = y.months.filter((m) => m.ratio !== null).at(-1)!;
      const said = drawYear(byName(name), shape, SETTLED).draws.map((d) => d.s);
      expect(said.join(" ")).toContain(`agent hours for every hour you were there, in ${monthLabel(y, last)}.`);
      expect(said).toContain(ratioText(last.ratio!));
    }
});

test("with reduced motion the headline never counts: whenever it shows, it shows the last month's ratio", () => {
  const recap = byName("year-climbing");
  const y = yearOf(recap)!;
  const final = ratioText(y.months.filter((m) => m.ratio !== null).at(-1)!.ratio!);
  for (const shape of SHAPES)
    for (const at of [800, 1500, 3000, SETTLED]) {
      const hero = drawYear(recap, shape, at, true).draws.filter((d) => /^\d+(\.\d)?$/.test(d.s)).map((d) => d.s);
      expect([shape, at, hero]).toEqual([shape, at, [final]]);
    }
});
