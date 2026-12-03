//! Turns session summaries and authorship decisions into the recap. It runs
//! on summaries, never on raw records.

use crate::archetype::{self, Features};
use crate::authorship::{Decision, Prompt, PromptSource, Start, Tier};
use crate::event::SourceId;
use crate::model;
use crate::recap::*;
use crate::ruleset::TOOL_KINDS;
use crate::session::{Act, SessionSummary};
use crate::time::{ymd, Clock, Minutes, Ms, MINUTE};
use crate::timeline::MonthlyTimeline;
use chrono::NaiveDate;
use std::collections::{BTreeMap, HashMap, HashSet};

pub const PRESENCE_WINDOW_MINUTES: Ms = 5;
/// The most sessions drawn for the peak day.
const FLEET_MAX: usize = 500;
const RUN_TOOL_KINDS: usize = 200;
const PROJECTS_SHOWN: usize = 12;

pub struct Input<'a> {
    pub sessions: &'a [SessionSummary],
    pub decisions: &'a [Decision],
    pub orphan_prompts: &'a [Prompt],
    pub from: NaiveDate,
    pub to: NaiveDate,
    pub home: String,
    pub engine: Engine,
    /// Homes read per source, and whether T3 Code's record was read.
    pub homes: [u64; 3],
    /// Days each source keeps session records, by its settings.
    pub retention_days: [Option<u64>; 3],
    pub app_record: bool,
    pub presence_window_minutes: Ms,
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

struct Run {
    ms: Ms,
    tool_calls: u32,
    start: Ms,
    session: usize,
    acts: (usize, usize),
}

