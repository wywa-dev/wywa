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

export function parseDate(s: string): YMD {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) return { y: 1970, m: 1, d: 1 };
  return { y: +m[1], m: +m[2], d: +m[3] };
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
  const m = /T(\d{2}):(\d{2})/.exec(at);
  return m ? { h: +m[1], m: +m[2] } : { h: 0, m: 0 };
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
