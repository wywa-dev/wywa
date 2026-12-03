import { expect, test } from "bun:test";
import { sampleRecap } from "../../fixtures/gen";
import { planStory } from "../src/scenes";
import { readFleet } from "../src/scenes/fleet";
import { contextOf } from "../src/story";
import { drawn } from "./drawn";

/** Two short sessions one after the other at 09:00, then a real overlap at 10:00, which the recap records as the peak. */
function sequentialThenOverlap() {
  const r = structuredClone(sampleRecap()) as any;
  const day = r.fleet.peakDay.date;
  const s = (id: number, a: string, b: string) => ({ id, start: `${day}T${a}+00:00`, end: `${day}T${b}+00:00`, startedBy: "person", kind: "session" });
  // Session 14 is open across the peak but idle, so the recap does not count it among the sessions working then.
  r.fleet.peakDay = { ...r.fleet.peakDay, total: 5, startedByPerson: 5, startedByAgents: 0, sessions: [s(10, "09:00:00", "09:00:10"), s(11, "09:00:20", "09:00:30"), s(12, "10:00:00", "10:02:00"), s(13, "10:00:30", "10:02:00"), s(14, "09:50:00", "10:10:00")] };
  r.fleet.peakParallel = { sessions: 2, at: `${day}T10:00:30+00:00`, sessionIds: [12, 13] };
  return r;
}

test("the fleet: the chord, its time and its lit lanes are the recap's own peak, and sessions one after the other share a lane", () => {
  const r = sequentialThenOverlap();
  const f = readFleet(contextOf(r));
  expect([f.anchor, f.peakClock, f.active, f.FL.lanes[0] === f.FL.lanes[1]]).toEqual([600, "10:00", [2, 3], true]);
  for (const shape of ["portrait", "wide"] as const) {
    const b = planStory(contextOf(r), shape).find((x) => x.id === "lanes")!;
    const times = drawn(r, "lanes", b.ms - 1, { shape, rm: false }).filter((x) => x.a > 0.05 && /^\d{2}:\d{2}$/.test(x.s)).map((x) => x.s);
    expect([shape, times.filter((x) => x === "10:00").length]).toEqual([shape, 1]);
  }
});

/** A peak day of the given spans, in this order, with no recorded peak. */
function day(spans: [string, string][]) {
  const r = structuredClone(sampleRecap()) as any;
  const d = r.fleet.peakDay.date;
  r.fleet.peakDay = { ...r.fleet.peakDay, total: spans.length, startedByPerson: spans.length, startedByAgents: 0, sessions: spans.map(([a, b], id) => ({ id, start: `${d}T${a}+00:00`, end: `${d}T${b}+00:00`, startedBy: "person", kind: "session" })) };
  return r;
}

test("the fleet's lanes: sessions share a lane exactly when one ends at or before the next starts, to the second", () => {
  const lanes = (r: unknown) => readFleet(contextOf(r as never)).FL.lanes;
  const [overlap] = [lanes(day([["09:00:10", "09:01:30"], ["09:01:20", "09:03:00"]]))];
  expect(["across a minute boundary", overlap[0] !== overlap[1]]).toEqual(["across a minute boundary", true]);
  const unsorted = lanes(day([["09:00:20", "09:00:30"], ["09:00:00", "09:00:10"]]));
  expect(["out of order in one minute", unsorted[0] === unsorted[1]]).toEqual(["out of order in one minute", true]);
  const touching = lanes(day([["09:00:00", "09:00:10"], ["09:00:10", "09:00:20"]]));
  expect(["touching", touching[0] === touching[1]]).toEqual(["touching", true]);
});

test("the fleet lights the sessions working at its peak's instant when the recap's ids are empty or name none it drew", () => {
  for (const ids of [[], [97, 98]]) {
    const r = sequentialThenOverlap();
    r.fleet.peakParallel = { ...r.fleet.peakParallel, sessionIds: ids };
    expect([ids, readFleet(contextOf(r)).active]).toEqual([ids, [2, 3, 4]]);
  }
});
