import { ARCHETYPES } from "../facts.js";
import { check, synthesis } from "../shared.js";

export const AGENT_SOURCE = { claude: "claude-code", codex: "codex" };
/** How a line names an agent whose own sessions it speaks of. */
export const AGENT_NAME = { claude: "Claude", codex: "Codex" };
const TOOL_KINDS = new Set(["read", "edit", "shell", "search", "web", "agent", "other"]);
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0);
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);
const list = (v) => (Array.isArray(v) ? v : []);

/** What each scene shows, so a note adds to it instead of repeating it. */
const SCENES = {
  sky: "The hours the agents worked without the person, with the prompts sent and the hours worked in all.",
  clock: "When the person prompts and when the agents work alone, hour by hour, and the overnight hours.",
  out: "One run, start to end, with its length, its tool calls and the median run.",
  fleet: "The busiest day's sessions, how many ran at once, and agents started by other agents.",
  trust: "The times the person stopped an agent mid-turn, placed on their days.",
  built: "The projects, then commits, pull requests, test runs and files edited.",
  constellation: "The year's name, its tagline and the measurements that earned it.",
};

/** The numbers each scene already states on its frames (share-link/shared/synthesis.mjs). */
export const SCENE_STATES = synthesis.SCENE_STATES;

/**
 * The writer's own dossier as moments it may tie a note to: its stretches, busy days, stops, projects and early and
 * late prompting, with nothing the person typed. A project keeps its name only where the writer may use it.
 */
function momentsOf(dossier, given) {
  if (!dossier) return null;
  const name = (label) => (given.has(label) ? label : "");
  const moments = {
    episodes: list(dossier.episodes).map(({ openedWith, project, ...x }) => ({ ...x, project: name(project) })),
    bursts: list(dossier.bursts).map(({ openers, projects, ...x }) => ({ ...x, projects: list(projects).map(name).filter(Boolean) })),
    stops: list(dossier.stops).map(({ before, after, project, ...x }) => ({ ...x, project: name(project) })),
    projects: list(dossier.projects).map((x) => ({ ...x, label: name(x.label) })).filter((x) => x.label),
    prompting: list(dossier.prompting).map(({ openers, ...x }) => x),
  };
  return { ...moments, facts: Object.fromEntries(dossierFacts(moments, dossier.route).map((f) => [f.id, f.text])) };
}

/**
 * Whether a fact may go to this agent. Numbers about the whole year do. A fact about one run or one stretch goes only
 * to the agent whose own sessions made it up, bar the two lengths of the longest run, which every surface leads with.
 * `source` is null for an agent wywa sends no history.
 */
function ownFact(id, recap, source) {
  const aw = recap.agentWork ?? {};
  const stretch = /^stretch(\d+)\./.exec(id);
  if (stretch) return Boolean(source) && list(aw.unattended?.longest)[Number(stretch[1]) - 1]?.route === source;
  const run = /^(longestRun|standout\.unattended|standout\.overnight)\.(.+)$/.exec(id);
  if (!run) return true;
  const detail = run[1] === "longestRun" ? aw.longestRun : aw.standoutRuns?.[run[1].slice(9)];
  if (Boolean(source) && detail?.route === source) return true;
  return run[1] === "longestRun" && (run[2] === "minutes" || run[2] === "minutesAlone");
}

/** Every project name a recap holds. */
export function projectNames(recap) {
  const aw = recap.agentWork ?? {};
  return [...new Set([
    ...list(recap.projects).map((p) => p.label),
    ...list(recap.timeline?.chapters).flatMap((c) => list(c.projects).map((p) => p.label)),
    aw.longestRun?.projectLabel, aw.standoutRuns?.unattended?.projectLabel, aw.standoutRuns?.overnight?.projectLabel,
    ...list(aw.unattended?.longest).map((x) => x.projectLabel),
  ].filter((l) => typeof l === "string" && l.trim()))];
}

/**
 * Every number in a dossier as a fact, under the id of the item that holds it, written as the story writes it. Each
 * counts one agent's own sessions only (`scope: "agent"`), never the person's whole year.
 */
