import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sampleRecap } from "../../fixtures/gen";
import { agentHoursLine, beatIncluded, brandAndYear, cardNumbers, lanesLegend, lanesLine, markFromLine, moonsLines, recordsGoneLine, rulesVoices, voicesLine } from "../src/beats";
import { drawn } from "./drawn";
import { derive } from "../src/data";
import { contextOf } from "../src/story";
import { planStory, SCENES } from "../src/scenes";
import { contradictions, saidIn } from "../scripts/contradictions.mjs";
import { audit } from "../src/type";

const edge = (name: string) => JSON.parse(readFileSync(join(import.meta.dir, "../../fixtures/edge", `${name}.json`), "utf8"));
const played = (recap: unknown) => {
  let at = 0;
  return planStory(contextOf(recap as never), "portrait").map((b) => ({ id: b.id, scene: b.scene, start: (at += b.ms) - b.ms }));
};
const scenes = (recap: unknown) => played(recap).map((b) => b.scene).filter((s, k, a) => s !== a[k - 1]);

test("the story plays time without you, then the fleet, then trust, what it built and the constellation", () => {
  expect(scenes(sampleRecap())).toEqual(["sky", "clock", "out", "fleet", "trust", "built", "constellation", "card"]);
  expect(SCENES.map((s) => s.id)).toEqual(["sky", "clock", "out", "fleet", "year", "trust", "built", "constellation", "card"]);
});

test("the sky lands on the hours without you at 6.7 s, after the title, the prompts and the agents' hours; a year with no agent records stays on prompts", () => {
  const sky = played(sampleRecap()).filter((b) => b.scene === "sky");
  expect(sky.map((b) => [b.id, b.start])).toEqual([["title", 0], ["spark", 1400], ["eruption", 4200], ["alone", 6700]]);
  expect(played(edge("zero-alone")).filter((b) => b.scene === "sky").map((b) => b.id)).toEqual(["title", "spark", "eruption"]);
  expect(played(edge("prompts-only")).filter((b) => b.scene === "sky").map((b) => b.id)).toEqual(["title", "spark"]);
  expect(drawn(edge("prompts-only"), "spark", 3000).map((x) => x.s)).toEqual(expect.arrayContaining(["Their records are gone.", "Your prompts still cover the whole period."]));
});

test("a tool that lost records names the day they start; a tool that kept them says nothing", () => {
  const r = sampleRecap();
  const sources = [
    { id: "claude-code", homes: 1, sessions: 40, promptsFrom: "2026-01-05", sessionsFrom: "2026-08-28", lastActivity: "2026-11-23" },
    { id: "codex", homes: 1, sessions: 9, promptsFrom: "2026-03-02", sessionsFrom: "2026-03-02", lastActivity: "2026-11-23" },
  ];
  expect(recordsGoneLine(derive({ ...r, sources } as never).coverage.lost)).toBe("Claude Code's records before 28 Aug are gone.");
  expect(recordsGoneLine(derive({ ...r, sources: [sources[1]] } as never).coverage.lost)).toBeNull();
  expect(recordsGoneLine([{ id: "claude-code", from: "2026-08-28" }, { id: "codex", from: "2026-09-03" }])).toBe("Claude Code's records before 28 Aug and Codex's before 3 Sep are gone.");
});

