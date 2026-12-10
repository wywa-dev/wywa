import { leadValues } from "../../share-link/shared/lead.mjs";
import type { Data } from "./data";
import type { Figure, Fleet } from "./fleet";
import * as F from "./format";
import type { SampledCorrections, SampledVoices } from "./insights";
import type { Synthesis } from "../../share-link/shared/synthesis.mjs";
import { LOOK } from "./palette";
import { clamp } from "./util";
import { yearOf } from "./year";

export const W = 1080;
export const H = 1920;

/** The stage's two shapes: portrait 1080 × 1920 on phones and in the vertical share files, wide 1920 × 1080 in wide windows. */
export type Shape = "portrait" | "wide";
export const FRAMES: Record<Shape, [number, number]> = { portrait: [W, H], wide: [1920, 1080] };
/**
 * The wide stage (screens session, D1): the headline number and its sentence in a column on the left, set `k` times
 * larger, and each scene's figure right of centre around FIG, fitted to the stage.
 */
export const COL = { x: 140, w: 700, k: 1.12 };
export const FIG = { cx: 1380, cy: 556 };
/** Where the card scene draws `npx wywa`, so the page's copy button sits over it: its centre, or with `left` its left edge. */
export const CHIP: Record<Shape, { x: number; y: number; size: number; left: boolean }> = { portrait: { x: 540, y: 1462, size: 72, left: false }, wide: { x: COL.x, y: 860, size: 72, left: true } };

export interface Buf {
  x: Float32Array;
  y: Float32Array;
  s: Float32Array;
  a: Float32Array;
  r: Float32Array;
  g: Float32Array;
  b: Float32Array;
}

export function makeBuf(n: number): Buf {
  return { x: new Float32Array(n), y: new Float32Array(n), s: new Float32Array(n), a: new Float32Array(n), r: new Float32Array(n), g: new Float32Array(n), b: new Float32Array(n) };
}

export interface Env {
  ctx: CanvasRenderingContext2D;
  hide: boolean;
  rm: boolean;
  /** The scene's note, given only to the scene's last beat: the rules' own, or the smarter mode's in its place. */
  note?: string | null;
  /** The agent's tagline, in place of the archetype's, on the name beat. */
  tagline?: string | null;
  /** The smarter mode's sampled range for the fleet's Two voices line, in place of the rules' range. */
  voices?: SampledVoices | null;
  /** The smarter mode's sampled correction range, for Trust. */
  corrections?: SampledCorrections | null;
  /** The fact-pack keys stated by this line, collected for the settled narration. */
  stateFacts?: (...keys: string[]) => void;
}

export interface Light {
  exposure: number;
  bloom: number;
}

export interface Beat {
  textFadeMs?: number;
  /**
   * What this beat knows that its frame no longer says: the lines that left the frame for Read as text (docs/SPEC.md,
   * The story), said there after the beat's own words. Personal text goes when `hide` is on.
   */
  more?(o: Pick<Env, "hide" | "corrections" | "voices" | "stateFacts">): string[];
  fill(t: number, o: Buf, rm: boolean): void;
  text(env: Env, t: number, fade: number): void;
  light?(t: number, rm: boolean): Light;
}

export const SOURCE_NAMES: Record<string, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  pi: "Pi",
  "oh-my-pi": "Oh My Pi",
  t3: "T3 Code",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  cursor: "Cursor",
  "gemini-cli": "Gemini CLI",
};

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0);

export const CARD_MARK = { cx: 540, cy: 540, size: 440 };
/** Honesty lines (coverage, estimates, how a count was made) and axis labels: sizes and alphas they never go under. */
export const NOTE = { size: 30, alpha: 0.78 };
export const AXIS = { size: 26, alpha: 0.62 };

/** How much larger and brighter every point is drawn when a recap has few, so a light year still lights the frame (look `points.sparse`). */
export function sparseBoost(nData: number): { size: number; alpha: number } {
  const s = clamp(Math.sqrt(LOOK.points.sparse.reference / Math.max(1, nData)), 1, LOOK.points.sparse.maxBoost);
  return { size: Math.pow(s, LOOK.points.sparse.sizePower), alpha: Math.pow(s, LOOK.points.sparse.alphaPower) };
}

