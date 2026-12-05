import { expect, test } from "bun:test";
import { edgeRecaps, sampleRecap } from "../../fixtures/gen";
import type { Shape } from "../src/beats";
import { canvasName, Narrator, newWords, sayOf, textOf, type Told } from "../src/access";
import { planStory } from "../src/scenes";
import { contextOf, tellerOf, textsOf, timelineOf } from "../src/story";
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
  const drawn = textsOf(timeline);
  if (o.notes) drawn.notesBy.fill(syntheticInsights(recap, "access-test"));
  return { plan, told: tellerOf(plan, blankContext(), () => ({ hidePersonal: !!o.hide, reducedMotion: rm }), timeline, drawn) };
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
      const { plan, told } = teller(recap, "portrait", rm);
      const said1 = narrate(told);
      if (said1.map((x) => x.bi).join() !== plan.map((_, bi) => bi).filter((bi) => sayOf(told, bi).length).join()) bad.push(`${name}${rm ? " rm" : ""}: beats said ${said1.map((x) => plan[x.bi].id).join(",")}`);
      for (const { bi, t, say } of said1) {
        const p = plan[bi];
        if (say !== spoken(sayOf(told, bi))) bad.push(`${name} ${p.id}: said ${JSON.stringify(say)}`);
        const now = said(p.beat, t - told.beats[bi].start, rm);
        const final = said(p.beat, settledAt(p.ms), false);
        for (const s of final) if (/\d/.test(s) && !now.includes(s)) bad.push(`${name} ${p.id}${rm ? " rm" : ""}: said at ${t - told.beats[bi].start} ms before ${JSON.stringify(s)} was drawn`);
        for (let k = 0; k < t - told.beats[bi].start; k += 100)
          // Only the frame's words count up; the lines said only in the text version (`Told.more`) are never drawn.
          for (const s of said(p.beat, k, rm)) if (/\d/.test(s) && !final.some((f) => holds(f, s)) && holds(spoken(newWords(told, bi)), s)) bad.push(`${name} ${p.id}: said a count on its way up, ${JSON.stringify(s)}`);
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

test("hide personal text reaches the words: no project's name, its stand-in instead", () => {
  const recap = sampleRecap();
  const all = (hide: boolean) => {
    const { told } = teller(recap, "portrait", false, { hide });
    return told.beats.flatMap((_, bi) => told.words(bi)).join("\n");
  };
  const names = labels(recap);
  expect(names.length).toBeGreaterThan(0);
  expect(names.filter((l) => all(false).includes(l)).length).toBeGreaterThan(0);
  expect(names.filter((l) => all(true).includes(l))).toEqual([]);
  expect(all(true)).toContain("Project A");
});

test("the smarter mode's scene notes reach the text version after their scene, and never a frame's words", () => {
  const recap = sampleRecap();
  const notes = syntheticInsights(recap, "access-test");
  const { told } = teller(recap, "portrait", false, { notes: true });
  const words = told.beats.flatMap((_, bi) => told.words(bi)).join("\n");
  const text = textOf(told).flatMap((s) => [s.title, ...s.beats.flat()]).join("\n");
  const lines = Object.values(notes.scenes).map((x) => (typeof x === "string" ? x : x?.text)).filter((x): x is string => !!x);
  expect(lines.length).toBeGreaterThan(0);
  // A note that only repeats numbers its scene has said stays in the drawer, so the text says each count once.
  expect(lines.filter((l) => !text.includes(l))).toEqual(["At the peak, 21 agents worked at once.", "You stopped an agent mid-turn 61 times."]);
  expect(lines.filter((l) => words.includes(l))).toEqual([]);
  const { told: plain } = teller(recap, "portrait", false);
  expect(lines.filter((l) => textOf(plain).flatMap((s) => s.beats.flat()).join("\n").includes(l))).toEqual([]);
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
  const drawn = textsOf(timeline);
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
  drawn.notesBy.fill(notes);
  const off = new Narrator(told);
  expect(sayBeat(off, "trust")).toContain("14–22% of your messages corrected an agent");
  drawn.notesBy.fill(null);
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
