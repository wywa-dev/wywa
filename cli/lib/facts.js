import { existsSync, readFileSync } from "node:fs";

/** copy/archetypes.json: build.sh puts it in the package; a checkout reads the repo's. */
const packaged = new URL("../copy/archetypes.json", import.meta.url);
export const ARCHETYPES = JSON.parse(readFileSync(existsSync(packaged) ? packaged : new URL("../../copy/archetypes.json", import.meta.url), "utf8"));
export const ARCHETYPE_NAMES = Object.fromEntries(Object.entries(ARCHETYPES).map(([id, a]) => [id, a.name]));

/** share-link/shared/lead.mjs, the rule every share surface leads with: build.sh copies it into the package. Pure; it opens nothing. */
const leadFile = new URL("../link/shared/lead.mjs", import.meta.url);
const { headlineOf } = await import(existsSync(leadFile) ? leadFile : new URL("../../share-link/shared/lead.mjs", import.meta.url));

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDate = (d) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}` : null);
const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);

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

const hours = (min) => {
  if (min > 0 && min < 60) return `${min.toLocaleString("en-US")} ${min === 1 ? "minute" : "minutes"}`;
  const h = Math.round(min / 60);
  return `${h.toLocaleString("en-US")} ${h === 1 ? "hour" : "hours"}`;
};

export function postText(f) {
  const peak = f.peakParallel.toLocaleString("en-US");
  const [a, b] = f.lead;
  let first;
  if (a === "aloneMinutes" && b === "peakParallel") first = `While I was out, my agents worked ${hours(f.aloneMinutes)} without me, ${peak} at once at their peak.`;
  else if (a === "aloneMinutes") first = `While I was out, my agents worked ${hours(f.aloneMinutes)} without me.`;
  else if (a === "peakParallel" && b === "agentMinutes") first = `My agents ran ${peak} at once and worked ${hours(f.agentMinutes)}.`;
  else if (a === "peakParallel") first = `My agents ran ${peak} at once.`;
  else first = `${f.prompts.toLocaleString("en-US")} prompts to my coding agents.`;
  return `${first}${f.archetype ? `\nMy constellation: ${f.archetype}.` : ""}\n\nWhat did yours run while you were out? npx whileyouwereout`;
}

export const composeUrls = (text) => ({
  x: `https://x.com/intent/tweet?text=${encodeURIComponent(text)}`,
  bluesky: `https://bsky.app/intent/compose?text=${encodeURIComponent(text)}`,
});
