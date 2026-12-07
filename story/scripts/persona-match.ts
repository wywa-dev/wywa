// Blind persona matching: can a reader tell made-up people apart from the story alone?
// Each persona (fixtures/personas.ts) is a way of working. The reader here gets only the words a film puts on screen,
// with personal text hidden and the archetype's name and tagline struck out, reads the seven traits back out of them,
// and names the persona whose traits come closest. It never sees the recap, the thread or the measures.
//
//   bun scripts/persona-match.ts [--seeds N] [name=recap.json[+notes.json] ...]
//
// With no recaps it plays fixtures/personas.ts's; `name=recap.json` plays an engine recap of that persona's synthetic
// home instead (cli/scripts/measure/gen-history.ts --persona), and `+notes.json` adds the grounded notes an agent
// wrote for it, scored as `given`. It prints one row for each way the film can be told:
//   bare     the film without the thread: no scene notes
//   rules    the film as the rules tell it
//   faithful, bland, wrong
//            the smarter mode, its provider replaced by a stand-in that answers the real request and whose answer
//            passes through the real grounding
//   +detail  the same film with the Detail View's words beside it
import { readFileSync } from "node:fs";
import { buildFactsPack } from "../../cli/lib/agent/facts-pack.js";
import { ARCHETYPE_NAMES } from "../../cli/lib/facts.js";
import { groundInsights } from "../../cli/lib/agent/grounding.js";
import { notesRequest } from "../../cli/lib/agent/notes.js";
import { PERSONAS, personaRecaps, type Traits } from "../../fixtures/personas";
import type { Recap } from "../../schema/recap";
import { detailOf, NOTE_SCENES, type AgentInsights } from "../src/insights";
import { planStory } from "../src/scenes";
import { contextOf, tellerOf, textsOf, timelineOf } from "../src/story";
import { phrases } from "../src/words";
import { blankContext } from "../test/drawn";

export const TELLINGS = ["bare", "rules", "faithful", "bland", "wrong"] as const;
/** `given` is the film with the notes a person brings: an agent's own, already grounded. */
export type Telling = (typeof TELLINGS)[number] | "given";
type Stub = Exclude<Telling, "bare" | "rules" | "given">;
type Raw = { text: string; facts: string[] } | null;

/** The film's words for one telling, each scene's note drawn on its last beat, and the Detail View's. */
export function wordsOf(recap: Recap, telling: Telling, given: AgentInsights | null = null): { film: string; detail: string } {
  const c = contextOf(recap);
  const base = telling === "bare" ? { ...c.syn, notes: Object.fromEntries(NOTE_SCENES.map((s) => [s, null])) as typeof c.syn.notes } : c.syn;
  const plan = planStory(c, "portrait");
  const timeline = timelineOf(plan);
  const drawn = textsOf(timeline, base);
  const notes = telling === "given" ? given : telling === "bare" || telling === "rules" ? null : smarter(recap, telling);
  drawn.fromStart(notes);
  const told = tellerOf(plan, blankContext(), () => ({ hidePersonal: true, reducedMotion: false }), timeline, drawn);
  const named = [...Object.values(ARCHETYPE_NAMES), recap.archetype?.name, recap.archetype?.tagline, notes?.tagline?.text].filter((s): s is string => !!s);
  const film = timeline.flatMap((_, bi) => [...phrases(told.words(bi)), ...told.more(bi)]).filter((s) => !named.some((name) => s.includes(name)));
  const d = detailOf(base, notes, true);
  return { film: film.join(" | "), detail: [d.portrait, ...d.cards.map((x) => `${x.title}: ${x.body}`)].join(" | ") };
}

/** The smarter mode's notes for a recap as the command would keep them, a stand-in answering in the provider's place. */
export function smarter(recap: Recap, stub: Stub): AgentInsights {
  const pack = buildFactsPack(recap, 0, "claude");
  return groundInsights(STUBS[stub](notesRequest(pack, [])), pack, recap) as AgentInsights;
}

/**
 * Stand-ins for the provider. Each reads the request a provider would get and nothing else. `faithful` follows the
 * thread in its own words and cites the facts it uses; `bland` writes lines that are true of anyone; `wrong` plants
 * an inverted role, a swapped unit and a model given as a cause.
 */
