// Whether a line an agent wrote may be shown for this recap (docs/SPEC.md, the smarter mode, "Grounding"). The agent
// names the facts each line rests on. The line is shown only when every number, date, time and duration in it is,
// character for character, how the story writes one of those facts; when it names no project its writer was not
// given; when each word for which way something went agrees with a cited trend; and when the recap contradicts none
// of its claims (claims.mjs). Otherwise the rules' own line stays.
// Plain JavaScript importing only its neighbours, so the command, the story's checks and node all load it.

import { contradictions } from "./claims.mjs";
import { fixedFacts } from "./synthesis.mjs";

const MON = "Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec";
const MONTH = "January|February|March|April|May|June|July|August|September|October|November|December";
const NUMBER = "\\d{1,3}(?:,\\d{3})+|\\d+";
/** Every way the story writes a quantity, longest first, so "3 h 20 min" is one quantity and not two. */
const QUANTITY = new RegExp(
  [
    "under a minute",
    "\\d+ h \\d{2} min",
    "\\d+ h(?![\\p{L}])",
    "\\d+ min(?![\\p{L}])",
    `(?:${NUMBER}) (?:hours?|minutes?)(?![\\p{L}])`,
    "\\d{2}:\\d{2}",
    `\\d{1,2} (?:${MON})(?![\\p{L}])`,
    `(?:${MONTH})(?![\\p{L}])`,
    "\\d+(?:\\.\\d+)?%",
    `(?:${NUMBER})(?:\\.\\d+)?`,
  ].join("|"),
  "gu",
);
/** Numbers in words: a closed set, so a line cannot state a quantity no fact gives by spelling it out. */
const SPELLED = /\b(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundreds?|thousands?|millions?|dozens?|several|half|twice|double|triple|tripled|doubled|halved)\b/i;
/** Words that rank one thing above the rest: they need a fact ranked across every agent's sessions. */
const SUPERLATIVE = /\b(?:more|less|fewer) than (?:any|all|every)\b|\bthe (?:most|least|fewest|top)\b|\btop\b|\bbusiest\b|\bof all\b|\babove all\b/i;
/** Facts that rank across every agent's sessions: the year's longest runs and stretches, its peak, busiest day and hours, its top projects. */
const RANKED = /^(?:longestRun|standout|stretch1|peak|sessions\.peakDay|busiestDay|topAlone|topPrompts|deepest|promptHour|aloneHour|interruptions\.busiestMonth)(?:\.|$)/;
/**
 * Each share's whole: the words the writer is given (`say`), and the forms a line may give it in. "Of their time" is
 * the time they worked only when "alone" does not follow; "of the time they worked alone" is the time they worked, of
 * which some was alone.
 */
const OF = {
  worked: { say: "of the time they worked", match: [/\bof (?:the )?time they worked\b/, /\bof their (?:time|hours|working time)\b(?!\s+(?:alone|without you))/, /\bof (?:their|agent) work\b/, /\bof agent time\b/] },
  alone: { say: "of their time alone", match: [/\bof their (?:time|hours) (?:alone|without you)\b/, /\bof the time they spent alone\b/, /\bof their alone time\b/] },
  runs: { say: "of their runs", match: [/\bof (?:all |their |the )?runs\b/] },
  sessions: { say: "of the sessions not started by a script", match: [/\bof (?:the )?sessions (?:not started by a script|no script started)\b/, /\bof (?:the )?whole sessions\b/] },
  prompts: { say: "of your prompts", match: [/\bof (?:your |the )?prompts\b/, /\bof the prompts you sent\b/] },
  calls: { say: "of its tool calls", match: [/\bof (?:its |the |their )?tool calls\b/] },
};
const DENOMINATORS = [
  [/^(?:aloneShare|presentShare|year\.(?:first|last)\.alone)$/, OF.worked],
  [/^(?:nightShare|awayShare|weekendAlone|stretches\.share|topAlone\.share)$/, OF.alone],
  [/^(?:runs\.short|stops\.share)$/, OF.runs],
  [/^startedShare$/, OF.sessions],
  [/^(?:weekendPrompts|topPrompts\.share|interruptions\.rate)$/, OF.prompts],
  [/\.share\.[a-z]+$/, OF.calls],
];
/** A share fact's whole, `{ say, match }`; null for a fact that is no share. */
export const denominatorOf = (id) => DENOMINATORS.find(([re]) => re.test(String(id)))?.[1] ?? null;

