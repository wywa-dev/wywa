import { expect, setDefaultTimeout, test } from "bun:test";
import { edgeRecaps, sampleRecap } from "../../fixtures/gen";
import { checkLine, denominatorOf } from "../../share-link/shared/check.mjs";
import { contradictions } from "../../share-link/shared/claims.mjs";
import { evidenceOf, factsOf, NOTE_MAX, NOTE_SCENES, projectGroups, spotlightOf, synthesize } from "../../share-link/shared/synthesis.mjs";

/**
 * The rules' own telling of a year (share-link/shared/synthesis.mjs), and the check an agent's line must pass
 * (share-link/shared/check.mjs): a line stands only on the facts it cites, written as the story writes them.
 */
setDefaultTimeout(120000);
const all = [{ name: "sample", recap: sampleRecap() }, ...edgeRecaps()];
const edge = (name: string) => all.find((c) => c.name === name)!.recap;

test("the same recap gives the same thread and notes, one line each, no fact twice, and nothing the recap contradicts", () => {
  for (const { name, recap } of all) {
    const [a, b] = [synthesize(recap), synthesize(structuredClone(recap))];
    expect([name, a.threadId, a.notes, a.portrait]).toEqual([name, b.threadId, b.notes, b.portrait]);
    const texts = NOTE_SCENES.map((scene) => a.notes[scene]?.text).filter(Boolean) as string[];
    expect([name, texts.every((t) => t.length <= NOTE_MAX), new Set(texts).size]).toEqual([name, true, texts.length]);
    expect([name, a.portrait.length >= 1 && a.portrait.length <= 3]).toEqual([name, true]);
    // The film's lines and the Detail View's, the archetype's evidence rows among them, agree with each other and the recap.
    const told = [...texts, ...a.portrait, ...a.patterns.map((p) => p.body)];
    const rows = ((recap as any).archetype?.evidence ?? []).map((e: { label: string; value: string }) => `${e.label}: ${e.value}.`);
    expect([name, contradictions([...told, ...rows], recap, { agent: told })]).toEqual([name, []]);
  }
});

test("the thread picks the run Scene 3 shows and adds its own row under the name", () => {
  const night = edge("night-owl") as any;
  expect(synthesize(night).threadId).toBe("night");
  expect(spotlightOf(night).kind).toBe("overnight");
  expect(spotlightOf(night, "fleet").kind).toBe("longest");
  const rows = evidenceOf(sampleRecap(), "leash");
  expect(rows.slice(0, 2)).toEqual((sampleRecap() as any).archetype.evidence.slice(0, 2));
  expect(rows[2].label).toBe("Longest stretch alone");
});

test("an agent's line stands only on the facts it cites, written as the story writes them", () => {
  const recap = sampleRecap() as any;
  const facts = factsOf(recap);
  const text = (id: string) => facts.find((f) => f.id === id)!.text;
  const ok = `They worked ${text("alone")} without you.`;
  expect(checkLine(ok, recap, { facts, cited: ["alone"] })).toEqual([]);
  expect(checkLine(ok, recap, { facts, cited: ["prompts"] })).not.toEqual([]);
  expect(checkLine(`They worked ${text("alone")} without you, 3 times over.`, recap, { facts, cited: ["alone"] })).not.toEqual([]);
  expect(checkLine("Nearly two hundred runs went by.", recap, { facts, cited: [] })).not.toEqual([]);
  expect(checkLine("Most of it went to tidepool.", recap, { facts, cited: [], withheld: ["tidepool"] })).not.toEqual([]);
  expect(checkLine("You typed fix the flaky login test again.", recap, { facts, cited: [], echo: ["please fix the flaky login test again today"] })).not.toEqual([]);
});

