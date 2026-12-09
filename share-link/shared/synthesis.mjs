// How one person worked with their agents, read from a v1 recap by fixed rules: what is usual for them, what stands
// out against that, and the one thread the story follows. The story's notes, its Detail View and the smarter mode's
// facts all come from here, so every surface tells the same year. Nothing here compares a person with anyone else:
// each measure is set against the same person's own days, hours and runs.
// Plain JavaScript importing only its neighbour, so the story's bundle, the command and node all load it.

import { trendOf, yearOf } from "./year.mjs";

/** The scenes that carry a note, in story order. */
export const NOTE_SCENES = ["sky", "clock", "out", "fleet", "trust", "built", "constellation"];
/** A note is one line on the portrait stage: this many characters at most. */
export const NOTE_MAX = 64;

/**
 * The numbers each scene already states on its frames, by fact id (each fact under an id included). A scene's note,
 * the rules' or an agent's, states none of them: it brings something else.
 */
export const SCENE_STATES = {
  sky: ["alone", "prompts", "worked"],
  clock: ["promptHour", "aloneHour", "overnight", "latestNight"],
  out: ["longestRun.minutes", "longestRun.toolCalls", "standout.overnight.minutes", "standout.overnight.toolCalls", "standout.unattended.minutes", "standout.unattended.toolCalls", "runs.median"],
  fleet: ["peak", "sessions.peakDay", "subagents", "deepest", "summed"],
  trust: ["interruptions"],
  built: ["projects", "commits", "pullRequests", "testRuns", "filesEdited"],
  constellation: [],
};
/** The threads a year can follow, in the order a tie goes to. */
export const THREADS = ["ledger", "night", "leash", "reins", "dispatch", "spike", "fleet", "shift", "haul", "sprint", "relay", "close", "prompts", "even"];

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const KIND_WORDS = { read: "reading", edit: "edits", shell: "shell commands", search: "searches", web: "web lookups", agent: "hand-offs to agents", other: "other tools" };

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0);
const clamp = (x) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);
const share = (a, b) => (b > 0 ? a / b : 0);
const sum = (xs) => xs.reduce((a, b) => a + num(b), 0);
const list = (v) => (Array.isArray(v) ? v : []);

