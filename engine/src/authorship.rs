//! Who started each session and who wrote each user-role message, decided
//! in three tiers:
//!
//! 1. **App record.** T3 Code's own record, where it has the session.
//! 2. **Structure.** Subagent files, Codex subagent sources, and a session
//!    whose first message is text another session's agent sent through a
//!    message tool. That match also names the parent.
//! 3. **Rules.** Harness templates, briefs, status reports, agent
//!    formatting, loops and templates, judged from the text alone.
//!
//! What the tiers cannot settle stays `Unknown` or `Uncertain`. The verdict
//! of the lower tiers is kept beside the final one, so they can be scored
//! against the app record.

use crate::event::{Origin, SourceId};
use crate::history;
use crate::session::{Msg, SessionSummary};
use crate::t3::{AppRecord, Who};
use crate::time::{Ms, MINUTE};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Start {
    Person,
    Agent,
    Script,
    Unknown,
}

impl Start {
    pub fn id(self) -> &'static str {
        match self {
            Start::Person => "person",
            Start::Agent => "agent",
            Start::Script => "script",
            Start::Unknown => "unknown",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Tier {
    AppRecord,
    Structure,
    Rules,
}

impl Tier {
    pub fn id(self) -> &'static str {
        match self {
            Tier::AppRecord => "app-record",
            Tier::Structure => "structure",
            Tier::Rules => "rules",
        }
    }
}

/// Where a prompt was recorded: a source's own files, or T3 Code's record.
#[derive(Clone, Copy, PartialEq, Eq, Debug, PartialOrd, Ord, Hash)]
pub enum PromptSource {
    Claude,
    Codex,
    Pi,
    OhMyPi,
    OpenCode,
    Antigravity,
    Cursor,
    GeminiCli,
    T3,
}

impl PromptSource {
    pub const ALL: [Self; 9] = [Self::Claude, Self::Codex, Self::Pi, Self::OhMyPi, Self::OpenCode, Self::Antigravity, Self::Cursor, Self::GeminiCli, Self::T3];

    pub fn id(self) -> &'static str {
        match self {
            Self::Claude => "claude-code",
            Self::Codex => "codex",
            Self::Pi => "pi",
            Self::OhMyPi => "oh-my-pi",
            Self::OpenCode => "opencode",
            Self::Antigravity => "antigravity",
            Self::Cursor => "cursor",
            Self::GeminiCli => "gemini-cli",
            Self::T3 => "t3",
        }
    }

