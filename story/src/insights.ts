import type { AgentCli, AgentInsights, AgentLine, InsightsSlot, SampledCorrections, SampledVoices } from "../../schema/insights";

export type { AgentInsights, AgentLine, InsightsRecap, InsightsSlot, SampledCorrections, SampledVoices } from "../../schema/insights";

/** The scenes that carry a note, in story order: cli/lib/agent/notes.js `NOTE_SCENES`. */
export const NOTE_SCENES = ["sky", "clock", "out", "fleet", "trust", "built"] as const;
export type NoteScene = (typeof NOTE_SCENES)[number];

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
  if (!d || d.schema !== 1 || d.recap?.hash !== recapHash || typeof d.scenes !== "object" || !d.scenes) return null;
  const v = d.voices;
  const voices: SampledVoices | null =
    v && v.method === "agent-sample" && pct(v.lowPct) && pct(v.highPct) && v.lowPct <= v.highPct && Number.isInteger(v.sampleSize) && v.sampleSize > 0 && Array.isArray(v.agents) && v.agents.length > 0 && v.agents.every((a) => a === "claude" || a === "codex")
      ? { method: v.method, agents: [v.agents[0], ...v.agents.slice(1)], sampleSize: v.sampleSize, uncertain: Math.max(0, Number(v.uncertain) || 0), lowPct: v.lowPct, highPct: v.highPct }
      : null;
  const corrections = correctionsOf(d.corrections);
  return {
    schema: 1,
    tier: d.tier === 1 ? 1 : 0,
    recap: { generatedAt: String(d.recap.generatedAt ?? ""), hash: recapHash },
    tagline: line(d.tagline),
    scenes: Object.fromEntries(NOTE_SCENES.map((id) => [id, line(d.scenes[id])])) as Record<NoteScene, AgentLine | null>,
    projectSummaries: (Array.isArray(d.projectSummaries) ? d.projectSummaries : [])
      .map((p) => ({ label: text(p?.label, 120), summary: text(p?.summary, 160) }))
      .filter((p): p is { label: string; summary: string } => !!p.label && !!p.summary)
      .slice(0, 5),
    insights: (Array.isArray(d.insights) ? d.insights : [])
      .map((x) => ({ title: text(x?.title, 60), body: text(x?.body, 200), personal: x?.personal === true }))
      .filter((x): x is { title: string; body: string; personal: boolean } => !!x.title && !!x.body)
      .slice(0, 3),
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

/**
 * What the Agent notes drawer lists: the insights, each scene's note in story order (they are never drawn on a frame),
 * and the project summaries. Personal insights and notes, and every project summary, go when personal text is hidden.
 */
export function drawerOf(n: AgentInsights | null, hide: boolean): {
  insights: { title: string; body: string; personal: boolean }[];
  scenes: { scene: NoteScene; text: string; personal: boolean }[];
  projects: { label: string; summary: string }[];
} {
  if (!n) return { insights: [], scenes: [], projects: [] };
  const scenes = NOTE_SCENES.flatMap((scene) => {
    const l = n.scenes[scene];
    return l && shown(l, hide) ? [{ scene, text: l.text, personal: l.personal }] : [];
  });
  return { insights: n.insights.filter((x) => !(hide && x.personal)), scenes, projects: hide ? [] : n.projectSummaries };
}

/** Who read the sampled messages, in words: "claude", "codex", or "claude and codex". */
export const readers = (v: SampledVoices) => v.agents.join(" and ");
