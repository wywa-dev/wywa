//! How the person worked with their agents, beyond the totals: how runs end and how long they last, the runs that
//! stand out, and how many sessions ran each day. The analysis calls in here with what it already measured.

use crate::analysis::{median, round, Run};
use crate::authorship::Decision;
use crate::project::ProjectRef;
use crate::recap::{LongestRun, RunBin, RunEnds, RunStats, StandoutRuns, ToolUse, Unattended, UnattendedStretch};
use crate::ruleset::TOOL_KINDS;
use crate::session::SessionSummary;
use crate::time::{Clock, Minutes, Ms, MINUTE};
use std::collections::HashMap;

const RUN_TOOL_KINDS: usize = 200;
/// Run lengths, in minutes, that the recap counts runs under.
const RUN_BINS: [Option<u64>; 5] = [Some(2), Some(10), Some(30), Some(120), None];

/// What ended a run: the person's next prompt, the person stopping the agent, or the work going quiet.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum RunEnd {
    Prompt,
    Stop,
    #[default]
    Quiet,
}

impl RunEnd {
    pub fn id(self) -> &'static str {
        match self {
            RunEnd::Prompt => "prompt",
            RunEnd::Stop => "stop",
            RunEnd::Quiet => "quiet",
        }
    }
}

/// The value nine in ten are at or under, by nearest rank; `v` sorted ascending.
fn p90(v: &[f64]) -> f64 {
    if v.is_empty() {
        return 0.0;
    }
    v[(v.len() * 9).div_ceil(10) - 1]
}

pub fn tool_mix(tools: [u64; TOOL_KINDS.len()]) -> Vec<ToolUse> {
    let mut mix: Vec<ToolUse> = TOOL_KINDS.into_iter().zip(tools).filter(|(_, calls)| *calls > 0).map(|(kind, calls)| ToolUse { kind, calls }).collect();
    mix.sort_by(|a, b| b.calls.cmp(&a.calls));
    mix
}

/// Every tool call on record, by kind.
pub fn all_tools(ss: &[SessionSummary]) -> Vec<ToolUse> {
    let mut tools = [0u64; TOOL_KINDS.len()];
    for k in ss.iter().flat_map(|s| s.acts.iter().filter_map(|(_, act)| act.tool_kind())) {
        tools[k as usize] += 1;
    }
    tool_mix(tools)
}

/// The most sessions and subagents working at once between `a` and `b`.
pub fn parallel_in(ss: &[SessionSummary], a: Ms, b: Ms) -> u64 {
    let mut edges: Vec<(Ms, i32)> = Vec::new();
    for s in ss {
        for &(x, y) in s.intervals.iter().filter(|&&(x, y)| y >= a && x <= b) {
            edges.push((x.max(a), 1));
            edges.push((y.min(b), -1));
        }
    }
    edges.sort_by(|x, y| x.0.cmp(&y.0).then(y.1.cmp(&x.1)));
    let (mut live, mut most) = (0i32, 0i32);
    for (_, e) in edges {
        live += e;
        most = most.max(live);
    }
    most.max(0) as u64
}

/// The agent whose own sessions made up a piece of work, when its route's allowlist passed. Pi has no route here: the
/// recap is the same whatever the person chose for Pi.
pub fn route_of(s: &SessionSummary) -> Option<&'static str> {
    s.sample_route.then(|| s.source.id())
}

pub fn run_detail(r: &Run, ss: &[SessionSummary], refs: &[Option<ProjectRef>], clock: &Clock) -> LongestRun {
    let s = &ss[r.session];
    let end = r.start + r.ms;
    let mut tools = [0u64; TOOL_KINDS.len()];
    let kinds = || s.acts[r.acts.0..=r.acts.1].iter().filter_map(|(_, a)| a.tool_kind());
    for k in kinds() {
        tools[k as usize] += 1;
    }
    LongestRun {
        minutes: r.minutes(),
        minutes_alone: r.alone,
        tool_calls: r.tool_calls as u64,
        source: s.source.id().into(),
        started_at: clock.iso(r.start),
        ended_at: Some(clock.iso(end)),
        tool_kinds: kinds().map(|k| TOOL_KINDS[k as usize]).take(RUN_TOOL_KINDS).collect(),
        project_label: refs[r.session].as_ref().map(|p| p.label.clone()).unwrap_or_default(),
        tool_mix: tool_mix(tools),
        ended_by: Some(r.ended_by.id()),
        minutes_alone_overnight: r.overnight,
        max_parallel: parallel_in(ss, r.start, end),
        route: route_of(s),
    }
}

