import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Features, pick, scores } from "../../fixtures/archetype";
import { agentClaims, classified, contradictions, recapFacts, saidIn } from "../scripts/contradictions.mjs";

const recap = (minutes: number, minutesAlone: number) => ({ agentWork: { minutes, minutesAlone, minutesAloneOvernight: 0 }, fleet: { peakParallel: { sessions: 3 } }, trust: { corrections: { count: 4 }, interruptions: { count: 2 } } });

test("the zero-alone sky and a trust line that says the rest ran alone contradict", () => {
  expect(contradictions(["of them without you. You were there throughout.", "Every red flicker is you stepping in.", "The rest ran alone."])).toEqual([
    'alone: "of them without you. You were there throughout." says none; "The rest ran alone." says all',
  ]);
});

test("\"The rest ran alone.\" is false wherever the person was there for part of the time", () => {
  expect(contradictions(["of those hours, without you.", "Every red flicker is you stepping in.", "The rest ran alone."], recap(600, 300))).toEqual([
    'alone: "The rest ran alone." says all; "the recap: 300 of 600 agent minutes alone" says part',
  ]);
  expect(contradictions(["of those hours, without you.", "Every red flicker is you stepping in.", "Corrections need the smarter mode."], { ...recap(600, 300), trust: { interruptions: { count: 3 } } })).toEqual([]);
});

test("nothing overnight cannot stand beside a latest night in the small hours; nothing overnight without you can", () => {
  const late = "1:48 a.m. on 3 Nov: your latest night.";
  expect(contradictions(["Nothing ran overnight.", late])).toEqual(['night: "Nothing ran overnight." says none; "1:48 a.m. on 3 Nov: your latest night." says some']);
  expect(contradictions(["Nothing ran overnight without you.", late])).toEqual([]);
  expect(contradictions(["Nothing ran overnight.", "11:30 p.m. on 3 Nov: your latest night."])).toEqual([]);
});

test("records gone beside any count of agents contradict", () => {
  expect(contradictions(["Their records are gone.", "agents working at once.", "4 tool calls in one project"])).toEqual([
    'records: "Their records are gone." says gone; "agents working at once.", "4 tool calls in one project" say present',
  ]);
});

test("a recap's lines that agree pass, across topics", () => {
  const lines = ["of them without you. You were there throughout.", "They never", "worked alone.", "Their longest run", "The longest an agent ran on one prompt from you.", "No interruptions on record.", "agents working at once.", "agents at once"];
  expect(contradictions(lines, { ...recap(600, 0), trust: { corrections: { count: 0 }, interruptions: { count: 0 } } })).toEqual([]);
});

test("a line about time alone that no rule knows fails, so new copy cannot slip past", () => {
  expect(contradictions(["Your agents worked alone all night."])).toEqual(['unclassified claim: "Your agents worked alone all night." (add it to story/scripts/contradictions.mjs)']);
});

test("an absence claim about the longest run requires a majority of that run alone", () => {
  const line = "An agent kept working, unbroken, while you were away.";
  const base = recap(21, 9);
  const year = (minutesAlone?: number) => ({
    ...base,
    agentWork: { ...base.agentWork, longestRun: { minutes: 12, minutesAlone } },
  });
  for (const early of [undefined, 0, 6]) {
    expect(contradictions([line], year(early))).toEqual([
      `runAlone: "${line}" says most; "the recap: ${early ?? 0} of 12 longest-run minutes alone" says half or less`,
    ]);
  }
  expect(contradictions([line], year(7))).toEqual([]);
  expect(contradictions(["While you were away", "An agent kept working, unbroken."], recap(12, 0))).toEqual([]);
});

test("an archetype's evidence claims only when its value is not zero", () => {
  expect(contradictions(["No interruptions on record.", "Prompts stopped mid-turn: 0%"])).toEqual([]);
  expect(contradictions(["No interruptions on record.", "Prompts stopped mid-turn: 7%"])).toEqual(['interrupted: "No interruptions on record." says none; "Prompts stopped mid-turn: 7%" says some']);
});

