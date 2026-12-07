import { expect, test } from "bun:test";
import { edgeRecaps, sampleRecap } from "../../fixtures/gen";
import type { Shape } from "../src/beats";
import { canvasName, Narrator, newWords, sayOf, textOf, type Told } from "../src/access";
import { planStory } from "../src/scenes";
import { contextOf, tellerOf, textsOf, timelineOf } from "../src/story";
import { synthesize } from "../../share-link/shared/synthesis.mjs";
import { itemsOf, phrases, settledAt, spoken } from "../src/words";
import { syntheticInsights } from "../scripts/insights-fixture";
import { yearRecaps } from "../scripts/year-fixtures";
import { blankContext, said } from "./drawn";

/**
 * A screen reader gets the story only as text (the canvas draws every fact). These hold that text to the canvas: every
 * string a beat draws once settled is in the text for that beat, the live region says each beat once with its final
 * numbers, and the canvas's name follows the scene.
 */
const cases = [{ name: "sample", recap: sampleRecap() }, ...edgeRecaps(), ...yearRecaps().map(({ name, recap }) => ({ name, recap }))];

/**
 * The last recap's plans, kept while a loop stays on it (its shapes, motion and options) and let go when it moves on:
 * a test process never holds every fixture's plans at once (scripts/unit-tests.ts holds it under a memory limit).
 */
let planned: { recap: unknown; byShape: Partial<Record<Shape, ReturnType<typeof planStory>>> } | null = null;
function planFor(recap: unknown, shape: Shape) {
  if (planned?.recap !== recap) planned = { recap, byShape: {} };
  return (planned.byShape[shape] ??= planStory(contextOf(recap as never), shape));
}

function teller(recap: unknown, shape: Shape, rm: boolean, o: { hide?: boolean; notes?: boolean } = {}) {
  const plan = planFor(recap, shape);
  const timeline = timelineOf(plan);
  const drawn = textsOf(timeline, synthesize(recap));
  if (o.notes) drawn.fromStart(syntheticInsights(recap, "access-test"));
  const told = tellerOf(plan, blankContext(), () => ({ hidePersonal: !!o.hide, reducedMotion: rm }), timeline, drawn);
  /** The scene note beat `bi` draws, on its scene's last beat. */
  const noteOf = (bi: number) => drawn.envOf(bi, blankContext(), { hidePersonal: !!o.hide, reducedMotion: rm }).note ?? null;
  return { plan, told, noteOf };
}

/** The accessible text with beat `bi` on screen: the region's scenes so far, as one string. */
const textFor = (told: Told, bi: number) => textOf(told, bi).flatMap((s) => [s.title, ...s.beats.flat()]).join("\n");

for (const shape of ["portrait", "wide"] as Shape[])
  test(`every string drawn at a beat's settled frame is in the accessible text for that beat (${shape})`, () => {
    const missing: string[] = [];
    for (const { name, recap } of cases)
      for (const rm of [false, true]) {
        const { plan, told } = teller(recap, shape, rm);
        plan.forEach((p, bi) => {
          const text = textFor(told, bi);
          for (const s of said(p.beat, settledAt(p.ms), rm)) if (!text.includes(s)) missing.push(`${name} ${p.id}${rm ? " rm" : ""}: ${JSON.stringify(s)}`);
        });
      }
    expect(missing).toEqual([]);
  }, 60_000);

/** Whether `say` holds the number `s` as a number of its own, not as part of another ("2" in "2026"). */
const holds = (say: string, s: string) => new RegExp(`(?<![\\d,.])${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\d,.])`).test(say);

/** Plays the story straight through, a frame every 16 ms, and keeps what the live region is given and when. */
function narrate(told: Told, playing = true) {
  const n = new Narrator(told);
  const out: { bi: number; t: number; say: string }[] = [];
  const end = told.beats[told.beats.length - 1].end;
  for (let t = 0; t <= end; t += 16) {
    const say = n.tick(t, playing);
    if (say) out.push({ bi: told.beatAt(t), t, say });
  }
  return out;
}

