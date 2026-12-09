// What the story's drawn lines claim about a recap, and which claims cannot stand together (docs/SPEC.md,
// "No contradictions"): time alone and time present, overnight work and the latest night, records gone and any
// count of agents. story/scripts/check.ts runs it over every generated recap; the verify skill's story drive runs
// it over the page the command wrote. Plain JavaScript, so bun and node both load it.

import { ratioText, runText, yearOf } from "./year.mjs";

/** Words that make a line a claim about time alone, the night, the fleet, delegation, records or trust. */
const TOPICAL = /alone|without you|no word from you|throughout|while you slept|while you were away|latest night|at once|at a time|overlap|started by|agents started|chain|subagent|records|step in|stepping in|stepped in|correction|interruption|overnight|tool calls|shipped|grew|held steady|eased off|hour you were there|^hours in |^[\d.]+ h in /i;

/**
 * Lines that claim or imply the person never stepped in. Corrections are known only as the smarter mode's sampled
 * range, so no line may say there were none, whatever the recap's counts (docs/SPEC.md, Trust).
 */
const NEVER_STEPPED = [
  /\b(never|didn'?t|did not|don'?t|do not|not once)\b[^.]*\bstep(ped|ping)? in\b/i,
  /\b(zero|no|0) step-?ins?\b/i,
  /\bwithout (you )?(stepping in|intervening|intervention)\b/i,
  /\bnever (had to )?(stop|stopped|interrupt|interrupted|correct|corrected|intervene|intervened)\b/i,
  /\b(zero|no|0) corrections?\b/i,
];
/**
 * Trust's line for a year with no interruptions and no correction range (docs/SPEC.md, Light users). It speaks of
 * interruptions alone, which session records count in full, so it is held to the recap's interruptions instead.
 */
const NEVER_STOPPED = /^You never had to stop an agent\.$/;
/**
 * The run's label speaks of one run, the longest stretch with no step-in, never of the year, so it does not claim the
 * person never stepped in (docs/SPEC.md, Scenes: While you were away).
 */
const ONE_RUN = /^the longest one agent kept working without you stepping in\.$/;
const NEVER_WHY = "claims or implies you never stepped in; corrections are known only as a sampled range, so a year may have some whatever the rules found";

/**
 * A scene's one coverage note (story/src/beats.ts `coverNote`): where its records start, then each tool's later start or
 * lost records, as one sentence. "Agent work since 8 Oct, Claude Code's since 23 Oct."
 */
const COVER_NOTE = /^(Agent work|Time alone|Interruptions) since (\d{1,2} [A-Z][a-z]{2})(?:, (?:[A-Z][\w ]*'s (?:on all machines )?since \d{1,2} [A-Z][a-z]{2}(?:, its records gone on (?:one|\d+) machines?)?|[A-Z][\w ]*'s records are gone))*(?:; early [A-Z][\w ,]* records are missing)?\.$/;

/** The Dispatcher's evidence: whole sessions agents started, as a share of whole sessions. */
const WHOLE = /^Whole sessions agents started: (\d+)%\.?$/;
/**
 * The same share in a sentence, the one share of sessions agents started on every surface: "Agents started 73% of the
 * sessions themselves.", "other agents started 73% of the whole sessions", "73% of sessions were started by another agent".
 */
const SHARE = /\b(?:other )?agents started (\d+)% of (?:the )?(?:whole )?sessions\b|\b(\d+)% of (?:the )?(?:whole )?sessions were started by (?:another agent|other agents|agents)\b/i;
/** A share above 0 says agents started some; 0% of the whole sessions says nothing of the subagents they started. */
const share = (m) => ({ ...(Number(m[1] ?? m[2]) > 0 && { started: "some" }), wholeShare: `${m[1] ?? m[2]}%` });

/** Lines that give one count of sessions agents started in the other count's words. */
const MISWORDED = [
  [(line) => /\bwhole sessions?\b/i.test(line) && !WHOLE.test(line) && !SHARE.test(line), "says whole sessions, the words of the Dispatcher's share alone"],
  [(line) => /\bstarted by (other )?agents?\b.*: \d+%$/i.test(line), `gives a share in the words of the lanes and moons, which count every subagent; the Dispatcher's share is "Whole sessions agents started"`],
];

/** The lanes' line when agents started sessions on the busiest day and none drawn has a parent on record. */
const UNLINKED = /^([\d,]+)(?: of the [\d,]+ drawn)? started by (?:an agent|agents), with no parent on record\.$/;

/** An archetype's evidence value that counts nothing: "0", "0%", "none". */
const zero = (v) => /^(0+(\.0+)?\s*%?|none)$/.test(v.trim());

/** The Long Haul's hours-deep runs, and the Pit Crew's short ones, in minutes (engine/src/archetype.rs). */
const HOURS_DEEP = 120;
const SHORT_RUN = 15;

const num = (s) => Number(String(s).replace(/,/g, ""));
/** Agent time as the story and the clip write it ("357 hours", "45 minutes"), in one form for both. */
const worked = (n, unit) => `${num(n)} ${unit.startsWith("hour") ? "h" : "min"}`;

/**
 * The year's headline month: "hours in November." It counts up through each month as its tower rises and lands on the
 * last, so every month it names must be one the year shows (YEAR_MONTH below); the test of the scene holds where it lands.
 */