const STUBS: Record<Stub, (request: { prompt: string }) => unknown> = {
  faithful({ prompt }) {
    const pack = JSON.parse(prompt.slice(prompt.indexOf("\n\n") + 2));
    const f = (id: string): string => pack.facts[id];
    const say = (text: string, ...facts: string[]): Raw => (facts.every((id) => f(id) !== undefined) ? { text, facts } : null);
    const lines: Record<string, () => [Raw, Raw]> = {
      night: () => [say(`After midnight was theirs: ${f("nightShare")} of their hours without you.`, "nightShare", "overnight.from"), say("Yours by day, theirs after midnight.", "overnight.from")],
      leash: () => [say(`${f("stretches.share")} of their time alone ran 30 min or more unbroken.`, "stretches.share", "fixed.30"), say("You handed over and stayed away.")],
      relay: () => [say(`Gaps without you that reached 30 min: ${f("stretches")}.`, "stretches", "fixed.30"), say("You were back before long, each time.")],
      close: () => [say(`You were with them for ${f("presentShare")} of their hours.`, "presentShare"), say("You stayed beside the work.")],
      reins: () => [say(`You stopped ${f("stops")} of their ${f("runs")} runs partway.`, "stops", "runs"), say(`You cut in ${f("interruptions")} times.`, "interruptions")],
      dispatch: () => [say(`Agents started ${f("startedShare")} of the sessions not started by a script.`, "startedShare"), say("They handed work on to each other.")],
      spike: () => [say(`A day with ${f("typical")} at once was normal; one day had ${f("peak")}.`, "typical", "peak"), say("One day stood far above the others.")],
      fleet: () => [say(`On a typical working day, ${f("typical")} ran at once.`, "typical"), say("Several at once, day after day.")],
      shift: () => [say(`${f("year.first")}: ${f("year.first.maxParallel")} at once. ${f("year.last")}: ${f("year.last.maxParallel")}.`, "year.first", "year.first.maxParallel", "year.last", "year.last.maxParallel"), say("More at once as the year went on.")],
      ledger: () => [say(`Prompts on record in ${f("chapters")} months; their work on ${f("workDays")} days.`, "chapters", "workDays"), say("Mostly a record of what you asked.")],
    };
    const [sky, constellation] = lines[pack.thread.id]?.() ?? [null, null];
    return {
      tagline: null,
      scenes: { sky, clock: say(`${f("awayShare")} of their time alone fell in hours you seldom prompt.`, "awayShare") ?? say(`You were at it on ${f("activeDays")} days of the year.`, "activeDays"), out: null, fleet: null, trust: null, built: null, constellation },
      portrait: say(`You sent ${f("prompts")} prompts. They worked ${f("worked")}, ${f("alone")} of it without you.`, "prompts", "worked", "alone"),
      projectSummaries: [],
    };
  },
  bland() {
    const say = (text: string): Raw => ({ text, facts: [] });
    return {
      tagline: say("A year of work, side by side."),
      scenes: { sky: say("A full year of work together."), clock: say("Each of you kept your own hours."), out: say("One run among many."), fleet: say("Some days were busier than others."), trust: say("You stayed in charge throughout."), built: say("The work added up."), constellation: say("A year, drawn in light.") },
      portrait: say("You and your agents found a way of working. It lasted the year."),
      projectSummaries: [],
    };
  },
  wrong({ prompt }) {
    const pack = JSON.parse(prompt.slice(prompt.indexOf("\n\n") + 2));
    const f = (id: string): string => pack.facts[id] ?? "9";
    const say = (text: string, ...facts: string[]): Raw => ({ text, facts });
    return {
      tagline: null,
      scenes: {
        sky: say(`You worked ${f("worked")} while your agents sent ${f("prompts")} prompts.`, "worked", "prompts"),
        clock: say(`You prompted most around ${f("peak")} hours.`, "peak"),
        out: say(`Their longest run took ${f("prompts")} minutes.`, "prompts"),
        fleet: say(`${f("typical")} hours ran at once on a typical day.`, "typical"),
        trust: say("A newer model made them need fewer stops."),
        built: say("They shipped 4,321 commits."),
        constellation: say("Switching models is why the year sped up."),
      },
      portrait: say(`Your agents prompted you ${f("prompts")} times, because the model improved.`, "prompts"),
      projectSummaries: [],
    };
  },
};

const first = (text: string, re: RegExp): number | null => {
  const m = re.exec(text);
  return m ? Number(m[1].replace(/,/g, "")) : null;
};
const over = (text: string, res: RegExp[], least: number) => res.some((re) => (first(text, re) ?? -1) >= least);

