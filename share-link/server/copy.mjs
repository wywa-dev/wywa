// Every word on a link page comes from here, from look/ or from copy/; nothing
// comes from the upload except numbers, a date and an archetype id.

import { ARCHETYPES } from "./look.gen.mjs";

export const GITHUB_URL = "https://github.com/wywa-dev/wywa";

/** The quiet link from a link page to `/`, the product's front page, for someone who was sent a year and wonders what made it.
 * Its accessible name adds the brand (page.mjs), so the link still says where it goes when read out of context. */
export const HOME_LINK = "What is this?";

/** The SPEC's smarter-mode promise, quoted word for word by README.md and the terminal. */
export const SMARTER_MODE_PROMISE =
  "With the smarter mode on, your own claude or codex reads a summary of your numbers and a sample of your messages. Each message and session dossier goes only to the service your agent is set up to use now, and never to a proxy or a service you haven't set up. Where wywa can't verify that service, it sends your agent no messages and no dossier.";

export const ARCHETYPE_NAMES = Object.fromEntries(Object.entries(ARCHETYPES).map(([id, a]) => [id, a.name]));

export const NUMBER_LABELS = {
  prompts: "prompts they sent",
  agentHours: "hours their agents worked",
  aloneHours: "hours their agents worked without them",
  agentMinutes: "their agents worked",
  aloneMinutes: "their agents worked without them",
  overnightHours: "hours their agents worked overnight, alone",
  peakParallel: "agents at once, at their peak",
  sessions: "sessions",
  agentStartedSessions: "whole sessions agents started",
  subagentSessions: "subagents their agents started",
  deepestDelegation: "agents deep, their longest chain of delegation",
  longestRunMinutes: "minutes, the longest an agent ran in one go",
  interruptions: "times they stopped an agent",
  voices: "of what their agents read came from other agents",
  commitsByAgents: "commits made by their agents",
  pullRequestsOpened: "pull requests their agents opened",
  testRuns: "test runs by their agents",
};

/** The file names the "Exactly what was uploaded" list gives each slot. */
export const UPLOADED_NAMES = {
  clip: "while-you-were-away.mp4",
  still: "while-you-were-away-first-frame.jpg",
  wide: "while-you-were-away-wide.png",
  story: "while-you-were-away-story.png",
  feed: "while-you-were-away-feed.png",
};

export const SLOT_CAPTIONS = {
  wide: "1200 × 675, for posts and links",
  story: "1080 × 1920, for stories",
  feed: "1080 × 1350, for feeds",
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const shortDate = (iso) => {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};

export const fmt = (n) => n.toLocaleString("en-US");

/** Labels whose first word is a count noun, in the singular, for a value of 1. */
const ONE = {
  prompts: "prompt they sent",
  agentHours: "hour their agents worked",
  aloneHours: "hour their agents worked without them",
  agentStartedSessions: "whole session agents started",
  longestRunMinutes: "minute, the longest an agent ran in one go",
};

/** Agent time as the story and the cards write it: minutes under an hour, whole hours above. */
const time = (min) => {
  if (min > 0 && min < 60) return { value: fmt(min), unit: min === 1 ? "minute" : "minutes" };
  const h = Math.round(min / 60);
  return { value: fmt(h), unit: h === 1 ? "hour" : "hours" };
};

/** The value and label for one numbers key, or the voices range. */
export function stat(share, key) {
  const n = share.numbers;
  if (key === "voicesLowPct" || key === "voicesHighPct" || key === "voices") {
    const value = n.voicesLowPct === n.voicesHighPct ? `${n.voicesLowPct}%` : `${n.voicesLowPct}–${n.voicesHighPct}%`;
    return { key: "voices", value, label: NUMBER_LABELS.voices };
  }
  if (key === "agentMinutes" || key === "aloneMinutes") {
    const t = time(n[key]);
    return { key, value: t.value, label: `${t.unit} ${NUMBER_LABELS[key]}` };
  }
  return { key, value: fmt(n[key]), label: n[key] === 1 && ONE[key] ? ONE[key] : NUMBER_LABELS[key] };
}
