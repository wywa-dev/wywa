import assert from "node:assert/strict";
import { test } from "node:test";
import { yearOf } from "../../../../../share-link/shared/year.mjs";
import { splicedYear } from "../year-splice.mjs";

const recap = (to, generatedAt) => ({ period: { to }, generatedAt, agentWork: { minutes: 5000, longestRun: { minutes: 600 } } });

test("the spliced year ends with the last month finished by the day the recap's period ends, not the scan's day", () => {
  for (const [to, at, last] of [["2026-08-10", "2026-11-30T10:00:00+00:00", "2026-07"], ["2026-11-30", "2026-11-30T10:00:00+00:00", "2026-10"], ["", "2026-03-04T10:00:00+00:00", "2026-02"]]) {
    const r = recap(to, at);
    const y = yearOf({ ...r, timeline: splicedYear(r) });
    assert.equal(y?.months.length, 7, `${to || at}`);
    assert.equal(y.last.key, last);
    assert.equal(y.trend, "grew");
  }
});