const YEAR_MONTH = /^(?:hours|agent hours for every hour you were there,) in ([A-Z][a-z]+(?: \d{4})?)\.$/;

/** A month's longest run on "How your year changed": "14.6 h in Nov". */
const YEAR_RUN = /^([\d.]+) h in ([A-Z][a-z]{2}(?: \d{4})?)$/;

/** Minutes in a duration as the engine and the story write it ("3 h 10 min", "45 min", "under a minute"); null for "none". */
function minutesIn(v) {
  if (v.trim() === "under a minute") return 0.5;
  const m = /^(?:(\d+) h)?\s*(?:(\d+) min)?$/.exec(v.trim());
  return m && (m[1] || m[2]) ? Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0) : null;
}
const longest = (v) => (minutesIn(v) === null ? {} : { longest: minutesIn(v) >= HOURS_DEEP ? "hours" : "short" });
const typical = (v) => (minutesIn(v) === null ? {} : { typical: minutesIn(v) < SHORT_RUN ? "short" : "long" });
const atOnce = (n) => ({ fleet: n === 0 ? "none" : n === 1 ? "one" : "many" });

/** A time from midnight to 6 a.m., as the story writes it ("1:48 a.m."). */
const smallHours = (h, half) => half === "a.m." && (Number(h) === 12 || Number(h) < 6);

/**
 * Every drawn line that matches TOPICAL must match one row here. `says` maps a topic to the value the line
 * asserts, or is a function of the match. Topics and values:
 *   alone     none | some | part | all   time with no word from the person, against all agent time
 *   overnight none | some                time alone from midnight to 6 a.m.
 *   night     none | some                any agent work from midnight to 6 a.m., the person there or not
 *   fleet     none | one | many          agents at once at the peak
 *   started   none | some                sessions started by agents, subagents included
 *   wholeShare  N%                       whole sessions agents started, as a share of whole sessions (the Dispatcher's)
 *   unlinked  N                          agent-started sessions drawn for the busiest day, when none drawn has a
 *                                        parent on record (the lanes' line when no moons follow)
 *   prompts   N                          prompts sent, totals.prompts
 *   worked    N h | N min                agent time in all, agentWork.minutes, in hours from an hour up
 *   subagents N                          subagents on record, totals.subagentSessions: the story's moons and the
 *                                        clip's fleet line both count these, never fleet.subagentsSpawned
 *   records   gone | present             agent records on this machine
 *   work      none | some               agent work measured in the period: "No agent work was measured." against minutes
 *   stepped   some                       the person stepped in; the recap never says none, because the rules
 *                                        cannot count corrections
 *   corrected none | some                corrections, as the smarter mode's sampled range says; never the recap's
 *   interrupted none | some              interruptions, from session records
 *   coverage  full | partial              whether the agent records cover the whole period
 *   since     D Mon                      the day partial agent records start, coverage.agentWorkFrom
 *   longest   short | hours              the longest run, against the Long Haul's HOURS_DEEP
 *   runAlone  most | half or less        time alone during the longest run
 *   typical   short | long               the median run, against the Pit Crew's SHORT_RUN
 * A session is started by agents when an agent, a harness or a script started it: every subagent and every session
 * with a known parent, as the lanes and moons count it (story/src/fleet.ts). The Dispatcher counts whole sessions
 * only, because Claude Code starts subagents on its own; each count keeps its own words (MISWORDED).
 * A row that says nothing makes no claim (a heading, a legend, a date). Each archetype's tagline and evidence
 * (copy/archetypes.json, engine/src/archetype.rs) has a row, so the name a year ends on is held to that year.
 */
