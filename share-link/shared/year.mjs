// "How your year changed" (docs/SPEC.md): the months it shows, their agent hours for every hour the person was there,
// the 1.5x words and the model generations it marks. The story's scene, its claim checker and the score read this one
// rule; render-native's then-and-now card follows it in Rust (then_now::year_of), and
// render-native/scripts/then-now-agree.ts holds the two together.
// Plain JavaScript with no imports, so the story's bundle, the score and node all load it.

export const YEAR_RULE = { minActiveDays: 5, minPresentMinutes: 20 * 60, currentFromDay: 21, minMonths: 3, change: 1.5, maxMarks: 6 };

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
  const tenth = Math.round(r * 10) / 10;
  return tenth < 100 ? tenth.toFixed(1) : String(Math.round(r));
}

/** A run in hours, one decimal: "14.6 h". */
export function runText(minutes) {
  return `${(Math.round((minutes / 60) * 10) / 10).toFixed(1)} h`;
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
  const byKey = new Map(rows.filter((x) => x && MONTH.test(x.month) && x.all).map((x) => [x.month, x.all]));
  const qualifies = (key) => {
    const r = byKey.get(key);
    const ended = key < current || (key === current && Number(end[3]) >= YEAR_RULE.currentFromDay);
    return !!r && ended && num(r.activeDays) >= YEAR_RULE.minActiveDays && num(r.presentMinutes) >= YEAR_RULE.minPresentMinutes;
  };
  const keys = [...byKey.keys()].filter(qualifies).sort();
  if (keys.length < YEAR_RULE.minMonths) return null;

  const months = [];
  const [a, b] = [MONTH.exec(keys[0]), keys[keys.length - 1]];
  for (let y = +a[1], m = +a[2] - 1; `${y}-${pad(m + 1)}` <= b; m === 11 ? (y++, (m = 0)) : m++) {
    const key = `${y}-${pad(m + 1)}`;
    const r = byKey.get(key);
    const q = qualifies(key);
    months.push({ key, y, m, days: daysIn(y, m), qualifies: q, ratio: q ? num(r.agentMinutes) / num(r.presentMinutes) : null, longestRunMinutes: q ? num(r.longestRunMinutes) : 0, maxParallel: q ? num(r.maxParallel) : 0 });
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
  return { months, first, last, trend: trendOf(first.ratio, last.ratio), generations };
}