test("a line gives no cause, and keeps who did what: the person prompts and stops, the agents work", () => {
  const recap = sampleRecap() as any;
  const facts = factsOf(recap);
  const text = (id: string) => facts.find((f) => f.id === id)!.text;
  expect(checkLine("A newer model made them need fewer stops.", recap, { facts, cited: [] })).not.toEqual([]);
  expect(checkLine("Switching models is why the year sped up.", recap, { facts, cited: [] })).not.toEqual([]);
  expect(checkLine(`You worked ${text("worked")} on your own.`, recap, { facts, cited: ["worked"] })).not.toEqual([]);
  expect(checkLine(`Your agents prompted you ${text("prompts")} times.`, recap, { facts, cited: ["prompts"], max: 200 })).not.toEqual([]);
  expect(checkLine(`You sent ${text("prompts")} prompts; they worked ${text("worked")}.`, recap, { facts, cited: ["prompts", "worked"], max: 200 })).toEqual([]);
  expect(checkLine(`They ran mostly without you on ${text("runs.mostlyAlone")} runs.`, recap, { facts, cited: ["runs"] })).toEqual([]);
  expect(checkLine(`You sent ${text("prompts")} prompts across ${text("sessions")} sessions.`, recap, { facts, cited: ["prompts", "sessions"] })).toEqual([]);
});

test("a word for which way the year went must agree with a cited trend, and more at once is never more alone", () => {
  const year = all.find(({ recap }) => synthesize(recap).measures.arc?.alone === "steady")!.recap as any;
  const facts = factsOf(year);
  expect(checkLine("Their share of time alone held steady.", year, { facts, cited: ["year.alone"] })).toEqual([]);
  expect(checkLine("More and more of their work ran without you.", year, { facts, cited: ["year.alone"] })).not.toEqual([]);
  expect(checkLine("Their time alone grew.", year, { facts, cited: [] })).not.toEqual([]);
  expect(checkLine("Their share of time alone fell.", year, { facts, cited: [] })).not.toEqual([]);
  expect(checkLine("Most of it fell between 00:00 and 06:00.", year, { facts, cited: [] })).toEqual([]);
  const still = edge("zero-alone") as any;
  expect(checkLine("They ran overnight, with you away.", still, { facts: factsOf(still), cited: [] })).not.toEqual([]);
  const words = [{ id: "early.words", kind: "count" as const, value: 31, text: "31" }, { id: "late.words", kind: "count" as const, value: 38, text: "38" }];
  expect(checkLine("Your longest prompts rose from 31 to 38 words.", null, { facts: words, cited: ["early", "late"] })).toEqual([]);
  expect(checkLine("Your longest prompts fell from 31 to 38 words.", null, { facts: words, cited: ["early", "late"] })).not.toEqual([]);
  const arc = [
    { id: "year.first.alone", kind: "pct" as const, value: 4, text: "4%" }, { id: "year.first", kind: "month" as const, value: "2026-01", text: "January" },
    { id: "year.last.alone", kind: "pct" as const, value: 60, text: "60%" }, { id: "year.last", kind: "month" as const, value: "2026-10", text: "October" },
  ];
  expect(checkLine("Time alone rose from 4% of their time in January to 60% in October.", null, { facts: arc, cited: ["year.first", "year.last"], max: 200 })).toEqual([]);
  expect(checkLine("Time alone fell from 4% of their time in January to 60% in October.", null, { facts: arc, cited: ["year.first", "year.last"], max: 200 })).not.toEqual([]);
  const more = [...words, { id: "early.median", kind: "count" as const, value: 9, text: "9" }];
  expect(checkLine("Your typical prompt kept to 9 words. The longest rose from 31 to 38 words.", null, { facts: more, cited: ["early", "late"], max: 200 })).toEqual([]);
});

