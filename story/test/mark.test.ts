import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { GOLDEN, goldenSet, marksText } from "../scripts/marks";

type Line = { name: string; stars: number[][]; edges: number[][] };
const parse = (text: string): Line[] => JSON.parse(text);
const shape = (m: Line) => JSON.stringify([m.stars, m.edges]);

test("the story draws every golden mark, byte for byte", () => {
  const text = marksText(goldenSet());
  const out = join(homedir(), ".cache/agent-wrapped/marks");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "story.json"), text);
  const want = readFileSync(GOLDEN, "utf8");
  const wantBy = new Map(parse(want).map((m) => [m.name, JSON.stringify(m)]));
  const differ = parse(text).filter((m) => wantBy.get(m.name) !== JSON.stringify(m)).map((m) => m.name);
  expect(differ).toEqual([]);
  expect(text).toBe(want);
});

test("no two fixtures share a mark", () => {
  const seen = new Map<string, string>();
  const shared: string[] = [];
  for (const m of parse(marksText(goldenSet().filter((f) => f.includes("/fixtures/"))))) {
    const s = shape(m);
    if (seen.has(s)) shared.push(`${seen.get(s)} = ${m.name}`);
    seen.set(s, m.name);
  }
  expect(shared).toEqual([]);
});

test("sessionIds that list the peak draw the mark the peak's time gives; other ids change it", () => {
  const by = new Map(parse(marksText(goldenSet().filter((f) => f.includes("/tests/marks/recaps/")))).map((m) => [m.name, shape(m)]));
  expect(by.get("ids-match")).toBe(by.get("ids-absent"));
  expect(by.get("ids-differ")).not.toBe(by.get("ids-absent"));
  expect(by.get("ids-invalid")).not.toBe(by.get("ids-absent"));
});
