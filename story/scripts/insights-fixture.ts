import type { AgentInsights } from "../src/insights";
import { NOTE_MAX, NOTE_SCENES, synthesize } from "../../share-link/shared/synthesis.mjs";

/**
 * Synthetic notes in the smarter mode's shape, written from a recap's own numbers so every line is true for it: a scene
 * line for each scene that has something to say, a SAFE tagline, project summaries, a SAFE portrait, one SAFE and one
 * personal pattern, a personal line on the built scene (for Hide personal text), a sampled voices range for the fleet's
 * line and a sampled correction range. They follow the rules' own thread, so the story takes them.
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
  const prompts = n(recap.totals?.prompts);
  const days = (Array.isArray(recap.rhythm?.promptsByDay) ? recap.rhythm.promptsByDay : []).filter((d: any) => n(d?.prompts) > 0).length;
  const commits = n(recap.shipping?.commitsByAgents);
  const sessions = n(recap.totals?.sessions);
  const stopDays = (Array.isArray(recap.trust?.interruptions?.byDay) ? recap.trust.interruptions.byDay : []).filter((x: unknown) => n(x) > 0).length;
  const projects: any[] = Array.isArray(recap.projects) ? recap.projects : [];
  const lead = projects.find((p) => p?.label);
  const hours = (m: number) => (m < 60 ? `${int(m)} minutes` : `${int(m / 60)} hours`);
  const safe = (text: string, factKey?: string) => ({ text, personal: false, ...(factKey && { factKeys: [factKey] }) });
  const v = recap.voices ?? {};
  const all = n(v.person) + n(v.agent) + n(v.uncertain);
  const upper = all ? (n(v.agent) + n(v.uncertain)) / all : 0;
  return {
    schema: 2,
    tier: lead ? 1 : 0,
    recap: { generatedAt: String(recap.generatedAt ?? ""), hash },
    threadId: synthesize(recap).threadId,
    tagline: prompts ? safe(`${int(prompts)} prompts set the course.`) : null,
    scenes: {
      sky: !minutes ? null : alone > 0 ? safe(`Your agents spent ${Math.round((alone / minutes) * 100)}% of their hours with no word from you.`, "agentWork.aloneSharePct") : safe("You stayed close for every hour they worked."),
      clock: prompts ? safe(`Your prompts came on ${int(days)} days this year.`) : null,
      out: overnight > 0 ? safe(`${hours(overnight)} of their time alone ran between midnight and 6 a.m.`, overnight < 60 ? "agentWork.minutesAloneOvernight" : "agentWork.hoursAloneOvernight") : run > 0 ? safe(`Their longest run took ${hours(run)}.`) : null,
      fleet: peak >= 2 && sessions > 0 ? safe(`${int(sessions)} sessions across the year.`) : peak === 1 ? safe("Your agents took turns, one at a time.") : null,
      trust: stopDays > 0 ? safe(`You stepped in on ${int(stopDays)} different days.`) : null,
      built: lead ? { text: `Most of the shipping happened in ${lead.label}.`, personal: true } : commits > 0 ? safe(`Your agents made ${int(commits)} commits.`, "shipping.commitsByAgents") : null,
      constellation: null,
    },
    portrait: prompts ? safe(`You sent ${int(prompts)} prompts across ${int(days)} active days.`) : null,
    patterns: [
      ...(prompts ? [{ kind: "scopes" as const, title: "Prompt volume", body: `You sent ${int(prompts)} prompts across ${int(days)} active days.`, personal: false, route: "claude" as const }] : []),
      ...(lead ? [{ kind: "delegates" as const, title: "Lead project", body: `${lead.label} drew ${int(n(lead.prompts))} of your prompts.`, personal: true, route: "claude" as const }] : []),
    ],
    projectSummaries: projects.filter((p) => p?.label).slice(0, 3).map((p) => ({ label: String(p.label), summary: `${int(n(p.prompts))} prompts went into it.` })),
    voices: upper >= 0.05 ? { method: "agent-sample", agents: ["claude"], sampleSize: 300, uncertain: 14, lowPct: 9, highPct: 18 } : null,
    corrections: { method: "agent-sample", agents: ["claude"], sampleSize: 280, uncertain: 9, lowPct: 14, highPct: 22 },
  };
}

/** A note of NOTE_MAX characters with a project's name in it, as long as an agent's note can be. */
const LONGEST = "Most nights ran past 02:00 in copper-meadow, and nobody watched.";

/** The smarter mode's notes with every scene's note at its longest: for the layout's worst case. */
export function longestNotes(recap: any, hash: string): AgentInsights {
  if (LONGEST.length !== NOTE_MAX) throw new Error("the longest note must be NOTE_MAX characters");
  const x = syntheticInsights(recap, hash);
  x.scenes = Object.fromEntries(NOTE_SCENES.map((scene) => [scene, { text: LONGEST, personal: true }])) as AgentInsights["scenes"];
  return x;
}

/** Every line of a payload, as the contradiction check reads agent lines. */
export function agentLinesOf(x: AgentInsights): string[] {
  return [x.tagline?.text, x.portrait?.text, ...Object.values(x.scenes).map((l) => l?.text), ...x.patterns.flatMap((i) => [i.title, i.body]), ...x.projectSummaries.map((p) => `${p.label}: ${p.summary}`)].filter((s): s is string => !!s);
}
