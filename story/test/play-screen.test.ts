import { expect, test } from "bun:test";
import { PLAY_STILL_MS, playLine } from "../src/play-screen";

test("playLine formats the rounded story duration without spoiling the archetype", () => {
  expect(PLAY_STILL_MS).toBe(800);
  expect(playLine(67210)).toBe("Your year, in 67 seconds");
  expect(playLine(67600)).toBe("Your year, in 68 seconds");
  expect(playLine(1000)).toBe("Your year, in 1 second");
  expect(playLine(0)).toBe("");
  expect(playLine(Number.NaN)).toBe("");
});