export function dossierFacts(dossier, agent = dossier?.route) {
  const facts = [];
  const put = (id, kind, value, text) => facts.push({ id, kind, value, text, scope: "agent", agent });
  const row = (item, minutes = [], hours = [], dates = []) => {
    if (!item || typeof item.id !== "string") return;
    for (const [key, value] of Object.entries(item)) {
      const id = `${item.id}.${key}`;
      if (typeof value === "number" && Number.isFinite(value)) {
        if (minutes.includes(key)) put(id, "minutes", value, synthesis.duration(value));
        else if (hours.includes(key)) put(id, "clock", value * 60, synthesis.clock(value));
        else put(id, "count", Math.round(value), synthesis.int(value));
      } else if (dates.includes(key) && typeof value === "string") {
        if (/^\d{4}-\d{2}-\d{2}/.test(value)) put(id, "date", value.slice(0, 10), synthesis.dayOf(value));
        if (/^\d{4}-\d{2}/.test(value)) put(`${id}.month`, "month", value.slice(0, 7), synthesis.monthOf(value));
      }
    }
    const calls = list(item.toolMix).reduce((total, x) => total + num(x.calls), 0);
    for (const x of list(item.toolMix)) put(`${item.id}.share.${x.kind}`, "pct", pct(num(x.calls), calls), synthesis.pct(num(x.calls) / Math.max(1, calls)));
  };
  for (const x of list(dossier?.episodes)) row(x, ["minutes", "minutesOvernight"], ["startHour"], ["date"]);
  for (const x of list(dossier?.bursts)) row(x, [], ["hour"], ["date"]);
  for (const x of list(dossier?.stops)) row(x, ["minutesIn"], [], ["month"]);
  for (const x of list(dossier?.projects)) row(x, ["medianRunMinutes"], [], ["firstMonth", "lastMonth"]);
  for (const x of list(dossier?.prompting)) row(x, ["medianRunMinutes"], [], ["from", "to"]);
  if (dossier) {
    put("route.sessions", "count", num(dossier.sessions), synthesis.int(num(dossier.sessions)));
    put("route.prompts", "count", num(dossier.prompts), synthesis.int(num(dossier.prompts)));
  }
  return facts;
}

/** Every text a dossier quotes from the person: a line an agent writes may not repeat five words in a row of any. */
export function dossierTexts(dossier) {
  return [
    ...list(dossier?.episodes).map((x) => x.openedWith),
    ...list(dossier?.bursts).flatMap((x) => list(x.openers)),
    ...list(dossier?.stops).flatMap((x) => [x.before, x.after]),
    ...list(dossier?.prompting).flatMap((x) => list(x.openers)),
  ].filter((t) => typeof t === "string" && t);
}

/**
 * A dossier as its own agent may read it, with the facts it may cite. Its projects are that agent's own, so with
 * project names allowed they stay; without, each becomes "project N", the same N wherever it appears.
 */
export function scopedDossier(dossier, tier) {
  if (!dossier) return null;
  const names = new Map();
  const neutral = (label) => {
    if (!label || tier === 1) return label;
    if (!names.has(label)) names.set(label, `project ${names.size + 1}`);
    return names.get(label);
  };
  const scoped = {
    ...dossier,
    episodes: list(dossier.episodes).map((x) => ({ ...x, project: neutral(x.project) })),
    bursts: list(dossier.bursts).map((x) => ({ ...x, projects: list(x.projects).map(neutral) })),
    stops: list(dossier.stops).map((x) => ({ ...x, project: neutral(x.project) })),
    projects: list(dossier.projects).map((x) => ({ ...x, label: neutral(x.label) })),
  };
  scoped.facts = Object.fromEntries(dossierFacts(scoped).map((f) => [f.id, f.text]));
  return scoped;
}

/**
 * What the agent that writes the notes reads: the year's thread and the rules' own telling of it, every fact a line
 * may cite with how the story writes it, and what each scene already shows. Numbers by default; with `tier` 1, the
 * names of the projects this agent itself worked in. With the writer's own `dossier`, the moments a note can tie to.
 */