test("live announcements carry final values only, once per beat, and nothing while paused", () => {
  const bad: string[] = [];
  for (const { name, recap } of cases.slice(0, 20))
    for (const rm of [false, true]) {
      const { plan, told, noteOf } = teller(recap, "portrait", rm);
      const said1 = narrate(told);
      if (said1.map((x) => x.bi).join() !== plan.map((_, bi) => bi).filter((bi) => sayOf(told, bi).length).join()) bad.push(`${name}${rm ? " rm" : ""}: beats said ${said1.map((x) => plan[x.bi].id).join(",")}`);
      for (const { bi, t, say } of said1) {
        const p = plan[bi];
        if (say !== spoken(sayOf(told, bi))) bad.push(`${name} ${p.id}: said ${JSON.stringify(say)}`);
        const now = said(p.beat, t - told.beats[bi].start, rm, noteOf(bi));
        const final = said(p.beat, settledAt(p.ms), false, noteOf(bi));
        for (const s of final) if (/\d/.test(s) && !now.includes(s)) bad.push(`${name} ${p.id}${rm ? " rm" : ""}: said at ${t - told.beats[bi].start} ms before ${JSON.stringify(s)} was drawn`);
        for (let k = 0; k < t - told.beats[bi].start; k += 100)
          // Only the frame's words count up; the lines said only in the text version (`Told.more`) are never drawn.
          for (const s of said(p.beat, k, rm, noteOf(bi))) if (/\d/.test(s) && !final.some((f) => holds(f, s)) && holds(spoken(newWords(told, bi)), s)) bad.push(`${name} ${p.id}: said a count on its way up, ${JSON.stringify(s)}`);
      }
      if (narrate(told, false).length) bad.push(`${name}: spoke while paused`);
    }
  expect(bad).toEqual([]);
}, 60_000);

test("a beat played again after a step back is said again; a beat skipped past is never said", () => {
  for (const rm of [false, true]) {
    const { told } = teller(sampleRecap(), "portrait", rm);
    const n = new Narrator(told);
    const at = (bi: number) => told.beats[bi].start + told.settleMs(bi) + 1;
    expect(n.tick(at(2), true)).not.toBeNull();
    expect(n.tick(at(2) + 16, true)).toBeNull();
    const again = [n.tick(told.beats[2].start, true), n.tick(at(2), true)].filter(Boolean);
    expect(again.length).toBe(1);
    const heard: number[] = [];
    for (let t = at(5); t <= told.beats[told.beats.length - 1].end; t += 16) if (n.tick(t, true)) heard.push(told.beatAt(t));
    expect(heard).not.toContain(3);
    expect(heard).not.toContain(4);
    expect(heard[0]).toBe(5);
  }
});

test("built again at another shape, the narrator goes on without saying a beat twice", () => {
  const { told: portrait } = teller(sampleRecap(), "portrait", false);
  const { told: wide } = teller(sampleRecap(), "wide", false);
  const n = new Narrator(portrait);
  const at = portrait.beats[3].start + portrait.settleMs(3) + 1;
  expect(n.tick(at, true)).not.toBeNull();
  n.rebind(wide, at + 16);
  for (let t = at + 16; t < wide.beats[wide.beatAt(at)].end; t += 16) expect(n.tick(t, true)).toBeNull();
});

const labels = (recap: any) => [...new Set([...(recap.projects ?? []).map((p: any) => p.label), recap.agentWork?.longestRun?.projectLabel])].filter((l) => typeof l === "string" && l.length >= 3);

test("hide personal text reaches the words: no project's name, its stand-in instead, and the rules' own scene notes", () => {
  const recap = sampleRecap();
  const all = (hide: boolean, notes = false) => {
    const { told } = teller(recap, "portrait", false, { hide, notes });
    return told.beats.flatMap((_, bi) => told.words(bi)).join("\n");
  };
  const names = labels(recap);
  expect(names.length).toBeGreaterThan(0);
  expect(names.filter((l) => all(false).includes(l)).length).toBeGreaterThan(0);
  expect(names.filter((l) => all(true).includes(l))).toEqual([]);
  const agent = Object.values(syntheticInsights(recap, "access-test").scenes).flatMap((x) => (x?.text ? [x.text] : []));
  expect(agent.filter((l) => all(false, true).includes(l)).length).toBe(agent.length);
  expect([agent.filter((l) => all(true, true).includes(l)), names.filter((l) => all(true, true).includes(l))]).toEqual([[], []]);
  expect(all(true)).toContain("Project A");
});