    pub fn of(s: SourceId) -> Self {
        match s {
            SourceId::ClaudeCode => PromptSource::Claude,
            SourceId::Codex => PromptSource::Codex,
            SourceId::Pi => PromptSource::Pi,
            SourceId::OhMyPi => PromptSource::OhMyPi,
            SourceId::OpenCode => PromptSource::OpenCode,
            SourceId::Antigravity => PromptSource::Antigravity,
            SourceId::Cursor => PromptSource::Cursor,
            SourceId::GeminiCli => PromptSource::GeminiCli,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Prompt {
    pub ts: Ms,
    pub correction: bool,
    pub source: PromptSource,
    pub machine: u32,
}

/// User-role messages by who wrote them: person, agent, uncertain.
pub type VoiceCounts = [u64; 3];

pub struct Decision {
    pub subagent: bool,
    pub start: Start,
    pub tier: Tier,
    pub rule: &'static str,
    pub parent: Option<usize>,
    pub prompts: Vec<Prompt>,
    pub voices: VoiceCounts,
    pub interruptions: Vec<Ms>,
    /// Seconds from the last message tool call in another session to this
    /// session's first message, for checking the rules.
    pub first_call_gap: Option<Ms>,
    /// What structure and rules alone said, before any app record.
    pub rules_start: Start,
    pub rules_rule: &'static str,
    pub rules_voices: VoiceCounts,
    pub rules_prompts: u64,
    /// T3's record for this session, when it had one.
    pub app: Option<(Start, VoiceCounts)>,
}

impl Decision {
    /// What every surface means by a session started by agents: another agent or harness started it,
    /// including subagents and sessions with a known parent, but excluding scripted batch runs.
    pub fn started_by_agents(&self) -> bool {
        self.subagent || self.start == Start::Agent || (self.start != Start::Script && self.parent.is_some())
    }

    pub fn is_scripted(&self) -> bool {
        !self.subagent && self.start == Start::Script
    }
}

#[derive(Default)]
pub struct Stats {
    pub duplicate_messages: u64,
    pub history_entries: u64,
    pub history_covered: u64,
    pub history_in_app_record: u64,
    pub history_dropped: BTreeMap<&'static str, u64>,
    pub history_prompts: u64,
    pub app_sessions_matched: u64,
    pub app_sessions_imported: u64,
    pub app_sessions_off_disk: u64,
    pub app_prompts_off_disk: u64,
    pub app_unplaced_prompts: u64,
}

pub struct Outcome {
    pub decisions: Vec<Decision>,
    /// The person's prompts whose session record is gone or was never on disk.
    pub orphan_prompts: Vec<Prompt>,
    /// Of those from prompt history, when each was sent and the folder it was sent in, where the history says.
    pub orphan_folders: Vec<(Ms, String)>,
    /// Of those from imported prompt history, when each was sent and its precomputed project label (no path).
    pub orphan_labels: Vec<(Ms, String)>,
    pub stats: Stats,
}

/// Openings agents sent through message tools, by fingerprint: when, and
/// from which session, oldest first.
struct Sent {
    fp: HashMap<u64, Vec<(Ms, usize)>>,
    head: HashMap<u64, Vec<(Ms, usize)>>,
    short: HashMap<u64, Vec<(Ms, usize)>>,
    /// Every message tool call, by time.
    calls: Vec<(Ms, usize)>,
    /// Each session's machines: its own plus any whose identical copy the merge folded into it.
    machines: Vec<Vec<u32>>,
    skew: Ms,
    short_window: Ms,
    start_window: Ms,
}

impl Sent {
    fn new(ss: &[SessionSummary]) -> Self {
        let mut fp: HashMap<u64, Vec<(Ms, usize)>> = HashMap::new();
        let mut head: HashMap<u64, Vec<(Ms, usize)>> = HashMap::new();
        let mut short: HashMap<u64, Vec<(Ms, usize)>> = HashMap::new();
        let mut calls: Vec<(Ms, usize)> = Vec::new();
        let machines: Vec<Vec<u32>> = ss.iter().map(|s| s.machines()).collect();
        for (i, s) in ss.iter().enumerate() {
            for &(k, ts) in &s.sent_short {
                short.entry(k).or_default().push((ts, i));
            }
            calls.extend(s.sent_calls.iter().map(|t| (*t, i)));
            for &(f, ts) in &s.sent {
                fp.entry(f).or_default().push((ts, i));
            }
            for &(h, ts) in &s.sent_heads {
                head.entry(h).or_default().push((ts, i));
            }
        }
        for v in fp.values_mut().chain(head.values_mut()).chain(short.values_mut()) {
            v.sort();
        }
        calls.sort();
        let c = &crate::ruleset::get().common;
        Sent {
            fp,
            head,
            short,
            calls,
            machines,
            skew: c.sent_skew_seconds as Ms * 1000,
            short_window: c.sent_short_window_seconds as Ms * 1000,
            start_window: c.start_window_seconds as Ms * 1000,
        }
    }

    /// Whether session `i` was on any of `on`.
    fn shares(&self, i: usize, on: &[u32]) -> bool {
        self.machines[i].iter().any(|m| on.contains(m))
    }

    /// How long before `at` another session's agent on the same machine last called a message tool.
    /// Accepts at most 1 s of clock skew so a session opened before an unrelated tool call is not blamed on it.
    fn call_gap(&self, at: Ms, not: usize) -> Option<Ms> {
        let on = &self.machines[not];
        let end = self.calls.partition_point(|(t, _)| *t <= at + 1000);
        self.calls[..end]
            .iter()
            .rev()
            .find(|(_, i)| *i != not && self.shares(*i, on))
            .map(|(t, _)| at - t)
    }

    /// The last session other than `not` on any of `on` that sent `key` before `at`, at
    /// most `window` before it.
    fn sender(&self, map: &HashMap<u64, Vec<(Ms, usize)>>, key: u64, at: Ms, window: Ms, not: Option<usize>, on: &[u32]) -> Option<usize> {
        map.get(&key)?
            .iter()
            .rev()
            .find(|(ts, i)| *ts <= at + self.skew && *ts >= at - window && Some(*i) != not && self.shares(*i, on))
            .map(|(_, i)| *i)
    }

    /// The session whose agent sent this message, matched by its opening,
    /// by its text below a line a harness added, or whole when it is short
    /// and was sent moments before.
    fn of_message(&self, m: &Msg, not: Option<usize>, on: &[u32]) -> Option<usize> {
        [m.fp, m.rest_fp]
            .into_iter()
            .flatten()
            .find_map(|k| self.sender(&self.fp, k, m.ts, Ms::MAX / 2, not, on))
            .or_else(|| self.sender(&self.short, m.short?, m.ts, self.short_window, not, on))
    }

    /// The same, also matching the opening of any line of a first message
    /// against the openings agents sent.
    fn of_first(&self, m: &Msg, alt: &[u64], not: Option<usize>, on: &[u32]) -> Option<usize> {
        self.of_message(m, not, on).or_else(|| alt.iter().filter(|h| **h != 0).find_map(|h| self.sender(&self.head, *h, m.ts, Ms::MAX / 2, not, on)))
    }

    /// When nothing on the session's own machines sent its first message: a sender on any machine, as
    /// when an agent on one machine opens a session on another over ssh. Only within the start rule's own
    /// window (sent at most `start_window` before the first message, or up to 1 s after it for clock
    /// skew), so a brief resent later elsewhere is never taken for this one; and only by a brief's
    /// opening, never a short message, which a person may type anywhere ("continue").
    fn of_first_elsewhere(&self, m: &Msg, alt: &[u64], not: Option<usize>) -> Option<usize> {
        let near = |map: &HashMap<u64, Vec<(Ms, usize)>>, key: u64| -> Option<usize> {
            map.get(&key)?.iter().rev().find(|(ts, i)| *ts <= m.ts + 1000 && *ts >= m.ts - self.start_window && Some(*i) != not).map(|(_, i)| *i)
        };
        [m.fp, m.rest_fp]
            .into_iter()
            .flatten()
            .find_map(|k| near(&self.fp, k))
            .or_else(|| alt.iter().filter(|h| **h != 0).find_map(|h| near(&self.head, *h)))
    }
}

fn templates<'a>(groups: impl Iterator<Item = &'a [Msg]>) -> HashSet<u64> {
    let mut sessions: HashMap<u64, u32> = HashMap::new();
    for msgs in groups {
        let forms: HashSet<u64> = msgs.iter().filter_map(|m| m.template).collect();
        for f in forms {
            *sessions.entry(f).or_insert(0) += 1;
        }
    }
    let n = crate::ruleset::get().common.template_sessions as u32;
    sessions.into_iter().filter(|(_, c)| *c >= n).map(|(f, _)| f).collect()
}

fn interactive_tool_exempt(source: SourceId, subagent: bool, rule: &str) -> bool {
    !subagent
        && matches!(source, SourceId::OpenCode | SourceId::Antigravity | SourceId::Cursor | SourceId::GeminiCli)
        && matches!(rule, "over the word limit" | "agent formatting")
}

fn chat_relay_exempt(m: &Msg, rule: &str) -> bool {
    m.chat_relay && matches!(rule, "over the word limit" | "agent formatting" | "template")
}

/// What the rules say one message is, given who started its session.
fn message_rule(m: &Msg, sent: &Sent, tpl: &HashSet<u64>, me: Option<usize>, on: &[u32], source: SourceId, subagent: bool) -> Option<&'static str> {
    if m.quoted {
        return None;
    }
    if sent.of_message(m, me, on).is_some() {
        return Some("sent by another agent");
    }
    let rule = m
        .machine
        .or_else(|| m.template.filter(|t| tpl.contains(t)).map(|_| "template"))?;
    if interactive_tool_exempt(source, subagent, rule) || chat_relay_exempt(m, rule) {
        return None;
    }
    Some(rule)
}

pub struct Input<'a> {
    pub sessions: &'a [SessionSummary],
    pub history: Vec<history::Entry>,
    pub app: Option<&'a AppRecord>,
}