/** A line that opens on a pronoun reads as about what its scene shows. */
const ON_SCREEN = /^(?:it|its|it's|this|that|these|those)\b/i;
/** What an agent is called in a line about its own sessions. */
const AGENT_NAMES = { claude: /\bClaude(?: Code)?\b/, codex: /\bCodex\b/ };

/**
 * The one run, day, stretch or stop a fact is about, or null for a fact about the whole year: a scene that shows one of
 * these can be told only about it, and a line about another must say which.
 */
export function itemOf(id) {
  const m = /^(longestRun|standout\.(?:overnight|unattended)|stretch\d+|episode\.\d+|burst\.\d+|stop\.\d+|busiestDay)(?:\.|$)/.exec(String(id));
  if (m) return m[1];
  return /^(?:peak|sessions\.peakDay)(?:\.|$)/.test(String(id)) ? "peakDay" : null;
}
/** Words for which way one of the year's arcs went, by the trend they claim. */
const DIRECTION = {
  grew: /\b(?:grew|rose|climbed|increased|went up|more and more)\b/i,
  // "fell in the small hours" says when, not which way.
  eased: /\b(?:fell(?!\s+(?:in|on|at|between|within|during|outside|inside|across|into|before|after)\b)|dropped|shrank|declined|eased|went down|less and less|fewer and fewer)\b/i,
  steady: /\b(?:held steady|stayed steady|held level|stayed level|unchanged)\b/i,
};
/** A comparison between two of the line's quantities: the first is larger, or smaller, than the second. */
const MORE = /\b(?:more|longer|later|higher|larger|bigger)\b[^.;]*\bthan\b/i;
const LESS = /\b(?:less|fewer|shorter|earlier|lower|smaller)\b[^.;]*\bthan\b/i;
const UNSAFE = /--|[*`#<>]|\p{Cc}|https?:\/\/|(?:^|\s)(?:~?\/|[a-z]:\\)\S/u;
/** Words that give a cause. No fact is a cause, so a line that gives one is not shown. */
const CAUSE = /\b(?:because|so that|thanks to|due to|owing to|as a result|leads? to|led to|resulted in|caused|causes|(?:is|was|are|were) why|made (?:them|it|you|your|the|their)|makes? (?:them|it|you)|helped|enabled|allowed (?:them|you))\b/i;
/** Who a clause is about, by its subject: "you" is the person, unless it follows a preposition ("without you"). */
const SUBJECT = /\b(?:your agents|the agents|agents|they|their)\b|(?<!\b(?:without|with|for|to|from|by|than|of|beside|behind|around) )\b(?:you|your)\b/gi;
const ECHO_WORDS = 5;

const phrase = (text) => new RegExp(`(?<![\\p{L}\\p{N}])${String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu");
/** Whether `text` names `name` as a whole word. */
export const mentions = (text, name) => Boolean(name) && phrase(name).test(String(text));

/** The quantities in a line, as written, in order. */
export const quantitiesIn = (line) => [...String(line).matchAll(QUANTITY)].map((m) => m[0]);

const words = (text) => String(text).toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
/** Whether a line repeats five words in a row of any of `sources`: what the person typed stays theirs. */
export function echoes(line, sources) {
  const own = words(line);
  if (own.length < ECHO_WORDS) return false;
  const grams = new Set();
  for (let k = 0; k + ECHO_WORDS <= own.length; k++) grams.add(own.slice(k, k + ECHO_WORDS).join(" "));
  return sources.some((source) => {
    const w = words(source);
    for (let k = 0; k + ECHO_WORDS <= w.length; k++) if (grams.has(w.slice(k, k + ECHO_WORDS).join(" "))) return true;
    return false;
  });
}

/**
 * Why a line cannot be shown; empty when it can.
 *   facts     every fact the writer was given, `{ id, kind, value, text, scope?, agent? }`; `scope: "agent"` marks one
 *             agent's own sessions only (its dossier), as against every agent's
 *   cited     the ids the line names; an id brings every fact under it ("longestRun" brings "longestRun.minutes")
 *   withheld  project names the writer was not given
 *   echo      texts the writer was shown that the person typed
 *   subject   for a scene that shows one run or day, the items (`itemOf`) it shows; `owned` when its writer was given it
 *   under     the agent a line is shown under (its own patterns), so its own counts need no saying so
 */
export function checkLine(line, recap, { facts, cited = [], withheld = [], echo = [], max = 64, subject = null, owned = true, under = null } = {}) {
  const text = typeof line === "string" ? line.trim() : "";
  if (!text) return ["empty"];
  const why = [];
  if (text.length > max) why.push(`longer than ${max} characters`);
  if (UNSAFE.test(text)) why.push("markup, a path or a link");
  const ids = new Set(cited.filter((id) => typeof id === "string"));
  const backing = [...facts.filter((f) => [...ids].some((id) => f.id === id || f.id.startsWith(`${id}.`))), ...fixedFacts()];
  const said = new Set(backing.map((f) => f.text));
  // "project 3" is how the facts name a project its writer may not know by name: a label, not a quantity.
  const plain = text.replace(/\bproject \d+\b/gi, "project");
  for (const q of quantitiesIn(plain)) if (!said.has(q)) why.push(`"${q}" is no cited fact`);
  if (SPELLED.test(text)) why.push(`"${SPELLED.exec(text)[0]}" spells out a number`);
  for (const name of withheld) if (mentions(text, name)) why.push(`names a project its writer was not given`);
  // Which way a thing went, sentence by sentence: a cited trend says, or else the sentence's two quantities, first then second.
  const trended = backing.filter((f) => f.kind === "trend").map((f) => f.value);
  for (const sentence of plain.split(/(?<=[.;])\s+/)) {
    // Its two numbers, the dates and months that place them aside ("from 4% in January to 60% in October").
    const sides = quantitiesIn(sentence).map((q) => backing.find((f) => f.text === q)).filter((f) => f && f.kind !== "date" && f.kind !== "month");
    const pair = sides.length === 2 && sides.every((f) => typeof f.value === "number") && sides[0].kind === sides[1].kind ? sides.map((f) => f.value) : null;
    const trends = pair ? [...trended, pair[1] > pair[0] ? "grew" : pair[1] < pair[0] ? "eased" : "steady"] : trended;
    for (const [trend, re] of Object.entries(DIRECTION)) if (re.test(sentence) && !trends.includes(trend)) why.push(`says it ${trend}, which no cited trend does`);
    if (pair && ((MORE.test(sentence) && !(pair[0] > pair[1])) || (LESS.test(sentence) && !(pair[0] < pair[1])))) why.push("compares two facts the wrong way round");
  }
  if (CAUSE.test(text) && !backing.some((f) => f.kind === "cause")) why.push(`gives a cause ("${CAUSE.exec(text)[0]}")`);
  for (const sentence of plain.split(/(?<=[.;])\s+/)) {
    for (const q of sentence.matchAll(QUANTITY)) {
      const before = sentence.slice(0, q.index);
      // A number after a preposition ("across 66 sessions", "on 1,450 runs") is not what the subject did.
      if (/\b(?:across|in|on|over|of|for|from|to|during|within|through|after|before|at|by|than|between|among|per)\s+$/i.test(before)) continue;
      const clause = before.split(/[,:]|\b(?:while|and|but|when|whereas)\b/i).at(-1);
      const actor = (clause.match(SUBJECT) ?? before.match(SUBJECT))?.[0].toLowerCase();
      const of = (actor === "you" || actor === "your") ? "person" : actor ? "agents" : null;
      const whose = backing.filter((f) => f.text === q[0]).map((f) => f.who ?? null);
      if (of && whose.length && whose.every((who) => who && who !== of)) why.push(`gives "${q[0]}" to ${of === "person" ? "you" : "the agents"}, whose it is not`);
    }
  }
  if (echoes(text, echo)) why.push("repeats what the person typed");
  // On a scene that shows one run or day, a line about another names its date and does not open on "It" or "This",
  // which would read as the one on screen.
  const cites = backing.filter((f) => !f.id.startsWith("fixed."));
  const items = new Set(cites.map((f) => itemOf(f.id)).filter(Boolean));
  // A share says what it is a share of, in its own sentence, in one of its whole's words.
  for (const sentence of plain.split(/(?<=[.;])\s+/)) {
    const lower = sentence.toLowerCase();
    for (const q of quantitiesIn(sentence).filter((q) => q.endsWith("%"))) {
      const of = backing.filter((f) => f.text === q && f.kind === "pct").map((f) => denominatorOf(f.id));
      if (of.length && !of.some((whole) => whole?.match.some((re) => re.test(lower)))) why.push(`gives ${q} without its whole ("${of.find(Boolean)?.say ?? "of what"}")`);
    }
  }
  // A sentence's numbers come from one run or day at most, so a date from one and a length from another do not pass;
  // a habit may cite several as its evidence.
  for (const sentence of plain.split(/(?<=[.;])\s+/)) {
    const from = quantitiesIn(sentence).map((q) => cites.filter((f) => f.text === q)).filter((fs) => fs.length && fs.every((f) => itemOf(f.id)));
    if (from.length > 1 && !from[0].some((f) => from.every((fs) => fs.some((g) => itemOf(g.id) === itemOf(f.id))))) why.push("mixes facts of more than one run or day");
  }
  for (const item of items) {
    if (!subject || subject.includes(item)) continue;
    const names = cites.filter((f) => itemOf(f.id) === item && (f.kind === "date" || f.kind === "month")).map((f) => f.text);
    if (!names.some((name) => mentions(text, name))) why.push("cites another run or day than the scene shows without naming its date");
    if (subject && ON_SCREEN.test(text)) why.push("opens as if about what the scene shows, but cites another run or day");
  }
  if (subject && !owned && ON_SCREEN.test(text)) why.push("opens as if about what the scene shows, which its writer was not given");
  // One agent's own sessions are not the person's whole year: a line from them says whose they are.
  const own = cites.filter((f) => f.scope === "agent");
  for (const agent of new Set(own.map((f) => f.agent))) if (agent !== under && !AGENT_NAMES[agent]?.test(text)) why.push(`gives ${agent}'s own sessions as the whole year; say "with ${agent === "codex" ? "Codex" : "Claude"}"`);
  if (SUPERLATIVE.test(text) && !cites.some((f) => f.scope !== "agent" && RANKED.test(f.id))) why.push(`ranks ("${SUPERLATIVE.exec(text)[0]}") on no fact ranked across every agent`);
  // `deepest` counts agents/sessions in the chain (root included), not layers of hiring or hand-offs.
  const deep = cites.find((f) => f.id === "deepest");
  if (deep && new RegExp(`(?<![\\p{N}])${deep.text.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\$&")}\\s+(?:layers?|levels?|hops?|hand-?offs?)\\b`, "iu").test(text)) {
    why.push(`calls deepest chain "${deep.text}" layers or hand-offs; deepest counts agents in the chain, root included`);
  }
  why.push(...contradictions([text], recap, { agent: [text] }));
  return why;
}
