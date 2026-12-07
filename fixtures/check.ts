import type { Recap } from "../schema/recap";
import { ARCHETYPE_IDS } from "../schema/recap";

/**
 * Internal consistency of a v1 recap. Messages carry field paths and numbers only,
 * never a label or other string from the recap, so it is safe to run on a real one.
 */
export function validate(r: Recap): string[] {
  const bad: string[] = [];
  const need = (ok: boolean, msg: string) => {
    if (!ok) bad.push(msg);
  };
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  const grid = (g: number[][]) => Array.isArray(g) && g.length === 7 && g.every((row) => Array.isArray(row) && row.length === 24);
  const DATE = /^\d{4}-\d{2}-\d{2}$/;
  const DT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

  need(r.schema === 1, `schema is ${r.schema}`);
  for (const [k, v] of Object.entries(r.period)) need(DATE.test(v), `period.${k} is not a date`);
  const days: string[] = [];
  for (let t = Date.parse(r.period.from); t <= Date.parse(r.period.to); t += 86400000) days.push(new Date(t).toISOString().slice(0, 10));
  const D = days.length;

  const pbd = r.rhythm.promptsByDay;
  need(pbd.length === D, `rhythm.promptsByDay has ${pbd.length} days, period has ${D}`);
  need(pbd.every((p, k) => p.date === days[k]), "rhythm.promptsByDay dates do not follow the period");
  need(sum(pbd.map((p) => p.prompts)) === r.totals.prompts, `prompts by day sum ${sum(pbd.map((p) => p.prompts))} ≠ totals.prompts ${r.totals.prompts}`);
  need(grid(r.rhythm.promptsByWeekdayHour), "rhythm.promptsByWeekdayHour is not 7 × 24");
  if (grid(r.rhythm.promptsByWeekdayHour)) need(sum(r.rhythm.promptsByWeekdayHour.flat()) === r.totals.prompts, `weekday-hour prompts sum ${sum(r.rhythm.promptsByWeekdayHour.flat())} ≠ totals.prompts`);
  const busy = pbd.find((p) => p.date === r.rhythm.busiestDay.date);
  need(!!busy && busy.prompts === r.rhythm.busiestDay.prompts && pbd.every((p) => p.prompts <= r.rhythm.busiestDay.prompts), "rhythm.busiestDay is not the busiest day");
  need(DT.test(r.rhythm.firstPrompt.at), "rhythm.firstPrompt.at is not a local date-time");
  if (r.rhythm.latestNight) {
    need(DT.test(r.rhythm.latestNight.at), "rhythm.latestNight.at is not a local date-time");
    const h = Number(r.rhythm.latestNight.at.slice(11, 13));
    need(h >= 0 && h < 5, `rhythm.latestNight hour ${h} is outside 00–05`);
  }

  const aw = r.agentWork;
  need(aw.byDay.length === D, `agentWork.byDay has ${aw.byDay.length} days, period has ${D}`);
  need(sum(aw.byDay.map((b) => b.minutes)) === aw.minutes, `agentWork.byDay minutes sum ≠ agentWork.minutes ${aw.minutes}`);
  need(sum(aw.byDay.map((b) => b.minutesAlone)) === aw.minutesAlone, `agentWork.byDay alone sum ≠ agentWork.minutesAlone ${aw.minutesAlone}`);
  need(aw.byDay.every((b) => b.minutesAlone >= 0 && b.minutesAlone <= b.minutes && b.minutes <= 1440), "agentWork.byDay has alone > minutes or minutes > 1440");
  need(aw.minutesAlone <= aw.minutes, "agentWork.minutesAlone > minutes");
  need(aw.minutesSummed >= aw.minutes, "agentWork.minutesSummed < minutes");
  need(grid(aw.aloneByWeekdayHour), "agentWork.aloneByWeekdayHour is not 7 × 24");
  if (grid(aw.aloneByWeekdayHour)) {
    need(sum(aw.aloneByWeekdayHour.flat()) === aw.minutesAlone, `alone weekday-hour sum ${sum(aw.aloneByWeekdayHour.flat())} ≠ minutesAlone ${aw.minutesAlone}`);
    need(sum(aw.aloneByWeekdayHour.flatMap((row) => row.slice(0, 6))) === aw.minutesAloneOvernight, "alone 00–06 sum ≠ minutesAloneOvernight");
  }
  const firstWork = aw.byDay.findIndex((b) => b.minutes > 0);
  if (firstWork >= 0) need(days[firstWork] >= r.coverage.agentWorkFrom, `agent work on ${firstWork} days before coverage.agentWorkFrom`);
  need(aw.longestRun.toolKinds.length <= 200, "longestRun.toolKinds longer than 200");
  need(aw.longestRun.toolKinds.every((k) => ["read", "edit", "shell", "search", "web", "agent", "other"].includes(k)), "longestRun.toolKinds has an unknown kind");
  need(DT.test(aw.longestRun.startedAt), "longestRun.startedAt is not a local date-time");
  if (aw.longestRun.endedAt !== undefined) {
    const end = Date.parse(aw.longestRun.endedAt);
    const start = Date.parse(aw.longestRun.startedAt);
    const validEnd = DT.test(aw.longestRun.endedAt) && Number.isFinite(end);
    need(validEnd, "longestRun.endedAt is not a local date-time");
    if (validEnd && Number.isFinite(start)) need(end >= start, "longestRun.endedAt precedes longestRun.startedAt");
  }
  need(Number.isSafeInteger(aw.longestRun.minutesAlone) && aw.longestRun.minutesAlone >= 0, "longestRun.minutesAlone is not a nonnegative integer");
  need(aw.longestRun.minutesAlone <= aw.longestRun.minutes, "longestRun.minutesAlone > longestRun.minutes");
  need(aw.longestRun.minutesAlone <= aw.minutesAlone, "longestRun.minutesAlone > agentWork.minutesAlone");
  need(aw.medianRunMinutes <= aw.longestRun.minutes, "medianRunMinutes > longestRun.minutes");

  for (const k of ["corrections", "interruptions"] as const) {
    const t = r.trust[k];
    need(t.byDay.length === D, `trust.${k}.byDay has ${t.byDay.length} days, period has ${D}`);
    need(sum(t.byDay) === t.count, `trust.${k}.byDay sum ≠ count`);
    need(t.rate >= 0 && t.rate <= 1, `trust.${k}.rate ${t.rate} outside 0–1`);
  }

  const f = r.fleet;
  need(f.maxParallelByDay.length === D, `fleet.maxParallelByDay has ${f.maxParallelByDay.length} days, period has ${D}`);
  need(Math.max(0, ...f.maxParallelByDay) === f.peakParallel.sessions, `max of maxParallelByDay ≠ peakParallel ${f.peakParallel.sessions}`);
  need(f.maxParallelByDay.every((x, k) => x === 0 || aw.byDay[k]?.minutes > 0), "maxParallelByDay is set on a day with no agent work");
  const months = Array.from(new Set(days.map((day) => day.slice(0, 7))));
  const timeline = r.timeline;
  need(Array.isArray(timeline?.months) && Array.isArray(timeline?.generations), "timeline must have months and generations arrays");
  if (Array.isArray(timeline?.months) && Array.isArray(timeline?.generations)) {
    const rows = timeline.months;
    need(rows.length === months.length && rows.every((m, i) => m.month === months[i]), "timeline months must follow the calendar months in the period");
    const sourceIds = new Set(r.sources.map((s) => s.id));
    let summed = 0, present = 0, longest = 0, peak = 0;
    for (const [i, month] of rows.entries()) {
      const path = `timeline.months[${i}]`;
      const sourceRows = Object.entries(month.sources);
      need(sourceRows.length === sourceIds.size && sourceRows.every(([id]) => sourceIds.has(id)), `${path}.sources must match recap sources`);
      for (const [j, [, row]] of sourceRows.entries()) {
        for (const key of ["longestRunMinutes", "maxParallel", "activeDays"] as const) {
          need(row![key] <= month.all[key], `${path} source row ${j} ${key} exceeds the month total`);
        }
      }
      for (const [j, row] of [month.all, ...sourceRows.map(([, row]) => row!)].entries()) {
        const numeric = [row.agentMinutes, row.presentMinutes, row.longestRunMinutes, row.maxParallel, row.activeDays];
        need(numeric.every((n) => Number.isSafeInteger(n) && n >= 0), `${path} row ${j} has an invalid count`);
        need(row.presentMinutes <= row.agentMinutes, `${path} row ${j} has more present minutes than agent minutes`);
        const start = row.longestRunStartedAt;
        need(row.longestRunMinutes === 0 ? start === null : start !== null && DT.test(start) && start.slice(0, 7) === month.month,
          `${path} row ${j} has an invalid longest run start`);
      }
      summed += month.all.agentMinutes;
      present += month.all.presentMinutes;
      longest = Math.max(longest, month.all.longestRunMinutes);
      peak = Math.max(peak, month.all.maxParallel);
    }
    need(summed === aw.minutesSummed, "monthly agent minutes sum differs from agentWork.minutesSummed");
    need(present === aw.minutes - aw.minutesAlone, "monthly present minutes sum differs from agentWork present minutes");
    need(longest === aw.longestRun.minutes, "monthly longest run max differs from agentWork.longestRun.minutes");
    need(peak === f.peakParallel.sessions, "monthly peak max differs from fleet.peakParallel.sessions");
    need(rows.reduce((total, m) => total + m.all.activeDays, 0) === pbd.filter((day) => day.prompts > 0).length,
      "monthly active days differ from days with prompts");
    const names = new Map([["claude", "Claude"], ["gpt", "GPT"], ["gemini", "Gemini"]]);
    const labels = new Set<string>();
    timeline.generations.forEach((g, i, entries) => {
      const path = `timeline.generations[${i}]`;
      const numbered = /^(0|[1-9]\d?)(\.(0|[1-9]\d?))?$/.test(g.version);
      need(names.has(g.family) && (numbered || (g.family === "gpt" && g.version === "4o")) && g.label === `${names.get(g.family)} ${g.version}`,
        `${path} has an invalid family, version or label`);
      need(!labels.has(g.label), `${path} repeats a model generation`);
      labels.add(g.label);
      need(DATE.test(g.firstUsed) && g.firstUsed >= r.period.from && g.firstUsed <= r.period.to
        && (i === 0 || g.firstUsed >= entries[i - 1].firstUsed), `${path} has an invalid first use date`);
      need(Number.isSafeInteger(g.sessions) && g.sessions > 0, `${path} has an invalid session count`);
    });
  }
  const ss = f.peakDay.sessions;
  need(ss.length <= 500, `peakDay has ${ss.length} sessions, more than 500`);
  need(ss.every((s, k) => s.id === k), "peakDay session ids are not their index");
  need(ss.every((s) => s.parent === undefined || (s.parent >= 0 && s.parent < ss.length && s.parent !== s.id)), "peakDay has a parent outside the array");
  need(ss.every((s) => s.kind !== "subagent" || s.parent !== undefined), "a subagent has no parent");
  need(ss.every((s) => DT.test(s.start) && DT.test(s.end) && Date.parse(s.end) >= Date.parse(s.start)), "a peak-day session has a bad start or end");
  if (ss.length && ss.length < 500) {
    const ev: [number, number][] = [];
    ss.forEach((s) => ev.push([Date.parse(s.start), 1], [Date.parse(s.end), -1]));
    ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let c = 0, m = 0;
    for (const [, d] of ev) m = Math.max(m, (c += d));
    need(m >= f.peakParallel.sessions, `peak-day overlap ${m} < peakParallel ${f.peakParallel.sessions}`);
  }
  const ids = f.peakParallel.sessionIds;
  need(Array.isArray(ids), "fleet.peakParallel.sessionIds is missing");
  if (Array.isArray(ids)) {
    need(ids.every((x, k) => Number.isInteger(x) && x >= 0 && x < ss.length && (k === 0 || x > ids[k - 1])), "fleet.peakParallel.sessionIds are not ascending ids in peakDay.sessions");
    need(ids.length <= f.peakParallel.sessions, `fleet.peakParallel.sessionIds has ${ids.length} ids, more than peakParallel ${f.peakParallel.sessions}`);
    if (ss.length < 500) need(ids.length === f.peakParallel.sessions, `fleet.peakParallel.sessionIds has ${ids.length} ids, peakParallel is ${f.peakParallel.sessions}`);
    const at = Date.parse(f.peakParallel.at);
    need(ids.every((x) => x >= ss.length || (Date.parse(ss[x].start) <= at && at <= Date.parse(ss[x].end))), "a session in fleet.peakParallel.sessionIds was not working at peakParallel.at");
  }
  const depth = (k: number, seen = 0): number => (seen > ss.length ? Infinity : ss[k].parent === undefined ? 1 : 1 + depth(ss[k].parent!, seen + 1));
  const maxDepth = ss.reduce((a, _, k) => Math.max(a, depth(k)), 1);
  need(Number.isFinite(maxDepth), "peakDay parent links form a cycle");
  need(f.deepestDelegation >= maxDepth, `deepestDelegation ${f.deepestDelegation} < peak-day chain ${maxDepth}`);
  need(f.deepestDelegation >= 1, "deepestDelegation < 1");
  const byAgents = ss.filter((s) => s.startedBy === "agent" || s.kind === "subagent" || (s.startedBy !== "script" && s.parent !== undefined)).length;
  const byScript = ss.filter((s) => s.startedBy === "script" && s.kind !== "subagent").length;
  const byUnknown = ss.filter((s) => s.startedBy === "unknown" && s.kind !== "subagent" && s.parent === undefined).length;
  const { total, startedByPerson, startedByAgents, startedByScript = 0, startedByUnknown = 0 } = f.peakDay;
  need([total, startedByPerson, startedByAgents, startedByScript, startedByUnknown].every((n) => Number.isSafeInteger(n) && n >= 0), "peakDay counts are invalid");
  need(total >= ss.length, "peakDay total is smaller than the drawing");
  need(startedByPerson + startedByAgents + startedByScript + startedByUnknown === total, "peakDay start counts do not add up to total");
  need(ss.length === Math.min(total, 500), "peakDay drawing does not match the session count or cap");
  if (total <= 500) {
    need(startedByAgents === byAgents, "peakDay startedByAgents does not match the drawn agent count");
    if (f.peakDay.startedByScript !== undefined) {
      need(startedByScript === byScript, "peakDay startedByScript does not match the drawn script count");
    }
    if (f.peakDay.startedByUnknown !== undefined) {
      need(startedByUnknown === byUnknown, "peakDay startedByUnknown does not match the drawn unknown count");
    }
  } else {
    need(startedByAgents >= byAgents, "peakDay startedByAgents is smaller than the drawn agent count");
    need(startedByScript >= byScript, "peakDay startedByScript is smaller than the drawn script count");
    need(startedByPerson + startedByUnknown >= ss.length - byAgents - byScript, "peakDay startedByPerson is smaller than the drawn person count");
  }
  const started = r.totals.agentStartedSessions + r.totals.subagentSessions;
  need(startedByAgents <= started, "peakDay startedByAgents exceeds the whole-year agent count");
  if (r.totals.scriptedSessions !== undefined) {
    need(Number.isSafeInteger(r.totals.scriptedSessions) && r.totals.scriptedSessions >= 0, "totals.scriptedSessions is invalid");
    need(startedByScript <= r.totals.scriptedSessions, "peakDay startedByScript exceeds totals.scriptedSessions");
  }
  if (f.peakParallel.scripted !== undefined) {
    need(Number.isSafeInteger(f.peakParallel.scripted) && f.peakParallel.scripted >= 0 && f.peakParallel.scripted <= f.peakParallel.sessions, "fleet.peakParallel.scripted is invalid");
  }

  const pj = r.projects;
  need(pj.length <= 12, `projects has ${pj.length} entries, more than 12`);
  const pjGroups = new Set(pj.map((p, k) => (p.group ? `g:${p.group}` : `i:${k}`))).size;
  need(pjGroups <= r.totals.projects, `projects has ${pjGroups} groups, totals.projects is ${r.totals.projects}`);
  need(pj.every((p, k) => k === 0 || pj[k - 1].minutesAlone >= p.minutesAlone), "projects are not the most alone minutes first");
  need(pj.every((p) => Number.isInteger(p.minutes) && p.minutes >= 0), "a project's minutes is missing, negative or fractional");
  need(pj.every((p) => p.minutesAlone <= p.minutes), "a project has more alone minutes than minutes");
  need(sum(pj.map((p) => p.minutes)) <= aw.minutesSummed, `project minutes sum ${sum(pj.map((p) => p.minutes))} > agentWork.minutesSummed ${aw.minutesSummed}`);
  need(pj.every((p) => DATE.test(p.firstActivity) && DATE.test(p.lastActivity) && p.firstActivity <= p.lastActivity), "a project's first or last activity is not a date, or they are out of order");

  const v = r.voices;
  need([v.person, v.agent, v.uncertain].every((x) => Number.isInteger(x) && x >= 0), "voices has a negative or fractional count");
  need(v.appRecordShare >= 0 && v.appRecordShare <= 1, "voices.appRecordShare outside 0–1");

  need(r.coverage.agentWorkFrom >= r.coverage.promptsFrom || !r.coverage.partial || aw.minutes === 0, "coverage: agent work starts before prompts while partial");
  need(r.coverage.promptsWithoutSession <= r.totals.prompts, "coverage.promptsWithoutSession > totals.prompts");
  need(r.totals.agentStartedSessions <= r.totals.sessions, "totals.agentStartedSessions > sessions");
  need(r.archetype.scores.every((s, k, a) => k === 0 || a[k - 1].score >= s.score), "archetype.scores not highest first");
  if (!(ARCHETYPE_IDS as readonly string[]).includes(r.archetype.id)) bad.push("note: archetype.id is not one of ARCHETYPE_IDS");

  const json = JSON.stringify(r);
  need(!/\/(Users|home)\/[^"]/.test(json) && !/[A-Za-z]:\\\\/.test(json), "an absolute path appears in the recap");
  return bad;
}

if (import.meta.main) {
  const { readFileSync, readdirSync } = await import("node:fs");
  const { resolve, basename } = await import("node:path");
  const args = process.argv.slice(2);
  const files = args.length ? args : [resolve(import.meta.dir, "recap.sample.json"), ...readdirSync(resolve(import.meta.dir, "edge")).map((f) => resolve(import.meta.dir, "edge", f))];
  let failed = 0;
  if (!args.length) {
    const { pick } = await import("./archetype.ts");
    const { modelGeneration } = await import("./gen.ts");
    const modelCases = JSON.parse(readFileSync(resolve(import.meta.dir, "model-generations.json"), "utf8")) as [string, string | null, string | null][];
    const wrongModels = modelCases.filter(([id, family, version]) => {
      const actual = modelGeneration(id);
      return (actual?.family ?? null) !== family || (actual?.version ?? null) !== version;
    });
    if (wrongModels.length) failed++;
    console.log(`${wrongModels.length ? "FAIL" : "ok  "} model generations agree on ${modelCases.length - wrongModels.length} of ${modelCases.length} model IDs`);
    const { isDeepStrictEqual } = await import("node:util");
    const cases = JSON.parse(readFileSync(resolve(import.meta.dir, "archetype-cases.json"), "utf8"));
    const wrong = cases.filter((c: { features: never; archetype: unknown }) => !isDeepStrictEqual(pick(c.features), c.archetype));
    if (wrong.length) failed++;
    console.log(`${wrong.length ? "FAIL" : "ok  "} archetype.ts gives the engine's answer to ${cases.length - wrong.length} of ${cases.length} cases${wrong.map((c: { name: string }) => `\n  ${c.name}`).join("")}`);
  }
  for (const file of files) {
    const recap: Recap = JSON.parse(readFileSync(file, "utf8"));
    const problems = validate(recap);
    if (!args.length && recap.agentWork.longestRun.minutes > 0) {
      for (const month of recap.timeline.months) {
        if ([month.all, ...Object.values(month.sources)].some((r) => r && r.agentMinutes > 0 && r.longestRunMinutes === 0)) {
          problems.push(`synthetic month ${month.month} has work and no example run`);
        }
      }
    }
    if (!args.length && basename(file) === "recap.sample.json" && !recap.timeline.generations.length) {
      problems.push("the synthetic sample has no dated generation");
    }
    const hard = problems.filter((p) => !p.startsWith("note:"));
    if (hard.length) failed++;
    console.log(`${hard.length ? "FAIL" : "ok  "} ${args.length ? "recap" : basename(file)}${problems.length ? `\n  ${problems.join("\n  ")}` : ""}`);
  }
  console.log(`${files.length - failed}/${files.length} consistent`);
  process.exit(failed ? 1 : 0);
}