test("past the 500 drawn, no line states the cap as the busiest day's count", () => {
  expect(lanesLine(500, 2340)).toBe("500 of your 2,340 sessions on your busiest day, each a stream of light.");
  expect(lanesLine(500, null)).toBe("500 of your busiest day's sessions, each a stream of light.");
  expect(lanesLine(42, 42)).toBe("42 sessions on your busiest day, each a stream of light.");
  expect(lanesLine(1, 1)).toBe("1 session on your busiest day.");
  expect(markFromLine(500, 2340)).toBe("Drawn from 500 of your busiest day's 2,340 sessions, and who started whom.");
  expect(moonsLines(489, 489, 500, true)[0]).toBe("of the 500 drawn were started by other agents.");
  expect(moonsLines(165, 489, 500, true)[0]).toBe("of the 489 sessions agents started (of the 500 drawn)");
  expect(moonsLines(165, 489, 500, true)[2]).toBe("The other 324 came from agents not drawn here or not on record.");
  expect(moonsLines(26, 30, 40, false)[2]).toBe("The other 4 came from agents not on record that day.");
  const shown = { you: 11, agents: 480, unclear: 9 };
  expect(lanesLegend(shown, null, undefined, undefined).map((x) => x.s)).toEqual(["you started", "agents started", "unclear"]);
  expect(lanesLegend({ you: 3, agents: 2, unclear: 0 }, 5, 3, 2).map((x) => x.s)).toEqual(["3 you started", "2 agents started"]);
  const capLines = [lanesLine(500, 2340), lanesLine(500, null), markFromLine(500, 2340), markFromLine(500, null), ...moonsLines(165, 489, 500, true), ...moonsLines(489, 489, 500, true)].filter((l): l is string => !!l);
  for (const l of capLines) expect(l).not.toMatch(/(^|the )500 sessions/);
});

test("agent-hours stand beside the clock hours only when agents overlapped", () => {
  expect(agentHoursLine(3203 * 60, 1161 * 60)).toBe("3,203 agent-hours in 1,161 clock hours.");
  expect(agentHoursLine(50, 30)).toBe("50 agent-minutes in 30 clock minutes.");
  expect(agentHoursLine(600, 600)).toBeNull();
});

test("Two voices is one plain fraction with its range, and is left out under 5%", () => {
  expect(voicesLine(78, 84)).toBe("About 4 in 5 instructions your agents got came from other agents (78–84%).");
  expect(voicesLine(71, 76)).toBe("About 3 in 4 instructions your agents got came from other agents (71–76%).");
  expect(voicesLine(48, 52)).toBe("About half the instructions your agents got came from other agents (48–52%).");
  expect(voicesLine(2, 4)).toBeNull();
});

test("What it built draws only counters above 0, and is skipped when fewer than two are", () => {
  const r = sampleRecap();
  const ship = (s: object) => beatIncluded("ship", contextOf({ ...r, shipping: { commitsByAgents: 0, pullRequestsOpened: 0, testRuns: 0, filesEdited: 0, ...s } } as never));
  expect(ship({ commitsByAgents: 12 })).toBe(false);
  expect(ship({ filesEdited: 900 })).toBe(false);
  expect(ship({ commitsByAgents: 12, testRuns: 3 })).toBe(true);
  expect(ship({ filesEdited: 900, pullRequestsOpened: 2 })).toBe(true);
});

test("the longest run uses neutral words up to half alone and mentions absence past half", () => {
  const r = sampleRecap();
  for (const [minutesAlone, statement] of [
    [0, "An agent kept working, unbroken."],
    [6, "An agent kept working, unbroken."],
    [7, "An agent kept working, unbroken, while you were away."],
  ] as const) {
    const recap = { ...r, agentWork: { ...r.agentWork, longestRun: { ...r.agentWork.longestRun, minutes: 12, minutesAlone } } };
    const lines = drawn(recap, "run", 7100).filter((x) => x.a > 0.05).map((x) => x.s);
    expect(lines.filter((s) => /kept .*unbroken/.test(s)), String(minutesAlone)).toEqual([statement]);
    expect(lines).toContain("Their longest run");
  }
});

