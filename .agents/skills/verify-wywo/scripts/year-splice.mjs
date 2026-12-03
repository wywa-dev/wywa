// The story drive's stand-in timeline for How your year changed, which the synthetic home's thin months never reach.

/**
 * A made-up climbing year for the seven finished months before the one the recap's period ends in (`period.to`, else
 * `generatedAt`, as share-link/shared/year.mjs reads it): agent hours per hour present from
 * 1.6 to 12.2, runs no longer than the recap's longest, and three model generations dated inside it.
 */
export function splicedYear(recap) {
  const today = String(recap.period?.to || recap.generatedAt).slice(0, 7);
  const back = (k) => {
    const n = Number(today.slice(0, 4)) * 12 + Number(today.slice(5)) - 1 - k;
    return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`;
  };
  const longest = Math.max(30, Number(recap.agentWork?.longestRun?.minutes) || 0);
  const ratios = [1.6, 4.2, 2.9, 4.6, 8.5, 10.0, 12.2];
  const runs = [0.1, 0.45, 0.55, 0.5, 0.33, 1, 0.78];
  const months = ratios.map((r, k) => {
    const month = back(7 - k);
    const all = { agentMinutes: Math.round(4200 * r), presentMinutes: 4200, longestRunMinutes: Math.round(longest * runs[k]), longestRunStartedAt: `${month}-14T09:30:00+00:00`, maxParallel: 3 + 3 * k, activeDays: 18 };
    return { month, all, sources: { "claude-code": all } };
  });
  const generations = [
    { family: "claude", version: "5", label: "Claude 5", firstUsed: `${back(6)}-11`, sessions: 140 },
    { family: "gpt", version: "6", label: "GPT 6", firstUsed: `${back(3)}-05`, sessions: 90 },
    { family: "claude", version: "5.5", label: "Claude 5.5", firstUsed: `${back(3)}-29`, sessions: 220 },
  ];
  return { months, generations };
}
