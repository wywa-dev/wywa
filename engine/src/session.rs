//! Folds one session's event stream into a compact summary. Each user-role
//! message becomes a verdict and fingerprints. An opt-in scan also keeps
//! a bounded sample of snippets to return beside the recap on a private pipe.

use crate::event::{Event, Origin, Sink, SourceId, Tokens};
use crate::project::Stack;
use crate::sample::{Context, Sample};
use crate::rules;
use crate::shell;
use crate::time::{Ms, MINUTE};
use std::collections::{HashMap, HashSet};

/// Gap after which a session counts as idle, unless a tool call is running.
pub const IDLE_GAP: Ms = 5 * MINUTE;
/// Longest gap a running tool call keeps a session busy.
pub const TOOL_GAP: Ms = 60 * MINUTE;
pub const WYWO_MARKER: &str = "[wywo-facts-pack v1]";

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Act {
    /// A user-role message, by its index in `msgs`.
    Msg(u32),
    Start,
    End,
    Stop,
    /// A tool call starting, by its kind (an index into `ruleset::TOOL_KINDS`).
    Tool(u8),
    /// A tool call recorded only when it finished.
    Done(u8),
    Other,
}

impl Act {
    pub fn allowed_gap(self) -> Ms {
        if matches!(self, Act::Tool(_)) {
            TOOL_GAP
        } else {
            IDLE_GAP
        }
    }

    pub fn joins(self, gap: Ms) -> bool {
        !matches!(self, Act::End | Act::Stop) && gap <= self.allowed_gap()
    }

    pub fn tool_kind(self) -> Option<u8> {
        match self {
            Act::Tool(k) | Act::Done(k) => Some(k),
            _ => None,
        }
    }
}

/// One user-role message, as the rules saw it.
pub struct Msg {
    pub ts: Ms,
    pub key: u64,
    /// In a subagent's own record: its parent agent wrote it.
    pub sidechain: bool,
    pub quoted: bool,
    /// Complete chat-relay metadata envelope at the start of this message.
    pub chat_relay: bool,
    /// The rule that says a harness or an agent wrote it, from its text alone.
    pub machine: Option<&'static str>,
    pub fp: Option<u64>,
    pub rest_fp: Option<u64>,
    /// The whole text, normalised, when it is too short to fingerprint.
    pub short: Option<u64>,
    pub loop_key: Option<u64>,
    pub template: Option<u64>,
    pub correction: bool,
}

pub struct ResponseRec {
    pub ts: Ms,
    pub key: Option<u64>,
    pub model: u16,
    pub tokens: Tokens,
}

#[derive(Default)]
pub struct Counts {
    pub lines: u64,
    pub bad: u64,
    pub decoded_bytes: u64,
}

/// Counts about a session's first message, for checking the rules.
#[derive(Default, Clone)]
pub struct FirstMessage {
    pub words: u32,
    pub lines: u32,
    pub structured_lines: u32,
    /// Fingerprints of the opening and of each line's opening.
    pub alt: Vec<u64>,
}

pub struct SessionSummary {
    pub sample_route: bool,
    pub source: SourceId,
    pub id: String,
    /// The session that started this one, by the file's own record.
    pub parent: Option<String>,
    pub origin: Origin,
    pub origin_rule: Option<&'static str>,
    pub cwd: Option<String>,
    pub repo: Option<String>,
    pub repo_key: Option<String>,
    pub client: Option<String>,
    pub msgs: Vec<Msg>,
    pub first: FirstMessage,
    /// Openings of messages this session's agent sent to other sessions
    /// (`fingerprint` and the first of `alt_fingerprints`), with when.
    pub sent: Vec<(u64, Ms)>,
    pub sent_heads: Vec<(u64, Ms)>,
    pub sent_short: Vec<(u64, Ms)>,
    /// When this session's agent called a tool that opens or messages another session.
    pub sent_calls: Vec<Ms>,
    pub interruptions: Vec<Ms>,
    pub abort_before: HashMap<u64, Ms>,
    pub models: Vec<String>,
    pub responses: Vec<ResponseRec>,
    pub tool_calls: u32,
    pub spawns: u32,
    pub commits: u32,
    pub pull_requests: u32,
    pub test_runs: u32,
    pub files: HashSet<String>,
    pub stack: Stack,
    /// Stretches of work: records at most `IDLE_GAP` apart, or `TOOL_GAP`
    /// while a tool call runs.
    pub intervals: Vec<(Ms, Ms)>,
    /// Every record in time order, for runs once authorship is decided.
    pub acts: Vec<(Ms, Act)>,
    /// Present only on an opt-in scan: what this session's agent may read of it in its dossier.
    pub turns: Option<Box<crate::dossier::Turns>>,
    pub bytes: u64,
    pub counts: Counts,
}

