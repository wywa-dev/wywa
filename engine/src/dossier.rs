//! One dossier per agent, on an opt-in scan: what that agent may read about how the person worked with it, built
//! from the sessions it already received and nothing else. A session of another route adds no number, name or text,
//! and a stretch or burst any other session took part in is left out whole.

use crate::authorship::{Decision, Tier};
use crate::behaviour::{tool_mix, Stretch};
use crate::event::{Event, SourceId};
use crate::recap::ToolUse;
use crate::ruleset::TOOL_KINDS;
use crate::rules;
use crate::sample::Context;
use crate::session::{model_on_route, SessionSummary};
use crate::time::{ymd, Clock, Ms, MINUTE};
use serde::Serialize;
use std::collections::{HashMap, HashSet};

/// A prompt's opening, as a dossier quotes it to the agent that already received it.
const OPENING_CHARS: usize = 240;
/// A prompt followed by this much work with no other prompt may have opened a long run, so its opening is kept.
const LONG_RUN: Ms = 20 * MINUTE;
const TURNS_KEPT: usize = 48;
const EPISODES: usize = 5;
const BURSTS: usize = 3;
const STOPS: usize = 12;
const PROJECTS: usize = 6;
const OPENERS: usize = 3;
const BEFORE_CHARS: usize = 400;
/// The fewest prompts a route needs before its early and late thirds are worth setting side by side.
const SLICE_PROMPTS: usize = 30;

pub struct StopTurn {
    pub stopped: Ms,
    pub prompted: Ms,
    pub before: String,
    pub after: String,
}

/// Prompt openings and stops, kept only on an opt-in scan: the first prompt, the prompts long stretches of work
/// followed, the prompts that followed a stop with the agent's message before it, and every prompt's length. For a Pi
/// session, also the agent family every one of its calls named.
#[derive(Default)]
pub struct Turns {
    pub opener: Option<(Ms, String)>,
    pub long_openers: Vec<(Ms, String)>,
    pub stops: Vec<StopTurn>,
    pub words: Vec<(Ms, u16)>,
    pending: Option<(Ms, String)>,
    stopped: Option<(Ms, String)>,
    last: Ms,
    family: Option<Option<SourceId>>,
}

fn opening(text: &str, chars: usize) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    match flat.char_indices().nth(chars) {
        Some((end, _)) => format!("{}…", &flat[..end]),
        None => flat,
    }
}

impl Turns {
    pub fn see(&mut self, ev: &Event, context: &Context, source: SourceId, in_range: impl Fn(Ms) -> bool) {
        match *ev {
            Event::Prompt { ts, text, .. } if in_range(ts) => self.prompt(ts, text),
            Event::Interruption { ts } if in_range(ts) => self.stopped = Some((ts, context.render())),
            Event::Response { ts, model, .. } => {
                if source == SourceId::Pi {
                    let name = model.rsplit('/').next().unwrap_or(model);
                    let family = [SourceId::ClaudeCode, SourceId::Codex].into_iter().find(|&s| model_on_route(s, name));
                    self.family = Some(if self.family.is_none_or(|f| f == family) { family } else { None });
                }
                if in_range(ts) {
                    self.last = self.last.max(ts);
                }
            }
            Event::ToolCall { ts, .. } | Event::Activity { ts } if in_range(ts) => self.last = self.last.max(ts),
            _ => {}
        }
    }

    fn prompt(&mut self, ts: Ms, text: &str) {
        let opened = opening(text, OPENING_CHARS);
        self.settle();
        if let Some((stopped, before)) = self.stopped.take().filter(|(at, _)| ts - at <= 30 * MINUTE) {
            if self.stops.len() < TURNS_KEPT {
                self.stops.push(StopTurn { stopped, prompted: ts, before, after: opened.clone() });
            }
        }
        self.words.push((ts, rules::word_count(text).min(u16::MAX as usize) as u16));
        self.opener.get_or_insert_with(|| (ts, opened.clone()));
        self.pending = Some((ts, opened));
        self.last = ts;
    }

