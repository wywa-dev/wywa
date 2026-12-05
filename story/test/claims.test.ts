import { expect, setDefaultTimeout, test } from "bun:test";
import { buildFactsPack } from "../../cli/lib/agent/facts-pack.js";
import { groundInsights } from "../../cli/lib/agent/grounding.js";
import { edgeRecaps, sampleRecap } from "../../fixtures/gen";
import type { Recap } from "../../schema/recap";
import { layoutFixtures } from "../scripts/layout-fixtures";
import { newTools } from "../scripts/engine-fields";
import { syntheticInsights } from "../scripts/insights-fixture";
import { Narrator, textOf } from "../src/access";
import type { Shape } from "../src/beats";
import { NOTE_SCENES, notesFor, type AgentInsights, type NoteScene } from "../src/insights";
import { planStory } from "../src/scenes";
import { contextOf, tellerOf, textsOf, timelineOf } from "../src/story";
import { blankContext } from "./drawn";

function readNotes(recap: Recap, shape: Shape, notes: AgentInsights) {
  const plan = planStory(contextOf(recap), shape);
  const timeline = timelineOf(plan);
  const drawn = textsOf(timeline);
  drawn.notesBy.fill(notesFor({ state: "ready", data: notes }, notes.recap.hash));
  const story = tellerOf(plan, blankContext(), () => ({ hidePersonal: false, reducedMotion: false }), timeline, drawn);
  const text = textOf(story);
  const narrator = new Narrator(story);
  const live = story.beats.map((beat, i) => narrator.tick(beat.start + story.settleMs(i), true));
  const sections = new Map(story.scenes.map(({ id, title }) => [id, text.find((s) => s.title === title)!.beats.flat()]));
  return {
    sections,
    note: (scene: NoteScene, line: string) => ({
      text: sections.get(scene)?.includes(line) ?? false,
      live: story.beats.some((beat, i) => beat.scene === scene && live[i]?.includes(line)),
    }),
  };
}

function grounded(recap: Recap, scene: NoteScene, template: string) {
  const notes = syntheticInsights(recap, "claims");
  const pack = buildFactsPack(recap, 0, "claude");
  const note = groundInsights({ scenes: { [scene]: { text: template, personal: false } } }, pack, recap, notes.recap).scenes[scene];
  expect(note).not.toBeNull();
  return { ...notes, scenes: { ...notes.scenes, [scene]: note } };
}

const edge = (name: string) => edgeRecaps().find((fixture) => fixture.name === name)!.recap;
const shapes = ["wide", "portrait"] as const;
setDefaultTimeout(120_000);
const kept = { text: true, live: true };
const skipped = { text: false, live: false };

test("Trust keeps the 22% agent-message share alongside the correction estimate", () => {
  const recap = edge("t3-only");
  const notes = grounded(recap, "trust", "The records show {voices.agentShareHighPct}.");
  const line = "The records show 22% of messages from agents at maximum.";
  expect(notes.scenes.trust?.text).toBe(line);
  for (const shape of shapes) expect(readNotes(recap, shape, notes).note("trust", line)).toEqual(kept);
});

test("Sky keeps the overnight hours when they round to the same count as hours alone", () => {
  const recap = sampleRecap();
  recap.agentWork.minutesAloneOvernight = recap.agentWork.minutesAlone - 12;
  const notes = grounded(recap, "sky", "Your agents logged {agentWork.hoursAloneOvernight}.");
  const line = "Your agents logged 188 hours alone overnight.";
  expect(notes.scenes.sky?.text).toBe(line);
  for (const shape of shapes) expect(readNotes(recap, shape, notes).note("sky", line)).toEqual(kept);
});

test("Clock says the overnight hours once when its note restates them in other words", () => {
  const recap = sampleRecap();
  const notes = grounded(recap, "clock", "Your agents logged {agentWork.hoursAloneOvernight}.");
  const line = "Your agents logged 34 hours alone overnight.";
  expect(notes.scenes.clock?.text).toBe(line);
  for (const shape of shapes) expect(readNotes(recap, shape, notes).note("clock", line)).toEqual(skipped);
});

