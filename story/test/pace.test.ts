import { expect, setDefaultTimeout, test } from "bun:test";
import { edgeRecaps, sampleRecap } from "../../fixtures/gen";
import { FRAMES, type Shape } from "../src/beats";
import { CONTROL, GEO, HINT, HINT_UNTIL_MS } from "../src/column";
import { drawnNote, NOTE_SCENES, type NoteScene } from "../src/insights";
import { held, heldTime, holdMs, paceOf, wordsOf } from "../src/pace";
import { planStory } from "../src/scenes";
import type { PlannedBeat } from "../src/scenes/plan";
import { contextOf } from "../src/story";
import { audit } from "../src/type";
import { saidIn } from "../../share-link/shared/claims.mjs";
import { yearRecaps } from "../scripts/year-fixtures";
import { drawnBeat } from "./drawn";

/**
 * The hold (owner, 4 December): a beat holds its words for max(1.0 s, 0.4 s + 0.2 s per word on the frame), counted from
 * the moment its label and support have arrived, while its hero may still count; animation keeps today's speed.
 */
setDefaultTimeout(240_000);
const SHAPES: Shape[] = ["portrait", "wide"];
const cases = [{ name: "sample", recap: sampleRecap() }, ...edgeRecaps(), ...yearRecaps()];

test("the hold: frame word counts in, holds out", () => {
  const table: [number, number][] = [
    [0, 1000],
    [1, 1000],
    [3, 1000],
    [4, 1200],
    [5, 1400],
    [6, 1600],
    [10, 2400],
    [13, 3000],
    [17, 3800],
    [18, 4000],
    [25, 5400],
  ];
  expect(table.map(([w]) => [w, holdMs(w)])).toEqual(table);
});

test("a frame's words: a number is one word however it is written, and so is a range", () => {
  expect(wordsOf(["188", "hours your agents worked without you.", "Out of 357 hours in all."])).toBe(1 + 6 + 6);
  expect(wordsOf(["4 h 38 min", "the longest one agent kept working without you stepping in."])).toBe(1 + 10);
  expect(wordsOf(["14–22% of your messages corrected an agent, about 1 in 6."])).toBe(11);
  expect(wordsOf(["13:00", "your busiest hour", null, undefined, ""])).toBe(4);
  expect(wordsOf(["4 deep"])).toBe(1);
});

test("a beat is lengthened only by its hold, and plays as it always did around it", () => {
  const p = paceOf(4000, 1500, ["188", "hours your agents worked without you.", "Out of 357 hours in all."], 300);
  expect(p).toEqual({ animMs: 4000, readMs: 1500, settleMs: 1500, lines: ["188", "hours your agents worked without you.", "Out of 357 hours in all."], words: 13, fadeMs: 300, ms: 4800 });
  // Read from when the label and support are in, while the hero still counts to 5,450 ms: the animation is long enough.
  expect(paceOf(7700, 5450, ["4 h 38 min", "the longest one agent kept working without you stepping in.", "9 November, 21:34 to 02:12, in copper-lantern."], 300, 1500).ms).toBe(7700);
  // Words in at 340 ms and a title held for its five words: 340 + 1,400 + 220.
  expect(paceOf(1400, 1030, ["while you were away", "2026"], 220, 340).ms).toBe(1960);
  // Up to the moment its words would fade, as before; still for the 800 ms it gained; then its last 300 ms as they were.
  expect([0, 1500, 3700, 4000, 4500, 4501, 4800].map((t) => heldTime(p, t))).toEqual([0, 1500, 3700, 3700, 3700, 3701, 4000]);
  const long = paceOf(7700, 5450, ["4 h 38 min"], 300);
  expect(long.ms).toBe(7700);
  expect(heldTime(long, 7000)).toBe(7000);
  const calls: number[] = [];
  const beat = held({ fill: (t) => calls.push(t), text: () => undefined }, p);
  beat.fill(4300, null as never, false);
  expect(calls).toEqual([3700]);
});

/** The frame's lines as drawn at `t`: each wrapped line joined into its sentence, with the alpha of its first piece. */
function linesAt(b: PlannedBeat, t: number): Map<string, number> {
  const items = drawnBeat(b.beat, t, { rm: false }).filter((x) => x.a > 0.05);
  const whole = saidIn(items, audit.wraps) as string[];
  const out = new Map<string, number>();
  for (const s of whole) {
    const piece = items.find((x) => s === x.s || s.startsWith(x.s) || s.includes(x.s));
    out.set(s, Math.round((piece?.a ?? 0) * 100) / 100);
  }
  return out;
}

/** A hero that counts as the figure animates: one word with a digit ("8,115", "4 h 38 min", "20.8"). */
const counts = (line: string) => /\d/.test(line) && wordsOf([line]) === 1;

