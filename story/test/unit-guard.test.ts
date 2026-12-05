import { expect, test } from "bun:test";
import { overLimit, peakGb } from "../scripts/unit-guard";

/** The unit-test runner's memory guard (scripts/unit-guard.ts), on readings stubbed in. */
test("the guard reads Bun's maxRSS as bytes: a small process passes, a large one fails, none at all fails", () => {
  // 18,481,152 bytes, a light process on Linux (Bun converts getrusage's KiB itself), is 0.018 GB, never 18.9 GB.
  expect(peakGb(18_481_152)).toBeCloseTo(0.0185, 4);
  expect(overLimit([{ files: "light", gb: peakGb(18_481_152) }], 4)).toEqual([]);
  expect(overLimit([{ files: "heavy", gb: peakGb(5_200_000_000) }], 4)).toEqual(["heavy peaked at 5.20 GB, over 4 GB"]);
  expect(overLimit([{ files: "silent", gb: peakGb(undefined) }, { files: "nan", gb: peakGb(Number.NaN) }], 4)).toEqual(["silent reported no peak memory", "nan reported no peak memory"]);
  expect(overLimit([{ files: "edge", gb: peakGb(4_000_000_000) }], 4)).toEqual([]);
});