pub fn decide(input: Input) -> Outcome {
    let Input { sessions: ss, history, app } = input;
    let mut stats = Stats::default();
    let sent = Sent::new(ss);

    let mut order: Vec<usize> = (0..ss.len()).collect();
    order.sort_by_key(|&i| (ss[i].msgs.first().map_or(Ms::MAX, |m| m.ts), i));
    let mut seen_keys: HashSet<u64> = HashSet::new();
    let mut dup: Vec<Vec<bool>> = ss.iter().map(|s| vec![false; s.msgs.len()]).collect();
    for &i in &order {
        for (j, m) in ss[i].msgs.iter().enumerate() {
            if !seen_keys.insert(m.key) {
                dup[i][j] = true;
                stats.duplicate_messages += 1;
            }
        }
    }

    let mut hist_groups: BTreeMap<(SourceId, u32, String), Vec<Msg>> = BTreeMap::new();
    let mut hist_folders: HashMap<(SourceId, u32, String), String> = HashMap::new();
    let mut hist_labels: HashMap<(SourceId, u32, String), String> = HashMap::new();
    for e in history {
        if let Some(folder) = e.project {
            hist_folders.entry((e.source, e.machine, e.session.clone())).or_insert(folder);
        } else if let Some(label) = e.precomputed_label {
            hist_labels.entry((e.source, e.machine, e.session.clone())).or_insert(label);
        }
        hist_groups.entry((e.source, e.machine, e.session)).or_default().push(e.msg);
    }
    let mut orphan_folders: Vec<(Ms, String)> = Vec::new();
    let mut orphan_labels: Vec<(Ms, String)> = Vec::new();
    for v in hist_groups.values_mut() {
        v.sort_by_key(|m| m.ts);
    }
    let tpl = templates(ss.iter().map(|s| s.msgs.as_slice()).chain(hist_groups.values().map(|v| v.as_slice())));

    // A parent is looked up only on the child's own machines; a session the merge folded from
    // several machines answers on each of them.
    let mut by_machine_id: HashMap<(u32, &str), usize> = HashMap::new();
    for (i, s) in ss.iter().enumerate() {
        for m in &sent.machines[i] {
            by_machine_id.entry((*m, s.id.as_str())).or_insert(i);
        }
    }
    let find_parent = |me: usize, p: &str| -> Option<usize> {
        sent.machines[me].iter().find_map(|m| by_machine_id.get(&(*m, p)).copied().filter(|&idx| idx != me))
    };

    let mut decisions: Vec<Decision> = Vec::with_capacity(ss.len());
    for (i, s) in ss.iter().enumerate() {
        let live: Vec<&Msg> = s.msgs.iter().enumerate().filter(|(j, _)| !dup[i][*j]).map(|(_, m)| m).collect();
        let first = live.iter().find(|m| !m.sidechain).copied();
        let mut parent = None;
        let dont_ask_multi_turn = s.origin == Origin::Scripted
            && s.origin_rule == Some("dontAsk")
            && live
                .iter()
                .any(|m| {
                    !m.sidechain
                        && !first.is_some_and(|f| std::ptr::eq(f, *m))
                        && message_rule(m, &sent, &tpl, Some(i), &sent.machines[i], s.source, false).is_none()
                });
        let (start, tier, rule) = if s.origin == Origin::Subagent {
            parent = s.parent.as_deref().and_then(|p| find_parent(i, p));
            (Start::Agent, Tier::Structure, s.origin_rule.unwrap_or("subagent"))
        } else if s.origin == Origin::Scripted && !dont_ask_multi_turn {
            (Start::Script, Tier::Structure, s.origin_rule.unwrap_or("script client"))
        } else if s.origin == Origin::Fork && !first.is_some_and(|m| !m.quoted && m.machine == Some("harness template")) {
            (Start::Person, Tier::Structure, s.origin_rule.unwrap_or("Pi fork"))
        } else if let Some(sender) = first.and_then(|m| sent.of_first(m, &s.first.alt, Some(i), &sent.machines[i])) {
            parent = Some(sender);
            (Start::Agent, Tier::Structure, "first message sent by another agent")
        } else if let Some(sender) = first.and_then(|m| sent.of_first_elsewhere(m, &s.first.alt, Some(i))) {
            parent = Some(sender);
            (Start::Agent, Tier::Structure, "first message sent by an agent on another machine")
        } else if first.is_some_and(|m| m.chat_relay) {
            let m = first.unwrap();
            match m
                .machine
                .filter(|_| !m.quoted)
                .or_else(|| m.template.filter(|t| !m.quoted && tpl.contains(t)).map(|_| "template"))
                .filter(|r| !chat_relay_exempt(m, r))
            {
                Some(r) => (Start::Agent, Tier::Rules, r),
                None => (Start::Person, Tier::Rules, "chat relay"),
            }
        } else if first.and_then(|m| sent.call_gap(m.ts, i)).is_some_and(|g| g >= -1000 && g <= sent.start_window) {
            (Start::Agent, Tier::Rules, "opened just after an agent's message tool call")
        } else if let Some(m) = first {
            let sub = s.origin == Origin::Subagent;
            match m
                .machine
                .filter(|_| !m.quoted)
                .or_else(|| m.template.filter(|t| !m.quoted && tpl.contains(t)).map(|_| "template"))
                .filter(|r| !interactive_tool_exempt(s.source, sub, r))
            {
                Some(r) => (Start::Agent, Tier::Rules, r),
                None => (Start::Person, Tier::Rules, "no agent rule matched"),
            }
        } else if !live.is_empty() {
            (Start::Agent, Tier::Structure, "sidechain session")
        } else {
            (Start::Unknown, Tier::Rules, "no message")
        };
        let mut voices: VoiceCounts = [0; 3];
        let mut prompts = Vec::new();
        let is_sub = s.origin == Origin::Subagent;
        let top_interactive = !is_sub && s.origin != Origin::Scripted;
        let (followups_total, followups_unmatched) = if start == Start::Agent && top_interactive {
            let mut total = 0usize;
            let mut unmatched = 0usize;
            for m in &live {
                if m.sidechain || first.is_some_and(|f| std::ptr::eq(f, *m)) {
                    continue;
                }
                total += 1;
                if message_rule(m, &sent, &tpl, Some(i), &sent.machines[i], s.source, is_sub).is_none() {
                    unmatched += 1;
                }
            }
            (total, unmatched)
        } else {
            (0, 0)
        };
        let (start, rule) = if start == Start::Agent
            && top_interactive
            && rule == "over the word limit"
            && followups_unmatched >= 10
            && followups_unmatched * 100 >= followups_total * 85
        {
            (Start::Person, "multi-turn conversation")
        } else {
            (start, rule)
        };
        let person_followups = start == Start::Agent && top_interactive && followups_unmatched >= 3;
        let mut interruptions = if start == Start::Person { s.interruptions.clone() } else { Vec::new() };
        if start != Start::Script {
            for m in &live {
                let v = match start {
                    _ if m.sidechain => 1,
                    Start::Script => unreachable!(),
                    Start::Unknown => 2,
                    Start::Agent if first.is_some_and(|f| std::ptr::eq(f, *m)) => 1,
                    Start::Agent => {
                        if message_rule(m, &sent, &tpl, Some(i), &sent.machines[i], s.source, is_sub).is_some() {
                            1
                        } else if person_followups {
                            interruptions.extend(s.abort_before.get(&m.key));
                            prompts.push(Prompt { ts: m.ts, correction: m.correction, source: PromptSource::of(s.source), machine: s.machine });
                            0
                        } else {
                            2
                        }
                    }
                    Start::Person => {
                        if message_rule(m, &sent, &tpl, Some(i), &sent.machines[i], s.source, is_sub).is_some() {
                            1
                        } else {
                            interruptions.extend(s.abort_before.get(&m.key));
                            prompts.push(Prompt { ts: m.ts, correction: m.correction, source: PromptSource::of(s.source), machine: s.machine });
                            0
                        }
                    }
                };
                voices[v] += 1;
            }
        }
        decisions.push(Decision {
            subagent: s.origin == Origin::Subagent,
            start,
            tier,
            rule,
            parent,
            rules_prompts: prompts.len() as u64,
            prompts,
            voices,
            interruptions,
            first_call_gap: first.and_then(|m| sent.call_gap(m.ts, i)),
            rules_start: start,
            rules_rule: rule,
            rules_voices: voices,
            app: None,
        });
    }

    let mut orphan_prompts: Vec<Prompt> = Vec::new();
    let mut matched: HashSet<&str> = HashSet::new();
    if let Some(app) = app {
        for (i, s) in ss.iter().enumerate() {
            let found = if s.source == SourceId::OpenCode {
                app.sessions.get_key_value(s.id.as_str())
            } else {
                app.sessions
                    .get_key_value(s.id.as_str())
                    .or_else(|| app.sessions.get_key_value(s.id.to_ascii_lowercase().as_str()))
            };
            let Some((key, rec)) = found else { continue };
            matched.insert(key.as_str());
            if rec.started_by == Who::System {
                stats.app_sessions_imported += 1;
                if rec.subagent {
                    let d = &mut decisions[i];
                    d.subagent = true;
                    d.start = Start::Agent;
                    if let Some(p) = rec.parent.as_deref().and_then(|p| find_parent(i, p)) {
                        d.parent = Some(p);
                    }
                }
                continue;
            }
            stats.app_sessions_matched += 1;
            let d = &mut decisions[i];
            d.subagent |= rec.subagent;
            d.start = if rec.started_by == Who::Person && !d.subagent { Start::Person } else { Start::Agent };
            d.tier = Tier::AppRecord;
            d.rule = "app record";
            if let Some(p) = rec.parent.as_deref().and_then(|p| find_parent(i, p)) {
                d.parent = Some(p);
            } else if s.source.is_pi_family() && rec.started_by == Who::Person && !d.subagent {
                d.parent = None;
            }
            d.prompts = rec
                .messages
                .iter()
                .filter(|m| m.who == Who::Person)
                .map(|m| Prompt { ts: m.ts, correction: m.correction, source: PromptSource::T3, machine: s.machine })
                .collect();
            let person = d.prompts.len() as u64;
            let agent = rec.messages.iter().filter(|m| m.who == Who::Agent).count() as u64;
            d.voices = [person, agent, 0];
            d.interruptions = rec.stops.clone();
            d.app = Some((d.start, d.voices));
        }
        for (id, rec) in &app.sessions {
            if matched.contains(id.as_str()) || rec.started_by == Who::System {
                continue;
            }
            stats.app_sessions_off_disk += 1;
            for m in rec.messages.iter().filter(|m| m.who == Who::Person) {
                stats.app_prompts_off_disk += 1;
                orphan_prompts.push(Prompt { ts: m.ts, correction: m.correction, source: PromptSource::T3, machine: m.machine });
            }
        }
        for m in app.unplaced.iter().filter(|m| m.who == Who::Person) {
            stats.app_unplaced_prompts += 1;
            orphan_prompts.push(Prompt { ts: m.ts, correction: m.correction, source: PromptSource::T3, machine: m.machine });
        }
    }

    let spans: HashMap<&str, (Ms, Ms)> = {
        let mut m: HashMap<&str, (Ms, Ms)> = HashMap::new();
        for s in ss {
            if let (Some(a), Some(b)) = (s.acts.first(), s.acts.last()) {
                let e = m.entry(s.id.as_str()).or_insert((a.0, b.0));
                e.0 = e.0.min(a.0);
                e.1 = e.1.max(b.0);
            }
        }
        m
    };
    let lower: HashMap<String, &str> = spans.keys().map(|k| (k.to_ascii_lowercase(), *k)).collect();
    let slack = 10 * MINUTE;
    for ((source, machine, sid), msgs) in &hist_groups {
        stats.history_entries += msgs.len() as u64;
        if app.is_some_and(|a| a.sessions.get(sid.as_str()).is_some_and(|r| r.started_by != Who::System)) {
            stats.history_in_app_record += msgs.len() as u64;
            continue;
        }
        let span = lower.get(sid).and_then(|k| spans.get(k));
        let open: Vec<&Msg> = msgs
            .iter()
            .filter(|m| {
                let covered = span.is_some_and(|(a, b)| m.ts >= a - slack && m.ts <= b + slack);
                if covered {
                    stats.history_covered += 1;
                }
                !covered
            })
            .collect();
        let Some(first) = open.first() else { continue };
        let mut loops: HashMap<u64, usize> = HashMap::new();
        for k in open.iter().filter_map(|m| m.loop_key) {
            *loops.entry(k).or_insert(0) += 1;
        }
        let repeats = crate::ruleset::get().common.loop_repeats;
        let rule_of = |m: &Msg| -> Option<&'static str> {
            message_rule(m, &sent, &tpl, None, std::slice::from_ref(machine), *source, false).or_else(|| m.loop_key.filter(|k| !m.quoted && loops[k] >= repeats).map(|_| "loop"))
        };
        if let Some(r) = rule_of(first) {
            *stats.history_dropped.entry(r).or_insert(0) += open.len() as u64;
            continue;
        }
        for m in open {
            match rule_of(m) {
                Some(r) => *stats.history_dropped.entry(r).or_insert(0) += 1,
                None => {
                    stats.history_prompts += 1;
                    orphan_prompts.push(Prompt { ts: m.ts, correction: m.correction, source: PromptSource::of(*source), machine: *machine });
                    if let Some(folder) = hist_folders.get(&(*source, *machine, sid.clone())) {
                        orphan_folders.push((m.ts, folder.clone()));
                    } else if let Some(label) = hist_labels.get(&(*source, *machine, sid.clone())) {
                        orphan_labels.push((m.ts, label.clone()));
                    }
                }
            }
        }
    }
    orphan_prompts.sort_by_key(|p| p.ts);
    Outcome { decisions, orphan_prompts, orphan_folders, orphan_labels, stats }
}