test("the new lines are known to the contradiction check and agree with a recap that has time alone and a fleet", () => {
  const lines = [
    "hours your agents worked without you.",
    "You sent 8,115 prompts. They worked 357 hours in all.",
    "Claude Code's records before 28 Aug are gone.",
    "12 hours ran overnight, with no word from you.",
    "3,203 agent-hours in 1,161 clock hours.",
    "About 4 in 5 instructions your agents got came from other agents (78–84%).",
    "agents started",
    lanesLine(500, 2340),
    ...moonsLines(165, 489, 500, true),
    ...moonsLines(489, 489, 500, true),
    "hours ran overnight, without you.",
    "An agent kept working, unbroken, while you were away.",
  ].filter((l): l is string => !!l);
  const recap = { agentWork: { minutes: 21420, minutesAlone: 300, minutesAloneOvernight: 40, longestRun: { minutes: 60, minutesAlone: 45 } }, fleet: { peakParallel: { sessions: 3 } }, totals: { prompts: 8115, sessions: 30, agentStartedSessions: 20, subagentSessions: 4 } };
  expect(contradictions(lines, recap)).toEqual([]);
  expect(contradictions(["Their records are gone.", "3,203 agent-hours in 1,161 clock hours."])).toEqual(['records: "Their records are gone." says gone; "3,203 agent-hours in 1,161 clock hours." says present']);
});

test("the card says what the share cards say: short labels, and the title line with the recap's own year", () => {
  const labels = (recap: unknown) => cardNumbers(contextOf(recap as never)).map((x) => x.label);
  expect(labels(sampleRecap())).toEqual(["hours without you", "agents at once"]);
  expect(labels(edge("zero-alone"))).toContain("hours your agents worked");
  expect(labels(edge("prompts-only"))).toEqual(["prompts you sent"]);
  expect(brandAndYear({ period: { to: "2031-01-02" } })).toBe("while you were away · 2031");
  expect(brandAndYear({ period: { to: "" } })).toBe("while you were away");
});

test("the short no-time-alone label still claims no time alone, so a year with time alone cannot carry it", () => {
  const recap = { agentWork: { minutes: 600, minutesAlone: 300, minutesAloneOvernight: 0 } };
  expect(contradictions(["hours without you", "while you were away · 2026", "prompts you sent", "agents at once"], recap)).toEqual([]);
  expect(contradictions(["hours your agents worked"], recap)).toEqual(['alone: "hours your agents worked" says none; "the recap: 300 of 600 agent minutes alone" says part']);
});

test("past the cap the whole day's person count takes in the unclear starts, and says so; the unclear swatch stays while unclear lanes are drawn", () => {
  const shown = { you: 11, agents: 480, unclear: 9 };
  expect(lanesLegend(shown, 565, 85, 480).map((x) => x.s)).toEqual(["85 started by you or unclear", "480 agents started", "unclear"]);
  expect(lanesLegend({ ...shown, you: 20, unclear: 0 }, 565, 85, 480).map((x) => x.s)).toEqual(["85 started by you or unclear", "480 agents started"]);
  expect(lanesLegend(shown, 565, -3, 480).map((x) => x.s)).toEqual(["you started", "agents started", "unclear"]);
  expect(lanesLegend(shown, 565, 300, 480).map((x) => x.s)).toEqual(["you started", "agents started", "unclear"]);
});

test("agent-hours compare the numbers as shown, in hours or minutes, singular or plural on both sides", () => {
  expect(agentHoursLine(64, 60)).toBeNull();
  expect(agentHoursLine(9 * 60 + 20, 9 * 60 - 10)).toBeNull();
  expect(agentHoursLine(120, 60)).toBe("2 agent-hours in 1 clock hour.");
  expect(agentHoursLine(1.4, 1)).toBeNull();
  expect(agentHoursLine(2, 1)).toBe("2 agent-minutes in 1 clock minute.");
});

test("the rules' Two voices range is left out when its upper end is under 5% before rounding", () => {
  expect(rulesVoices({ person: 955, agent: 45, uncertain: 0 })).toBeNull();
  expect(rulesVoices({ person: 950, agent: 30, uncertain: 20 })).toEqual([3, 5]);
});

test("a tool with no session records left says its records are gone, beside a tool that lost only its older ones", () => {
  const r = sampleRecap();
  const sources = [
    { id: "claude-code", homes: 1, sessions: 0, promptsFrom: "2026-01-05", sessionsFrom: "2026-01-05", lastActivity: "2026-11-23" },
    { id: "codex", homes: 1, sessions: 9, promptsFrom: "2026-03-02", sessionsFrom: "2026-09-03", lastActivity: "2026-11-23" },
  ];
  expect(recordsGoneLine(derive({ ...r, sources } as never).coverage.lost)).toBe("Claude Code's records are gone. Codex's records before 3 Sep are gone.");
});

