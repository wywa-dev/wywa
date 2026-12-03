import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { derive } from "../src/data";

const edge = (name: string) => JSON.parse(readFileSync(join(import.meta.dir, "../../fixtures/edge", `${name}.json`), "utf8"));

test("corrections the rules found make no red flicker: only interruptions do", () => {
  const only = edge("corrections-only");
  expect(only.trust.corrections.count).toBeGreaterThan(0);
  expect(derive(only).nRed).toBe(0);
  const r = edge("interruptions-only");
  const base = derive(r);
  const more = derive({ ...r, trust: { ...r.trust, corrections: { count: 900, rate: 0.4, byDay: r.trust.corrections.byDay.map((_: number, k: number) => (k % 3 === 0 ? 9 : 0)) } } });
  expect(base.nRed).toBeGreaterThan(0);
  expect(more.nRed).toBe(base.nRed);
  expect(Buffer.from(more.red).equals(Buffer.from(base.red))).toBe(true);
});
