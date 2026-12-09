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
    pub key: u64,
    pub ts: Ms,
    pub who: Who,
    pub correction: bool,
    pub machine: u32,
}

pub struct T3Session {
    pub started_by: Who,
    /// True when T3 Code's subagents projection marks this session as a provider-native subagent.
    pub subagent: bool,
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
    /// Authoritative mapping from normalized worktree path to its owning project
    /// workspace root, read from T3's project and thread tables.
    pub worktree_roots: HashMap<String, String>,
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
                    let sub = s.subagent;
                    *s = session;
                    s.subagent |= sub;
                    continue;
                }
                if session.started_by == Who::System {
                    s.subagent |= session.subagent;
                    continue;
                }
                s.subagent |= session.subagent;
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

const USER_STOP_REASONS: [&str; 2] = ["Stopped by user", "Interrupt requested"];

fn pi_session_path(native_id: &str) -> bool {
    let drive = matches!(native_id.as_bytes(), [letter, b':', b'/' | b'\\', ..] if letter.is_ascii_alphabetic());
    native_id.ends_with(".jsonl") && (native_id.starts_with('/') || native_id.starts_with(r"\\\\") || drive)
}

fn is_source(driver: &str) -> bool {
    matches!(driver, "claudeAgent" | "claude-code" | "claude" | "codex" | "opencode" | "antigravity")
}