test("partial coverage with no tool to name still says older agent work is gone, and four tools fit the wide stage whole", () => {
  const r = sampleRecap() as any;
  const kept = { ...r, coverage: { ...r.coverage, partial: true }, sources: [{ id: "codex", homes: 1, sessions: 9, promptsFrom: "2026-03-02", sessionsFrom: "2026-03-02", lastActivity: "2026-11-23" }] };
  expect(drawn(kept, "alone", 5000).map((x) => x.s)).toContain("Older agent work is no longer on disk.");
  const four = ["claude-code", "codex", "pi", "t3"].map((id, k) => ({ id, homes: 1, sessions: 9, promptsFrom: "2026-01-05", sessionsFrom: `2026-0${k + 5}-1${k}`, lastActivity: "2026-11-23" }));
  const lines = drawn({ ...kept, sources: four }, "alone", 5000, { shape: "wide" }).map((x) => x.s).filter((s) => /before|are gone/.test(s));
  expect(lines.join(" ")).toBe("Claude Code's records before 10 May, Codex's before 11 Jun, Pi's before 12 Jul and T3 Code's before 13 Aug are gone.");
});

test("What it built draws no counter at 0", () => {
  const r = sampleRecap();
  const said = drawn({ ...r, shipping: { commitsByAgents: 12, pullRequestsOpened: 0, testRuns: 3, filesEdited: 0 } }, "ship", 4000).map((x) => x.s);
  expect(said).toEqual(expect.arrayContaining(["12", "3", "commits by agents", "test runs"]));
  expect(said.filter((x) => x === "0" || /pull requests|files edited/.test(x))).toEqual([]);
});

test("the fleet's agent note goes on its last beat, clear of every other line", () => {
  const r = sampleRecap() as any;
  const lone = { ...r, voices: { person: 990, agent: 5, uncertain: 5, appRecordShare: 0 }, fleet: { ...r.fleet, peakDay: { ...r.fleet.peakDay, sessions: r.fleet.peakDay.sessions.map((x: any) => ({ ...x, parent: undefined, startedBy: "person", kind: "session" })) } } };
  for (const shape of ["portrait", "wide"] as const) {
    const said = drawn(lone, "lanes", 4800, { note: "A note from the agent.", shape });
    const note = said.find((x) => x.s === "A note from the agent.")!;
    expect(note.a).toBeGreaterThan(0.5);
    for (const x of said) if (x !== note) expect(Math.abs(x.y - note.y)).toBeGreaterThan(20);
  }
});

test("on a phone the clock's agent note arrives with the night, under the helix, after the overnight line", () => {
  const at = (t: number) => drawn(sampleRecap(), "overnight", t, { note: "A note from the agent.", rm: false }).find((x) => x.s === "A note from the agent.");
  const night = drawn(sampleRecap(), "overnight", 3000, { rm: false }).find((x) => x.s.endsWith("ran overnight, without you."))!;
  expect(at(0)?.a ?? 0).toBe(0);
  expect(at(3000)!.a).toBeGreaterThan(0.5);
  expect(at(3000)!.y).toBeGreaterThan(night.y);
});

test("with no overnight hours the clock does not tip forward to the night, and says nothing ran overnight without you", () => {
  const r = sampleRecap() as any;
  const recap = { ...r, agentWork: { ...r.agentWork, minutesAloneOvernight: 0 } };
  expect(played(recap).filter((b) => b.scene === "clock").map((b) => b.id)).toEqual(["peaks"]);
  expect(drawn(recap, "peaks", 4000).map((x) => x.s)).toContain("Nothing ran overnight without you.");
});

