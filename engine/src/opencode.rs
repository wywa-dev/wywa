//! Adapter for OpenCode's SQLite database (`~/.local/share/opencode/opencode.db`).
//! Reads `session` + `message` + `part` (and `session_v2` + `session_message` when present)
//! strictly read-only.

use crate::event::{hash, Event, Origin, Sink, SourceId, Tokens};
use crate::rules;
use crate::session::{SessionAcc, SessionSummary};
use crate::time::{parse_ts, Ms};
use rusqlite::{Connection, OpenFlags};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::Path;

pub struct ReadResult {
    pub sessions: Vec<SessionSummary>,
    pub bytes: u64,
    pub files: u64,
    pub skipped_records: u64,
    pub truncated_records: u64,
    pub warning: Option<String>,
}

const MAX_USER_TEXT_BYTES: usize = 64 * 1024;
const MAX_TOTAL_USER_TEXT_BYTES: usize = 8 * 1024 * 1024;
const MAX_PART_DATA_BYTES: i64 = 4 * 1024 * 1024;

fn blob_head_tail(conn: &Connection, table: &str, rowid: i64) -> Option<(String, String)> {
    const HEAD: usize = 64 * 1024;
    const TAIL: usize = 8 * 1024;
    let blob = conn.blob_open(rusqlite::DatabaseName::Main, table, "data", rowid, true).ok()?;
    let len = blob.len();
    let hlen = len.min(HEAD);
    let mut hbuf = vec![0u8; hlen];
    blob.read_at_exact(&mut hbuf, 0).ok()?;
    let tail = if len > hlen {
        let tlen = (len - hlen).min(TAIL);
        let mut tbuf = vec![0u8; tlen];
        blob.read_at_exact(&mut tbuf, len - tlen).ok()?;
        String::from_utf8_lossy(&tbuf).into_owned()
    } else {
        String::new()
    };
    Some((String::from_utf8_lossy(&hbuf).into_owned(), tail))
}

fn json_str_val(s: &str, key: &str) -> Option<String> {
    let needle = format!("\"{key}\":");
    let mut rest = s;
    while let Some(i) = rest.find(&needle) {
        let after = rest[i + needle.len()..].trim_start();
        if after.starts_with('"') {
            if let Some(Ok(v)) = serde_json::Deserializer::from_str(after).into_iter::<String>().next() {
                return Some(v);
            }
        }
        rest = &rest[i + needle.len()..];
    }
    None
}

fn json_i64_val(s: &str, key: &str) -> Option<i64> {
    let needle = format!("\"{key}\":");
    let mut rest = s;
    while let Some(i) = rest.find(&needle) {
        let after = rest[i + needle.len()..].trim_start();
        let nlen = after.bytes().take_while(|b| b.is_ascii_digit() || *b == b'-').count();
        if nlen > 0 {
            if let Ok(v) = after[..nlen].parse::<i64>() {
                return Some(v);
            }
        }
        rest = &rest[i + needle.len()..];
    }
    None
}

pub fn discover(home: &Path, xdg_data_home: Option<&Path>) -> Option<std::path::PathBuf> {
    if let Some(xdg) = xdg_data_home {
        let p = xdg.join("opencode/opencode.db");
        if p.is_file() {
            return Some(p);
        }
    }
    let p = home.join(".local/share/opencode/opencode.db");
    p.is_file().then_some(p)
}

fn ts_value(v: Option<&Value>) -> Option<Ms> {
    let v = v?;
    if let Some(n) = v.as_i64() {
        return if n < 0 { None } else if n < 10_000_000_000 { n.checked_mul(1000) } else { Some(n) };
    }
    if let Some(f) = v.as_f64() {
        if !f.is_finite() || f < 0.0 {
            return None;
        }
        let n = f as i64;
        return if n < 10_000_000_000 { n.checked_mul(1000) } else { Some(n) };
    }
    v.as_str().and_then(|s| parse_ts(s.as_bytes()))
}

fn ts_i64(n: i64) -> Option<Ms> {
    if n < 0 {
        None
    } else if n < 10_000_000_000 {
        n.checked_mul(1000)
    } else {
        Some(n)
    }
}

struct Meta {
    parent: Option<String>,
    cwd: Option<String>,
    created: Option<Ms>,
    v2_only: bool,
}

fn ensure<'a>(
    sid: &str,
    accs: &'a mut HashMap<String, SessionAcc>,
    metas: &HashMap<String, Meta>,
    forked_sessions: &HashSet<String>,
    from: Ms,
    to: Ms,
    export_meta: bool,
) -> &'a mut SessionAcc {
    accs.entry(sid.to_owned()).or_insert_with(|| {
        let mut acc = SessionAcc::new(SourceId::OpenCode, sid.to_owned(), from, to);
        if export_meta {
            acc.enable_export_meta();
        }
        if let Some(m) = metas.get(sid) {
            let origin = if m.parent.is_some() {
                Some((Origin::Subagent, "opencode subagent"))
            } else if forked_sessions.contains(sid) {
                Some((Origin::Fork, "opencode fork"))
            } else {
                None
            };
            acc.emit(Event::Session {
                id: Some(sid),
                parent: m.parent.as_deref(),
                cwd: m.cwd.as_deref(),
                origin,
            });
        }
        acc
    })
}

#[cfg(test)]
pub fn read(path: &Path, from: Ms, to: Ms) -> ReadResult {
    read_with_options(path, from, to, false)
}

