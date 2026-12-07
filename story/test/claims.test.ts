import { expect, setDefaultTimeout, test } from "bun:test";
import { sampleRecap } from "../../fixtures/gen";
import type { Recap } from "../../schema/recap";
import { syntheticInsights } from "../scripts/insights-fixture";
import { Narrator, textOf } from "../src/access";
import type { Shape } from "../src/beats";
import { notesFor, type AgentInsights, type NoteScene } from "../src/insights";
import { planStory } from "../src/scenes";
import { contextOf, tellerOf, textsOf, timelineOf } from "../src/story";
import { synthesize } from "../../share-link/shared/synthesis.mjs";
import { blankContext } from "./drawn";

function readNotes(recap: Recap, shape: Shape, notes: AgentInsights) {
  const plan = planStory(contextOf(recap), shape);
  const timeline = timelineOf(plan);
  const drawn = textsOf(timeline, synthesize(recap));
  drawn.fromStart(notesFor({ state: "ready", data: notes }, notes.recap.hash));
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

const shapes = ["wide", "portrait"] as const;
setDefaultTimeout(120_000);
const both = { text: true, live: true };

test("each scene draws one note on its last beat, said there too: the agent's on the rules' own thread, and the rules' own otherwise", () => {
  const recap = sampleRecap();
  const base = synthesize(recap);
  const notes = { ...syntheticInsights(recap, "claims"), threadId: base.threadId };
  notes.scenes = { ...notes.scenes, sky: { text: "Their own line about the sky.", personal: false } };
  for (const shape of shapes) {
    const read = readNotes(recap, shape, notes);
    expect(read.note("sky", "Their own line about the sky.")).toEqual(both);
    const clock = base.notes.clock?.text;
    if (clock && !notes.scenes.clock) expect(read.note("clock", clock)).toEqual(both);
    const elsewhere = readNotes(recap, shape, { ...notes, threadId: "not-this-year" });
    expect(elsewhere.note("sky", "Their own line about the sky.").text).toBe(false);
    if (base.notes.sky) expect(elsewhere.note("sky", base.notes.sky.text)).toEqual(both);
  }
});
