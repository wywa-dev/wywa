use crate::event::{hash, SourceId};
use crate::session::{SessionSummary, WYWO_MARKER};
use crate::t3::{AppRecord, Who};
use serde::Serialize;
use std::collections::{BTreeMap, HashSet};
use std::path::Path;

const SIZE: usize = 300;
const SNIPPET_BYTES: usize = 1200;
const SEED: u64 = 0x631ed23f9a6b87db;
const CONTEXT_HEAD: usize = 200;
const CONTEXT_TAIL: usize = 450;
const CONTEXT_WHOLE: usize = 670;
const CONTEXT_GAP: &str = " […] ";

#[derive(Serialize)]
pub struct Snippet {
    agent: &'static str,
    text: String,
    context: String,
}

/// The agent's latest message in a session, kept only as far as a sample row shows it:
/// whole when it fits, otherwise its first and last characters.
#[derive(Default)]
pub struct Context {
    head: String,
    head_chars: usize,
    tail: String,
    chars: usize,
    /// The hash of the whole current message while it is one fresh block, for the repeat check.
    last: Option<u64>,
}

impl Context {
    /// `fresh` starts a new message; otherwise `text` is another block of the current one.
    /// A fresh message that repeats the current one (Codex logs each reply twice) is ignored.
    pub fn push(&mut self, text: &str, fresh: bool) {
        if fresh {
            let h = hash(text.as_bytes());
            if self.last == Some(h) {
                return;
            }
            *self = Context { last: Some(h), ..Context::default() };
        } else {
            self.last = None;
            if self.chars > 0 && !text.is_empty() {
                self.add("\n\n");
            }
        }
        self.add(text);
    }

    fn add(&mut self, mut text: &str) {
        if self.head_chars < CONTEXT_HEAD {
            let room = CONTEXT_HEAD - self.head_chars;
            let end = text.char_indices().nth(room).map_or(text.len(), |(i, _)| i);
            self.head.push_str(&text[..end]);
            let taken = text[..end].chars().count();
            self.head_chars += taken;
            self.chars += taken;
            text = &text[end..];
        }
        self.tail.push_str(text);
        self.chars += text.chars().count();
        if self.tail.len() > 8 * CONTEXT_TAIL {
            let start = last_chars(&self.tail, CONTEXT_TAIL);
            self.tail.drain(..start);
        }
    }

    pub fn render(&self) -> String {
        if self.chars <= CONTEXT_WHOLE {
            return format!("{}{}", self.head, self.tail);
        }
        format!("{}{CONTEXT_GAP}{}", self.head, &self.tail[last_chars(&self.tail, CONTEXT_TAIL)..])
    }
}

pub fn trim_context(text: &str) -> String {
    let mut c = Context::default();
    c.push(text, true);
    c.render()
}

fn last_chars(text: &str, n: usize) -> usize {
    text.char_indices().rev().nth(n - 1).map_or(0, |(i, _)| i)
}

/// The prompts with the lowest ranks, each with the order of the file it came from. Two files can hold the same
/// prompt with different context before it; the one earlier in the scan's job order wins, so the sample does not
/// depend on which thread finished first.
#[derive(Default)]
pub struct Sample(BTreeMap<u64, (usize, Snippet)>);