/// Rules alone scored against the app record, over the sessions it has.
#[derive(Default, Debug)]
pub struct Score {
    pub sessions: u64,
    pub tp: u64,
    pub fp: u64,
    pub fn_: u64,
    pub tn: u64,
    /// Rules said unknown: by what the record says.
    pub unknown_person: u64,
    pub unknown_agent: u64,
    pub by_rule: BTreeMap<(&'static str, &'static str, &'static str), u64>,
    pub rules_prompts: u64,
    pub app_person: u64,
    pub app_agent: u64,
    pub rules_person_beyond_app: u64,
    pub rules_voices: VoiceCounts,
}

impl Score {
    pub fn precision(&self) -> f64 {
        self.tp as f64 / (self.tp + self.fp).max(1) as f64
    }
    pub fn recall(&self) -> f64 {
        self.tp as f64 / (self.tp + self.fn_ + self.unknown_person).max(1) as f64
    }
}

pub fn score(decisions: &[Decision]) -> Score {
    let mut sc = Score::default();
    for d in decisions {
        let Some((truth, app_voices)) = d.app else { continue };
        sc.sessions += 1;
        match (d.rules_start, truth) {
            (Start::Person, Start::Person) => sc.tp += 1,
            (Start::Person, _) => sc.fp += 1,
            (Start::Agent | Start::Script, Start::Person) => sc.fn_ += 1,
            (Start::Agent | Start::Script, _) => sc.tn += 1,
            (Start::Unknown, Start::Person) => sc.unknown_person += 1,
            (Start::Unknown, _) => sc.unknown_agent += 1,
        }
        *sc.by_rule.entry((d.rules_rule, d.rules_start.id(), truth.id())).or_insert(0) += 1;
        sc.rules_prompts += d.rules_prompts;
        sc.app_person += app_voices[0];
        sc.app_agent += app_voices[1];
        sc.rules_person_beyond_app += d.rules_prompts.saturating_sub(app_voices[0]);
        for k in 0..3 {
            sc.rules_voices[k] += d.rules_voices[k];
        }
    }
    sc
}

#[cfg(test)]
mod tests {
    use super::*;

