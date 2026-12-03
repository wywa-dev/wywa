export function saidIn(draws: { s: string }[], wraps?: { whole: string; lines: string[] }[]): string[];
export function recapFacts(recap: unknown): { topic: string; value: string; line: string }[];
export function claimsOf(lines: string[], recap?: unknown, opts?: { agent?: string[] }): { topics: Record<string, Record<string, Set<string>>>; unclassified: string[] };
export function contradictions(lines: string[], recap?: unknown, opts?: { agent?: string[] }): string[];
export function agentClaims(line: string): Record<string, string>;
export function classified(line: string): boolean;
export function yearFacts(recap: unknown): { trend: "grew" | "steady" | "eased"; first: YearSide; last: YearSide; months: string[]; names: string[] } | null;
type YearSide = { month: string; ratio: string; run: number; parallel: number };
