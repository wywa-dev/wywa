import { isCalendarDate } from "./date.js";

const section = (value) => value && typeof value === "object" && !Array.isArray(value);

function recapProblems(recap) {
  if (!section(recap)) return ["a JSON object"];
  const { period, totals, rhythm, agentWork } = recap;
  const missing = [];
  if (recap.schema !== 1) missing.push("schema 1");
  if (!section(period) || period.from == null || period.to == null) missing.push("period");
  else if (!isCalendarDate(period.from)) missing.push("a real YYYY-MM-DD date for period.from");
  else if (!isCalendarDate(period.to)) missing.push("a real YYYY-MM-DD date for period.to");
  else if (period.from > period.to) missing.push("period.to on or after period.from");
  if (!section(totals) || !Number.isFinite(totals.prompts)) missing.push("totals");
  if (!section(rhythm)) missing.push("rhythm");
  if (!section(agentWork) || !Number.isFinite(agentWork.minutes)) missing.push("agentWork");
  return missing;
}

export function recapError(recap) {
  const missing = recapProblems(recap);
  if (missing.length === 0) return null;
  const list = missing.length === 1 ? missing[0] : `${missing.slice(0, -1).join(", ")} and ${missing.at(-1)}`;
  return `this is not a complete recap: it needs ${list}.`;
}