    /// Keeps the last prompt's opening when long work followed it.
    pub fn settle(&mut self) {
        if let Some((at, opened)) = self.pending.take().filter(|(at, _)| self.last - at >= LONG_RUN) {
            if self.long_openers.len() < TURNS_KEPT {
                self.long_openers.push((at, opened));
            }
        }
    }

    /// The agent a Pi session goes to when the person routes Pi by model family: the one whose family every call
    /// named. None when the families are mixed or unknown.
    pub fn pi_route(&self) -> Option<SourceId> {
        self.family.flatten()
    }
}

/// What the analysis worked out that the dossiers need again: each session's project, the runs, and every unattended
/// stretch.
pub struct Behaviour {
    pub labels: Vec<Option<String>>,
    pub runs: Vec<RunView>,
    pub stretches: Vec<Stretch>,
}

pub struct RunView {
    pub session: usize,
    pub start: Ms,
    pub ms: Ms,
    pub stopped: bool,
}

/// A stretch of at least 30 minutes with only this route's sessions working and the person away.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Episode {
    id: String,
    date: String,
    start_hour: usize,
    minutes: u64,
    minutes_overnight: u64,
    sessions: u64,
    tool_calls: u64,
    tool_mix: Vec<ToolUse>,
    project: String,
    /// The opening of the prompt the work followed, when one of its sessions kept it.
    #[serde(skip_serializing_if = "Option::is_none")]
    opened_with: Option<String>,
}

/// The most of this route's sessions working at once on one day, with no other session working then.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Burst {
    id: String,
    date: String,
    hour: usize,
    sessions: u64,
    started_by_agents: u64,
    projects: Vec<String>,
    /// Openings of the prompts that started the sessions the person started.
    openers: Vec<String>,
}

/// The person stopping an agent and what they typed next.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StopRow {
    id: String,
    month: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    minutes_in: Option<u64>,
    project: String,
    before: String,
    after: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectRow {
    id: String,
    label: String,
    sessions: u64,
    prompts: u64,
    median_prompt_words: u64,
    median_run_minutes: f64,
    runs_stopped: u64,
    tool_mix: Vec<ToolUse>,
    first_month: String,
    last_month: String,
}

