import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { edgeRecaps, sampleRecap } from "../../fixtures/gen";
import { textOf } from "../src/access";
import type { Shape } from "../src/beats";
import { planStory } from "../src/scenes";
import { contextOf, tellerOf, textsOf, timelineOf } from "../src/story";
import { synthesize } from "../../share-link/shared/synthesis.mjs";
import { syntheticInsights } from "../scripts/insights-fixture";
import { ownerShape } from "../scripts/owner-shape";
import { blankContext } from "./drawn";

/**
 * The copy pass took lines off the frames (docs/SPEC.md, The story): each one is said in Read as text instead, under
 * its scene's heading, after the beat it left. Nothing true is lost.
 */
setDefaultTimeout(120_000);
const edge = (name: string) => JSON.parse(readFileSync(join(import.meta.dir, "../../fixtures/edge", `${name}.json`), "utf8"));
const int = (n: number) => n.toLocaleString("en-US");

/** The text version of a recap's story, by scene title, and every word its frames draw. */
function textVersion(recap: unknown, shape: Shape = "portrait", notes = false) {
  const plan = planStory(contextOf(recap as never), shape);
  const timeline = timelineOf(plan);
  const drawn = textsOf(timeline, synthesize(recap));
  if (notes) drawn.fromStart(syntheticInsights(recap, "moved-test"));
  const told = tellerOf(plan, blankContext(), () => ({ hidePersonal: false, reducedMotion: false }), timeline, drawn);
  const scenes = new Map(textOf(told).map((s) => [s.title, s.beats.flat()]));
  const framed = told.beats.flatMap((_, bi) => told.words(bi)).join("\n");
  return { told, scenes, framed };
}

test("every line a beat keeps off its frame is in Read as text under its scene, and on no frame", () => {
  const misplaced: string[] = [];
  for (const { name, recap } of [{ name: "sample", recap: sampleRecap() }, ...edgeRecaps(), { name: "owner-shape", recap: ownerShape(edge("fleet-500")) }])
    for (const notes of [false, true]) {
      const { told, scenes, framed } = textVersion(recap, "portrait", notes);
      told.beats.forEach((b, bi) => {
        const title = told.scenes.find((s) => s.id === b.scene)!.title;
        for (const line of told.more(bi)) {
          if (!scenes.get(title)?.includes(line)) misplaced.push(`${name} ${b.scene}: ${JSON.stringify(line)} is not under "${title}"`);
          if (framed.includes(line)) misplaced.push(`${name} ${b.scene}: ${JSON.stringify(line)} is also on a frame`);
        }
      });
    }
  expect(misplaced).toEqual([]);
});

test("the sample: what left its frames is said in Read as text, word for word", () => {
  const r = sampleRecap() as any;
  const { scenes } = textVersion(r);
  const run = r.agentWork.longestRun;
  const day = r.fleet.peakDay;
  const drawn = day.sessions.length;
  const byAgent = day.sessions.filter((s: any) => s.startedBy === "agent" || s.kind === "subagent" || typeof s.parent === "number").length;
  const unknown = day.sessions.filter((s: any) => s.startedBy === "unknown" && s.kind !== "subagent" && typeof s.parent !== "number").length;
  const want: [string, string][] = [
    ["While you were away", `It ran in Claude Code and made ${int(run.toolCalls)} tool calls.`],
    ["The fleet", `Of the ${int(drawn)} sessions that day, you started ${int(drawn - byAgent - unknown)} and agents started ${int(byAgent)}. For ${int(unknown)}, the records don't say who did.`],
    ["The fleet", `This year, added up, your agents worked ${int(Math.round(r.agentWork.minutesSummed / 60))} hours in the ${int(Math.round(r.agentWork.minutes / 60))} hours any of them was working.`],
    ["The fleet", `${int(r.totals.subagentSessions)} subagents this year.`],
    ["Your constellation", `${r.archetype.evidence[1].label}: ${r.archetype.evidence[1].value}.`],
  ];
  for (const p of r.projects.slice(0, 5)) if (p.minutesAlone >= 60) want.push(["What it built", `${p.label}: ${int(Math.round(p.minutesAlone / 60))} hours alone.`]);
  expect(want.filter(([title, line]) => !scenes.get(title)?.includes(line))).toEqual([]);
});

test("a heavy year with the smarter mode: its scene notes on the frames, the estimate in full and what the flickers are, in Read as text", () => {
  const r = edge("fleet-500");
  const notes = syntheticInsights(r, "moved-test");
  const { scenes, framed } = textVersion(r, "wide", true);
  const titles: Record<string, string> = { sky: "Your sky", clock: "Your clock", out: "While you were away", fleet: "The fleet", trust: "Trust", built: "What it built" };
  for (const [scene, line] of Object.entries(notes.scenes)) {
    if (!line) continue;
    expect([scene, scenes.get(titles[scene])?.some((l) => l.includes(line.text)), framed.includes(line.text)]).toEqual([scene, true, true]);
  }
  expect(scenes.get("Trust")?.filter((l) => /\b97\b/.test(l))).toEqual(["97 times you stopped an agent mid-turn."]);
  expect(scenes.get("Trust")).toEqual(expect.arrayContaining(["Each red flicker is a time you stopped an agent mid-turn.", "Each message in that sample was read by the agent that received it: claude."]));
  expect(scenes.get("The fleet")?.some((l) => /^Agents started [\d,]+ of the day's [\d,]+ sessions\.$/.test(l) || /^Of the day's [\d,]+ sessions,/.test(l))).toBe(true);
});

test("the owner-shaped fleet: the day's starts on one footing, and no line says which agents started them when none is on record", () => {
  const r = ownerShape(edge("fleet-500"));
  const { scenes, framed } = textVersion(r, "wide");
  expect(scenes.get("The fleet")).toEqual(expect.arrayContaining(["Agents started 975 of the day's 975 sessions.", "The records don't say which agents started the ones drawn here, or those agents aren't drawn."]));
  expect(framed).not.toMatch(/500 of the 500 drawn|no parent on record|unclear|busiest day/);
  expect(framed).toContain("500 of the day's 975 sessions shown.");
});

test("projects sharing a display group merge into one row on story listing surfaces", () => {
  const r = sampleRecap() as any;
  r.projects = [
    { ...r.projects[0], label: "WorkspaceApp", group: "WorkspaceApp", prompts: 4, minutes: 180, minutesAlone: 120 },
    { ...r.projects[1], label: "WorkspaceApp", group: "WorkspaceApp", prompts: 9, minutes: 240, minutesAlone: 180 },
    { ...r.projects[2], label: "moonbase", prompts: 5, minutes: 120, minutesAlone: 60 },
  ];
  r.totals.projects = 2;
  const { scenes } = textVersion(r, "wide");
  const built = scenes.get("What it built") ?? [];
  const appLines = built.filter((line) => line.startsWith("WorkspaceApp:"));
  expect(appLines).toEqual(["WorkspaceApp: 5 hours alone."]);
  expect(built.filter((line) => line.startsWith("moonbase:"))).toEqual(["moonbase: 1 hour alone."]);
});