    fn decision(subagent: bool, start: Start, parent: Option<usize>) -> Decision {
        Decision {
            subagent,
            start,
            tier: Tier::Rules,
            rule: "test",
            parent,
            prompts: Vec::new(),
            voices: [0; 3],
            interruptions: Vec::new(),
            first_call_gap: None,
            rules_start: start,
            rules_rule: "test",
            rules_voices: [0; 3],
            rules_prompts: 0,
            app: None,
        }
    }

    #[test]
    fn claude_and_codex_keep_the_sender_parent_when_t3_records_a_person_start() {
        use crate::event::{Event, Sink};
        use crate::session::SessionAcc;
        use crate::t3::T3Session;
        let task = "check the web tests for the new fixture";
        for source in [SourceId::ClaudeCode, SourceId::Codex] {
            let mut sender = SessionAcc::new(source, "sender".into(), 0, 100);
            sender.emit(Event::Activity { ts: 1 });
            sender.emit(Event::AgentMessage { ts: 1, text: task });
            let mut child = SessionAcc::new(source, "child".into(), 0, 100);
            child.emit(Event::Prompt { ts: 2, key: 1, text: task, quoted: false });
            let sessions = [sender.finish(0).unwrap(), child.finish(0).unwrap()];
            let mut app = AppRecord::default();
            app.sessions.insert("child".into(), T3Session { started_by: Who::Person, subagent: false, parent: None, messages: vec![], stops: vec![] });
            let result = decide(Input { sessions: &sessions, history: vec![], app: Some(&app) });
            let child = &result.decisions[1];
            assert_eq!(child.start, Start::Person);
            assert_eq!(child.parent, Some(0), "{source:?}");
            assert!(child.started_by_agents());
        }
    }