export const int = (n) => String(Math.round(Math.abs(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
export const pct = (x) => `${Math.round(clamp(x) * 100)}%`;
export const clock = (h) => `${String(((Math.round(h) % 24) + 24) % 24).padStart(2, "0")}:00`;
/** "3 h 20 min", "45 min", "under a minute": as the story writes a duration. */
export function duration(minutes) {
  if (minutes < 1) return "under a minute";
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${String(m).padStart(2, "0")} min`;
}
/** "41 hours", "45 minutes": as the story's headline counts agent time. */
export function hours(minutes) {
  if (minutes > 0 && minutes < 60) return `${int(minutes)} ${Math.round(minutes) === 1 ? "minute" : "minutes"}`;
  const h = Math.round(minutes / 60);
  return `${int(h)} ${h === 1 ? "hour" : "hours"}`;
}
/** "November" for "2026-11" or "2026-11-08"; "8 Nov" for "2026-11-08": as the story writes a month and a day. */
export const monthOf = (key) => MONTHS[Number(String(key).slice(5, 7)) - 1] ?? "";
export const dayOf = (date) => `${Number(String(date).slice(8, 10))} ${monthOf(date).slice(0, 3)}`;
const plural = (n, one, many) => (Math.round(n) === 1 ? one : many);
const capital = (s) => s[0].toUpperCase() + s.slice(1);

function hourSums(grid) {
  const out = new Array(24).fill(0);
  for (const row of list(grid)) for (let h = 0; h < 24; h++) out[h] += num(list(row)[h]);
  return out;
}
function peakHour(byHour) {
  let best = -1;
  for (let h = 0; h < 24; h++) if (byHour[h] > 0 && (best < 0 || byHour[h] > byHour[best])) best = h;
  return best;
}
function medianOf(xs) {
  const v = xs.filter((x) => x > 0).sort((a, b) => a - b);
  if (!v.length) return 0;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}
const weekend = (grid) => share(sum(list(grid).slice(5).flat()), sum(list(grid).flat()));

/**
 * The person's own numbers, each beside what is usual for them. A measure the recap cannot give (an older recap, a
 * year with no agent records) is null, and every reader treats null as "says nothing".
 */
export function measuresOf(recap) {
  const aw = recap?.agentWork ?? {};
  const minutes = num(aw.minutes);
  const alone = Math.min(minutes, num(aw.minutesAlone));
  const overnight = Math.min(alone, num(aw.minutesAloneOvernight));
  const promptHours = hourSums(recap?.rhythm?.promptsByWeekdayHour);
  const aloneHours = hourSums(aw.aloneByWeekdayHour);
  const prompts = num(recap?.totals?.prompts);

  // The hours that together hold the least-prompted tenth of the person's prompts: when they are rarely there.
  const order = [...promptHours.keys()].sort((a, b) => promptHours[a] - promptHours[b] || a - b);
  const quiet = [];
  for (let k = 0, seen = 0; k < 24; k++) {
    seen += promptHours[order[k]];
    if (seen > sum(promptHours) * 0.1) break;
    quiet.push(order[k]);
  }
  const awayShare = sum(aloneHours) > 0 && sum(promptHours) > 0 ? share(sum(quiet.map((h) => aloneHours[h])), sum(aloneHours)) : null;

  const runs = aw.runs && typeof aw.runs === "object" ? aw.runs : null;
  const runCount = runs ? num(runs.count) : null;
  const stops = runs ? num(runs.endedBy?.stop) : null;
  const bins = list(runs?.bins);
  const longest = aw.longestRun ?? {};
  const workDays = list(aw.byDay).filter((d) => num(d?.minutes) > 0).length;

  const parallel = list(recap?.fleet?.maxParallelByDay).filter((x) => num(x) > 0);
  const peak = num(recap?.fleet?.peakParallel?.sessions);
  const typical = medianOf(parallel);
  const sessionsByDay = list(recap?.fleet?.sessionsByDay);
  const sessions = num(recap?.totals?.sessions);
  const started = num(recap?.totals?.agentStartedSessions);
  // One share of sessions agents started, on every surface: of the whole sessions not run by a script, as the
  // Dispatcher's evidence counts it (engine/src/archetype.rs). Scripted runs are neither the person's nor agents'.
  const unscripted = Math.max(0, sessions - num(recap?.totals?.scriptedSessions));

  const un = aw.unattended && typeof aw.unattended === "object" ? aw.unattended : null;
  const stretch = un ? list(un.longest)[0] ?? null : null;

  const projects = projectGroups(recap?.projects);
  const named = (p) => typeof p?.label === "string" && p.label.trim() !== "";
  const byAlone = [...projects].sort((a, b) => num(b.minutesAlone) - num(a.minutesAlone))[0];
  const byPrompts = [...projects].sort((a, b) => num(b.prompts) - num(a.prompts))[0];
  const chapters = list(recap?.timeline?.chapters).filter((c) => num(c?.prompts) > 0);
  const lead = (c) => list(c?.projects).find(named)?.label ?? null;
  const led = chapters.map(lead).filter(Boolean);

  const year = yearOf(recap);
  const months = list(recap?.timeline?.months);
  const row = (m) => months.find((x) => x?.month === m?.key)?.all;
  const aloneOf = (m) => {
    const r = row(m);
    const wall = num(r?.presentMinutes) + num(r?.aloneMinutes);
    return r && typeof r.aloneMinutes === "number" && wall > 0 ? num(r.aloneMinutes) / wall : null;
  };
  const arc = year && {
    first: year.first,
    last: year.last,
    ratio: year.trend,
    parallel: trendOf(year.first.maxParallel, year.last.maxParallel),
    aloneFirst: aloneOf(year.first),
    aloneLast: aloneOf(year.last),
    comparable: Boolean(year.expiredSources?.length),
  };
  if (arc) {
    arc.alone = arc.aloneFirst === null || arc.aloneLast === null ? null : trendOf(arc.aloneFirst, arc.aloneLast);
    // How many times over the year moved, on whichever arc moved furthest: 1 when neither did.
    const times = (a, b) => (a > 0 && b > 0 ? Math.max(a / b, b / a) : a === b ? 1 : 4);
    arc.times = Math.max(arc.parallel === "steady" ? 1 : times(year.first.maxParallel, year.last.maxParallel), !arc.alone || arc.alone === "steady" ? 1 : times(arc.aloneFirst, arc.aloneLast));
  }

  const interruptions = num(recap?.trust?.interruptions?.count);
  const stopMonths = new Map();
  list(recap?.trust?.interruptions?.byDay).forEach((n, k) => {
    const date = recap?.rhythm?.promptsByDay?.[k]?.date;
    if (num(n) > 0 && date) stopMonths.set(date.slice(0, 7), (stopMonths.get(date.slice(0, 7)) ?? 0) + n);
  });
  const stopMonth = [...stopMonths].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] ?? null;

  return {
    prompts,
    minutes,
    alone,
    aloneShare: share(alone, minutes),
    overnight,
    nightShare: share(overnight, alone),
    promptHour: peakHour(promptHours),
    aloneHour: peakHour(aloneHours),
    activeDays: num(recap?.totals?.activeDays),
    awayShare,
    weekendPrompts: weekend(recap?.rhythm?.promptsByWeekdayHour),
    weekendAlone: weekend(aw.aloneByWeekdayHour),
    runs: runCount,
    medianRun: runs ? num(runs.medianMinutes) : num(aw.medianRunMinutes),
    p90Run: runs ? num(runs.p90Minutes) : null,
    longestRun: num(longest.minutes),
    longestRunAlone: Math.min(num(longest.minutes), num(longest.minutesAlone)),
    shortRuns: runCount ? share(num(bins[0]?.runs), runCount) : null,
    runsPerDay: runCount !== null && workDays > 0 ? runCount / workDays : null,
    mostlyAlone: runs ? num(runs.mostlyAlone) : null,
    stops,
    stopShare: runCount ? share(stops, runCount) : null,
    medianStopped: runs ? num(runs.medianStoppedMinutes) : null,
    interruptions,
    stopMonth: stopMonth && { month: stopMonth[0], count: stopMonth[1] },
    workDays,
    peak,
    typical,
    peakDays: parallel.filter((x) => x * 2 >= peak).length,
    sessionsTypical: medianOf(sessionsByDay),
    sessionsPeakDay: num(recap?.fleet?.peakDay?.total),
    startedShare: share(started, unscripted),
    deepest: Math.max(1, num(recap?.fleet?.deepestDelegation)),
    subagents: num(recap?.totals?.subagentSessions),
    stretches: un ? num(un.stretches) : null,
    stretchMinutes: un ? Math.min(alone, num(un.minutes)) : null,
    stretchShare: un ? share(Math.min(alone, num(un.minutes)), alone) : null,
    stretchMedian: un ? num(un.medianMinutes) : null,
    longestStretch: stretch ? num(stretch.minutes) : un ? 0 : null,
    stretch,
    projects: projects.length,
    topAlone: byAlone && num(byAlone.minutesAlone) > 0 ? { label: named(byAlone) ? byAlone.label : null, share: share(num(byAlone.minutesAlone), sum(projects.map((p) => p.minutesAlone))) } : null,
    topPrompts: byPrompts && num(byPrompts.prompts) > 0 ? { label: named(byPrompts) ? byPrompts.label : null, share: share(num(byPrompts.prompts), sum(projects.map((p) => p.prompts))) } : null,
    chapters: chapters.length,
    chapterFirst: chapters.length ? { month: chapters[0].month, label: lead(chapters[0]) } : null,
    chapterLast: chapters.length ? { month: chapters[chapters.length - 1].month, label: lead(chapters[chapters.length - 1]) } : null,
    leadChanges: led.filter((l, k) => k > 0 && l !== led[k - 1]).length,
    arc,
    partial: Boolean(recap?.coverage?.partial),
    /** The share of the year's prompts whose session record is gone. */
    unrecorded: share(num(recap?.coverage?.promptsWithoutSession), prompts),
    workFrom: recap?.coverage?.agentWorkFrom ?? null,
    promptsFrom: recap?.coverage?.promptsFrom ?? null,
    longest,
    standout: aw.standoutRuns && typeof aw.standoutRuns === "object" ? aw.standoutRuns : {},
    toolMix: list(aw.toolMix),
  };
}

/** The hours the story calls overnight, and the lengths the recap counts runs and stretches by, in minutes. */
export const OVERNIGHT = [0, 6];
const FIXED_MINUTES = [2, 5, 10, 30, 120];

/** The quantities that are the same for every recap: the overnight hours and the lengths runs and stretches are counted by. */
export function fixedFacts() {
  return [
    ...OVERNIGHT.map((h, k) => ({ id: `overnight.${k ? "to" : "from"}`, kind: "clock", value: h * 60, text: clock(h) })),
    ...FIXED_MINUTES.map((v) => ({ id: `fixed.${v}`, kind: "minutes", value: v, text: duration(v) })),
  ];
}

/** Who a fact is about: the person (their prompts, their stops), the agents (their work), or neither (a date). */
function whoOf(id) {
  if (/^(prompts|promptHour|weekendPrompts|presentShare|interruptions|interruptions\.busiestMonth|busiestDay\.prompts|stops|stops\.share|stops\.oneIn)$/.test(id)) return "person";
  if (/^(chapter\..+|project\d+)\.prompts$/.test(id)) return "person";
  if (/^(worked|alone|overnight|summed|aloneShare|nightShare|awayShare|weekendAlone|aloneHour|subagents|agentStartedSessions|startedShare|toolCalls|peak|typical|peakDays|deepest|commits|pullRequests|testRuns|filesEdited)$/.test(id)) return "agents";
  if (/^(runs|sessions|stretches|longestRun|standout)(\.|$)/.test(id) || /^stretch\d/.test(id)) return "agents";
  if (/^project\d+\.(sessions|minutes|minutesAlone)$/.test(id) || /^year\.(first|last)\.(alone|maxParallel|longestRun)$/.test(id)) return "agents";
  return null;
}

/**
 * Every quantity a line about this recap may state, each with its kind and how the story writes it: `count`,
 * `pct` (0 to 100), `minutes`, `clock` (minutes past midnight), `date` (YYYY-MM-DD), `month` (YYYY-MM), `ratio` and
 * `trend` (grew, steady or eased).
 * The smarter mode's facts and the check that holds an agent's line to them read this one list.
 */
export function factsOf(recap, m = measuresOf(recap)) {
  const facts = [];
  const has = (v) => typeof v === "number" && Number.isFinite(v);
  const put = (id, kind, value, text) => facts.push({ id, kind, value, text, who: whoOf(id) });
  const count = (id, v) => has(v) && put(id, "count", Math.round(v), int(v));
  const share = (id, v) => has(v) && put(id, "pct", Math.round(clamp(v) * 1000) / 10, pct(v));
  const mins = (id, v, as = duration) => has(v) && put(id, "minutes", v, as(v));
  const hour = (id, h) => has(h) && h >= 0 && put(id, "clock", h * 60, clock(h));
  const at = (id, iso) => {
    const x = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/.exec(typeof iso === "string" ? iso : "");
    if (!x) return;
    put(`${id}.time`, "clock", Number(x[2]) * 60 + Number(x[3]), `${x[2]}:${x[3]}`);
    date(`${id}.date`, x[1]);
  };
  const date = (id, d) => {
    if (typeof d !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(d)) return;
    put(id, "date", d.slice(0, 10), dayOf(d));
    put(`${id}.month`, "month", d.slice(0, 7), monthOf(d));
  };
  const run = (id, r) => {
    if (!r || !(num(r.minutes) > 0)) return;
    mins(`${id}.minutes`, num(r.minutes));
    mins(`${id}.minutesAlone`, Math.min(num(r.minutes), num(r.minutesAlone)));
    count(`${id}.toolCalls`, num(r.toolCalls));
    at(`${id}.startedAt`, r.startedAt);
    at(`${id}.endedAt`, r.endedAt);
    if (has(r.maxParallel)) {
      count(`${id}.maxParallel`, r.maxParallel);
      count(`${id}.others`, Math.max(0, r.maxParallel - 1));
    }
    const calls = sum(list(r.toolMix).map((x) => x.calls));
    for (const x of list(r.toolMix)) {
      count(`${id}.calls.${x.kind}`, num(x.calls));
      share(`${id}.share.${x.kind}`, num(x.calls) / Math.max(1, calls));
    }
  };

  const t = recap?.totals ?? {};
  count("prompts", t.prompts);
  count("sessions", t.sessions);
  count("subagents", t.subagentSessions);
  count("agentStartedSessions", t.agentStartedSessions);
  count("toolCalls", t.toolCalls);
  count("activeDays", t.activeDays);
  count("projects", t.projects);
  count("workDays", m.workDays);
  mins("worked", m.minutes, hours);
  mins("alone", m.alone, hours);
  mins("present", m.minutes - m.alone, hours);
  mins("overnight", m.overnight, hours);
  mins("summed", num(recap?.agentWork?.minutesSummed), hours);
  share("aloneShare", m.minutes > 0 ? m.aloneShare : null);
  share("presentShare", m.minutes > 0 ? 1 - m.aloneShare : null);
  share("nightShare", m.alone > 0 ? m.nightShare : null);
  share("awayShare", m.awayShare);
  share("weekendAlone", m.alone > 0 ? m.weekendAlone : null);
  share("weekendPrompts", m.prompts > 0 ? m.weekendPrompts : null);
  hour("promptHour", m.promptHour);
  hour("aloneHour", m.aloneHour);
  facts.push(...fixedFacts());

  count("runs", m.runs);
  mins("runs.median", m.runs ? m.medianRun : null);
  mins("runs.p90", m.runs ? m.p90Run : null);
  share("runs.short", m.shortRuns);
  count("runs.perDay", m.runsPerDay);
  count("runs.mostlyAlone", m.mostlyAlone);
  count("stops", m.stops);
  share("stops.share", m.stopShare);
  if (m.stops > 0) count("stops.oneIn", m.runs / m.stops);
  mins("stops.median", m.stops > 0 ? m.medianStopped : null);
  count("interruptions", m.interruptions);
  if (m.stopMonth) {
    count("interruptions.busiestMonth", m.stopMonth.count);
    put("interruptions.busiestMonth.month", "month", m.stopMonth.month, monthOf(m.stopMonth.month));
  }
  share("interruptions.rate", num(recap?.trust?.interruptions?.rate));
  list(recap?.agentWork?.runs?.bins).forEach((b, k) => count(`runs.bin${k}`, num(b?.runs)));
  run("longestRun", m.longest);
  run("standout.unattended", m.standout.unattended);
  run("standout.overnight", m.standout.overnight);

  count("peak", m.peak);
  count("typical", m.typical);
  count("peakDays", m.peakDays);
  count("sessions.typicalDay", m.sessionsTypical);
  count("sessions.peakDay", m.sessionsPeakDay);
  count("sessions.peakDay.started", num(recap?.fleet?.peakDay?.startedByAgents));
  share("startedShare", m.minutes > 0 ? m.startedShare : null);
  count("deepest", m.deepest);
  at("peak.at", recap?.fleet?.peakParallel?.at);
  at("latestNight", recap?.rhythm?.latestNight?.at);
  date("busiestDay", recap?.rhythm?.busiestDay?.date);
  count("busiestDay.prompts", num(recap?.rhythm?.busiestDay?.prompts));

  count("stretches", m.stretches);
  mins("stretches.minutes", m.stretchMinutes, hours);
  share("stretches.share", m.alone > 0 ? m.stretchShare : null);
  mins("stretches.median", m.stretches ? m.stretchMedian : null);
  list(recap?.agentWork?.unattended?.longest).forEach((x, k) => {
    mins(`stretch${k + 1}.minutes`, num(x?.minutes));
    mins(`stretch${k + 1}.overnight`, num(x?.minutesOvernight));
    count(`stretch${k + 1}.sessions`, num(x?.sessions));
    count(`stretch${k + 1}.maxParallel`, num(x?.maxParallel));
    count(`stretch${k + 1}.toolCalls`, num(x?.toolCalls));
    at(`stretch${k + 1}.startedAt`, x?.startedAt);
    at(`stretch${k + 1}.endedAt`, x?.endedAt);
  });

  share("topAlone.share", m.topAlone?.share);
  share("topPrompts.share", m.topPrompts?.share);
  count("chapters", m.chapters);
  count("leadChanges", m.leadChanges);
  for (const c of list(recap?.timeline?.chapters)) {
    put(`chapter.${c.month}`, "month", c.month, monthOf(c.month));
    count(`chapter.${c.month}.prompts`, num(c.prompts));
  }
  list(recap?.projects).forEach((p, k) => {
    count(`project${k + 1}.prompts`, num(p.prompts));
    count(`project${k + 1}.sessions`, num(p.sessions));
    mins(`project${k + 1}.minutes`, num(p.minutes), hours);
    mins(`project${k + 1}.minutesAlone`, num(p.minutesAlone), hours);
    date(`project${k + 1}.first`, p.firstActivity);
    date(`project${k + 1}.last`, p.lastActivity);
  });
  const ship = recap?.shipping ?? {};
  count("commits", num(ship.commitsByAgents));
  count("pullRequests", num(ship.pullRequestsOpened));
  count("testRuns", num(ship.testRuns));
  count("filesEdited", num(ship.filesEdited));

  if (m.arc) {
    for (const [side, mo] of [["first", m.arc.first], ["last", m.arc.last]]) {
      put(`year.${side}`, "month", mo.key, MONTHS[mo.m]);
      put(`year.${side}.ratio`, "ratio", Math.round(mo.ratio * 10) / 10, (Math.round(mo.ratio * 10) / 10).toFixed(1));
      count(`year.${side}.maxParallel`, mo.maxParallel);
      mins(`year.${side}.longestRun`, mo.longestRunMinutes);
    }
    share("year.first.alone", m.arc.aloneFirst);
    share("year.last.alone", m.arc.aloneLast);
    // Which way each of the year's arcs went, for a line that says one grew, eased or held steady.
    put("year.trend", "trend", m.arc.ratio, m.arc.ratio);
    put("year.parallel", "trend", m.arc.parallel, m.arc.parallel);
    if (m.arc.alone) put("year.alone", "trend", m.arc.alone, m.arc.alone);
  }
  date("period.from", recap?.period?.from);
  date("period.to", recap?.period?.to);
  date("firstActivity", recap?.period?.firstActivity);
  date("lastActivity", recap?.period?.lastActivity);
  date("promptsFrom", m.promptsFrom);
  date("workFrom", m.workFrom);
  for (const y of new Set([recap?.period?.from, recap?.period?.to].map((d) => String(d ?? "").slice(0, 4)).filter((y) => /^\d{4}$/.test(y)))) put(`year.${y}`, "count", Number(y), y);
  return facts;
}

/**
 * How strongly the year follows each thread, 0 to 1: how far the person's own measure stands from an even spread or
 * from their own usual. A thread whose sentence the year would contradict scores 0, whatever the measure.
 */
export function threadsOf(m) {
  const has = (v) => v !== null && v !== undefined;
  const worked = m.minutes > 0;
  // A fleet the agents assembled themselves is the Dispatcher's story, not the Conductor's.
  const own = 1 - clamp(m.startedShare);
  const scores = {
    night: worked && m.overnight >= 120 && m.nightShare >= 0.3 ? clamp((m.nightShare - 0.2) / 0.4) : 0,
    leash: has(m.stretchShare) && m.stretchMinutes >= 180 && m.longestStretch >= 90 ? clamp((m.stretchShare - 0.3) / 0.5) * (1 - clamp(num(m.stopShare) / 0.2)) : 0,
    reins: has(m.stopShare) && m.stops >= 5 && m.stopShare >= 0.04 ? clamp(m.stopShare / 0.15) : 0,
    dispatch: worked && (m.startedShare >= 0.2 || m.deepest >= 3) ? Math.max(clamp(m.startedShare / 0.5), 0.7 * clamp(m.startedShare / 0.5) + 0.3 * clamp((m.deepest - 1) / 3)) : 0,
    spike: m.peak >= 4 && m.typical > 0 && m.peak >= 3 * m.typical ? own * clamp((m.peak / m.typical - 2) / 4) : 0,
    fleet: m.peak >= 3 && m.typical >= 2 ? own * clamp((m.typical - 1) / 3) : 0,
    shift: m.arc ? clamp((m.arc.times - 2) / 2) : 0,
    haul: has(m.p90Run) && m.p90Run >= 45 && m.medianRun >= 8 ? clamp(m.p90Run / 120) : 0,
    sprint: has(m.shortRuns) && m.runs >= 50 && m.medianRun < 2 && has(m.runsPerDay) ? clamp(m.shortRuns) * clamp(m.runsPerDay / 30) : 0,
    relay: has(m.stretchShare) && m.alone >= 120 && m.stretchShare <= 0.25 ? clamp((0.4 - m.stretchShare) / 0.4) * clamp(m.aloneShare / 0.3) : 0,
    // Staying close is the quieter habit: a strong one of any other kind leads instead.
    close: worked && m.minutes >= 120 && m.aloneShare <= 0.3 ? 0.85 * clamp((0.45 - m.aloneShare) / 0.4) : 0,
    // With most of the year's prompts off the agents' record, a habit read from the rest is thin: the record leads.
    ledger: worked && m.partial && m.chapters >= 4 ? clamp((m.unrecorded - 0.6) / 0.25) : 0,
    prompts: !worked && m.prompts > 0 ? 1 : 0,
    even: 0.05,
  };
  return THREADS.map((id) => ({ id, score: Math.round(scores[id] * 1000) / 1000 })).sort((a, b) => b.score - a.score || THREADS.indexOf(a.id) - THREADS.indexOf(b.id));
}

/**
 * The run Scene 3 shows. The thread picks it: a year that turns on the night shows the run with the most overnight
 * minutes alone, a year of long leashes the run most alone, and every other year its longest run.
 */
export function spotlightOf(recap, threadId = synthesize(recap).threadId) {
  const aw = recap?.agentWork ?? {};
  const longest = aw.longestRun;
  const s = aw.standoutRuns ?? {};
  const fit = (run) => run && num(run.minutes) >= 1 && typeof run.startedAt === "string";
  if (threadId === "night" && fit(s.overnight)) return { kind: "overnight", run: s.overnight };
  if ((threadId === "leash" || threadId === "night") && fit(s.unattended) && num(longest?.minutesAlone) * 2 <= num(longest?.minutes)) return { kind: "unattended", run: s.unattended };
  return { kind: "longest", run: longest };
}

const ROW = {
  night: (m) => ["Overnight hours alone", duration(m.overnight)],
  leash: (m) => ["Longest stretch alone", duration(m.longestStretch)],
  relay: (m) => ["Stretches of 30 min alone", int(m.stretches)],
  close: (m) => ["With you there", pct(1 - m.aloneShare)],
  reins: (m) => ["Interruptions", int(m.interruptions)],
  fleet: (m) => ["At once on a typical day", String(Math.round(m.typical))],
  spike: (m) => ["At once on a typical day", String(Math.round(m.typical))],
  dispatch: (m) => ["Deepest chain", String(m.deepest)],
  sprint: (m) => ["Runs a day", String(Math.round(m.runsPerDay))],
  haul: (m) => ["Typical run", duration(m.medianRun)],
  shift: (m) => (m.arc.alone && m.arc.alone !== "steady"
    ? [`Time alone, ${MONTHS[m.arc.first.m]} to ${MONTHS[m.arc.last.m]}`, `${pct(m.arc.aloneFirst)} to ${pct(m.arc.aloneLast)}`]
    : [`Most at once, ${MONTHS[m.arc.first.m]} to ${MONTHS[m.arc.last.m]}`, `${int(m.arc.first.maxParallel)} to ${int(m.arc.last.maxParallel)}`]),
  ledger: (m) => ["Months of prompts", int(m.chapters)],
};

/**
 * The rows under the constellation's name: the measurements that earned it, then one from the thread when it tells
 * of something the name does not, so the ending holds the name against the year's other habit. Three rows at most,
 * and the thread's is always one of them.
 */
export function evidenceOf(recap, threadId = synthesize(recap).threadId, m = measuresOf(recap)) {
  const own = list(recap?.archetype?.evidence).filter((e) => e?.label && e?.value).map((e) => ({ label: String(e.label), value: String(e.value) }));
  const made = ROW[threadId]?.(m);
  if (!made || own.some((e) => e.label === made[0])) return own;
  if (threadId === "reins" && m.interruptions === 0) return own;
  return [...own.slice(0, 2), { label: made[0], value: made[1] }];
}

/**
 * Lines a scene can carry, the thread's own first. Each is `[text, personal, facts]`: `facts` names what it states,
 * and no two notes in one story state the same thing.
 */
function candidates(m, t) {
  const out = Object.fromEntries(NOTE_SCENES.map((s) => [s, []]));
  const add = (scene, when, text, facts, personal = false, lead = false) => {
    if (!when) return;
    const line = { text: typeof text === "function" ? text() : text, facts, personal };
    if (lead) out[scene].unshift(line);
    else out[scene].push(line);
  };
  const on = (...ids) => ids.includes(t);
  const has = (v) => v !== null && v !== undefined;
  const worked = m.minutes > 0;
  const stretchy = has(m.stretches);

  add("sky", on("night") && m.overnight > 0, () => `${pct(m.nightShare)} of those hours fell between midnight and 06:00.`, ["nightShare"], false, true);
  add("sky", on("leash") && stretchy && m.stretches > 0, () => `${pct(m.stretchShare)} of it came in stretches of 30 minutes or more.`, ["stretchShare"], false, true);
  add("sky", on("relay") && stretchy, () => (m.stretches === 0 ? "It came in short pieces: none reached 30 minutes." : `It came in short pieces: ${int(m.stretches)} reached 30 minutes.`), ["stretches"], false, true);
  add("sky", on("close") && worked, () => `You were there for ${pct(1 - m.aloneShare)} of the time they worked.`, ["aloneShare"], false, true);
  add("sky", on("reins") && m.stops > 0, () => `About 1 run in ${int(m.runs / m.stops)} ended with you stopping it.`, ["stopShare"], false, true);
  add("sky", on("fleet") && m.typical >= 2, () => `On a typical working day ${Math.round(m.typical)} ran at once.`, ["typical"], false, true);
  add("sky", on("spike") && m.typical > 0, () => `A typical day peaked at ${Math.round(m.typical)}; one day reached ${int(m.peak)} at once.`, ["typical", "peak"], false, true);
  add("sky", on("dispatch") && m.startedShare > 0, () => `Agents started ${pct(m.startedShare)} of the sessions not started by a script.`, ["startedShare"], false, true);
  add("sky", on("sprint") && has(m.runsPerDay), () => `They made about ${int(m.runsPerDay)} runs on a working day.`, ["runsPerDay"], false, true);
  add("sky", on("haul") && has(m.p90Run), () => `One run in ten lasted ${duration(m.p90Run)} or longer.`, ["p90Run"], false, true);
  add("sky", on("shift") && m.arc?.alone && m.arc.alone !== "steady", () => `Their share of time alone went from ${pct(m.arc.aloneFirst)} to ${pct(m.arc.aloneLast)}.`, ["arcAlone"], false, true);
  add("sky", on("shift") && m.arc && !m.arc.comparable && m.arc.parallel !== "steady", () => `From ${int(m.arc.first.maxParallel)} at once in ${MONTHS[m.arc.first.m]} to ${int(m.arc.last.maxParallel)} in ${MONTHS[m.arc.last.m]}.`, ["arcParallel"]);
  add("sky", m.chapters >= 2 && (!worked || m.partial), () => `Your prompts run across ${int(m.chapters)} months of the year.`, ["chapters"], false, on("ledger"));
  add("sky", worked && m.alone > 0 && m.alone < m.minutes, () => `That is ${pct(m.aloneShare)} of all the time they worked.`, ["aloneShare"]);
  add("sky", worked && m.workDays > 0, () => `They worked on ${int(m.workDays)} ${plural(m.workDays, "day", "days")} of the year.`, ["workDays"]);

  add("clock", has(m.awayShare) && m.awayShare >= 0.2 && on("night", "leash"), () => `${pct(m.awayShare)} of their time alone fell in hours you rarely prompt.`, ["awayShare"], false, true);
  add("clock", m.alone > 0 && Math.abs(m.weekendAlone - m.weekendPrompts) >= 0.1, () => `Weekends: ${pct(m.weekendAlone)} of their time alone, ${pct(m.weekendPrompts)} of your prompts.`, ["weekend"]);
  add("clock", has(m.awayShare) && m.awayShare > 0, () => `${pct(m.awayShare)} of their time alone fell in hours you rarely prompt.`, ["awayShare"]);
  // The clock's own hero is the busiest hour, so its note never just repeats it.
  add("clock", m.activeDays > 0, () => `${int(m.activeDays)} active ${plural(m.activeDays, "day", "days")} across the year.`, ["activeDays"]);

  const spot = t ? spotlightOfThread(m, t) : { kind: "longest", run: m.longest };
  const run = spot.run ?? {};
  const mix = list(run.toolMix);
  const calls = sum(mix.map((x) => x.calls));
  add("out", spot.kind !== "longest" && m.longestRun > 0, () => `Their longest run of all took ${duration(m.longestRun)}${m.longestRunAlone * 2 <= m.longestRun ? ", mostly with you there" : ""}.`, ["longestRun"], false, true);
  add("out", has(m.p90Run) && m.p90Run >= 1 && num(run.minutes) > m.p90Run * 1.5, () => `Nine runs in ten ended within ${duration(m.p90Run)}.`, ["p90Run"], false, on("haul", "sprint", "relay"));
  add("out", calls >= 5 && mix[0], () => `Of its ${int(calls)} tool calls, ${pct(share(mix[0].calls, calls))} were ${KIND_WORDS[mix[0].kind] ?? "other tools"}.`, ["runMix"]);
  add("out", num(run.maxParallel) >= 2, () => `${int(run.maxParallel - 1)} other ${plural(run.maxParallel - 1, "session was", "sessions were")} working alongside it at its busiest.`, ["runParallel"]);
  add("out", run.endedBy === "stop", "It ended when you stopped it.", ["runEnd"]);
  add("out", run.endedBy === "prompt", "It ended with your next prompt.", ["runEnd"]);
  add("out", run.endedBy === "quiet", "It finished on its own and went quiet.", ["runEnd"]);

  add("fleet", on("spike") && m.peakDays > 0, () => `Only ${int(m.peakDays)} ${plural(m.peakDays, "day", "days")} reached half that peak.`, ["peakDays"], false, true);
  add("fleet", m.typical > 0 && m.peak >= 2 * m.typical && m.peak >= 2 && !on("spike", "fleet"), () => `A typical working day peaked at ${Math.round(m.typical)}; this one reached ${int(m.peak)}.`, ["typical"]);
  add("fleet", Math.round(m.typical) >= 2 && Math.round(m.typical) !== m.peak && !on("spike", "fleet"), () => `A typical working day peaked at ${Math.round(m.typical)} at once.`, ["typical"]);
  add("fleet", m.sessionsTypical > 0 && m.sessionsPeakDay > 0 && m.sessionsPeakDay >= 1.5 * m.sessionsTypical, () => `A typical working day had ${int(m.sessionsTypical)} ${plural(m.sessionsTypical, "session", "sessions")}.`, ["sessionsTypical"]);
  add("fleet", m.peak >= 2 && m.peakDays > 0, () => `${int(m.peakDays)} of ${int(m.workDays)} working days reached half that peak.`, ["peakDays"]);
  add("fleet", m.peak === 1 && m.workDays > 1, () => `${int(m.workDays)} working days, each one agent at a time.`, ["workDays"]);

  const oftenStops = on("reins") || num(m.stopShare) >= 0.04;
  add("trust", oftenStops && m.stops > 0 && m.medianStopped >= 1, () => `You typically stepped in ${duration(m.medianStopped)} into a run.`, ["medianStopped"], false, true);
  add("trust", oftenStops && m.stops > 0 && m.medianStopped < 1, "You typically stepped in within a minute of a run starting.", ["medianStopped"], false, true);
  add("trust", has(m.stops) && m.stops > 0, () => `About 1 run in ${int(m.runs / m.stops)} ended with you stopping it.`, ["stopShare"]);
  add("trust", m.stopMonth && m.interruptions >= 4 && m.stopMonth.count * 2 >= m.interruptions, () => `${int(m.stopMonth.count)} of the ${int(m.interruptions)} came in ${monthOf(m.stopMonth.month)}.`, ["stopMonth"]);
  add("trust", has(m.mostlyAlone) && m.mostlyAlone > 0 && m.mostlyAlone < m.runs * 0.9, () => `${int(m.mostlyAlone)} of ${int(m.runs)} runs had you away for most of them.`, ["mostlyAlone"]);
  add("trust", has(m.runs) && m.runs > 0 && has(m.p90Run) && m.p90Run >= 1, () => `Nine runs in ten were over within ${duration(m.p90Run)}.`, ["p90Run"]);

  const drift = m.chapterFirst?.label && m.chapterLast?.label && m.chapterFirst.label !== m.chapterLast.label && m.chapterFirst.month !== m.chapterLast.month;
  add("built", drift, () => `Your prompts moved from ${m.chapterFirst.label} to ${m.chapterLast.label}.`, ["drift"], true, on("prompts", "shift", "ledger"));
  add("built", on("ledger") && m.leadChanges > 0, () => `Your main project changed ${int(m.leadChanges)} ${plural(m.leadChanges, "time", "times")} in ${int(m.chapters)} months.`, ["drift"]);
  const apart = m.topAlone?.label && m.topPrompts?.label && m.topAlone.label !== m.topPrompts.label;
  add("built", apart, () => `Most prompts: ${m.topPrompts.label}. Most time alone: ${m.topAlone.label}.`, ["topProjects"], true);
  add("built", m.topAlone?.label && m.projects >= 2, () => `${m.topAlone.label} took ${pct(m.topAlone.share)} of their time alone.`, ["topAlone"], true);
  add("built", m.topPrompts?.label && m.projects >= 2 && !m.topAlone, () => `${m.topPrompts.label} took ${pct(m.topPrompts.share)} of your prompts.`, ["topPrompts"], true);
  add("built", apart, "You prompted most in one project; they ran alone most in another.", ["topProjects"]);
  add("built", m.topAlone && m.projects >= 2, () => `One project took ${pct(m.topAlone.share)} of their time alone.`, ["topAlone"]);
  add("built", m.leadChanges > 0 && m.chapters >= 3, () => `Your main project changed ${int(m.leadChanges)} ${plural(m.leadChanges, "time", "times")} in ${int(m.chapters)} months.`, ["drift"]);
  add("built", m.topPrompts && m.projects >= 2, () => `One project took ${pct(m.topPrompts.share)} of your prompts.`, ["topPrompts"]);
  add("built", m.partial && m.workFrom && m.promptsFrom && m.promptsFrom < m.workFrom, () => `Prompts go back to ${dayOf(m.promptsFrom)}; agent records to ${dayOf(m.workFrom)}.`, ["coverage"]);

  const close = {
    night: () => (m.promptHour >= 6 ? "They kept the night; you kept the day." : `The small hours were theirs: ${hours(m.overnight)} without you.`),
    leash: () => m.longestStretch > 0 && `You stayed away up to ${duration(m.longestStretch)} at a stretch.`,
    reins: () => m.interruptions > 0 && `A hand on the reins: you stepped in ${int(m.interruptions)} ${plural(m.interruptions, "time", "times")}.`,
    dispatch: () => (m.deepest >= 3 ? `Your agents did their own hiring: chains ${int(m.deepest)} agents deep.` : m.startedShare > 0 && "Your agents did much of their own hiring."),
    spike: () => "One big day set the mark; the rest ran far quieter.",
    fleet: () => "Several at once was your everyday, not your exception.",
    haul: () => "Long runs were your pattern, not your exception.",
    sprint: () => has(m.shortRuns) && `Quick turns were the pattern: ${pct(m.shortRuns)} of runs under 2 min.`,
    relay: () => (m.stretches === 0 ? "Short hand-offs throughout: back within the half hour each time." : "Short hand-offs were the pattern: you were rarely gone for long."),
    close: () => `You rarely left them: there for ${pct(1 - m.aloneShare)} of their hours.`,
    shift: () => (m.arc?.alone === "grew" ? "The year's change: more of their work ran without you." : m.arc?.parallel === "grew" ? (m.arc.alone !== "steady" ? "The year's change: more of them at once." : m.arc.aloneLast > 0 ? "The year's change: more at once, the same share without you." : "The year's change: more at once, and still none of it alone.") : m.arc?.alone === "eased" ? "The year's change: you came closer to their work." : "The year's change: fewer at once."),
    ledger: () => m.workFrom && `A year of prompts; their work on record since ${dayOf(m.workFrom)}.`,
    prompts: () => "Your prompts are all on record; their work is not.",
    even: () => worked && "No one habit ruled the year; it ran even.",
  }[t]?.();
  add("constellation", Boolean(close), close, ["thread"]);
  return out;
}

/** `spotlightOf` from measures alone, for the lines that speak about the run Scene 3 shows. */
function spotlightOfThread(m, t) {
  return spotlightOf({ agentWork: { longestRun: m.longest, standoutRuns: m.standout } }, t);
}

/** Whether `text` states `figure` whole: "7" in "Only 7 days", not in "17", "7:00" or "7.5". */
const states = (text, figure) => new RegExp(`(?<![\\p{N}:.,])${figure.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{N}:]|[.,]\\p{N})`, "u").test(text);

/** Each scene's note: the first line of its pool that fits, brings no fact a note before it did, and states no number its scene shows. */
function pickNotes(m, t, facts) {
  const pool = candidates(m, t);
  const said = new Set();
  const notes = {};
  for (const scene of NOTE_SCENES) {
    const shown = facts.filter((f) => SCENE_STATES[scene].some((id) => f.id === id || f.id.startsWith(`${id}.`))).map((f) => f.text);
    const fits = pool[scene].filter((l) => l.text && l.text.length <= NOTE_MAX && !l.facts.some((f) => said.has(f)) && !shown.some((x) => states(l.text, x)));
    const line = fits[0] ?? null;
    const safe = line?.personal ? (fits.find((l) => !l.personal) ?? null) : null;
    notes[scene] = line && { text: line.text, personal: line.personal, ...(line.personal && { safe: safe?.text ?? null }) };
    for (const f of line?.facts ?? []) said.add(f);
    for (const f of safe?.facts ?? []) said.add(f);
  }
  return notes;
}

const THESIS = {
  night: (m) => `${m.promptHour >= 6 ? "You worked by day and left the night to your agents" : "The small hours belonged to your agents"}: ${pct(m.nightShare)} of their ${hours(m.alone)} alone fell between midnight and 06:00.`,
  leash: (m) => `You set your agents going and stayed away: ${pct(m.stretchShare)} of their time alone came in stretches of 30 minutes or more, the longest ${duration(m.longestStretch)}.`,
  reins: (m) => `You kept a hand on the reins: about 1 run in ${int(m.runs / m.stops)} ended with you stopping it${m.medianStopped >= 1 ? `, typically ${duration(m.medianStopped)} in` : ""}.`,
  dispatch: (m) => `Your agents did their own hiring: other agents started ${pct(m.startedShare)} of the sessions not started by a script${m.deepest >= 3 ? `, in chains up to ${int(m.deepest)} agents deep` : ""}.`,
  spike: (m) => `One day set your mark: ${int(m.peak)} agents at once, where a typical working day peaked at ${Math.round(m.typical)}.`,
  fleet: (m) => `Running several agents at once was your everyday: a typical working day peaked at ${Math.round(m.typical)}, the busiest at ${int(m.peak)}.`,
  haul: (m) => `Long runs were your pattern: one in ten lasted ${duration(m.p90Run)} or longer, and half lasted at least ${duration(m.medianRun)}.`,
  sprint: (m) => `You worked in quick turns: ${pct(m.shortRuns)} of ${int(m.runs)} runs were over in under 2 minutes, about ${int(m.runsPerDay)} runs on a working day.`,
  relay: (m) => `You handed work over in short pieces: of ${hours(m.alone)} your agents worked without you, ${m.stretches === 0 ? "none" : `only ${pct(m.stretchShare)}`} came in a stretch of 30 minutes or more.`,
  close: (m) => `You stayed close to your agents: you were there for ${pct(1 - m.aloneShare)} of the ${hours(m.minutes)} they worked.`,
  shift: (m) =>
    m.arc.alone && m.arc.alone !== "steady"
      ? `Your year changed: the share of their work that ran without you went from ${pct(m.arc.aloneFirst)} in ${MONTHS[m.arc.first.m]} to ${pct(m.arc.aloneLast)} in ${MONTHS[m.arc.last.m]}.`
      : `Your year changed: ${m.arc.comparable ? "across tools with complete records, " : ""}from ${int(m.arc.first.maxParallel)} ${plural(m.arc.first.maxParallel, "agent", "agents")} at once in ${MONTHS[m.arc.first.m]} to ${int(m.arc.last.maxParallel)} in ${MONTHS[m.arc.last.m]}${m.arc.alone !== "steady" ? "" : m.arc.aloneLast > 0 ? ", with the share of their work without you holding steady" : ", and you were there the whole time in both months"}.`,
  ledger: (m) => `Most of your year is on record as prompts alone: ${int(m.chapters)} months of them, with your agents' work kept only since ${dayOf(m.workFrom)}. In that time they worked ${hours(m.minutes)}, ${m.alone > 0 ? `${hours(m.alone)} of it without you` : "always with you there"}.`,
  prompts: (m) => `Your ${int(m.prompts)} ${plural(m.prompts, "prompt is", "prompts are all")} on record; the record of what your agents did with ${plural(m.prompts, "it", "them")} is gone.`,
  even: (m) => (m.minutes > 0 ? `No single habit ruled your year: your agents worked ${hours(m.minutes)}, ${m.alone > 0 ? `${hours(m.alone)} of that without you` : "always with you there"}.` : "There is not enough on record yet to say how you worked."),
};

/** "within 8 min", or "in under a minute": how long something took at most, as a phrase. */
const within = (minutes) => (minutes < 1 ? "in under a minute" : `within ${duration(minutes)}`);

/** How long the runs last, in a clause: the median and the ninth decile, or one length when they are the same. */
function spread(m) {
  if (duration(m.medianRun) === duration(m.p90Run)) return `nine in ten of their ${int(m.runs)} runs were over ${within(m.p90Run)}`;
  return `half of their ${int(m.runs)} runs were over ${within(m.medianRun)}, and nine in ten ${within(m.p90Run)}`;
}

/** What each habit looks like in this year's own numbers, for the Detail View: a title and one grounded sentence. */
function patternsOf(m, ranked) {
  const has = (v) => v !== null && v !== undefined;
  const cards = [];
  const add = (id, when, title, body, personal = false) => when && cards.push({ id, title, body: body(), personal, score: ranked.find((r) => r.id === id)?.score ?? 0 });
  add("hours", m.aloneHour >= 0 && m.promptHour >= 0, "Your hours and theirs", () => `You prompted most around ${clock(m.promptHour)}; your agents worked alone most around ${clock(m.aloneHour)}.${has(m.awayShare) ? ` ${pct(m.awayShare)} of their time alone fell in hours you rarely prompt.` : ""}`);
  add("night", m.alone > 0, "The night", () => (m.overnight > 0 ? `${hours(m.overnight)} of their time alone fell between midnight and 06:00, ${pct(m.nightShare)} of it.` : "None of their time alone fell between midnight and 06:00."));
  add("leash", has(m.stretches) && m.minutes > 0, "Time away", () => (m.stretches > 0 ? `${int(m.stretches)} ${plural(m.stretches, "stretch", "stretches")} of 30 minutes or more without you, ${hours(m.stretchMinutes)} in all; the longest ran ${duration(m.longestStretch)}.` : m.alone > 0 ? "No stretch of their work without you reached 30 minutes." : "They never worked alone."));
  add("haul", has(m.runs) && m.runs > 0, "How long a run lasts", () => `${capital(spread(m))}; the longest took ${duration(m.longestRun)}.`);
  add("reins", has(m.stops) && m.runs > 0, "Stepping in", () => (m.stops > 0 ? `${int(m.stops)} of ${int(m.runs)} runs ended with you stopping them${m.medianStopped >= 1 ? `, typically ${duration(m.medianStopped)} in` : ""}.` : m.partial ? "No run still on record ended with a stop." : `None of ${int(m.runs)} runs ended with a stop.`));
  add("fleet", m.peak >= 1 && m.workDays > 0, "How many at once", () => (m.peak === 1 ? "Your agents worked one at a time." : `${m.typical >= 2 ? `A typical working day peaked at ${Math.round(m.typical)} at once; the busiest` : "The busiest moment"} reached ${int(m.peak)}, and ${int(m.peakDays)} of ${int(m.workDays)} days reached half that.`));
  add("dispatch", m.minutes > 0 && (m.startedShare > 0 || m.subagents > 0), "Agents starting agents", () => `Other agents started ${pct(m.startedShare)} of the sessions not started by a script${m.subagents > 0 ? ` and ${int(m.subagents)} ${plural(m.subagents, "subagent", "subagents")}` : ""}; the deepest chain ran ${int(m.deepest)} agents deep.`);
  add("shift", m.arc && m.arc.times > 1, "How the year moved", () => {
    const a = m.arc;
    const alone = a.alone === null ? "" : a.alone !== "steady" ? ` The share of their work without you went from ${pct(a.aloneFirst)} to ${pct(a.aloneLast)}.` : a.aloneLast > 0 ? ` The share of their work without you held near ${pct(a.aloneLast)}.` : " In both months you were there the whole time.";
    return `From ${MONTHS[a.first.m]} to ${MONTHS[a.last.m]}, ${a.comparable ? "across tools with complete records, " : ""}the most at once went from ${int(a.first.maxParallel)} to ${int(a.last.maxParallel)}.${alone}`;
  });
  add("projects", Boolean(m.topPrompts?.label) && m.projects >= 2, "Where it went", () => (m.topAlone?.label && m.topAlone.label !== m.topPrompts.label ? `You prompted most in ${m.topPrompts.label}; your agents worked alone most in ${m.topAlone.label}.` : `${m.topPrompts.label} took ${pct(m.topPrompts.share)} of your prompts${m.topAlone ? ` and ${pct(m.topAlone.share)} of their time alone` : ""}.`), true);
  add("chapters", m.chapters >= 3 && Boolean(m.chapterFirst?.label) && Boolean(m.chapterLast?.label), "Month by month", () => (m.chapterFirst.label === m.chapterLast.label ? `${m.chapterFirst.label} led your prompts from ${monthOf(m.chapterFirst.month)} to ${monthOf(m.chapterLast.month)}.` : `Your prompts moved from ${m.chapterFirst.label} in ${monthOf(m.chapterFirst.month)} to ${m.chapterLast.label} in ${monthOf(m.chapterLast.month)}.`), true);
  return cards.sort((a, b) => b.score - a.score).map(({ score, ...card }) => card);
}

/** Two or three sentences: the thread, then the habits that stand next to it or against it. */
function portraitOf(m, ranked) {
  const t = ranked[0].id;
  const has = (v) => v !== null && v !== undefined;
  const out = [THESIS[t](m)];
  const second = [
    ["reins", () => t !== "reins" && has(m.stops) && m.stops > 0, () => `${int(m.stops)} of ${int(m.runs)} runs ended with you stopping them.`],
    ["runs", () => !["haul", "sprint"].includes(t) && has(m.p90Run) && m.runs > 0, () => `${capital(spread(m))}.`],
    ["fleet", () => !["fleet", "spike"].includes(t) && m.peak >= 2 && m.typical >= 2, () => `A typical working day peaked at ${Math.round(m.typical)} at once; the busiest reached ${int(m.peak)}.`],
    ["hours", () => t !== "night" && m.aloneHour >= 0 && m.promptHour >= 0 && m.aloneHour !== m.promptHour, () => `They worked alone most around ${clock(m.aloneHour)}; you prompted most around ${clock(m.promptHour)}.`],
    ["alone", () => !["close", "even", "relay", "prompts", "ledger"].includes(t) && m.minutes > 0, () => (m.alone > 0 ? `In all they worked ${hours(m.minutes)}, ${hours(m.alone)} without you.` : `In all they worked ${hours(m.minutes)}, always with you there.`)],
  ];
  for (const [, when, say] of second) {
    if (out.length >= 3) break;
    const s = when() ? say() : "";
    if (s) out.push(s);
  }
  if (out.length < 2 && m.promptHour >= 0) out.push(`You prompted most around ${clock(m.promptHour)}${m.chapters >= 2 ? `, across ${int(m.chapters)} months` : ""}.`);
  return out;
}

/**
 * The year's thread and everything told from it. Deterministic: the same recap gives the same thread, notes,
 * portrait, patterns, spotlight and evidence, on every surface.
 */
export function synthesize(recap) {
  const m = measuresOf(recap);
  const ranked = threadsOf(m);
  const threadId = ranked[0].id;
  return {
    threadId,
    threads: ranked,
    measures: m,
    notes: pickNotes(m, threadId, factsOf(recap, m)),
    portrait: portraitOf(m, ranked),
    patterns: patternsOf(m, ranked),
    spotlight: spotlightOfThread(m, threadId),
    evidence: evidenceOf(recap, threadId, m),
  };
}

/**
 * Projects as the person sees them: rows that share a display `group` (sibling agent workspaces, kept apart by the
 * engine for privacy) are one project, as the story's built scene merges them (`mergeProjectGroups`), and a row whose
 * label is a group's name joins it. For what the person is shown and the rules' own measures only: the facts and
 * everything an agent is sent stay one row per project key.
 */
export function projectGroups(projects) {
  const groups = new Set(list(projects).map((p) => p?.group).filter((g) => typeof g === "string" && g));
  const by = new Map();
  list(projects).forEach((p, k) => {
    const label = typeof p?.label === "string" ? p.label : "";
    const key = typeof p?.group === "string" && p.group ? `g:${p.group}` : groups.has(label) ? `g:${label}` : `i:${k}`;
    if (!by.has(key)) by.set(key, { label, prompts: 0, sessions: 0, minutes: 0, minutesAlone: 0 });
    const row = by.get(key);
    for (const field of ["prompts", "sessions", "minutes", "minutesAlone"]) row[field] += num(p?.[field]);
  });
  return [...by.values()];
}

/** A note as shown: with personal text hidden, a personal note gives way to its plain twin, or to nothing. */
export const noteText = (note, hide) => (!note ? null : note.personal && hide ? (note.safe ?? null) : note.text);