test("a scene that shows one run is told only about it: a line about another names its date and never opens on It", () => {
  const facts = [
    { id: "standout.overnight.others", kind: "count" as const, value: 9, text: "9" },
    { id: "standout.overnight.startedAt.date", kind: "date" as const, value: "2026-12-02", text: "2 Dec" },
    { id: "episode.2.minutes", kind: "minutes" as const, value: 95, text: "1 h 35 min", scope: "agent" as const, agent: "claude" },
  ];
  const notMine = { facts, subject: ["longestRun"], owned: false };
  expect(checkLine("It ran beside 9 other sessions.", null, { ...notMine, cited: ["standout.overnight"] })).not.toEqual([]);
  expect(checkLine("That night 9 other sessions ran beside it.", null, { ...notMine, cited: ["standout.overnight"] })).not.toEqual([]);
  expect(checkLine("On 2 Dec, 9 other sessions ran beside another run.", null, { ...notMine, cited: ["standout.overnight"] })).toEqual([]);
  expect(checkLine("It finished on its own.", null, { ...notMine, cited: [] })).not.toEqual([]);
  expect(checkLine("It ran beside 9 other sessions.", null, { facts, cited: ["standout.overnight"], subject: ["standout.overnight"], owned: true })).toEqual([]);
  expect(checkLine("On 2 Dec, with Claude, one ran 1 h 35 min.", null, { facts, cited: ["standout.overnight", "episode.2"], max: 200 })).not.toEqual([]);
});

test("one agent's own sessions are said to be its own, and only facts ranked across every agent rank", () => {
  const own = [{ id: "project.1.runsStopped", kind: "count" as const, value: 12, text: "12", scope: "agent" as const, agent: "claude" }];
  expect(checkLine("You stopped lantern-field runs 12 times.", null, { facts: own, cited: ["project.1"] })).not.toEqual([]);
  expect(checkLine("With Claude, you stopped lantern-field runs 12 times.", null, { facts: own, cited: ["project.1"] })).toEqual([]);
  expect(checkLine("With Claude, you stopped lantern-field runs 12 times, more than any project.", null, { facts: own, cited: ["project.1"], max: 200 })).not.toEqual([]);
  expect(checkLine("You stopped lantern-field runs 12 times.", null, { facts: own, cited: ["project.1"], under: "claude" })).toEqual([]);
  const top = [{ id: "topPrompts.share", kind: "pct" as const, value: 36, text: "36%" }];
  expect(checkLine("Your top project took 36% of your prompts.", null, { facts: top, cited: ["topPrompts"] })).toEqual([]);
  expect(checkLine("Your top project took a third of your prompts.", null, { facts: top, cited: [] })).not.toEqual([]);
});

test("the share of sessions agents started is one measure: two lines that give it differently disagree", () => {
  const recap = { totals: { prompts: 10, sessions: 100, agentStartedSessions: 50, scriptedSessions: 20, subagentSessions: 3 } };
  expect(contradictions(["Agents started 63% of the sessions themselves.", "Whole sessions agents started: 63%."], recap)).toEqual([]);
  expect(contradictions(["Agents started 40% of the sessions themselves.", "Whole sessions agents started: 63%."], null)).not.toEqual([]);
  expect(contradictions(["Agents started 40% of the sessions themselves."], recap)).not.toEqual([]);
});

test("a share is shown only beside its whole: every share fact has one, and a line that gives another is dropped", () => {
  for (const { name, recap } of all) for (const f of factsOf(recap).filter((f) => f.kind === "pct")) expect([name, f.id, Boolean(denominatorOf(f.id))]).toEqual([name, f.id, true]);
  const facts = [{ id: "startedShare", kind: "pct" as const, value: 73, text: "73%" }];
  expect(checkLine("Other agents started 73% of the sessions you never opened.", null, { facts, cited: ["startedShare"] })).not.toEqual([]);
  expect(checkLine("Agents started 73% of the sessions not started by a script.", null, { facts, cited: ["startedShare"] })).toEqual([]);
});

test("sibling workspaces of one app are one project to the rules, as to the person", () => {
  const recap = structuredClone(sampleRecap()) as any;
  const row = (label: string, group: string | undefined, minutesAlone: number, prompts: number) => ({ ...recap.projects[0], label, ...(group && { group }), minutesAlone, prompts });
  recap.projects = [row("WorkspaceApp", "WorkspaceApp", 40, 10), row("WorkspaceApp", "WorkspaceApp", 40, 10), row("harbor", undefined, 60, 30)];
  expect(projectGroups(recap.projects).map((p) => [p.label, p.minutesAlone, p.prompts])).toEqual([["WorkspaceApp", 80, 20], ["harbor", 60, 30]]);
  const m = synthesize(recap).measures;
  expect([m.projects, m.topAlone?.label, m.topPrompts?.label]).toEqual([2, "WorkspaceApp", "harbor"]);
});

