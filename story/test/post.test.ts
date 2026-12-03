import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sampleRecap } from "../../fixtures/gen";
import { headlineOf } from "../../share-link/shared/lead.mjs";
import { facts, postText as commandPost } from "../../cli/lib/facts.js";
import { contextOf, postText as storyPost } from "../src/story";

const edgeDir = join(import.meta.dir, "../../fixtures/edge");
const work = (r: any, minutes: number, minutesAlone: number, peak: number) => ({ ...r, agentWork: { ...r.agentWork, minutes, minutesAlone }, fleet: { ...r.fleet, peakParallel: { ...r.fleet.peakParallel, sessions: peak } } });

/** One recap for each pair of numbers a post can lead with (share-link/shared/lead.mjs), with hours and with minutes under an hour. */
const LEADS: [string, any][] = [
  ["aloneMinutes,peakParallel", work(sampleRecap(), 21409, 11282, 21)],
  ["aloneMinutes,prompts", work(sampleRecap(), 21409, 45, 1)],
  ["peakParallel,agentMinutes", work(sampleRecap(), 6060, 0, 2)],
  ["peakParallel,agentMinutes", work(sampleRecap(), 50, 0, 3)],
  ["peakParallel,prompts", work(sampleRecap(), 0, 0, 4)],
  ["prompts,agentMinutes", work(sampleRecap(), 6060, 0, 1)],
  ["prompts", work(sampleRecap(), 0, 0, 0)],
];

test("the story's card offers the command's ready post word for word, for every lead", () => {
  for (const [lead, recap] of LEADS) {
    expect(headlineOf(recap).join(",")).toBe(lead);
    expect(storyPost(contextOf(recap))).toBe(commandPost(facts(recap)));
  }
  expect(storyPost(contextOf(LEADS[2][1]))).toStartWith("My agents ran 2 at once and worked 101 hours.");
});

test("the story's post and the command's agree on every edge recap", () => {
  for (const file of readdirSync(edgeDir).filter((f) => f.endsWith(".json"))) {
    const recap = JSON.parse(readFileSync(join(edgeDir, file), "utf8"));
    expect([file, storyPost(contextOf(recap))]).toEqual([file, commandPost(facts(recap))]);
  }
});