const fleet = (sessions: number, subagentSessions: number, agentStartedSessions: number) => ({ ...recap(600, 300), totals: { sessions, subagentSessions, agentStartedSessions } });
const lanesAndMoons = ["12 agents started", "of the 12 sessions agents started that day", "orbit the agent that started them."];

test("the Dispatcher's share counts whole sessions agents started, never their subagents", () => {
  expect(contradictions([...lanesAndMoons, "Whole sessions agents started: 50%"], fleet(20, 10, 5))).toEqual([
    'wholeShare: "Whole sessions agents started: 50%" says 50%; "the recap: 5 of 20 whole sessions started by agents" says 25%',
  ]);
  expect(contradictions([...lanesAndMoons, "Whole sessions agents started: 25%"], fleet(20, 10, 5))).toEqual([]);
  expect(contradictions(["No chains: every agent was started by you.", "Whole sessions agents started: 0%"], fleet(20, 0, 0))).toEqual([]);
});

test("each count keeps its own words: whole sessions are the Dispatcher's alone, and its share never borrows the lanes' words", () => {
  expect(contradictions(["Sessions started by agents: 25%"])).toEqual([
    'words: "Sessions started by agents: 25%" gives a share in the words of the lanes and moons, which count every subagent; the Dispatcher\'s share is "Whole sessions agents started"',
  ]);
  expect(contradictions(["12 whole sessions agents started that day"])).toEqual([
    'words: "12 whole sessions agents started that day" says whole sessions, the words of the Dispatcher\'s share alone',
  ]);
});

test("no chains cannot stand beside sessions agents started, drawn or counted", () => {
  expect(contradictions(["No chains: every agent was started by you.", "Whole sessions agents started: 25%"])).toEqual([
    'started: "No chains: every agent was started by you." says none; "Whole sessions agents started: 25%" says some',
  ]);
  expect(contradictions(["No chains: every agent was started by you."], fleet(20, 10, 0))).toEqual([
    'started: "No chains: every agent was started by you." says none; "the recap: 10 of 30 sessions started by agents" says some',
  ]);
});

test("the lines of a wrapped text count as the text whole, so a fragment is never read alone", () => {
  const draws = [{ s: "hours your agents" }, { s: "worked without you" }, { s: "agents at once" }];
  expect(saidIn(draws, [{ whole: "hours your agents worked without you", lines: ["hours your agents", "worked without you"] }])).toEqual(["hours your agents worked without you", "agents at once"]);
});

const expired = { agentWork: { minutes: 0, minutesAlone: 0, minutesAloneOvernight: 0 }, fleet: { peakParallel: { sessions: 0 } }, totals: { prompts: 40, sessions: 0, subagentSessions: 0, agentStartedSessions: 0 }, coverage: { partial: true, promptsWithoutSession: 40, agentWorkFrom: "2026-10-22" }, trust: { corrections: { count: 0 }, interruptions: { count: 0 } } };

test("the checker recognizes a card branded with the recap's single day", () => {
  expect(contradictions(["while you were away · 22 Oct 2026"])).toEqual([]);
});

test("zero measured work does not establish that the agent records are gone", () => {
  const onRecord = { ...expired, totals: { ...expired.totals, prompts: 1, sessions: 1 }, coverage: { ...expired.coverage, promptsWithoutSession: 0 } };
  expect(contradictions(["Their records are gone."], onRecord)).toEqual([
    'records: "Their records are gone." says gone; "the recap: 1 retained session" says present',
  ]);
  for (const unknown of [
    { ...expired, coverage: { ...expired.coverage, partial: false } },
    { ...expired, coverage: { ...expired.coverage, promptsWithoutSession: 39 } },
    { ...expired, totals: { ...expired.totals, prompts: 0 }, coverage: { ...expired.coverage, promptsWithoutSession: 0 } },
  ]) {
    expect(recapFacts(unknown).filter(({ topic }) => topic === "records")).toEqual([]);
  }
});

