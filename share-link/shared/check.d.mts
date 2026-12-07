import type { Fact } from "./synthesis.mjs";

export function mentions(text: string, name: string): boolean;
export function quantitiesIn(line: string): string[];
export function echoes(line: string, sources: string[]): boolean;
export function checkLine(line: unknown, recap: unknown, opts: { facts: Fact[]; cited?: string[]; withheld?: string[]; echo?: string[]; max?: number; subject?: string[] | null; owned?: boolean; under?: string | null }): string[];
export function itemOf(id: string): string | null;
export function denominatorOf(id: string): { say: string; match: RegExp[] } | null;
