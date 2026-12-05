// The only data a link may carry besides its five files. Every field is a number,
// a date or an id from a fixed list; there is no free text, so nothing the person
// typed, named or opened can ride along.

import { headlineOf } from "./lead.mjs";
import { postHeadlineKeys } from "./post.mjs";

export { headlineOf };

export const SHARE_VERSION = 1;
export const MAX_SHARE_BYTES = 1024;

export const ARCHETYPE_IDS = [
  "foreman",
  "night-shift",
  "free-rein",
  "hawk",
  "delegator",
  "marathoner",
  "sprinter",
  "polyglot",
  "open-sky",
];

export const NUMBER_FIELDS = {
  prompts: 1e8,
  agentHours: 1e6,
  aloneHours: 1e6,
  agentMinutes: 6e7,
  aloneMinutes: 6e7,
  overnightHours: 1e6,
  peakParallel: 1e5,
  sessions: 1e8,
  agentStartedSessions: 1e8,
  subagentSessions: 1e8,
  deepestDelegation: 1e4,
  longestRunMinutes: 1e6,
  interruptions: 1e8,
  voicesLowPct: 100,
  voicesHighPct: 100,
  commitsByAgents: 1e8,
  pullRequestsOpened: 1e8,
  testRuns: 1e8,
};

const TOP_FIELDS = ["v", "year", "archetype", "headline", "numbers", "agentWorkFrom"];

const PERSONAL_NAMES = new Set([
  "label",
  "labels",
  "projectLabel",
  "projects",
  "project",
  "name",
  "path",
  "cwd",
  "prompt",
  "text",
  "title",
  "evidence",
  "toolKinds",
  "tools",
]);

export const FILE_SLOTS = {
  clip: { type: "video/mp4", ext: "mp4", maxBytes: 19_000_000, sizes: [[1080, 1350], [1008, 1792]] },
  still: { type: "image/jpeg", ext: "jpg", maxBytes: 500_000, sizes: [[1080, 1350], [1008, 1792]] },
  wide: { type: "image/png", ext: "png", maxBytes: 5 * 1024 * 1024, width: 1200, height: 675 },
  story: { type: "image/png", ext: "png", maxBytes: 5 * 1024 * 1024, width: 1080, height: 1920 },
  feed: { type: "image/png", ext: "png", maxBytes: 5 * 1024 * 1024, width: 1080, height: 1350 },
};

export const slotsFor = (kind = "full") => kind === "full" ? linkSlots : kind === "card" ? cardSlots : null;
const linkSlots = Object.keys(FILE_SLOTS);
const cardSlots = ["wide"];

export const CLIP_SECONDS = { min: 10, max: 16 };

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