test("an archetype's tagline is held to its own evidence and to the recap: the Conductor with no one at once fails", () => {
  expect(contradictions(["You kept a whole section playing at once.", "Most at once: 0", "At once on a typical day: 0"], expired)).toEqual([
    'fleet: "You kept a whole section playing at once." says many; "Most at once: 0", "At once on a typical day: 0" say none',
    'records: "You kept a whole section playing at once." says present; "the recap: 40 prompts without a retained session" says gone',
  ]);
  expect(contradictions(["You kept a whole section playing at once.", "Most at once: 21", "At once on a typical day: 6"], recap(600, 300))).toEqual([]);
});

test("hours-deep runs need a longest run of two hours or more", () => {
  const year = (longest: number, median: number) => ({ ...recap(600, 300), agentWork: { minutes: 600, minutesAlone: 300, minutesAloneOvernight: 0, longestRun: { minutes: longest }, medianRunMinutes: median } });
  expect(contradictions(["Hours-deep runs, start to finish, without you.", "Longest run: 7 min", "Typical run: 4 min"], year(7, 4))).toEqual([
    'longest: "Hours-deep runs, start to finish, without you." says hours; "Longest run: 7 min", "the recap: a longest run of 7 minutes" say short',
  ]);
  expect(contradictions(["Hours-deep runs, start to finish, without you.", "Longest run: 3 h 10 min", "Typical run: 48 min"], year(190, 48))).toEqual([]);
  expect(contradictions(["Short runs, quick turns, all day long.", "Runs a day: 61", "Typical run: under a minute"], year(30, 0.4))).toEqual([]);
  expect(contradictions(["Short runs, quick turns, all day long."], year(300, 40))).toEqual(['typical: "Short runs, quick turns, all day long." says short; "the recap: a median run of 40 minutes" says long']);
});

test("the Open Sky claims no agent work, so it stands beside records that are gone", () => {
  expect(contradictions(["Plenty of room left for your agents.", "Prompts: 40", "Active days: 6", "Agent records: gone", "Their records are gone."], expired)).toEqual([]);
  expect(contradictions(["Agent records: gone", "agents working at once."])).toEqual(['records: "Agent records: gone" says gone; "agents working at once." says present']);
});

test("every tagline in copy/archetypes.json and every evidence line the engine writes is classified", () => {
  const copy = JSON.parse(readFileSync(join(import.meta.dir, "../../copy/archetypes.json"), "utf8")) as Record<string, { tagline: string }>;
  const cases = JSON.parse(readFileSync(join(import.meta.dir, "../../fixtures/archetype-cases.json"), "utf8")) as { features: Features }[];
  const evidence = cases.flatMap((c) => scores(c.features).flatMap((a) => a.evidence).concat(pick(c.features).evidence)).filter((e) => e.value).map((e) => `${e.label}: ${e.value}`);
  const lines = [...new Set([...Object.values(copy).map((a) => a.tagline), ...evidence])];
  expect(lines.length).toBeGreaterThan(60);
  expect(lines.filter((l) => !classified(l))).toEqual([]);
});

test("the story's and the clip's subagents are the recap's subagent sessions, not its spawn calls", () => {
  const year = fleet(3100, 960, 2480);
  expect(contradictions(["960 subagents in all.", "Your agents started 960 subagents in all."], year)).toEqual([]);
  expect(contradictions(["2,890 subagents in all."], year)).toEqual(['subagents: "the recap: 960 subagent sessions on record" says 960; "2,890 subagents in all." says 2890']);
  expect(contradictions(["Your agents started 960 subagents in all.", "Their records are gone."])).toEqual([
    'records: "Your agents started 960 subagents in all." says present; "Their records are gone." says gone',
  ]);
});

const NEVER = "claims or implies you never stepped in; corrections are known only as a sampled range, so a year may have some whatever the rules found";

test("a line that claims or implies the person never stepped in fails, whatever the recap says", () => {
  const quiet = { ...recap(600, 300), trust: { corrections: { count: 0 }, interruptions: { count: 0 } } };
  for (const line of ["You never had to step in.", "The rest ran without you stepping in.", "You never stopped an agent, either.", "You never stepped in.", "No corrections found either."])
    expect(contradictions([line], quiet)).toEqual([`never: ${JSON.stringify(line)} ${NEVER}`]);
});

