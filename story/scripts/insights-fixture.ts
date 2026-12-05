import type { AgentInsights } from "../src/insights";

/**
 * Synthetic notes in the smarter mode's shape, written from a recap's own numbers so every line is true for it: a scene
 * line for each scene that has something to say, a SAFE tagline, project summaries, one SAFE and one personal insight,
 * a personal line on the built scene (for Hide personal text), a sampled voices range for the fleet's line and a sampled correction range.
 * Synthetic recaps only.
 */
export function syntheticInsights(recap: any, hash: string): AgentInsights {
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
  const int = (v: number) => Math.round(v).toLocaleString("en-US");
  const minutes = n(recap.agentWork?.minutes);
  const alone = Math.min(minutes, n(recap.agentWork?.minutesAlone));
  const overnight = n(recap.agentWork?.minutesAloneOvernight);
  const run = n(recap.agentWork?.longestRun?.minutes);
  const peak = n(recap.fleet?.peakParallel?.sessions);
  const interruptions = n(recap.trust?.interruptions?.count);
  const prompts = n(recap.totals?.prompts);
  const days = (Array.isArray(recap.rhythm?.promptsByDay) ? recap.rhythm.promptsByDay : []).filter((d: any) => n(d?.prompts) > 0).length;
  const commits = n(recap.shipping?.commitsByAgents);
  const projects: any[] = Array.isArray(recap.projects) ? recap.projects : [];
  const lead = projects.find((p) => p?.label);
  const hours = (m: number) => (m < 60 ? `${int(m)} minutes` : `${int(m / 60)} hours`);
  const safe = (text: string, factKey?: string) => ({ text, personal: false, ...(factKey && { factKeys: [factKey] }) });
  const v = recap.voices ?? {};
  const all = n(v.person) + n(v.agent) + n(v.uncertain);
  const upper = all ? (n(v.agent) + n(v.uncertain)) / all : 0;
  return {
    schema: 1,
    tier: lead ? 1 : 0,
    recap: { generatedAt: String(recap.generatedAt ?? ""), hash },
    tagline: prompts ? safe(`${int(prompts)} prompts set the course.`) : null,
    scenes: {
      sky: !minutes ? null : alone > 0 ? safe(`Your agents spent ${Math.round((alone / minutes) * 100)}% of their hours with no word from you.`, "agentWork.aloneSharePct") : safe("You stayed close for every hour they worked."),
      clock: prompts ? safe(`Your prompts came on ${int(days)} days this year.`) : null,
      out: overnight > 0 ? safe(`${hours(overnight)} of their time alone ran between midnight and 6 a.m.`, overnight < 60 ? "agentWork.minutesAloneOvernight" : "agentWork.hoursAloneOvernight") : run > 0 ? safe(`Their longest run took ${hours(run)}.`) : null,
      fleet: peak >= 2 ? safe(`At the peak, ${int(peak)} agents worked at once.`, "fleet.peakParallel") : peak === 1 ? safe("Your agents took turns, one at a time.") : null,
      trust: interruptions > 0 ? safe(`You stopped an agent mid-turn ${int(interruptions)} times.`, "trust.interruptions") : null,
      built: lead ? { text: `Most of the shipping happened in ${lead.label}.`, personal: true } : commits > 0 ? safe(`Your agents made ${int(commits)} commits.`, "shipping.commitsByAgents") : null,
    },
    projectSummaries: projects.filter((p) => p?.label).slice(0, 3).map((p) => ({ label: String(p.label), summary: `${int(n(p.prompts))} prompts went into it.` })),
    insights: [
      ...(prompts ? [{ title: "Prompt volume", body: `You sent ${int(prompts)} prompts across ${int(days)} active days.`, personal: false }] : []),
      ...(lead ? [{ title: "Lead project", body: `${lead.label} drew ${int(n(lead.prompts))} of your prompts.`, personal: true }] : []),
    ],
    voices: upper >= 0.05 ? { method: "agent-sample", agents: ["claude"], sampleSize: 300, uncertain: 14, lowPct: 9, highPct: 18 } : null,
    corrections: { method: "agent-sample", agents: ["claude"], sampleSize: 280, uncertain: 9, lowPct: 14, highPct: 22 },
  };
}

/** Every line of a payload, as the contradiction check reads agent lines. */
export function agentLinesOf(x: AgentInsights): string[] {
  return [x.tagline?.text, ...Object.values(x.scenes).map((l) => l?.text), ...x.insights.flatMap((i) => [i.title, i.body]), ...x.projectSummaries.map((p) => `${p.label}: ${p.summary}`)].filter((s): s is string => !!s);
}
