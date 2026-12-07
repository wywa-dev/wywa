export const YEAR_RULE: { minActiveDays: number; minPresentMinutes: number; steadyActiveDays: number; steadyPresentMinutes: number; currentFromDay: number; minMonths: number; change: number; maxMarks: number };
export type Trend = "grew" | "steady" | "eased";
export interface YearMonth {
  /** YYYY-MM. */
  key: string;
  y: number;
  /** 0 to 11. */
  m: number;
  days: number;
  qualifies: boolean;
  /** Agent minutes over present minutes, unrounded; null for a month too thin to measure. */
  ratio: number | null;
  longestRunMinutes: number;
  maxParallel: number;
}
export interface YearGeneration {
  label: string;
  /** YYYY-MM-DD of its first use. */
  date: string;
  sessions: number;
}
export interface YearWindow {
  months: YearMonth[];
  first: YearMonth;
  last: YearMonth;
  trend: Trend;
  generations: YearGeneration[];
  comparableSources?: string[];
  expiredSources?: string[];
}
export function trendOf(first: number, last: number): Trend;
export function ratioText(r: number): string;
export function runText(minutes: number): string;
export function yearOf(recap: unknown): YearWindow | null;