test("clocks are 24-hour everywhere", () => {
  for (const recap of [sampleRecap(), edge("night-owl"), edge("cross-midnight")])
    for (const id of ["peaks", "overnight", "run"]) {
      const said = played(recap).some((b) => b.id === id) ? drawn(recap, id, 3000).map((x) => x.s) : [];
      expect(said.filter((x) => /a\.m\.|p\.m\./.test(x))).toEqual([]);
      for (const x of said.filter((x) => /\d:\d\d/.test(x))) expect(x).toMatch(/(^|\D)([01]\d|2[0-4]):[0-5]\d(\D|$)/);
    }
});

test("a rules range whose upper end is 4.5% draws no Two voices line in the fleet", () => {
  const said = drawn({ ...sampleRecap(), voices: { person: 955, agent: 45, uncertain: 0, appRecordShare: 0 } }, "moons", 5000).map((x) => x.s);
  expect(said.some((s) => s.includes("instructions your agents got"))).toBe(false);
});

/** A made-up busiest day where agents started sessions but left no parent on record, so no moons follow. */
function unlinked(ids = [10, 11, 12, 13]) {
  const r = edge("no-moons");
  for (const s of r.fleet.peakDay.sessions) if (ids.includes(s.id)) Object.assign(s, { startedBy: "agent", decidedBy: "rules" });
  return { ...r, fleet: { ...r.fleet, peakDay: { ...r.fleet.peakDay, startedByAgents: ids.length, startedByPerson: r.fleet.peakDay.total - ids.length } }, totals: { ...r.totals, agentStartedSessions: 41 } };
}

test("agents' starts with no parent on record are said on the lanes, since no moons follow, and held to the recap", () => {
  const recap = unlinked();
  expect(played(recap).some((b) => b.id === "moons")).toBe(false);
  for (const shape of ["portrait", "wide"] as const) {
    const said = saidIn(drawn(recap, "lanes", 5000, { shape }), audit.wraps);
    expect(said).toContain("4 started by agents, with no parent on record.");
    expect(contradictions(said, recap)).toEqual([]);
  }
  expect(drawn(unlinked([10]), "lanes", 5000).map((x) => x.s)).toContain("1 started by an agent, with no parent on record.");
  expect(drawn(edge("no-moons"), "lanes", 5000).map((x) => x.s).filter((s) => s.includes("no parent on record"))).toEqual([]);
  expect(contradictions(["5 started by agents, with no parent on record."], recap)).toEqual([
    'unlinked: "the recap: 4 of the busiest day\'s sessions drawn were started by agents, none with a parent on record" says 4; "5 started by agents, with no parent on record." says 5',
  ]);
  const linked = { ...recap, fleet: { ...recap.fleet, peakDay: { ...recap.fleet.peakDay, sessions: recap.fleet.peakDay.sessions.map((s: any) => (s.id === 11 ? { ...s, parent: 3 } : s)) } } };
  expect(contradictions(["4 started by agents, with no parent on record."], linked)).toHaveLength(1);
});

test("on the wide stage the unlinked line keeps the agent note clear of the legend", () => {
  for (const note of ["A note from the agent.", "A note from the agent that runs long enough to need both of its lines on the wide stage."]) {
    const said = drawn(unlinked(), "lanes", 5000, { shape: "wide", note });
    const box = said.filter((x) => x.a > 0.25);
    for (let i = 0; i < box.length; i++)
      for (let j = i + 1; j < box.length; j++) {
        const [p, q] = [box[i], box[j]];
        const w = Math.min(p.x1, q.x1) - Math.max(p.x0, q.x0);
        const h = Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0);
        expect([p.s, q.s, w > 4 && h > 6]).toEqual([p.s, q.s, false]);
      }
  }
});

