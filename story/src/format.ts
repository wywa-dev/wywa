const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve"];

export function int(n: number): string {
  const s = String(Math.round(Math.abs(n)));
  const out = s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return n < 0 ? "-" + out : out;
}

export function word(n: number): string {
  return n >= 0 && n < WORDS.length ? WORDS[n] : int(n);
}

export function lowerWord(n: number): string {
  return n >= 0 && n < WORDS.length ? WORDS[n].toLowerCase() : int(n);
}

export function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

export function pct(rate: number): string {
  return `${Math.round(rate * 100)}%`;
}

export function compact(n: number): { value: string; unit: string } {
  const abs = Math.abs(n);
  const fmt = (v: number) => (v >= 100 ? String(Math.round(v)) : v.toFixed(1).replace(/\.0$/, ""));
  if (abs >= 1e12) return { value: fmt(n / 1e12), unit: "trillion" };
  if (abs >= 1e9) return { value: fmt(n / 1e9), unit: "billion" };
  if (abs >= 1e6) return { value: fmt(n / 1e6), unit: "million" };
  return { value: int(n), unit: "" };
}

export function shortCompact(n: number): string {
  const c = compact(n);
  const u = c.unit === "trillion" ? "T" : c.unit === "billion" ? "B" : c.unit === "million" ? "M" : "";
  return c.value + u;
}

export interface YMD {
  y: number;
  m: number;
  d: number;
}

export function daysInMonth(y: number, m: number): number {
  if (m === 2) return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28;
  if (m === 4 || m === 6 || m === 9 || m === 11) return 30;
  return m >= 1 && m <= 12 ? 31 : 0;
}

/** True when `s` starts with a real Gregorian calendar YYYY-MM-DD (rejects e.g. 2026-02-31, 2026-99-99, trailing garbage). */
export function validDate(s: unknown): s is string {
  if (typeof s !== "string") return false;
  if (s.length > 10 && s[10] !== "T") return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) return false;
  const y = +m[1];
  const mo = +m[2];
  const d = +m[3];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo);
}

/**
 * Strict whole-timestamp validator: real calendar YYYY-MM-DD, 'T', HH:MM (00:00..23:59), optional :SS(.frac) (00..59),
 * and optional timezone suffix (Z/z or ±HH:MM within 00..23 / 00..59). Rejects e.g. 15:15:99+99:99.
 */
export function validClock(at: unknown): { h: number; m: number } | null {
  if (!validDate(at)) return null;
  const m = /^\d{4}-\d{2}-\d{2}T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|z|([+-])(\d{2}):(\d{2}))?$/.exec(at);
  if (!m) return null;
  const h = +m[1];
  const min = +m[2];
  if (h < 0 || h >= 24 || min < 0 || min >= 60) return null;
  if (m[3] !== undefined && +m[3] >= 60) return null;
  if (m[7] !== undefined && (+m[7] >= 24 || +m[8] >= 60)) return null;
  return { h, m: min };
}

export function parseDate(s: string): YMD {
  if (!validDate(s)) return { y: 1970, m: 1, d: 1 };
  return { y: +s.slice(0, 4), m: +s.slice(5, 7), d: +s.slice(8, 10) };
}

export function dayNumber(s: string): number {
  const { y, m, d } = parseDate(s);
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
}

export function dateFromDayNumber(n: number): string {
  const dt = new Date(n * 86400000);
  const p = (v: number) => String(v).padStart(2, "0");
  return `${dt.getUTCFullYear()}-${p(dt.getUTCMonth() + 1)}-${p(dt.getUTCDate())}`;
}

export function longDate(s: string): string {
  const { m, d } = parseDate(s);
  return `${d} ${MONTHS[m - 1]}`;
}

export function shortDate(s: string): string {
  const { m, d } = parseDate(s);
  return `${d} ${MONTHS[m - 1].slice(0, 3)}`;
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** Monday is 0. */
export function weekdayName(i: number): string {
  return WEEKDAYS[((i % 7) + 7) % 7];
}

export function monthInitial(i: number): string {
  return MONTHS[i][0];
}

export function monthName(i: number): string {
  return MONTHS[i];
}

/** Local wall-clock time as logged, without converting zones. */
export function clockOf(at: string): { h: number; m: number } {
  return validClock(at) ?? { h: 0, m: 0 };
}

export function hhmm(h: number, m: number): string {
  const p = (v: number) => String(v).padStart(2, "0");
  return `${p(((h % 24) + 24) % 24)}:${p(m)}`;
}

export function ampm(h: number, m: number): string {
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh}:${String(m).padStart(2, "0")} ${h < 12 ? "a.m." : "p.m."}`;
}

/** Never "0 min": the story draws a duration only for time that ran, so anything under a minute says so. */
export function duration(minutes: number): string {
  if (minutes < 1) return "under a minute";
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} h`;
  return `${h} h ${String(m).padStart(2, "0")} min`;
}

export function periodLabel(from: string, to: string): string {
  const a = parseDate(from);
  const b = parseDate(to);
  if (a.y === b.y) return `${longDate(from)} to ${longDate(to)} ${b.y}`;
  return `${longDate(from)} ${a.y} to ${longDate(to)} ${b.y}`;
}