/// How long runs last and what ends them.
pub fn run_stats(runs: &[Run]) -> RunStats {
    let timed: Vec<&Run> = runs.iter().filter(|r| r.ms > 0).collect();
    let minutes = |r: &&Run| r.ms as f64 / MINUTE as f64;
    let mut all: Vec<f64> = timed.iter().map(minutes).collect();
    let mut stopped: Vec<f64> = timed.iter().filter(|r| r.ended_by == RunEnd::Stop).map(minutes).collect();
    let mut ends = RunEnds::default();
    let mut bins: Vec<RunBin> = RUN_BINS.iter().map(|&under_minutes| RunBin { under_minutes, runs: 0, minutes: 0, minutes_alone: 0 }).collect();
    let mut bin_ms = [0 as Ms; RUN_BINS.len()];
    let mut mostly_alone = 0u64;
    for r in &timed {
        match r.ended_by {
            RunEnd::Prompt => ends.prompt += 1,
            RunEnd::Stop => ends.stop += 1,
            RunEnd::Quiet => ends.quiet += 1,
        }
        let k = RUN_BINS.iter().position(|under| under.is_none_or(|m| r.ms < m as Ms * MINUTE)).unwrap();
        bins[k].runs += 1;
        bins[k].minutes_alone += r.alone;
        bin_ms[k] += r.ms;
        mostly_alone += (r.minutes() >= 1 && r.alone * 2 > r.minutes()) as u64;
    }
    for (bin, ms) in bins.iter_mut().zip(bin_ms) {
        bin.minutes = (ms as f64 / MINUTE as f64).round() as u64;
    }
    let median_minutes = round(median(&mut all), 1);
    RunStats {
        count: all.len() as u64,
        median_minutes,
        p90_minutes: round(p90(&all), 1),
        bins,
        ended_by: ends,
        median_stopped_minutes: round(median(&mut stopped), 1),
        mostly_alone,
    }
}

/// The run with the most minutes alone and the run with the most overnight minutes alone, each only when it is not
/// the longest run, which the recap already gives.
pub fn standouts(runs: &[Run], longest: Option<&Run>, ss: &[SessionSummary], refs: &[Option<ProjectRef>], clock: &Clock) -> StandoutRuns {
    let standout = |by: fn(&Run) -> u64| {
        let best = runs.iter().max_by(|a, b| by(a).cmp(&by(b)).then(a.ms.cmp(&b.ms)).then(b.start.cmp(&a.start)))?;
        (by(best) > 0 && !longest.is_some_and(|l| std::ptr::eq(l, best))).then(|| run_detail(best, ss, refs, clock))
    };
    StandoutRuns { unattended: standout(|r| r.alone), overnight: standout(|r| r.overnight) }
}

/// Sessions working on each day of the period, and of them those another agent started; a session counts once a day.
pub fn sessions_by_day(ss: &[SessionSummary], ds: &[Decision], n_days: usize, mut day_of: impl FnMut(Ms) -> Option<usize>) -> (Vec<u64>, Vec<u64>) {
    let mut all = vec![0u64; n_days];
    let mut started = vec![0u64; n_days];
    for (s, d) in ss.iter().zip(ds) {
        let mut counted: Option<usize> = None;
        for &(a, b) in &s.intervals {
            let (Some(first), Some(last)) = (day_of(a), day_of(b)) else { continue };
            for day in first.max(counted.map_or(0, |c| c + 1))..=last {
                all[day] += 1;
                started[day] += d.started_by_agents() as u64;
                counted = Some(day);
            }
        }
    }
    (all, started)
}

/// The least alone minutes that make an unattended stretch, and the most stretches the recap describes.
const STRETCH_MINUTES: u64 = 30;
const STRETCHES_SHOWN: usize = 12;

/// An unbroken stretch of alone minutes: first minute, last minute, alone minutes, of them overnight.
pub type Stretch = (Ms, Ms, u64, u64);

/// Every unattended stretch of 30 alone minutes or more. A pause in the work of up to `IDLE_GAP` joins two pieces; a
/// presence window between them never does.
pub fn alone_stretches(alone: &Minutes, present: &Minutes, night: &Minutes) -> Vec<Stretch> {
    let mut out = Vec::new();
    let mut cur: Option<(Ms, Ms, u64)> = None;
    let mut close = |c: Option<(Ms, Ms, u64)>| {
        if let Some((a, z, n)) = c.filter(|c| c.2 >= STRETCH_MINUTES) {
            out.push((a, z, n, night.count_in(a, z + MINUTE)));
        }
    };
    for t in alone.ones() {
        cur = match cur {
            Some((a, z, n)) if t - z == MINUTE || (t - z <= MINUTE + crate::session::IDLE_GAP && present.count_in(z + MINUTE, t) == 0) => Some((a, t, n + 1)),
            before => {
                close(before);
                Some((t, t, 1))
            }
        };
    }
    close(cur);
    out
}