test("Trust's flickers and count are interruptions, and it names no rule-found correction count", () => {
  const trust = (corrections: number, interruptions: number) => ({ ...recap(600, 300), trust: { corrections: { count: corrections }, interruptions: { count: interruptions } } });
  const off = ["Every red flicker is you stepping in.", "times you stopped an agent mid-turn.", "Corrections need the smarter mode."];
  expect(contradictions(off, trust(40, 12))).toEqual([]);
  expect(contradictions(off, trust(40, 0))).toEqual([
    'interrupted: "Every red flicker is you stepping in.", "times you stopped an agent mid-turn." say some; "the recap: 0 interruptions" says none',
  ]);
  for (const old of ["and 3 corrections", "104 corrections · 61 interruptions", "Corrections are found from English phrases."])
    expect(contradictions([old], trust(3, 12))).toEqual([`unclassified claim: ${JSON.stringify(old)} (add it to story/scripts/contradictions.mjs)`]);
});

test("Trust's correction range stands beside interruptions or alone, and the rules' count never contradicts it", () => {
  const trust = (corrections: number, interruptions: number) => ({ ...recap(600, 300), trust: { corrections: { count: corrections }, interruptions: { count: interruptions } } });
  const estimate = "Corrections: an estimate from 280 of your messages to claude, each read by the agent that received it.";
  expect(contradictions(["Every red flicker is you stepping in.", "times you stopped an agent mid-turn.", "Corrections: about 1 in 6 of your messages, 14–22%", estimate], trust(0, 12))).toEqual([]);
  expect(contradictions(["14–22%", "of your messages were corrections, about 1 in 6.", "No interruptions on record.", estimate], trust(0, 0))).toEqual([]);
  const none = "Your agents needed no corrections this year.";
  expect(contradictions(["Corrections: about 1 in 6 of your messages, 14–22%", none], trust(0, 12), { agent: [none] })).toEqual([
    `never: "agent: ${none}" ${NEVER}`,
    'corrected: "Corrections: about 1 in 6 of your messages, 14–22%" says some; "agent: Your agents needed no corrections this year." says none',
  ]);
});

test("'up to' and an unglossed range claim nothing beyond what the range shows", () => {
  const none = "Your agents needed no corrections this year.";
  expect(contradictions(["Corrections: up to 6% of your messages", none], recap(600, 300), { agent: [none] })).toEqual([`never: "agent: ${none}" ${NEVER}`]);
  expect(contradictions(["up to 6%", "of your messages were corrections.", "No interruptions on record."], { ...recap(600, 300), trust: { interruptions: { count: 0 } } })).toEqual([]);
  expect(contradictions(["Corrections: 60–74% of your messages", none], recap(600, 300), { agent: [none] })).toContain('corrected: "Corrections: 60–74% of your messages" says some; "agent: Your agents needed no corrections this year." says none');
  for (const old of ["Corrections: nearly all of your messages, 60–74%", "of your messages were corrections, nearly all.", "Corrections: fewer than 1 in 100 of your messages, 0–1%"])
    expect(contradictions([old])).toEqual([`unclassified claim: ${JSON.stringify(old)} (add it to story/scripts/contradictions.mjs)`]);
});

test("a zero count of corrections or step-ins claims the person never stepped in", () => {
  for (const line of ["0 corrections this year.", "0 step-ins all year."]) expect(contradictions([line], recap(600, 300), { agent: [line] })).toEqual([`never: "agent: ${line}" ${NEVER}`]);
});

test("with records that start late, Trust may not say the person never had to stop an agent", () => {
  const late = JSON.parse(readFileSync(join(import.meta.dir, "../../fixtures/edge/no-trust.json"), "utf8"));
  expect(late.coverage.partial).toBe(true);
  expect(contradictions(["You never had to stop an agent."], late)).toEqual(['coverage: "You never had to stop an agent." says full; "the recap: agent records from 2026-08-17" says partial']);
  expect(contradictions(["No interruptions on record.", "interruptions since 17 Aug"], late)).toEqual([]);
});

