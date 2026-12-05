import { leadValues } from "../../share-link/shared/lead.mjs";
import type { Data } from "./data";
import type { Figure, Fleet } from "./fleet";
import * as F from "./format";
import type { SampledCorrections, SampledVoices } from "./insights";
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
  /** The smarter mode's note on this beat's scene, given only to the scene's last beat; null for the rules' lines alone. */
  note?: string | null;
  /** The agent's tagline, in place of the archetype's, on the name beat. */
  tagline?: string | null;
  /** The smarter mode's sampled range for the fleet's Two voices line, in place of the rules' range. */
  voices?: SampledVoices | null;
  /** The smarter mode's sampled correction range, for Trust. */
  corrections?: SampledCorrections | null;
}

export interface Light {
  exposure: number;
  bloom: number;
}

export interface Beat {
  textFadeMs?: number;
  fill(t: number, o: Buf, rm: boolean): void;
  text(env: Env, t: number, fade: number): void;
  light?(t: number, rm: boolean): Light;
}

export const SOURCE_NAMES: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex", pi: "Pi", t3: "T3 Code" };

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

/** "while you were away · 2026": the brand with the year of `period.to`, as render-native's cards (card.rs `brand_and_year`), the link page and the files' names take it; the brand alone when there is no year. */
export function brandAndYear(recap: { period?: { to?: string } }): string {
  const year = String(recap.period?.to ?? "").slice(0, 4);
  return /^\d{4}$/.test(year) ? `${LOOK.brand.name} · ${year}` : LOOK.brand.name;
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
 * The lanes' legend: who started the sessions drawn. Past the cap, the engine's counts for the whole day, whose person
 * count takes in every start it could not tell (schema: `startedByPerson`), so it says so; the unclear swatch stays while
 * unclear lanes are drawn. With no sound count for the whole day, the words alone.
 */
export function lanesLegend(drawn: { you: number; agents: number; unclear: number }, total: number | null, byPerson: unknown, byAgents: unknown): { key: "you" | "agents" | "unclear"; s: string }[] {
  const all = drawn.you + drawn.agents + drawn.unclear;
  const words = { you: "you started", agents: "agents started", unclear: "unclear" };
  const keys = (["you", "agents", "unclear"] as const).filter((k) => drawn[k] > 0);
  if (!capped(all, total)) return keys.map((key) => ({ key, s: `${F.int(drawn[key])} ${words[key]}` }));
  const count = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
  if (total === null || !count(byPerson) || !count(byAgents) || byPerson + byAgents > total) return keys.map((key) => ({ key, s: words[key] }));
  return [
    ...(byPerson > 0 ? [{ key: "you" as const, s: `${F.int(byPerson)} started by you or unclear` }] : []),
    ...(byAgents > 0 ? [{ key: "agents" as const, s: `${F.int(byAgents)} ${words.agents}` }] : []),
    ...(drawn.unclear > 0 ? [{ key: "unclear" as const, s: words.unclear }] : []),
  ];
}

/** The lanes' line: never the cap stated as the day's count; a lone session is just that. */
export function lanesLine(drawn: number, total: number | null): string {
  const each = "each a stream of light.";
  if (capped(drawn, total)) return total === null ? `${F.int(drawn)} of your busiest day's sessions, ${each}` : `${F.int(drawn)} of your ${F.int(total)} sessions on your busiest day, ${each}`;
  return drawn === 1 ? "1 session on your busiest day." : `${F.int(drawn)} sessions on your busiest day, ${each}`;
}

/**
 * The moons' lines, past the cap counting among the sessions drawn, and the agent-started sessions that draw no link
 * said out loud: the agent that started them is not among the day's sessions on record (or, past the cap, not drawn).
 */
export function moonsLines(moons: number, byAgent: number, drawn: number, isCapped: boolean): [string, string, string | null] {
  const one = moons === 1;
  if (moons === byAgent) {
    const first = isCapped ? `of the ${F.int(drawn)} drawn ${one ? "was" : "were"} started by other agents.` : `${F.plural(moons, "session that day was", "sessions that day were")} started by other agents.`;
    return [first, one ? "It orbits the agent that started it." : "Each orbits the agent that started it.", null];
  }
  const first = isCapped ? `of the ${F.int(byAgent)} sessions agents started (of the ${F.int(drawn)} drawn)` : `of the ${F.int(byAgent)} sessions agents started that day`;
  const other = byAgent - moons;
  const from = other === 1 ? "an agent" : "agents";
  const rest = isCapped ? `The other ${F.int(other)} came from ${from} not drawn here or not on record.` : `The other ${F.int(other)} came from ${from} not on record that day.`;
  return [first, one ? "orbits the agent that started it." : "orbit the agent that started them.", rest];
}

/** The lanes' line for agent-started sessions when none drawn has a parent on record, so no moons follow to explain them. */
export function unlinkedLine(byAgent: number, drawn: number, isCapped: boolean): string | null {
  if (byAgent <= 0) return null;
  return `${F.int(byAgent)}${isCapped ? ` of the ${F.int(drawn)} drawn` : ""} started by ${byAgent === 1 ? "an agent" : "agents"}, with no parent on record.`;
}

/** What the constellation was drawn from, when it was drawn from the fleet. */
export function markFromLine(drawn: number, total: number | null): string {
  if (!capped(drawn, total)) return `Drawn from the ${F.int(drawn)} sessions of your busiest day, and who started whom.`;
  return total === null ? `Drawn from ${F.int(drawn)} of your busiest day's sessions, and who started whom.` : `Drawn from ${F.int(drawn)} of your busiest day's ${F.int(total)} sessions, and who started whom.`;
}

/**
 * Agent-hours side by side, against the clock hours any agent worked, in the units `hoursOf` shows (hours from an hour of clock
 * time, minutes below it): only when the agents' number as shown is the larger, so agents overlapped.
 */
export function agentHoursLine(summed: number, wall: number): string | null {
  if (!(wall > 0) || !(summed > 0)) return null;
  const [unit, per] = wall >= 60 ? ["hour", 60] : ["minute", 1];
  const [a, b] = [Math.round(summed / per), Math.round(wall / per)];
  if (!(a > b)) return null;
  return `${F.int(a)} agent-${F.plural(a, unit, `${unit}s`)} in ${F.int(b)} clock ${F.plural(b, unit, `${unit}s`)}.`;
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
 * Two voices as one line: the share of the instructions agents got that other agents wrote, as a plain fraction near the
 * range's middle, with the range itself. Null when the range's upper end is under 5% (docs/SPEC.md, Light users).
 */
export function voicesLine(lo: number, hi: number): string | null {
  if (!(hi >= 5)) return null;
  const mid = (lo + hi) / 200;
  const range = lo === hi ? `${lo}%` : `${lo}–${hi}%`;
  const tail = `instructions your agents got came from other agents (${range}).`;
  if (mid >= 0.95) return `Nearly all the ${tail}`;
  if (mid < 0.1) return `About 1 in ${Math.round(1 / Math.max(mid, 0.01))} ${tail}`;
  let best = { a: 1, b: 2, cost: Infinity };
  for (let b = 2; b <= 10; b++)
    for (let a = 1; a < b; a++) {
      const cost = Math.abs(a / b - mid) + 0.004 * b;
      if (cost < best.cost) best = { a, b, cost };
    }
  return best.a * 2 === best.b ? `About half the ${tail}` : `About ${best.a} in ${best.b} ${tail}`;
}

/**
 * The line that names what each tool lost: all its records, or those before the day its session records start; null when
 * no tool lost any.
 */
export function recordsGoneLine(lost: { id: string; from: string | null }[]): string | null {
  const and = (xs: string[]) => (xs.length === 1 ? xs[0] : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
  const known = lost.filter((x) => Object.hasOwn(SOURCE_NAMES, x.id));
  const name = (id: string) => `${SOURCE_NAMES[id]}'s`;
  const all = known.filter((x) => !x.from).map((x) => name(x.id));
  const dated = known.filter((x) => F.validDate(x.from)).map((x, k) => `${name(x.id)}${k ? "" : " records"} before ${F.shortDate(x.from!)}`);
  const out = [all.length ? `${and(all)} records are gone.` : "", dated.length ? `${and(dated)} are gone.` : ""].filter(Boolean).join(" ");
  return out || null;
}
