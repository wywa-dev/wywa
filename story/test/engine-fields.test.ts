import { expect, mock, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sampleRecap } from "../../fixtures/gen";
import { lanesLegend, makeBuf, yearNote } from "../src/beats";
import { planStory } from "../src/scenes";
import { KEY_C, readFleet } from "../src/scenes/fleet";
import { contextOf } from "../src/story";
import { audit } from "../src/type";
import { contradictions, saidIn } from "../../share-link/shared/claims.mjs";
import { newTools, scriptedFleet } from "../scripts/engine-fields";
import { blankContext, drawn, moreOf } from "./drawn";

/**
 * The fields the engine is adding, each optional: a recap without them plays as before, and a
 * recap with them says what they mean. Synthetic recaps only.
 */
setDefaultTimeout(60_000);
const edge = (name: string) => JSON.parse(readFileSync(join(import.meta.dir, "../../fixtures/edge", `${name}.json`), "utf8"));

test("scripted runs get their own lane colour and key, never yours, and the lanes say how many of the peak were scripted", () => {
  const r = scriptedFleet(edge("fleet-500"));
  const f = readFleet(contextOf(r));
  expect(f.byScript).toBeGreaterThan(0);
  expect(f.S.filter((x) => x.script && (x.agent || x.unknown)).length).toBe(0);
  // The label's count is the figure's own: the peak's sessions tagged as scripts.
  const peak = new Set<number>(r.fleet.peakParallel.sessionIds);
  expect(r.fleet.peakDay.sessions.filter((x: { id: number; startedBy: string }) => peak.has(x.id) && x.startedBy === "script").length).toBe(r.fleet.peakParallel.scripted);
  expect(f.legend.map((x) => x.s)).toEqual(["you started", "agents started", "started by scripts"]);
  expect(lanesLegend({ you: 0, agents: 0, scripts: 4, unclear: 1 }).map((x) => x.s)).toEqual(["started by scripts"]);
  for (const shape of ["portrait", "wide"] as const) {
    const lanes = planStory(contextOf(r), shape).find((b) => b.id === "lanes")!;
    const said = saidIn(drawn(r, "lanes", lanes.ms - 500, { shape, rm: false }).filter((x) => x.a > 0.05), audit.wraps);
    expect(said).toEqual(expect.arrayContaining([`agents working at once, on 20 November, ${r.fleet.peakParallel.scripted} of them scripted.`, "started by scripts"]));
    expect(contradictions([...said, ...moreOf(r, "lanes", { shape }), ...moreOf(r, "moons", { shape })], r)).toEqual([]);
  }
});

test("past the cap the day's starts are said on the engine's footing, scripts on their own, and the year's scripted runs in Read as text", () => {
  const r = scriptedFleet(edge("fleet-500"));
  const day = r.fleet.peakDay;
  expect(moreOf(r, "lanes")[0]).toBe(`Of the day's ${day.total} sessions, you started ${day.startedByPerson}, agents started ${day.startedByAgents} and scripts started ${day.startedByScript}. For ${day.startedByUnknown}, the records don't say who did.`);
  expect(moreOf(r, "moons")).toContain("1,840 sessions this year were scripted runs.");
  // Without the engine's fields, nothing about scripts is said.
  expect([...moreOf(edge("fleet-500"), "lanes"), ...moreOf(edge("fleet-500"), "moons")].filter((s) => /script/i.test(s))).toEqual([]);
});

test("the Dispatcher's share of whole sessions leaves scripted runs out of its denominator", () => {
  const totals = { sessions: 100, agentStartedSessions: 30, subagentSessions: 0, scriptedSessions: 40 };
  expect(contradictions(["Whole sessions agents started: 50%"], { totals })).toEqual([]);
  expect(contradictions(["Whole sessions agents started: 30%"], { totals })).toHaveLength(1);
  expect(contradictions(["Whole sessions agents started: 30%"], { totals: { ...totals, scriptedSessions: undefined } })).toEqual([]);
});