test("a light year says the person never had to stop an agent, and only where the recap has no interruptions", () => {
  const light = "You never had to stop an agent.";
  const trust = (interruptions: number) => ({ ...recap(600, 300), trust: { corrections: { count: 9 }, interruptions: { count: interruptions } } });
  expect(contradictions([light], trust(0))).toEqual([]);
  expect(contradictions([light], trust(2))).toEqual([`interrupted: "You never had to stop an agent." says none; "the recap: 2 interruptions" says some`]);
  expect(contradictions([light, "Their records are gone."])).toEqual([`records: "You never had to stop an agent." says present; "Their records are gone." says gone`]);
  expect(contradictions([light], trust(0), { agent: [light] })).toEqual([`never: "agent: ${light}" ${NEVER}`]);
});

const year = (o: { alone?: number; overnight?: number; peak?: number; corrections?: number; interruptions?: number } = {}) => ({
  agentWork: { minutes: 600, minutesAlone: o.alone ?? 300, minutesAloneOvernight: o.overnight ?? 0 },
  fleet: { peakParallel: { sessions: o.peak ?? 3 } },
  trust: { corrections: { count: o.corrections ?? 4 }, interruptions: { count: o.interruptions ?? 2 } },
});

test("an agent's line is held to the scenes and the recap, though no rule lists its words", () => {
  const agent = ["Your agents worked half their hours with no word from you.", "At the peak, 3 agents worked at once.", "You stopped an agent mid-turn 2 times."];
  expect(contradictions(["of those hours, without you.", ...agent], year(), { agent })).toEqual([]);
  expect(contradictions(["of those hours, without you.", "Your agents never worked without you."], year(), { agent: ["Your agents never worked without you."] })).toEqual([
    'alone: "of those hours, without you." says some; "agent: Your agents never worked without you." says none',
    'alone: "agent: Your agents never worked without you." says none; "the recap: 300 of 600 agent minutes alone" says part',
  ]);
});

test("an agent's line about the night, the fleet or trust fails where the recap says otherwise", () => {
  const night = "A third of their alone time ran between midnight and 6 a.m.";
  expect(contradictions([night], year({ overnight: 0 }), { agent: [night] })).toEqual(['overnight: "agent: A third of their alone time ran between midnight and 6 a.m." says some; "the recap: 0 alone minutes overnight" says none']);
  const turns = "Your agents took turns, one at a time.";
  expect(contradictions([turns, "agents working at once."], year({ peak: 5 }), { agent: [turns] })).toEqual([
    'fleet: "agent: Your agents took turns, one at a time." says one; "agents working at once.", "the recap: 5 at once at the peak" say many',
  ]);
  const stopped = "You stopped an agent mid-turn 6 times.";
  expect(contradictions([stopped], year({ interruptions: 0 }), { agent: [stopped] })).toEqual(['interrupted: "agent: You stopped an agent mid-turn 6 times." says some; "the recap: 0 interruptions" says none']);
});

test("an agent's line may never say the person never stepped in, and a line about nothing the rules know passes", () => {
  const never = "You never had to correct them.";
  expect(contradictions([never], year({ corrections: 0, interruptions: 0 }), { agent: [never] })).toEqual([`never: "agent: ${never}" ${NEVER}`]);
  const plain = "October was the busiest month for prompts.";
  expect(contradictions([plain], year(), { agent: [plain] })).toEqual([]);
});

const gone = expired;

test("with no agent records, an agent's line that claims agent work, time alone, the night, the fleet or delegation fails", () => {
  for (const line of ["Your agents worked 40 hours on their own.", "Your agents never worked without you.", "Nothing ran overnight.", "At the peak, 3 agents worked at once.", "Your agents took turns, one at a time.", "Agents started 12 subagents.", "Your agents spent most of March on tests."])
    expect(contradictions([line], gone, { agent: [line] }).some((m) => m.startsWith("records:"))).toBe(true);
  expect(contradictions(["Your prompts peaked in March."], gone, { agent: ["Your prompts peaked in March."] })).toEqual([]);
});

