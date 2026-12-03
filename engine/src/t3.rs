//! T3 Code's own record of who started each session and who sent each
//! user-role message, read straight from its database
//! (`~/.t3/userdata/statev2.sqlite`). The database is opened read-only and
//! never copied. Queries select ids, enums and timestamps; the text of a
//! message the person sent is read only to run the correction rules on it.

use crate::rules;
use crate::time::{parse_ts, Ms};
use rusqlite::blob::Blob;
use rusqlite::{Connection, DatabaseName, OpenFlags, OptionalExtension};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Instant;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Who {
    Person,
    Agent,
    /// Imported history: the record says nothing about who started it.
    System,
}

fn who(created_by: Option<&str>) -> Who {
    match created_by {
        Some("user") => Who::Person,
        Some("agent") => Who::Agent,
        _ => Who::System,
    }
}

#[derive(Clone, Copy, Debug)]
pub struct T3Msg {
    pub rowid: i64,
    pub ts: Ms,
    pub who: Who,
    pub correction: bool,
}

pub struct T3Session {
    pub started_by: Who,
    /// The session whose agent started this one, by the thread's lineage
    /// or the sender of its first message.
    pub parent: Option<String>,
    pub messages: Vec<T3Msg>,
    /// Stops sent with the app's default reason: the person pressing stop.
    pub stops: Vec<Ms>,
}

#[derive(Default)]
pub struct AppRecord {
    /// By session id: a Claude Code or Codex session UUID, lowercased, or
    /// `agent-<id>` for a Claude Code subagent file, or Pi's session-file key.
    pub sessions: HashMap<String, T3Session>,
    pi_files: HashMap<String, PathBuf>,
    /// User-role messages that could not be placed in a session.
    pub unplaced: Vec<T3Msg>,
    pub threads: u64,
    pub first_thread: Option<Ms>,
    pub timings: Vec<(&'static str, u128)>,
}

impl AppRecord {
    pub fn link_pi(&mut self, files: &crate::pi::Files) {
        if self.pi_files.is_empty() { return }
        let aliases: HashMap<_, _> = self.pi_files.drain().map(|(record, path)| {
            let id = files.resolve(&path).map(str::to_owned).unwrap_or_else(|| crate::pi::file_key(path.canonicalize().as_deref().unwrap_or(&path)));
            (record, id)
        }).collect();
        for (alias, primary) in &aliases {
            let Some(mut session) = self.sessions.remove(alias) else { continue };
            if let Some(s) = self.sessions.get_mut(primary) {
                if s.started_by == Who::System {
                    *s = session;
                    continue;
                }
                if session.started_by == Who::System { continue }
                s.messages.append(&mut session.messages);
                s.messages.sort_by_key(|m| m.ts);
                s.stops.append(&mut session.stops);
                s.stops.sort();
                s.stops.dedup();
            } else {
                self.sessions.insert(primary.clone(), session);
            }
        }
        for s in self.sessions.values_mut() {
            if let Some(id) = s.parent.as_ref().and_then(|id| aliases.get(id)) { s.parent = Some(id.clone()); }
        }
    }
}

const USER_STOP_REASON: &str = "Stopped by user";

fn pi_session_path(native_id: &str) -> bool {
    let drive = matches!(native_id.as_bytes(), [letter, b':', b'/' | b'\\', ..] if letter.is_ascii_alphabetic());
    native_id.ends_with(".jsonl") && (native_id.starts_with('/') || native_id.starts_with(r"\\\\") || drive)
}

fn is_source(driver: &str) -> bool {
    matches!(driver, "claudeAgent" | "claude-code" | "claude" | "codex")
}

fn is_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36 && b.iter().enumerate().all(|(i, c)| if [8, 13, 18, 23].contains(&i) { *c == b'-' } else { c.is_ascii_hexdigit() })
}

fn is_claude_agent_id(s: &str) -> bool {
    s.len() == 17 && s.bytes().all(|c| c.is_ascii_alphanumeric())
}