test("every beat holds its words, still, for its hold from the moment its label and support are in, and its hero once it has landed", () => {
  const short: string[] = [];
  for (const { name, recap } of cases)
    for (const shape of SHAPES) {
      for (const b of planStory(contextOf(recap as never), shape)) {
        if (!b.pace) continue;
        const p = b.pace;
        expect([name, shape, b.id, b.ms]).toEqual([name, shape, b.id, Math.max(p.animMs, Math.ceil(p.readMs + holdMs(p.words) + p.fadeMs))]);
        const end = b.ms - p.fadeMs - 1;
        for (const line of p.lines) {
          const from = counts(line) ? p.settleMs : p.readMs;
          const seen = [from, (from + end) / 2, end].map((t) => [...linesAt(b, t).entries()].find(([s]) => s === line || s.includes(line))?.[1] ?? null);
          if (seen.some((a) => a === null) || new Set(seen).size !== 1) short.push(`${name} ${shape} ${b.id}: ${JSON.stringify(line)} from ${from} ms at ${seen.join(" / ")}`);
        }
        if (end - p.readMs < holdMs(p.words) - 1) short.push(`${name} ${shape} ${b.id}: held ${end - p.readMs} ms, needs ${holdMs(p.words)}`);
      }
    }
  expect(short).toEqual([]);
});

const MONTH = "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";
/** The numbers a line states, dates and years aside: "8,115", "357", "12–19%" (12% and 19%), "21:34". */
function numbersIn(s: string): string[] {
  const bare = s.replace(new RegExp(`\\b\\d{1,2} ${MONTH}\\b`, "g"), "").replace(/\b(19|20)\d\d\b/g, "");
  // A share is its own kind of number: "12–19%" says 12% and 19%, never the count 19.
  const pct = bare.replace(/(\d+)–(\d+)%/g, "$1%–$2%");
  return [...pct.matchAll(/\d[\d,]*(?:\.\d+)?(?::\d\d)?%?/g)].map((m) => m[0].replace(/,/g, ""));
}

test("no frame states a number twice: its hero, label, support, foot and scene note each say their own", () => {
  const twice: string[] = [];
  for (const { name, recap } of cases)
    for (const shape of SHAPES) {
      const noteTop = GEO[shape].noteBase - 4 * 42;
      const c = contextOf(recap as never);
      const plan = planStory(c, shape);
      for (const [k, b] of plan.entries()) {
        if (!b.pace) continue;
        const t = b.ms - b.pace.fadeMs - 1;
        // The rules' own note, drawn on its scene's last beat.
        const last = !plan.slice(k + 1).some((x) => x.scene === b.scene) && (NOTE_SCENES as readonly string[]).includes(b.scene);
        const note = last ? (drawnNote(c.syn, null, b.scene as NoteScene, false) ?? undefined) : undefined;
        // The ship's counters are its figure, a grid of four; its words are its title and its note.
        const lines = b.id === "ship" ? b.pace.lines.slice(0, 1) : b.pace.lines;
        const items = drawnBeat(b.beat, t, { rm: false, note }).filter((x) => x.a > 0.05);
        const notes = (saidIn(items.filter((x) => x.y0 >= noteTop && x.y1 <= FRAMES[shape][1]), audit.wraps) as string[]).filter((s) => /[a-z]/.test(s));
        const said = [...lines, ...notes, ...(note ? [note] : [])].flatMap((l) => numbersIn(l).map((n) => [n, l] as const));
        const seen = new Map<string, string>();
        for (const [n, l] of said) {
          const first = seen.get(n);
          if (first !== undefined && first !== l) twice.push(`${name} ${shape} ${b.id}: ${n} in ${JSON.stringify(first)} and ${JSON.stringify(l)}`);
          else if (first === undefined) seen.set(n, l);
        }
      }
    }
  expect(twice).toEqual([]);
});

test("no word settles where the page's pause control sits on the narrowest phone, in either orientation", () => {
  const under: string[] = [];
  for (const { name, recap } of cases)
    for (const shape of SHAPES) {
      const box = CONTROL[shape];
      for (const b of planStory(contextOf(recap as never), shape)) {
        for (const t of [b.ms - (b.pace?.fadeMs ?? 300) - 1]) {
          for (const x of drawnBeat(b.beat, t, { rm: false }).filter((x) => x.a > 0.05)) if (x.x0 < box.x && x.y1 > box.y) under.push(`${name} ${shape} ${b.id}: ${JSON.stringify(x.s)}`);
        }
      }
    }
  expect([...new Set(under)]).toEqual([]);
});

// scripts/layout.ts checks the same on the page itself, the hint and control placed by the browser on phones with and
// without safe-area insets; these keep the story's own layout against src/column.ts's reach without a browser.
test("while the page's startup hint can show, no word the story draws sits under it, the sky's month initials included", () => {
  const under: string[] = [];
  for (const { name, recap } of cases)
    for (const shape of SHAPES) {
      const box = HINT[shape];
      let start = 0;
      for (const b of planStory(contextOf(recap as never), shape)) {
        if (start >= HINT_UNTIL_MS) break;
        for (let t = 0; t < b.ms && start + t < HINT_UNTIL_MS; t += 250)
          for (const x of drawnBeat(b.beat, t, { rm: false }).filter((x) => x.a > 0.05)) if (x.x1 > box.x0 && x.x0 < box.x1 && x.y1 > box.y0 && x.y0 < box.y1) under.push(`${name} ${shape} ${b.id}: ${JSON.stringify(x.s)}`);
        start += b.ms;
      }
    }
  expect([...new Set(under)]).toEqual([]);
});