const LINES = [
  [SHARE, share],
  [/^while you were away$/, {}],
  [/^of those .+, without you\.$/, { alone: "some" }],
  [/^of them without you\. You were there throughout\.$/, { alone: "none" }],
  [/^The bright ones ran with no word from you for \d+ minutes or more\.$/, { alone: "some" }],
  [/^You were never away for \d+ minutes or more while they worked\.$/, { alone: "none" }],
  [/^theirs, without you$/, { alone: "some" }],
  [/^They never$/, { alone: "none" }],
  [/^worked alone\.$/, { alone: "none" }],
  [/^While you were away$/, {}],
  [/^Their longest run$/, {}],
  [/^The longest an agent worked without you\.$/, { alone: "some", runAlone: "most" }],
  [/^The longest an agent (worked with no prompt from you|ran on one prompt from you)\.$/, {}],
  [/^[\d,]+ tool calls in .+$/, {}],

  [/^For every hour you were there,$/, {}],
  [/^your agents worked$/, {}],
  [YEAR_MONTH, {}],
  [/^It (grew|eased off) from ([\d.]+) in ([A-Z][a-z]+(?: \d{4})?)\.$/, (m) => ({ year: m[1] === "grew" ? "grew" : "eased", yearFrom: `${m[2]} in ${m[3]}` })],
  [/^It held steady: ([\d.]+) in ([A-Z][a-z]+(?: \d{4})?)\.$/, (m) => ({ year: "steady", yearFrom: `${m[1]} in ${m[2]}` })],
  [/^It held steady from ([A-Z][a-z]+(?: \d{4})?)\.$/, { year: "steady" }],
  [YEAR_RUN, (m) => ({ [`yearRun ${m[2]}`]: m[1] })],
  [/^(an hour you were there|your agents' hours|longest run)$/, {}],
  [/ ran overnight, with no word from you\.$/, { alone: "some", overnight: "some", night: "some" }],
  [/^(hour|hours|minute|minutes) ran overnight, without you\.$/, { alone: "some", overnight: "some", night: "some" }],
  [/^No overnight agent work on record\.$/, {}],
  [/^They never worked alone\.$/, { alone: "none" }],
  [/^(\d{2}):\d\d on .+: your latest night\.$/, (m) => (Number(m[1]) < 6 ? { night: "some" } : {})],
  [/^(An agent kept working|kept an agent running), unbroken, while you were away\.$/, { alone: "some", runAlone: "most" }],
  [/^Nothing ran overnight\.$/, { overnight: "none", night: "none" }],
  [/^Nothing ran overnight without you\.$/, { overnight: "none" }],
  [/^(\d{1,2}):\d\d (a\.m\.|p\.m\.) on .+: your latest night\.$/, (m) => (smallHours(m[1], m[2]) ? { night: "some" } : {})],
  [/^Time your agents worked alone, by hour of day\.$/, { alone: "some" }],
  [/^The rest ran alone\.$/, { alone: "all" }],
  [/^Your agents ran alone\.$/, { alone: "all" }],
  [/^[\d,]+ (hour|hours|minute|minutes) alone$/, { alone: "some" }],
  [/cool for time alone\.$/, { alone: "some" }],
  [/^time alone since /, { alone: "some" }],
  [/your agents worked without you\.?$/, { alone: "some" }],
  [/your agents worked, always with you there\.?$/, { alone: "none" }],
  [/^(hour|hours|minute|minutes) without you$/, { alone: "some" }],
  [/^(hour|hours|minute|minutes) your agents worked$/, { alone: "none" }],
  [/^prompts? you sent$/, {}],
  [/^while you were away · (?:\d{1,2} [A-Z][a-z]{2} )?\d{4}$/, {}],
  [/^You sent ([\d,]+) prompts?\.(?: They worked ([\d,]+) (hour|hours|minute|minutes) in all\.)?$/, (m) => ({ prompts: String(num(m[1])), ...(m[2] ? { worked: worked(m[2], m[3]) } : {}) })],
  [/^They worked ([\d,]+) (hour|hours|minute|minutes) in all\.$/, (m) => ({ worked: worked(m[1], m[2]) })],
  [/^.+'s records (before .+ )?are gone\.$/, { coverage: "partial" }],
  [/^Hours-deep runs, start to finish, without you\.$/, { alone: "some", longest: "hours" }],
  [/^You set the course, then let them run\.$/, { alone: "some" }],
  [/^Short runs, quick turns, all day long\.$/, { typical: "short" }],
  [/^Every model you met, kept on speaking terms\.$/, {}],
  [/^Plenty of room left for your agents\.$/, {}],
  [/^Longest run: (.+?)\.?$/, (m) => longest(m[1])],
  [/^Typical run: (.+?)\.?$/, (m) => typical(m[1])],
  [/^Runs a day: [\d,]+\.?$/, {}],
  [/^(Model families|Sources in steady use): /, {}],
  [/^(Prompts|Active days): [\d,]+\.?$/, {}],
  [/^Agent records: gone\.?$/, { records: "gone" }],
  [/^Your agents did their best work while you slept\.$/, { alone: "some", overnight: "some", night: "some" }],
  [/^(Alone time overnight|Overnight hours alone): (.+?)\.?$/, (m) => (zero(m[2]) ? {} : { alone: "some", overnight: "some", night: "some" })],

  [/^agents working at once\.$/, { fleet: "many" }],
  [/^agents at once(, at your peak)?$/, { fleet: "many" }],
  [/^You kept a whole section playing at once\.$/, { fleet: "many" }],
  [/^Most at once: ([\d,]+)\.?$/, (m) => atOnce(num(m[1]))],
  [/^At once on a typical day: ([\d,]+)\.?$/, (m) => (num(m[1]) === 0 ? { fleet: "none" } : {})],
  [/^One at a time\.$/, { fleet: "one" }],
  [/^Your agents never overlapped\.$/, { fleet: "one" }],

  [/^(session that day was|sessions that day were) started by other agents\.$/, { started: "some" }],
  [/^([\d,]+ )?agents started$/, { started: "some" }],
  [/^of the [\d,]+ sessions? agents started that day$/, { started: "some" }],
  [/^of the [\d,]+ drawn (was|were) started by other agents\.$/, { started: "some" }],
  [/^of the [\d,]+ sessions? agents started \(of the [\d,]+ drawn\)$/, { started: "some" }],
  [/^[\d,]+ agent-(hour|hours|minute|minutes) in [\d,]+ clock (hour|hours|minute|minutes)\.$/, { fleet: "many" }],
  [/^[\d,]+ started by you or unclear$/, {}],
  [UNLINKED, (m) => ({ started: "some", unlinked: String(num(m[1])) })],
  [/^(About (half|[\d,]+ in [\d,]+)|Nearly all) (the )?instructions your agents got came from other agents \(\d+(–\d+)?%\)\.$/, {}],
  [/^orbit the agent that started them\.$/, { started: "some" }],
  [/^((It|Each) )?orbits the agent that started it\.$/i, { started: "some" }],
  [/^Deepest chain: .+ agents deep\.$/, { started: "some" }],
  [/^No chains: every agent was started by you\.$/, { started: "none" }],
  [/^(?:Your agents started )?([\d,]+) subagents? in all\.$/, (m) => ({ started: "some", subagents: String(num(m[1])) })],
  [/^Your agents hired agents of their own\.$/, { started: "some" }],
  [WHOLE, (m) => (Number(m[1]) > 0 ? { started: "some", wholeShare: `${m[1]}%` } : { wholeShare: "0%" })],
  [/^Deepest chain: /, {}],

  [/^Their records are gone\.$/, { records: "gone" }],
  [/^No agent work was measured\.$/, { work: "none" }],
  [/^No measured agent work\.$/, { work: "none" }],
  [/^What your agents shipped\.$/, {}],

  [/^Every red flicker is you stepping in\.$/, { stepped: "some", interrupted: "some" }],
  [/^[\d,]+ (interruption|interruptions)$/, { stepped: "some", interrupted: "some" }],
  [/^times? you stopped an agent mid-turn\.$/, { stepped: "some", interrupted: "some" }],
  [/^No interruptions on record\.$/, { interrupted: "none" }],
  [NEVER_STOPPED, { interrupted: "none", coverage: "full" }],
  [/^Corrections: about 1 in [\d,]+ of your messages, \d+(–\d+)?%$/, { stepped: "some", corrected: "some" }],
  [/^Corrections: [1-9]\d*(–\d+)?% of your messages$/, { stepped: "some", corrected: "some" }],
  [/^Corrections: up to \d+% of your messages$/, {}],
  [/^of your messages(?: on this machine)? were corrections, about 1 in [\d,]+\.$/, { stepped: "some", corrected: "some" }],
  [/^of your messages(?: on this machine)? were corrections\.$/, {}],
  [/^Corrections: an estimate from [\d,]+ of your messages to .+, each read by the agent that received it\.$/, {}],
  [/^Each message in that sample was read by the agent that received it: .+\.$/, {}],
  [/^Each red flicker is a time you stopped an agent mid-turn\.$/, { stepped: "some", interrupted: "some" }],
  [/^Corrections need the smarter mode\.$/, {}],
  [/^You let them fly, and stepped in the moment they drifted\.$/, { stepped: "some", interrupted: "some" }],
  [/^(Prompts stopped mid-turn|Interruptions): (.+?)\.?$/, (m) => (zero(m[2]) ? {} : { stepped: "some", interrupted: "some" })],
  [/^interruptions since /, {}],
  [/^agent work since (\d{1,2} [A-Z][a-z]{2})$/, (m) => ({ coverage: "partial", since: m[1] })],

  // The copy pass (docs/SPEC.md, Scenes): each frame's hero, label, support and one note, and what moved to Read as text.
  [/^Out of ([\d,]+) (hour|hours|minute|minutes) in all\.$/, (m) => ({ worked: worked(m[1], m[2]) })],
  [COVER_NOTE, (m) => ({ coverage: "partial", ...(m[1] === "Agent work" ? { since: m[2] } : {}), ...(m[1] === "Time alone" ? { alone: "some" } : {}) })],
  [/^Your latest night: (\d{2}):\d\d on .+\.$/, (m) => (Number(m[1]) < 6 ? { night: "some" } : {})],
  [ONE_RUN, {}],
  [/^It ran in .+?(?: and made [\d,]+ tool calls?)?\.$/, {}],
  [/^It made [\d,]+ tool calls?\.$/, {}],
  [/^agents working at once(?:, on [^,]+)?(?:, ([\d,]+) of them scripted)?\.$/, { fleet: "many" }],
  [/^Your agents never overlapped(?: on .+)?\.$/, { fleet: "one" }],
  [/^you started$/, {}],
  [/^[\d,]+ of the day's(?: [\d,]+)? sessions shown\.$/, {}],
  [/^Other agents wrote (?:about )?\d+(–\d+)?% of the instructions your agents got(?: on this machine)?\.$/, {}],
  [/^Of the (?:day's )?[\d,]+ sessions?(?: that day| shown)?, (?:you started [\d,]+)?(?:,? ?(?:and )?agents started ([\d,]+))?(?:,? ?(?:and )?scripts started [\d,]+)?\.(?: For [\d,]+, the records don't say who did\.)?$/, (m) => (m[1] && num(m[1]) > 0 ? { started: "some" } : {})],
  [/^started by scripts$/, {}],
  [/^[\d,]+ sessions? (?:this year|since [A-Z][a-z]{2} \d{4}) (was a scripted run|were scripted runs)\.$/, {}],
  [/^Agents started [\d,]+ of the day's [\d,]+ sessions\.(?: Scripts started [\d,]+\.)?$/, { started: "some" }],
  [/^[\d,]+ of them circle the agent that started them\. For the other [\d,]+, the records don't say which agent did(?:, or it isn't drawn here)?\.$/, { started: "some" }],
  [/^The records don't say which agents started (them|the ones drawn here, or those agents aren't drawn)\.$/, { started: "some" }],
  [/^(?:This year|Since [A-Z][a-z]{2} \d{4}), added up, your agents worked [\d,]+ (hour|hours|minute|minutes) in the [\d,]+ (hour|hours|minute|minutes) any of them was working\.$/, { fleet: "many" }],
  [/^([\d,]+) subagents? (?:this year|since [A-Z][a-z]{2} \d{4})\.$/, (m) => ({ started: "some", subagents: String(num(m[1])) })],
  [/^of the [\d,]+ sessions shown (was|were) started by other agents\.$/, { started: "some" }],
  [/^Of the [\d,]+ sessions shown, agents started [\d,]+: [\d,]+ circle the agent that started them, and for the other [\d,]+ the records don't say which agent did, or it isn't shown\.$/, { started: "some" }],
  [/^For (?:all [\d,]+ (?:of the day's sessions|sessions shown|sessions that day)|the 1 session that day), the records don't say who started (?:them|it)\.$/, {}],
  [/^Of the day's [\d,]+ sessions, agents started ([\d,]+)(?: and scripts started [\d,]+)?; you started the other [\d,]+, or the records don't say who did\.$/, (m) => (num(m[1]) > 0 ? { started: "some" } : {})],
  [/^Lit here: that day's deepest, .+ deep\.$/, { started: "some" }],
  [/^Each red flicker is one of them\.$/, { stepped: "some", interrupted: "some" }],
  [/^[1-9]\d*(–\d+)?% of your messages(?: on this machine)? corrected an agent(?:, about 1 in [\d,]+)?\.$/, { stepped: "some", corrected: "some" }],
  [/^up to \d+% of your messages(?: on this machine)? corrected an agent\.$/, {}],
  [/^Corrections estimated from [\d,]+ of your messages(?: on this machine)?\.$/, {}],
  [/^Warm is your prompts, cool is their time alone\.$/, { alone: "some" }],
  [/^Warm is your prompts\.$/, {}],
  [/^Early [A-Z][\w ,]* records are missing\.$/, {}],
  [/^.+: [\d,]+ (hour|hours|minute|minutes) alone\.$/, { alone: "some" }],
  [/^Drawn from your sessions on .+?(, and which agent started which)?\.$/, (m) => (m[1] ? { started: "some" } : {})],
];

const COUNT = "[1-9][\\d,]*|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|[a-z]+teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|a hundred";
const ONE = /^(one|1|a single)$/i;

/**
 * An agent's note (the smarter mode's scene lines, tagline and insights) is free text, so no row can list its words.
 * Instead each topic is read from it by these rules, the first that matches a topic deciding it, and it is held to the
 * scenes and to the recap like any other line. A note that matches none of them claims nothing.
 */
const AGENT = [
  [SHARE, share],
  [/\b(never|not once|not an hour)\b.*\b(alone|without you|on their own)\b|\b(every|each) hour they worked\b|\balways with you\b|\bnever left them\b/i, { alone: "none" }],
  [/\b(alone|without you|no word from you|on their own|unattended)\b/i, { alone: "some" }],
  [/\b(nothing|none|no time|no work)\b[^.]*\bovernight\b|\bnever\b[^.]*\b(overnight|while you slept|after midnight)\b/i, { overnight: "none" }],
  [/\bovernight\b|\bbetween midnight and (6|six)\b|\bwhile you slept\b|\bsmall hours\b/i, { overnight: "some" }],
  [/\bone at a time\b|\bnever overlapped\b|\btook turns\b|\bnever ran (two|2) at once\b/i, { fleet: "one" }],
  [new RegExp(`\\b(${COUNT}|one) (?:\\w+ ){0,2}(?:at once|in parallel|side by side)\\b`, "i"), (m) => ({ fleet: ONE.test(m[1]) ? "one" : "many" })],
  [/\bno subagents?\b|\bevery agent was started by you\b|\bnone of them started\b/i, { started: "none" }],
  [/\bsubagents?\b|\bstarted by (other )?agents\b|\bagents (started|hired|spawned)\b|\bdelegat/i, { started: "some" }],
  [/\brecords (are|were) gone\b|\bno agent records\b/i, { records: "gone" }],
  [/\bno corrections?\b|\bnever corrected\b/i, { corrected: "none" }],
  [new RegExp(`\\b(${COUNT}) corrections?\\b|\\bpushed back\\b|\\bcorrected (them|an agent|your agents)\\b`, "i"), { corrected: "some" }],
  [/\bno interruptions?\b/i, { interrupted: "none" }],
  [new RegExp(`\\bstopped (an|your|the) agents?\\b|\\b(${COUNT}) interruptions?\\b|\\binterrupted\\b`, "i"), { interrupted: "some" }],
];

/** Words that say agents worked, so a note with them, or with a claim on WORK_TOPICS, needs agent records. */
const AGENT_WORK = /\b(your |their |the )?agents? (worked|ran|spent|made|wrote|shipped|edited|read|took|started|hired|spawned|stayed)\b|\bagent (work|hours|minutes|time|runs?)\b|\b(longest|median) run\b/i;
const WORK_TOPICS = ["alone", "overnight", "fleet", "started"];

/**
 * What an agent's note claims, by AGENT's rules: the first rule to decide each topic wins. A note about time alone, the
 * night, the fleet or delegation, or that says agents worked, also claims there are agent records.
 */
export function agentClaims(line) {
  const out = {};
  for (const [re, says] of AGENT) {
    const m = re.exec(line);
    if (!m) continue;
    for (const [topic, value] of Object.entries(typeof says === "function" ? says(m) : says)) if (!(topic in out)) out[topic] = value;
  }
  if (!("records" in out) && (WORK_TOPICS.some((t) => t in out) || AGENT_WORK.test(line))) out.records = "present";
  return out;
}

/** Lines that count or show agent work, so they cannot stand beside "Their records are gone." */
const NEEDS_RECORDS = [
  /^You kept a whole section playing at once\.$/,
  /^Your agents did their best work while you slept\.$/,
  /^You set the course, then let them run\.$/,
  /^You let them fly, /,
  NEVER_STOPPED,
  /^Your agents hired agents of their own\.$/,
  /^Hours-deep runs, /,
  /^Short runs, quick turns, /,
  /^Every model you met, /,
  /^(Most at once|At once on a typical day|Runs a day): [1-9]/,
  /^(Longest run|Typical run): (?!none$)/,
  /^Model families: ./,
  /your agents worked/,
  /^(hour|hours|minute|minutes) without you$/,
  /of agent work$/,
  /each a (lane|stream) of light\.$/,
  /^1 session on your busiest day\.$/,
  /^agents working at once\.$/,
  /^agents at once(, at your peak)?$/,
  /^One at a time\.$/,
  /^Your agents never overlapped\.$/,
  /^Their longest run$/,
  /^The longest an agent/,
  /^[\d,]+ tool calls in /,
  /started by other agents\.$/,
  /^([\d,]+ )?agents started$/,
  /^of the [\d,]+ sessions? agents started that day$/,
  /^of the [\d,]+ drawn (was|were) started by other agents\.$/,
  /^of the [\d,]+ sessions? agents started \(of the [\d,]+ drawn\)$/,
  UNLINKED,
  /They worked [\d,]+ (hour|hours|minute|minutes) in all\.$/,
  /agent-(hour|hours|minute|minutes) in [\d,]+ clock /,
  /instructions your agents got came from other agents/,
  /^orbit the agent that started them\.$/,
  /^Deepest chain: /,
  /^(Your agents started )?[\d,]+ subagents? in all\.$/,
  /^What your agents shipped\.$/,
  /^hours in [A-Z][a-z]+( \d{4})?\.$/,
  /^It (grew|eased off|held steady)\b/,
  YEAR_RUN,
  /^Time your agents worked alone/,
  / ran overnight, (with no word from|without) you\.$/,
  /^of those (hour|hours|minute|minutes), without you\.$/,
  /^theirs, without you$/,
  /^(An agent kept working|kept an agent running), unbroken/,
  /^set off their longest run\.$/,
  /^Your median run: /,
  /^[\d,]+ tool calls? in /,
  /^Out of [\d,]+ (hour|hours|minute|minutes) in all\.$/,
  ONE_RUN,
  /^It (ran in|made) /,
  /^agents working at once/,
  /^Your agents never overlapped/,
  /^Other agents wrote .+ of the instructions your agents got\.$/,
  /^Agents started [\d,]+ of the day's/,
  /circle the agent that started them\./,
  /^(This year|Since [A-Z][a-z]{2} \d{4}), added up, your agents worked /,
  /^[\d,]+ subagents? (this year|since [A-Z][a-z]{2} \d{4})\.$/,
  /sessions shown (was|were) started by other agents\.$/,
  /^agent hours for every hour you were there, /,
  /^((It|Each) )?orbits? the agent that started (it|them)\.$/,
  /^The other [\d,]+ came from /,
  /^Lit here: /,
  /^No chains: /,
  /^Counted from the commands/,
  /^(commits by agents|pull requests opened|test runs|files edited)$/,
  /^[\d,]+ (hour|hours|minute|minutes) alone$/,
  /^time alone since /,
  /cool for time alone\.$/,
  /^agent work since /,
];

/** Values that cannot both be true. A topic not listed here conflicts on any two different values. */
const CLASH = {
  alone: [["none", "some"], ["none", "part"], ["none", "all"], ["part", "all"]],
};
const clash = (topic, a, b) => (CLASH[topic] ? CLASH[topic].some(([x, y]) => (x === a && y === b) || (x === b && y === a)) : a !== b);

const unique = (xs) => [...new Set(xs)];
const count = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/**
 * What one frame says, from the story's text audit: each drawn string, except that the lines of a text wrapped
 * onto several lines count as that text whole. `draws` are `{ s }` records, `wraps` are `{ whole, lines }`.
 */
export function saidIn(draws, wraps = []) {
  const drawn = new Set(draws.map((d) => d.s));
  const parts = new Set();
  const out = [];
  for (const w of wraps) {
    if (!w.lines.some((l) => drawn.has(l))) continue;
    out.push(w.whole);
    for (const l of w.lines) parts.add(l);
  }
  for (const s of drawn) if (!parts.has(s)) out.push(s);
  return out;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/**
 * "How your year changed" by the one rule the scene and the score read (share-link/shared/year.mjs): the trend, the first
 * and last months shown with their numbers as drawn, and the months that qualify. Null when the scene is skipped.
 */
export function yearFacts(recap) {
  const y = yearOf(recap);
  if (!y) return null;
  const name = (x) => MONTHS[x.m] + (y.months.length > 12 ? ` ${x.y}` : "");
  const side = (x) => ({ month: name(x), ratio: ratioText(x.ratio), run: x.longestRunMinutes, parallel: x.maxParallel });
  const months = y.months.filter((x) => x.qualifies);
  return { trend: y.trend, first: side(y.first), last: side(y.last), months: months.map((x) => x.key), names: months.map(name) };
}

const runHours = (minutes) => runText(minutes).slice(0, -2);

/** What the recap itself says on each topic the lines can claim, named so a message can quote it. */
export function recapFacts(recap) {
  const aw = recap?.agentWork ?? {};
  const minutes = count(aw.minutes);
  const alone = Math.min(minutes, count(aw.minutesAlone));
  const run = count(aw.longestRun?.minutes);
  const runAlone = count(aw.longestRun?.minutesAlone);
  const t = recap?.totals;
  const coverage = recap?.coverage;
  const facts = [];
  const say = (topic, value, why) => facts.push({ topic, value, line: `the recap: ${why}` });
  say("runAlone", run > 0 && runAlone > run / 2 ? "most" : "half or less", `${runAlone} of ${run} longest-run minutes alone`);
  if (Number.isFinite(t?.prompts)) say("prompts", String(t.prompts), `${t.prompts} prompts`);
  say("work", minutes > 0 ? "some" : "none", `${minutes} agent minutes`);
  if (minutes > 0) {
    say("worked", minutes < 60 ? worked(Math.round(minutes), "minutes") : worked(Math.round(minutes / 60), "hours"), `${minutes} agent minutes`);
    say("records", "present", `${minutes} agent minutes`);
    say("alone", alone === 0 ? "none" : alone < minutes ? "part" : "all", `${alone} of ${minutes} agent minutes alone`);
    say("overnight", count(aw.minutesAloneOvernight) > 0 ? "some" : "none", `${count(aw.minutesAloneOvernight)} alone minutes overnight`);
    const peak = count(recap?.fleet?.peakParallel?.sessions);
    if (peak > 0) say("fleet", peak >= 2 ? "many" : "one", `${peak} at once at the peak`);
    if (run > 0) say("longest", run >= HOURS_DEEP ? "hours" : "short", `a longest run of ${run} minutes`);
    const median = count(aw.medianRunMinutes);
    if (median > 0) say("typical", median < SHORT_RUN ? "short" : "long", `a median run of ${median} minutes`);
  } else if (count(t?.sessions) > 0) {
    say("records", "present", `${t.sessions} retained session${t.sessions === 1 ? "" : "s"}`);
  } else if (t?.sessions === 0 && count(t.prompts) > 0 && coverage?.partial === true && coverage.promptsWithoutSession === t.prompts) {
    say("records", "gone", `${t.prompts} prompts without a retained session`);
  }
  if (t && typeof t === "object") {
    const started = count(t.agentStartedSessions) + count(t.subagentSessions);
    say("started", started > 0 ? "some" : "none", `${started} of ${count(t.sessions) + count(t.subagentSessions)} sessions started by agents`);
    // Scripted runs are neither yours nor agents' (engine: `totals.scriptedSessions`), so they leave the denominator.
    const [whole, sessions] = [count(t.agentStartedSessions), Math.max(0, count(t.sessions) - count(t.scriptedSessions))];
    say("wholeShare", `${sessions ? Math.round((whole / sessions) * 100) : 0}%`, `${whole} of ${sessions} whole sessions started by agents`);
    say("subagents", String(count(t.subagentSessions)), `${count(t.subagentSessions)} subagent sessions on record`);
  }
  const drawn = Array.isArray(recap?.fleet?.peakDay?.sessions) ? recap.fleet.peakDay.sessions.slice(0, 500) : [];
  const hasParent = (s) => Number.isInteger(s?.parent) && s.parent >= 0 && s.parent < drawn.length && s.parent !== s.id;
  const linked = drawn.filter(hasParent).length;
  const byAgents = drawn.filter((s) => s?.startedBy === "agent" || s?.kind === "subagent" || hasParent(s)).length;
  say("unlinked", linked ? `none: ${linked} have a parent on record` : String(byAgents), linked ? `${linked} of the busiest day's sessions drawn have a parent on record` : `${byAgents} of the busiest day's sessions drawn were started by agents, none with a parent on record`);
  const from = /^(\d{4})-(\d{2})-(\d{2})/.exec(recap?.coverage?.agentWorkFrom ?? "");
  if (recap?.coverage?.partial && from) say("since", `${Number(from[3])} ${MONTHS[Number(from[2]) - 1].slice(0, 3)}`, `agent records from ${recap.coverage.agentWorkFrom}`);
  if (recap?.coverage && typeof recap.coverage === "object") say("coverage", recap.coverage.partial ? "partial" : "full", recap.coverage.partial ? `agent records from ${recap.coverage.agentWorkFrom}` : "agent records for the whole period");
  const year = yearFacts(recap);
  if (year) {
    const { first: a, last: b } = year;
    say("year", year.trend, `agent hours per hour present went from ${a.ratio} in ${a.month} to ${b.ratio} in ${b.month}`);
    say("yearFrom", `${a.ratio} in ${a.month}`, `the first month shown is ${a.month}, at ${a.ratio}`);
    for (const x of [a, b]) say(`yearRun ${x.month.replace(/^([A-Z][a-z]{2})[a-z]*/, "$1")}`, runHours(x.run), `the longest run in ${x.month} was ${runHours(x.run)} h`);
  } else if (recap?.timeline) say("year", "none", "fewer than 3 months qualify");
  const interruptions = count(recap?.trust?.interruptions?.count);
  if (interruptions > 0) say("stepped", "some", `${interruptions} interruptions`);
  say("interrupted", interruptions > 0 ? "some" : "none", `${interruptions} interruptions`);
  return facts;
}

/**
 * Lines that give the busiest day's sessions drawn (at most the engine's cap) as that day's count, when the recap counts
 * more (docs/SPEC.md, The 500 cap): "500 sessions on your busiest day", "the 500 sessions of your busiest day".
 */
function capStated(lines, recap) {
  const total = count(recap?.fleet?.peakDay?.total);
  const drawn = Array.isArray(recap?.fleet?.peakDay?.sessions) ? recap.fleet.peakDay.sessions.length : 0;
  if (!(total > drawn && drawn > 0)) return [];
  // "the 500 sessions shown" names the drawn sessions as what they are, never as the day's count.
  const stated = (line) => [/^([\d,]+) sessions? on your busiest day/, /\bthe ([\d,]+) sessions\b(?! shown)/].some((re) => num(re.exec(line)?.[1] ?? NaN) === drawn);
  return lines.filter(stated);
}

/** Whether some row knows this line, so a tagline or evidence line no row reads can be caught before it is drawn. */
export const classified = (line) => LINES.some(([re]) => re.test(String(line).trim()));

/**
 * The claims in a set of drawn lines, and with a recap, the recap's own facts: for each topic, each value and
 * the lines that assert it. Lines that touch a topic but match no row come back as `unclassified`.
 */
export function claimsOf(lines, recap, { agent = [] } = {}) {
  const topics = {};
  const unclassified = [];
  const notes = new Set(agent.map((l) => String(l).trim()));
  const assert = (topic, value, line) => ((topics[topic] ??= {})[value] ??= new Set()).add(line);
  for (const raw of unique(lines)) {
    const line = String(raw).trim();
    if (!line) continue;
    if (notes.has(line)) {
      for (const [topic, value] of Object.entries(agentClaims(line))) assert(topic, value, `agent: ${line}`);
      continue;
    }
    const row = LINES.find(([re]) => re.test(line));
    const says = row && (typeof row[1] === "function" ? row[1](row[0].exec(line)) : row[1]);
    if (row) for (const [topic, value] of Object.entries(says)) assert(topic, value, line);
    else if (TOPICAL.test(line)) unclassified.push(line);
    if (NEEDS_RECORDS.some((re) => re.test(line))) assert("records", "present", line);
  }
  if (recap) for (const f of recapFacts(recap)) if (topics[f.topic]) assert(f.topic, f.value, f.line);
  return { topics, unclassified };
}

/**
 * One message per pair of values on a topic that cannot both be true, naming every line on each side, one per
 * line that gives a count in another count's words, and one per other line no rule classifies. With `recap`, a
 * line that the recap's own numbers contradict fails too. Lines in `agent` are an agent's notes, read by AGENT's rules
 * instead of LINES, and named "agent: …" in a message.
 */
export function contradictions(lines, recap, { agent = [] } = {}) {
  const { topics, unclassified } = claimsOf(lines, recap, { agent });
  const all = unique(lines.map((l) => String(l).trim()));
  const notes = new Set(agent.map((l) => String(l).trim()));
  const named = (line) => (notes.has(line) ? `agent: ${line}` : line);
  const misworded = all.filter((line) => !notes.has(line)).flatMap((line) => MISWORDED.filter(([bad]) => bad(line)).map(([, why]) => [line, why]));
  const never = all.filter((line) => !((NEVER_STOPPED.test(line) || ONE_RUN.test(line)) && !notes.has(line)) && NEVER_STEPPED.some((re) => re.test(line)));
  const out = never.map((line) => `never: ${JSON.stringify(named(line))} ${NEVER_WHY}`);
  for (const [topic, values] of Object.entries(topics)) {
    const keys = Object.keys(values);
    for (let i = 0; i < keys.length; i++)
      for (let j = i + 1; j < keys.length; j++) {
        if (!clash(topic, keys[i], keys[j])) continue;
        const side = (k) => `${[...values[k]].map((l) => JSON.stringify(l)).join(", ")} ${values[k].size === 1 ? "says" : "say"} ${k}`;
        out.push(`${topic}: ${side(keys[i])}; ${side(keys[j])}`);
      }
  }
  const yearLongest = count(recap?.agentWork?.longestRun?.minutes);
  if (yearLongest > 0)
    for (const line of all) {
      const m = YEAR_RUN.exec(line);
      /** In tenths of an hour, both as runText draws them, so a run equal to the year's never reads as longer. */
      if (m && Math.round(Number(m[1]) * 10) > Math.round(Number(runText(yearLongest).slice(0, -2)) * 10)) out.push(`longest: ${JSON.stringify(line)} is longer than the year's longest run, ${yearLongest} minutes`);
    }
  const shown = yearFacts(recap)?.names ?? [];
  for (const line of all) {
    const m = YEAR_MONTH.exec(line);
    if (m && !shown.includes(m[1])) out.push(`year: ${JSON.stringify(line)} names a month the year does not show (${shown.join(", ") || "none"})`);
  }
  for (const [line, why] of misworded) out.push(`words: ${JSON.stringify(line)} ${why}`);
  for (const line of capStated(all, recap)) out.push(`cap: ${JSON.stringify(line)} gives the sessions drawn as the busiest day's count; the recap counts ${recap.fleet.peakDay.total}`);
  for (const line of unclassified) if (!misworded.some(([l]) => l === line) && !never.includes(line)) out.push(`unclassified claim: ${JSON.stringify(line)} (add it to share-link/shared/claims.mjs)`);
  return out;
}