test("tools with new names are named in the coverage note and the run's tool, and allowed as evidence", () => {
  const r = newTools(sampleRecap());
  const alone = planStory(contextOf(r), "wide").find((b) => b.id === "alone")!;
  const note = saidIn(drawn(r, "alone", alone.ms - 500, { shape: "wide", rm: false }), audit.wraps).find((s) => s.startsWith("Agent work since"));
  expect(note).toMatch(/OpenCode's since 20 Oct, Antigravity's since 28 Oct, Cursor's since 2 Nov, Gemini CLI's since 5 Nov\.$/);
  expect(moreOf(r, "run")[0]).toMatch(/^It ran in OpenCode and made [\d,]+ tool calls\.$/);
  const named = { ...r, archetype: { id: "polyglot", evidence: [{ label: "Sources in steady use", value: "OpenCode, Gemini CLI and Antigravity" }] } };
  const name = planStory(contextOf(named), "portrait").find((b) => b.id === "name")!;
  expect(drawn(named, "name", name.ms - 500, { rm: false }).map((x) => x.s).join(" ")).toContain("Sources in steady use: OpenCode, Gemini CLI and Antigravity.");
});

test("the year's note names the tools whose early records are missing, in one clause inside the note", () => {
  expect(yearNote("Agent work since 17 Aug, Claude Code's since 25 Oct.", ["claude-code"])).toBe("Agent work since 17 Aug, Claude Code's since 25 Oct; early Claude Code records are missing.");
  expect(yearNote(null, ["claude-code", "codex", "mystery"])).toBe("Early Claude Code and Codex records are missing.");
  expect(yearNote("Agent work since 17 Aug.", undefined)).toBe("Agent work since 17 Aug.");
  expect(yearNote(null, [])).toBeNull();
  expect(contradictions(["Agent work since 17 Aug, Claude Code's since 25 Oct; early Claude Code records are missing.", "Early Claude Code and Codex records are missing."], {})).toEqual([]);
});

test("the year scene draws that clause when the year window names expired sources", async () => {
  // The engine branch's year.mjs reads these from the recap's sources; this one stands in for it.
  const real = await import("../../share-link/shared/year.mjs");
  const original = { ...real };
  const window = real.yearOf;
  mock.module("../../share-link/shared/year.mjs", () => ({
    ...real,
    yearOf: (recap: unknown) => {
      const y = window(recap as never);
      return y && { ...y, comparableSources: ["pi"], expiredSources: ["codex"] };
    },
  }));
  const { yearRecaps } = await import("../scripts/year-fixtures");
  const r = yearRecaps()[0].recap;
  const b = planStory(contextOf(r), "wide").find((x) => x.id === "year")!;
  audit.on = true;
  audit.draws.length = 0;
  audit.wraps.length = 0;
  b.beat.text({ ctx: blankContext(), hide: false, rm: false }, b.ms - 500, 1);
  const said = saidIn(audit.draws.filter((x) => x.a > 0.05), audit.wraps);
  audit.on = false;
  mock.module("../../share-link/shared/year.mjs", () => original);
  expect(said.some((s: string) => /early Codex records are missing\.$/i.test(s))).toBe(true);
});

test("scripted lanes have a second cue besides their colour: they are dashed, and their key's star is a run of three", () => {
  const r = scriptedFleet(edge("fleet-500"));
  const c = contextOf(r);
  const f = readFleet(c);
  const lanes = planStory(c, "wide").find((b) => b.id === "lanes")!;
  const out = makeBuf(c.d.n);
  lanes.beat.fill(lanes.ms - 400, out, true);
  // Group the drawn points by colour: the scripted lanes' mint is the only colour whose beads split into lit and faint.
  const byColour = new Map<string, number[]>();
  for (let i = 0; i < c.d.n; i++) {
    if (out.a[i] <= 0.01) continue;
    const key = [out.r[i], out.g[i], out.b[i]].map((v) => v.toFixed(3)).join(",");
    (byColour.get(key) ?? byColour.set(key, []).get(key)!).push(out.a[i]);
  }
  const split = [...byColour.values()].filter((as) => as.length > 50).map((as) => {
    const top = Math.max(...as);
    return as.filter((a) => a < top * 0.25).length / as.length;
  });
  // Of the busy colours, one has about two beads in five faint (its dashes' gaps); the others have next to none.
  expect(split.filter((x) => x > 0.25 && x < 0.55).length).toBe(1);
  expect(f.byScript).toBeGreaterThan(0);
});

