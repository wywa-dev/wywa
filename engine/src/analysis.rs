//! Turns session summaries and authorship decisions into the recap. It runs
//! on summaries, never on raw records.

use crate::archetype::{self, Features};
use crate::behaviour::{self, RunEnd};
use crate::authorship::{Decision, Prompt, PromptSource, Start, Tier};
use crate::event::SourceId;
use crate::model;
use crate::recap::*;
use crate::session::{Act, SessionSummary};
use crate::time::{ymd, Clock, Minutes, Ms, MINUTE};
use crate::timeline::MonthlyTimeline;
use chrono::NaiveDate;
use std::collections::{BTreeMap, HashMap, HashSet};

pub const PRESENCE_WINDOW_MINUTES: Ms = 5;
/// The most sessions drawn for the peak day.
const FLEET_MAX: usize = 500;
const PROJECTS_SHOWN: usize = 12;

pub struct Input<'a> {
    pub sessions: &'a [SessionSummary],
    pub decisions: &'a [Decision],
    pub orphan_prompts: &'a [Prompt],
    /// Of the orphan prompts from prompt history, when each was sent and the folder the history names.
    pub orphan_folders: &'a [(Ms, String)],
    /// Of the orphan prompts from imported prompt history, when each was sent and its precomputed project label.
    pub orphan_labels: &'a [(Ms, String)],
    pub from: NaiveDate,
    pub to: NaiveDate,
    pub home: String,
    pub engine: Engine,
    /// Homes read per source, and how many T3 Code records were read across merged machines.
    pub homes: [u64; SourceId::ALL.len()],
    /// Days each source keeps session records, by its settings.
    pub retention_days: [Option<u64>; SourceId::ALL.len()],
    pub t3_homes: u64,
    pub worktree_roots: &'a HashMap<String, String>,
    pub presence_window_minutes: Ms,
    pub skipped_records: u64,
    pub truncated_records: u64,
}

pub fn median(v: &mut [f64]) -> f64 {
    if v.is_empty() {
        return 0.0;
    }
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let n = v.len();
    if n % 2 == 1 {
        v[n / 2]
    } else {
        (v[n / 2 - 1] + v[n / 2]) / 2.0
    }
}

pub fn round(x: f64, places: i32) -> f64 {
    let p = 10f64.powi(places);
    (x * p).round() / p
}

pub fn ratio(a: u64, b: u64) -> f64 {
    if b == 0 {
        0.0
    } else {
        a as f64 / b as f64
    }
}

pub(crate) struct Run {
    pub ms: Ms,
    pub tool_calls: u32,
    pub start: Ms,
    pub session: usize,
    pub acts: (usize, usize),
    pub ended_by: RunEnd,
    /// Minutes of the run outside every presence window, and those of them between 00:00 and 06:00.
    pub alone: u64,
    pub overnight: u64,
}

impl Run {
    pub fn minutes(&self) -> u64 {
        (self.ms / MINUTE) as u64
    }
}

/// Stretches a session worked with no prompt or stop from the person: from
/// a prompt, or from the first record after a quiet gap, to the last record
/// before the next prompt, stop or gap. `stops` are the breaks that were the
/// person stopping the agent, sorted.
fn runs_of(i: usize, s: &SessionSummary, breaks: &[Ms], stops: &[Ms], out: &mut Vec<Run>) {
    let mut b = 0usize;
    let mut cur: Option<Run> = None;
    let mut prev: Option<(Ms, Act)> = None;
    let close = |cur: &mut Option<Run>, out: &mut Vec<Run>| {
        if let Some(r) = cur.take() {
            out.push(r);
        }
    };
    for (k, &(ts, act)) in s.acts.iter().enumerate() {
        let mut broke = false;
        let mut stopped = false;
        while b < breaks.len() && breaks[b] <= ts {
            broke = true;
            stopped |= stops.binary_search(&breaks[b]).is_ok();
            b += 1;
        }
        let gap = prev.is_some_and(|(pts, pa)| !pa.joins(ts - pts));
        if broke || gap || cur.is_none() {
            if let Some(r) = cur.as_mut() {
                r.ended_by = if stopped { RunEnd::Stop } else if broke && !gap { RunEnd::Prompt } else { RunEnd::Quiet };
            }
            close(&mut cur, out);
            let prompt = breaks.get(b.wrapping_sub(1)).copied().filter(|&t| broke && ts - t <= act.allowed_gap().max(crate::session::IDLE_GAP));
            let start = prompt.map_or(ts, |t| t.min(ts));
            cur = Some(Run { ms: 0, tool_calls: 0, start, session: i, acts: (k, k), ended_by: RunEnd::Quiet, alone: 0, overnight: 0 });
        }
        let r = cur.as_mut().unwrap();
        r.ms = ts - r.start;
        r.acts.1 = k;
        if act.tool_kind().is_some() {
            r.tool_calls += 1;
        }
        prev = Some((ts, act));
    }
    close(&mut cur, out);
}

fn depth(i: usize, ds: &[Decision], memo: &mut Vec<u8>) -> u8 {
    if ds[i].is_scripted() {
        return 1;
    }
    if memo[i] != 0 {
        return memo[i];
    }
    memo[i] = 2;
    let d = match ds[i].parent {
        Some(p) if p != i => depth(p, ds, memo).saturating_add(1),
        _ if ds[i].start == Start::Agent => 2,
        _ => 1,
    };
    memo[i] = d;
    d
}