test("the clock's axis names its foot 24:00, and lets it go with the day's hours when the helix tips to the night", () => {
  for (const shape of ["portrait", "wide"] as const) {
    const peaks = drawn(sampleRecap(), "peaks", 3000, { shape });
    const label = (said: typeof peaks, s: string) => said.find((x) => x.s === s) ?? { y: 0, a: 0 };
    expect(peaks.map((x) => x.s)).toEqual(expect.arrayContaining(["00:00", "06:00", "12:00", "18:00", "24:00"]));
    expect(label(peaks, "24:00").y).toBeGreaterThan(label(peaks, "18:00").y);
    expect(label(peaks, "24:00").a).toBeCloseTo(label(peaks, "18:00").a);
    for (const t of [300, 3000]) {
      const night = drawn(sampleRecap(), "overnight", t, { shape, rm: false });
      expect(label(night, "24:00").a).toBeCloseTo(label(night, "18:00").a);
    }
  }
});

test("the opening ends with the prompts and the agents' hours as small lines under its number, held to the recap", () => {
  const r = sampleRecap() as any;
  const hours = Math.round(r.agentWork.minutes / 60);
  for (const shape of ["portrait", "wide"] as const) {
    const said = drawn(r, "alone", 3000, { shape });
    const at = (s: string) => said.find((x) => x.s === s)!;
    const sent = at(`You sent ${r.totals.prompts.toLocaleString("en-US")} prompts.`);
    const worked = at(`They worked ${hours.toLocaleString("en-US")} hours in all.`);
    expect(sent.y).toBeGreaterThan(at("of those hours, without you.").y);
    expect(worked.y).toBeGreaterThan(sent.y);
    expect(said.filter((x) => x.s.length > 1 && x.y > worked.y).every((x) => x.y - worked.y > 40)).toBe(true);
    expect(contradictions(said.map((x) => x.s), r)).toEqual([]);
    expect(drawn(r, "eruption", 2000, { shape }).map((x) => x.s).filter((s) => /^You sent|^They worked/.test(s))).toEqual([]);
  }
  const zero = edge("zero-alone");
  const last = drawn(zero, "eruption", 3000).map((x) => x.s);
  expect(last).toContain(`You sent ${zero.totals.prompts.toLocaleString("en-US")} prompts.`);
  expect(last.some((s) => s.startsWith("They worked"))).toBe(false);
  expect(contradictions(["You sent 9 prompts."], r)).toEqual([`prompts: "You sent 9 prompts." says 9; "the recap: ${r.totals.prompts} prompts" says ${r.totals.prompts}`]);
  expect(contradictions(["They worked 3 hours in all."], r)).toHaveLength(1);
  expect(contradictions(["You sent 1 prompt. They worked 45 minutes in all."], { totals: { prompts: 1 }, agentWork: { minutes: 45, minutesAlone: 0 } })).toEqual([]);
});

test("the card says where agent work starts when the records are partial, under the numbers as the share cards do, held to the recap", () => {
  const partial = edge("partial-30");
  for (const shape of ["portrait", "wide"] as const) {
    const said = drawn(partial, "card", 5800, { shape });
    const cover = said.find((x) => x.s === "agent work since 17 Aug")!;
    const label = said.find((x) => x.s === "hours without you")!;
    const brand = said.find((x) => x.s.startsWith("while you were away"))!;
    expect(cover.a).toBeGreaterThan(0.75);
    expect(cover.y1 - cover.y0).toBeGreaterThan(29.5);
    expect(cover.y0 - label.y1).toBeGreaterThan(6);
    expect(brand.y0 - cover.y1).toBeGreaterThan(30);
    for (const x of said) if (x !== cover) expect(Math.min(cover.y1, x.y1) - Math.max(cover.y0, x.y0) > 0 && Math.min(cover.x1, x.x1) > Math.max(cover.x0, x.x0)).toBe(false);
    expect(contradictions(said.map((x) => x.s), partial)).toEqual([]);
    expect(drawn(edge("full-coverage"), "card", 5800, { shape }).map((x) => x.s).filter((s) => s.startsWith("agent work since"))).toEqual([]);
  }
  expect(contradictions(["agent work since 18 Aug"], partial)).toEqual(['since: "agent work since 18 Aug" says 18 Aug; "the recap: agent records from 2026-08-17" says 17 Aug']);
  expect(contradictions(["agent work since 17 Aug"], edge("full-coverage"))).toHaveLength(1);
});
