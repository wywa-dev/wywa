/**
 * Synthetic recaps carrying the fields the engine is adding, so the story's paths for them are
 * played before the engine ships them: scripted runs on the peak day and in the year, and tools with new names. Each
 * starts from a synthetic recap in fixtures/ and changes only what it names. Synthetic data only.
 */

/**
 * The fleet-500 recap's peak day with scripted runs: sessions the rules could not tell become `startedBy: "script"`,
 * and the day, the peak and the year count them (`startedByScript`, `startedByUnknown`, `peakParallel.scripted`,
 * `totals.scriptedSessions`).
 */
export function scriptedFleet(fleet500: any): any {
  const r = structuredClone(fleet500);
  const day = r.fleet.peakDay;
  const peak = new Set<number>(r.fleet.peakParallel.sessionIds);
  const free = (s: any) => s.startedBy !== "agent" && s.kind !== "subagent" && typeof s.parent !== "number";
  // 28 of the sessions working at the peak, and every session the rules could not tell, are scripted runs; the peak's
  // scripted count is the figure's own.
  const atPeak = day.sessions.filter((s: any) => peak.has(s.id) && free(s)).slice(0, 28).map((s: any) => s.id);
  const scripted = new Set<number>([...atPeak, ...day.sessions.filter((s: any) => free(s) && s.startedBy === "unknown").map((s: any) => s.id)]);
  day.sessions = day.sessions.map((s: any) => (scripted.has(s.id) ? { ...s, startedBy: "script" } : s));
  const drawn = (who: string) => day.sessions.filter((s: any) => s.startedBy === who).length;
  // The whole day: the drawn sessions' counts, and 185 sessions past the cap.
  day.total = day.sessions.length + 185;
  day.startedByAgents = 264;
  day.startedByScript = drawn("script") + 120;
  day.startedByUnknown = 12;
  day.startedByPerson = day.total - day.startedByAgents - day.startedByScript - day.startedByUnknown;
  r.fleet.peakParallel = { ...r.fleet.peakParallel, scripted: day.sessions.filter((s: any) => peak.has(s.id) && s.startedBy === "script").length };
  r.totals = { ...r.totals, scriptedSessions: 1840 };
  return r;
}

/** The sample with tools under new names: OpenCode ran the longest run, and Antigravity's, Cursor's and Gemini CLI's records start late. */
export function newTools(sample: any): any {
  const r = structuredClone(sample);
  r.sources = [
    ...r.sources,
    { id: "opencode", homes: 1, sessions: 30, promptsFrom: "2026-03-02", sessionsFrom: "2026-10-20", lastActivity: "2026-11-23" },
    { id: "antigravity", homes: 1, sessions: 12, promptsFrom: "2026-06-11", sessionsFrom: "2026-10-28", lastActivity: "2026-11-22" },
    { id: "cursor", homes: 1, sessions: 8, promptsFrom: "2026-05-04", sessionsFrom: "2026-11-02", lastActivity: "2026-11-21" },
    { id: "gemini-cli", homes: 1, sessions: 5, promptsFrom: "2026-07-14", sessionsFrom: "2026-11-05", lastActivity: "2026-11-20" },
  ];
  r.coverage = { ...r.coverage, partial: true };
  r.agentWork = { ...r.agentWork, longestRun: { ...r.agentWork.longestRun, source: "opencode" } };
  return r;
}

/**
 * A year with a source that lost its early records inside the months it compares, as share-link/shared/year.mjs on the
 * engine branch reads them into `YearWindow.expiredSources`: Claude Code's session records start mid-window, after its
 * prompts, while Codex's cover the whole window and stay comparable.
 */
export function expiredYear(yearRecap: any): any {
  const r = structuredClone(yearRecap);
  const months: string[] = (r.timeline?.months ?? []).map((m: any) => m.month).filter(Boolean).sort();
  const mid = months[Math.floor(months.length / 2)] ?? "2026-09";
  r.sources = (Array.isArray(r.sources) ? r.sources : []).map((s: any) => (s.id === "claude-code" ? { ...s, sessionsFrom: `${mid}-10` } : s));
  return r;
}