test("delegation depth says agents deep (never layers deep) and checkLine rejects layers/hand-offs for deepest", () => {
  const recap = structuredClone(sampleRecap()) as any;
  recap.totals = { ...recap.totals, sessions: 100, agentStartedSessions: 80, subagentSessions: 40, scriptedSessions: 0 };
  recap.fleet = { ...recap.fleet, deepestDelegation: 5 };
  const s = synthesize(recap);
  const dispatchPattern = s.patterns.find((p) => p.id === "dispatch")!.body;
  expect(dispatchPattern).toContain("5 agents deep");
  expect(dispatchPattern).not.toContain("layers deep");
  if (s.notes.constellation) {
    expect(s.notes.constellation.text).not.toContain("layers deep");
  }
  const facts = [{ id: "deepest", kind: "count" as const, value: 5, text: "5", who: "agents" as const }];
  expect(checkLine("Your agents ran chains 5 agents deep.", recap, { facts, cited: ["deepest"] })).toEqual([]);
  expect(checkLine("Your agents did their own hiring, 5 layers deep.", recap, { facts, cited: ["deepest"] })).not.toEqual([]);
  expect(checkLine("Your agents handed work across 5 hand-offs.", recap, { facts, cited: ["deepest"] })).not.toEqual([]);
});

test("comparable-only year arcs state that they count tools with complete records", () => {
  const recap = structuredClone(sampleRecap()) as any;
  recap.period = { from: "2026-01-01", to: "2026-04-05", firstActivity: "2026-01-01", lastActivity: "2026-04-05" };
  recap.sources = [
    { id: "claude-code", homes: 1, sessions: 30, promptsFrom: "2026-01-01", sessionsFrom: "2026-03-01", lastActivity: "2026-03-31" },
    { id: "codex", homes: 1, sessions: 40, promptsFrom: "2026-01-01", sessionsFrom: "2026-01-01", lastActivity: "2026-03-31" },
  ];
  recap.timeline = {
    months: [
      { month: "2026-01", all: { agentMinutes: 1200, presentMinutes: 1200, aloneMinutes: 600, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 2, activeDays: 10 }, comparable: { agentMinutes: 1200, presentMinutes: 1200, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 2, activeDays: 10 }, sources: { codex: { agentMinutes: 1200, presentMinutes: 1200, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 2, activeDays: 10 } } },
      { month: "2026-02", all: { agentMinutes: 2400, presentMinutes: 1200, aloneMinutes: 600, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 4, activeDays: 10 }, comparable: { agentMinutes: 2400, presentMinutes: 1200, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 4, activeDays: 10 }, sources: { codex: { agentMinutes: 2400, presentMinutes: 1200, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 4, activeDays: 10 } } },
      { month: "2026-03", all: { agentMinutes: 7200, presentMinutes: 1200, aloneMinutes: 600, longestRunMinutes: 120, longestRunStartedAt: null, maxParallel: 20, activeDays: 10 }, comparable: { agentMinutes: 4800, presentMinutes: 1200, longestRunMinutes: 90, longestRunStartedAt: null, maxParallel: 8, activeDays: 10 }, sources: { "claude-code": { agentMinutes: 2400, presentMinutes: 1200, longestRunMinutes: 120, longestRunStartedAt: null, maxParallel: 12, activeDays: 10 }, codex: { agentMinutes: 4800, presentMinutes: 1200, longestRunMinutes: 90, longestRunStartedAt: null, maxParallel: 8, activeDays: 10 } } },
    ],
    generations: [],
  };
  const s = synthesize(recap);
  const shiftCard = s.patterns.find((p) => p.id === "shift")!.body;
  expect(shiftCard).toContain("across tools with complete records");
  expect(shiftCard).toContain("from 2 to 8");
});