fn is_supported_driver(driver: &str) -> bool {
    is_source(driver) || driver == "pi"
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
    has_unsupported: bool,
    has_supported: bool,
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
            if started_by != Who::System {
                rec.first_thread = Some(rec.first_thread.map_or(created, |f: Ms| f.min(created)));
            }
            threads.insert(
                id,
                Thread {
                    created,
                    started_by,
                    lineage_parent: parent.filter(|_| rel.as_deref() == Some("subagent")),
                    sessions: Vec::new(),
                    has_unsupported: false,
                    has_supported: false,
                },
            );
        }
    }
    rec.threads = threads.len() as u64;
    lap(&mut rec, "threads");

    let mut by_provider_thread: HashMap<String, String> = HashMap::new();
    let mut unsupported_ptids: std::collections::HashSet<String> = std::collections::HashSet::new();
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
            let supported = driver.as_deref().is_some_and(is_supported_driver);
            if !supported {
                unsupported_ptids.insert(ptid);
                if let Some(t) = threads.get_mut(&tid) {
                    t.has_unsupported = true;
                }
                continue;
            }
            if let Some(t) = threads.get_mut(&tid) {
                t.has_supported = true;
            }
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
                Some("opencode") if nid.starts_with("ses_") && nid.len() > 4 => nid.to_owned(),
                Some(driver) if is_source(driver) && is_uuid(&nid) => nid.to_ascii_lowercase(),
                _ => continue,
            };
            let Some(t) = threads.get_mut(&tid) else { continue };
            t.sessions.push((created.and_then(|s| parse_ts(s.as_bytes())).unwrap_or(t.created), sid.clone()));
            by_provider_thread.insert(ptid, sid.clone());
            rec.sessions.insert(sid, T3Session { started_by: t.started_by, subagent: false, parent: None, messages: Vec::new(), stops: Vec::new() });
        }
    }
    for t in threads.values_mut() {
        t.sessions.sort();
    }
    lap(&mut rec, "provider threads");

    {
        let mut q = c.prepare(
            "select rowid, thread_id, child_thread_id, provider_thread_id, origin, driver
             from orchestration_v2_projection_subagents",
        )?;
        let rows: Vec<(i64, String, Option<String>, Option<String>, String, Option<String>)> = q
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let mut payload = Payload::new(c, "orchestration_v2_projection_subagents");
        for (rowid, parent_tid, child, ptid, origin, driver) in rows {
            if let Some(child_tid) = child.as_deref() {
                if let Some(t) = threads.get_mut(child_tid) {
                    if t.lineage_parent.is_none() && parent_tid != child_tid {
                        t.lineage_parent = Some(parent_tid.clone());
                    }
                }
            }
            if origin != "provider_native" {
                continue;
            }
            if let Some(ptid) = ptid.as_deref() {
                if let Some(sid) = by_provider_thread.get(ptid) {
                    if let Some(s) = rec.sessions.get_mut(sid) {
                        s.subagent = true;
                    }
                }
                continue;
            }
            if driver.as_deref() != Some("claudeAgent") {
                continue;
            }
            let Some(child) = child else { continue };
            let nid = json_str(payload.read(rowid, HEAD_BYTES)?, Some("nativeTaskRef"), "nativeId").map(str::to_owned);
            let (Some(t), Some(nid)) = (threads.get_mut(&child), nid) else { continue };
            if !is_claude_agent_id(&nid) {
                continue;
            }
            let sid = format!("agent-{nid}");
            t.sessions.push((t.created, sid.clone()));
            rec.sessions.insert(sid, T3Session { started_by: t.started_by, subagent: true, parent: None, messages: Vec::new(), stops: Vec::new() });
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
            if threads.get(&tid).is_some_and(|t| t.started_by == Who::System) {
                continue;
            }
            let run_ptid = run.as_deref().and_then(|r| runs.get(r));
            if run_ptid.is_some_and(|p| unsupported_ptids.contains(p)) {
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
            let key = crate::event::hash(format!("{tid}\0{mid}").as_bytes());
            let msg = T3Msg { rowid, key, ts, who: w, correction, machine: 0 };
            match run_ptid.and_then(|p| by_provider_thread.get(p)) {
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
            if ptid.as_deref().is_some_and(|p| unsupported_ptids.contains(p)) {
                continue;
            }
            let t = threads.get(&tid);
            if t.is_some_and(|t| t.has_unsupported && !t.has_supported) {
                continue;
            }
            let sid = ptid.and_then(|p| by_provider_thread.get(&p).cloned()).or_else(|| {
                let t = t?;
                (t.sessions.len() == 1 && !t.has_unsupported).then(|| t.sessions[0].1.clone())
            });
            match sid.and_then(|s| rec.sessions.get_mut(&s)) {
                Some(s) => s.messages.push(msg),
                None if t.is_some_and(|t| t.has_supported) => rec.unplaced.push(msg),
                None => {}
            }
        }
    }
    lap(&mut rec, "messages without a run");

    {
        let mut q = c.prepare(
            "select thread_id, run_id, coalesce(json_extract(payload_json,'$.startedAt'), updated_at),
               json_extract(payload_json,'$.message') in (?1, ?2), provider_thread_id
             from orchestration_v2_projection_turn_items where type = 'run_interrupt_request'",
        )?;
        let mut rows = q.query(USER_STOP_REASONS)?;
        while let Some(r) = rows.next()? {
            let tid: String = r.get(0)?;
            let run: Option<String> = r.get(1)?;
            let at: Option<String> = r.get(2)?;
            let by_person: Option<bool> = r.get(3)?;
            let item_ptid: Option<String> = r.get(4)?;
            let Some(ts) = at.and_then(|s| parse_ts(s.as_bytes())) else { continue };
            if by_person != Some(true) || ts < from || ts > to {
                continue;
            }
            if threads.get(&tid).is_some_and(|t| t.started_by == Who::System) {
                continue;
            }
            let ptid = run.as_deref().and_then(|r| runs.get(r)).or(item_ptid.as_ref());
            if ptid.is_some_and(|p| unsupported_ptids.contains(p)) {
                continue;
            }
            let sid = ptid.and_then(|p| by_provider_thread.get(p).cloned()).or_else(|| {
                let t = threads.get(&tid)?;
                (t.sessions.len() == 1 && !t.has_unsupported).then(|| t.sessions[0].1.clone())
            });
            if let Some(s) = sid.and_then(|s| rec.sessions.get_mut(&s)) {
                s.stops.push(ts);
            }
        }
    }
    lap(&mut rec, "stops");

    {
        let mut seen: HashMap<String, Option<(String, String)>> = HashMap::new();
        let mut add = |wt: Option<String>, root: Option<String>| {
            let (Some(wt), Some(root)) = (wt, root) else { return };
            let wt_key = crate::project::folder_key(&wt);
            let root_trimmed = root.trim_end_matches(['/', '\\']);
            let root_key = crate::project::folder_key(root_trimmed);
            if wt_key.is_empty() || root_key.is_empty() || wt_key == root_key {
                return;
            }
            let rk = root_key.into_owned();
            let rt = root_trimmed.to_owned();
            seen.entry(wt_key.into_owned())
                .and_modify(|slot| {
                    if slot.as_ref().is_some_and(|(prev_key, _)| *prev_key != rk) {
                        *slot = None;
                    }
                })
                .or_insert(Some((rk, rt)));
        };
        if let Ok(mut q) = c
            .prepare(
                "select json_extract(t.payload_json, '$.worktreePath'), p.workspace_root
                 from orchestration_v2_projection_threads t
                 join projection_projects p on p.project_id = t.project_id
                 where t.deleted_at is null
                   and json_extract(t.payload_json, '$.worktreePath') is not null
                   and p.workspace_root is not null",
            )
            .or_else(|_| {
                c.prepare(
                    "select json_extract(t.payload_json, '$.worktreePath'), p.workspace_root
                     from orchestration_v2_projection_threads t
                     join projection_projects p on p.project_id = t.project_id
                     where json_extract(t.payload_json, '$.worktreePath') is not null
                       and p.workspace_root is not null",
                )
            })
        {
            if let Ok(mut rows) = q.query([]) {
                while let Ok(Some(r)) = rows.next() {
                    add(r.get(0).ok(), r.get(1).ok());
                }
            }
        }
        if let Ok(mut q) = c
            .prepare(
                "select t.worktree_path, p.workspace_root
                 from projection_threads t
                 join projection_projects p on p.project_id = t.project_id
                 where t.deleted_at is null
                   and t.worktree_path is not null
                   and p.workspace_root is not null",
            )
            .or_else(|_| {
                c.prepare(
                    "select t.worktree_path, p.workspace_root
                     from projection_threads t
                     join projection_projects p on p.project_id = t.project_id
                     where t.worktree_path is not null
                       and p.workspace_root is not null",
                )
            })
        {
            if let Ok(mut rows) = q.query([]) {
                while let Ok(Some(r)) = rows.next() {
                    add(r.get(0).ok(), r.get(1).ok());
                }
            }
        }
        if let Ok(mut q) = c.prepare(
            "select root, real_root, project_root
             from task_folders
             where project_root is not null and coalesce(project_is_worktree, 0) = 1",
        ) {
            if let Ok(mut rows) = q.query([]) {
                while let Ok(Some(r)) = rows.next() {
                    let project_root: Option<String> = r.get(2).ok();
                    add(r.get(0).ok(), project_root.clone());
                    add(r.get(1).ok(), project_root);
                }
            }
        }
        for (wt_key, slot) in seen {
            if let Some((_, root)) = slot {
                rec.worktree_roots.insert(wt_key, root);
            }
        }
    }
    lap(&mut rec, "worktrees");

    for (tid, t) in &threads {
        let has_sub = t.sessions.iter().any(|(_, sid)| rec.sessions.get(sid).is_some_and(|s| s.subagent));
        if t.started_by != Who::Agent && !has_sub {
            continue;
        }
        let parent_thread = t.lineage_parent.clone().or_else(|| first_sender.get(tid).cloned());
        let Some(pt) = parent_thread.filter(|p| p != tid) else { continue };
        let Some(parent) = session_at(&threads, &pt, t.created) else { continue };
        for (_, sid) in &t.sessions {
            if *sid != parent {
                if let Some(s) = rec.sessions.get_mut(sid) {
                    if t.started_by == Who::Agent || s.subagent {
                        s.parent = Some(parent.clone());
                    }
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

    #[test]
    fn skips_imported_and_unsupported_unplaced_and_counts_legacy_stops() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(include_str!("../fixtures/t3.sql")).unwrap();
        c.execute_batch(
            "insert into orchestration_v2_projection_threads values
               ('t-v1', '2026-02-01T08:00:00Z', null, '{\"createdBy\":\"user\",\"historyOrigin\":\"v1_import\"}'),
               ('t-other', '2026-03-06T08:00:00Z', null, '{\"createdBy\":\"user\"}');
             insert into orchestration_v2_projection_provider_threads values
               ('p-other', 't-other', 'mystery', 'mystery', '{\"nativeThreadRef\":{\"nativeId\":\"dddddddd-0000-4000-8000-00000000000d\"}}'),
               ('p-main-other', 't-main', 'mystery', 'mystery', '{\"nativeThreadRef\":{\"nativeId\":\"eeeeeeee-0000-4000-8000-00000000000e\"}}');
             insert into orchestration_v2_projection_runs values
               ('r-other', 't-other', 'mystery', 'p-other', '{}'),
               ('r-main-other', 't-main', 'mystery', 'p-main-other', '{}');
             insert into orchestration_v2_projection_messages values
               ('m-v1', 't-v1', null, 'user', '2026-02-01T08:05:00Z', '{\"createdBy\":\"user\",\"text\":\"imported prompt\"}'),
               ('m-other-run', 't-other', 'r-other', 'user', '2026-03-06T08:05:00Z', '{\"createdBy\":\"user\",\"text\":\"other driver\"}'),
               ('m-other-runless', 't-other', null, 'user', '2026-03-06T08:06:00Z', '{\"createdBy\":\"user\",\"text\":\"other runless\"}'),
               ('m-main-other', 't-main', 'r-main-other', 'user', '2026-03-02T10:30:00Z', '{\"createdBy\":\"user\",\"text\":\"other on mixed thread\"}');
             insert into orchestration_v2_projection_turn_items values
               ('i-legacy', 't-main', 'r-main', 'p-main', 'run_interrupt_request', '2026-03-02T10:06:00Z', '{\"message\":\"Interrupt requested\",\"startedAt\":\"2026-03-02T10:06:00Z\"}');",
        )
        .unwrap();
        let from = parse_ts(b"2026-01-01T00:00:00Z").unwrap();
        let to = parse_ts(b"2026-12-31T00:00:00Z").unwrap();
        let rec = read_from(&c, from, to).unwrap();
        let main = "11111111-1111-4111-8111-111111111111";
        assert_eq!(rec.unplaced.len(), 1, "v1_import and unsupported driver prompts must not leak into unplaced");
        assert_eq!(rec.sessions[main].messages.len(), 5, "unsupported run on mixed thread must not attach to Claude session");
        assert_eq!(rec.sessions[main].stops.len(), 2, "both Stopped by user and legacy Interrupt requested count as user stops");
    }

    #[test]
    fn loads_authoritative_worktree_roots_from_projection_tables() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(include_str!("../fixtures/t3.sql")).unwrap();
        c.execute_batch(
            "create table if not exists task_folders (root text, real_root text, project_root text, project_is_worktree integer);
             insert into projection_projects values ('proj-1', '/Users/x/code/Atlas'), ('proj-2', '/Users/x/code/Other'), ('proj-code', '/Users/x/code');
             insert into projection_threads values
               ('th-1', 'proj-1', '/Users/x/.t3/worktrees/atlas/task-1', null),
               ('th-del', 'proj-1', '/Users/x/.t3/worktrees/atlas/deleted', '2026-05-01T00:00:00Z'),
               ('th-c1', 'proj-1', '/Users/x/.t3/worktrees/atlas/conflict', null),
               ('th-c2', 'proj-2', '/Users/x/.t3/worktrees/atlas/conflict', null);
             insert into task_folders values
               ('/Users/x/.t3/worktrees/atlas/task-2', null, '/Users/x/code/Atlas', 1),
               ('/Users/x/.t3/worktrees/code/multi-1', null, '/Users/x/code', 0);",
        )
        .unwrap();
        let from = parse_ts(b"2026-01-01T00:00:00Z").unwrap();
        let to = parse_ts(b"2026-12-31T00:00:00Z").unwrap();
        let rec = read_from(&c, from, to).unwrap();
        let k = |p: &str| crate::project::folder_key(p).into_owned();
        assert_eq!(rec.worktree_roots.get(&k("/Users/x/.t3/worktrees/atlas/task-1")).map(String::as_str), Some("/Users/x/code/Atlas"));
        assert_eq!(rec.worktree_roots.get(&k("/Users/x/.t3/worktrees/atlas/task-2")).map(String::as_str), Some("/Users/x/code/Atlas"));
        assert_eq!(rec.worktree_roots.get(&k("/Users/x/.t3/worktrees/code/multi-1")), None, "project_is_worktree=0 must be ignored");
        assert_eq!(rec.worktree_roots.get(&k("/Users/x/.t3/worktrees/atlas/deleted")), None, "deleted rows must be ignored");
        assert_eq!(rec.worktree_roots.get(&k("/Users/x/.t3/worktrees/atlas/conflict")), None, "conflicting roots must be discarded");
    }

    #[test]
    fn links_provider_native_subagent_lineage_and_runless_provider_thread_stops() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(include_str!("../fixtures/t3.sql")).unwrap();
        c.execute_batch(
            r#"insert into orchestration_v2_projection_threads values
                 ('t-two', '2026-03-06T09:00:00Z', null, '{"createdBy":"user"}'),
                 ('t-sub-cx', '2026-03-06T09:05:00Z', null, '{"createdBy":"agent"}');
               insert into orchestration_v2_projection_provider_threads values
                 ('p-two-a', 't-two', 'claudeAgent', 'claudeAgent', '{"nativeThreadRef":{"nativeId":"aaaaaaaa-0000-4000-8000-00000000000a"},"createdAt":"2026-03-06T09:00:00Z"}'),
                 ('p-two-b', 't-two', 'codex', 'codex', '{"nativeThreadRef":{"nativeId":"bbbbbbbb-0000-4000-8000-00000000000b"},"createdAt":"2026-03-06T09:30:00Z"}'),
                 ('p-sub-cx', 't-sub-cx', 'codex', 'codex', '{"nativeThreadRef":{"nativeId":"cccccccc-0000-4000-8000-00000000000d"},"createdAt":"2026-03-06T09:05:01Z"}');
               insert into orchestration_v2_projection_subagents values
                 ('sub-cx', 't-two', 'p-sub-cx', 't-sub-cx', 'provider_native', 'codex', '{}');
               insert into orchestration_v2_projection_turn_items values
                 ('i-norun', 't-two', null, 'p-two-b', 'run_interrupt_request', '2026-03-06T09:35:00Z', '{"message":"Stopped by user","startedAt":"2026-03-06T09:35:00Z"}');"#,
        )
        .unwrap();
        let from = parse_ts(b"2026-01-01T00:00:00Z").unwrap();
        let to = parse_ts(b"2026-12-31T00:00:00Z").unwrap();
        let rec = read_from(&c, from, to).unwrap();
        let sub = &rec.sessions["cccccccc-0000-4000-8000-00000000000d"];
        assert!(sub.subagent, "provider_native codex subagent must be flagged as subagent");
        assert_eq!(sub.parent.as_deref(), Some("aaaaaaaa-0000-4000-8000-00000000000a"));
        assert_eq!(rec.sessions["aaaaaaaa-0000-4000-8000-00000000000a"].stops.len(), 0);
        assert_eq!(rec.sessions["bbbbbbbb-0000-4000-8000-00000000000b"].stops.len(), 1);
    }
}