impl Sample {
    fn rank(key: u64) -> u64 {
        let mut x = key ^ SEED;
        x = (x ^ (x >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
        x = (x ^ (x >> 27)).wrapping_mul(0x94d049bb133111eb);
        x ^ (x >> 31)
    }

    fn wants(&self, rank: u64) -> bool {
        !self.0.contains_key(&rank) && (self.0.len() < SIZE || self.0.last_key_value().is_some_and(|(&last, _)| rank < last))
    }

    fn insert(&mut self, rank: u64, order: usize, snippet: Snippet) {
        if let Some((held, _)) = self.0.get(&rank) {
            if order < *held {
                self.0.insert(rank, (order, snippet));
            }
            return;
        }
        if self.wants(rank) {
            self.0.insert(rank, (order, snippet));
            if self.0.len() > SIZE {
                self.0.pop_last();
            }
        }
    }

    pub fn record(&mut self, key: u64, source: SourceId, text: &str, context: impl FnOnce() -> String) {
        let rank = Self::rank(key);
        if !text.is_empty() && self.wants(rank) {
            let agent = match source {
                SourceId::ClaudeCode => "claude",
                SourceId::Codex => "codex",
                SourceId::Pi => "pi",
                _ => return,
            };
            let mut end = text.len().min(SNIPPET_BYTES);
            while !text.is_char_boundary(end) {
                end -= 1;
            }
            self.insert(rank, usize::MAX, Snippet { agent, text: text[..end].to_owned(), context: context() });
        }
    }

    /// A Pi session's rows, given to the agent its model family routes them to.
    pub fn route(mut self, to: SourceId) -> Self {
        let agent = if to == SourceId::Codex { "codex" } else { "claude" };
        for (_, snippet) in self.0.values_mut() {
            snippet.agent = agent;
        }
        self
    }

    /// Adds the prompts one file's scan kept, `order` being that file's place in the scan's job order.
    pub fn merge(&mut self, other: Self, order: usize) {
        for (rank, (_, snippet)) in other.0 {
            self.insert(rank, order, snippet);
        }
    }

    fn add_t3(&mut self, db: &Path, app: &AppRecord, sessions: &[SessionSummary], permitted: &[SourceId]) -> rusqlite::Result<()> {
        let c = crate::t3::open(db)?;
        let mut route = c.prepare(
            "select m.thread_id, r.provider, coalesce(p.driver,p.provider), json_extract(m.payload_json,'$.text'), m.created_at, r.provider_thread_id
             from orchestration_v2_projection_messages m
             join orchestration_v2_projection_runs r on r.run_id = m.run_id and r.thread_id = m.thread_id
             join orchestration_v2_projection_provider_threads p on p.provider_thread_id = r.provider_thread_id and p.thread_id = r.thread_id
             where m.rowid = ?1",
        )?;
        let mut first = c.prepare(
            "select json_extract(payload_json,'$.text') from orchestration_v2_projection_messages
             where thread_id = ?1 and role = 'user' order by created_at, rowid limit 1",
        )?;
        let mut before = c.prepare(
            "select json_extract(m.payload_json,'$.text') from orchestration_v2_projection_messages m
             join orchestration_v2_projection_runs r on r.run_id = m.run_id and r.thread_id = m.thread_id
             where m.thread_id = ?1 and m.role = 'assistant' and r.provider_thread_id = ?4 and r.provider = ?5
               and trim(coalesce(json_extract(m.payload_json,'$.text'), ''), ' ' || char(9, 10, 13)) != ''
               and (m.created_at < ?2 or (m.created_at = ?2 and m.rowid < ?3))
             order by m.created_at desc, m.rowid desc limit 1",
        )?;
        let source = |provider: &str| match provider {
            "claudeAgent" | "claude-code" | "claude" => Some(SourceId::ClaudeCode),
            "codex" => Some(SourceId::Codex),
            _ => None,
        };
        let mut wywo_threads = std::collections::HashMap::new();
        let mut seen_sessions = HashSet::new();
        for s in sessions {
            if !permitted.contains(&s.source) || !s.sample_route || !seen_sessions.insert((s.source, &s.id)) {
                continue;
            }
            let Some(record) = app.sessions.get(&s.id.to_ascii_lowercase()).filter(|r| r.started_by != Who::System) else { continue };
            for msg in record.messages.iter().filter(|msg| msg.who != Who::System) {
                let key = hash(&msg.rowid.to_le_bytes()) ^ (1u64 << 63);
                if !self.wants(Self::rank(key)) {
                    continue;
                }
                let mut rows = route.query([msg.rowid])?;
                let Some(row) = rows.next()? else { continue };
                let provider: Option<String> = row.get(1)?;
                let driver: Option<String> = row.get(2)?;
                if provider.as_deref().and_then(source) != Some(s.source) || driver.as_deref().and_then(source) != Some(s.source) {
                    continue;
                }
                let thread: String = row.get(0)?;
                let at: String = row.get(4)?;
                let provider_thread: Option<String> = row.get(5)?;
                let is_wywo = wywo_threads.entry(thread.clone()).or_insert_with_key(|id| {
                    first.query_row([id], |r| r.get::<_, Option<String>>(0)).unwrap_or_default()
                        .is_some_and(|text| text.starts_with(WYWO_MARKER))
                });
                if !*is_wywo {
                    if let Some(text) = row.get::<_, Option<String>>(3)? {
                        let context = || {
                            before.query_row(rusqlite::params![thread, at, msg.rowid, provider_thread, provider], |r| r.get::<_, Option<String>>(0))
                                .ok().flatten().map_or_else(String::new, |t| trim_context(&t))
                        };
                        self.record(key, s.source, &text, context);
                    }
                }
            }
        }
        Ok(())
    }

    pub fn finish(mut self, t3: Option<(&Path, &AppRecord)>, sessions: &[SessionSummary], permitted: &[SourceId]) -> Vec<Snippet> {
        if let Some((db, app)) = t3 {
            let _ = self.add_t3(db, app, sessions, permitted);
        }
        let agents: Vec<&str> = permitted.iter().map(|s| if *s == SourceId::Codex { "codex" } else { "claude" }).collect();
        self.0.into_values().map(|(_, snippet)| snippet).filter(|s| agents.contains(&s.agent)).collect()
    }
}