/** Hours, or minutes under an hour, as a number and its unit. */
export function hoursOf(min: number): { v: string; unit: string } {
  if (min > 0 && min < 60) return { v: F.int(min), unit: min === 1 ? "minute" : "minutes" };
  const h = Math.round(min / 60);
  return { v: F.int(h), unit: h === 1 ? "hour" : "hours" };
}

export interface Context {
  d: Data;
  fleet: Fleet;
  fig: Figure;
  /** The year's thread and what follows from it: each scene's note, the run Scene 3 shows, the portrait and habits. */
  syn: Synthesis;
}

/** The one or two numbers the card carries, the ones every share surface leads with (share-link/shared/lead.mjs). */
/** Each with render-native's words for it (card.rs `stats`), one line each, so the page's card and the native cards say the same. */
export function cardNumbers(c: Context): { key: string; v: string; label: string }[] {
  return leadValues(c.d.recap).map(({ key, value }) => {
    if (key === "peakParallel") return { key, v: F.int(value), label: "agents at once" };
    if (key === "prompts") return { key, v: F.int(value), label: value === 1 ? "prompt you sent" : "prompts you sent" };
    const h = hoursOf(value);
    return { key, v: h.v, label: key === "aloneMinutes" ? `${h.unit} without you` : `${h.unit} your agents worked` };
  });
}

/** "while you were away · 2026" (plus " · N machines" when multiple machines were merged). */
export function brandAndYear(recap: { period?: { to?: string }; engine?: { machines?: number } }): string {
  const year = String(recap.period?.to ?? "").slice(0, 4);
  const base = /^\d{4}$/.test(year) ? `${LOOK.brand.name} · ${year}` : LOOK.brand.name;
  const machines = recap.engine?.machines;
  return typeof machines === "number" && Number.isInteger(machines) && machines > 1 ? `${base} · ${machines} machines` : base;
}

/** Which beats a recap has: light users and missing records skip the beats that would have nothing true to say. */
export function beatIncluded(id: "run" | "lanes" | "moons" | "year" | "projects" | "ship", c: Context): boolean {
  const R = c.d.recap;
  const noWork = c.d.coverage.none;
  switch (id) {
    case "run":
      return !noWork && num(R.agentWork?.longestRun?.minutes) > 0;
    case "year":
      return !noWork && yearOf(R) !== null;
    case "lanes":
      return c.fleet.sessions.length > 0;
    case "moons":
      return c.fleet.moons > 0;
    case "ship":
      return !noWork && [R.shipping?.commitsByAgents, R.shipping?.pullRequestsOpened, R.shipping?.testRuns, R.shipping?.filesEdited].filter((v) => num(v) > 0).length >= 2;
    case "projects":
      return Array.isArray(R.projects) && R.projects.length > 0;
  }
}

/** The most sessions the engine draws for the busiest day (engine/src/analysis.rs, FLEET_MAX). */
export const FLEET_MAX = 500;

/** Whether the sessions drawn are fewer than the day had: the engine's count says so, or, without one, the cap was reached. */
export function capped(drawn: number, total: number | null): boolean {
  return total === null ? drawn >= FLEET_MAX : total > drawn;
}

/**
 * The lanes' key: which colour is which, in words alone (docs/SPEC.md, Scenes): "you started", "agents started" and
 * "started by scripts", scripted runs never folded into yours. The counts are said in Read as text, and sessions whose
 * start the records can't tell keep their own colour but no word on the frame.
 */
export function lanesLegend(drawn: { you: number; agents: number; scripts?: number; unclear: number }): { key: "you" | "agents" | "scripts"; s: string }[] {
  const words = { you: "you started", agents: "agents started", scripts: "started by scripts" };
  return (["you", "agents", "scripts"] as const).filter((k) => (drawn[k] ?? 0) > 0).map((key) => ({ key, s: words[key] }));
}