export function buildFactsPack(recap, tier, agent, dossier = null) {
  const source = AGENT_SOURCE[agent] ?? null;
  const syn = synthesis.synthesize(recap);
  const facts = synthesis.factsOf(recap, syn.measures).filter((f) => ownFact(f.id, recap, source));
  const archInfo = ARCHETYPES[recap.archetype?.id] ?? { name: recap.archetype?.id ?? "The Open Sky", tagline: "" };
  const projects = tier === 1 ? scopedProjects(recap, agent) : null;
  const given = new Set(list(projects).filter((p) => p.firstActivity).map((p) => p.label));
  const withheld = projectNames(recap).filter((name) => !given.has(name));
  const spotOwn = Boolean(source) && syn.spotlight.run?.route === source;
  // The one run or day a scene shows, by the items its facts sit under (check.itemOf): the run Scene 3 shows, under
  // each id that names it, and the busiest day the fleet shows.
  const aw = recap.agentWork ?? {};
  const runs = { longestRun: aw.longestRun, "standout.overnight": aw.standoutRuns?.overnight, "standout.unattended": aw.standoutRuns?.unattended };
  const spot = syn.spotlight.run?.startedAt;
  const subjects = {
    out: { items: Object.entries(runs).filter(([, run]) => spot && run?.startedAt === spot).map(([id]) => id), owned: spotOwn },
    fleet: { items: ["peakDay"], owned: true },
  };
  /** A rules' line goes to the agent only when everything in it may: no other route's run, no name it was not given. */
  const mine = (scene, note) => {
    if (!note || (scene === "out" && !spotOwn)) return null;
    const text = withheld.some((name) => check.mentions(note.text, name)) ? note.safe ?? null : note.text;
    return text && !withheld.some((name) => check.mentions(text, name)) ? text : null;
  };
  const models = list(recap.models);
  const ownModels = models.filter((m) => AGENT_SOURCE[agent] && list(m.sources).includes(AGENT_SOURCE[agent]));
  const pack = {
    tier,
    period: { from: recap.period?.from, to: recap.period?.to },
    coverage: {
      partial: Boolean(recap.coverage?.partial),
      promptsFrom: recap.coverage?.promptsFrom ?? recap.period?.firstActivity,
      agentWorkFrom: recap.coverage?.agentWorkFrom ?? recap.period?.firstActivity,
      ...(recap.coverage?.partial ? { note: "Agent work is on record only from agentWorkFrom. Prompts cover the whole period." } : {}),
    },
    archetype: { id: recap.archetype?.id ?? "open-sky", name: archInfo.name, tagline: archInfo.tagline },
    thread: { id: syn.threadId, means: syn.portrait[0] },
    you: AGENT_NAME[agent] ?? null,
    scenes: Object.fromEntries(synthesis.NOTE_SCENES.map((scene) => [scene, {
      shows: SCENES[scene],
      states: [...new Set(facts.filter((f) => SCENE_STATES[scene].some((id) => f.id === id || f.id.startsWith(`${id}.`))).map((f) => f.text))],
      ...(subjects[scene] && { subject: { facts: subjects[scene].items, yours: subjects[scene].owned } }),
      rulesNote: mine(scene, syn.notes[scene]),
    }])),
    rulesPortrait: syn.portrait.filter((s) => !withheld.some((name) => check.mentions(s, name))).join(" "),
    facts: Object.fromEntries(facts.map((f) => [f.id, f.text])),
    // What each share is a share of: a line gives it only with these words in its sentence.
    shareOf: Object.fromEntries([...facts, ...(dossier ? dossierFacts(dossier) : [])].filter((f) => f.kind === "pct").map((f) => [f.id, check.denominatorOf(f.id)?.say ?? null])),
    models: ownModels.slice(0, 8).map((m) => ({ id: m.id, family: m.family, sessions: num(m.sessions), firstUsed: m.firstUsed, lastUsed: m.lastUsed })),
  };
  if (projects) pack.projects = projects.slice(0, 8);
  const moments = momentsOf(dossier, given);
  if (moments) pack.moments = moments;
  // Not sent: what the check holds the agent's lines to.
  Object.defineProperties(pack, {
    factList: { value: moments ? [...facts, ...dossierFacts(moments, dossier.route)] : facts },
    threadId: { value: syn.threadId },
    withheldNames: { value: withheld },
    givenNames: { value: [...given] },
    subjects: { value: subjects },
  });
  return pack;
}

/** Each project as this agent may see it: its own by name, with its stack, tools and shipping; any other as "project N". */
function scopedProjects(recap, agent) {
  const source = AGENT_SOURCE[agent];
  const projects = list(recap.projects);
  const reserved = new Set(projects.map(({ label }) => String(label).toLowerCase()));
  return projects.map((project, index) => {
    const minutes = num(project.minutes);
    const alone = Math.min(minutes, num(project.minutesAlone));
    const counts = { facts: `project${index + 1}`, sessions: num(project.sessions), prompts: num(project.prompts), hoursWorked: Math.round(minutes / 6) / 10, aloneSharePct: pct(alone, minutes) };
    if (!source || !list(project.sources).includes(source)) {
      let n = index + 1;
      while (reserved.has(`project ${n}`)) n++;
      reserved.add(`project ${n}`);
      return { label: `project ${n}`, ...counts };
    }
    const tools = list(project.toolMix).filter(({ kind }) => TOOL_KINDS.has(kind));
    const allCalls = tools.reduce((total, { calls }) => total + num(calls), 0);
    const ship = project.shipping ?? {};
    return {
      label: project.label,
      ...counts,
      firstActivity: project.firstActivity,
      lastActivity: project.lastActivity,
      stack: list(project.stack).filter((tag) => /^[a-z]+$/.test(tag)).slice(0, 6),
      ...(tools.length ? { toolMixPct: Object.fromEntries(tools.map(({ kind, calls }) => [kind, pct(num(calls), allCalls)])) } : {}),
      shipping: { commitsByAgents: num(ship.commitsByAgents), pullRequestsOpened: num(ship.pullRequestsOpened), testRuns: num(ship.testRuns), filesEdited: num(ship.filesEdited) },
    };
  });
}
