import { expect, test } from "bun:test";
import { edgeRecaps, sampleRecap } from "../../fixtures/gen";
import { makeBuf, type Shape } from "../src/beats";
import { CARD_SHAPES, CARD_SPECS, cardAltText, cardBrandAndPeriod, drawCardType, nameAndTag, type CardShape } from "../src/card";
import * as F from "../src/format";
import { playStory } from "../src/scenes";
import { commandAt } from "../src/scenes/card";
import { readFacts as readConstellationFacts } from "../src/scenes/constellation";
import { contextOf } from "../src/story";
import { audit } from "../src/type";
import { blankContext } from "./drawn";

test("with reduced motion, once the share actions show, no star but the drifting sky is over them", () => {
  for (const { name, recap } of [{ name: "sample", recap: sampleRecap() }, ...edgeRecaps()])
    for (const shape of ["portrait", "wide"] as Shape[]) {
      const c = contextOf(recap as never);
      const s9 = playStory(c, shape).played.card as any;
      for (const t of [commandAt(true), commandAt(true) + 100]) {
        const f = makeBuf(c.d.n);
        s9.plan[0].beat.fill(t, f, true);
        let over = 0;
        for (let i = 0; i < c.d.n; i++) if (f.a[i] >= 0.01 && !s9.probe.sky(i) && (shape === "portrait" ? f.y[i] >= 1520 : f.x[i] >= 980 && f.y[i] > 815)) over++;
        expect([name, shape, t, over]).toEqual([name, shape, t, 0]);
      }
    }
  // Plays the whole story for every edge recap in both shapes; 5 s is too tight on a loaded runner.
}, 30_000);

function recordCard(recap: unknown, shape: CardShape) {
  const c = contextOf(recap as never);
  const rects: [number, number, number, number][] = [];
  const base = blankContext();
  const ctx = new Proxy(base, {
    get(target, key) {
      if (key === "fillRect") return (x: number, y: number, w: number, h: number) => rects.push([x, y, w, h]);
      return Reflect.get(target, key);
    },
  }) as CanvasRenderingContext2D;
  audit.on = true;
  audit.draws.length = 0;
  audit.wraps.length = 0;
  drawCardType(ctx, c, shape);
  const draws = audit.draws.map((d) => ({
    s: d.s,
    x0: d.x0,
    x1: d.x1,
    cx: (d.x0 + d.x1) / 2,
    y: Math.round(d.y0 + (d.y1 - d.y0) * 0.78),
    size: Math.round(d.y1 - d.y0),
  }));
  audit.on = false;
  return { draws, rects, alt: cardAltText(c, shape) };
}

test("wide, feed and story share cards match render-native/src/card.rs geometry and baselines", () => {
  const sample = sampleRecap();
  expect(CARD_SPECS.wide).toMatchObject({ width: 1200, height: 675, center: [310, 337], radius: 185 });
  expect(CARD_SPECS.feed).toMatchObject({ width: 1080, height: 1350, center: [540, 350], radius: 185 });
  expect(CARD_SPECS.story).toMatchObject({ width: 1080, height: 1920, center: [540, 560], radius: 270 });

  const wide = recordCard(sample, "wide");
  expect(wide.rects).toEqual([[600, 438, 550, 1]]);
  expect(wide.draws.map((d) => [d.s, Math.round(d.x0), d.y])).toEqual([
    ["The Conductor", 600, 120],
    ["You kept a whole section playing at once.", 600, 160],
    ["188", 600, 330],
    ["hours without you", 600, 366],
    ["21", 885, 330],
    ["agents at once", 885, 366],
    ["agent work since 8 Oct", 600, 404],
    ["while you were away · 2026", 600, 516],
    ["npx wywa", 629, 600],
  ]);

  const feed = recordCard(sample, "feed");
  expect(feed.rects).toEqual([
    [90, 812, 900, 1],
    [90, 1100, 900, 1],
  ]);
  expect(feed.draws.map((d) => [d.s, Math.round(d.cx), d.y])).toEqual([
    ["The Conductor", 540, 715],
    ["You kept a whole section playing at once.", 540, 769],
    ["188", 300, 960],
    ["hours without you", 300, 1016],
    ["21", 780, 960],
    ["agents at once", 780, 1016],
    ["agent work since 8 Oct", 540, 1062],
    ["while you were away · 2026", 540, 1190],
    ["npx wywa", 540, 1294],
  ]);

  const story = recordCard(sample, "story");
  expect(story.rects).toEqual([
    [90, 1170, 900, 1],
    [90, 1570, 900, 1],
  ]);
  expect(story.draws.map((d) => [d.s, Math.round(d.cx), d.y])).toEqual([
    ["The Conductor", 540, 1065],
    ["You kept a whole section playing at once.", 540, 1129],
    ["188", 300, 1390],
    ["hours without you", 300, 1446],
    ["21", 780, 1390],
    ["agents at once", 780, 1446],
    ["agent work since 8 Oct", 540, 1508],
    ["while you were away · 2026", 540, 1690],
    ["npx wywa", 540, 1826],
  ]);
});