test("a count of zero claims nothing, and a count of interruptions is held to the recap", () => {
  expect(agentClaims("0 corrections this year")).toEqual({});
  expect(agentClaims("0 interruptions")).toEqual({});
  expect(contradictions(["61 interruptions"], year({ interruptions: 0 }))).toEqual(['interrupted: "61 interruptions" says some; "the recap: 0 interruptions" says none']);
});

test("every way of saying the person never stepped in fails", () => {
  for (const line of ["You didn't step in once.", "You did not step in.", "Zero step-ins all year.", "They ran without intervening.", "They worked without you intervening."])
    expect(contradictions([line], year(), { agent: [line] }).some((m) => m.startsWith("never:"))).toBe(true);
});

test("agent-hours above clock hours claim agents at once, and a tool's lost records claim partial coverage", () => {
  expect(contradictions(["3,203 agent-hours in 1,161 clock hours.", "One at a time."])).toEqual(['fleet: "3,203 agent-hours in 1,161 clock hours." says many; "One at a time." says one']);
  expect(contradictions(["Claude Code's records before 28 Aug are gone."], { coverage: { partial: false, agentWorkFrom: "2026-01-01" } })).toEqual([
    `coverage: "Claude Code's records before 28 Aug are gone." says partial; "the recap: agent records for the whole period" says full`,
  ]);
});

test("past the cap, no line may give the sessions drawn as the busiest day's count", () => {
  const recap = { agentWork: { minutes: 600, minutesAlone: 300, minutesAloneOvernight: 0 }, fleet: { peakParallel: { sessions: 3 }, peakDay: { total: 565, sessions: new Array(500).fill({}) } } };
  expect(contradictions(["500 sessions on your busiest day, each a lane of light.", "Drawn from the 500 sessions of your busiest day, and who started whom."], recap)).toEqual([
    `cap: "500 sessions on your busiest day, each a lane of light." gives the sessions drawn as the busiest day's count; the recap counts 565`,
    `cap: "Drawn from the 500 sessions of your busiest day, and who started whom." gives the sessions drawn as the busiest day's count; the recap counts 565`,
  ]);
  expect(contradictions(["500 of your 565 sessions on your busiest day, each a lane of light.", "of the 239 sessions agents started (of the 500 drawn)"], recap)).toEqual([]);
});

test("every line the locked scenes draw about agent work claims agent records, so it cannot stand beside \"Their records are gone.\"", () => {
  const lines = [
    "500 of your 2,340 sessions on your busiest day, each a stream of light.",
    "1 session on your busiest day.",
    "hours ran overnight, without you.",
    "of those hours, without you.",
    "theirs, without you",
    "An agent kept working, unbroken, while you were away.",
    "An agent kept working, unbroken.",
    "Your median run: 9 min.",
    "1 tool call in one project",
    "1,226 tool calls in copper-lantern",
    "It orbits the agent that started it.",
    "Each orbits the agent that started it.",
    "The other 4 came from agents not on record that day.",
    "Lit here: that day's deepest, two deep.",
    "No chains: every agent was started by you.",
    "Counted from the commands and edits your agents ran.",
    "Counted from the commands your agents ran.",
    "commits by agents",
    "files edited",
    "68 hours alone",
    "time alone since 8 Oct",
    "projects. Warm for your prompts, cool for time alone.",
    "agent work since 8 Oct",
  ];
  for (const line of lines) expect([line, contradictions(["Their records are gone.", line]).some((x) => x.startsWith("records:"))]).toEqual([line, true]);
});

test("no measured agent work is a claim, held to the recap's agent minutes", () => {
  const worked = { agentWork: { minutes: 600, minutesAlone: 300, minutesAloneOvernight: 0 } };
  for (const line of ["No agent work was measured.", "No measured agent work."]) {
    expect(contradictions([line], worked)).toEqual([`work: "${line}" says none; "the recap: 600 agent minutes" says some`]);
    expect(contradictions([line], { ...expired, totals: { ...expired.totals, sessions: 1 } })).toEqual([]);
  }
});
