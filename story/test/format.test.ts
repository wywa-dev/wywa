import { expect, test } from "bun:test";
import { duration } from "../src/format";

test("a duration under a minute says so, never 0 min", () => {
  expect(duration(0.4)).toBe("under a minute");
  expect(duration(0.99)).toBe("under a minute");
  expect(duration(1.4)).toBe("1 min");
  expect(duration(130)).toBe("2 h 10 min");
});
