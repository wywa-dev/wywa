// "How your year changed" (docs/SPEC.md): the months it shows, their agent hours for every hour the person was there,
// the 1.5x words and the model generations it marks. The story's scene, its claim checker and the score read this one
// rule; render-native's then-and-now card follows it in Rust (then_now::year_of), and
// render-native/scripts/then-now-agree.ts holds the two together.
// Plain JavaScript with no imports, so the story's bundle, the score and node all load it.

export const YEAR_RULE = { minActiveDays: 5, minPresentMinutes: 20 * 60, steadyActiveDays: 20, steadyPresentMinutes: 8 * 60, currentFromDay: 21, minMonths: 3, change: 1.5, maxMarks: 6 };

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0);
const pad = (v) => String(v).padStart(2, "0");
const daysIn = (y, m0) => new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})/;
const FAMILY_DISPLAY = { claude: "Claude", gpt: "GPT", gemini: "Gemini" };
const VERSION = /^(?:[0-9]|[1-9][0-9])(?:\.(?:[0-9]|[1-9][0-9]))?$/;

/** A local YYYY-MM-DD at the start of a string, with a real calendar month and day, or null. */
function dayOf(s) {
  if (typeof s !== "string" || (s.length > 10 && s[10] !== "T")) return null;
  const m = DATE.exec(s);
  return m && +m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && +m[3] <= daysIn(+m[1], +m[2] - 1) ? m : null;
}

/** Derives a generation label solely from fixed provider names and numeric versions (matching engine/src/model.rs). */
function generationLabel(g) {
  const family = typeof g?.family === "string" ? g.family : "";
  const version = typeof g?.version === "string" ? g.version : "";
  if (!Object.hasOwn(FAMILY_DISPLAY, family)) return null;
  const okVersion = (family === "gpt" && version === "4o") || VERSION.test(version);
  return okVersion ? `${FAMILY_DISPLAY[family]} ${version}` : null;
}

/** "grew" when the last is at least 1.5 times the first, "eased" when the first is at least 1.5 times the last. */
export function trendOf(first, last) {
  if (first === last) return "steady";
  if (last >= first * YEAR_RULE.change) return "grew";
  if (first >= last * YEAR_RULE.change) return "eased";
  return "steady";
}

/** A ratio as every surface draws it: one decimal under 100, whole above. */
export function ratioText(r) {
  const v = typeof r === "number" && Number.isFinite(r) && r > 0 ? r : 0;
  const tenth = Math.round(v * 10) / 10;
  return tenth < 100 ? (tenth === 0 ? 0 : tenth).toFixed(1) : String(Math.round(v));
}

/** A run in hours, one decimal: "14.6 h". */
export function runText(minutes) {
  const m = typeof minutes === "number" && Number.isFinite(minutes) && minutes > 0 ? minutes : 0;
  const h = Math.round((m / 60) * 10) / 10;
  return `${(h === 0 ? 0 : h).toFixed(1)} h`;
}

/**
 * The months shown: from the first with 5 active days and 20 hours present to the last such month that has ended by the
 * day the period ends (that day's own month once it is 21 days in), with every calendar month between. The day is
 * `period.to`, or `generatedAt` when that is not a date. A month listed twice counts as its last row. Each carries its
 * agent minutes over present minutes, unrounded, or null for a month too thin to measure. With them, the trend of the
 * last against the first, and up to 6 model generations first used inside them, the most sessions first, in date order.
 * Null with no agent work or fewer than 3 qualifying months.
 */