pub fn edit_path(p: &str, cwd: &str) -> String {
    let windows = cwd.as_bytes().get(1) == Some(&b':') || cwd.starts_with("\\\\");
    let p = p.trim();
    let p = p.strip_prefix("./").or_else(|| p.strip_prefix(".\\")).unwrap_or(p);
    let absolute = p.starts_with(['/', '\\']) || p.as_bytes().get(1) == Some(&b':');
    match (absolute || cwd.is_empty(), windows) {
        (true, false) => p.to_string(),
        (true, true) => p.replace('/', "\\"),
        (false, false) => format!("{}/{p}", cwd.trim_end_matches('/')),
        (false, true) => format!("{}\\{}", cwd.trim_end_matches('\\'), p.replace('/', "\\")),
    }
}

pub struct SessionAcc {
    s: SessionSummary,
    from: Ms,
    to: Ms,
    response_index: HashMap<u64, usize>,
    model_index: HashMap<String, u16>,
    first_msg: Option<(Ms, FirstMessage)>,
    first_user: Option<(Ms, bool)>,
    sample: Option<Sample>,
    turns: Option<crate::dossier::Turns>,
    context: Context,
    openai_provider: Option<bool>,
    saw_model: bool,
    models_allowed: bool,
    saw_local: bool,
    saw_codex_probe: bool,
    saw_work_event: bool,
    ambiguous_probes: usize,
}

pub fn model_on_route(source: SourceId, name: &str) -> bool {
    match source {
        SourceId::ClaudeCode => name.starts_with("claude-") && !name.contains('@'),
        SourceId::Codex => (name.starts_with("gpt-") && !name.starts_with("gpt-oss"))
            || name.starts_with("codex-")
            || name.strip_prefix('o').is_some_and(|rest| rest.starts_with(|ch: char| ch.is_ascii_digit())),
        _ => false,
    }
}

impl SessionAcc {
    pub fn new(source: SourceId, id: String, from: Ms, to: Ms) -> Self {
        SessionAcc {
            s: SessionSummary {
                sample_route: false,
                source,
                id,
                parent: None,
                origin: Origin::Open,
                origin_rule: None,
                cwd: None,
                repo: None,
                repo_key: None,
                client: None,
                msgs: Vec::new(),
                first: FirstMessage::default(),
                sent: Vec::new(),
                sent_heads: Vec::new(),
                sent_short: Vec::new(),
                sent_calls: Vec::new(),
                interruptions: Vec::new(),
                abort_before: HashMap::new(),
                models: Vec::new(),
                responses: Vec::new(),
                tool_calls: 0,
                spawns: 0,
                commits: 0,
                pull_requests: 0,
                test_runs: 0,
                files: HashSet::new(),
                stack: Stack::default(),
                intervals: Vec::new(),
                acts: Vec::new(),
                turns: None,
                bytes: 0,
                counts: Counts::default(),
            },
            from,
            to,
            response_index: HashMap::new(),
            model_index: HashMap::new(),
            first_msg: None,
            first_user: None,
            sample: None,
            turns: None,
            context: Context::default(),
            openai_provider: None,
            saw_model: false,
            models_allowed: true,
            saw_local: false,
            saw_codex_probe: false,
            saw_work_event: false,
            ambiguous_probes: 0,
        }
    }

    pub fn counts(&mut self) -> &mut Counts {
        &mut self.s.counts
    }

    pub fn sample_messages(&mut self) {
        self.sample = Some(Sample::default());
        self.turns = Some(crate::dossier::Turns::default());
    }

