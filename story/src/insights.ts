import type { AgentCli, AgentInsights, AgentLine, AgentPattern, InsightsSlot, PatternKind, SampledCorrections, SampledVoices } from "../../schema/insights";
import { NOTE_MAX, NOTE_SCENES, noteText, type NoteScene, type Synthesis } from "../../share-link/shared/synthesis.mjs";

export type { AgentInsights, AgentLine, AgentPattern, InsightsRecap, InsightsSlot, SampledCorrections, SampledVoices } from "../../schema/insights";
export { NOTE_SCENES, type NoteScene };

const KINDS: PatternKind[] = ["scopes", "steers", "corrects", "delegates", "changed"];

const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() && v.length <= max ? v.trim() : null);
const line = (v: unknown): AgentLine | null => {
  const o = v as AgentLine | null;
  const t = text(o?.text, 160);
  if (!t || !o) return null;
  const keys = o.factKeys;
  const factKeys = Array.isArray(keys) && keys.length > 0 && keys.every((key) => typeof key === "string" && /^[a-z][\w.-]*$/i.test(key))
    ? [...keys] : undefined;
  return { text: t, personal: o.personal === true, ...(factKeys && { factKeys }) };
};
const pct = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 100;
const count = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const agentsOf = (v: unknown): [AgentCli, ...AgentCli[]] | null =>
  Array.isArray(v) && v.length > 0 && v.every((a) => a === "claude" || a === "codex") && new Set(v).size === v.length ? [v[0], ...v.slice(1)] : null;

function correctionsOf(v: unknown): SampledCorrections | null {
  const c = v as SampledCorrections | null;
  const agents = agentsOf(c?.agents);
  if (!c || c.method !== "agent-sample" || !agents || !pct(c.lowPct) || !pct(c.highPct)) return null;
  if (c.highPct === 0 || c.lowPct > c.highPct || c.highPct - c.lowPct > 15 || !count(c.sampleSize) || c.sampleSize < 60) return null;
  if (!count(c.uncertain) || c.uncertain > c.sampleSize) return null;
  return { method: c.method, agents, sampleSize: c.sampleSize, uncertain: c.uncertain, lowPct: c.lowPct, highPct: c.highPct };
}

/**
 * The notes to show for the recap that is playing, or null for the rules' lines alone: a slot that is missing,
 * `pending` or `none`, notes for another recap (their hash is not the page's), or notes not in the contract's shape.
 * Every field is checked and copied, so nothing the page draws comes from outside the contract.
 */
export function notesFor(slot: unknown, recapHash: string | undefined): AgentInsights | null {
  const s = slot as InsightsSlot | null;
  if (!s || s.state !== "ready" || !recapHash) return null;
  const d = s.data as AgentInsights | undefined;
  if (!d || d.schema !== 2 || d.recap?.hash !== recapHash || typeof d.scenes !== "object" || !d.scenes) return null;
  const v = d.voices;
  const voices: SampledVoices | null =
    v && v.method === "agent-sample" && pct(v.lowPct) && pct(v.highPct) && v.lowPct <= v.highPct && Number.isInteger(v.sampleSize) && v.sampleSize > 0 && Array.isArray(v.agents) && v.agents.length > 0 && v.agents.every((a) => a === "claude" || a === "codex")
      ? { method: v.method, agents: [v.agents[0], ...v.agents.slice(1)], sampleSize: v.sampleSize, uncertain: Math.max(0, Number(v.uncertain) || 0), lowPct: v.lowPct, highPct: v.highPct }
      : null;
  const corrections = correctionsOf(d.corrections);
  const portrait = text((d.portrait as AgentLine | null)?.text, 420);
  return {
    schema: 2,
    tier: d.tier === 1 ? 1 : 0,
    recap: { generatedAt: String(d.recap.generatedAt ?? ""), hash: recapHash },
    threadId: typeof d.threadId === "string" ? d.threadId.slice(0, 40) : "",
    tagline: line(d.tagline),
    scenes: Object.fromEntries(NOTE_SCENES.map((id) => [id, line(d.scenes[id])])) as Record<NoteScene, AgentLine | null>,
    portrait: portrait ? { text: portrait, personal: d.portrait!.personal === true } : null,
    patterns: (Array.isArray(d.patterns) ? d.patterns : [])
      .map((x) => ({ kind: x?.kind, title: text(x?.title, 60), body: text(x?.body, 240), personal: x?.personal === true, route: x?.route }))
      .filter((x): x is AgentPattern => KINDS.includes(x.kind) && !!x.title && !!x.body && (x.route === "claude" || x.route === "codex"))
      .slice(0, 8),
    projectSummaries: (Array.isArray(d.projectSummaries) ? d.projectSummaries : [])
      .map((p) => ({ label: text(p?.label, 120), summary: text(p?.summary, 160) }))
      .filter((p): p is { label: string; summary: string } => !!p.label && !!p.summary)
      .slice(0, 5),
    voices,
    ...(corrections && { corrections }),
  };
}

/**
 * The slot as the page's poll read it, or "ignore" when it says nothing usable: empty, half-written (a write the poll
 * caught midway, as on Windows), or in a state the contract does not name. Only a well-formed slot changes the notes.
 */
export function slotOf(text: string | undefined): InsightsSlot | "ignore" {
  let v: unknown;
  try {
    v = text?.trim() ? JSON.parse(text) : null;
  } catch {
    return "ignore";
  }
  const s = v as { state?: unknown; data?: unknown } | null;
  if (!s || typeof s !== "object") return "ignore";
  if (s.state === "none" || s.state === "pending") return { state: s.state };
  if (s.state === "ready" && s.data && typeof s.data === "object") return s as InsightsSlot;
  return "ignore";
}

