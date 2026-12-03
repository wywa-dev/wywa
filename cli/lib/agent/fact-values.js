const COUNT_UNITS = {
  activeDays: "day", claudeRetentionDays: "day", homes: "home", prompts: "prompt",
  promptsWithoutSession: "prompt", sessions: "session", subagentSessions: "subagent session",
  agentStartedSessions: "agent-started session", toolCalls: "tool call", projects: "project",
  hoursWorked: "hour worked", hoursAlone: "hour alone", hoursAloneOvernight: "hour alone overnight",
  hoursSummed: "agent hour", minutesWorked: "minute worked", minutesAlone: "minute alone",
  minutesAloneOvernight: "minute alone overnight", presenceWindowMinutes: "minute",
  medianRunMinutes: "minute", minutes: "minute", agentHours: "agent hour", aloneHours: "hour alone",
  peakParallel: "agent", maxParallel: "agent", medianActiveDayMaxParallel: "agent",
  interruptions: "interruption",
  peakDaySessions: "session", peakDayAgentStarted: "agent-started session", peakDaySubagents: "subagent",
  deepestDelegation: "level of delegation", personMessages: "person-written message",
  agentMessages: "agent-written message", uncertainMessages: "uncertain message",
  commitsByAgents: "commit", pullRequestsOpened: "pull request", testRuns: "test run", filesEdited: "file",
  score: "point", otherModels: "model",
};

const PERCENT_BASE = {
  aloneSharePct: "recorded work", overnightShareOfAlonePct: "time alone",
  weekdayPromptSharePct: "prompts fell on weekdays", weekendPromptSharePct: "prompts fell on weekends",
  interruptionRatePct: "prompts with an interruption",
  wholeSessionsAgentStartedPct: "sessions started by agents", agentShareLowPct: "messages from agents at minimum",
  agentShareHighPct: "messages from agents at maximum", appRecordSharePct: "messages with an app record",
  tokenSharePct: "recorded tokens", pct: "tool entries",
};

const numbers = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const dates = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const months = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

export function factValues(pack) {
  const facts = {};
  const add = (parts, text) => { facts[parts.join(".")] = text; };
  function walk(value, parts) {
    const key = parts.at(-1);
    const parent = parts.at(-2);
    if (value == null || key === "schema" || key === "tier") return;
    if (Array.isArray(value)) {
      value.forEach((row, i) => walk(row, [...parts, key === "monthly" ? row.month : key === "sources" ? row.id : i + 1]));
    } else if (typeof value === "object") {
      for (const [field, child] of Object.entries(value)) walk(child, [...parts, field]);
    } else if (typeof value === "number") {
      if (/Hour$/.test(key) && Number.isInteger(value) && value >= 0 && value < 24) {
        add(parts, `${String(value).padStart(2, "0")}:00`);
      } else if (/Pct$|^pct$/.test(key) || parent === "toolMixPct") {
        const base = parent === "toolMixPct" ? `tool calls for ${key}` : PERCENT_BASE[key];
        if (base) add(parts, `${numbers.format(value)}% of ${base}`);
      } else if (parent === "tokensMillions") {
        add(parts, `${numbers.format(value)} million ${key === "cacheRead" ? "cached" : key} tokens`);
      } else if (Object.hasOwn(COUNT_UNITS, key)) {
        add(parts, quantity(value, COUNT_UNITS[key]));
      }
    } else if (typeof value === "string") {
      if (key === "label" || key === "projectLabel" || (key === "id" && parts[0] === "models") || /^\d{2}:\d{2}$/.test(value)) {
        add(parts, value);
      } else if (/^\d{4}-\d{2}-\d{2}$/.test(value) || (key === "month" && /^\d{4}-\d{2}$/.test(value))) {
        const date = new Date(value);
        if (Number.isFinite(date.getTime())) add(parts, (key === "month" ? months : dates).format(date));
      }
    }
  }
  walk(pack, []);
  comparisons(pack, add);
  return facts;
}

function quantity(value, unit, comparison = "") {
  const [first, ...rest] = unit.split(" ");
  const last = rest.indexOf("of") === -1 ? rest.length - 1 : rest.indexOf("of") - 1;
  const plural = value === 1 ? "" : "s";
  if (first === "hour" || first === "minute" || last < 0) {
    return [numbers.format(value), comparison, first + plural, ...rest].filter(Boolean).join(" ");
  }
  rest[last] += plural;
  return [numbers.format(value), comparison, first, ...rest].filter(Boolean).join(" ");
}

function comparisons(pack, add) {
  const difference = (parts, a, b, unit, subject, reference) => {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return;
    const delta = Math.round((a - b) * 100) / 100;
    if (delta === 0) {
      const [, ...unitWords] = quantity(0, unit).split(" ");
      add(["compare", ...parts], `the same number of ${unitWords.join(" ")} ${subject} and ${reference}`);
    } else {
      add(["compare", ...parts], `${quantity(Math.abs(delta), unit, delta < 0 ? "fewer" : "more")} ${subject} than ${reference}`);
    }
  };
  const ratio = (id, a, b, meaning) => {
    if (b > 0) add(["compare", id], `${numbers.format(a / b)}× ${meaning}`);
  };
  const { monthly, weekdayPromptSharePct, weekendPromptSharePct } = pack.rhythm;
  for (let i = 1; i < monthly.length; i++) {
    const previous = monthly[i - 1];
    const current = monthly[i];
    const [year, month] = previous.month.split("-").map(Number);
    const [nextYear, nextMonth] = current.month.split("-").map(Number);
    if (nextYear * 12 + nextMonth !== year * 12 + month + 1) continue;
    const inMonth = (date) => `in ${months.format(new Date(date))}`;
    for (const field of ["prompts", "activeDays", "agentHours", "aloneHours", "interruptions"]) {
      difference(["monthly", previous.month, current.month, field], current[field], previous[field],
        COUNT_UNITS[field], inMonth(current.month), inMonth(previous.month));
    }
  }
  const [first, second] = pack.projects ?? [];
  if (first && second) {
    const compare = (field, a, b) => difference(["projects", field], a, b, COUNT_UNITS[field], `for ${first.label}`, `for ${second.label}`);
    for (const field of ["sessions", "prompts", "hoursWorked"]) compare(field, first[field], second[field]);
    for (const field of ["commitsByAgents", "pullRequestsOpened", "testRuns", "filesEdited"]) {
      compare(field, first.shipping?.[field], second.shipping?.[field]);
    }
  }
  ratio("weekdayToWeekendPrompts", weekdayPromptSharePct, weekendPromptSharePct, "as many weekday prompts as weekend ones");
  ratio("weekendToWeekdayPrompts", weekendPromptSharePct, weekdayPromptSharePct, "as many weekend prompts as weekday ones");
  ratio("aloneToWorked", pack.agentWork.minutesAlone, pack.agentWork.minutesWorked, "the total agent work");
}