pub fn read_with_options(path: &Path, from: Ms, to: Ms, export_meta: bool) -> ReadResult {
    let bytes = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = match Connection::open_with_flags(path, flags) {
        Ok(c) => c,
        Err(e) => {
            return ReadResult {
                sessions: Vec::new(),
                bytes: 0,
                files: 0,
                skipped_records: 0,
                truncated_records: 0,
                warning: Some(format!("OpenCode database could not be opened ({e})")),
            };
        }
    };
    let _ = conn.busy_timeout(std::time::Duration::from_secs(2));
    let _ = conn.execute_batch("PRAGMA query_only = ON;");

    let mut tables: HashSet<String> = HashSet::new();
    match conn.prepare("select name from sqlite_master where type='table'") {
        Ok(mut stmt) => match stmt.query_map([], |r| r.get::<_, String>(0)) {
            Ok(rows) => {
                for name in rows.flatten() {
                    tables.insert(name);
                }
            }
            Err(e) => {
                return ReadResult {
                    sessions: Vec::new(),
                    bytes: 0,
                    files: 0,
                    skipped_records: 0,
                    truncated_records: 0,
                    warning: Some(format!("OpenCode database is unavailable ({e})")),
                };
            }
        },
        Err(e) => {
            return ReadResult {
                sessions: Vec::new(),
                bytes: 0,
                files: 0,
                skipped_records: 0,
                truncated_records: 0,
                warning: Some(format!("OpenCode database is unavailable ({e})")),
            };
        }
    }
    if !tables.contains("session") && !tables.contains("session_v2") {
        return ReadResult {
            sessions: Vec::new(),
            bytes: 0,
            files: 0,
            skipped_records: 0,
            truncated_records: 0,
            warning: None,
        };
    }

    let mut warnings: Vec<String> = Vec::new();
    let mut skipped_records = 0u64;
    let mut truncated_records = 0u64;

    let mut metas: HashMap<String, Meta> = HashMap::new();
    if tables.contains("session") {
        let query_with_created = conn.prepare("select id, parent_id, directory, time_created from session");
        match query_with_created {
            Ok(mut stmt) => match stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, Option<i64>>(3)?,
                ))
            }) {
                Ok(rows) => {
                    for (sid, parent, cwd, created) in rows.flatten() {
                        metas.insert(
                            sid,
                            Meta {
                                parent: parent.filter(|p| !p.is_empty()),
                                cwd: cwd.filter(|c| !c.is_empty()),
                                created: created.and_then(ts_i64),
                                v2_only: false,
                            },
                        );
                    }
                }
                Err(e) => warnings.push(format!("OpenCode session query failed ({e})")),
            },
            Err(_) => match conn.prepare("select id, parent_id, directory from session") {
                Ok(mut stmt) => match stmt.query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, Option<String>>(2)?,
                    ))
                }) {
                    Ok(rows) => {
                        for (sid, parent, cwd) in rows.flatten() {
                            metas.insert(
                                sid,
                                Meta {
                                    parent: parent.filter(|p| !p.is_empty()),
                                    cwd: cwd.filter(|c| !c.is_empty()),
                                    created: None,
                                    v2_only: false,
                                },
                            );
                        }
                    }
                    Err(e) => warnings.push(format!("OpenCode session query failed ({e})")),
                },
                Err(e) => warnings.push(format!("OpenCode session query failed ({e})")),
            },
        }
    }
    if tables.contains("session_v2") {
        match conn.prepare("select id, parent_id, directory from session_v2") {
            Ok(mut stmt) => match stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                ))
            }) {
                Ok(rows) => {
                    for (sid, parent, cwd) in rows.flatten() {
                        metas.entry(sid).or_insert_with(|| Meta {
                            parent: parent.filter(|p| !p.is_empty()),
                            cwd: cwd.filter(|c| !c.is_empty()),
                            created: None,
                            v2_only: true,
                        });
                    }
                }
                Err(e) => warnings.push(format!("OpenCode session_v2 query failed ({e})")),
            },
            Err(e) => warnings.push(format!("OpenCode session_v2 query failed ({e})")),
        }
    }

    // Detect forked top-level sessions: require corroboration beyond a raw clock delta — either a
    // pre-fork message matches an older session's timestamp or a pre-fork part's `time_created` was
    // reset to fork time. Then populate `accepted_fork_msgs` from metadata alone so post-fork parts
    // survive `--from` boundaries and oversized `message.data` rows.
    let mut forked_sessions: HashSet<String> = HashSet::new();
    let mut accepted_fork_msgs: HashSet<String> = HashSet::new();
    if tables.contains("session") && tables.contains("message") {
        let mut candidates: Vec<(String, Ms)> = Vec::new();
        if let Ok(mut stmt) = conn.prepare(
            "select distinct m.session_id from message m join session s on m.session_id = s.id where s.time_created is not null and m.time_created < s.time_created",
        ) {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                for sid in rows.flatten() {
                    if let Some(cutoff) = metas.get(&sid).filter(|m| m.parent.is_none()).and_then(|m| m.created) {
                        candidates.push((sid, cutoff));
                    }
                }
            }
        }
        if !candidates.is_empty() {
            let mut dup_stmt = conn
                .prepare(
                    "select 1 from message m where m.session_id = ?1 and m.time_created < ?2 \
                     and exists (select 1 from message m2 join session s2 on m2.session_id = s2.id \
                       where m2.session_id != ?1 and s2.time_created < ?2 and m2.time_created = m.time_created) limit 1",
                )
                .ok();
            let mut part_reset_stmt = tables
                .contains("part")
                .then(|| {
                    conn.prepare(
                        "select 1 from message m join part p on p.message_id = m.id \
                         where m.session_id = ?1 and m.time_created < ?2 \
                           and p.time_created >= ?2 - 1000 and p.time_created > m.time_created + 5000 limit 1",
                    )
                    .ok()
                })
                .flatten();
            let mut post_fork_stmt = conn
                .prepare("select id from message where session_id = ?1 and time_created >= ?2")
                .ok();
            for (sid, cutoff) in candidates {
                let corroborated = dup_stmt
                    .as_mut()
                    .and_then(|s| s.query_row(rusqlite::params![&sid, cutoff], |_| Ok(())).ok())
                    .is_some()
                    || part_reset_stmt
                        .as_mut()
                        .and_then(|s| s.query_row(rusqlite::params![&sid, cutoff], |_| Ok(())).ok())
                        .is_some();
                if corroborated {
                    forked_sessions.insert(sid.clone());
                    if let Some(stmt) = post_fork_stmt.as_mut() {
                        if let Ok(rows) = stmt.query_map(rusqlite::params![&sid, cutoff], |r| r.get::<_, String>(0)) {
                            for mid in rows.flatten() {
                                accepted_fork_msgs.insert(mid);
                            }
                        }
                    }
                }
            }
        }
    }

    let mut accs: HashMap<String, SessionAcc> = HashMap::new();

    // 1. Stream `message` with NO ORDER BY (avoids temp B-tree sorts on unindexed stores)
    //    and exact UTF-8 byte cap via `octet_length(data)`. Recover >4 MiB rows via O(1)
    //    head/tail incremental blob reads without materializing multi-hundred-MB blobs.
    let mut user_msgs: HashMap<String, (String, Ms)> = HashMap::new();
    if tables.contains("message") {
        match conn.prepare(
            "select rowid, id, session_id, time_created, case when octet_length(data) <= ?3 then data else null end from message where time_created >= ?1 and time_created <= ?2",
        ) {
            Ok(mut stmt) => match stmt.query_map([from, to, MAX_PART_DATA_BYTES], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, Option<String>>(4)?,
                ))
            }) {
                Ok(rows) => {
                    for (rowid, mid, sid, tc, data) in rows.flatten() {
                        let fork_cutoff = if forked_sessions.contains(&sid) {
                            metas.get(&sid).and_then(|m| m.created)
                        } else {
                            None
                        };
                        if let Some(cutoff) = fork_cutoff {
                            if ts_i64(tc).is_some_and(|t| t < cutoff) {
                                continue;
                            }
                        }
                        let Some(data) = data else {
                            let mut recovered = false;
                            if let Some((head, tail)) = blob_head_tail(&conn, "message", rowid) {
                                let pre = head.split("\"summary\":").next().unwrap_or(&head);
                                let get_s = |k: &str| json_str_val(pre, k).or_else(|| json_str_val(&tail, k));
                                let get_i = |k: &str| json_i64_val(pre, k).or_else(|| json_i64_val(&tail, k));
                                if let Some(t_c) = get_i("created").and_then(ts_i64).or_else(|| ts_i64(tc)) {
                                    if fork_cutoff.is_some_and(|c| t_c < c) {
                                        continue;
                                    }
                                    match json_str_val(pre, "role").as_deref() {
                                        Some("user") => {
                                            if t_c >= from && t_c <= to {
                                                user_msgs.insert(mid, (sid, t_c));
                                            }
                                            recovered = true;
                                        }
                                        Some("assistant") => {
                                            let acc = ensure(&sid, &mut accs, &metas, &forked_sessions, from, to, export_meta);
                                            if t_c >= from && t_c <= to {
                                                let tokens = Tokens {
                                                    input: get_i("input").and_then(|v| u64::try_from(v).ok()).unwrap_or(0),
                                                    output: get_i("output").and_then(|v| u64::try_from(v).ok()).unwrap_or(0),
                                                    cache_read: get_i("read").and_then(|v| u64::try_from(v).ok()).unwrap_or(0),
                                                    cache_write: get_i("write").and_then(|v| u64::try_from(v).ok()).unwrap_or(0),
                                                    reasoning: get_i("reasoning").and_then(|v| u64::try_from(v).ok()).unwrap_or(0),
                                                };
                                                if let Some(m) = get_s("modelID").filter(|m| !m.is_empty()) {
                                                    acc.emit(Event::Model { name: &m });
                                                    acc.emit(Event::Response {
                                                        ts: t_c,
                                                        key: Some(hash(format!("ocm:{mid}").as_bytes())),
                                                        model: &m,
                                                        tokens,
                                                    });
                                                } else {
                                                    acc.emit(Event::Activity { ts: t_c });
                                                }
                                            }
                                            if let Some(comp) = get_i("completed").and_then(ts_i64).filter(|&t| t >= from && t <= to) {
                                                if get_s("finish").as_deref() == Some("stop") || get_s("name").as_deref() == Some("MessageAbortedError") {
                                                    acc.emit(Event::TurnEnd { ts: comp });
                                                } else {
                                                    acc.emit(Event::Activity { ts: comp });
                                                }
                                            }
                                            recovered = true;
                                        }
                                        _ => {}
                                    }
                                }
                            }
                            if !recovered {
                                skipped_records += 1;
                            }
                            continue;
                        };
                        let Ok(o) = serde_json::from_str::<Value>(&data) else { continue };
                        let role = o.get("role").and_then(Value::as_str);
                        let tm = o.get("time").and_then(Value::as_object);
                        let Some(t_c) = tm.and_then(|t| ts_value(t.get("created"))).or_else(|| ts_i64(tc)) else {
                            continue;
                        };
                        if let Some(cutoff) = fork_cutoff {
                            if t_c < cutoff {
                                continue;
                            }
                        }
                        let t_comp = tm.and_then(|t| ts_value(t.get("completed")));
                        match role {
                            Some("user") => {
                                if t_c >= from && t_c <= to {
                                    user_msgs.insert(mid, (sid, t_c));
                                }
                            }
                            Some("assistant") => {
                                let acc = ensure(&sid, &mut accs, &metas, &forked_sessions, from, to, export_meta);
                                if t_c >= from && t_c <= to {
                                    let mname = o
                                        .get("modelID")
                                        .and_then(Value::as_str)
                                        .or_else(|| o.get("model").and_then(|m| m.get("modelID")).and_then(Value::as_str))
                                        .filter(|m| !m.is_empty());
                                    let tokens = parse_tokens(o.get("tokens"));
                                    if let Some(model) = mname {
                                        acc.emit(Event::Model { name: model });
                                        acc.emit(Event::Response {
                                            ts: t_c,
                                            key: Some(hash(format!("ocm:{mid}").as_bytes())),
                                            model,
                                            tokens,
                                        });
                                    } else {
                                        acc.emit(Event::Activity { ts: t_c });
                                    }
                                }
                                if let Some(comp) = t_comp.filter(|&t| t >= from && t <= to) {
                                    let fin = o.get("finish").and_then(Value::as_str);
                                    let err = o.get("error").and_then(|e| e.get("name")).and_then(Value::as_str);
                                    if fin == Some("stop") || err == Some("MessageAbortedError") {
                                        acc.emit(Event::TurnEnd { ts: comp });
                                    } else {
                                        acc.emit(Event::Activity { ts: comp });
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                }
                Err(e) => warnings.push(format!("OpenCode message query failed ({e})")),
            },
            Err(e) => warnings.push(format!("OpenCode message query failed ({e})")),
        }
    }

    // 2a. Metadata-only pass over `part` (no `data`, no ORDER BY) to count parts per in-range user
    //     message so each user message is emitted and freed immediately once its last part is read.
    let mut remaining_parts: HashMap<String, u32> = HashMap::new();
    if tables.contains("part") && !user_msgs.is_empty() {
        match conn.prepare("select message_id from part where time_created >= ?1 and time_created <= ?2") {
            Ok(mut stmt) => match stmt.query_map([from, to], |r| r.get::<_, String>(0)) {
                Ok(rows) => {
                    for mid in rows.flatten() {
                        if user_msgs.contains_key(&mid) {
                            *remaining_parts.entry(mid).or_insert(0) += 1;
                        }
                    }
                }
                Err(e) => warnings.push(format!("OpenCode part count query failed ({e})")),
            },
            Err(e) => warnings.push(format!("OpenCode part count query failed ({e})")),
        }
        // Emit any user messages that have zero parts immediately.
        let no_parts: Vec<String> = user_msgs
            .keys()
            .filter(|mid| !remaining_parts.contains_key(*mid))
            .cloned()
            .collect();
        for mid in no_parts {
            if let Some((sid, t_c)) = user_msgs.remove(&mid) {
                let acc = ensure(&sid, &mut accs, &metas, &forked_sessions, from, to, export_meta);
                let key = hash(format!("oc:{mid}").as_bytes());
                acc.emit(Event::Prompt { ts: t_c, key, text: "", quoted: false });
            }
        }
    }

    // 2b. Stream `part` with NO ORDER BY and exact UTF-8 byte cap; recover oversized tool parts via
    //     O(1) head/tail incremental blob reads so multi-hundred-MB tool outputs stay bounded in RAM,
    //     and bound aggregate user-text buffering to MAX_TOTAL_USER_TEXT_BYTES.
    let mut user_text: HashMap<String, String> = HashMap::new();
    let mut user_truncated: HashSet<String> = HashSet::new();
    let mut user_text_bytes: usize = 0;
    if tables.contains("part") {
        match conn.prepare(
            "select rowid, message_id, session_id, time_created, case when octet_length(data) <= ?3 then data else null end from part where time_created >= ?1 and time_created <= ?2",
        ) {
            Ok(mut stmt) => match stmt.query_map([from, to, MAX_PART_DATA_BYTES], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, Option<String>>(4)?,
                ))
            }) {
                Ok(rows) => {
                    for (rowid, mid, sid, tc, data) in rows.flatten() {
                        let fork_cutoff = if forked_sessions.contains(&sid) {
                            if !accepted_fork_msgs.contains(&mid) {
                                continue;
                            }
                            metas.get(&sid).and_then(|m| m.created)
                        } else {
                            None
                        };
                        let is_user_msg = user_msgs.contains_key(&mid);
                        let handle_user_part_done = |mid: &str,
                                                         user_msgs: &mut HashMap<String, (String, Ms)>,
                                                         remaining_parts: &mut HashMap<String, u32>,
                                                         user_text: &mut HashMap<String, String>,
                                                         user_truncated: &mut HashSet<String>,
                                                         user_text_bytes: &mut usize,
                                                         truncated_records: &mut u64,
                                                         accs: &mut HashMap<String, SessionAcc>| {
                            if let Some(rem) = remaining_parts.get_mut(mid) {
                                *rem = rem.saturating_sub(1);
                                if *rem == 0 {
                                    remaining_parts.remove(mid);
                                    if let Some((u_sid, u_tc)) = user_msgs.remove(mid) {
                                        let text = user_text.remove(mid).unwrap_or_default();
                                        *user_text_bytes = user_text_bytes.saturating_sub(text.len());
                                        if user_truncated.remove(mid) {
                                            *truncated_records += 1;
                                        }
                                        let acc = ensure(&u_sid, accs, &metas, &forked_sessions, from, to, export_meta);
                                        let key = hash(format!("oc:{mid}").as_bytes());
                                        acc.emit(Event::Prompt { ts: u_tc, key, text: text.trim(), quoted: false });
                                    }
                                }
                            }
                        };

                        let Some(data) = data else {
                            let mut recovered_tool = false;
                            if let Some((head, tail)) = blob_head_tail(&conn, "part", rowid) {
                                let pre = head.split("\"output\":").next().unwrap_or(&head);
                                let get_s = |k: &str| json_str_val(pre, k).or_else(|| json_str_val(&tail, k));
                                let get_i = |k: &str| json_i64_val(pre, k).or_else(|| json_i64_val(&tail, k));
                                if json_str_val(pre, "type").as_deref() == Some("tool") {
                                    recovered_tool = true;
                                    let t_start = get_i("start").and_then(ts_i64).or_else(|| ts_i64(tc));
                                    let t_end = get_i("end").and_then(ts_i64);
                                    let has_output = head.contains("\"output\":") || tail.contains("\"output\":");
                                    if let Some(t_start) = t_start.filter(|&t| {
                                        t >= from && t <= to && fork_cutoff.is_none_or(|c| t >= c)
                                    }) {
                                        let acc = ensure(&sid, &mut accs, &metas, &forked_sessions, from, to, export_meta);
                                        let tool = get_s("tool");
                                        let tname = tool.as_deref().unwrap_or("other");
                                        acc.emit(Event::ToolCall { ts: t_start, name: tname, done: t_end.is_none() });
                                        if let Some(te) = t_end {
                                            acc.emit(Event::Activity { ts: te });
                                        }
                                        let status = get_s("status");
                                        let ran = tool_ran(status.as_deref(), t_end.is_some(), has_output);
                                        if ran {
                                            if rules::is_pr_tool(tname) {
                                                acc.emit(Event::PullRequest { ts: t_start });
                                            } else if matches!(tname, "bash" | "shell" | "run_command") {
                                                if let Some(c) = get_s("command").filter(|s| !s.is_empty()) {
                                                    acc.emit(Event::Shell { ts: t_start, command: &c });
                                                }
                                            } else if matches!(tname, "edit" | "write" | "patch" | "apply_patch") {
                                                if let Some(fp) = get_s("filePath")
                                                    .or_else(|| get_s("file_path"))
                                                    .or_else(|| get_s("path"))
                                                    .filter(|p| !p.is_empty())
                                                {
                                                    acc.emit(Event::FileEdit { ts: t_start, path: &fp });
                                                }
                                            } else if matches!(tname, "read" | "view") {
                                                if let Some(fp) = get_s("filePath")
                                                    .or_else(|| get_s("file_path"))
                                                    .or_else(|| get_s("path"))
                                                    .filter(|p| !p.is_empty())
                                                {
                                                    acc.emit(Event::FileRead { ts: t_start, path: &fp });
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            if !recovered_tool {
                                skipped_records += 1;
                            }
                            if is_user_msg {
                                handle_user_part_done(
                                    &mid,
                                    &mut user_msgs,
                                    &mut remaining_parts,
                                    &mut user_text,
                                    &mut user_truncated,
                                    &mut user_text_bytes,
                                    &mut truncated_records,
                                    &mut accs,
                                );
                            }
                            continue;
                        };

                        if !is_user_msg && !data.contains("\"tool\"") {
                            continue;
                        }
                        if let Ok(o) = serde_json::from_str::<Value>(&data) {
                            match o.get("type").and_then(Value::as_str) {
                                Some("text") if is_user_msg => {
                                    let skip = o.get("synthetic").and_then(Value::as_bool).unwrap_or(false)
                                        || o.get("ignored").and_then(Value::as_bool).unwrap_or(false);
                                    if !skip {
                                        if let Some(t) = o.get("text").and_then(Value::as_str) {
                                            let buf = user_text.entry(mid.clone()).or_default();
                                            let per_msg_rem = MAX_USER_TEXT_BYTES.saturating_sub(buf.len());
                                            let total_rem = MAX_TOTAL_USER_TEXT_BYTES.saturating_sub(user_text_bytes);
                                            let sep_len = usize::from(!buf.is_empty());
                                            let avail = per_msg_rem.min(total_rem);
                                            if avail > sep_len {
                                                if sep_len == 1 {
                                                    buf.push('\n');
                                                    user_text_bytes += 1;
                                                }
                                                let take_lim = avail - sep_len;
                                                let take = t.floor_char_boundary(take_lim.min(t.len()));
                                                buf.push_str(&t[..take]);
                                                user_text_bytes += take;
                                                if take < t.len() {
                                                    user_truncated.insert(mid.clone());
                                                }
                                            } else if !t.is_empty() {
                                                user_truncated.insert(mid.clone());
                                            }
                                        }
                                    }
                                }
                                Some("tool") => {
                                    let st = o.get("state").and_then(Value::as_object);
                                    let status = st.and_then(|s| s.get("status")).and_then(Value::as_str);
                                    let tm = st.and_then(|s| s.get("time")).and_then(Value::as_object);
                                    let Some(t_start) = tm.and_then(|t| ts_value(t.get("start"))).or_else(|| ts_i64(tc)) else {
                                        if is_user_msg {
                                            handle_user_part_done(
                                                &mid,
                                                &mut user_msgs,
                                                &mut remaining_parts,
                                                &mut user_text,
                                                &mut user_truncated,
                                                &mut user_text_bytes,
                                                &mut truncated_records,
                                                &mut accs,
                                            );
                                        }
                                        continue;
                                    };
                                    let t_end = tm.and_then(|t| ts_value(t.get("end")));
                                    let has_output = st.and_then(|s| s.get("output")).is_some();
                                    let ran = tool_ran(status, t_end.is_some(), has_output);
                                    if t_start >= from && t_start <= to && fork_cutoff.is_none_or(|c| t_start >= c) {
                                        let acc = ensure(&sid, &mut accs, &metas, &forked_sessions, from, to, export_meta);
                                        let tname = o.get("tool").and_then(Value::as_str).unwrap_or("other");
                                        acc.emit(Event::ToolCall { ts: t_start, name: tname, done: t_end.is_none() });
                                        if let Some(te) = t_end {
                                            acc.emit(Event::Activity { ts: te });
                                        }
                                        if let Some(inp) = st.and_then(|s| s.get("input")) {
                                            if rules::is_message_tool(tname) {
                                                crate::claude::sent_strings(inp, t_start, acc);
                                            }
                                            if ran {
                                                if rules::is_pr_tool(tname) {
                                                    acc.emit(Event::PullRequest { ts: t_start });
                                                } else if let Some(map) = inp.as_object() {
                                                    if matches!(tname, "bash" | "shell" | "run_command") {
                                                        if let Some(cmd) = map.get("command").and_then(Value::as_str) {
                                                            acc.emit(Event::Shell { ts: t_start, command: cmd });
                                                        }
                                                    } else if matches!(tname, "edit" | "write" | "patch" | "apply_patch") {
                                                        if let Some(fp) = map
                                                            .get("filePath")
                                                            .or_else(|| map.get("file_path"))
                                                            .or_else(|| map.get("path"))
                                                            .and_then(Value::as_str)
                                                            .filter(|p| !p.is_empty())
                                                        {
                                                            acc.emit(Event::FileEdit { ts: t_start, path: fp });
                                                        }
                                                    } else if matches!(tname, "read" | "view") {
                                                        if let Some(fp) = map
                                                            .get("filePath")
                                                            .or_else(|| map.get("file_path"))
                                                            .or_else(|| map.get("path"))
                                                            .and_then(Value::as_str)
                                                            .filter(|p| !p.is_empty())
                                                        {
                                                            acc.emit(Event::FileRead { ts: t_start, path: fp });
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                                _ => {}
                            }
                        }
                        if is_user_msg {
                            handle_user_part_done(
                                &mid,
                                &mut user_msgs,
                                &mut remaining_parts,
                                &mut user_text,
                                &mut user_truncated,
                                &mut user_text_bytes,
                                &mut truncated_records,
                                &mut accs,
                            );
                        }
                    }
                }
                Err(e) => warnings.push(format!("OpenCode part query failed ({e})")),
            },
            Err(e) => warnings.push(format!("OpenCode part query failed ({e})")),
        }
    }

    // Flush any remaining user messages that were not completed during Pass 2.
    for (mid, (sid, t_c)) in user_msgs {
        let acc = ensure(&sid, &mut accs, &metas, &forked_sessions, from, to, export_meta);
        let text = user_text.remove(&mid).unwrap_or_default();
        if user_truncated.remove(&mid) {
            truncated_records += 1;
        }
        let key = hash(format!("oc:{mid}").as_bytes());
        acc.emit(Event::Prompt { ts: t_c, key, text: text.trim(), quoted: false });
    }

    // 3. Read `session_message` for `session_v2`-only sessions if present (NO ORDER BY, exact UTF-8 byte cap).
    if tables.contains("session_v2") && tables.contains("session_message") {
        let v2_only: HashSet<&str> = metas.iter().filter(|(_, m)| m.v2_only).map(|(k, _)| k.as_str()).collect();
        if !v2_only.is_empty() {
            match conn.prepare(
                "select id, session_id, type, time_created, case when octet_length(data) <= ?3 then data else null end from session_message where time_created >= ?1 and time_created <= ?2",
            ) {
                Ok(mut stmt) => match stmt.query_map([from, to, MAX_PART_DATA_BYTES], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, Option<String>>(4)?,
                    ))
                }) {
                    Ok(rows) => {
                        for (mid, sid, tp, tc, data) in rows.flatten() {
                            if !v2_only.contains(sid.as_str()) {
                                continue;
                            }
                            let Some(t_c) = ts_i64(tc) else {
                                continue;
                            };
                            if t_c < from || t_c > to {
                                continue;
                            }
                            let Some(data) = data else {
                                skipped_records += 1;
                                continue;
                            };
                            let acc = ensure(&sid, &mut accs, &metas, &forked_sessions, from, to, export_meta);
                            match tp.as_str() {
                                "user" => {
                                    let raw_text = serde_json::from_str::<Value>(&data)
                                        .ok()
                                        .and_then(|v| v.get("text").and_then(Value::as_str).map(str::to_owned))
                                        .unwrap_or_default();
                                    let take = raw_text.floor_char_boundary(MAX_USER_TEXT_BYTES.min(raw_text.len()));
                                    if take < raw_text.len() {
                                        truncated_records += 1;
                                    }
                                    let key = hash(format!("ocv2:{mid}").as_bytes());
                                    acc.emit(Event::Prompt { ts: t_c, key, text: raw_text[..take].trim(), quoted: false });
                                }
                                "assistant" => {
                                    let o = serde_json::from_str::<Value>(&data).ok();
                                    let mname = o.as_ref().and_then(|v| {
                                        v.get("modelID")
                                            .and_then(Value::as_str)
                                            .or_else(|| v.get("model").and_then(|m| m.as_str().or_else(|| m.get("modelID").and_then(Value::as_str))))
                                    });
                                    if let Some(model) = mname.filter(|m| !m.is_empty()) {
                                        let tokens = parse_tokens(o.as_ref().and_then(|v| v.get("tokens")));
                                        acc.emit(Event::Model { name: model });
                                        acc.emit(Event::Response {
                                            ts: t_c,
                                            key: Some(hash(format!("ocv2m:{mid}").as_bytes())),
                                            model,
                                            tokens,
                                        });
                                    } else {
                                        acc.emit(Event::Activity { ts: t_c });
                                    }
                                }
                                "idle" => acc.emit(Event::TurnEnd { ts: t_c }),
                                _ => {}
                            }
                        }
                    }
                    Err(e) => warnings.push(format!("OpenCode session_message query failed ({e})")),
                },
                Err(e) => warnings.push(format!("OpenCode session_message query failed ({e})")),
            }
        }
    }

    let mut sessions: Vec<SessionSummary> = accs.into_values().filter_map(|acc| acc.finish(0)).collect();
    sessions.sort_by(|a, b| {
        let ta = a.acts.first().map_or(Ms::MAX, |x| x.0);
        let tb = b.acts.first().map_or(Ms::MAX, |x| x.0);
        ta.cmp(&tb).then(a.id.cmp(&b.id))
    });
    let warning = (!warnings.is_empty()).then(|| warnings.join("; "));
    ReadResult {
        sessions,
        bytes,
        files: 1,
        skipped_records,
        truncated_records,
        warning,
    }
}

/// Requires positive completion evidence (explicit completed status, or absent status paired with
/// an end timestamp or recorded output). Bare input-only records never count as executed.
fn tool_ran(status: Option<&str>, has_end: bool, has_output: bool) -> bool {
    match status {
        Some(s) => matches!(s.to_ascii_lowercase().as_str(), "completed" | "success" | "succeeded" | "ok"),
        None => has_end || has_output,
    }
}

fn parse_tokens(v: Option<&Value>) -> Tokens {
    let Some(t) = v.and_then(Value::as_object) else {
        return Tokens::default();
    };
    let u = |k: &str| t.get(k).and_then(Value::as_u64).unwrap_or(0);
    let cache = t.get("cache").and_then(Value::as_object);
    let cu = |k: &str| cache.and_then(|c| c.get(k)).and_then(Value::as_u64).unwrap_or(0);
    let output = u("output");
    Tokens {
        input: u("input"),
        output,
        cache_read: cu("read"),
        cache_write: cu("write"),
        reasoning: u("reasoning").min(output),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_sessions_subagents_tools_and_v2_from_synthetic_db() {
        let dir = std::env::temp_dir().join(format!("wrapped-opencode-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("opencode.db");
        let conn = Connection::open(&db).unwrap();
        conn.execute_batch(
            r#"
            create table session (id text primary key, parent_id text, directory text, time_created integer, time_updated integer);
            create table message (id text primary key, session_id text, time_created integer, time_updated integer, data text);
            create table part (id text primary key, message_id text, session_id text, time_created integer, time_updated integer, data text);
            create table session_v2 (id text primary key, parent_id text, directory text, time_created integer, time_updated integer);
            create table session_message (id text primary key, session_id text, type text, seq integer, time_created integer, time_updated integer, data text);

            insert into session values ('ses_main', null, '/Users/x/code/aurora', 1770000000000, 1770000120000);
            insert into session values ('ses_child', 'ses_main', '/Users/x/code/aurora', 1770000030000, 1770000060000);
            insert into session_v2 values ('ses_v2', null, '/Users/x/code/nebula', 1770000200000, 1770000260000);

            insert into part values ('p1', 'm1', 'ses_main', 1770000000000, 1770000000000, '{"type":"text","text":"build the widget"}');
            insert into part values ('p2', 'm1', 'ses_main', 1770000000000, 1770000000000, '{"type":"text","text":"synthetic context","synthetic":true}');
            insert into part values ('p3', 'm2', 'ses_main', 1770000010000, 1770000910000, '{"type":"tool","tool":"bash","state":{"status":"completed","input":{"command":"git commit -m ok"},"time":{"start":1770000010000,"end":1770000910000}}}');
            insert into part values ('p4', 'm2', 'ses_main', 1770000915000, 1770000920000, '{"type":"tool","tool":"edit","state":{"status":"completed","input":{"filePath":"/Users/x/code/aurora/src/main.rs"},"time":{"start":1770000915000,"end":1770000920000}}}');
            insert into part values ('p4b', 'm2', 'ses_main', 1770000921000, 1770000922000, '{"type":"tool","tool":"bash","state":{"status":"pending","input":{"command":"cargo test"},"time":{"start":1770000921000,"end":1770000922000}}}');
            insert into part values ('p4c', 'm2', 'ses_main', 1770000922000, 1770000923000, '{"type":"tool","tool":"edit","state":{"status":"error","input":{"filePath":"/Users/x/code/aurora/src/never.rs"},"time":{"start":1770000922000,"end":1770000923000}}}');
            insert into message values ('m1', 'ses_main', 1770000000000, 1770000000000, '{"role":"user","time":{"created":1770000000000}}');
            insert into message values ('m2', 'ses_main', 1770000005000, 1770000925000, '{"role":"assistant","modelID":"claude-sonnet-4-6","finish":"stop","tokens":{"input":500,"output":200,"reasoning":50,"cache":{"read":1000,"write":100}},"time":{"created":1770000005000,"completed":1770000925000}}');

            insert into part values ('p5', 'm3', 'ses_child', 1770000030000, 1770000030000, '{"type":"text","text":"check tests"}');
            insert into message values ('m3', 'ses_child', 1770000030000, 1770000030000, '{"role":"user","time":{"created":1770000030000}}');
            insert into message values ('m4', 'ses_child', 1770000035000, 1770000060000, '{"role":"assistant","modelID":"claude-sonnet-4-6","finish":"stop","time":{"created":1770000035000,"completed":1770000060000}}');

            insert into session_message values ('sm1', 'ses_v2', 'user', 1, 1770000200000, 1770000200000, '{"text":"fix layout"}');
            insert into session_message values ('sm2', 'ses_v2', 'assistant', 2, 1770000210000, 1770000210000, '{"modelID":"gpt-5.4"}');
            insert into session_message values ('sm3', 'ses_v2', 'idle', 3, 1770000260000, 1770000260000, '{}');
            "#,
        ).unwrap();
        drop(conn);

        let res = read(&db, 1769999000000, 1770001000000);
        assert_eq!(res.files, 1);
        assert_eq!(res.sessions.len(), 3);
        let main = res.sessions.iter().find(|s| s.id == "ses_main").unwrap();
        assert_eq!(main.origin, Origin::Open);
        assert_eq!(main.msgs.len(), 1);
        assert_eq!(main.commits, 1);
        assert_eq!(main.test_runs, 0, "pending tool call must not count as a test run");
        assert_eq!(main.files.len(), 1, "errored edit must not count as an edited file");
        assert_eq!(main.tool_calls, 4);
        // 15-minute tool call (900_000 ms) must stay in one continuous interval via the 60m tool gap
        let active_ms: i64 = main.intervals.iter().map(|&(a, b)| b - a).sum();
        assert!(active_ms >= 900_000, "15-minute OpenCode tool call dropped by 5m idle gap: {active_ms}ms");
        let child = res.sessions.iter().find(|s| s.id == "ses_child").unwrap();
        assert_eq!(child.origin, Origin::Subagent);
        assert_eq!(child.parent.as_deref(), Some("ses_main"));
        let v2 = res.sessions.iter().find(|s| s.id == "ses_v2").unwrap();
        assert_eq!(v2.msgs.len(), 1);
        assert_eq!(v2.models, vec!["gpt-5.4"]);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn round2_blocker4_5_6_rejects_input_only_tools_recovers_oversized_tool_edits_and_counts_caps() {
        let dir = std::env::temp_dir().join(format!("wrapped-opencode-r2-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("opencode.db");
        let conn = Connection::open(&db).unwrap();
        conn.execute_batch(
            r#"
            create table session (id text primary key, parent_id text, directory text, time_created integer, time_updated integer);
            create table message (id text primary key, session_id text, time_created integer, time_updated integer, data text);
            create table part (id text primary key, message_id text, session_id text, time_created integer, time_updated integer, data text);
            insert into session values ('ses_r2', null, '/Users/x/code/aurora', 1770000000000, 1770000120000);
            insert into message values ('m1', 'ses_r2', 1770000000000, 1770000000000, '{"role":"user","time":{"created":1770000000000}}');
            insert into message values ('m2', 'ses_r2', 1770000005000, 1770000060000, '{"role":"assistant","modelID":"claude-sonnet-4-6","finish":"stop","time":{"created":1770000005000,"completed":1770000060000}}');
            -- Input-only tool parts (no status, no end, no output): must NOT count as executed test or edit.
            insert into part values ('p_in_bash', 'm2', 'ses_r2', 1770000010000, 1770000010000, '{"type":"tool","tool":"bash","state":{"input":{"command":"cargo test"}}}');
            insert into part values ('p_in_edit', 'm2', 'ses_r2', 1770000011000, 1770000011000, '{"type":"tool","tool":"edit","state":{"input":{"filePath":"/Users/x/code/aurora/src/never.rs"}}}');
            "#,
        ).unwrap();
        // User text exceeding 64 KiB cap -> truncated_records == 1.
        let long_user_part = format!("{{\"type\":\"text\",\"text\":\"{}\"}}", "a".repeat(70_000));
        conn.execute(
            "insert into part values ('p_long_u', 'm1', 'ses_r2', 1770000000000, 1770000000000, ?1)",
            [&long_user_part],
        ).unwrap();
        // Completed edit part whose huge output pushes it over 4 MiB -> recovered via json_extract, NOT lost!
        let huge_tool_part = format!(
            "{{\"type\":\"tool\",\"tool\":\"edit\",\"state\":{{\"status\":\"completed\",\"input\":{{\"filePath\":\"/Users/x/code/aurora/src/recovered.rs\"}},\"output\":\"{}\",\"time\":{{\"start\":1770000020000,\"end\":1770000025000}}}}}}",
            "x".repeat(4_300_000)
        );
        conn.execute(
            "insert into part values ('p_huge_tool', 'm2', 'ses_r2', 1770000020000, 1770000025000, ?1)",
            [&huge_tool_part],
        ).unwrap();
        // Oversized non-tool part (>4 MiB) -> counted in skipped_records!
        let huge_other_part = format!("{{\"type\":\"text\",\"text\":\"{}\"}}", "z".repeat(4_300_000));
        conn.execute(
            "insert into part values ('p_huge_other', 'm2', 'ses_r2', 1770000030000, 1770000030000, ?1)",
            [&huge_other_part],
        ).unwrap();
        drop(conn);

        let res = read(&db, 1769999000000, 1770001000000);
        assert!(res.warning.is_none());
        assert_eq!(res.truncated_records, 1, "over-64KiB user text must be counted in truncated_records");
        assert_eq!(res.skipped_records, 1, "oversized non-tool part must be counted in skipped_records");
        let s = res.sessions.iter().find(|s| s.id == "ses_r2").unwrap();
        assert_eq!(s.test_runs, 0, "input-only bash tool must not count as test run");
        assert_eq!(s.files.len(), 1, "recovered oversized completed edit must count while input-only edit must not");
        assert!(s.files.contains("/Users/x/code/aurora/src/recovered.rs"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn forked_sessions_skip_pre_fork_copied_messages_and_parts_even_when_part_ts_is_reset() {
        let dir = std::env::temp_dir().join(format!("wrapped-opencode-fork-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("opencode.db");
        let conn = Connection::open(&db).unwrap();
        conn.execute_batch(
            r#"
            create table session (id text primary key, parent_id text, directory text, time_created integer, time_updated integer);
            create table message (id text primary key, session_id text, time_created integer, time_updated integer, data text);
            create table part (id text primary key, message_id text, session_id text, time_created integer, time_updated integer, data text);

            -- Original session created at t=1770000000000
            insert into session values ('ses_orig', null, '/Users/x/code/aurora', 1770000000000, 1770000100000);
            insert into message values ('m_orig_u', 'ses_orig', 1770000000000, 1770000000000, '{"role":"user","time":{"created":1770000000000}}');
            insert into message values ('m_orig_a', 'ses_orig', 1770000010000, 1770000060000, '{"role":"assistant","modelID":"claude-sonnet-4-6","finish":"stop","time":{"created":1770000010000,"completed":1770000060000}}');
            insert into part values ('p_orig_u', 'm_orig_u', 'ses_orig', 1770000000000, 1770000000000, '{"type":"text","text":"build feature"}');
            insert into part values ('p_orig_t', 'm_orig_a', 'ses_orig', 1770000020000, 1770000030000, '{"type":"tool","tool":"bash","state":{"status":"completed","input":{"command":"cargo test"},"time":{"start":1770000020000,"end":1770000030000}}}');

            -- Forked session created 1 hour later at t=1770003600000: copies m_orig_u and m_orig_a verbatim,
            -- resetting part.time_created to fork time, then adds 1 genuinely new turn at t=1770003610000.
            insert into session values ('ses_fork', null, '/Users/x/code/aurora', 1770003600000, 1770003700000);
            insert into message values ('m_copy_u', 'ses_fork', 1770000000000, 1770000000000, '{"role":"user","time":{"created":1770000000000}}');
            insert into message values ('m_copy_a', 'ses_fork', 1770000010000, 1770000060000, '{"role":"assistant","modelID":"claude-sonnet-4-6","finish":"stop","time":{"created":1770000010000,"completed":1770000060000}}');
            insert into part values ('p_copy_u', 'm_copy_u', 'ses_fork', 1770003600001, 1770003600001, '{"type":"text","text":"build feature"}');
            insert into part values ('p_copy_t', 'm_copy_a', 'ses_fork', 1770003600002, 1770003600002, '{"type":"tool","tool":"bash","state":{"status":"completed","input":{"command":"cargo test"},"time":{"start":1770000020000,"end":1770000030000}}}');

            insert into message values ('m_new_u', 'ses_fork', 1770003610000, 1770003610000, '{"role":"user","time":{"created":1770003610000}}');
            insert into message values ('m_new_a', 'ses_fork', 1770003620000, 1770003680000, '{"role":"assistant","modelID":"claude-sonnet-4-6","finish":"stop","time":{"created":1770003620000,"completed":1770003680000}}');
            insert into part values ('p_new_u', 'm_new_u', 'ses_fork', 1770003610000, 1770003610000, '{"type":"text","text":"now add docs"}');
            insert into part values ('p_new_t', 'm_new_a', 'ses_fork', 1770003630000, 1770003640000, '{"type":"tool","tool":"edit","state":{"status":"completed","input":{"filePath":"/Users/x/code/aurora/README.md"},"time":{"start":1770003630000,"end":1770003640000}}}');
            "#,
        ).unwrap();
        drop(conn);

        let res = read(&db, 1769999000000, 1770010000000);
        assert_eq!(res.sessions.len(), 2);
        let orig = res.sessions.iter().find(|s| s.id == "ses_orig").unwrap();
        let fork = res.sessions.iter().find(|s| s.id == "ses_fork").unwrap();
        assert_eq!(orig.origin, Origin::Open);
        assert_eq!(orig.msgs.len(), 1);
        assert_eq!(orig.test_runs, 1);
        assert_eq!(fork.origin, Origin::Fork);
        assert_eq!(fork.msgs.len(), 1, "copied pre-fork user message must be skipped");
        assert_eq!(fork.test_runs, 0, "copied pre-fork bash tool must be skipped even when part.time_created was reset");
        assert_eq!(fork.tool_calls, 1, "only post-fork tool call must count");
        assert_eq!(fork.files.len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn clock_skew_boundary_parts_and_oversized_user_messages_are_preserved() {
        let dir = std::env::temp_dir().join(format!("wrapped-opencode-skew-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("opencode.db");
        let conn = Connection::open(&db).unwrap();
        conn.execute_batch(
            r#"
            create table session (id text primary key, parent_id text, directory text, time_created integer, time_updated integer);
            create table message (id text primary key, session_id text, time_created integer, time_updated integer, data text);
            create table part (id text primary key, message_id text, session_id text, time_created integer, time_updated integer, data text);

            -- Normal session with -6s clock skew: NOT a fork, all prompts and tests must survive.
            insert into session values ('ses_skew', null, '/Users/x/code/aurora', 1770000010000, 1770000030000);
            insert into message values ('m_s1', 'ses_skew', 1770000004000, 1770000004000, '{"role":"user","time":{"created":1770000004000}}');
            insert into part values ('p_s1', 'm_s1', 'ses_skew', 1770000004000, 1770000004000, '{"type":"text","text":"run checks"}');
            insert into message values ('m_s2', 'ses_skew', 1770000005000, 1770000008000, '{"role":"assistant","modelID":"claude-sonnet-4-6","finish":"stop","time":{"created":1770000005000,"completed":1770000008000}}');
            insert into part values ('p_s2', 'm_s2', 'ses_skew', 1770000006000, 1770000007000, '{"type":"tool","tool":"bash","state":{"status":"completed","input":{"command":"cargo test"},"time":{"start":1770000006000,"end":1770000007000}}}');

            -- Fork created before `from` (1770000000000) with a post-fork assistant message just before `from`
            -- whose bash test part ran inside [from, to].
            insert into session values ('ses_parent', null, '/Users/x/code/aurora', 1769990000000, 1769990050000);
            insert into message values ('m_p1', 'ses_parent', 1769990001000, 1769990001000, '{"role":"user","time":{"created":1769990001000}}');
            insert into session values ('ses_bfork', null, '/Users/x/code/aurora', 1769999900000, 1770000050000);
            insert into message values ('m_bf_copy', 'ses_bfork', 1769990001000, 1769990001000, '{"role":"user","time":{"created":1769990001000}}');
            insert into message values ('m_bf_pre', 'ses_bfork', 1769999995000, 1770000005000, '{"role":"assistant","modelID":"claude-sonnet-4-6","finish":"stop","time":{"created":1769999995000,"completed":1770000005000}}');
            insert into part values ('p_bf_in', 'm_bf_pre', 'ses_bfork', 1770000002000, 1770000004000, '{"type":"tool","tool":"bash","state":{"status":"completed","input":{"command":"cargo test"},"time":{"start":1770000002000,"end":1770000004000}}}');
            "#,
        ).unwrap();
        // >4 MiB user message row (e.g. large summary.diffs) with small text part: must recover prompt.
        let huge_user_msg = format!(
            "{{\"role\":\"user\",\"time\":{{\"created\":1770000020000}},\"summary\":{{\"diffs\":\"{}\"}}}}",
            "d".repeat(4_300_000)
        );
        conn.execute(
            "insert into message values ('m_huge_u', 'ses_skew', 1770000020000, 1770000020000, ?1)",
            [&huge_user_msg],
        ).unwrap();
        conn.execute(
            "insert into part values ('p_huge_u', 'm_huge_u', 'ses_skew', 1770000020000, 1770000020000, '{\"type\":\"text\",\"text\":\"ship the fix\"}')",
            [],
        ).unwrap();
        drop(conn);

        let res = read(&db, 1770000000000, 1770010000000);
        assert_eq!(res.skipped_records, 0, "oversized user message with recoverable metadata must not be skipped");
        let skew = res.sessions.iter().find(|s| s.id == "ses_skew").unwrap();
        assert_eq!(skew.origin, Origin::Open, "-6s clock skew must not trigger fork detection");
        assert_eq!(skew.msgs.len(), 2, "both clock-skewed and >4 MiB user prompts must survive");
        assert_eq!(skew.test_runs, 1);
        let bfork = res.sessions.iter().find(|s| s.id == "ses_bfork").unwrap();
        assert_eq!(bfork.origin, Origin::Fork);
        assert_eq!(bfork.test_runs, 1, "post-fork part in [from, to] must survive even when its message preceded from");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
