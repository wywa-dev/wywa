export type LeadKey = "aloneMinutes" | "agentMinutes" | "peakParallel" | "prompts";
export function headlineOf(recap: unknown): LeadKey[];
export function leadValues(recap: unknown): { key: LeadKey; value: number }[];