/**
 * What the constellation was drawn from, when it was drawn from the fleet: the day by its date, never as "your busiest
 * day" (it is the day of the most at once, not of the most prompts) and never as a count (the mark takes a few of its
 * sessions). "Which agent started which" only when the mark has a link to draw.
 */
export function markFromLine(date: string | null, linked: boolean): string {
  const day = date ? `your sessions on ${date}` : "your sessions on the day the most ran at once";
  return linked ? `Drawn from ${day}, and which agent started which.` : `Drawn from ${day}.`;
}

/**
 * The year's agent hours added up, beside the hours any agent was working, in the units `hoursOf` shows (hours from an
 * hour of wall time, minutes below it): only when the added-up number as shown is the larger, so agents overlapped. A
 * year total, said in Read as text, never under the peak day.
 */
export function agentHoursLine(summed: number, wall: number, when = periodWords(null)): string | null {
  if (!(wall > 0) || !(summed > 0)) return null;
  const [unit, per] = wall >= 60 ? ["hour", 60] : ["minute", 1];
  const [a, b] = [Math.round(summed / per), Math.round(wall / per)];
  if (!(a > b)) return null;
  return `${when.lead}, added up, your agents worked ${F.int(a)} ${F.plural(a, unit, `${unit}s`)} in the ${F.int(b)} ${F.plural(b, unit, `${unit}s`)} any of them was working.`;
}

/**
 * How the recap's totals name their period: "this year" when it lies within one calendar year, otherwise from the
 * month it starts ("since Mar 2025"), so a total over 21 months is never called the year's.
 */
export function periodWords(period: { from?: unknown; to?: unknown } | null | undefined): { lead: string; tail: string } {
  const from = F.validDate(period?.from) ? F.parseDate(period!.from as string) : null;
  const to = F.validDate(period?.to) ? F.parseDate(period!.to as string) : null;
  if (!from || !to || from.y === to.y) return { lead: "This year", tail: "this year" };
  const since = `since ${F.monthName(from.m - 1).slice(0, 3)} ${from.y}`;
  return { lead: `S${since.slice(1)}`, tail: since };
}

/**
 * The rules' Two voices range in whole percents, from agent / all to (agent + uncertain) / all; null when its upper end,
 * before rounding, is under 5% (docs/SPEC.md, Light users), so 4.5% never rounds into a line.
 */
export function rulesVoices(v: { person?: number; agent?: number; uncertain?: number } | undefined): [number, number] | null {
  const [person, agent, uncertain] = [num(v?.person), num(v?.agent), num(v?.uncertain)];
  const all = person + agent + uncertain;
  if (!all || (agent + uncertain) / all < 0.05) return null;
  return [Math.round((agent / all) * 100), Math.round(((agent + uncertain) / all) * 100)];
}

/**
 * Two voices as one line: the share of the instructions agents got that other agents wrote, as the range itself, or
 * when the range is under 3 points wide, as one rounded share ("about 72%"). Null when the range's upper end is under
 * 5% (docs/SPEC.md, Light users).
 */
export function voicesLine(lo: number, hi: number, onThisMachine = false): string | null {
  if (!(hi >= 5)) return null;
  const share = hi - lo < 3 ? `about ${Math.round((lo + hi) / 2)}%` : `${lo}–${hi}%`;
  return `Other agents wrote ${share} of the instructions your agents got${onThisMachine ? " on this machine" : ""}.`;
}

/** A tool whose records start late or are gone; on merged recaps, how many machines have its sessions and how many only its prompts. */
export type CoverLost = {
  id: string;
  from: string | null;
  /** False when the tool's records start on time and are noted only because some machine has none of them. */
  late?: boolean;
  withRecords?: number;
  withoutRecords?: number;
};

/**
 * The line that names what each tool lost: all its records, or those before the day its session records start; null when
 * no tool lost any.
 */