    #[test]
    fn started_by_agents_counts_subagents_and_known_parents() {
        assert!(decision(false, Start::Agent, None).started_by_agents());
        assert!(decision(true, Start::Unknown, None).started_by_agents(), "every subagent");
        assert!(decision(false, Start::Person, Some(0)).started_by_agents(), "a known parent, though T3 says the person");
        assert!(!decision(false, Start::Person, None).started_by_agents());
        assert!(!decision(false, Start::Unknown, None).started_by_agents());
    }

    #[test]
    fn pi_skill_expansions_and_negative_call_gaps_stay_person_started() {
        use crate::event::{Event, Sink};
        use crate::session::SessionAcc;
        let big_skill = format!("<skill name=\"lint\">{}</skill>\nrun this", "word ".repeat(450));
        let mut pi = SessionAcc::new(SourceId::Pi, "pi-skill-1".into(), 0, 100_000);
        pi.emit(Event::Prompt { ts: 10_000, key: 1, text: &big_skill, quoted: false });
        pi.emit(Event::Prompt { ts: 20_000, key: 2, text: "looks good, continue", quoted: false });

        let mut human = SessionAcc::new(SourceId::Codex, "human-early".into(), 0, 100_000);
        human.emit(Event::Prompt { ts: 50_000, key: 3, text: "fix the build", quoted: false });
        human.emit(Event::Prompt { ts: 60_000, key: 4, text: "try again", quoted: false });

        // Another session calls a spawn tool 3.8 s AFTER human opened.
        let mut caller = SessionAcc::new(SourceId::Codex, "caller".into(), 0, 100_000);
        caller.emit(Event::Prompt { ts: 40_000, key: 5, text: "start worker", quoted: false });
        caller.emit(Event::ToolCall { ts: 53_800, name: "spawn_agent", done: false });

        let sessions = [pi.finish(0).unwrap(), human.finish(0).unwrap(), caller.finish(0).unwrap()];
        let out = decide(Input { sessions: &sessions, history: vec![], app: None });
        assert_eq!(out.decisions[0].start, Start::Person);
        assert_eq!(out.decisions[0].voices, [2, 0, 0]);
        assert_eq!(out.decisions[1].start, Start::Person);
        assert_eq!(out.decisions[1].voices, [2, 0, 0]);
    }

    #[test]
    fn multi_turn_human_followups_resolve_instead_of_uncertain() {
        use crate::event::{Event, Sink};
        use crate::session::SessionAcc;
        let long_doc = "spec ".repeat(500);
        let mut s = SessionAcc::new(SourceId::Pi, "pi-long-doc".into(), 0, 500_000);
        s.emit(Event::Prompt { ts: 1_000, key: 1, text: &long_doc, quoted: false });
        for k in 2..=12u64 {
            s.emit(Event::Prompt { ts: (k as i64) * 10_000, key: k, text: "next step please", quoted: false });
        }
        let mut handed = SessionAcc::new(SourceId::Codex, "handed".into(), 0, 500_000);
        handed.emit(Event::Prompt { ts: 1_000, key: 100, text: "Act as the worker agent.\n\nDo the build.", quoted: false });
        for k in 101..=104u64 {
            handed.emit(Event::Prompt { ts: ((k - 100) as i64) * 10_000, key: k, text: "adjust that margin", quoted: false });
        }
        let sessions = [s.finish(0).unwrap(), handed.finish(0).unwrap()];
        let out = decide(Input { sessions: &sessions, history: vec![], app: None });
        assert_eq!(out.decisions[0].start, Start::Person);
        assert_eq!(out.decisions[0].voices[2], 0);
        assert_eq!(out.decisions[1].start, Start::Agent);
        assert_eq!(out.decisions[1].voices, [4, 1, 0]);
    }