/// The route's earliest or latest third of prompts.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Slice {
    id: &'static str,
    from: String,
    to: String,
    prompts: u64,
    median_words: u64,
    p90_words: u64,
    median_run_minutes: f64,
    openers: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RouteModel {
    id: String,
    sessions: u64,
    first_used: String,
    last_used: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Dossier {
    route: &'static str,
    sessions: u64,
    prompts: u64,
    models: Vec<RouteModel>,
    episodes: Vec<Episode>,
    bursts: Vec<Burst>,
    stops: Vec<StopRow>,
    projects: Vec<ProjectRow>,
    prompting: Vec<Slice>,
}

fn median(mut v: Vec<f64>) -> f64 {
    crate::analysis::median(&mut v)
}

/// One dossier for each agent in `permitted` with sessions of its own. With `pi_family`, a Pi session whose every
/// call named one agent's family counts as that agent's.
pub fn dossiers(ss: &[SessionSummary], ds: &[Decision], b: &Behaviour, permitted: &[SourceId], pi_family: bool, clock: &mut Clock) -> Vec<Dossier> {
    let mut seen = HashSet::new();
    permitted.iter().filter(|s| seen.insert(**s)).filter_map(|&source| dossier(ss, ds, b, source, pi_family, clock)).collect()
}

fn dossier(ss: &[SessionSummary], ds: &[Decision], b: &Behaviour, source: SourceId, pi_family: bool, clock: &mut Clock) -> Option<Dossier> {
    let route = match source {
        SourceId::ClaudeCode => "claude",
        SourceId::Codex => "codex",
        _ => return None,
    };
    let on_route = |i: usize| {
        let s = &ss[i];
        let Some(turns) = s.turns.as_deref() else { return false };
        (s.source == source && s.sample_route) || (pi_family && s.source == SourceId::Pi && turns.pi_route() == Some(source))
    };
    let members: Vec<usize> = (0..ss.len()).filter(|&i| on_route(i)).collect();
    if members.is_empty() {
        return None;
    }
    let turns = |i: usize| ss[i].turns.as_deref().unwrap();
    let label = |i: usize| b.labels[i].clone().unwrap_or_default();
    let month = |clock: &mut Clock, t: Ms| clock.day(t).format("%Y-%m").to_string();
    // A person's prompt is one the authorship decision kept. T3 Code's record times a message when the app took it,
    // up to a minute or so from when the agent's own file did.
    let slack = |i: usize| if ds[i].tier == Tier::AppRecord { 90_000 } else { 5_000 };
    let persons = |i: usize, ts: Ms| ds[i].prompts.iter().any(|p| (p.ts - ts).abs() <= slack(i));
    let opener = |i: usize| turns(i).opener.as_ref().filter(|(ts, _)| persons(i, *ts)).map(|(_, text)| text.clone());
    let working = |i: usize, a: Ms, z: Ms| ss[i].intervals.iter().any(|&(x, y)| y >= a && x <= z);
    let others_working = |a: Ms, z: Ms| (0..ss.len()).any(|i| !on_route(i) && working(i, a, z));

    let mut prompts: Vec<(Ms, usize, u64)> = Vec::new();
    for &i in &members {
        for &(ts, words) in turns(i).words.iter().filter(|(ts, _)| persons(i, *ts)) {
            prompts.push((ts, i, words as u64));
        }
    }
    prompts.sort();

    let mut model_rows: HashMap<&str, (HashSet<usize>, Ms, Ms)> = HashMap::new();
    for &i in &members {
        for r in &ss[i].responses {
            let row = model_rows.entry(ss[i].models[r.model as usize].as_str()).or_insert((HashSet::new(), r.ts, r.ts));
            row.0.insert(i);
            row.1 = row.1.min(r.ts);
            row.2 = row.2.max(r.ts);
        }
    }
    let mut models: Vec<RouteModel> = model_rows
        .into_iter()
        .map(|(id, (sessions, first, last))| RouteModel { id: id.to_string(), sessions: sessions.len() as u64, first_used: ymd(clock.day(first)), last_used: ymd(clock.day(last)) })
        .collect();
    models.sort_by(|x, y| y.sessions.cmp(&x.sessions).then(x.id.cmp(&y.id)));
    models.truncate(8);

    let mut by_length = b.stretches.clone();
    by_length.sort_by(|x, y| y.2.cmp(&x.2).then(x.0.cmp(&y.0)));
    let mut episodes: Vec<Episode> = Vec::new();
    for &(a, z, minutes, overnight) in &by_length {
        if episodes.len() == EPISODES {
            break;
        }
        let end = z + MINUTE - 1;
        let inside: Vec<usize> = members.iter().copied().filter(|&i| working(i, a, end)).collect();
        if inside.is_empty() || others_working(a, end) {
            continue;
        }
        let mut tools = [0u64; TOOL_KINDS.len()];
        let mut worked: HashMap<String, usize> = HashMap::new();
        for &i in &inside {
            *worked.entry(label(i)).or_default() += 1;
            let from = ss[i].acts.partition_point(|(t, _)| *t < a);
            for k in ss[i].acts[from..].iter().take_while(|(t, _)| *t <= end).filter_map(|(_, act)| act.tool_kind()) {
                tools[k as usize] += 1;
            }
        }
        let opened_with = inside
            .iter()
            .flat_map(|&i| turns(i).long_openers.iter().chain(turns(i).opener.iter()).filter(move |(ts, _)| persons(i, *ts)))
            .filter(|(ts, _)| *ts <= a + 5 * MINUTE && *ts >= a - 12 * 60 * MINUTE)
            .max_by_key(|(ts, _)| *ts)
            .map(|(_, text)| text.clone());
        let (_, _, hour, _) = clock.parts(a);
        episodes.push(Episode {
            id: format!("episode.{}", episodes.len() + 1),
            date: ymd(clock.day(a)),
            start_hour: hour,
            minutes,
            minutes_overnight: overnight,
            sessions: inside.len() as u64,
            tool_calls: tools.iter().sum(),
            tool_mix: tool_mix(tools),
            project: worked.into_iter().filter(|(l, _)| !l.is_empty()).max_by(|x, y| x.1.cmp(&y.1).then(y.0.cmp(&x.0))).map_or_else(String::new, |(l, _)| l),
            opened_with,
        });
    }

    let mut edges: Vec<(Ms, i32)> = members.iter().flat_map(|&i| ss[i].intervals.iter().flat_map(|&(x, y)| [(x, 1), (y, -1)])).collect();
    edges.sort_by(|x, y| x.0.cmp(&y.0).then(x.1.cmp(&y.1)));
    let mut peaks: HashMap<i64, (i32, Ms)> = HashMap::new();
    let mut live = 0i32;
    for (t, e) in edges {
        live += e;
        let peak = peaks.entry(clock.unix_day(t)).or_insert((0, t));
        if live > peak.0 {
            *peak = (live, t);
        }
    }
    let mut busiest: Vec<(i32, Ms)> = peaks.into_values().filter(|p| p.0 >= 2 && !others_working(p.1, p.1)).collect();
    busiest.sort_by(|x, y| y.0.cmp(&x.0).then(x.1.cmp(&y.1)));
    let mut bursts: Vec<Burst> = Vec::new();
    for &(_, at) in busiest.iter().take(BURSTS) {
        let inside: Vec<usize> = members.iter().copied().filter(|&i| ss[i].intervals.iter().any(|&(x, y)| x <= at && at <= y)).collect();
        let mut by_project: HashMap<String, u64> = HashMap::new();
        for &i in &inside {
            *by_project.entry(label(i)).or_default() += 1;
        }
        let mut projects: Vec<(String, u64)> = by_project.into_iter().filter(|(l, _)| !l.is_empty()).collect();
        projects.sort_by(|x, y| y.1.cmp(&x.1).then(x.0.cmp(&y.0)));
        let (_, _, hour, _) = clock.parts(at);
        bursts.push(Burst {
            id: format!("burst.{}", bursts.len() + 1),
            date: ymd(clock.day(at)),
            hour,
            sessions: inside.len() as u64,
            started_by_agents: inside.iter().filter(|&&i| ds[i].started_by_agents()).count() as u64,
            projects: projects.into_iter().take(3).map(|(l, _)| l).collect(),
            openers: inside.iter().filter(|&&i| !ds[i].started_by_agents()).filter_map(|&i| opener(i)).take(OPENERS).collect(),
        });
    }

    let mut stopped: Vec<(Ms, usize, &StopTurn)> =
        members.iter().flat_map(|&i| turns(i).stops.iter().map(move |stop| (stop.stopped, i, stop))).filter(|(_, i, stop)| persons(*i, stop.prompted)).collect();
    stopped.sort_by_key(|t| (t.0, t.1));
    let spread: Vec<usize> = if stopped.len() <= STOPS { (0..stopped.len()).collect() } else { (0..STOPS).map(|k| k * (stopped.len() - 1) / (STOPS - 1)).collect() };
    let mut stops: Vec<StopRow> = Vec::new();
    for n in spread {
        let (at, i, turn) = stopped[n];
        let run = b.runs.iter().find(|r| r.session == i && r.stopped && (r.start + r.ms - at).abs() <= 2_000);
        stops.push(StopRow {
            id: format!("stop.{}", stops.len() + 1),
            month: month(clock, at),
            minutes_in: run.map(|r| (r.ms / MINUTE) as u64),
            project: label(i),
            before: opening(&turn.before, BEFORE_CHARS),
            after: turn.after.clone(),
        });
    }

    let mut by_project: HashMap<String, Vec<usize>> = HashMap::new();
    for &i in &members {
        by_project.entry(label(i)).or_default().push(i);
    }
    let mut project_rows: Vec<(u64, String, Vec<usize>)> = by_project
        .into_iter()
        .filter(|(l, _)| !l.is_empty())
        .map(|(l, sessions)| (prompts.iter().filter(|p| sessions.contains(&p.1)).count() as u64, l, sessions))
        .collect();
    project_rows.sort_by(|x, y| y.0.cmp(&x.0).then(x.1.cmp(&y.1)));
    let mut projects: Vec<ProjectRow> = Vec::new();
    for (n_prompts, label, sessions) in project_rows.into_iter().take(PROJECTS) {
        let runs: Vec<&RunView> = b.runs.iter().filter(|r| sessions.contains(&r.session)).collect();
        let mut tools = [0u64; TOOL_KINDS.len()];
        for kind in sessions.iter().flat_map(|&i| ss[i].acts.iter().filter_map(|(_, act)| act.tool_kind())) {
            tools[kind as usize] += 1;
        }
        let span = sessions.iter().filter_map(|&i| ss[i].acts.first().zip(ss[i].acts.last())).fold((Ms::MAX, Ms::MIN), |t, (a, z)| (t.0.min(a.0), t.1.max(z.0)));
        let mut mix = tool_mix(tools);
        mix.truncate(3);
        projects.push(ProjectRow {
            id: format!("project.{}", projects.len() + 1),
            label,
            sessions: sessions.iter().filter(|&&i| !ds[i].subagent).count() as u64,
            prompts: n_prompts,
            median_prompt_words: median(prompts.iter().filter(|p| sessions.contains(&p.1)).map(|p| p.2 as f64).collect()).round() as u64,
            median_run_minutes: crate::analysis::round(median(runs.iter().map(|r| r.ms as f64 / MINUTE as f64).collect()), 1),
            runs_stopped: runs.iter().filter(|r| r.stopped).count() as u64,
            tool_mix: mix,
            first_month: if span.0 == Ms::MAX { String::new() } else { month(clock, span.0) },
            last_month: if span.0 == Ms::MAX { String::new() } else { month(clock, span.1) },
        });
    }

    let third = prompts.len() / 3;
    let mut prompting: Vec<Slice> = Vec::new();
    if prompts.len() >= SLICE_PROMPTS {
        for (id, slice) in [("prompting.early", &prompts[..third]), ("prompting.late", &prompts[prompts.len() - third..])] {
            let (from, to) = (slice[0].0, slice[slice.len() - 1].0);
            let mut words: Vec<f64> = slice.iter().map(|p| p.2 as f64).collect();
            words.sort_by(|x, y| x.partial_cmp(y).unwrap());
            let p90 = words[(words.len() * 9).div_ceil(10) - 1];
            let lengths = b.runs.iter().filter(|r| members.contains(&r.session) && r.start >= from && r.start <= to).map(|r| r.ms as f64 / MINUTE as f64).collect();
            let mut started: Vec<usize> = slice.iter().map(|p| p.1).collect();
            started.dedup();
            let step = (started.len() / OPENERS).max(1);
            prompting.push(Slice {
                id,
                from: ymd(clock.day(from)),
                to: ymd(clock.day(to)),
                prompts: slice.len() as u64,
                median_words: median(words).round() as u64,
                p90_words: p90 as u64,
                median_run_minutes: crate::analysis::round(median(lengths), 1),
                openers: started.iter().step_by(step).filter_map(|&i| opener(i)).take(OPENERS).collect(),
            });
        }
    }

    Some(Dossier {
        route,
        sessions: members.iter().filter(|&&i| !ds[i].subagent).count() as u64,
        prompts: prompts.len() as u64,
        models,
        episodes,
        bursts,
        stops,
        projects,
        prompting,
    })
}