test("Trust deduplicates the recorded total and keeps a November count of 97", () => {
  const recap = edge("fleet-500");
  const days = recap.rhythm.promptsByDay;
  const november = days.findIndex(({ date }) => date.startsWith("2026-11"));
  expect(november).toBeGreaterThanOrEqual(0);
  recap.trust.interruptions.byDay = days.map((_, i) => i === november ? 97 : 0);
  const scoped = grounded(recap, "trust", "{rhythm.monthly.2026-11.interruptions} in {rhythm.monthly.2026-11.month}.");
  const stock = syntheticInsights(recap, "claims");
  const unstructured = { text: "You stopped an agent mid-turn 97 times.", personal: false };
  expect(scoped.scenes.trust?.text).toBe("97 interruptions in November 2026.");
  for (const shape of shapes) {
    expect(readNotes(recap, shape, stock).note("trust", unstructured.text)).toEqual(skipped);
    expect(readNotes(recap, shape, scoped).note("trust", scoped.scenes.trust!.text)).toEqual(kept);
    for (const trust of [unstructured, { ...unstructured, factKeys: ["trust.interruptions", ""] }]) {
      const notes = { ...stock, scenes: { ...stock.scenes, trust } };
      expect(readNotes(recap, shape, notes).note("trust", trust.text)).toEqual(kept);
    }
  }
});

test("a note is suppressed only if its scene states every fact, including facts on earlier beats", () => {
  const recap = sampleRecap();
  const repeated = grounded(recap, "sky", "You sent {totals.prompts}, and your agents logged {agentWork.hoursAlone}.");
  const distinct = grounded(recap, "sky", "You sent {totals.prompts}, and your agents logged {agentWork.hoursAloneOvernight}.");
  for (const shape of shapes) {
    expect(readNotes(recap, shape, repeated).note("sky", repeated.scenes.sky!.text)).toEqual(skipped);
    expect(readNotes(recap, shape, distinct).note("sky", distinct.scenes.sky!.text)).toEqual(kept);
  }
});

test("Fleet keeps tool session counts and agent-start percentages that share a number with its readout", () => {
  for (const [recap, template, line] of [
    [newTools(sampleRecap()), "OpenCode recorded {sources.opencode.sessions}.", "OpenCode recorded 30 sessions."],
    [edge("fleet-500"), "The recap shows {fleet.wholeSessionsAgentStartedPct}.", "The recap shows 18% of sessions started by agents."],
  ] as const) {
    const notes = grounded(recap, "fleet", template);
    expect(notes.scenes.fleet?.text).toBe(line);
    for (const shape of shapes) expect(readNotes(recap, shape, notes).note("fleet", line)).toEqual(kept);
  }
});

test("Trust keeps the interruption rate alongside a correction range starting at the same percentage", () => {
  const recap = edge("fleet-500");
  recap.trust.interruptions.rate = 0.04;
  const notes = grounded(recap, "trust", "The records show {trust.interruptionRatePct}.");
  notes.corrections = { ...notes.corrections!, lowPct: 4, highPct: 8 };
  const line = "The records show 4% of prompts with an interruption.";
  expect(notes.scenes.trust?.text).toBe(line);
  for (const shape of shapes) expect(readNotes(recap, shape, notes).note("trust", line)).toEqual(kept);
});

test("a note can restate a fact from a transcript-only line", () => {
  const recap = sampleRecap();
  const notes = grounded(recap, "out", "The longest run logged {agentWork.longestRun.toolCalls}.");
  for (const shape of shapes) expect(readNotes(recap, shape, notes).note("out", notes.scenes.out!.text)).toEqual(skipped);
});

test("both readouts agree on stock notes across all 69 layout fixtures and both shapes", () => {
  const fixtures = layoutFixtures();
  expect(fixtures).toHaveLength(69);
  let retained = 0;
  let dropped = 0;
  const errors: string[] = [];
  for (const { name, recap } of fixtures) {
    const notes = syntheticInsights(recap, name);
    for (const shape of shapes) {
      const read = readNotes(recap, shape, notes);
      for (const scene of NOTE_SCENES) {
        const note = notes.scenes[scene];
        const section = read.sections.get(scene);
        if (!note || !section) continue;
        const peak = recap.fleet.peakParallel.sessions.toLocaleString("en-US");
        const commits = recap.shipping?.commitsByAgents ?? 0;
        const duplicate = scene === "trust"
          || (scene === "fleet" && recap.fleet.peakParallel.sessions >= 2 && section.some((line) => line.startsWith(`${peak} agents working at once`)))
          || (scene === "built" && !note.personal && commits < 1e6 && section.includes(`${commits.toLocaleString("en-US")} commits by agents`));
        const { text, live } = read.note(scene, note.text);
        if (text === duplicate || text !== live) errors.push(`${name} ${shape} ${scene}: ${note.text} (expected ${duplicate ? "drawer only" : "both readouts"}, text=${text}, live=${live})`);
        if (text) retained++;
        else dropped++;
      }
    }
  }
  console.log(`Stock notes across ${fixtures.length} fixtures × 2 shapes: ${retained} kept, ${dropped} duplicate instances suppressed.`);
  expect(errors).toEqual([]);
  expect(retained + dropped).toBe(782);
});
