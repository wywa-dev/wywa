import { existsSync, readFileSync } from "node:fs";

/** copy/archetypes.json: build.sh puts it in the package; a checkout reads the repo's. */
const packaged = new URL("../copy/archetypes.json", import.meta.url);
export const ARCHETYPES = JSON.parse(readFileSync(existsSync(packaged) ? packaged : new URL("../../copy/archetypes.json", import.meta.url), "utf8"));
export const ARCHETYPE_NAMES = Object.fromEntries(Object.entries(ARCHETYPES).map(([id, a]) => [id, a.name]));

/** share-link/shared/lead.mjs, the rule every share surface leads with: build.sh copies it into the package. Pure; it opens nothing. */
const leadFile = new URL("../link/shared/lead.mjs", import.meta.url);
const { headlineOf } = await import(existsSync(leadFile) ? leadFile : new URL("../../share-link/shared/lead.mjs", import.meta.url));

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const shortDate = (d) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}` : null);
export const shortDateWithYear = (d) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}` : null);
const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);

export const SOURCE_NAMES = {
  "claude-code": "Claude Code",
  codex: "Codex",
  pi: "Pi",
  "oh-my-pi": "Oh My Pi",
  t3: "T3 Code",
  cursor: "Cursor",
  "gemini-cli": "Gemini CLI",
  opencode: "OpenCode",
  antigravity: "Antigravity",
};

/** Display names of coding agents present in a recap, in source order without duplicates. */
export function sourceNamesOf(recap) {
  const seen = new Set();
  const names = [];
  for (const s of recap?.sources ?? []) {
    const label = SOURCE_NAMES[s?.id];
    if (label && !seen.has(label)) {
      seen.add(label);
      names.push(label);
    }
  }
  return names;
}

/** The few SAFE numbers the terminal and the post use. */
export function facts(recap) {
  const t = recap.totals ?? {};
  const agentMinutes = num(recap.agentWork?.minutes);
  const aloneMinutes = Math.min(agentMinutes, num(recap.agentWork?.minutesAlone));
  const peak = num(recap.fleet?.peakParallel?.sessions);
  const id = recap.archetype?.id ?? null;
  const partial = Boolean(recap.coverage?.partial);
  const claude = (recap.sources ?? []).find((s) => s.id === "claude-code");
  const keeps = num(claude?.retentionDays) || 30;
  const year = Number((recap.period?.to ?? recap.generatedAt ?? "").slice(0, 4)) || new Date().getFullYear();
  return {
    year,
    prompts: num(t.prompts),
    sessions: num(t.sessions),
    homes: recap.engine?.homesFound ?? null,
    scanMs: num(recap.engine?.scanMs),
    agentMinutes,
    aloneMinutes,
    peakParallel: peak,
    archetype: Object.hasOwn(ARCHETYPE_NAMES, id) ? ARCHETYPE_NAMES[id] : null,
    /** The numbers the post and a link lead with, as safe-json keys. */
    lead: headlineOf(recap),
    agentWorkSince: partial ? shortDate(recap.coverage?.agentWorkFrom) : null,
    /** Days Claude Code keeps agent work, when that is why coverage is partial. */
    claudeKeepsDays: partial && claude && keeps < 365 ? keeps : null,
  };
}

const postFile = new URL("../link/shared/post.mjs", import.meta.url);
const { composeUrls, POST_UPLOAD_PROMISE, postHeadline } = await import(existsSync(postFile) ? postFile : new URL("../../share-link/shared/post.mjs", import.meta.url));

export { composeUrls, POST_UPLOAD_PROMISE, postHeadline };

export function postText(f) {
  return `${postHeadline(f, f.lead)}${f.archetype ? `\nMy constellation: ${f.archetype}.` : ""}\n\nWhat did yours run while you were away? npx wywa`;
}
