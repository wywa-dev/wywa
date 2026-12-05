import type { Recap } from "../../schema/recap";
import { ratioText, runText, trendOf, yearOf as windowOf, YEAR_RULE, type Trend, type YearMonth, type YearWindow } from "../../share-link/shared/year.mjs";
import { monthName, parseDate } from "./format";

export { ratioText, runText, trendOf, YEAR_RULE, type Trend, type YearMonth };

export interface YearMark {
  date: string;
  labels: string[];
  /** Index into `months`. */
  month: number;
  /** Where in its month the day falls, 0 at the 1st to 1 at the month's end; the mark sits at the start of its day. */
  frac: number;
}

/** How your year changed as the scene draws it: the shared rule's months, with the marks and scales on top. */
export interface Year extends YearWindow {
  /** One per day a generation was first used; generations first used on the same day share one. */
  marks: YearMark[];
  maxRatio: number;
  maxRunMinutes: number;
}

/** A month's name, or its short name, with its year when the months shown run past twelve and a name could repeat. */
export function monthLabel(y: YearWindow, m: YearMonth, short = false): string {
  const name = short ? monthName(m.m).slice(0, 3) : monthName(m.m);
  return y.months.length > 12 ? `${name} ${m.y}` : name;
}

/** The scene's verdict line, which the claim checker holds to the numbers. */
export function verdict(y: YearWindow): string {
  const from = `${ratioText(y.first.ratio!)} in ${monthLabel(y, y.first)}`;
  if (y.trend === "grew") return `It grew from ${from}.`;
  if (y.trend === "eased") return `It eased off from ${from}.`;
  // A first month that reads as the hero's own number is not said twice on one frame.
  if (ratioText(y.first.ratio!) === ratioText(y.last.ratio!)) return `It held steady from ${monthLabel(y, y.first)}.`;
  return `It held steady: ${from}.`;
}

/** The scene's months, ratios, words and marks (share-link/shared/year.mjs), or null when the story skips it. */
export function yearOf(recap: Recap): Year | null {
  const w = windowOf(recap);
  if (!w) return null;
  const marks: YearMark[] = [];
  for (const g of w.generations) {
    const same = marks.find((x) => x.date === g.date);
    if (same) {
      if (!same.labels.includes(g.label)) same.labels.push(g.label);
      continue;
    }
    const p = parseDate(g.date);
    const month = w.months.findIndex((x) => x.y === p.y && x.m === p.m - 1);
    if (month < 0) continue;
    marks.push({ date: g.date, labels: [g.label], month, frac: (p.d - 1) / w.months[month].days });
  }
  return {
    ...w,
    marks,
    maxRatio: Math.max(1e-6, ...w.months.filter((x) => x.ratio !== null).map((x) => x.ratio!)),
    maxRunMinutes: Math.max(1, ...w.months.map((x) => x.longestRunMinutes)),
  };
}

export interface MarkLabel {
  /** Where the mark's line stands. */
  at: number;
  /** The label's left edge; the label hangs beside its line, to the right, or to the left near the chart's right end. */
  x: number;
  w: number;
  /** 0 nearest the chart. */
  row: number;
}

/**
 * Rows for the marks' labels. A line runs from the chart up to its own label, so it passes every row below that one; no
 * line may pass through a label there, or beside it in its own row, and labels in one row keep `gap` apart. The fewest
 * rows that allow it win (at most 6 marks, so a search is cheap). When none do, as with two marks a day apart and wide
 * labels, labels only keep apart, and the scene breaks each line around any label it would cross.
 */
export function markRows(marks: { at: number; w: number }[], x0: number, x1: number, gap = 18): MarkLabel[] {
  const boxes = marks.map(({ at, w }) => ({ at, w, x: at + 8 + w <= x1 ? at + 8 : Math.max(x0, at - 8 - w) }));
  const crosses = (a: number, b: number) => a !== b && boxes[a].at > boxes[b].x - 4 && boxes[a].at < boxes[b].x + boxes[b].w + 4;
  const apart = (a: number, b: number) => boxes[a].x + boxes[a].w + gap <= boxes[b].x || boxes[b].x + boxes[b].w + gap <= boxes[a].x;
  const fits = (rows: number[], k: number, strict: boolean) =>
    rows.every((r, j) => j === k || r < 0 || (r === rows[k] ? apart(j, k) && (!strict || (!crosses(j, k) && !crosses(k, j))) : !strict || (rows[k] > r ? !crosses(k, j) : !crosses(j, k))));
  const solve = (limit: number, strict: boolean) => {
    const rows = boxes.map(() => -1);
    const place = (k: number): boolean => {
      if (k === boxes.length) return true;
      for (let r = 0; r < limit; r++) {
        rows[k] = r;
        if (fits(rows, k, strict) && place(k + 1)) return true;
      }
      rows[k] = -1;
      return false;
    };
    return place(0) ? rows : null;
  };
  let rows: number[] | null = null;
  for (let limit = 1; !rows && limit <= boxes.length; limit++) rows = solve(limit, true);
  for (let limit = 1; !rows && limit <= boxes.length; limit++) rows = solve(limit, false);
  return boxes.map((b, k) => ({ ...b, row: rows![k] }));
}

/**
 * Which of n months, a slot apart, name themselves on the axis: every month when the labels fit, otherwise every
 * k-th, with the last always named and none within k slots before it.
 */
export function axisShown(n: number, slot: number, labelW: number, gap = 14): number[] {
  const every = Math.max(1, Math.ceil((labelW + gap) / slot));
  const shown: number[] = [];
  for (let k = 0; k < n - 1; k += every) if (n - 1 - k >= every) shown.push(k);
  shown.push(n - 1);
  return shown;
}