    #[test]
    fn claude_dont_ask_requires_programmatic_entrypoint_and_preserves_interactive_cli() {
        use crate::session::SessionAcc;
        // interactive cli with permissionMode=dontAsk must keep its prompt.
        let mut st_cli = crate::claude::State::default();
        let mut cli = SessionAcc::new(SourceId::ClaudeCode, "cli-dontask".into(), 0, i64::MAX);
        let cli_line = br#"{"type":"user","timestamp":"2026-05-10T10:00:00.000Z","entrypoint":"cli","permissionMode":"dontAsk","uuid":"u1","message":{"role":"user","content":"fix the parser"}}"#;
        assert!(crate::claude::line(cli_line, &mut st_cli, &mut cli));

        // Programmatic sdk-cli with permissionMode=dontAsk is scripted.
        let mut st_sdk = crate::claude::State::default();
        let mut sdk = SessionAcc::new(SourceId::ClaudeCode, "eval-batch-1".into(), 0, i64::MAX);
        let sdk_line = br#"{"type":"user","timestamp":"2026-05-10T10:00:00.000Z","entrypoint":"sdk-cli","permissionMode":"dontAsk","uuid":"u2","message":{"role":"user","content":"run eval task 42"}}"#;
        assert!(crate::claude::line(sdk_line, &mut st_sdk, &mut sdk));

        // Programmatic entrypoint with explicit human origin stays interactive.
        let mut st_hum = crate::claude::State::default();
        let mut hum = SessionAcc::new(SourceId::ClaudeCode, "t3-human".into(), 0, i64::MAX);
        let hum_line = br#"{"type":"user","timestamp":"2026-05-10T10:00:00.000Z","entrypoint":"t3-code","permissionMode":"dontAsk","origin":{"kind":"human"},"uuid":"u3","message":{"role":"user","content":"check tests"}}"#;
        assert!(crate::claude::line(hum_line, &mut st_hum, &mut hum));

        let sessions = [cli.finish(0).unwrap(), sdk.finish(0).unwrap(), hum.finish(0).unwrap()];
        let out = decide(Input { sessions: &sessions, history: vec![], app: None });
        assert_eq!(out.decisions[0].start, Start::Person);
        assert!(!out.decisions[0].is_scripted());
        assert_eq!(out.decisions[0].prompts.len(), 1);
        assert_eq!(out.decisions[0].voices, [1, 0, 0]);

        assert_eq!(out.decisions[1].start, Start::Script);
        assert!(out.decisions[1].is_scripted());
        assert!(!out.decisions[1].started_by_agents());
        assert_eq!(out.decisions[1].voices, [0, 0, 0]);
        assert!(out.decisions[1].prompts.is_empty());

        assert_eq!(out.decisions[2].start, Start::Person);
        assert_eq!(out.decisions[2].prompts.len(), 1);
    }

    #[test]
    fn pi_relay_envelope_requires_message_boundary_and_never_flips_agent_start() {
        use crate::event::{Event, Sink};
        use crate::session::SessionAcc;
        // Pi session starting with long agent brief + later message
        // quoting "Sender (untrusted metadata):" must stay Start::Agent.
        let long_brief = "brief ".repeat(450);
        let mut quoted_later = SessionAcc::new(SourceId::Pi, "pi-quoted-later".into(), 0, 100_000);
        quoted_later.emit(Event::Prompt { ts: 10_000, key: 1, text: &long_brief, quoted: false });
        quoted_later.emit(Event::Prompt {
            ts: 20_000,
            key: 2,
            text: "Look at this log:\nSender (untrusted metadata):\n{\"id\":\"u1\"}",
            quoted: false,
        });

        // Genuine OpenClaw relay at line 0 with fenced JSON envelope stays Start::Person.
        let relay_msg = format!(
            "Conversation info (untrusted metadata):\n```json\n{{\"chat\":\"c1\"}}\n```\n{}",
            "details ".repeat(450)
        );
        let mut genuine_relay = SessionAcc::new(SourceId::Pi, "pi-relay".into(), 0, 100_000);
        genuine_relay.emit(Event::Prompt { ts: 30_000, key: 3, text: &relay_msg, quoted: false });

        let sessions = [quoted_later.finish(0).unwrap(), genuine_relay.finish(0).unwrap()];
        let out = decide(Input { sessions: &sessions, history: vec![], app: None });
        assert_eq!(out.decisions[0].start, Start::Agent, "mid-thread quoted heading must not flip session start");
        assert_eq!(out.decisions[1].start, Start::Person, "complete line-0 fenced envelope stays person-started");
    }

