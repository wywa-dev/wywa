import { ARCHETYPES } from "../facts.js";
import { factValues } from "./fact-values.js";

const AGENT_SOURCE = { claude: "claude-code", codex: "codex" };
const TOOL_KINDS = new Set(["read", "edit", "shell", "search", "web", "agent", "other"]);

const r1 = (n) => Math.round(n * 10) / 10;
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0);

function hourSums(grid) {
  const out = new Array(24).fill(0);
  if (!Array.isArray(grid)) return out;
  for (const row of grid) {
    if (!Array.isArray(row)) continue;
    for (let h = 0; h < 24; h++) out[h] += num(row[h]);
  }
  return out;
}

function argmax(arr) {
  let best = -1;
  let bestVal = 0;
  for (let i = 0; i < arr.length; i++) {
    if (arr[i] > bestVal) {
      bestVal = arr[i];
      best = i;
    }
  }
  return best >= 0 ? best : null;
}

function median(xs) {
  const v = xs.filter((x) => x > 0).sort((a, b) => a - b);
  if (!v.length) return 0;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

export function buildFactsPack(recap, tier, agent) {
  const archInfo = ARCHETYPES[recap.archetype?.id] ?? { name: recap.archetype?.id ?? "The Open Sky", tagline: "" };
  const runner = (recap.archetype?.scores ?? []).find((s) => s.id !== recap.archetype?.id);

  const monthMap = new Map();
  const pbd = recap.rhythm?.promptsByDay ?? [];
  const abd = recap.agentWork?.byDay ?? [];
  const mpbd = recap.fleet?.maxParallelByDay ?? [];
  const ibd = recap.trust?.interruptions?.byDay ?? [];
  for (let i = 0; i < pbd.length; i++) {
    const date = pbd[i].date;
    const m = date.slice(0, 7);
    const p = num(pbd[i].prompts);
    const am = num(abd[i]?.minutes);
    const al = num(abd[i]?.minutesAlone);
    const mp = num(mpbd[i]);
    const intr = num(ibd[i]);
    if (p === 0 && am === 0 && intr === 0 && mp === 0) continue;
    let row = monthMap.get(m);
    if (!row) {
      row = { prompts: 0, activeDays: 0, agentMin: 0, aloneMin: 0, maxParallel: 0, intr: 0 };
      monthMap.set(m, row);
    }
    row.prompts += p;
    if (p > 0 || am > 0) row.activeDays++;
    row.agentMin += am;
    row.aloneMin += al;
    if (mp > row.maxParallel) row.maxParallel = mp;
    row.intr += intr;
  }
  const firstRecordedMonth = recap.coverage?.partial ? recap.coverage.agentWorkFrom?.slice(0, 7) : null;
  const monthly = [...monthMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, v]) => ({
      month,
      prompts: v.prompts,
      activeDays: v.activeDays,
      agentHours: firstRecordedMonth && month < firstRecordedMonth ? null : r1(v.agentMin / 60),
      aloneHours: firstRecordedMonth && month < firstRecordedMonth ? null : r1(v.aloneMin / 60),
      maxParallel: firstRecordedMonth && month < firstRecordedMonth ? null : v.maxParallel,
      interruptions: firstRecordedMonth && month < firstRecordedMonth ? null : v.intr,
    }));

  const pGrid = recap.rhythm?.promptsByWeekdayHour ?? [];
  let weekdayP = 0;
  let weekendP = 0;
  for (let wd = 0; wd < pGrid.length; wd++) {
    const s = (pGrid[wd] ?? []).reduce((a, b) => a + num(b), 0);
    if (wd < 5) weekdayP += s;
    else weekendP += s;
  }
  const totalGridP = weekdayP + weekendP;

  const minWorked = num(recap.agentWork?.minutes);
  const minAlone = Math.min(minWorked, num(recap.agentWork?.minutesAlone));
  const minOvernight = num(recap.agentWork?.minutesAloneOvernight);

  const lr = recap.agentWork?.longestRun;
  const projects = tier === 1 ? scopedProjects(recap, agent) : null;
  const longestProject = projects?.[(recap.projects ?? []).findIndex(({ label }) => label === lr?.projectLabel)]?.label;
  const lrKinds = Array.isArray(lr?.toolKinds) ? lr.toolKinds : [];
  const kindCounts = new Map();
  for (const k of lrKinds) kindCounts.set(k, (kindCounts.get(k) ?? 0) + 1);
  const topToolKinds = [...kindCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([kind, cnt]) => ({ kind, pct: Math.round((cnt / Math.max(1, lrKinds.length)) * 100) }));

  const lrObj =
    minWorked > 0 && num(lr?.minutes) > 0
      ? {
          minutes: num(lr.minutes),
          toolCalls: num(lr.toolCalls),
          source: lr.source,
          date: lr.startedAt.slice(0, 10),
          startHour: Number(lr.startedAt.slice(11, 13)) || 0,
          topToolKinds,
          ...(longestProject ? { projectLabel: longestProject } : {}),
        }
      : null;

  const claudeSrc = (recap.sources ?? []).find((s) => s.id === "claude-code");
  const models = recap.models ?? [];
  const source = AGENT_SOURCE[agent];
  const ownModels = models.filter((model) => source && Array.isArray(model.sources) && model.sources.includes(source));
  const modelTokens = (m) => num(m.tokens?.input) + num(m.tokens?.output) + num(m.tokens?.cacheRead) + num(m.tokens?.cacheWrite);
  const totalModelTokens = models.reduce((acc, model) => acc + modelTokens(model), 0);

  const v = recap.voices ?? { person: 0, agent: 0, uncertain: 0, appRecordShare: 0 };
  const vAll = num(v.person) + num(v.agent) + num(v.uncertain);

  const peakSessions = recap.fleet?.peakDay?.sessions ?? [];
  const peakDayAgentStarted = peakSessions.filter((s) => s.startedBy === "agent").length;
  const peakDaySubagents = peakSessions.filter((s) => s.kind === "subagent").length;
  const sessionsTotal = num(recap.totals?.sessions);
  const agentStartedTotal = num(recap.totals?.agentStartedSessions);

  const pack = {
    schema: 1,
    tier,
    period: {
      from: recap.period.from,
      to: recap.period.to,
      firstActivity: recap.period.firstActivity,
      lastActivity: recap.period.lastActivity,
      activeDays: num(recap.totals?.activeDays),
    },
    coverage: {
      partial: Boolean(recap.coverage?.partial),
      promptsFrom: recap.coverage?.promptsFrom ?? recap.period.firstActivity,
      agentWorkFrom: recap.coverage?.agentWorkFrom ?? recap.period.firstActivity,
      promptsWithoutSession: num(recap.coverage?.promptsWithoutSession),
      claudeRetentionDays: claudeSrc?.retentionDays ?? null,
      ...(firstRecordedMonth ? { note: "Earlier transcripts were absent. Null means unrecorded, not zero." } : {}),
    },
    sources: (recap.sources ?? []).map((s) => ({
      id: s.id,
      homes: num(s.homes),
      sessions: num(s.sessions),
      promptsFrom: s.promptsFrom,
      sessionsFrom: s.sessionsFrom ?? null,
      lastActivity: s.lastActivity,
    })),
    totals: {
      prompts: num(recap.totals?.prompts),
      sessions: sessionsTotal,
      subagentSessions: num(recap.totals?.subagentSessions),
      agentStartedSessions: agentStartedTotal,
      toolCalls: num(recap.totals?.toolCalls),
      projects: num(recap.totals?.projects),
      tokensMillions: {
        input: r1(num(recap.totals?.tokens?.input) / 1e6),
        output: r1(num(recap.totals?.tokens?.output) / 1e6),
        cacheRead: r1(num(recap.totals?.tokens?.cacheRead) / 1e6),
        reasoning: r1(num(recap.totals?.tokens?.reasoning) / 1e6),
      },
    },
    agentWork: {
      presenceWindowMinutes: num(recap.agentWork?.presenceWindowMinutes) || 5,
      hoursWorked: Math.round(minWorked / 60),
      minutesWorked: minWorked,
      hoursAlone: Math.round(minAlone / 60),
      minutesAlone: minAlone,
      aloneSharePct: pct(minAlone, minWorked),
      hoursAloneOvernight: Math.round(minOvernight / 60),
      minutesAloneOvernight: minOvernight,
      overnightShareOfAlonePct: pct(minOvernight, minAlone),
      hoursSummed: Math.round(num(recap.agentWork?.minutesSummed) / 60),
      medianRunMinutes: r1(num(recap.agentWork?.medianRunMinutes)),
      longestRun: lrObj,
    },
    rhythm: {
      firstPromptDate: (recap.rhythm?.firstPrompt?.at ?? recap.period.firstActivity).slice(0, 10),
      busiestDay: {
        date: recap.rhythm?.busiestDay?.date ?? recap.period.firstActivity,
        prompts: num(recap.rhythm?.busiestDay?.prompts),
      },
      busiestPromptHour: argmax(hourSums(recap.rhythm?.promptsByWeekdayHour)),
      busiestAloneHour: argmax(hourSums(recap.agentWork?.aloneByWeekdayHour)),
      weekdayPromptSharePct: pct(weekdayP, totalGridP),
      weekendPromptSharePct: pct(weekendP, totalGridP),
      latestNight: recap.rhythm?.latestNight?.at
        ? {
            date: recap.rhythm.latestNight.at.slice(0, 10),
            time: recap.rhythm.latestNight.at.slice(11, 16),
          }
        : null,
      monthly,
    },
    trust: {
      interruptions: num(recap.trust?.interruptions?.count),
      interruptionRatePct: r1(num(recap.trust?.interruptions?.rate) * 100),
    },
    fleet: {
      peakParallel: num(recap.fleet?.peakParallel?.sessions),
      peakParallelDate: minWorked > 0 ? recap.fleet?.peakParallel?.at?.slice(0, 10) ?? null : null,
      peakParallelHour: minWorked > 0 && recap.fleet?.peakParallel?.at ? Number(recap.fleet.peakParallel.at.slice(11, 13)) : null,
      medianActiveDayMaxParallel: r1(median(mpbd)),
      peakDaySessions: peakSessions.length,
      peakDayAgentStarted,
      peakDaySubagents,
      deepestDelegation: num(recap.fleet?.deepestDelegation),
      wholeSessionsAgentStartedPct: sessionsTotal > 0 ? Math.round((agentStartedTotal / sessionsTotal) * 100) : 0,
    },
    voices: {
      agentShareLowPct: vAll > 0 ? Math.round((num(v.agent) / vAll) * 100) : 0,
      agentShareHighPct: vAll > 0 ? Math.round(((num(v.agent) + num(v.uncertain)) / vAll) * 100) : 0,
      personMessages: num(v.person),
      agentMessages: num(v.agent),
      uncertainMessages: num(v.uncertain),
      appRecordSharePct: Math.round(num(v.appRecordShare) * 100),
    },
    models: ownModels.slice(0, 8).map((m) => ({
      id: m.id,
      family: m.family,
      sessions: num(m.sessions),
      firstUsed: m.firstUsed,
      lastUsed: m.lastUsed,
      tokenSharePct: pct(modelTokens(m), totalModelTokens),
    })),
    otherModels: models.length - ownModels.length,
    shipping: shipping(recap.shipping),
    archetype: {
      id: recap.archetype?.id ?? "open-sky",
      name: archInfo.name,
      templateTagline: archInfo.tagline,
      runnerUp: runner
        ? {
            id: runner.id,
            name: ARCHETYPES[runner.id]?.name ?? runner.id,
            score: r1(runner.score * 100) / 100,
          }
        : null,
    },
  };

  if (projects) pack.projects = projects.slice(0, 8);
  pack.facts = factValues(pack);
  return pack;
}

