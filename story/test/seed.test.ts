import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { derive, seed64 } from "../src/data";

/** Every point's random draws, which place each star, dust grain and edge point. */
const layout = (recap: unknown) => {
  const d = derive(recap as never);
  return [d.seed, ...[d.r0, d.r1, d.r2, d.r3].map((a) => Buffer.from(a.buffer).toString("base64"))];
};
const base = JSON.parse(readFileSync(join(import.meta.dir, "../../fixtures/recap.sample.json"), "utf8"));

test("the seed is render-native's: the same 64 bits for the sample (Recap::seed, computed by Rust)", () => {
  expect(seed64(base).toString(16)).toBe("b35096a5a1290406");
});

test("each of the 11 SAFE fields the seed reads moves it", () => {
  const at = (path: string, v: unknown) => {
    const r = structuredClone(base);
    const keys = path.split(".");
    let o = r;
    for (const k of keys.slice(0, -1)) o = o[k];
    o[keys[keys.length - 1]] = v;
    return r;
  };
  const day = base.fleet.peakDay;
  const moved = [
    at("period.from", "2026-01-02"),
    at("period.to", "2026-11-30"),
    at("totals.prompts", base.totals.prompts + 1),
    at("totals.sessions", base.totals.sessions + 1),
    at("agentWork.minutes", base.agentWork.minutes + 1),
    at("agentWork.minutesAlone", base.agentWork.minutesAlone + 1),
    at("fleet.peakParallel.sessions", base.fleet.peakParallel.sessions + 1),
    at("fleet.peakParallel.at", "2026-11-06T15:14:00"),
    at("fleet.peakDay.date", "2026-11-07"),
    at("fleet.peakDay.sessions", [{ ...day.sessions[0], end: "2026-11-06T23:59:00" }, ...day.sessions.slice(1)]),
    at("archetype.id", base.archetype.id === "foreman" ? "hawk" : "foreman"),
  ].map((r) => seed64(r));
  expect(moved.length).toBe(11);
  for (const s of moved) expect(s).not.toBe(seed64(base));
});

test("a field the schema gains leaves the layout alone", () => {
  expect(layout({ ...base, someFieldFromNextYear: { months: [1, 2, 3] } })).toEqual(layout(base));
});

test("the time of the scan leaves the layout alone", () => {
  expect(layout({ ...base, generatedAt: "2031-01-02T03:04:05Z", engine: { ...base.engine, scanMs: base.engine.scanMs + 917 } })).toEqual(layout(base));
});

test("hidden personal text leaves the layout alone", () => {
  const hidden = {
    ...base,
    projects: base.projects.map((p: any, k: number) => ({ ...p, label: `project ${k + 1}` })),
    agentWork: { ...base.agentWork, longestRun: { ...base.agentWork.longestRun, projectLabel: "a project" } },
  };
  expect(layout(hidden)).toEqual(layout(base));
});
