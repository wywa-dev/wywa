import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { edgeRecaps, sampleRecap } from "../../fixtures/gen";
import { yearRecaps } from "../scripts/year-fixtures";
import { recapError } from "../src/valid";

test("a recap with only its schema number is refused before it plays, naming what it lacks", () => {
  expect(recapError({ schema: 1 })).toBe("this is not a complete recap: it needs period, totals, rhythm and agentWork.");
  expect(recapError([])).toBe("this is not a complete recap: it needs a JSON object.");
  const r = sampleRecap() as any;
  expect(recapError({ ...r, period: { ...r.period, to: undefined } })).toBe("this is not a complete recap: it needs period.");
});

test("every generated recap and the page's own sample play", () => {
  const sample = JSON.parse(readFileSync(join(import.meta.dir, "../../fixtures/recap.sample.json"), "utf8"));
  for (const { name, recap } of [{ name: "page sample", recap: sample }, { name: "sample", recap: sampleRecap() }, ...edgeRecaps(), ...yearRecaps()]) expect([name, recapError(recap)]).toEqual([name, null]);
});