/** A note's words, or null when there is none or it is personal and personal text is hidden: the rules' lines stand. */
export const shown = (l: AgentLine | null | undefined, hide: boolean): string | null => (l && !(hide && l.personal) ? l.text : null);

/** A scene's note as the story tells it: the agent's when it follows the rules' own thread, else the rules' own. */
export function sceneNote(base: Synthesis, n: AgentInsights | null, scene: NoteScene, hide: boolean): AgentLine | null {
  const theirs = n && n.threadId === base.threadId ? n.scenes[scene] : null;
  if (theirs && shown(theirs, hide)) return theirs;
  const own = noteText(base.notes[scene], hide);
  return own ? { text: own, personal: Boolean(base.notes[scene]?.personal) && !hide } : null;
}

/**
 * The note a scene's last beat draws. With personal text hidden, only the rules' own words with no project's name; else
 * the film's agent note where it follows the rules' thread and keeps to NOTE_MAX characters, the room the frame keeps
 * for it, and the rules' own where it does not or says nothing.
 */
export function drawnNote(base: Synthesis, film: AgentInsights | null, scene: NoteScene, hide: boolean): string | null {
  if (hide) return noteText(base.notes[scene], true);
  const theirs = film && film.threadId === base.threadId ? film.scenes[scene]?.text : null;
  return theirs && theirs.length <= NOTE_MAX ? theirs : noteText(base.notes[scene], false);
}

export interface DetailCard {
  title: string;
  body: string;
  personal: boolean;
  /** Who wrote it: the rules, or the person's own agent from the sessions it had already received. */
  by: "rules" | AgentCli;
}

/** The Detail View, "How you worked": the portrait, the habits behind it, each scene's note in story order, the projects. */
export interface Detail {
  portrait: string;
  portraitBy: "rules" | "agent";
  /** True when the recap merges more than one machine, so smarter-mode lines come from this machine only. */
  multiMachine: boolean;
  cards: DetailCard[];
  /** Each scene's note; `agent` when it is the smarter mode's words rather than the rules'. */
  scenes: { scene: NoteScene; text: string; personal: boolean; agent: boolean }[];
  projects: { label: string; summary: string }[];
}

/**
 * What the Detail View shows, from the first frame. The rules' portrait, patterns and notes are always there; the
 * smarter mode's, as they arrive, take the rules' place and add what each agent read in its own sessions. Personal
 * entries and every project summary go when personal text is hidden; a personal portrait gives way to the rules' own.
 */
export function detailOf(base: Synthesis, n: AgentInsights | null, hide: boolean, multiMachine = false): Detail {
  const theirs = n?.portrait && !(hide && n.portrait.personal) ? n.portrait.text : null;
  const cards: DetailCard[] = [
    ...(n?.patterns ?? []).map((x) => ({ title: x.title, body: x.body, personal: x.personal, by: x.route })),
    ...base.patterns.map((x) => ({ title: x.title, body: x.body, personal: x.personal, by: "rules" as const })),
  ];
  return {
    portrait: theirs ?? base.portrait.filter((s) => !(hide && base.patterns.some((p) => p.personal && s.includes(p.body)))).join(" "),
    portraitBy: theirs ? "agent" : "rules",
    multiMachine,
    cards: cards.filter((x) => !(hide && x.personal)),
    scenes: NOTE_SCENES.flatMap((scene) => {
      const l = sceneNote(base, n, scene, hide);
      const theirs = n && n.threadId === base.threadId ? n.scenes[scene] : null;
      return l ? [{ scene, text: l.text, personal: l.personal, agent: l === theirs }] : [];
    }),
    projects: hide || !n ? [] : n.projectSummaries,
  };
}

/** Provenance line under the Detail View portrait: says "on this machine" when smarter mode ran on a multi-machine recap. */
export function detailPortraitNote(d: Pick<Detail, "portraitBy" | "multiMachine">): string {
  if (d.portraitBy !== "agent") return "Read from your recap by fixed rules.";
  return d.multiMachine
    ? "In your own agent's words, from the sessions it already had on this machine."
    : "In your own agent's words, from the sessions it already had.";
}

/** Badge on a Detail View pattern card: marks smarter-mode patterns as "on this machine" on multi-machine recaps. */
export function detailCardBadge(card: Pick<DetailCard, "by" | "personal">, multiMachine: boolean): string {
  return [
    card.by === "rules" ? "" : card.by,
    card.by !== "rules" && multiMachine ? "on this machine" : "",
    card.personal ? "personal" : "",
  ].filter(Boolean).join(" · ");
}

/** Badge on a Detail View scene note: marks the smarter mode's notes as "on this machine" on multi-machine recaps. */
export function detailSceneBadge(note: Pick<Detail["scenes"][number], "agent" | "personal">, multiMachine: boolean): string {
  return [note.agent && multiMachine ? "on this machine" : "", note.personal ? "personal" : ""].filter(Boolean).join(" · ");
}

/** Badge on the Detail View project summaries item (smarter mode only). */
export function detailProjectsBadge(multiMachine: boolean): string {
  return multiMachine ? "on this machine · personal" : "personal";
}

/** Who read the sampled messages, in words: "claude", "codex", or "claude and codex". */
export const readers = (v: SampledVoices) => v.agents.join(" and ");