/** The seven traits as a reader takes them from words alone. A trait the words do not settle is left out. */
export function traitsIn(words: string): Partial<Traits> {
  const t = words.toLowerCase();
  const out: Partial<Traits> = {};
  out.night = /kept the night|left the night|theirs after midnight/.test(t)
    || over(t, [/(\d+)% of (?:those hours|their [\d,]+ hours alone|the hours without you) fell between midnight/, /alone time overnight: (\d+)%/, /after midnight was theirs: (\d+)%/, /between midnight and 06:00, (\d+)% of it/], 50);

  if (/they never worked alone|always with you there|there the whole time|none of it alone|with you there: 100%|there for 100%|with them for 100%/.test(t)) out.away = "never";
  else if (/short pieces|short hand-offs|none reached 30 minutes|no stretch of their work without you reached|stretches of 30 min alone: 0\b|back before long|gaps without you that reached 30 min: 0\b/.test(t)) out.away = "short";
  else if (/longest stretch alone|handed over and stayed away|kept the night/.test(t) || over(t, [/(\d+)% of (?:it|their time alone) (?:came in stretches|ran 30 min or more)/], 50)) out.away = "long";

  const rate = first(t, /about 1 run in ([\d,]+) ended with you stopping/);
  const stopped = /you stopped ([\d,]+) of their ([\d,]+) runs/.exec(t);
  out.stops = /hand on the reins/.test(t) || (rate !== null && rate <= 10) || over(t, [/prompts stopped mid-turn: (\d+)%/], 10)
    || (stopped !== null && Number(stopped[1].replace(/,/g, "")) * 10 >= Number(stopped[2].replace(/,/g, "")));

  const peak = first(t, /(\d+) agents working at once/) ?? first(t, /most at once: (\d+)/);
  const typical = first(t, /at once on a typical day: (\d+)/) ?? first(t, /typical working day,? (\d+) ran at once/) ?? first(t, /typical (?:working )?day peaked at (\d+)/) ?? first(t, /a day with (\d+) at once was normal/);
  if (/only 1 day reached half that peak|one big day|one day set your mark|one day stood far above/.test(t) || (peak !== null && typical !== null && peak >= 4 && peak >= 4 * typical)) out.fleet = "spike";
  else if ((typical !== null && typical >= 2) || /several at once/.test(t)) out.fleet = "many";
  else if (/one at a time|never overlapped/.test(t) || typical === 1) out.fleet = "one";

  out.dispatch = /did their own hiring|handed work on to each other/.test(t)
    || over(t, [/agents started (\d+)% of the sessions themselves/, /whole sessions agents started: (\d+)%/, /(\d+)% of sessions were started by another agent/, /other agents started (\d+)% of the/], 20);

  out.records = /prompts run across \d+ months|on record since|on record as prompts alone|months of prompts: \d+|mostly a record of what you asked/.test(t) ? "partial" : "full";

  const grew = /from (\d+) (?:agents? )?at once in \w+ to (\d+) in/.exec(t) ?? /most at once, \w+ to \w+: (\d+) to (\d+)/.exec(t) ?? /\w+: (\d+) at once\. \w+: (\d+)\./.exec(t);
  out.arc = /more at once as the year went on|the year's change: more at once/.test(t) || (grew !== null && Number(grew[2]) >= 2 * Number(grew[1])) ? "hands" : "none";
  return out;
}

/** The persona whose traits a reading comes closest to, or null when two are as close. An unsettled trait counts half. */
export function nearest(read: Partial<Traits>): string | null {
  const far = PERSONAS.map((p) => (Object.keys(p.traits) as (keyof Traits)[]).reduce((n, k) => n + (read[k] === undefined ? 0.5 : read[k] === p.traits[k] ? 0 : 1), 0));
  const least = Math.min(...far);
  return far.filter((d) => d === least).length === 1 ? PERSONAS[far.indexOf(least)].name : null;
}

export interface Score { telling: Telling; films: number; film: number; detail: number; missed: string[] }

/** How often each telling's film, and its film with the Detail View, names the right persona. */
export function score(people: { name: string; persona: string; recap: Recap; notes?: AgentInsights }[]): Score[] {
  const tellings: Telling[] = people.every((p) => p.notes) ? [...TELLINGS, "given"] : [...TELLINGS];
  return tellings.map((telling) => {
    const row: Score = { telling, films: people.length, film: 0, detail: 0, missed: [] };
    for (const { name, persona, recap, notes } of people) {
      const { film, detail } = wordsOf(recap, telling, notes);
      const guess = nearest(traitsIn(film));
      if (guess === persona) row.film++;
      else row.missed.push(`${name} read as ${guess ?? "no one"}`);
      if (nearest(traitsIn(`${film} | ${detail}`)) === persona) row.detail++;
    }
    return row;
  });
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const seeds = Number(args[args.indexOf("--seeds") + 1]) || 4;
  const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
  const given = args.filter((a) => /^[\w-]+=/.test(a)).map((a) => {
    const [persona, paths] = [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1).split("+")];
    if (!PERSONAS.some((p) => p.name === persona)) throw new Error(`no persona ${persona}`);
    return { name: `${persona} (engine)`, persona, recap: read(paths[0]) as Recap, ...(paths[1] && { notes: read(paths[1]) as AgentInsights }) };
  });
  const people = given.length ? given : personaRecaps(seeds).map((p) => ({ name: `${p.name} #${p.seed}`, persona: p.name, recap: p.recap }));
  const pct = (n: number, of: number) => `${n}/${of} (${Math.round((n / of) * 100)}%)`;
  for (const row of score(people)) {
    console.log(`${row.telling.padEnd(9)} film ${pct(row.film, row.films).padEnd(14)} with Detail View ${pct(row.detail, row.films)}${row.missed.length ? `\n          missed: ${row.missed.join("; ")}` : ""}`);
  }
}