export function yearOf(recap) {
  const rows = Array.isArray(recap?.timeline?.months) ? recap.timeline.months : [];
  if (!(num(recap?.agentWork?.minutes) > 0)) return null;
  const end = dayOf(recap?.period?.to) ?? dayOf(recap?.generatedAt);
  if (!end) return null;
  const current = `${end[1]}-${end[2]}`;
  const byKey = new Map(
    rows
      .filter((x) => x && MONTH.test(x.month) && x.all)
      .map((x) => [
        x.month,
        {
          all: x.all,
          comparable: x.comparable && typeof x.comparable === "object" ? x.comparable : null,
          sources: x.sources && typeof x.sources === "object" ? x.sources : null,
        },
      ]),
  );
  const qualifiesRow = (key, r) => {
    const ended = key < current || (key === current && Number(end[3]) >= YEAR_RULE.currentFromDay);
    if (!r || !ended) return false;
    const days = num(r.activeDays);
    const present = num(r.presentMinutes);
    return (days >= YEAR_RULE.minActiveDays && present >= YEAR_RULE.minPresentMinutes)
      || (days >= YEAR_RULE.steadyActiveDays && present >= YEAR_RULE.steadyPresentMinutes);
  };
  const rawKeys = [...byKey.keys()].filter((k) => qualifiesRow(k, byKey.get(k)?.all)).sort();
  if (rawKeys.length < YEAR_RULE.minMonths) return null;

  const rawFirst = rawKeys[0];
  const rawLast = rawKeys[rawKeys.length - 1];
  const sources = Array.isArray(recap?.sources) ? recap.sources.filter((s) => s && typeof s.id === "string" && s.id.length > 0 && s.id !== "t3") : [];
  const expiredSources = sources
    .filter((s) => typeof s.sessionsFrom === "string" && typeof s.promptsFrom === "string" && s.promptsFrom < s.sessionsFrom && s.sessionsFrom.slice(0, 7) > rawFirst && s.sessionsFrom.slice(0, 7) <= rawLast)
    .map((s) => s.id);
  const comparableSources = expiredSources.length
    ? sources
      .filter((s) => !expiredSources.includes(s.id) && num(s.sessions) > 0 && typeof s.sessionsFrom === "string" && s.sessionsFrom.length > 0)
      .map((s) => s.id)
    : undefined;
  if (expiredSources.length && !comparableSources?.length) return null;

  const rowFor = (entry) => {
    if (!entry) return null;
    if (!comparableSources) return entry.all;
    if (entry.comparable) return entry.comparable;
    if (!entry.sources) return { agentMinutes: 0, presentMinutes: 0, activeDays: 0, longestRunMinutes: 0, maxParallel: 0 };
    let agentMinutes = 0;
    let presentMinutes = 0;
    let activeDays = 0;
    let longestRunMinutes = 0;
    let maxParallel = 0;
    for (const id of comparableSources) {
      const s = entry.sources[id];
      if (!s) continue;
      agentMinutes += num(s.agentMinutes);
      presentMinutes += num(s.presentMinutes);
      activeDays += num(s.activeDays);
      longestRunMinutes = Math.max(longestRunMinutes, num(s.longestRunMinutes));
      maxParallel += num(s.maxParallel);
    }
    return {
      agentMinutes,
      presentMinutes: Math.min(num(entry.all.presentMinutes), presentMinutes),
      activeDays: Math.min(num(entry.all.activeDays), activeDays),
      longestRunMinutes: Math.min(num(entry.all.longestRunMinutes), longestRunMinutes),
      maxParallel: Math.min(num(entry.all.maxParallel), maxParallel),
    };
  };

  const keys = comparableSources
    ? [...byKey.keys()].filter((k) => qualifiesRow(k, rowFor(byKey.get(k)))).sort()
    : rawKeys;
  if (keys.length < YEAR_RULE.minMonths) return null;
  if (comparableSources) {
    const totalComparableAgent = keys.reduce((sum, k) => sum + num(rowFor(byKey.get(k))?.agentMinutes), 0);
    if (!(totalComparableAgent > 0)) return null;
  }

  const firstKey = keys[0];
  const lastKey = keys[keys.length - 1];
  const months = [];
  const [a, b] = [MONTH.exec(firstKey), lastKey];
  for (let y = +a[1], m = +a[2] - 1; `${y}-${pad(m + 1)}` <= b; m === 11 ? (y++, (m = 0)) : m++) {
    const key = `${y}-${pad(m + 1)}`;
    const row = rowFor(byKey.get(key));
    const q = qualifiesRow(key, row);
    const present = q ? num(row.presentMinutes) : 0;
    const ratio = q ? (present > 0 ? num(row.agentMinutes) / present : 0) : null;
    months.push({ key, y, m, days: daysIn(y, m), qualifies: q, ratio, longestRunMinutes: q ? num(row.longestRunMinutes) : 0, maxParallel: q ? num(row.maxParallel) : 0 });
  }
  const first = months[0];
  const last = months[months.length - 1];
  const [from, to] = [`${first.key}-01`, `${last.key}-${pad(last.days)}`];
  const generations = (Array.isArray(recap?.timeline?.generations) ? recap.timeline.generations : [])
    .map((g) => {
      if (!g || !(num(g.sessions) > 0)) return null;
      const d = dayOf(g.firstUsed);
      const label = generationLabel(g);
      if (!d || !label) return null;
      return { label, date: `${d[1]}-${d[2]}-${d[3]}`, sessions: num(g.sessions) };
    })
    .filter((g) => g && g.date >= from && g.date <= to)
    .sort((p, q) => q.sessions - p.sessions || p.date.localeCompare(q.date) || p.label.localeCompare(q.label))
    .slice(0, YEAR_RULE.maxMarks)
    .sort((p, q) => p.date.localeCompare(q.date) || p.label.localeCompare(q.label));
  return {
    months,
    first,
    last,
    trend: trendOf(first.ratio, last.ratio),
    generations,
    ...(comparableSources?.length ? { comparableSources, expiredSources } : {}),
  };
}