function scopedProjects(recap, agent) {
  const source = AGENT_SOURCE[agent];
  const projects = recap.projects ?? [];
  const reserved = new Set([...projects.map(({ label }) => label), recap.agentWork?.longestRun?.projectLabel]
    .filter(Boolean).map((label) => label.toLowerCase()));
  return projects.map((project, index) => {
    const minutes = num(project.minutes);
    const alone = Math.min(minutes, num(project.minutesAlone));
    const counts = {
      sessions: num(project.sessions),
      prompts: num(project.prompts),
      hoursWorked: r1(minutes / 60),
      hoursAlone: r1(alone / 60),
      aloneSharePct: pct(alone, minutes),
    };
    if (!source || !Array.isArray(project.sources) || !project.sources.includes(source)) {
      let n = index + 1;
      while (reserved.has(`project ${n}`)) n++;
      const label = `project ${n}`;
      reserved.add(label);
      return { label, ...counts };
    }
    const tools = (project.toolMix ?? []).filter(({ kind }) => TOOL_KINDS.has(kind));
    const allCalls = tools.reduce((total, { calls }) => total + num(calls), 0);
    return {
      label: project.label,
      ...counts,
      firstActivity: project.firstActivity,
      lastActivity: project.lastActivity,
      ...(project.stack ? { stack: project.stack.filter((tag) => /^[a-z]+$/.test(tag)).slice(0, 6) } : {}),
      ...(tools.length ? { toolMixPct: Object.fromEntries(tools.map(({ kind, calls }) => [kind, pct(num(calls), allCalls)])) } : {}),
      ...(project.shipping ? { shipping: shipping(project.shipping) } : {}),
    };
  });
}

function shipping(counts) {
  counts ??= {};
  return {
    commitsByAgents: num(counts.commitsByAgents),
    pullRequestsOpened: num(counts.pullRequestsOpened),
    testRuns: num(counts.testRuns),
    filesEdited: num(counts.filesEdited),
  };
}