test("a short scripted run is dashed too: every other bead of a lane of under five is faint", () => {
  const r = scriptedFleet(edge("fleet-500"));
  // Every scripted session cut to its first twelve minutes: a lane of two or three beads.
  r.fleet.peakDay.sessions = r.fleet.peakDay.sessions.map((s: any) => (s.startedBy === "script" ? { ...s, end: new Date(Date.parse(s.start) + 12 * 60_000).toISOString().replace(".000Z", "+00:00") } : s));
  const c = contextOf(r);
  const lanes = planStory(c, "wide").find((b) => b.id === "lanes")!;
  const out = makeBuf(c.d.n);
  lanes.beat.fill(lanes.ms - 400, out, true);
  const byColour = new Map<string, number[]>();
  for (let i = 0; i < c.d.n; i++) {
    if (out.a[i] <= 0.01) continue;
    const key = [out.r[i], out.g[i], out.b[i]].map((v) => v.toFixed(3)).join(",");
    (byColour.get(key) ?? byColour.set(key, []).get(key)!).push(out.a[i]);
  }
  const faint = [...byColour.values()].filter((as) => as.length > 20).map((as) => as.filter((a) => a < Math.max(...as) * 0.25).length / as.length);
  expect(faint.filter((x) => x > 0.25 && x < 0.6).length).toBe(1);
});

test("a scripted run of one bead still differs without its colour: its stars are smaller than the same run's would be as an agent's", () => {
  const r = scriptedFleet(edge("fleet-500"));
  // Every scripted session cut to its first minute: a lane of one bead, which no dash can break.
  r.fleet.peakDay.sessions = r.fleet.peakDay.sessions.map((s: any) => (s.startedBy === "script" ? { ...s, end: new Date(Date.parse(s.start) + 60_000).toISOString().replace(".000Z", "+00:00") } : s));
  // The same day with those runs started by agents instead: the same lanes, in the agents' colour.
  const asAgents = structuredClone(r);
  asAgents.fleet.peakDay.sessions = asAgents.fleet.peakDay.sessions.map((s: any) => (s.startedBy === "script" ? { ...s, startedBy: "agent" } : s));
  const drawnOf = (recap: unknown) => {
    const c = contextOf(recap as never);
    const lanes = planStory(c, "wide").find((b) => b.id === "lanes")!;
    const out = makeBuf(c.d.n);
    lanes.beat.fill(lanes.ms - 400, out, true);
    return { out, n: c.d.n };
  };
  const a = drawnOf(r);
  const b = drawnOf(asAgents);
  const is = (o: typeof a.out, i: number, rgb: number[]) => Math.abs(o.r[i] - rgb[0]) + Math.abs(o.g[i] - rgb[1]) + Math.abs(o.b[i] - rgb[2]) < 1e-4;
  const pairs: [number, number][] = [];
  for (let i = 0; i < a.n; i++) if (a.out.a[i] > 0.01 && is(a.out, i, KEY_C.scripts) && is(b.out, i, KEY_C.agents) && a.out.x[i] === b.out.x[i] && a.out.y[i] === b.out.y[i]) pairs.push([a.out.s[i], b.out.s[i]]);
  expect(pairs.length).toBeGreaterThan(20);
  expect(pairs.filter(([script, agent]) => script > agent * 0.65)).toEqual([]);
});