function isLocalDate(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function fieldError(path, key) {
  return PERSONAL_NAMES.has(key)
    ? `${path}${key} is a PERSONAL field and can never be uploaded`
    : `${path}${key} is not a SAFE field`;
}

/**
 * Checks a share document against the allow-list. Returns the canonical copy
 * (fixed key order, nothing else) or the list of reasons it was refused.
 */
export function validateShare(input, kind) {
  const errors = [];
  if (!isPlainObject(input)) return { ok: false, errors: ["the share document must be a JSON object"] };

  for (const k of Object.keys(input)) if (!TOP_FIELDS.includes(k)) errors.push(fieldError("", k));

  if (input.v !== SHARE_VERSION) errors.push(`v must be ${SHARE_VERSION}`);
  if (!Number.isInteger(input.year) || input.year < 2024 || input.year > 2100) errors.push("year must be a whole year");
  if (!ARCHETYPE_IDS.includes(input.archetype)) errors.push("archetype must be one of " + ARCHETYPE_IDS.join(", "));

  const numbers = {};
  if (!isPlainObject(input.numbers)) {
    errors.push("numbers must be an object");
  } else {
    for (const k of Object.keys(input.numbers)) {
      if (!own(NUMBER_FIELDS, k)) {
        errors.push(fieldError("numbers.", k));
        continue;
      }
      const v = input.numbers[k];
      if (!Number.isInteger(v) || v < 0 || v > NUMBER_FIELDS[k]) errors.push(`numbers.${k} must be a whole number from 0 to ${NUMBER_FIELDS[k]}`);
      else numbers[k] = v;
    }
    if (own(numbers, "voicesLowPct") !== own(numbers, "voicesHighPct")) errors.push("voicesLowPct and voicesHighPct come together");
    else if (own(numbers, "voicesLowPct") && numbers.voicesLowPct > numbers.voicesHighPct) errors.push("voicesLowPct must not exceed voicesHighPct");
  }

  const h = input.headline;
  if (!Array.isArray(h) || h.length < 1 || h.length > 2 || h[0] === h[1] || !h.every((k) => typeof k === "string" && own(numbers, k) && k !== "voicesLowPct" && k !== "voicesHighPct")) {
    errors.push("headline must name one or two different numbers that are present");
  }

  if (own(input, "agentWorkFrom")) {
    if (!isLocalDate(input.agentWorkFrom)) errors.push("agentWorkFrom must be a YYYY-MM-DD date");
    else if (Number(input.agentWorkFrom.slice(0, 4)) > input.year) errors.push("agentWorkFrom must not be after the year shown");
  }

  if (kind === "card" && !errors.length) {
    const postKeys = postHeadlineKeys(h);
    if (postKeys.length !== h.length || !h.every((k, i) => k === postKeys[i]) ||
        Object.keys(numbers).length !== h.length || own(input, "agentWorkFrom")) {
      errors.push("a card post accepts only the numbers in its headline");
    }
  }
  if (errors.length) return { ok: false, errors };

  const share = { v: SHARE_VERSION, year: input.year, archetype: input.archetype, headline: [...h], numbers: {} };
  for (const k of Object.keys(NUMBER_FIELDS)) if (own(numbers, k)) share.numbers[k] = numbers[k];
  if (own(input, "agentWorkFrom")) share.agentWorkFrom = input.agentWorkFrom;
  if (new TextEncoder().encode(JSON.stringify(share)).length > MAX_SHARE_BYTES) return { ok: false, errors: [`the share document is over ${MAX_SHARE_BYTES} bytes`] };
  return { ok: true, share };
}

const hours = (min) => Math.round((min ?? 0) / 60);
const count = (v) => (Number.isFinite(v) && v > 0 ? v : 0);

/**
 * Builds the share document from a v1 recap. Only the numbers the link page
 * shows are included: the headline numbers, prompts and agent time.
 */
export function shareFromRecap(recap, opts = {}) {
  const minutes = count(recap.agentWork?.minutes);
  const all = {
    prompts: recap.totals?.prompts,
    agentHours: hours(recap.agentWork?.minutes),
    aloneHours: hours(recap.agentWork?.minutesAlone),
    agentMinutes: minutes,
    aloneMinutes: Math.min(minutes, count(recap.agentWork?.minutesAlone)),
    overnightHours: hours(recap.agentWork?.minutesAloneOvernight),
    peakParallel: recap.fleet?.peakParallel?.sessions,
    sessions: recap.totals?.sessions,
    agentStartedSessions: recap.totals?.agentStartedSessions,
    subagentSessions: recap.totals?.subagentSessions,
    deepestDelegation: recap.fleet?.deepestDelegation,
    longestRunMinutes: recap.agentWork?.longestRun?.minutes,
    interruptions: recap.trust?.interruptions?.count,
    commitsByAgents: recap.shipping?.commitsByAgents,
    pullRequestsOpened: recap.shipping?.pullRequestsOpened,
    testRuns: recap.shipping?.testRuns,
  };
  const v = recap.voices;
  const voiced = v ? v.person + v.agent + v.uncertain : 0;
  if (voiced > 0) {
    all.voicesLowPct = Math.floor((v.agent / voiced) * 100);
    all.voicesHighPct = Math.ceil(((v.agent + v.uncertain) / voiced) * 100);
  }

  const card = opts.kind === "card";
  const lead = opts.headline ?? headlineOf(recap);
  const headline = card ? postHeadlineKeys(lead) : lead;
  const keys = new Set(card ? headline : [...headline, "prompts", ...(minutes > 0 ? ["agentMinutes"] : []), ...(opts.extra ?? [])]);
  if (keys.has("voicesLowPct") || keys.has("voicesHighPct")) keys.add("voicesLowPct").add("voicesHighPct");

  const numbers = {};
  for (const k of Object.keys(NUMBER_FIELDS)) {
    if (keys.has(k) && Number.isFinite(all[k])) numbers[k] = Math.max(0, Math.round(all[k]));
  }
  const share = {
    v: SHARE_VERSION,
    year: Number(String(recap.period?.to ?? "").slice(0, 4)),
    archetype: recap.archetype?.id,
    headline,
    numbers,
  };
  if (!card && recap.coverage?.partial && recap.coverage.agentWorkFrom) share.agentWorkFrom = recap.coverage.agentWorkFrom;
  return share;
}