    #[test]
    fn opencode_and_antigravity_keep_long_human_briefs_while_flagging_structural_dispatches() {
        use crate::event::{Event, Sink};
        use crate::session::SessionAcc;
        let mut dispatch = SessionAcc::new(SourceId::OpenCode, "oc-task".into(), 0, 100_000);
        dispatch.emit(Event::Prompt {
            ts: 10_000,
            key: 1,
            text: "[Thu 2026-03-26 15:15 GMT] # Task: fix: per-subcommand --help",
            quoted: false,
        });

        let mut dispatch_ts = SessionAcc::new(SourceId::OpenCode, "oc-ts".into(), 0, 100_000);
        dispatch_ts.emit(Event::Prompt {
            ts: 11_000,
            key: 11,
            text: "[Wed 2026-03-18 18:25 GMT] PRIORITY TASK — Do NOT respond to heartbeats until done.",
            quoted: false,
        });

        let mut dispatch_md = SessionAcc::new(SourceId::OpenCode, "oc-md".into(), 0, 100_000);
        dispatch_md.emit(Event::Prompt {
            ts: 12_000,
            key: 12,
            text: "\"\n## Task: Verify queue\n\n## Description\nCheck pending jobs.",
            quoted: false,
        });

        let long_brief = "brief ".repeat(450);
        let mut long_oc = SessionAcc::new(SourceId::OpenCode, "oc-long".into(), 0, 100_000);
        long_oc.emit(Event::Prompt { ts: 15_000, key: 2, text: &long_brief, quoted: false });

        let mut long_ag = SessionAcc::new(SourceId::Antigravity, "ag-long".into(), 0, 100_000);
        long_ag.emit(Event::Prompt { ts: 16_000, key: 5, text: &long_brief, quoted: false });

        let mut harness_ag = SessionAcc::new(SourceId::Antigravity, "ag-harness".into(), 0, 100_000);
        harness_ag.emit(Event::Prompt {
            ts: 17_000,
            key: 6,
            text: "<openbot-developer-instructions>\nRun the suite.",
            quoted: false,
        });

        let mut two_turn_dontask = SessionAcc::new(SourceId::ClaudeCode, "cl-da-2t".into(), 0, 100_000);
        two_turn_dontask.emit(Event::Session {
            id: Some("cl-da-2t"),
            parent: None,
            cwd: None,
            origin: Some((Origin::Scripted, "dontAsk")),
        });
        two_turn_dontask.emit(Event::Prompt { ts: 18_000, key: 7, text: "fix the typo", quoted: false });
        two_turn_dontask.emit(Event::Prompt { ts: 19_000, key: 8, text: "now run tests", quoted: false });

        let mut human = SessionAcc::new(SourceId::OpenCode, "oc-human".into(), 0, 100_000);
        human.emit(Event::Prompt { ts: 20_000, key: 3, text: "[Mon 2026-03-09 10:00 GMT] fix the chart tooltip", quoted: false });

        let mut sub = SessionAcc::new(SourceId::OpenCode, "oc-sub".into(), 0, 100_000);
        sub.emit(Event::Session { id: None, parent: Some("oc-human"), cwd: None, origin: Some((Origin::Subagent, "OpenCode subagent")) });
        sub.emit(Event::Prompt { ts: 25_000, key: 4, text: "check the build", quoted: false });

        let sessions = [
            dispatch.finish(0).unwrap(),
            dispatch_ts.finish(0).unwrap(),
            dispatch_md.finish(0).unwrap(),
            long_oc.finish(0).unwrap(),
            long_ag.finish(0).unwrap(),
            harness_ag.finish(0).unwrap(),
            two_turn_dontask.finish(0).unwrap(),
            human.finish(0).unwrap(),
            sub.finish(0).unwrap(),
        ];
        let out = decide(Input { sessions: &sessions, history: vec![], app: None });
        assert_eq!(out.decisions[0].start, Start::Agent, "timestamped # Task: stays agent-started");
        assert_eq!(out.decisions[1].start, Start::Agent, "timestamped OpenClaw priority dispatch stays agent-started");
        assert_eq!(out.decisions[2].start, Start::Agent, "quoted ## Task: with ## section stays agent-started");
        assert_eq!(out.decisions[3].start, Start::Person, "ordinary long OpenCode prompt stays person-started");
        assert_eq!(out.decisions[3].voices, [1, 0, 0]);
        assert_eq!(out.decisions[4].start, Start::Person, "ordinary long Antigravity prompt stays person-started");
        assert_eq!(out.decisions[4].voices, [1, 0, 0]);
        assert_eq!(out.decisions[5].start, Start::Agent, "structural harness wrapper in Antigravity stays agent-started");
        assert_eq!(out.decisions[6].start, Start::Person, "2-turn dontAsk session with 1 human follow-up stays person-started");
        assert_eq!(out.decisions[7].start, Start::Person);
        assert_eq!(out.decisions[7].voices, [1, 0, 0]);
        assert_eq!(out.decisions[8].start, Start::Agent);
        assert!(out.decisions[8].subagent);
    }

    #[test]
    fn root_level_claude_agent_files_link_parent_and_sidechain_only_sessions_start_as_agent() {
        use crate::event::{Event, Sink};
        use crate::session::SessionAcc;
        let mut parent = SessionAcc::new(SourceId::ClaudeCode, "11111111-2222-3333-4444-555555555555".into(), 0, i64::MAX);
        parent.emit(Event::Prompt { ts: 10_000, key: 1, text: "check the module", quoted: false });

        let mut st = crate::claude::State::default();
        let mut child = SessionAcc::new(SourceId::ClaudeCode, "agent-a1b2c3d4".into(), 0, i64::MAX);
        crate::claude::start(true, None, "agent-a1b2c3d4", &mut st, &mut child);
        let line = br#"{"type":"user","timestamp":"2026-05-10T10:00:05.000Z","isSidechain":true,"sessionId":"11111111-2222-3333-4444-555555555555","uuid":"u2","message":{"role":"user","content":"inspect module"}}"#;
        assert!(crate::claude::line(line, &mut st, &mut child));

        let mut side = SessionAcc::new(SourceId::ClaudeCode, "side-only".into(), 0, i64::MAX);
        side.emit(Event::Relayed { ts: 20_000, key: 3, text: "background task" });

        let sessions = [parent.finish(0).unwrap(), child.finish(0).unwrap(), side.finish(0).unwrap()];
        let out = decide(Input { sessions: &sessions, history: vec![], app: None });
        assert!(out.decisions[1].subagent);
        assert_eq!(out.decisions[1].parent, Some(0));
        assert_eq!(out.decisions[2].start, Start::Agent);
        assert_eq!(out.decisions[2].rule, "sidechain session");
    }

    #[test]
    fn mixed_case_opencode_t3_session_ids_match_once_without_double_counting() {
        use crate::event::{Event, Sink};
        use crate::session::SessionAcc;
        use crate::t3::{T3Msg, T3Session};
        for sid in ["ses_lower123", "ses_MixedCase456"] {
            let mut oc = SessionAcc::new(SourceId::OpenCode, sid.into(), 0, i64::MAX);
            oc.emit(Event::Prompt { ts: 10_000, key: 1, text: "implement chart", quoted: false });
            let sessions = [oc.finish(0).unwrap()];
            let mut app = AppRecord::default();
            app.sessions.insert(
                sid.into(),
                T3Session {
                    started_by: Who::Person,
                    subagent: false,
                    parent: None,
                    messages: vec![T3Msg { rowid: 1, key: 1, ts: 10_000, who: Who::Person, correction: false, machine: 0 }],
                    stops: vec![],
                },
            );
            let out = decide(Input { sessions: &sessions, history: vec![], app: Some(&app) });
            assert_eq!(out.stats.app_sessions_matched, 1, "{sid}");
            assert_eq!(out.stats.app_sessions_off_disk, 0, "{sid}");
            assert_eq!(out.decisions[0].prompts.len(), 1, "{sid}");
            assert!(out.orphan_prompts.is_empty(), "{sid}");
        }
    }
}
