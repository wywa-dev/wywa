import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { Recap } from "../schema/recap";
import { validate } from "./check";
import { sampleRecap } from "./gen";

test("longest-run alone minutes must fit both the run and the period", () => {
  const recap = sampleRecap();
  const work = recap.agentWork;
  work.longestRun.minutesAlone = work.longestRun.minutes + 1;
  expect(validate(recap)).toContain("longestRun.minutesAlone > longestRun.minutes");
  work.longestRun.minutesAlone = work.minutesAlone + 1;
  expect(validate(recap)).toContain("longestRun.minutesAlone > agentWork.minutesAlone");
});

test("an optional longest-run end must be a local date-time at or after the start instant", () => {
  const recap = sampleRecap();
  const run = recap.agentWork.longestRun;
  const start = Date.parse(run.startedAt);
  expect(Date.parse(run.endedAt!) - start).toBe(run.minutes * 60_000);

  delete run.endedAt;
  expect(validate(recap)).toEqual([]);
  run.startedAt = "2026-10-25T01:45:00+01:00";
  run.endedAt = "2026-10-25T01:15:00+00:00";
  expect(validate(recap)).toEqual([]);
  run.endedAt = "2026-10-25T01:30:00+01:00";
  expect(validate(recap)).toContain("longestRun.endedAt precedes longestRun.startedAt");
  run.endedAt = "2026-10-25T01:30:00";
  expect(validate(recap)).toContain("longestRun.endedAt is not a local date-time");
});

test("the generated sample keeps every source run within the monthly longest run", () => {
  for (const month of sampleRecap().timeline.months) {
    for (const row of Object.values(month.sources)) {
      expect(row!.longestRunMinutes, month.month).toBeLessThanOrEqual(month.all.longestRunMinutes);
    }
  }
});

test.each(["longestRunMinutes", "maxParallel", "activeDays"] as const)("validation rejects source %s above the month's total", (key) => {
  const recap: Recap = JSON.parse(readFileSync(new URL("./recap.sample.json", import.meta.url), "utf8"));
  const i = recap.timeline.months.findIndex((month) => month.all.longestRunMinutes > 0);
  const month = recap.timeline.months[i];
  const row = month.sources["claude-code"]!;
  row[key] = month.all[key] + 1;
  row.longestRunStartedAt = month.all.longestRunStartedAt;
  const sourceIndex = Object.keys(month.sources).indexOf("claude-code");
  expect(validate(recap)).toContain(`timeline.months[${i}] source row ${sourceIndex} ${key} exceeds the month total`);
});

test("validation rejects uncapped starts below the drawn agent count", () => {
  const recap: Recap = JSON.parse(readFileSync(new URL("./edge/fleet-500.json", import.meta.url), "utf8"));
  const day = recap.fleet.peakDay;
  day.startedByAgents = 0;
  day.startedByPerson = day.total;
  expect(validate(recap)).toContain("peakDay startedByAgents is smaller than the drawn agent count");
});

test("validation rejects uncapped starts above the whole-year agent count", () => {
  const recap: Recap = JSON.parse(readFileSync(new URL("./edge/fleet-500.json", import.meta.url), "utf8"));
  recap.totals.agentStartedSessions = 0;
  recap.totals.subagentSessions = recap.fleet.peakDay.startedByAgents - 1;
  expect(validate(recap)).toContain("peakDay startedByAgents exceeds the whole-year agent count");
});

test("validation rejects uncapped person starts below the drawn person count", () => {
  const recap: Recap = JSON.parse(readFileSync(new URL("./edge/fleet-500.json", import.meta.url), "utf8"));
  const day = recap.fleet.peakDay;
  const drawnByPerson = day.sessions.filter((session) =>
    session.startedBy !== "agent" && session.kind !== "subagent" && session.parent === undefined
  ).length;
  expect(drawnByPerson).toBeGreaterThan(0);
  day.startedByPerson = drawnByPerson - 1;
  day.startedByAgents = day.total - day.startedByPerson;
  expect(validate(recap)).toContain("peakDay startedByPerson is smaller than the drawn person count");
});