/// Stretches a session worked with no prompt or stop from the person: from
/// a prompt, or from the first record after a quiet gap, to the last record
/// before the next prompt, stop or gap.
fn runs_of(i: usize, s: &SessionSummary, breaks: &[Ms], out: &mut Vec<Run>) {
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
        while b < breaks.len() && breaks[b] <= ts {
            broke = true;
            b += 1;
        }
        let gap = prev.is_some_and(|(pts, pa)| ts - pts > pa.allowed_gap());
        if broke || gap || cur.is_none() {
            close(&mut cur, out);
            let prompt = breaks.get(b.wrapping_sub(1)).copied().filter(|&t| broke && ts - t <= act.allowed_gap().max(crate::session::IDLE_GAP));
            let start = prompt.map_or(ts, |t| t.min(ts));
            cur = Some(Run { ms: 0, tool_calls: 0, start, session: i, acts: (k, k) });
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
    pub alone_by_window: Vec<(Ms, u64)>,
    pub prompts_with_session: u64,
    /// The longest run's session and its records by kind, with its three
    /// longest gaps in minutes, for checking runs.
    pub longest_run_records: Option<(BTreeMap<&'static str, u64>, Vec<Ms>)>,
}

pub fn build(input: Input) -> (Recap, Extra) {
    let Input { sessions: ss, decisions: ds, orphan_prompts, from, to, home, engine, homes, retention_days, app_record, presence_window_minutes } = input;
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
        prompt_last.insert(p.source.id(), p.ts);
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
    let labels = crate::project::labels_for(ss, ds, &home);
    let mut project_work: HashMap<&str, Minutes> = HashMap::new();
    for (i, s) in ss.iter().enumerate() {
        let sources = session_sources(s.source, &ds[i]);
        summed += monthly.session(&s.intervals, sources);
        for &(a, b) in &s.intervals {
            work.set(a, b);
        }
        if let Some(l) = labels[i].as_deref() {
            let m = project_work.entry(l).or_insert_with(|| Minutes::new(from_ms, to_ms));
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
        }
        if let Some(d) = day_from_unix(unix_day) {
            work_by_day[d].1 += 1;
        }
    }

    let mut runs: Vec<Run> = Vec::new();
    for (i, s) in ss.iter().enumerate() {
        if ds[i].subagent {
            continue;
        }
        let mut breaks: Vec<Ms> = ds[i].prompts.iter().map(|p| p.ts).chain(ds[i].interruptions.iter().copied()).collect();
        breaks.sort();
        runs_of(i, s, &breaks, &mut runs);
    }
    let longest = runs.iter().max_by(|a, b| a.ms.cmp(&b.ms).then(b.start.cmp(&a.start)));
    let mut run_minutes: Vec<f64> = runs.iter().filter(|r| r.ms > 0).map(|r| r.ms as f64 / MINUTE as f64).collect();
    let median_run = median(&mut run_minutes);
    let longest_run = match longest {
        Some(r) => {
            let minutes = (r.ms / MINUTE) as u64;
            let end = r.start + r.ms;
            LongestRun {
                minutes,
                minutes_alone: alone.count_in(r.start, end).min(minutes),
                tool_calls: r.tool_calls as u64,
                source: ss[r.session].source.id().into(),
                started_at: clock.iso(r.start),
                ended_at: Some(clock.iso(end)),
                tool_kinds: ss[r.session].acts[r.acts.0..=r.acts.1]
                    .iter()
                    .filter_map(|(_, a)| a.tool_kind().map(|k| TOOL_KINDS[k as usize]))
                    .take(RUN_TOOL_KINDS)
                    .collect(),
                project_label: labels[r.session].clone().unwrap_or_default(),
            }
        }
        None => LongestRun {
            minutes: 0,
            minutes_alone: 0,
            tool_calls: 0,
            source: ss.first().map_or("claude-code", |s| s.source.id()).into(),
            started_at: clock.iso(from_ms),
            ended_at: None,
            tool_kinds: Vec::new(),
            project_label: String::new(),
        },
    };
    let longest_run_records = longest.map(|r| {
        let acts = &ss[r.session].acts[r.acts.0..=r.acts.1];
        let mut kinds: BTreeMap<&'static str, u64> = BTreeMap::new();
        for (_, a) in acts {
            *kinds.entry(match a {
                Act::Msg(_) => "message",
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
    let (peak_fleet, peak_ids) = match peak_day {
        Some(day) => fleet_on(ss, ds, day, peak_at, &mut clock),
        None => (PeakDay { date: ymd(from), ..PeakDay::default() }, Vec::new()),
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

    let mut project_rows: HashMap<&str, (u64, u64, Ms, Ms)> = HashMap::new();
    for (i, s) in ss.iter().enumerate() {
        let (Some(l), Some(a), Some(b)) = (labels[i].as_deref(), s.intervals.first(), s.intervals.last()) else { continue };
        let row = project_rows.entry(l).or_insert((0, 0, a.0, b.1));
        row.2 = row.2.min(a.0);
        row.3 = row.3.max(b.1);
        if !ds[i].subagent {
            row.0 += 1;
        }
        row.1 += ds[i].prompts.iter().filter(|p| p.ts >= from_ms && p.ts <= to_ms).count() as u64;
    }
    let mut projects: Vec<ProjectUsage> = project_rows
        .iter()
        .filter(|(_, r)| r.0 > 0)
        .map(|(l, (sessions, prompts, a, b))| ProjectUsage {
            label: l.to_string(),
            sessions: *sessions,
            prompts: *prompts,
            minutes: project_work.get(l).map_or(0, Minutes::count),
            minutes_alone: project_work.get(l).map_or(0, |m| m.overlap(&alone)),
            first_activity: ymd(clock.day(*a)),
            last_activity: ymd(clock.day(*b)),
            sources: Vec::new(),
            stack: Vec::new(),
            tool_mix: Vec::new(),
            shipping: Shipping::default(),
        })
        .collect();
    projects.sort_by(|a, b| b.minutes_alone.cmp(&a.minutes_alone).then(b.prompts.cmp(&a.prompts)).then(a.label.cmp(&b.label)));
    let n_projects = projects.len() as u64;
    projects.truncate(PROJECTS_SHOWN);
    crate::project::fill(&mut projects, &labels, ss);

    let mut files: HashSet<u64> = HashSet::new();
    let (mut tool_calls, mut spawns, mut commits, mut prs, mut tests) = (0u64, 0u64, 0u64, 0u64, 0u64);
    for s in ss {
        files.extend(s.files.iter().copied());
        tool_calls += s.tool_calls as u64;
        spawns += s.spawns as u64;
        commits += s.commits as u64;
        prs += s.pull_requests as u64;
        tests += s.test_runs as u64;
    }

    let top_level = ds.iter().filter(|d| !d.subagent).count() as u64;
    let n_sub = ds.len() as u64 - top_level;
    let agent_started = ds.iter().filter(|d| !d.subagent && d.started_by_agents()).count() as u64;

    let mut sessions_first: BTreeMap<&'static str, (u64, Ms, Ms)> = BTreeMap::new();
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
            }
        }
    }
    let mut sources = Vec::new();
    let mut partial = false;
    for (source, n_homes, retention) in [
        (PromptSource::Claude, homes[0], retention_days[0]),
        (PromptSource::Codex, homes[1], retention_days[1]),
        (PromptSource::Pi, homes[2], retention_days[2]),
        (PromptSource::T3, app_record as u64, None),
    ] {
        if n_homes == 0 {
            continue;
        }
        let id = source.id();
        let (kept, first_kept, last_kept) = retained_sessions[source as usize];
        let ses = sessions_first.get(id).copied();
        let pf = prompt_first.get(id).copied();
        let (sessions_from, prompts_from) = match (ses, pf) {
            (Some((_, a, _)), Some(p)) => (a, p),
            (Some((_, a, _)), None) => (a, a),
            (None, Some(p)) => (p, p),
            (None, None) if kept > 0 => (first_kept, first_kept),
            (None, None) => continue,
        };
        if ses.is_some() && clock.day(prompts_from) < clock.day(sessions_from) {
            partial = true;
        }
        if ses.is_none() && pf.is_some() {
            partial = true;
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
            retention_days: retention,
            last_activity: ymd(clock.day(last)),
        });
    }

    let first_work = work.ones().next();
    let last_work = ss.iter().filter_map(|s| s.intervals.last().map(|x| x.1)).max();
    let first_ms = [first_work, all_prompts.first().map(|p| p.ts)].into_iter().flatten().min();
    let last_ms = [last_work, all_prompts.last().map(|p| p.ts)].into_iter().flatten().max();
    let empty = ymd(from);
    let active_days = (0..n_days).filter(|&d| prompts_by_day[d] > 0 || work_by_day[d].0 > 0).count() as u64;

    let mut active_parallel: Vec<f64> = (0..n_days).filter(|&d| work_by_day[d].0 > 0).map(|d| max_by_day[d] as f64).collect();
    let active_work_days = active_parallel.len() as u64;
    let mut weeks_by_family: HashMap<&'static str, HashSet<i64>> = HashMap::new();
    for s in ss {
        for r in &s.responses {
            weeks_by_family.entry(model::family(&s.models[r.model as usize])).or_default().insert(r.ts.div_euclid(7 * 86_400_000));
        }
    }
    let active_weeks: HashSet<i64> = ss.iter().flat_map(|s| s.intervals.iter().map(|x| x.0.div_euclid(7 * 86_400_000))).collect();
    let mut families: Vec<&'static str> = weeks_by_family
        .iter()
        .filter(|(f, w)| **f != "other" && ratio(w.len() as u64, active_weeks.len() as u64) >= archetype::STEADY_WEEKS)
        .map(|(f, _)| *f)
        .collect();
    families.sort();
    let source_sessions: Vec<u64> = ["claude-code", "codex", "pi"].iter().map(|k| sessions_first.get(k).map_or(0, |s| s.0)).collect();
    let sources_in_use = source_sessions.iter().filter(|&&n| ratio(n, top_level) >= archetype::STEADY_SHARE).count() as u64;
    let prompts_without_session = orphan_prompts.iter().filter(|p| p.ts >= from_ms && p.ts <= to_ms).count() as u64;
    let features = Features {
        minutes: work.count(),
        prompts: all_prompts.len() as u64,
        prompts_without_session,
        active_days,
        peak_parallel: peak.max(0) as u64,
        median_parallel: median(&mut active_parallel),
        minutes_alone: alone.count(),
        minutes_alone_overnight: overnight,
        longest_run_minutes: longest_run.minutes,
        median_run_minutes: median_run,
        runs: run_minutes.len() as u64,
        active_work_days,
        prompts_with_session,
        interruptions,
        sessions: top_level,
        agent_started,
        deepest,
        families,
        sources_in_use,
    };

    let session_days = SourceId::ALL.map(|source| sessions_first.get(source.id()).map(|&(_, ts, _)| clock.day(ts)));
    let timeline = Timeline {
        months: monthly.finish(&sources, &prompts_by_day, &work, &max_by_day, &present, &mut clock),
        generations: models.generations(&session_days, &mut clock),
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
            partial,
            prompts_without_session,
        },
        sources,
        totals: Totals {
            prompts: all_prompts.len() as u64,
            sessions: top_level,
            subagent_sessions: n_sub,
            agent_started_sessions: agent_started,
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
        },
        trust: Trust {
            corrections: Steps { count: corrections, rate: round(ratio(corrections, prompts_with_session), 4), by_day: corrections_by_day },
            interruptions: Steps { count: interruptions, rate: round(ratio(interruptions, prompts_with_session), 4), by_day: interruptions_by_day },
        },
        fleet: Fleet {
            peak_parallel: PeakParallel { sessions: peak.max(0) as u64, at: clock.iso(peak_at), session_ids: peak_ids },
            max_parallel_by_day: max_by_day,
            subagents_spawned: spawns,
            deepest_delegation: deepest,
            peak_day: peak_fleet,
        },
        voices: Voices { person: voices[0], agent: voices[1], uncertain: voices[2], app_record_share: round(ratio(app_voices, all_voices), 4) },
        projects,
        shipping: Shipping { commits_by_agents: commits, pull_requests_opened: prs, test_runs: tests, files_edited: files.len() as u64 },
        archetype: archetype::pick(&features),
        timeline,
    };
    (recap, Extra { alone_by_window, prompts_with_session, longest_run_records })
}

/// Every session working between `day_start` and `day_end`, with its first
/// and last moment of work inside that day, and the ids of those working at
/// `peak_at`. Over `FLEET_MAX`, the sessions live at the peak come first,
/// then the longest.
fn fleet_on(ss: &[SessionSummary], ds: &[Decision], day: NaiveDate, peak_at: Ms, clock: &mut Clock) -> (PeakDay, Vec<u64>) {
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
    let started_by_agents = rows.iter().filter(|r| {
        let d = &ds[r.3];
        d.start == Start::Agent || d.subagent || d.parent.is_some_and(|p| active.contains(&p))
    }).count() as u64;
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
        started_by_person: total - started_by_agents,
        started_by_agents,
        sessions,
    }, live)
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
        runs_of(0, &s, &[0, 61 * m], &mut runs);
        let got: Vec<(Ms, Ms, u32)> = runs.iter().map(|r| (r.start, r.ms, r.tool_calls)).collect();
        assert_eq!(got, vec![(0, 43 * m, 2), (60 * m, 0, 0), (61 * m, m, 0)]);
        runs.clear();
        runs_of(0, &s, &[-7 * 24 * 60 * m, 61 * m], &mut runs);
        assert_eq!(runs[0].start, 0, "a prompt long before the session's records does not start its run");
    }

    #[test]
    fn model_families() {
        assert_eq!(model::family("claude-opus-5-5"), "claude");
        assert_eq!(model::family("gpt-6.1-sol"), "gpt");
        assert_eq!(model::family("gemini-4-neon"), "gemini");
        assert_eq!(model::family("unknown"), "other");
    }
}