fn session_sources(source: SourceId, decision: &Decision) -> [Option<PromptSource>; 2] {
    [Some(PromptSource::of(source)), (decision.tier == Tier::AppRecord).then_some(PromptSource::T3)]
}

pub struct Extra {
    pub behaviour: crate::dossier::Behaviour,
    pub alone_by_window: Vec<(Ms, u64)>,
    pub prompts_with_session: u64,
    /// The longest run's session and its records by kind, with its three
    /// longest gaps in minutes, for checking runs.
    pub longest_run_records: Option<(BTreeMap<&'static str, u64>, Vec<Ms>)>,
}

pub fn build(input: Input) -> (Recap, Extra) {
    let Input {
        sessions: ss,
        decisions: ds,
        orphan_prompts,
        orphan_folders,
        orphan_labels,
        from,
        to,
        home,
        engine,
        homes,
        retention_days,
        t3_homes,
        worktree_roots,
        presence_window_minutes,
        skipped_records,
        truncated_records,
    } = input;
    let mut clock = Clock::default();
    let from_ms = clock.start_of(from);
    let to_ms = clock.start_of(to.succ_opt().unwrap()) - 1;
    let n_days = (to - from).num_days() as usize + 1;
    let from_unix_day = from.signed_duration_since(NaiveDate::from_ymd_opt(1970, 1, 1).unwrap()).num_days();
    let day_from_unix = |unix_day: i64| -> Option<usize> {
        let d = unix_day - from_unix_day;
        (d >= 0 && (d as usize) < n_days).then_some(d as usize)
    };
    let day_index = |clock: &mut Clock, t: Ms| -> Option<usize> {
        day_from_unix(clock.unix_day(t))
    };

    let models = model::collect(ss);
    let mut monthly = MonthlyTimeline::new(from, to, from_ms, to_ms);

    let session_prompts: Vec<(usize, Prompt)> = ds.iter().enumerate().flat_map(|(i, d)| d.prompts.iter().map(move |p| (i, *p))).collect();
    let prompts_with_session = session_prompts.len() as u64;
    let mut all_prompts: Vec<Prompt> = session_prompts.iter().map(|(_, p)| *p).chain(orphan_prompts.iter().copied()).collect();
    all_prompts.retain(|p| p.ts >= from_ms && p.ts <= to_ms);
    all_prompts.sort_by_key(|p| p.ts);

    let mut by_weekday_hour = vec![vec![0u64; 24]; 7];
    let mut prompts_by_day = vec![0u64; n_days];
    let mut latest_night: Option<(u32, Ms)> = None;
    let mut prompt_first: BTreeMap<&'static str, Ms> = BTreeMap::new();
    let mut prompt_first_by_machine: BTreeMap<(&'static str, u32), Ms> = BTreeMap::new();
    let mut prompt_last: BTreeMap<&'static str, Ms> = BTreeMap::new();
    for p in &all_prompts {
        let (unix_day, wd, h, secs) = clock.parts(p.ts);
        by_weekday_hour[wd][h] += 1;
        if let Some(d) = day_from_unix(unix_day) {
            prompts_by_day[d] += 1;
            monthly.prompt(d, p.source);
        }
        if h < 5 && latest_night.is_none_or(|(s, _)| secs >= s) {
            latest_night = Some((secs, p.ts));
        }
        prompt_first.entry(p.source.id()).or_insert(p.ts);
        prompt_first_by_machine.entry((p.source.id(), p.machine)).or_insert(p.ts);
        prompt_last.insert(p.source.id(), p.ts);
    }
    // A session the merge kept once for identical copies on several machines was on each of them: its prompts count
    // for every one, whichever machine's copy was kept.
    for (i, p) in session_prompts.iter().filter(|(_, p)| p.ts >= from_ms && p.ts <= to_ms) {
        for &m in &ss[*i].also_on {
            let e = prompt_first_by_machine.entry((p.source.id(), m)).or_insert(p.ts);
            *e = (*e).min(p.ts);
        }
    }
    for &(session, prompt) in session_prompts.iter().filter(|(_, p)| p.source == PromptSource::T3) {
        if let Some(day) = day_index(&mut clock, prompt.ts) {
            monthly.prompt(day, PromptSource::of(ss[session].source));
        }
    }
    let day_date = |d: usize| from + chrono::Duration::days(d as i64);
    let busiest = (0..n_days).max_by(|&a, &b| prompts_by_day[a].cmp(&prompts_by_day[b]).then(b.cmp(&a))).filter(|&d| prompts_by_day[d] > 0);

    let window = presence_window_minutes * MINUTE;
    let mut work = Minutes::new(from_ms, to_ms);
    let mut summed = 0u64;
    let raw_local_refs = crate::project::labels_for(ss, ds, &home, worktree_roots);
    let has_imports = ss.iter().any(|s| s.precomputed_project.is_some());
    let refs: Vec<Option<crate::project::ProjectRef>> = if has_imports {
        ss.iter()
            .zip(&raw_local_refs)
            .map(|(s, local)| {
                if let Some(pre) = &s.precomputed_project {
                    pre.clone()
                } else {
                    local.clone().map(|mut r| {
                        r.key = crate::project::canonical_project_key(&r.key);
                        r
                    })
                }
            })
            .collect()
    } else {
        raw_local_refs.clone()
    };
    let orphan_refs = crate::project::folder_refs(orphan_folders.iter().map(|(_, f)| f.as_str()), ss, &raw_local_refs, &home);
    let mut project_work: HashMap<&str, Minutes> = HashMap::new();
    for (i, s) in ss.iter().enumerate() {
        let sources = session_sources(s.source, &ds[i]);
        summed += monthly.session(&s.intervals, sources);
        for &(a, b) in &s.intervals {
            work.set(a, b);
        }
        if let Some(p) = refs[i].as_ref() {
            let m = project_work.entry(p.key.as_str()).or_insert_with(|| Minutes::new(from_ms, to_ms));
            for &(a, b) in &s.intervals {
                m.set(a, b);
            }
        }
    }
    let presence_marks: Vec<Ms> = all_prompts.iter().map(|p| p.ts).chain(ds.iter().flat_map(|d| d.interruptions.iter().copied())).collect();
    let present_for = |w: Ms| {
        let mut m = Minutes::new(from_ms, to_ms);
        for &t in &presence_marks {
            m.set(t, t + w - 1);
        }
        m
    };
    let present = present_for(window);
    let alone = work.minus(&present);
    let alone_by_window: Vec<(Ms, u64)> = [2, 5, 10, 20].iter().map(|&w| (w, work.minus(&present_for(w * MINUTE)).count())).collect();

    let mut work_by_day = vec![(0u64, 0u64); n_days];
    let mut alone_grid = vec![vec![0u64; 24]; 7];
    let mut overnight = 0u64;
    let mut night = Minutes::new(from_ms, to_ms);
    for t in work.ones() {
        if let Some(d) = day_index(&mut clock, t) {
            work_by_day[d].0 += 1;
        }
    }
    for t in alone.ones() {
        let (unix_day, wd, h, _) = clock.parts(t);
        alone_grid[wd][h] += 1;
        if h < 6 {
            overnight += 1;
            night.set(t, t);
        }
        if let Some(d) = day_from_unix(unix_day) {
            work_by_day[d].1 += 1;
        }
    }

    let mut runs: Vec<Run> = Vec::new();
    for (i, s) in ss.iter().enumerate() {
        if ds[i].subagent || ds[i].is_scripted() {
            continue;
        }
        let mut breaks: Vec<Ms> = ds[i].prompts.iter().map(|p| p.ts).chain(ds[i].interruptions.iter().copied()).collect();
        breaks.sort();
        let mut stops = ds[i].interruptions.clone();
        stops.sort();
        runs_of(i, s, &breaks, &stops, &mut runs);
    }
    for r in runs.iter_mut().filter(|r| r.ms > 0) {
        let end = r.start + r.ms;
        r.alone = alone.count_in(r.start, end).min(r.minutes());
        r.overnight = night.count_in(r.start, end).min(r.alone);
    }
    let longest = runs.iter().max_by(|a, b| a.ms.cmp(&b.ms).then(b.start.cmp(&a.start)));
    let mut run_minutes: Vec<f64> = runs.iter().filter(|r| r.ms > 0).map(|r| r.ms as f64 / MINUTE as f64).collect();
    let median_run = median(&mut run_minutes);
    let longest_run = match longest {
        Some(r) => behaviour::run_detail(r, ss, &refs, &clock),
        None => LongestRun {
            minutes: 0,
            minutes_alone: 0,
            tool_calls: 0,
            source: ss.first().map_or("claude-code", |s| s.source.id()).into(),
            started_at: clock.iso(from_ms),
            ended_at: None,
            tool_kinds: Vec::new(),
            project_label: String::new(),
            tool_mix: Vec::new(),
            ended_by: None,
            minutes_alone_overnight: 0,
            max_parallel: 0,
            route: None,
        },
    };
    let stretches = behaviour::alone_stretches(&alone, &present, &night);
    let unattended = behaviour::unattended(&stretches, ss, &refs, &clock);
    let run_stats = behaviour::run_stats(&runs);
    let standout_runs = behaviour::standouts(&runs, longest, ss, &refs, &clock);
    let (sessions_by_day, agent_started_by_day) = behaviour::sessions_by_day(ss, ds, n_days, |t| day_index(&mut clock, t.clamp(from_ms, to_ms)));
    let longest_run_records = longest.map(|r| {
        let acts = &ss[r.session].acts[r.acts.0..=r.acts.1];
        let mut kinds: BTreeMap<&'static str, u64> = BTreeMap::new();
        for (_, a) in acts {
            *kinds.entry(match a {
                Act::Msg(_) => "message",
                Act::Start | Act::End => "turn",
                Act::Stop => "stop",
                Act::Tool(_) | Act::Done(_) => "tool",
                Act::Other => "other",
            }).or_insert(0) += 1;
        }
        let mut gaps: Vec<Ms> = acts.windows(2).map(|w| (w[1].0 - w[0].0) / MINUTE).collect();
        gaps.sort_by(|a, b| b.cmp(a));
        gaps.truncate(3);
        (kinds, gaps)
    });
    for r in &runs {
        if let Some(d) = day_index(&mut clock, r.start) {
            monthly.run(d, r.ms, r.start, session_sources(ss[r.session].source, &ds[r.session]));
        }
    }

    let mut corrections_by_day = vec![0u64; n_days];
    let mut corrections = 0u64;
    for (_, p) in &session_prompts {
        if p.correction {
            corrections += 1;
            if let Some(d) = day_index(&mut clock, p.ts) {
                corrections_by_day[d] += 1;
            }
        }
    }
    let mut interruptions_by_day = vec![0u64; n_days];
    let mut interruptions = 0u64;
    for t in ds.iter().filter(|d| !d.subagent).flat_map(|d| d.interruptions.iter()) {
        interruptions += 1;
        if let Some(d) = day_index(&mut clock, *t) {
            interruptions_by_day[d] += 1;
        }
    }

    let mut edges: Vec<(Ms, i32, [Option<PromptSource>; 2])> = Vec::new();
    for (s, d) in ss.iter().zip(ds) {
        let sources = session_sources(s.source, d);
        for &(a, b) in &s.intervals {
            edges.push((a, 1, sources));
            edges.push((b, -1, sources));
        }
    }
    edges.sort_by(|x, y| x.0.cmp(&y.0).then(x.1.cmp(&y.1)));
    let (mut live, mut peak, mut peak_at) = (0i32, 0i32, from_ms);
    let mut max_by_day = vec![0u64; n_days];
    let mut cur_day = 0usize;
    for (t, e, sources) in edges {
        let d = day_index(&mut clock, t).unwrap_or(if t < from_ms { 0 } else { n_days - 1 });
        while cur_day < d {
            cur_day += 1;
            max_by_day[cur_day] = max_by_day[cur_day].max(live.max(0) as u64);
        }
        monthly.edge(d, e, sources);
        live += e;
        max_by_day[d] = max_by_day[d].max(live.max(0) as u64);
        if live > peak {
            peak = live;
            peak_at = t;
        }
    }

    let mut memo = vec![0u8; ds.len()];
    let deepest = (0..ds.len()).map(|i| depth(i, ds, &mut memo)).max().unwrap_or(1).max(1) as u64;
    let peak_day = (peak > 0).then(|| clock.day(peak_at));
    let (peak_fleet, peak_ids, peak_scripted) = match peak_day {
        Some(day) => fleet_on(ss, ds, day, peak_at, &mut clock),
        None => (PeakDay { date: ymd(from), ..PeakDay::default() }, Vec::new(), 0),
    };

    let mut voices = [0u64; 3];
    let mut app_voices = 0u64;
    for d in ds {
        for k in 0..3 {
            voices[k] += d.voices[k];
        }
        if d.tier == Tier::AppRecord {
            app_voices += d.voices.iter().sum::<u64>();
        }
    }
    let all_voices: u64 = voices.iter().sum();

    let mut project_rows: HashMap<&str, (&str, Option<&str>, bool, u64, u64, Ms, Ms)> = HashMap::new();
    for (i, s) in ss.iter().enumerate() {
        let (Some(p), Some(a), Some(b)) = (refs[i].as_ref(), s.intervals.first(), s.intervals.last()) else { continue };
        let row = project_rows.entry(p.key.as_str()).or_insert((p.label.as_str(), p.group.as_deref(), p.bucket, 0, 0, a.0, b.1));
        row.5 = row.5.min(a.0);
        row.6 = row.6.max(b.1);
        if !ds[i].subagent {
            row.3 += 1;
        }
        row.4 += ds[i].prompts.iter().filter(|pr| pr.ts >= from_ms && pr.ts <= to_ms).count() as u64;
    }
    let mut keyed_projects: Vec<(String, ProjectUsage)> = project_rows
        .iter()
        .filter(|(_, r)| r.3 > 0 && !r.2)
        .map(|(&k, &(label, group, _, sessions, prompts, a, b))| {
            (
                k.to_string(),
                ProjectUsage {
                    label: label.to_string(),
                    group: group.map(str::to_string),
                    sessions,
                    prompts,
                    minutes: project_work.get(k).map_or(0, Minutes::count),
                    minutes_alone: project_work.get(k).map_or(0, |m| m.overlap(&alone)),
                    first_activity: ymd(clock.day(a)),
                    last_activity: ymd(clock.day(b)),
                    sources: Vec::new(),
                    stack: Vec::new(),
                    tool_mix: Vec::new(),
                    shipping: Shipping::default(),
                },
            )
        })
        .collect();
    keyed_projects.sort_by(|(ka, a), (kb, b)| {
        b.minutes_alone
            .cmp(&a.minutes_alone)
            .then(b.prompts.cmp(&a.prompts))
            .then(a.label.cmp(&b.label))
            .then(ka.cmp(kb))
    });
    let n_projects = keyed_projects
        .iter()
        .map(|(k, p)| (p.group.is_some(), p.group.as_deref().unwrap_or(k.as_str())))
        .collect::<HashSet<_>>()
        .len() as u64;
    keyed_projects.truncate(PROJECTS_SHOWN);
    let mut file_id = crate::project::FileIdentity::new(ss, &raw_local_refs, &home, worktree_roots);
    crate::project::fill_with_raw(&mut keyed_projects, &refs, &raw_local_refs, ss, &mut file_id);
    let projects: Vec<ProjectUsage> = keyed_projects.into_iter().map(|(_, p)| p).collect();

    let mut files: HashSet<u64> = HashSet::new();
    let (mut tool_calls, mut spawns, mut commits, mut prs, mut tests) = (0u64, 0u64, 0u64, 0u64, 0u64);
    for (i, s) in ss.iter().enumerate() {
        if let Some(keys) = &s.precomputed_file_keys {
            files.extend(keys.iter().copied());
        } else {
            files.extend(s.files.iter().filter_map(|p| file_id.key(p, s.cwd.as_deref(), raw_local_refs[i].as_ref())));
        }
        tool_calls = tool_calls.saturating_add(s.tool_calls as u64);
        spawns = spawns.saturating_add(s.spawns as u64);
        commits = commits.saturating_add(s.commits as u64);
        prs = prs.saturating_add(s.pull_requests as u64);
        tests = tests.saturating_add(s.test_runs as u64);
    }

    let top_level = ds.iter().filter(|d| !d.subagent).count() as u64;
    let n_sub = ds.len() as u64 - top_level;
    let scripted_sessions = ds.iter().filter(|d| d.is_scripted()).count() as u64;
    let interactive_sessions = top_level.saturating_sub(scripted_sessions);
    let agent_started = ds.iter().filter(|d| !d.subagent && d.started_by_agents()).count() as u64;

    let mut sessions_first: BTreeMap<&'static str, (u64, Ms, Ms)> = BTreeMap::new();
    let mut sessions_first_by_machine: BTreeMap<(&'static str, u32), Ms> = BTreeMap::new();
    let mut retained_sessions = [(0u64, Ms::MAX, Ms::MIN); PromptSource::ALL.len()];
    for (i, s) in ss.iter().enumerate() {
        let worked = !s.intervals.is_empty();
        let work_bounds = s.intervals.first().zip(s.intervals.last()).map(|(a, b)| (a.0, b.1)).or_else(|| {
            let times = s.responses.iter().map(|r| r.ts);
            times.clone().min().zip(times.max())
        });
        let retained_bounds = work_bounds.or_else(|| s.acts.first().zip(s.acts.last()).map(|(a, b)| (a.0, b.0)));
        for source in session_sources(s.source, &ds[i]).into_iter().flatten() {
            if let Some((first, last)) = retained_bounds.filter(|_| !ds[i].subagent) {
                let e = &mut retained_sessions[source as usize];
                e.0 += 1;
                e.1 = e.1.min(first);
                e.2 = e.2.max(last);
            }
            if let Some((first, last)) = work_bounds {
                let e = sessions_first.entry(source.id()).or_insert((0, first, last));
                if worked && !ds[i].subagent {
                    e.0 += 1;
                }
                e.1 = e.1.min(first);
                e.2 = e.2.max(last);
                for m in s.machines() {
                    let me = sessions_first_by_machine.entry((source.id(), m)).or_insert(first);
                    *me = (*me).min(first);
                }
            }
        }
    }
    // Machine counts per tool are reported only when more than one machine contributed anything.
    let merged_machines = engine.machines.is_some_and(|n| n > 1);
    let mut sources = Vec::new();
    let mut partial = false;
    let mut effective_session_days: BTreeMap<&'static str, NaiveDate> = BTreeMap::new();
    let source_specs = SourceId::ALL
        .into_iter()
        .map(|s| (PromptSource::of(s), homes[s as usize], retention_days[s as usize]))
        .chain(std::iter::once((PromptSource::T3, t3_homes, None)));
    for (source, n_homes, retention) in source_specs {
        if n_homes == 0 {
            continue;
        }
        let id = source.id();
        let (kept, first_kept, last_kept) = retained_sessions[source as usize];
        let ses = sessions_first.get(id).copied();
        let pf = prompt_first.get(id).copied();
        let mut latest_partial_start: Option<Ms> = None;
        let mut machines_without = 0u64;
        for (&(src, m), &pf_m) in prompt_first_by_machine.range((id, 0)..=(id, u32::MAX)) {
            if src != id {
                continue;
            }
            match sessions_first_by_machine.get(&(id, m)).copied() {
                Some(ses_m) if clock.day(pf_m) < clock.day(ses_m) => {
                    latest_partial_start = Some(latest_partial_start.map_or(ses_m, |cur| cur.max(ses_m)));
                }
                None => {
                    machines_without += 1;
                }
                _ => {}
            }
        }
        let any_machine_missing_sessions = machines_without > 0;
        let machines_with = sessions_first_by_machine.range((id, 0)..=(id, u32::MAX)).filter(|((src, _), _)| *src == id).count() as u64;
        let effective_ses_start = latest_partial_start.or_else(|| ses.map(|(_, a, _)| a));
        let (sessions_from, prompts_from) = match (effective_ses_start, pf) {
            (Some(a), Some(p)) => (a, p),
            (Some(a), None) => (a, a),
            (None, Some(p)) => (p, p),
            (None, None) if kept > 0 => (first_kept, first_kept),
            (None, None) => continue,
        };
        if (effective_ses_start.is_some() && clock.day(prompts_from) < clock.day(sessions_from))
            || any_machine_missing_sessions
        {
            partial = true;
        }
        if let Some(a) = effective_ses_start {
            effective_session_days.insert(id, clock.day(a));
        }
        let last = if ses.is_none() && pf.is_none() {
            last_kept
        } else {
            ses.map_or(Ms::MIN, |s| s.2).max(prompt_last.get(id).copied().unwrap_or(Ms::MIN))
        };
        sources.push(SourceSummary {
            id: id.into(),
            homes: n_homes,
            sessions: kept,
            prompts_from: ymd(clock.day(prompts_from)),
            sessions_from: ymd(clock.day(sessions_from)),
            agent_work_from: effective_ses_start.map(|a| ymd(clock.day(a))),
            retention_days: retention,
            last_activity: ymd(clock.day(last)),
            machines_with_records: merged_machines.then_some(machines_with),
            machines_without_records: merged_machines.then_some(machines_without),
        });
    }

    let first_work = work.ones().next();
    let last_work = ss.iter().filter_map(|s| s.intervals.last().map(|x| x.1)).max();
    let first_ms = [first_work, all_prompts.first().map(|p| p.ts)].into_iter().flatten().min();
    let last_ms = [last_work, all_prompts.last().map(|p| p.ts)].into_iter().flatten().max();
    let empty = ymd(from);
    let active_days = (0..n_days).filter(|&d| prompts_by_day[d] > 0 || work_by_day[d].0 > 0).count() as u64;

    let mut interactive_edges: Vec<(Ms, i32)> = Vec::new();
    for (s, d) in ss.iter().zip(ds) {
        if d.is_scripted() {
            continue;
        }
        for &(a, b) in &s.intervals {
            interactive_edges.push((a, 1));
            interactive_edges.push((b, -1));
        }
    }
    interactive_edges.sort_by(|x, y| x.0.cmp(&y.0).then(x.1.cmp(&y.1)));
    let (mut i_live, mut i_peak) = (0i32, 0i32);
    let mut i_max_by_day = vec![0u64; n_days];
    let mut i_cur_day = 0usize;
    for (t, e) in interactive_edges {
        let d = day_index(&mut clock, t).unwrap_or(if t < from_ms { 0 } else { n_days - 1 });
        while i_cur_day < d {
            i_cur_day += 1;
            i_max_by_day[i_cur_day] = i_max_by_day[i_cur_day].max(i_live.max(0) as u64);
        }
        i_live += e;
        i_max_by_day[d] = i_max_by_day[d].max(i_live.max(0) as u64);
        if i_live > i_peak {
            i_peak = i_live;
        }
    }
    let mut active_parallel: Vec<f64> = i_max_by_day.iter().copied().filter(|&m| m > 0).map(|m| m as f64).collect();
    let active_work_days = active_parallel.len() as u64;
    let mut weeks_by_family: HashMap<&'static str, HashSet<i64>> = HashMap::new();
    let mut active_weeks: HashSet<i64> = HashSet::new();
    let mut interactive_source_sessions: HashMap<SourceId, u64> = HashMap::new();
    for (s, d) in ss.iter().zip(ds) {
        if d.is_scripted() {
            continue;
        }
        for r in &s.responses {
            weeks_by_family.entry(model::family(&s.models[r.model as usize])).or_default().insert(r.ts.div_euclid(7 * 86_400_000));
        }
        for x in &s.intervals {
            active_weeks.insert(x.0.div_euclid(7 * 86_400_000));
        }
        if !d.subagent && !s.intervals.is_empty() {
            *interactive_source_sessions.entry(s.source).or_default() += 1;
        }
    }
    let mut families: Vec<&'static str> = weeks_by_family
        .iter()
        .filter(|(f, w)| **f != "other" && ratio(w.len() as u64, active_weeks.len() as u64) >= archetype::STEADY_WEEKS)
        .map(|(f, _)| *f)
        .collect();
    families.sort();
    let sources_in_use = SourceId::ALL
        .iter()
        .filter(|k| ratio(interactive_source_sessions.get(k).copied().unwrap_or(0), interactive_sessions) >= archetype::STEADY_SHARE)
        .count() as u64;
    let prompts_without_session = orphan_prompts.iter().filter(|p| p.ts >= from_ms && p.ts <= to_ms).count() as u64;
    let features = Features {
        minutes: work.count(),
        prompts: all_prompts.len() as u64,
        prompts_without_session,
        active_days,
        peak_parallel: i_peak.max(0) as u64,
        median_parallel: median(&mut active_parallel),
        minutes_alone: alone.count(),
        minutes_alone_overnight: overnight,
        longest_run_minutes: longest_run.minutes,
        median_run_minutes: round(median_run, 1),
        runs: run_minutes.len() as u64,
        active_work_days,
        prompts_with_session,
        interruptions,
        sessions: interactive_sessions,
        agent_started,
        deepest,
        families,
        sources_in_use,
    };

    let session_days = SourceId::ALL.map(|source| {
        effective_session_days
            .get(source.id())
            .copied()
            .or_else(|| sessions_first.get(source.id()).map(|&(_, ts, _)| clock.day(ts)))
    });
    let expired_sources = SourceId::ALL.map(|source| {
        sources.iter().any(|s| {
            s.id == source.id()
                && !s.prompts_from.is_empty()
                && !s.sessions_from.is_empty()
                && s.prompts_from < s.sessions_from
        })
    });
    let in_period = |t: Ms| t >= from_ms && t <= to_ms;
    fn label(r: Option<&crate::project::ProjectRef>) -> Option<&str> {
        r.filter(|r| !r.bucket).map(|r| r.label.as_str())
    }
    let mut foldered: HashMap<Ms, u32> = HashMap::new();
    for &(ts, _) in orphan_folders.iter().chain(orphan_labels.iter()) {
        *foldered.entry(ts).or_default() += 1;
    }
    let unfoldered = orphan_prompts.iter().filter(|p| {
        let left = foldered.get_mut(&p.ts).filter(|n| **n > 0);
        left.map(|n| *n -= 1).is_none()
    });
    let chapter_prompts = session_prompts
        .iter()
        .map(|(i, p)| (p.ts, label(refs[*i].as_ref())))
        .chain(orphan_folders.iter().zip(&orphan_refs).map(|(&(ts, _), r)| (ts, label(r.as_ref()))))
        .chain(orphan_labels.iter().map(|(ts, l)| (*ts, Some(l.as_str()))))
        .chain(unfoldered.map(|p| (p.ts, None)))
        .filter(|(ts, _)| in_period(*ts))
        .collect::<Vec<_>>();
    let timeline = Timeline {
        months: monthly.finish(&sources, &prompts_by_day, &work, &max_by_day, &present, &mut clock),
        generations: models.generations(&session_days, &expired_sources, &mut clock),
        chapters: behaviour::chapters(chapter_prompts.into_iter(), &mut clock),
    };
    let (models, tokens) = models.finish(&mut clock);

    let recap = Recap {
        schema: SCHEMA_VERSION,
        generated_at: clock.iso(chrono::Utc::now().timestamp_millis()),
        engine,
        period: Period {
            from: ymd(from),
            to: ymd(to),
            first_activity: first_ms.map_or(empty.clone(), |t| ymd(clock.day(t))),
            last_activity: last_ms.map_or(empty.clone(), |t| ymd(clock.day(t))),
        },
        coverage: Coverage {
            prompts_from: all_prompts.first().map_or(empty.clone(), |p| ymd(clock.day(p.ts))),
            agent_work_from: first_work.map_or(empty.clone(), |t| ymd(clock.day(t))),
            partial: partial || skipped_records > 0 || truncated_records > 0,
            prompts_without_session,
            skipped_records: (skipped_records > 0).then_some(skipped_records),
            truncated_records: (truncated_records > 0).then_some(truncated_records),
        },
        sources,
        totals: Totals {
            prompts: all_prompts.len() as u64,
            sessions: top_level,
            subagent_sessions: n_sub,
            agent_started_sessions: agent_started,
            scripted_sessions,
            tool_calls,
            tokens,
            active_days,
            projects: n_projects,
        },
        models,
        rhythm: Rhythm {
            prompts_by_weekday_hour: by_weekday_hour,
            prompts_by_day: (0..n_days).map(|d| DayCount { date: ymd(day_date(d)), prompts: prompts_by_day[d] }).collect(),
            busiest_day: match busiest {
                Some(d) => DayCount { date: ymd(day_date(d)), prompts: prompts_by_day[d] },
                None => DayCount { date: empty.clone(), prompts: 0 },
            },
            latest_night: latest_night.map(|(_, t)| At { at: clock.iso(t) }),
            first_prompt: At { at: clock.iso(all_prompts.first().map_or(from_ms, |p| p.ts)) },
        },
        agent_work: AgentWork {
            presence_window_minutes: presence_window_minutes as u64,
            minutes: work.count(),
            minutes_alone: alone.count(),
            minutes_alone_overnight: overnight,
            minutes_summed: summed,
            by_day: work_by_day.iter().map(|&(m, a)| WorkDay { minutes: m, minutes_alone: a }).collect(),
            alone_by_weekday_hour: alone_grid,
            longest_run,
            median_run_minutes: round(median_run, 1),
            runs: run_stats,
            standout_runs,
            tool_mix: behaviour::all_tools(ss),
            unattended,
        },
        trust: Trust {
            corrections: Steps { count: corrections, rate: round(ratio(corrections, prompts_with_session), 4), by_day: corrections_by_day },
            interruptions: Steps { count: interruptions, rate: round(ratio(interruptions, prompts_with_session), 4), by_day: interruptions_by_day },
        },
        fleet: Fleet {
            peak_parallel: PeakParallel { sessions: peak.max(0) as u64, at: clock.iso(peak_at), session_ids: peak_ids, scripted: peak_scripted },
            max_parallel_by_day: max_by_day,
            subagents_spawned: spawns,
            deepest_delegation: deepest,
            peak_day: peak_fleet,
            sessions_by_day,
            agent_started_by_day,
        },
        voices: Voices { person: voices[0], agent: voices[1], uncertain: voices[2], app_record_share: round(ratio(app_voices, all_voices), 4) },
        projects,
        shipping: Shipping { commits_by_agents: commits, pull_requests_opened: prs, test_runs: tests, files_edited: files.len() as u64 },
        archetype: archetype::pick(&features),
        timeline,
    };
    let behaviour = crate::dossier::Behaviour {
        labels: refs.iter().map(|r| r.as_ref().filter(|r| !r.bucket).map(|r| r.label.clone())).collect(),
        runs: runs.iter().filter(|r| r.ms > 0).map(|r| crate::dossier::RunView { session: r.session, start: r.start, ms: r.ms, stopped: r.ended_by == RunEnd::Stop }).collect(),
        stretches,
    };
    (recap, Extra { behaviour, alone_by_window, prompts_with_session, longest_run_records })
}

/// Every session working between `day_start` and `day_end`, with its first
/// and last moment of work inside that day, and the ids of those working at
/// `peak_at`. Over `FLEET_MAX`, the sessions live at the peak come first,
/// then the longest.
fn fleet_on(ss: &[SessionSummary], ds: &[Decision], day: NaiveDate, peak_at: Ms, clock: &mut Clock) -> (PeakDay, Vec<u64>, u64) {
    let day_start = clock.start_of(day);
    let day_end = clock.start_of(day.succ_opt().unwrap());
    let mut rows: Vec<(bool, Ms, Ms, usize)> = Vec::new();
    for (i, s) in ss.iter().enumerate() {
        let mut span: Option<(Ms, Ms)> = None;
        let mut live = false;
        for &(a, b) in &s.intervals {
            if b < day_start || a >= day_end {
                continue;
            }
            let (a, b) = (a.max(day_start), b.min(day_end - 1));
            span = Some(span.map_or((a, b), |(x, y)| (x.min(a), y.max(b))));
            live |= a <= peak_at && peak_at < b;
        }
        if let Some((a, b)) = span {
            rows.push((live, a, b, i));
        }
    }
    let total = rows.len() as u64;
    let active: HashSet<usize> = rows.iter().map(|r| r.3).collect();
    let peak_scripted = rows.iter().filter(|r| r.0 && ds[r.3].is_scripted()).count() as u64;
    let (mut started_by_person, mut started_by_agents, mut started_by_script, mut started_by_unknown) = (0u64, 0u64, 0u64, 0u64);
    for r in &rows {
        let d = &ds[r.3];
        if d.start == Start::Agent || d.subagent || (d.start != Start::Script && d.parent.is_some_and(|p| active.contains(&p))) {
            started_by_agents += 1;
        } else if d.start == Start::Script {
            started_by_script += 1;
        } else if d.start == Start::Unknown {
            started_by_unknown += 1;
        } else {
            started_by_person += 1;
        }
    }
    if rows.len() > FLEET_MAX {
        rows.sort_by(|x, y| y.0.cmp(&x.0).then((y.2 - y.1).cmp(&(x.2 - x.1))).then(x.1.cmp(&y.1)));
        rows.truncate(FLEET_MAX);
    }
    rows.sort_by(|x, y| x.1.cmp(&y.1).then(x.3.cmp(&y.3)));
    let index: HashMap<usize, u64> = rows.iter().enumerate().map(|(k, r)| (r.3, k as u64)).collect();
    let live: Vec<u64> = rows.iter().enumerate().filter(|(_, r)| r.0).map(|(k, _)| k as u64).collect();
    let sessions = rows
        .into_iter()
        .enumerate()
        .map(|(k, (_, a, b, i))| FleetSession {
            id: k as u64,
            start: clock.iso(a),
            end: clock.iso(b),
            source: ss[i].source.id().into(),
            kind: if ds[i].subagent { "subagent" } else { "session" },
            started_by: ds[i].start.id(),
            parent: ds[i].parent.and_then(|p| index.get(&p).copied()),
            decided_by: ds[i].tier.id(),
        })
        .collect();
    (PeakDay {
        date: ymd(day),
        total,
        started_by_person,
        started_by_agents,
        started_by_script,
        started_by_unknown,
        sessions,
    }, live, peak_scripted)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::event::SourceId;

    #[test]
    fn minute_sets() {
        let mut m = Minutes::new(0, 200 * MINUTE);
        m.set(30_000, 30_000);
        assert_eq!(m.count(), 1);
        m.set(59 * MINUTE + 1, 130 * MINUTE);
        assert_eq!(m.count(), 1 + 72);
        let mut p = Minutes::new(0, 200 * MINUTE);
        p.set(60 * MINUTE, 60 * MINUTE + 5 * MINUTE - 1);
        assert_eq!(m.minus(&p).count(), 73 - 5);
        assert_eq!(m.overlap(&p), 5);
        assert_eq!(m.ones().next(), Some(0));
    }

    #[test]
    fn runs_break_at_prompts_and_gaps() {
        let m = MINUTE;
        let mut a = crate::session::SessionAcc::new(SourceId::ClaudeCode, "s".into(), 0, i64::MAX);
        use crate::event::{Event, Sink};
        a.emit(Event::Prompt { ts: 0, key: 1, text: "go", quoted: false });
        a.emit(Event::ToolCall { ts: m, name: "Bash", done: false });
        a.emit(Event::Activity { ts: 40 * m });
        a.emit(Event::ToolCall { ts: 42 * m, name: "Edit", done: false });
        a.emit(Event::Activity { ts: 43 * m });
        a.emit(Event::Activity { ts: 60 * m });
        a.emit(Event::Prompt { ts: 61 * m, key: 2, text: "more", quoted: false });
        a.emit(Event::Activity { ts: 62 * m });
        let s = a.finish(0).unwrap();
        let mut runs = Vec::new();
        runs_of(0, &s, &[0, 61 * m], &[], &mut runs);
        let got: Vec<(Ms, Ms, u32, RunEnd)> = runs.iter().map(|r| (r.start, r.ms, r.tool_calls, r.ended_by)).collect();
        assert_eq!(got, vec![(0, 43 * m, 2, RunEnd::Quiet), (60 * m, 0, 0, RunEnd::Prompt), (61 * m, m, 0, RunEnd::Quiet)]);
        runs.clear();
        runs_of(0, &s, &[-7 * 24 * 60 * m, 61 * m], &[], &mut runs);
        assert_eq!(runs[0].start, 0, "a prompt long before the session's records does not start its run");
        runs.clear();
        runs_of(0, &s, &[0, 61 * m], &[61 * m], &mut runs);
        assert_eq!(runs[1].ended_by, RunEnd::Stop, "a run the person stopped ends by a stop");
    }

    #[test]
    fn model_families() {
        assert_eq!(model::family("claude-opus-5-5"), "claude");
        assert_eq!(model::family("gpt-6.1-sol"), "gpt");
        assert_eq!(model::family("gemini-4-neon"), "gemini");
        assert_eq!(model::family("unknown"), "other");
    }
}