test("every card shape stays free of personal text and handles single-stat and period edge cases", () => {
  const sample = sampleRecap();
  const projects = [...new Set((sample.projects ?? []).map((p) => p.label))].filter((l) => l.length >= 3);
  expect(projects.length).toBeGreaterThan(0);
  for (const shape of CARD_SHAPES) {
    const rec = recordCard(sample, shape);
    const all = `${rec.draws.map((d) => d.s).join("\n")}\n${rec.alt}`;
    for (const p of projects) expect(all.includes(p)).toBe(false);
  }

  const promptsOnly = edgeRecaps().find((c) => c.name === "prompts-only")!.recap;
  for (const shape of ["feed", "story"] as const) {
    const rec = recordCard(promptsOnly, shape);
    const num = rec.draws.find((d) => d.s === "6,064")!;
    expect(Math.round(num.cx)).toBe(540);
  }

  const base = sample as any;
  expect(cardBrandAndPeriod({ ...base, period: { from: "2026-10-08", to: "2026-10-08" } })).toBe("while you were away · 8 Oct 2026");
  expect(cardBrandAndPeriod({ ...base, period: { from: "2026-01-01", to: "0000-01-01" } })).toBe("while you were away");
  expect(cardBrandAndPeriod({ ...base, period: { from: "", to: "" } })).toBe("while you were away");
});

test("a poisoned drop recap never leaks unknown archetype id, evidence, project labels or malformed coverage into any card", () => {
  const sample = sampleRecap() as any;
  const marker = "MOONLIT ORCHARD";
  const poisoned = {
    ...sample,
    coverage: { ...sample.coverage, partial: true, agentWorkFrom: "2026-MOONLIT-ORCHARD" },
    agentWork: { ...sample.agentWork, longestRun: { ...sample.agentWork.longestRun, projectLabel: marker } },
    projects: (sample.projects ?? []).map((p: any) => ({ ...p, label: marker })),
    archetype: {
      ...sample.archetype,
      id: "moonlit-orchard",
      evidence: [{ label: marker, value: marker }],
    },
  };
  expect(nameAndTag(poisoned, ["188", "21"])).toEqual({
    name: "Your constellation",
    tag: "258 active days · 412 sessions",
  });
  for (const shape of CARD_SHAPES) {
    const rec = recordCard(poisoned, shape);
    const all = `${rec.draws.map((d) => d.s).join("\n")}\n${rec.alt}`.toLowerCase();
    expect(all.includes("moonlit")).toBe(false);
    expect(all.includes("orchard")).toBe(false);
    expect(rec.draws[0].s).toBe("Your constellation");
    expect(rec.draws.some((d) => d.s.startsWith("agent work since"))).toBe(false);
    expect(rec.alt.includes("Your constellation")).toBe(true);
  }
});

