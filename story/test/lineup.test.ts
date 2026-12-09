import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sampleRecap } from "../../fixtures/gen";
import { agentHoursLine, beatIncluded, brandAndYear, cardNumbers, coverNote, FRAMES, lanesLegend, markFromLine, recordsGoneLine, rulesVoices, voicesLine } from "../src/beats";
import { NOTE_SCENES } from "../src/insights";
import { drawn, moreOf } from "./drawn";
import { derive } from "../src/data";
import { contextOf } from "../src/story";
import { planStory, SCENES } from "../src/scenes";
import { contradictions, saidIn } from "../../share-link/shared/claims.mjs";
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

test("the sky lands on the hours without you at 7.3 s, after the title, the prompts and the agents' hours, each held for its words; its coverage note waits for the startup hint; a year with no agent records stays on prompts", () => {
  const sky = played(sampleRecap()).filter((b) => b.scene === "sky");
  expect(sky.map((b) => [b.id, b.start])).toEqual([["title", 0], ["spark", 1960], ["eruption", 4760], ["alone", 7260]]);
  // The agents' hours start inside the hint's 5.35 s: their coverage note comes in at 5.75 s, and the hours without you say it again.
  const note = (t: number) => drawn(sampleRecap(), "eruption", t).some((x) => /since/.test(x.s));
  expect([note(500), note(1100)]).toEqual([false, true]);
  expect(played(edge("zero-alone")).filter((b) => b.scene === "sky").map((b) => b.id)).toEqual(["title", "spark", "eruption"]);
  expect(played(edge("prompts-only")).filter((b) => b.scene === "sky").map((b) => b.id)).toEqual(["title", "spark"]);
  expect(drawn(edge("prompts-only"), "spark", 3000).map((x) => x.s)).toContain("Their records are gone.");
  expect(drawn(edge("prompts-only"), "spark", 3000).map((x) => x.s)).not.toContain("Your prompts still cover the whole period.");
  expect(saidIn(drawn(edge("prompts-only"), "spark", 4500), audit.wraps)).toEqual(expect.arrayContaining(["Their records are gone.", "Your prompts still cover the whole period."]));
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

test("past the 500 drawn, no line states the cap as the day's count; no frame says \"busiest day\", \"unclear\" or \"500 sessions\"", () => {
  expect(markFromLine("6 November", true)).toBe("Drawn from your sessions on 6 November, and which agent started which.");
  expect(markFromLine("6 November", false)).toBe("Drawn from your sessions on 6 November.");
  expect(markFromLine(null, false)).toBe("Drawn from your sessions on the day the most ran at once.");
  expect(lanesLegend({ you: 11, agents: 480, unclear: 9 }).map((x) => x.s)).toEqual(["you started", "agents started"]);
  expect(lanesLegend({ you: 0, agents: 480, unclear: 20 }).map((x) => x.s)).toEqual(["agents started"]);
  const r = edge("fleet-500");
  for (const shape of ["portrait", "wide"] as const) {
    const plan = planStory(contextOf(r), shape);
    for (const id of ["lanes", "moons", "join"]) {
      const b = plan.find((x) => x.id === id)!;
      const lines = drawn(r, id, b.ms - 500, { shape, rm: false }).filter((x) => x.a > 0.05).map((x) => x.s);
      expect([shape, id, lines.filter((l) => /\bunclear\b|busiest day|(^|the )500 sessions|500 drawn/.test(l))]).toEqual([shape, id, []]);
    }
    const moons = plan.find((x) => x.id === "moons")!;
    const hero = drawn(r, "moons", moons.ms - 500, { shape, rm: false }).find((x) => /^[\d,]+$/.test(x.s))!.s;
    expect([shape, hero]).toEqual([shape, String(r.fleet.peakDay.startedByAgents)]);
  }
});

test("the year's agent hours, added up, are said in Read as text as the year's, only when agents overlapped", () => {
  expect(agentHoursLine(3203 * 60, 1161 * 60)).toBe("This year, added up, your agents worked 3,203 hours in the 1,161 hours any of them was working.");
  expect(agentHoursLine(50, 30)).toBe("This year, added up, your agents worked 50 minutes in the 30 minutes any of them was working.");
  expect(agentHoursLine(600, 600)).toBeNull();
});

test("Two voices is the range, or one rounded share when the range is under 3 points wide, and is left out under 5%", () => {
  expect(voicesLine(78, 84)).toBe("Other agents wrote 78–84% of the instructions your agents got.");
  expect(voicesLine(12, 19)).toBe("Other agents wrote 12–19% of the instructions your agents got.");
  expect(voicesLine(71, 73)).toBe("Other agents wrote about 72% of the instructions your agents got.");
  expect(voicesLine(48, 48)).toBe("Other agents wrote about 48% of the instructions your agents got.");
  expect(voicesLine(70, 73)).toBe("Other agents wrote 70–73% of the instructions your agents got.");
  expect(voicesLine(2, 4)).toBeNull();
});

test("the coverage note is one sentence: agent work's start, then each named tool's own, with no unknown tool and no bad date", () => {
  expect(coverNote("agent work since 8 Oct", [{ id: "claude-code", from: "2026-10-23" }])).toBe("Agent work since 8 Oct, Claude Code's since 23 Oct.");
  expect(coverNote("time alone since 8 Oct", [{ id: "codex", from: null }])).toBe("Time alone since 8 Oct, Codex's records are gone.");
  expect(coverNote("agent work since 8 Oct", [{ id: "mystery", from: "2026-10-23" }, { id: "pi", from: "2026-02-31" }])).toBe("Agent work since 8 Oct.");
  expect(coverNote("", [])).toBeNull();
});

test("What it built draws only counters above 0, and is skipped when fewer than two are", () => {
  const r = sampleRecap();
  const ship = (s: object) => beatIncluded("ship", contextOf({ ...r, shipping: { commitsByAgents: 0, pullRequestsOpened: 0, testRuns: 0, filesEdited: 0, ...s } } as never));
  expect(ship({ commitsByAgents: 12 })).toBe(false);
  expect(ship({ filesEdited: 900 })).toBe(false);
  expect(ship({ commitsByAgents: 12, testRuns: 3 })).toBe(true);
  expect(ship({ filesEdited: 900, pullRequestsOpened: 2 })).toBe(true);
});

test("the longest run says the same label however much of it was alone, with no median run and no flourish", () => {
  const r = sampleRecap();
  for (const minutesAlone of [0, 6, 7]) {
    const recap = { ...r, agentWork: { ...r.agentWork, longestRun: { ...r.agentWork.longestRun, minutes: 12, minutesAlone } } };
    const b = planStory(contextOf(recap as never), "portrait").find((x) => x.id === "run")!;
    const lines = drawn(recap, "run", b.ms - 500, { rm: false }).filter((x) => x.a > 0.05).map((x) => x.s);
    expect([minutesAlone, lines.filter((s) => /unbroken|median|Their longest run/.test(s))]).toEqual([minutesAlone, []]);
    expect(lines.join(" ")).toContain("the longest one agent kept working without you stepping in.");
  }
});

test("the new lines are known to the contradiction check and agree with a recap that has time alone and a fleet", () => {
  const lines = [
    "hours your agents worked without you.",
    "Out of 357 hours in all.",
    "Agent work since 8 Oct, Claude Code's since 23 Oct.",
    "Your latest night: 01:42 on 20 November.",
    "the longest one agent kept working without you stepping in.",
    "It ran in Claude Code and made 1,228 tool calls.",
    "agents working at once, on 6 November.",
    "agents working at once, on 6 November, 2 of them scripted.",
    "Other agents wrote 78–84% of the instructions your agents got.",
    "500 of the day's 2,340 sessions shown.",
    "agents started",
    "you started",
    "sessions that day were started by other agents.",
    "Of the 75 sessions that day, you started 42 and agents started 30. For 3, the records don't say who did.",
    "26 of them circle the agent that started them. For the other 4, the records don't say which agent did.",
    "This year, added up, your agents worked 3,203 hours in the 1,161 hours any of them was working.",
    "4 subagents this year.",
    "hours ran overnight, without you.",
    "Each red flicker is one of them.",
    "Interruptions since 8 Oct, Claude Code's since 23 Oct.",
    "Corrections need the smarter mode.",
    "Warm is your prompts, cool is their time alone.",
    "Drawn from your sessions on 6 November, and which agent started which.",
    "Most at once: 3.",
  ];
  const recap = { agentWork: { minutes: 21420, minutesAlone: 300, minutesAloneOvernight: 40, longestRun: { minutes: 60, minutesAlone: 45 } }, fleet: { peakParallel: { sessions: 3 } }, totals: { prompts: 8115, sessions: 30, agentStartedSessions: 20, subagentSessions: 4 }, trust: { interruptions: { count: 3 } } };
  expect(contradictions(lines, recap)).toEqual([]);
  expect(contradictions(["Their records are gone.", "This year, added up, your agents worked 3,203 hours in the 1,161 hours any of them was working."])).toEqual([
    'records: "Their records are gone." says gone; "This year, added up, your agents worked 3,203 hours in the 1,161 hours any of them was working." says present',
  ]);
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

test("agent hours compare the numbers as shown, in hours or minutes, singular or plural on both sides", () => {
  expect(agentHoursLine(64, 60)).toBeNull();
  expect(agentHoursLine(9 * 60 + 20, 9 * 60 - 10)).toBeNull();
  expect(agentHoursLine(120, 60)).toBe("This year, added up, your agents worked 2 hours in the 1 hour any of them was working.");
  expect(agentHoursLine(1.4, 1)).toBeNull();
  expect(agentHoursLine(2, 1)).toBe("This year, added up, your agents worked 2 minutes in the 1 minute any of them was working.");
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

test("partial coverage with no tool to name still says older agent work is gone, and four tools' starts fit the wide stage whole in one note", () => {
  const r = sampleRecap() as any;
  const kept = { ...r, coverage: { ...r.coverage, partial: true }, sources: [{ id: "codex", homes: 1, sessions: 9, promptsFrom: "2026-03-02", sessionsFrom: "2026-03-02", lastActivity: "2026-11-23" }] };
  expect(drawn(kept, "alone", 5000).map((x) => x.s)).toContain("Older agent work is no longer on disk.");
  const four = ["claude-code", "codex", "pi", "t3"].map((id, k) => ({ id, homes: 1, sessions: 9, promptsFrom: "2026-01-05", sessionsFrom: `2026-0${k + 5}-1${k}`, lastActivity: "2026-11-23" }));
  const said = drawn({ ...kept, sources: four }, "alone", 5000, { shape: "wide" });
  const note = saidIn(said, audit.wraps).find((s) => s.startsWith("Agent work since"));
  expect(note).toMatch(/^Agent work since \d{1,2} [A-Z][a-z]{2}, Claude Code's since 10 May, Codex's since 11 Jun, Pi's since 12 Jul, T3 Code's since 13 Aug\.$/);
  for (const x of said.filter((x) => note!.includes(x.s))) expect([x.s, x.x0 >= 14 && x.x1 <= 1920 - 14]).toEqual([x.s, true]);
});
test("What it built draws no counter at 0", () => {
  const r = sampleRecap();
  const said = drawn({ ...r, shipping: { commitsByAgents: 12, pullRequestsOpened: 0, testRuns: 3, filesEdited: 0 } }, "ship", 4000).map((x) => x.s);
  expect(said).toEqual(expect.arrayContaining(["12", "3", "commits by agents", "test runs"]));
  expect(said.filter((x) => x === "0" || /pull requests|files edited/.test(x))).toEqual([]);
});

test("each scene's last beat draws the note it is given, in the frame, once its words have landed", () => {
  const r = sampleRecap() as any;
  for (const shape of ["portrait", "wide"] as const) {
    const plan = planStory(contextOf(r), shape);
    for (const scene of NOTE_SCENES) {
      const last = plan.filter((b) => b.scene === scene).at(-1)!;
      const at = drawn(r, last.id, last.ms - (last.pace?.fadeMs ?? 300) - 1, { shape, note: "A note from the agent.", rm: false });
      const note = at.filter((x) => x.s === "A note from the agent." && x.a > 0.5);
      expect([shape, scene, note.length, note.every((x) => x.x0 >= 14 && x.x1 <= FRAMES[shape][0] - 14)]).toEqual([shape, scene, 1, true]);
    }
  }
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

test("agents' starts with no parent on record are said in Read as text, since no moons follow, and held to the recap", () => {
  const recap = unlinked();
  expect(played(recap).some((b) => b.id === "moons")).toBe(false);
  for (const shape of ["portrait", "wide"] as const) {
    const lanes = planStory(contextOf(recap as never), shape).find((b) => b.id === "lanes")!;
    const said = saidIn(drawn(recap, "lanes", lanes.ms - 500, { shape }), audit.wraps);
    expect(said.filter((s) => /parent|records don't say/.test(s))).toEqual([]);
    const more = moreOf(recap, "lanes", { shape });
    expect(more).toContain("The records don't say which agents started them.");
    expect(more.find((s) => s.startsWith("Of the "))).toMatch(/agents started 4\.$/);
    expect(contradictions([...said, ...more], recap)).toEqual([]);
  }
  expect(moreOf(edge("no-moons"), "lanes").filter((s) => s.includes("records don't say which agents"))).toEqual([]);
});
test("on the wide stage the unlinked line keeps the agent note clear of the legend", () => {
  // A note on one line, and one long enough for both of its lines beside the pause control.
  for (const note of ["A note from the agent.", "Most nights ran past 02:00 in copper-meadow, nobody there."]) {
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

test("the opening's last beat says the hours without you, then how many in all as its support; the prompts are not said twice", () => {
  const r = sampleRecap() as any;
  const hours = Math.round(r.agentWork.minutes / 60);
  for (const shape of ["portrait", "wide"] as const) {
    const said = drawn(r, "alone", 3000, { shape });
    const at = (s: string) => said.find((x) => x.s === s)!;
    const outOf = at(`Out of ${hours.toLocaleString("en-US")} hours in all.`);
    const label = said.filter((x) => "hours your agents worked without you.".includes(x.s));
    expect(label.length).toBeGreaterThan(0);
    expect(outOf.y).toBeGreaterThan(Math.max(...label.map((x) => x.y)));
    expect(said.filter((x) => /^You sent|^They worked/.test(x.s))).toEqual([]);
    expect(contradictions(saidIn(said, audit.wraps), r)).toEqual([]);
    expect(drawn(r, "eruption", 2000, { shape }).map((x) => x.s).filter((s) => /^Out of|^You sent|^They worked/.test(s))).toEqual([]);
  }
  expect(drawn(edge("zero-alone"), "eruption", 3000).map((x) => x.s).filter((s) => /^You sent|^They worked/.test(s))).toEqual([]);
  expect(contradictions(["Out of 3 hours in all."], r)).toHaveLength(1);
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

test("a tool's own agent-work start, once the recap records one, is the start its coverage note names", () => {
  const r = sampleRecap();
  const source = { id: "claude-code", homes: 1, sessions: 40, promptsFrom: "2026-01-05", sessionsFrom: "2026-08-28", lastActivity: "2026-11-23" };
  expect(derive({ ...r, sources: [source] } as never).coverage.lost).toEqual([{ id: "claude-code", from: "2026-08-28", late: true }]);
  expect(derive({ ...r, sources: [{ ...source, agentWorkFrom: "2026-09-04" }] } as never).coverage.lost).toEqual([{ id: "claude-code", from: "2026-09-04", late: true }]);
  expect(derive({ ...r, sources: [{ ...source, agentWorkFrom: "2026-02-31" }] } as never).coverage.lost).toEqual([{ id: "claude-code", from: "2026-08-28", late: true }]);
});

test("past the cap, every number in a fleet sentence is on one basis, the day's or the sessions shown, and says which", () => {
  const r = edge("fleet-500");
  const day = r.fleet.peakDay;
  const shown = day.sessions.length;
  const moons = moreOf(r, "moons");
  expect(moons.find((s) => s.startsWith("Of the ") && s.includes("circle"))).toMatch(new RegExp(`^Of the ${shown} sessions shown, agents started [\\d,]+: [\\d,]+ circle the agent that started them, and for the other [\\d,]+ the records don't say which agent did, or it isn't shown\\.$`));
  expect(moreOf(r, "lanes")[0]).toBe(`Of the day's ${day.total} sessions, agents started ${day.startedByAgents}; you started the other ${day.startedByPerson}, or the records don't say who did.`);
  // With no whole-day count, the moons' hero is the sessions shown, and its label says so.
  const noDay = { ...r, fleet: { ...r.fleet, peakDay: { ...day, startedByAgents: undefined, startedByPerson: undefined } } };
  const b = planStory(contextOf(noDay as never), "portrait").find((x) => x.id === "moons")!;
  const said = saidIn(drawn(noDay, "moons", b.ms - 500, { rm: false }), audit.wraps);
  expect(said).toContain(`of the ${shown} sessions shown were started by other agents.`);
  expect(moreOf(noDay, "lanes")[0]).toMatch(new RegExp(`^Of the ${shown} sessions shown, `));
  expect(contradictions([...said, ...moreOf(noDay, "lanes"), ...moreOf(noDay, "moons")], noDay)).toEqual([]);
  // A single agent-started session with no parent, and a day whose every start is unclear.
  expect(moreOf(unlinked([10]), "lanes")).toContain("The records don't say which agents started them.");
  const unknown = edge("no-moons");
  for (const s of unknown.fleet.peakDay.sessions) Object.assign(s, { startedBy: "unknown", parent: undefined, kind: "session" });
  expect(moreOf(unknown, "lanes")[0]).toBe(`For all ${unknown.fleet.peakDay.sessions.length} sessions that day, the records don't say who started them.`);
});

test("the fleet's totals name the recap's period: this year within one, otherwise since the month it starts", () => {
  const multi = edge("multi-year");
  const lines = [...moreOf(multi, "lanes"), ...moreOf(multi, "moons")];
  expect(lines.filter((s) => /this year/.test(s))).toEqual([]);
  expect(lines.filter((s) => /^Since Mar 2025, added up, |since Mar 2025\.$/.test(s)).length).toBe(2);
  expect(agentHoursLine(120, 60)).toMatch(/^This year, /);
});

test("a peak whose every agent was scripted says so in words, not the hero's number again", () => {
  const r = edge("fleet-500");
  const all = { ...r, fleet: { ...r.fleet, peakParallel: { ...r.fleet.peakParallel, scripted: r.fleet.peakParallel.sessions } } };
  const b = planStory(contextOf(all as never), "wide").find((x) => x.id === "lanes")!;
  expect(saidIn(drawn(all, "lanes", b.ms - 500, { shape: "wide", rm: false }), audit.wraps)).toContain("agents working at once, on 20 November, all of them scripted.");
});

test("when every start is unclear, the fleet says so once on its basis, whole day or shown, the count never twice", () => {
  const r = edge("fleet-500");
  const day = r.fleet.peakDay;
  const unknown = { ...r, fleet: { ...r.fleet, peakDay: { ...day, total: 685, startedByPerson: 0, startedByAgents: 0, startedByScript: 0, startedByUnknown: 685, sessions: day.sessions.map((s: any) => ({ ...s, startedBy: "unknown", parent: undefined, kind: "session" })) } } };
  expect(moreOf(unknown, "lanes")[0]).toBe("For all 685 of the day's sessions, the records don't say who started them.");
  const shownOnly = { ...unknown, fleet: { ...unknown.fleet, peakDay: { ...unknown.fleet.peakDay, startedByPerson: undefined, startedByAgents: undefined, startedByScript: undefined, startedByUnknown: undefined } } };
  expect(moreOf(shownOnly, "lanes")[0]).toBe(`For all ${day.sessions.length} sessions shown, the records don't say who started them.`);
  expect(contradictions([...moreOf(unknown, "lanes"), ...moreOf(shownOnly, "lanes")], unknown)).toEqual([]);
});