    /// The session's sampled messages, when the scan samples for its agent (`permitted`) and its route's allowlist
    /// passed. A Pi session's go to the agent its model family names when that agent is permitted, and otherwise to no
    /// one, so they take no place in the sample.
    pub fn take_sample(&mut self, permitted: &[SourceId]) -> Option<Sample> {
        if self.excluded_id().is_some() {
            return None;
        }
        if self.s.source == SourceId::Pi {
            let agent = self.turns.as_ref()?.pi_route().filter(|agent| permitted.contains(agent))?;
            return self.sample.take().map(|s| s.route(agent));
        }
        if permitted.contains(&self.s.source) && self.allowed_route() { self.sample.take() } else { None }
    }

    fn allowed_route(&self) -> bool {
        self.openai_provider.unwrap_or(true) && self.saw_model && self.models_allowed
    }

    fn sample(&mut self, key: u64, text: &str) {
        if let Some(sample) = &mut self.sample {
            sample.record(key, self.s.source, text, || self.context.render());
        }
    }

    fn in_range(&self, ts: Ms) -> bool {
        ts >= self.from && ts <= self.to
    }

    fn model(&mut self, name: &str) -> u16 {
        if let Some(&i) = self.model_index.get(name) {
            return i;
        }
        let i = self.s.models.len() as u16;
        self.s.models.push(name.to_string());
        self.model_index.insert(name.to_string(), i);
        i
    }

    fn push_msg(&mut self, m: Msg) {
        let i = self.s.msgs.len() as u32;
        self.s.acts.push((m.ts, Act::Msg(i)));
        self.s.msgs.push(m);
    }

    fn saw_user(&mut self, ts: Ms, text: &str) {
        if self.first_user.is_none_or(|(first, _)| ts < first) {
            self.first_user = Some((ts, text.starts_with(WYWO_MARKER)));
        }
    }

    pub fn excluded_id(&self) -> Option<&str> {
        let own = self.first_user.filter(|(_, own_call)| *own_call).is_some();
        let codex_probe_only = self.s.source == SourceId::Codex
            && self.saw_codex_probe
            && !self.saw_work_event
            && self.s.responses.is_empty()
            && self.s.tool_calls == 0
            && self.ambiguous_probes == self.s.msgs.len();
        (own || codex_probe_only).then_some(self.s.id.as_str())
    }

    pub fn finish(self, bytes: u64) -> Option<SessionSummary> {
        if self.excluded_id().is_some() {
            return None;
        }
        let allowed = self.allowed_route();
        let mut s = self.s;
        s.sample_route = allowed;
        s.turns = self.turns.map(|mut t| {
            t.settle();
            Box::new(t)
        });
        s.bytes = bytes;
        if s.acts.is_empty() && s.responses.is_empty() {
            return None;
        }
        if self.saw_local && s.msgs.is_empty() && s.responses.is_empty() && s.tool_calls == 0 {
            return None;
        }
        if s.origin != Origin::Subagent {
            s.parent = None;
        }
        if let Some((_, first)) = self.first_msg {
            s.first = first;
        }
        let repeats = crate::ruleset::get().common.loop_repeats;
        let mut loops: HashMap<u64, usize> = HashMap::new();
        for k in s.msgs.iter().filter_map(|m| m.loop_key) {
            *loops.entry(k).or_insert(0) += 1;
        }
        for m in s.msgs.iter_mut() {
            if m.machine.is_none() && !m.quoted && m.loop_key.is_some_and(|k| loops[&k] >= repeats) {
                m.machine = Some("loop");
            }
        }
        let mut order: Vec<usize> = (0..s.msgs.len()).collect();
        order.sort_by_key(|&i| s.msgs[i].ts);
        if order.windows(2).any(|w| w[0] > w[1]) {
            let mut remap = vec![0u32; s.msgs.len()];
            for (new, &old) in order.iter().enumerate() {
                remap[old] = new as u32;
            }
            let mut slots: Vec<Option<Msg>> = s.msgs.into_iter().map(Some).collect();
            s.msgs = order.iter().map(|&i| slots[i].take().unwrap()).collect();
            for a in s.acts.iter_mut() {
                if let Act::Msg(i) = &mut a.1 {
                    *i = remap[*i as usize];
                }
            }
        }
        s.acts.sort_by_key(|a| a.0);
        let mut ended = false;
        s.acts.retain(|&(_, kind)| {
            if ended && matches!(kind, Act::Other | Act::End) {
                return false;
            }
            ended = matches!(kind, Act::End | Act::Stop);
            true
        });
        let mut prev: Option<(Ms, Act)> = None;
        for &(ts, kind) in &s.acts {
            match (prev, s.intervals.last_mut()) {
                (Some((pts, pk)), Some(last)) if pk.joins(ts - pts) => last.1 = ts,
                _ => s.intervals.push((ts, ts)),
            }
            prev = Some((ts, kind));
        }
        s.intervals.retain(|(a, b)| b > a);
        s.interruptions.sort();
        Some(s)
    }
}