test("impossible calendar dates, contradictory activeDays, poisoned timestamps/sources and constellation evidence never crash or leak", () => {
  const sample = sampleRecap() as any;
  const badCal = {
    ...sample,
    period: { ...sample.period, from: "2026-10-08", to: "2026-10-08" },
    totals: { ...sample.totals, activeDays: 258, sessions: 412 },
    coverage: { ...sample.coverage, partial: true, agentWorkFrom: "2026-99-99" },
    fleet: { ...sample.fleet, peakParallel: { ...sample.fleet.peakParallel, at: "2026-10-08TCEDAR:15" } },
    agentWork: { ...sample.agentWork, longestRun: { ...sample.agentWork.longestRun, source: "MOONLIT ORCHARD" } },
    archetype: {
      ...sample.archetype,
      id: "foreman",
      evidence: [
        { label: "Secret", value: "CEDAR HARBOR" },
        { label: "Most at once", value: "CEDAR" },
        { label: "Most at once", value: "21" },
      ],
    },
  };
  const c = contextOf(badCal);
  expect(c.d.coverage.label).toBe("");
  expect(c.d.coverage.from).toBe("");

  const facts = readConstellationFacts(c);
  expect(facts.evidence).toEqual([{ label: "Most at once", value: "21" }]);

  const unknownArch = { ...badCal, coverage: { ...badCal.coverage, agentWorkFrom: "2026-02-31" }, archetype: { ...badCal.archetype, id: "unknown-archetype" } };
  expect(nameAndTag(unknownArch, ["188", "21"])).toEqual({
    name: "Your constellation",
    tag: "412 sessions",
  });
  expect(readConstellationFacts(contextOf(unknownArch)).evidence).toEqual([]);
  for (const shape of CARD_SHAPES) {
    const rec = recordCard(unknownArch, shape);
    expect(rec.draws.some((d) => d.s.startsWith("agent work since"))).toBe(false);
    expect(rec.draws.some((d) => d.s.includes("258 active days"))).toBe(false);
    expect(rec.draws.some((d) => d.s === "412 sessions")).toBe(true);
  }

  // Whole-timestamp validation rejects invalid seconds, offsets, non-leap Feb 29, and trailing garbage.
  expect(F.validClock("2026-10-08T15:15:99+99:99")).toBeNull();
  expect(F.validClock("2026-10-08T15:15:00+25:00")).toBeNull();
  expect(F.validClock("2026-10-08T15:15:00-00:60")).toBeNull();
  expect(F.validClock("2026-02-29T23:59:59Z")).toBeNull();
  expect(F.validClock("2026-10-08T15:15GARBAGE")).toBeNull();
  expect(F.validClock("2024-02-29T23:59:59.250-05:00")).toEqual({ h: 23, m: 59 });
  expect(F.validClock("2026-10-08T15:15:00Z")).toEqual({ h: 15, m: 15 });
  expect(F.validClock("2026-10-08T15:15")).toEqual({ h: 15, m: 15 });

  // Trust omits invalid coverage date instead of drawing "interruptions since 1 Jan"; Run omits poisoned timestamps instead of 00:00 / 1 January.
  const badRunAndTrust = {
    ...sample,
    coverage: { ...sample.coverage, partial: true, agentWorkFrom: "2026-02-31" },
    agentWork: {
      ...sample.agentWork,
      longestRun: { ...sample.agentWork.longestRun, startedAt: "2026-10-08T15:15:99+99:99", endedAt: undefined },
    },
  };
  const played = playStory(contextOf(badRunAndTrust), "portrait");
  const drawLines = (beat: any, ms: number) => {
    const ctx = blankContext();
    audit.on = true;
    audit.draws.length = 0;
    beat.text({ ctx, hide: true, rm: true }, ms, 1);
    const out = audit.draws.map((d) => d.s);
    audit.on = false;
    return out;
  };
  const trustBeat = played.plan.find((b) => b.scene === "trust")!;
  const trustLines = drawLines(trustBeat.beat, trustBeat.ms);
  expect(trustLines.some((s) => /1 Jan|interruptions since/i.test(s))).toBe(false);

  const runBeat = played.plan.find((b) => b.scene === "out")!;
  const runLines = drawLines(runBeat.beat, runBeat.ms);
  expect(runLines.some((s) => /15:15|00:00|1 January/.test(s))).toBe(false);

  const badStartValidEnd = {
    ...badRunAndTrust,
    agentWork: {
      ...badRunAndTrust.agentWork,
      longestRun: { ...badRunAndTrust.agentWork.longestRun, startedAt: "2026-02-31T00:00:00Z", endedAt: "2026-10-08T03:10:00Z" },
    },
  };
  const playedEnd = playStory(contextOf(badStartValidEnd), "portrait");
  const runEndBeat = playedEnd.plan.find((b) => b.scene === "out")!;
  const runEndLines = drawLines(runEndBeat.beat, runEndBeat.ms);
  expect(runEndLines.some((s) => /1 January|00:00/.test(s))).toBe(false);
  expect(runEndLines.some((s) => s.includes("8 October, 03:10"))).toBe(true);

  const crossMidnightPoisonStart = {
    ...badRunAndTrust,
    agentWork: {
      ...badRunAndTrust.agentWork,
      longestRun: { ...badRunAndTrust.agentWork.longestRun, startedAt: "2026-10-08TCEDAR:15", endedAt: "2026-10-09T00:15:00+05:30" },
    },
  };
  const playedCross = playStory(contextOf(crossMidnightPoisonStart), "portrait");
  const crossBeat = playedCross.plan.find((b) => b.scene === "out")!;
  const crossLines = drawLines(crossBeat.beat, crossBeat.ms);
  expect(crossLines.some((s) => s.includes("9 October, 00:15"))).toBe(true);
  expect(crossLines.some((s) => s.includes("8 October · 00:15"))).toBe(false);
});