struct Thread {
    created: Ms,
    started_by: Who,
    lineage_parent: Option<String>,
    /// Provider sessions in this thread, oldest first: (created, session id).
    sessions: Vec<(Ms, String)>,
}

/// Reads a JSON column through SQLite's incremental blob I/O, from its
/// start, so the overflow pages of a long value are read only when needed.
struct Payload<'c> {
    conn: &'c Connection,
    table: &'static str,
    blob: Option<Blob<'c>>,
    buf: Vec<u8>,
}

impl<'c> Payload<'c> {
    fn new(conn: &'c Connection, table: &'static str) -> Self {
        Payload { conn, table, blob: None, buf: Vec::new() }
    }

    fn read(&mut self, rowid: i64, at_most: usize) -> rusqlite::Result<&[u8]> {
        match &mut self.blob {
            Some(b) => b.reopen(rowid)?,
            None => self.blob = Some(self.conn.blob_open(DatabaseName::Main, self.table, "payload_json", rowid, true)?),
        }
        let b = self.blob.as_ref().unwrap();
        self.buf.resize(b.len().min(at_most), 0);
        b.read_at_exact(&mut self.buf, 0)?;
        Ok(&self.buf)
    }
}

/// The string value of `"key":"…"` in compact JSON, after `after` when given.
fn json_str<'a>(json: &'a [u8], after: Option<&str>, key: &str) -> Option<&'a str> {
    let start = match after {
        Some(a) => memchr::memmem::find(json, format!("\"{a}\"").as_bytes())?,
        None => 0,
    };
    let pat = format!("\"{key}\":");
    let i = start + memchr::memmem::find(&json[start..], pat.as_bytes())? + pat.len();
    let rest = &json[i..];
    let rest = &rest[rest.iter().position(|b| !b.is_ascii_whitespace())?..];
    let body = rest.strip_prefix(b"\"")?;
    let end = body.iter().position(|b| *b == b'"' || *b == b'\\')?;
    (body.get(end) == Some(&b'"')).then(|| std::str::from_utf8(&body[..end]).ok()).flatten()
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct MessagePayload {
    #[serde(default)]
    created_by: Option<String>,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    sender_thread_id: Option<String>,
}

const HEAD_BYTES: usize = 1024;

pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    let c = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    c.pragma_update(None, "query_only", true)?;
    c.busy_timeout(std::time::Duration::from_secs(5))?;
    Ok(c)
}

pub fn read(path: &Path, from: Ms, to: Ms) -> Result<AppRecord, String> {
    use rusqlite::ErrorCode;
    open(path).and_then(|c| read_from(&c, from, to)).map_err(|e| {
        let reason = match e.sqlite_error_code() {
            Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked) => "database is locked",
            Some(ErrorCode::NotADatabase | ErrorCode::DatabaseCorrupt) => "database is corrupt",
            Some(ErrorCode::CannotOpen | ErrorCode::PermissionDenied) => "database could not be opened",
            _ => "database schema or contents could not be read",
        };
        reason.to_owned()
    })
}