pub fn stretch_detail(&(a, z, minutes, overnight): &Stretch, ss: &[SessionSummary], refs: &[Option<ProjectRef>], clock: &Clock) -> UnattendedStretch {
    let b = z + MINUTE - 1;
    let mut tools = [0u64; TOOL_KINDS.len()];
    let mut worked: HashMap<&str, Ms> = HashMap::new();
    let mut sessions = 0u64;
    let mut route: Option<Option<&'static str>> = None;
    for (s, project) in ss.iter().zip(refs) {
        let ms: Ms = s.intervals.iter().filter(|&&(x, y)| y >= a && x <= b).map(|&(x, y)| y.min(b) - x.max(a) + 1).sum();
        if ms == 0 {
            continue;
        }
        sessions += 1;
        let own = route_of(s);
        route = Some(if route.is_none_or(|r| r == own) { own } else { None });
        if let Some(p) = project.as_ref().filter(|p| !p.bucket) {
            *worked.entry(p.label.as_str()).or_default() += ms;
        }
        let from = s.acts.partition_point(|(t, _)| *t < a);
        for k in s.acts[from..].iter().take_while(|(t, _)| *t <= b).filter_map(|(_, act)| act.tool_kind()) {
            tools[k as usize] += 1;
        }
    }
    UnattendedStretch {
        started_at: clock.iso(a),
        ended_at: clock.iso(z + MINUTE),
        minutes,
        minutes_overnight: overnight,
        sessions,
        max_parallel: parallel_in(ss, a, b),
        tool_calls: tools.iter().sum(),
        tool_mix: tool_mix(tools),
        project_label: worked.into_iter().max_by(|x, y| x.1.cmp(&y.1).then(y.0.cmp(x.0))).map_or_else(String::new, |(l, _)| l.to_string()),
        route: route.flatten(),
    }
}

/// The stretches the person left their agents alone for half an hour or more: how many, how long in all, and the
/// longest, each with its sessions, tools and project.
pub fn unattended(stretches: &[Stretch], ss: &[SessionSummary], refs: &[Option<ProjectRef>], clock: &Clock) -> Unattended {
    let mut minutes: Vec<f64> = stretches.iter().map(|s| s.2 as f64).collect();
    let mut longest = stretches.to_vec();
    longest.sort_by(|a, b| b.2.cmp(&a.2).then(a.0.cmp(&b.0)));
    longest.truncate(STRETCHES_SHOWN);
    Unattended {
        stretches: stretches.len() as u64,
        minutes: stretches.iter().map(|s| s.2).sum(),
        minutes_overnight: stretches.iter().map(|s| s.3).sum(),
        median_minutes: round(median(&mut minutes), 1),
        longest: longest.iter().map(|s| stretch_detail(s, ss, refs, clock)).collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A short pause in the work joins two pieces of time alone into one stretch; a prompt between them never does,
    /// and a stretch under 30 minutes is none.
    #[test]
    fn stretches_join_across_a_pause_but_not_across_a_prompt() {
        let m = MINUTE;
        let mut alone = Minutes::new(0, 600 * m);
        let mut present = Minutes::new(0, 600 * m);
        let night = Minutes::new(0, 600 * m);
        alone.set(0, 20 * m - 1);
        alone.set(23 * m, 40 * m - 1);
        alone.set(100 * m, 120 * m - 1);
        present.set(121 * m, 125 * m);
        alone.set(126 * m, 146 * m - 1);
        let got: Vec<(Ms, u64)> = alone_stretches(&alone, &present, &night).iter().map(|s| (s.0, s.2)).collect();
        assert_eq!(got, vec![(0, 37)]);
    }
}

const CHAPTER_PROJECTS: usize = 3;

/// Each month's prompts and the projects most of them went to, from `(sent, project)` pairs in the period.
pub fn chapters<'a>(prompts: impl Iterator<Item = (Ms, Option<&'a str>)>, clock: &mut Clock) -> Vec<crate::recap::PromptChapter> {
    let mut months: std::collections::BTreeMap<String, (u64, HashMap<&'a str, u64>)> = std::collections::BTreeMap::new();
    for (ts, label) in prompts {
        let row = months.entry(clock.day(ts).format("%Y-%m").to_string()).or_default();
        row.0 += 1;
        if let Some(l) = label {
            *row.1.entry(l).or_default() += 1;
        }
    }
    months
        .into_iter()
        .map(|(month, (prompts, by_label))| {
            let mut projects: Vec<crate::recap::ChapterProject> = by_label.into_iter().map(|(l, prompts)| crate::recap::ChapterProject { label: l.to_string(), prompts }).collect();
            projects.sort_by(|a, b| b.prompts.cmp(&a.prompts).then(a.label.cmp(&b.label)));
            projects.truncate(CHAPTER_PROJECTS);
            crate::recap::PromptChapter { month, prompts, projects }
        })
        .collect()
}
