import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { facts } from "../src/facts.ts";
import { behaviour, plan, sceneRng, type Out } from "../src/scenes.ts";

/** The story's scenes sound on their locked beats (story/src/scenes/): each scene's bloom, in seconds from its start. */
const fixture = (name: string) => JSON.parse(readFileSync(join(import.meta.dir, "../../fixtures", name), "utf8"));

/** The warm and glass bells a scene strikes, in seconds from its start. */
function bells(recap: unknown, scene: string, seconds: number): number[] {
  const f = facts(recap as never);
  const at: number[] = [];
  const none = () => {};
  const o: Out = { pad: none, strand: none, grain: none, pluck: none, glide: none, bell: (t) => void at.push(t) };
  behaviour(scene).act!({ t0: 0, t1: seconds, d: seconds, compact: false, r: sceneRng(f.seed, 0, scene), f, p: plan(f), o });
  return at;
}
const near = (list: number[], t: number) => list.some((x) => Math.abs(x - t) < 0.05);

test("the sky's bloom bell lands a second into lights-out, or on the launch with no time alone, or on the prompt count with no records", () => {
  expect(near(bells(fixture("recap.sample.json"), "sky", 9.9), 7.7)).toBe(true);
  expect(near(bells(fixture("edge/zero-alone.json"), "sky", 7.6), 5.2)).toBe(true);
  expect(near(bells(fixture("edge/prompts-only.json"), "sky", 5.0), 2.95)).toBe(true);
});

test("the run lands on its bloom, and the card's ray rings on its bloom and echoes at rest", () => {
  const sample = fixture("recap.sample.json");
  expect(near(bells(sample, "out", 7.7), 5.24)).toBe(true);
  const card = bells(sample, "card", 6);
  expect(near(card, 2.1) && near(card, 4.35)).toBe(true);
});

test("the ziggurat's layers keep their own times when two counters are equal", () => {
  const sample = fixture("recap.sample.json");
  const ship = { ...sample, projects: [], shipping: { commitsByAgents: 5, pullRequestsOpened: 5, testRuns: 0, filesEdited: 0 } };
  const b = bells(ship, "built", 4.7);
  expect(near(b, 1.35)).toBe(true);
  expect(near(b, 1.05)).toBe(false);
});

test("the fleet's chain rings hop by hop along the peak day's deepest chain, not the year's, and ends on its bloom", () => {
  const sample = fixture("recap.sample.json");
  const at = (h: number, m: number) => `${sample.fleet.peakDay.date}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00`;
  const sessions = [
    { id: 0, start: at(9, 0), end: at(12, 0), startedBy: "person", kind: "session" },
    { id: 1, start: at(9, 30), end: at(11, 0), startedBy: "agent", kind: "subagent", parent: 0 },
    { id: 2, start: at(10, 0), end: at(10, 40), startedBy: "agent", kind: "subagent", parent: 1 },
    { id: 3, start: at(9, 10), end: at(11, 30), startedBy: "person", kind: "session" },
  ];
  const recap = { ...sample, fleet: { ...sample.fleet, deepestDelegation: 5, peakParallel: { ...sample.fleet.peakParallel, sessions: 4 }, peakDay: { ...sample.fleet.peakDay, sessions } } };
  const b = bells(recap, "fleet", 10.6);
  expect(near(b, 5.2 + 1.75 + 3 * 0.42)).toBe(true);
  expect(near(b, 5.2 + 1.75 + 4 * 0.42)).toBe(false);
});

test("with more than five projects the worlds wait for the belt of moons before they ignite", () => {
  const sample = fixture("recap.sample.json");
  const projects = Array.from({ length: 8 }, (_, k) => ({ label: `p${k}`, sessions: 80 - k * 5, prompts: 100, minutesAlone: 60 }));
  const recap = { ...sample, projects, totals: { ...sample.totals, projects: 40 }, shipping: { commitsByAgents: 0, pullRequestsOpened: 0, testRuns: 0, filesEdited: 0 } };
  const b = bells(recap, "built", 4.9);
  expect(near(b, 1.15 + (0.38 + 0.007 * 35) + 0.2)).toBe(true);
  expect(near(b, 1.45)).toBe(false);
});