pub fn read_from(c: &Connection, from: Ms, to: Ms) -> rusqlite::Result<AppRecord> {
    let mut rec = AppRecord::default();
    let mut t0 = Instant::now();
    let mut lap = |rec: &mut AppRecord, name: &'static str| {
        rec.timings.push((name, t0.elapsed().as_millis()));
        t0 = Instant::now();
    };

    let mut threads: HashMap<String, Thread> = HashMap::new();
    {
        let mut q = c.prepare(
            "select thread_id, created_at,
               json_extract(payload_json,'$.createdBy'),
               json_extract(payload_json,'$.lineage.relationshipToParent'),
               json_extract(payload_json,'$.lineage.parentThreadId'),
               json_type(payload_json,'$.historyOrigin') = 'text'
             from orchestration_v2_projection_threads",
        )?;
        let mut rows = q.query([])?;
        while let Some(r) = rows.next()? {
            let id: String = r.get(0)?;
            let created: Option<String> = r.get(1)?;
            let cb: Option<String> = r.get(2)?;
            let rel: Option<String> = r.get(3)?;
            let parent: Option<String> = r.get(4)?;
            let imported: Option<bool> = r.get(5)?;
            let created = created.and_then(|s| parse_ts(s.as_bytes())).unwrap_or(0);
            let mut started_by = who(cb.as_deref());
            if imported == Some(true) {
                started_by = Who::System;
            }
            rec.first_thread = Some(rec.first_thread.map_or(created, |f: Ms| f.min(created)));
            threads.insert(
                id,
                Thread { created, started_by, lineage_parent: parent.filter(|_| rel.as_deref() == Some("subagent")), sessions: Vec::new() },
            );
        }
    }
    rec.threads = threads.len() as u64;
    lap(&mut rec, "threads");

    let mut by_provider_thread: HashMap<String, String> = HashMap::new();
    {
        let mut q = c.prepare(
            "select provider_thread_id, thread_id, coalesce(driver, provider),
               json_extract(payload_json,'$.nativeThreadRef.nativeId'),
               json_extract(payload_json,'$.createdAt')
             from orchestration_v2_projection_provider_threads where thread_id is not null",
        )?;
        let mut rows = q.query([])?;
        while let Some(r) = rows.next()? {
            let ptid: String = r.get(0)?;
            let tid: String = r.get(1)?;
            let driver: Option<String> = r.get(2)?;
            let nid: Option<String> = r.get(3)?;
            let created: Option<String> = r.get(4)?;
            let Some(nid) = nid else { continue };
            let path = Path::new(&nid);
            let sid = match driver.as_deref() {
                // T3 provider-pi/adapter.ts:300–304 uses the session file itself as nativeId.
                Some("pi") if pi_session_path(&nid) => {
                    // Imports may name the same file. Keep their messages apart until the recorded thread wins.
                    let record = format!("pi-provider-{ptid}");
                    rec.pi_files.insert(record.clone(), path.to_owned());
                    record
                }
                Some(driver) if is_source(driver) && is_uuid(&nid) => nid.to_ascii_lowercase(),
                _ => continue,
            };
            let Some(t) = threads.get_mut(&tid) else { continue };
            t.sessions.push((created.and_then(|s| parse_ts(s.as_bytes())).unwrap_or(t.created), sid.clone()));
            by_provider_thread.insert(ptid, sid.clone());
            rec.sessions.insert(sid, T3Session { started_by: t.started_by, parent: None, messages: Vec::new(), stops: Vec::new() });
        }
    }
    for t in threads.values_mut() {
        t.sessions.sort();
    }
    lap(&mut rec, "provider threads");

    {
        let mut q = c.prepare(
            "select rowid, child_thread_id from orchestration_v2_projection_subagents
             where origin = 'provider_native' and child_thread_id is not null and provider_thread_id is null and driver = 'claudeAgent'",
        )?;
        let rows: Vec<(i64, String)> = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
        let mut payload = Payload::new(c, "orchestration_v2_projection_subagents");
        for (rowid, child) in rows {
            let nid = json_str(payload.read(rowid, HEAD_BYTES)?, Some("nativeTaskRef"), "nativeId").map(str::to_owned);
            let (Some(t), Some(nid)) = (threads.get_mut(&child), nid) else { continue };
            if !is_claude_agent_id(&nid) {
                continue;
            }
            let sid = format!("agent-{nid}");
            t.sessions.push((t.created, sid.clone()));
            rec.sessions.insert(sid, T3Session { started_by: t.started_by, parent: None, messages: Vec::new(), stops: Vec::new() });
        }
    }
    lap(&mut rec, "subagents");

    let session_at = |threads: &HashMap<String, Thread>, tid: &str, at: Ms| -> Option<String> {
        let t = threads.get(tid)?;
        t.sessions.iter().rev().find(|(c, _)| *c <= at).or(t.sessions.first()).map(|(_, s)| s.clone())
    };

    let runs: HashMap<String, String> = {
        let mut q = c.prepare("select run_id, provider_thread_id from orchestration_v2_projection_runs where provider_thread_id is not null")?;
        let rows = q.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    lap(&mut rec, "runs");

    let mut runless: Vec<(String, String, T3Msg)> = Vec::new();
    {
        let mut rowids: Vec<i64> =
            c.prepare("select rowid from orchestration_v2_projection_messages where role = 'user'")?.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        rowids.sort_unstable();
        let mut row = c.prepare("select message_id, thread_id, run_id, created_at from orchestration_v2_projection_messages where rowid = ?1")?;
        let mut payload = Payload::new(c, "orchestration_v2_projection_messages");
        for rowid in rowids {
            let (mid, tid, run, created): (String, String, Option<String>, Option<String>) =
                row.query_row([rowid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
            let Some(ts) = created.and_then(|s| parse_ts(s.as_bytes())) else { continue };
            if ts < from || ts > to {
                continue;
            }
            let head = payload.read(rowid, HEAD_BYTES)?;
            let mut created_by = json_str(head, None, "createdBy").map(str::to_owned);
            let full = |payload: &mut Payload| -> rusqlite::Result<Option<MessagePayload>> { Ok(serde_json::from_slice(payload.read(rowid, usize::MAX)?).ok()) };
            if created_by.is_none() {
                created_by = full(&mut payload)?.and_then(|p| p.created_by);
            }
            let w = who(created_by.as_deref());
            let correction = w == Who::Person
                && full(&mut payload)?
                    .and_then(|p| p.text)
                    .is_some_and(|t| rules::word_count(&t) <= crate::ruleset::get().common.long_brief_words && rules::is_correction(&t));
            let msg = T3Msg { rowid, ts, who: w, correction };
            match run.and_then(|r| runs.get(&r)).and_then(|p| by_provider_thread.get(p)) {
                Some(sid) => rec.sessions.get_mut(sid).unwrap().messages.push(msg),
                None => runless.push((mid, tid, msg)),
            }
        }
    }
    let mut first_sender: HashMap<String, String> = HashMap::new();
    {
        let mut q = c.prepare("select rowid from orchestration_v2_projection_messages where thread_id = ?1 and role = 'user' order by created_at limit 1")?;
        let mut payload = Payload::new(c, "orchestration_v2_projection_messages");
        for (tid, t) in &threads {
            if t.started_by != Who::Agent || t.lineage_parent.is_some() {
                continue;
            }
            let Some(rowid) = q.query_row([tid], |r| r.get::<_, i64>(0)).ok() else { continue };
            let p: Option<MessagePayload> = serde_json::from_slice(payload.read(rowid, usize::MAX)?).ok();
            if let Some(sender) = p.and_then(|p| p.sender_thread_id) {
                first_sender.insert(tid.clone(), sender);
            }
        }
    }
    lap(&mut rec, "messages");

    {
        let mut q = c.prepare(
            "select provider_thread_id from orchestration_v2_projection_turn_items
             where thread_id = ?1 and json_extract(payload_json,'$.messageId') = ?2
               and type in ('user_message','assistant_message') and json_valid(payload_json)
             limit 1",
        )?;
        for (mid, tid, msg) in runless {
            let ptid: Option<String> = q.query_row([&tid, &mid], |r| r.get(0)).optional()?.flatten();
            let sid = ptid.and_then(|p| by_provider_thread.get(&p).cloned()).or_else(|| {
                let t = threads.get(&tid)?;
                (t.sessions.len() == 1).then(|| t.sessions[0].1.clone())
            });
            match sid.and_then(|s| rec.sessions.get_mut(&s)) {
                Some(s) => s.messages.push(msg),
                None => rec.unplaced.push(msg),
            }
        }
    }
    lap(&mut rec, "messages without a run");

    {
        let mut q = c.prepare(
            "select thread_id, run_id, coalesce(json_extract(payload_json,'$.startedAt'), updated_at),
               json_extract(payload_json,'$.message') = ?1
             from orchestration_v2_projection_turn_items where type = 'run_interrupt_request'",
        )?;
        let mut rows = q.query([USER_STOP_REASON])?;
        while let Some(r) = rows.next()? {
            let tid: String = r.get(0)?;
            let run: Option<String> = r.get(1)?;
            let at: Option<String> = r.get(2)?;
            let by_person: Option<bool> = r.get(3)?;
            let Some(ts) = at.and_then(|s| parse_ts(s.as_bytes())) else { continue };
            if by_person != Some(true) || ts < from || ts > to {
                continue;
            }
            let sid = run.and_then(|r| runs.get(&r)).and_then(|p| by_provider_thread.get(p).cloned()).or_else(|| {
                let t = threads.get(&tid)?;
                (t.sessions.len() == 1).then(|| t.sessions[0].1.clone())
            });
            if let Some(s) = sid.and_then(|s| rec.sessions.get_mut(&s)) {
                s.stops.push(ts);
            }
        }
    }
    lap(&mut rec, "stops");

    for (tid, t) in &threads {
        if t.started_by != Who::Agent {
            continue;
        }
        let parent_thread = t.lineage_parent.clone().or_else(|| first_sender.get(tid).cloned());
        let Some(pt) = parent_thread.filter(|p| p != tid) else { continue };
        let Some(parent) = session_at(&threads, &pt, t.created) else { continue };
        for (_, sid) in &t.sessions {
            if *sid != parent {
                if let Some(s) = rec.sessions.get_mut(sid) {
                    s.parent = Some(parent.clone());
                }
            }
        }
    }
    for s in rec.sessions.values_mut() {
        s.messages.sort_by_key(|m| m.ts);
        s.stops.sort();
    }
    Ok(rec)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_strings_from_the_start_of_compact_json() {
        let j = br#"{"id":"s1","createdBy":"agent","nativeTaskRef":{"kind":"x","nativeId":"abc123"},"text":"long"#;
        assert_eq!(json_str(j, None, "createdBy"), Some("agent"));
        assert_eq!(json_str(j, Some("nativeTaskRef"), "nativeId"), Some("abc123"));
        assert_eq!(json_str(j, None, "text"), None, "a value cut off by the prefix is not read");
        assert_eq!(json_str(br#"{"a": "b\"c"}"#, None, "a"), None);
    }

    #[test]
    fn reads_who_started_and_who_sent() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(include_str!("../fixtures/t3.sql")).unwrap();
        let from = parse_ts(b"2026-01-01T00:00:00Z").unwrap();
        let to = parse_ts(b"2026-12-31T00:00:00Z").unwrap();
        let rec = read_from(&c, from, to).unwrap();
        assert_eq!(rec.threads, 5);
        assert_eq!(rec.sessions.len(), 4, "the Pi record has no session file path");
        let s = |id: &str| rec.sessions.get(id).unwrap_or_else(|| panic!("{id}"));
        let who = |id: &str| s(id).messages.iter().map(|m| (m.who, m.correction)).collect::<Vec<_>>();
        let main = "11111111-1111-4111-8111-111111111111";
        let (p, a) = (Who::Person, Who::Agent);
        assert_eq!(s(main).started_by, p);
        assert_eq!(who(main), [(p, false), (p, true), (a, false), (p, false), (p, false)]);
        assert_eq!(s(main).stops.len(), 1, "only the stop sent with the app's own reason is the person's");
        let child = s("22222222-2222-4222-8222-222222222222");
        assert_eq!((child.started_by, child.parent.as_deref()), (a, Some(main)));
        assert_eq!(who("22222222-2222-4222-8222-222222222222"), [(a, false), (p, false)]);
        assert_eq!(who("cccccccc-0000-4000-8000-00000000000c"), [(p, false)]);
        assert_eq!(s("33333333-3333-4333-8333-333333333333").started_by, Who::System);
        assert_eq!(rec.unplaced.len(), 1);
    }
}