test("large counts fit inside their columns without clipping or overlapping in Wide, Feed and Story", () => {
  const sample = sampleRecap() as any;
  const cases = [
    {
      name: "million",
      recap: {
        ...sample,
        totals: { ...sample.totals, prompts: 7_654_321 },
        agentWork: { ...sample.agentWork, minutes: 180_000, minutesAlone: 0 },
        fleet: { ...sample.fleet, peakParallel: { ...sample.fleet.peakParallel, sessions: 1 } },
      },
      nums: ["7,654,321", "3,000"],
    },
    {
      name: "giant",
      recap: {
        ...sample,
        agentWork: { ...sample.agentWork, minutes: 999_999_999_999_999, minutesAlone: 882_345_678_901_234 },
        fleet: { ...sample.fleet, peakParallel: { ...sample.fleet.peakParallel, sessions: 712_345_678_901_234 } },
      },
      nums: ["14,705,761,315,021", "712,345,678,901,234"],
    },
  ];
  for (const tc of cases) {
    for (const shape of CARD_SHAPES) {
      const spec = CARD_SPECS[shape];
      const rec = recordCard(tc.recap, shape);
      const a = rec.draws.find((d) => d.s === tc.nums[0])!;
      const b = rec.draws.find((d) => d.s === tc.nums[1])!;
      expect([tc.name, shape, !!a && !!b]).toEqual([tc.name, shape, true]);
      expect(a.x0).toBeGreaterThanOrEqual(20);
      expect(b.x1).toBeLessThanOrEqual(spec.width - 20);
      expect(a.x1).toBeLessThan(b.x0 - 10);
      if (shape !== "wide") {
        expect(Math.abs(a.cx - 300)).toBeLessThanOrEqual(2);
        expect(Math.abs(b.cx - 780)).toBeLessThanOrEqual(2);
        expect(a.x1 - a.x0).toBeLessThanOrEqual(422);
        expect(b.x1 - b.x0).toBeLessThanOrEqual(422);
      } else {
        expect(a.x1 - a.x0).toBeLessThanOrEqual(262);
        expect(b.x1 - b.x0).toBeLessThanOrEqual(262);
      }
    }
  }
});

test("multi-machine recaps show the machine count on the opening sky and card brand without host names", () => {
  const sample = sampleRecap();
  expect(cardBrandAndPeriod(sample as never)).toBe("while you were away · 2026");
  const single = { ...sample, engine: { ...sample.engine, machines: 1 } };
  expect(cardBrandAndPeriod(single as never)).toBe("while you were away · 2026");
  const merged = { ...sample, engine: { ...sample.engine, machines: 3 } };
  expect(cardBrandAndPeriod(merged as never)).toBe("while you were away · 2026 · 3 machines");
  const wide = recordCard(merged, "wide");
  expect(wide.draws.some((d) => d.s === "while you were away · 2026 · 3 machines")).toBe(true);
  const c = contextOf(merged as never);
  const titleBeat = playStory(c, "wide").plan[0].beat;
  const ctx = blankContext();
  audit.on = true;
  audit.draws.length = 0;
  audit.wraps.length = 0;
  titleBeat.text({ ctx, hide: false, rm: true }, 900, 1);
  const titleWords = audit.draws.map((d) => d.s);
  audit.on = false;
  expect(titleWords).toContain("2026 · 3 machines");
});

test("T.clip accounts for letterSpacing tracking and wide end card fits multi-machine brand without clipping", async () => {
  const T = await import("../src/type");
  let letterSpacing = "0px";
  let fontSize = 44;
  const ctx = {
    get letterSpacing() {
      return letterSpacing;
    },
    set letterSpacing(v: string) {
      letterSpacing = v;
    },
    set font(v: string) {
      const m = /(\d+(?:\.\d+)?)px/.exec(v);
      if (m) fontSize = Number(m[1]);
    },
    measureText(s: string) {
      const sp = Number.parseFloat(letterSpacing) || 0;
      const width = s.length * (fontSize * 0.55) + Math.max(0, s.length - 1) * sp;
      return { width, actualBoundingBoxAscent: fontSize * 0.72, actualBoundingBoxDescent: fontSize * 0.22 };
    },
  } as unknown as CanvasRenderingContext2D;

  const str = "while you were away · 2026 · 12 machines";
  const clipped = T.clip(ctx, str, 44, 300, 690, false, 0.04);
  expect(T.measure(ctx, clipped, 44, 300, 0.04)).toBeLessThanOrEqual(690);
  // Ignoring tracking leaves the clipped string wider than the column once tracking is applied.
  const untracked = T.clip(ctx, str, 44, 300, 690, false, 0);
  expect(T.measure(ctx, untracked, 44, 300, 0.04)).toBeGreaterThan(690);
  expect(clipped.length).toBeLessThan(untracked.length);

  // At min=28, 2 machines and 12 machines both shrink to fit inside 700 px without ellipsis.
  for (const machines of [2, 12]) {
    const line = `while you were away · 2026 · ${machines} machines`;
    const fitted = T.fitLine(ctx, line, 78, 28, 300, 700, 0.02);
    expect(fitted.s).toBe(line);
    expect(T.measure(ctx, fitted.s, fitted.size, 300, 0.02)).toBeLessThanOrEqual(700);
  }
});