export function recordsGoneLine(lost: CoverLost[]): string | null {
  const and = (xs: string[]) => (xs.length === 1 ? xs[0] : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
  const known = lost.filter((x) => Object.hasOwn(SOURCE_NAMES, x.id));
  const name = (id: string) => `${SOURCE_NAMES[id]}'s`;
  const all = known.filter((x) => !x.from).map((x) => name(x.id));
  const dated = known.filter((x) => F.validDate(x.from) && x.late !== false).map((x, k) => `${name(x.id)}${k ? "" : " records"} before ${F.shortDate(x.from!)}`);
  const out = [all.length ? `${and(all)} records are gone.` : "", dated.length ? `${and(dated)} are gone.` : ""].filter(Boolean).join(" ");
  return out || null;
}

export function coverNamesTool(lost: CoverLost[]): boolean {
  return lost.some((x) => Object.hasOwn(SOURCE_NAMES, x.id) && (!x.from || F.validDate(x.from)));
}

/**
 * The sky's one note: the start of agent work and, after it, each tool whose records start later, or are gone, as one
 * sentence: "Agent work since 8 Oct, Claude Code's since 23 Oct." Only sources the story can name, and only real
 * dates. Null when there is nothing to note.
 *
 * On a merged recap a tool's date reads "on all machines since" only when more than one machine has its sessions and
 * none has its prompts without them; a machine with prompts but no sessions is named as a count instead
 * ("Claude Code's since 28 Aug, its records gone on one machine").
 */
export function coverNote(label: string, lost: CoverLost[], multiMachine = false): string | null {
  const known = lost.filter((x) => Object.hasOwn(SOURCE_NAMES, x.id));
  const since = (x: CoverLost) => {
    const without = multiMachine ? (x.withoutRecords ?? 0) : 0;
    const date = F.shortDate(x.from!);
    if (without > 0) return `${SOURCE_NAMES[x.id]}'s since ${date}, its records gone on ${without === 1 ? "one machine" : `${without} machines`}`;
    return multiMachine && (x.withRecords ?? 0) > 1 ? `${SOURCE_NAMES[x.id]}'s on all machines since ${date}` : `${SOURCE_NAMES[x.id]}'s since ${date}`;
  };
  const parts = [
    label,
    ...known.filter((x) => F.validDate(x.from)).map(since),
    ...known.filter((x) => !x.from).map((x) => `${SOURCE_NAMES[x.id]}'s records are gone`),
  ].filter(Boolean);
  if (!parts.length) return null;
  const s = parts.join(", ");
  return `${s[0].toUpperCase()}${s.slice(1)}.`;
}

/**
 * A scene's coverage note when only part of the period has agent records: its own words for the range ("agent work
 * since 8 Oct", "time alone since 8 Oct") and each tool's later start, as one sentence (`coverNote`). Null otherwise.
 */
export function coverOf(cov: { partial: boolean; none: boolean; label: string; lost: CoverLost[]; multiMachine?: boolean }, label = cov.label): string | null {
  return cov.partial && !cov.none ? coverNote(label, cov.lost, cov.multiMachine) : null;
}

/**
 * The year scene's note: its coverage note, with one short clause for the tools whose early records are missing from
 * the months it compares (`YearWindow.expiredSources`, engine: share-link/shared/year.mjs), named as the story names them.
 * "Agent work since 8 Oct; early Claude Code records are missing." Null when there is nothing to note.
 */
export function yearNote(cover: string | null, expired: unknown): string | null {
  const ids = Array.isArray(expired) ? expired.filter((x): x is string => typeof x === "string" && Object.hasOwn(SOURCE_NAMES, x)) : [];
  const names = [...new Set(ids.map((x) => SOURCE_NAMES[x]))];
  if (!names.length) return cover;
  const and = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  const clause = `early ${and} records are missing`;
  return cover ? `${cover.replace(/\.$/, "")}; ${clause}.` : `${clause[0].toUpperCase()}${clause.slice(1)}.`;
}
