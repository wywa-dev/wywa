import { ARCHETYPE_NAMES } from "../facts.js";
import { check, synthesis } from "../shared.js";
import { identifyRecap } from "./cache.js";
import { dossierFacts, dossierTexts, SCENE_STATES } from "./facts-pack.js";
import { NOTE_SCENES, PATTERN_KINDS } from "./notes.js";

const list = (v) => (Array.isArray(v) ? v : []);
const ids = (v) => list(v).filter((id) => typeof id === "string" && id.length <= 80).slice(0, 16);

export function emptyInsights(tier, recap, threadId = "") {
  return { schema: 2, tier, recap, threadId, tagline: null, scenes: Object.fromEntries(NOTE_SCENES.map((id) => [id, null])), portrait: null, patterns: [], projectSummaries: [], voices: null };
}

/**
 * The notes an agent wrote, each kept only when share-link/shared/check.mjs passes it: every number, date, time and
 * duration in it is how the story writes one of the facts it cites, it names no project its writer was not given,
 * its words for which way the year went agree with a cited trend, it repeats nothing the person typed, and the recap
 * contradicts none of its claims. A line that fails is dropped alone and the rules' own line stays. `audit`, when
 * given, gets one entry per line: what it said and why it was dropped.
 */
export function groundInsights(raw, pack, recap, identity = identifyRecap(recap), { echo = [], audit } = {}) {
  const facts = pack.factList;
  const named = (text) => pack.givenNames.some((name) => check.mentions(text, name));
  // A project the writer sees only as "project N", a sibling workspace under a name it was given among them.
  const unnamed = new Set(list(pack.projects).filter((p) => /^project \d+$/.test(p.label)).map((p) => p.facts));
  function line(where, value, max, states = [], on = null) {
    if (value === null || value === undefined) return null;
    const text = typeof value?.text === "string" ? value.text.trim() : "";
    const why = check.checkLine(text, recap, { facts, cited: ids(value?.facts), withheld: pack.withheldNames, echo, max, subject: on?.items ?? null, owned: on?.owned ?? true });
    const stated = facts.filter((f) => states.some((id) => f.id === id || f.id.startsWith(`${id}.`)) && check.quantitiesIn(text).includes(f.text));
    if (stated.length) why.push(`restates ${stated[0].text}, which the scene already shows`);
    if (named(text) && ids(value?.facts).some((id) => unnamed.has(id.split(".")[0]))) why.push("names a project beside another project's numbers");
    audit?.push({ where, text, why });
    return why.length ? null : { text, personal: named(text) };
  }
  const result = emptyInsights(pack.tier, identity, pack.threadId);
  const tagline = line("tagline", raw?.tagline, 90);
  const others = Object.entries(ARCHETYPE_NAMES).filter(([id]) => id !== pack.archetype.id).map(([, name]) => name.replace(/^The /, ""));
  if (tagline && !others.some((name) => check.mentions(tagline.text, name))) result.tagline = tagline;
  for (const id of NOTE_SCENES) result.scenes[id] = line(`scenes.${id}`, raw?.scenes?.[id], synthesis.NOTE_MAX, SCENE_STATES[id], pack.subjects?.[id]);
  result.portrait = line("portrait", raw?.portrait, 400);
  const labels = new Set(pack.givenNames);
  for (const item of list(raw?.projectSummaries).slice(0, 5)) {
    if (!labels.has(item?.label)) continue;
    const summary = line(`project ${item.label}`, item, 90);
    if (!summary) continue;
    labels.delete(item.label);
    result.projectSummaries.push({ label: item.label, summary: summary.text });
  }
  return result;
}

/**
 * Stage 1's patterns for one route, each kept only when it cites items of that route's dossier and passes the same
 * check as a scene note against the dossier's own facts. A pattern naming one of the dossier's projects is personal.
 */
export function groundPatterns(raw, dossier, recap, { route, tier, withheld = [], audit } = {}) {
  const facts = dossierFacts(dossier);
  const echo = dossierTexts(dossier);
  const own = tier === 1 ? list(dossier?.projects).map((p) => p.label).filter(Boolean) : [];
  const kept = [];
  for (const item of list(raw?.patterns).slice(0, 6)) {
    if (!PATTERN_KINDS.includes(item?.kind) || kept.some((k) => k.kind === item.kind)) continue;
    const cited = ids(item.facts);
    const why = [cited.length ? null : "cites nothing"];
    // A pattern is shown under its agent's name, so its own counts need no saying so.
    for (const [text, max] of [[item.title, 40], [item.body, 200]]) why.push(...check.checkLine(typeof text === "string" ? text : "", recap, { facts, cited, withheld, echo, max, under: route }));
    audit?.push({ where: `pattern ${route} ${item.kind}`, text: `${item.title} | ${item.body}`, why: why.filter(Boolean) });
    if (why.some(Boolean)) continue;
    const personal = own.some((label) => check.mentions(`${item.title} ${item.body}`, label));
    kept.push({ kind: item.kind, title: item.title.trim(), body: item.body.trim(), personal, route });
    if (kept.length === 4) break;
  }
  return kept;
}