test("the smarter mode's scene notes are drawn on their scenes' last beats, so Read as text says each there and only there", () => {
  const recap = sampleRecap();
  const notes = syntheticInsights(recap, "access-test");
  for (const rm of [false, true]) {
    const { told } = teller(recap, "portrait", rm, { notes: true });
    const lines = Object.entries(notes.scenes).filter(([, x]) => x?.text) as [string, { text: string }][];
    expect(lines.length).toBeGreaterThan(0);
    for (const [scene, { text }] of lines) {
      const last = told.beats.findLastIndex((b) => b.scene === scene);
      const at = told.beats.flatMap((_, bi) => (told.words(bi).some((w) => w.includes(text)) ? [told.beats[bi].id] : []));
      expect([scene, rm, at]).toEqual([scene, rm, [told.beats[last].id]]);
      expect([scene, textOf(told, last, last).flatMap((s) => s.beats.flat()).some((l) => l.includes(text))]).toEqual([scene, true]);
    }
    const { told: plain } = teller(recap, "portrait", rm);
    const text = textOf(plain).flatMap((s) => s.beats.flat()).join("\n");
    expect(lines.filter(([, x]) => text.includes(x.text))).toEqual([]);
  }
});
test("the text up to a beat is the story's first scenes, and adding beats from there gives the same text", () => {
  const { told } = teller(sampleRecap(), "portrait", false);
  const flat = (x: { title: string; beats: string[][] }[]) => x.flatMap((s) => [s.title, ...s.beats.flat()]).filter(Boolean);
  for (let bi = 0; bi < told.beats.length; bi++) {
    const upTo = textOf(told, bi);
    expect(upTo.map((s) => s.title)).toEqual(told.scenes.slice(0, told.scenes.findIndex((s) => s.id === told.beats[bi].scene) + 1).map((s) => s.title));
    if (bi) expect([...flat(textOf(told, bi - 1)), ...flat(textOf(told, bi, bi))]).toEqual(flat(upTo));
  }
});

test("a paused story, and a beat already said, look at no beat's words", () => {
  const { told } = teller(sampleRecap(), "portrait", false);
  let looked = 0;
  const counted: Told = { ...told, settleMs: (bi) => (looked++, told.settleMs(bi)), words: (bi) => (looked++, told.words(bi)) };
  const n = new Narrator(counted);
  const at = told.beats[1].start + told.settleMs(1) + 1;
  for (let t = 0; t < at; t += 16) n.tick(t, false);
  expect(looked).toBe(0);
  expect(n.tick(at, true)).not.toBeNull();
  looked = 0;
  for (let t = at + 16; t < told.beats[1].end; t += 16) n.tick(t, true);
  expect(looked).toBe(0);
});

test("a line said, then made untrue by Hide personal text or notes turned off, is stale once; other changes leave it", () => {
  const recap = sampleRecap();
  const plan = planStory(contextOf(recap as never), "portrait");
  const timeline = timelineOf(plan);
  const drawn = textsOf(timeline, synthesize(recap));
  const o = { hidePersonal: false, reducedMotion: false };
  const told = tellerOf(plan, blankContext(), () => o, timeline, drawn);
  const sayBeat = (n: Narrator, id: string) => {
    const bi = told.beats.findIndex((b) => b.id === id);
    return n.tick(told.beats[bi].start + told.settleMs(bi) + 1, true);
  };
  const hide = new Narrator(told);
  expect(sayBeat(hide, "projects")).toContain("lantern-field");
  o.reducedMotion = true;
  expect(hide.stale()).toBe(false);
  o.hidePersonal = true;
  expect(hide.stale()).toBe(true);
  expect(hide.stale()).toBe(false);

  o.hidePersonal = false;
  o.reducedMotion = false;
  const notes = syntheticInsights(recap, "stale-test");
  drawn.fromStart(notes);
  const off = new Narrator(told);
  expect(sayBeat(off, "trust")).toContain("14–22% of your messages corrected an agent");
  drawn.fromStart(null);
  expect(off.stale()).toBe(true);
});

test("labels make a list only with their own kind, and compact numbers run into their label", () => {
  const draw = (s: string) => ({ s, y0: 0, y1: 26 });
  expect(itemsOf(["Nov", "Oct", "Sep", "you", "your agents"].map(draw), [])).toEqual(["Nov, Oct, Sep", "you", "your agents"]);
  expect(itemsOf(["you", "08:00", "12:00", "20:00"].map(draw), [])).toEqual(["you", "08:00, 12:00, 20:00"]);
  expect(phrases(["1.5M", "prompts you sent this year."])).toEqual(["1.5M prompts you sent this year."]);
  expect(phrases(["2B", "tool calls."])).toEqual(["2B tool calls."]);
});

test("the canvas's name changes with each scene and holds within it", () => {
  for (const { name, recap } of cases.slice(0, 12)) {
    const { told } = teller(recap, "portrait", false);
    const names = told.scenes.map((s) => canvasName(told, s.startMs));
    expect(new Set(names).size, name).toBe(told.scenes.length);
    told.scenes.forEach((s, k) => expect(names[k]).toStartWith(s.title));
    told.beats.forEach((b) => expect(canvasName(told, b.end - 1)).toBe(canvasName(told, b.start)));
  }
});