/// A markdown heading, list item or bold label: the shape of a written brief.
pub fn is_structured_line(line: &str) -> bool {
    let t = line.trim_start();
    t.starts_with('#')
        || t.starts_with("- ")
        || t.starts_with("* ")
        || t.starts_with("**")
        || t.split_once(". ").is_some_and(|(n, _)| !n.is_empty() && n.len() <= 3 && n.bytes().all(|b| b.is_ascii_digit()))
}

impl Sink for SessionAcc {
    fn emit(&mut self, ev: Event) {
        if let Some(turns) = &mut self.turns {
            let (from, to) = (self.from, self.to);
            turns.see(&ev, &self.context, self.s.source, |ts| ts >= from && ts <= to);
        }
        match ev {
            Event::Session { id, parent, cwd, origin } => {
                if let Some(id) = id {
                    if self.s.id.is_empty() {
                        self.s.id = id.to_string();
                    }
                }
                if let Some(p) = parent {
                    self.s.parent.get_or_insert_with(|| p.to_string());
                }
                if let Some(c) = cwd {
                    self.s.cwd.get_or_insert_with(|| c.to_string());
                }
                match origin {
                    Some((Origin::Subagent, rule)) if self.s.origin != Origin::Subagent => {
                        self.s.origin = Origin::Subagent;
                        self.s.origin_rule = Some(rule);
                    }
                    Some((kind @ (Origin::Scripted | Origin::Fork), rule)) if self.s.origin == Origin::Open => {
                        self.s.origin = kind;
                        self.s.origin_rule = Some(rule);
                    }
                    _ => {}
                }
            }
            Event::Client { name } => {
                self.s.client.get_or_insert_with(|| name.to_string());
            }
            Event::ModelProvider { name } => {
                if self.s.source == SourceId::Codex {
                    *self.openai_provider.get_or_insert(true) &= name == "openai";
                }
            }
            Event::Model { name } => {
                self.saw_model = true;
                self.models_allowed &= model_on_route(self.s.source, name);
            }
            Event::Prompt { ts, key, text, quoted } => {
                self.saw_user(ts, text);
                if !self.in_range(ts) {
                    return;
                }
                self.sample(key, text);
                if self.s.source == SourceId::Codex && rules::is_codex_ambiguous_probe(text) {
                    self.ambiguous_probes += 1;
                }
                let relay = self.s.source.is_pi_family() && rules::chat_relay(text);
                let skill = self.s.source.is_pi_family().then(|| rules::strip_pi_skills(text)).flatten();
                let text = skill.as_deref().unwrap_or(text);
                let quoted = quoted || skill.is_some();
                if self.first_msg.as_ref().is_none_or(|(t, _)| ts < *t) {
                    self.first_msg = Some((
                        ts,
                        FirstMessage {
                            words: rules::word_count(text) as u32,
                            lines: text.lines().filter(|l| !l.trim().is_empty()).count() as u32,
                            structured_lines: text.lines().filter(|l| is_structured_line(l)).count() as u32,
                            alt: rules::alt_fingerprints(text),
                        },
                    ));
                }
                let machine = if quoted { None } else { rules::machine_reason(text) };
                let short = rules::word_count(text) <= crate::ruleset::get().common.long_brief_words;
                self.push_msg(Msg {
                    ts,
                    key,
                    sidechain: false,
                    quoted,
                    chat_relay: relay,
                    machine,
                    fp: rules::fingerprint(text),
                    rest_fp: rules::rest_fingerprint(text),
                    short: rules::short_key(text),
                    loop_key: rules::loop_key(text),
                    template: rules::template_form(text),
                    correction: machine.is_none() && short && rules::is_correction(text),
                });
            }
            Event::Relayed { ts, key, text } => {
                self.saw_user(ts, text);
                if self.in_range(ts) {
                    self.sample(key, text);
                    self.push_msg(Msg {
                        ts,
                        key,
                        sidechain: true,
                        quoted: false,
                        chat_relay: false,
                        machine: None,
                        fp: None,
                        rest_fp: None,
                        short: None,
                        loop_key: None,
                        template: None,
                        correction: false,
                    });
                }
            }
            Event::AbortBeforePrompt { ts, prompt_key } => {
                if self.in_range(ts) { self.s.abort_before.insert(prompt_key, ts); }
            }
            Event::Interruption { ts } => {
                if self.in_range(ts) {
                    self.s.interruptions.push(ts);
                    self.s.acts.push((ts, Act::Stop));
                }
            }
            Event::Response { ts, key, model, tokens } => {
                if !self.in_range(ts) {
                    return;
                }
                let m = self.model(model);
                match key.and_then(|k| self.response_index.get(&k).copied()) {
                    Some(i) => self.s.responses[i].tokens.max(&tokens),
                    None => {
                        if let Some(k) = key {
                            self.response_index.insert(k, self.s.responses.len());
                        }
                        self.s.responses.push(ResponseRec { ts, key, model: m, tokens });
                        self.s.acts.push((ts, Act::Other));
                    }
                }
            }
            Event::ToolCall { ts, name, done } => {
                if !self.in_range(ts) {
                    return;
                }
                self.s.tool_calls += 1;
                if rules::is_spawn_tool(name) {
                    self.s.spawns += 1;
                }
                if rules::is_start_tool(name) {
                    self.s.sent_calls.push(ts);
                }
                let kind = crate::ruleset::get().tool_kinds.kind(name);
                self.s.acts.push((ts, if done { Act::Done(kind) } else { Act::Tool(kind) }));
            }
            Event::Shell { ts, command } => {
                if !self.in_range(ts) {
                    return;
                }
                self.saw_work_event = true;
                let f = shell::read(command);
                self.s.commits += f.commits;
                self.s.pull_requests += f.pull_requests;
                self.s.test_runs += f.test_runs;
                self.s.stack.merge(&f.stack);
            }
            Event::PullRequest { ts } => {
                if self.in_range(ts) {
                    self.saw_work_event = true;
                    self.s.pull_requests += 1;
                }
            }
            Event::FileEdit { ts, path } => {
                if self.in_range(ts) {
                    self.saw_work_event = true;
                    let full = edit_path(path, self.s.cwd.as_deref().unwrap_or(""));
                    self.s.files.insert(full);
                    self.s.stack.touch(path);
                }
            }
            Event::FileRead { ts, path } => {
                if self.in_range(ts) {
                    self.saw_work_event = true;
                    self.s.stack.touch(path);
                }
            }
            Event::Repo { url } => {
                if self.s.repo.is_none() {
                    self.s.repo = rules::repo_name(url);
                    self.s.repo_key = rules::repo_key(url);
                }
            }
            Event::Reply { text, fresh } => {
                if self.sample.is_some() {
                    self.context.push(text, fresh);
                }
            }
            Event::AgentMessage { ts, text } => {
                if let Some(f) = rules::fingerprint(text) {
                    self.s.sent.push((f, ts));
                }
                if let Some(k) = rules::short_key(text) {
                    self.s.sent_short.push((k, ts));
                }
                let h = rules::alt_fingerprints(text)[0];
                if h != 0 {
                    self.s.sent_heads.push((h, ts));
                }
            }
            Event::TurnStart { ts } => {
                if self.in_range(ts) {
                    self.s.acts.push((ts, Act::Start));
                }
            }
            Event::TurnEnd { ts } => {
                if self.in_range(ts) {
                    self.saw_work_event = true;
                    self.s.acts.push((ts, Act::End));
                }
            }
            Event::Local => {
                self.saw_local = true;
            }
            Event::CodexProbe => {
                self.saw_local = true;
                self.saw_codex_probe = true;
            }
            Event::Activity { ts } => {
                if self.in_range(ts) {
                    self.s.acts.push((ts, Act::Other));
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn messages_keep_verdicts_not_text() {
        let mut a = SessionAcc::new(SourceId::Codex, "s".into(), 0, i64::MAX);
        let wake = "Check the pull request again and report what changed since last time";
        a.emit(Event::Prompt { ts: 1, key: 1, text: "Act as the review sub-agent for this change.", quoted: false });
        for i in 0..3 {
            a.emit(Event::Prompt { ts: 10 + i, key: 10 + i as u64, text: wake, quoted: false });
        }
        a.emit(Event::Prompt { ts: 20, key: 20, text: "no, that's wrong", quoted: false });
        let s = a.finish(0).unwrap();
        let verdicts: Vec<Option<&str>> = s.msgs.iter().map(|m| m.machine).collect();
        assert_eq!(verdicts, [Some("orchestrator brief"), Some("loop"), Some("loop"), Some("loop"), None]);
        assert!(s.msgs[4].correction);
        assert!(s.first.words > 0 && !s.first.alt.is_empty());
    }

    #[test]
    fn a_session_gives_its_sample_only_to_a_scan_that_samples_for_its_agent() {
        let sampled = |permitted: &[SourceId]| {
            let mut a = SessionAcc::new(SourceId::ClaudeCode, "s".into(), 0, i64::MAX);
            a.sample_messages();
            a.emit(Event::Model { name: "claude-opus-4-6" });
            a.emit(Event::Prompt { ts: 1, key: 1, text: "fix the build", quoted: false });
            a.take_sample(permitted).is_some()
        };
        assert!(sampled(&[SourceId::ClaudeCode]));
        assert!(!sampled(&[SourceId::Codex]), "a scan sampling for codex alone gets no claude rows, whoever calls it");
    }

    #[test]
    fn intervals_follow_gaps_and_running_tools() {
        let mut a = SessionAcc::new(SourceId::ClaudeCode, "s".into(), 0, i64::MAX);
        let m = MINUTE;
        a.emit(Event::Prompt { ts: 0, key: 1, text: "go", quoted: false });
        a.emit(Event::ToolCall { ts: m, name: "Bash", done: false });
        a.emit(Event::Activity { ts: 40 * m });
        a.emit(Event::ToolCall { ts: 42 * m, name: "Read", done: false });
        a.emit(Event::Activity { ts: 43 * m });
        a.emit(Event::Activity { ts: 60 * m });
        a.emit(Event::Prompt { ts: 61 * m, key: 2, text: "more", quoted: false });
        a.emit(Event::Activity { ts: 62 * m });
        let s = a.finish(0).unwrap();
        assert_eq!(s.intervals, vec![(0, 43 * m), (60 * m, 62 * m)]);
        let mut one = SessionAcc::new(SourceId::ClaudeCode, "t".into(), 0, i64::MAX);
        one.emit(Event::Prompt { ts: 5, key: 1, text: "go", quoted: false });
        one.emit(Event::Activity { ts: 5 });
        assert!(one.finish(0).unwrap().intervals.is_empty(), "a session with records at one instant did no work");
        assert_eq!(s.acts[1].1, Act::Tool(2));
    }

    #[test]
    fn turn_end_closes_interval_so_cron_waits_do_not_merge() {
        let mut a = SessionAcc::new(SourceId::Codex, "cron-1".into(), 0, i64::MAX);
        let m = MINUTE;
        for tick in 0..4 {
            let base = tick * 5 * m;
            a.emit(Event::TurnStart { ts: base });
            a.emit(Event::ToolCall { ts: base + 1_000, name: "shell", done: false });
            a.emit(Event::Activity { ts: base + 20_000 });
            a.emit(Event::TurnEnd { ts: base + 20_000 });
            // Trailing housekeeping record after TurnEnd must not bridge into next tick
            a.emit(Event::Activity { ts: base + 25_000 });
        }
        let s = a.finish(0).unwrap();
        assert_eq!(s.intervals.len(), 4, "4 separate 20s ticks must not merge into one 15m interval: {:?}", s.intervals);
        assert!(s.intervals.iter().all(|(a, b)| b - a == 20_000));
    }
}
