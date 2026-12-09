//! Adapter for Cursor's global storage SQLite database (`state.vscdb`, `cursorDiskKV` table).
//! Strictly read-only.

use crate::event::{hash, Event, Sink, SourceId, Tokens};
use crate::session::{SessionAcc, SessionSummary};
use crate::time::{parse_ts, Ms};
use rusqlite::{types::ValueRef, Connection, OpenFlags};
use serde_json::Value;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

const MAX_KV_VALUE_BYTES: i64 = 4 * 1024 * 1024;

pub struct ReadResult {
    pub sessions: Vec<SessionSummary>,
    pub bytes: u64,
    pub files: u64,
    pub skipped_records: u64,
    pub warning: Option<String>,
}

fn ts_value(v: Option<&Value>) -> Option<Ms> {
    let v = v?;
    if let Some(n) = v.as_i64() {
        if n < 0 {
            return None;
        }
        return if n < 10_000_000_000 { n.checked_mul(1000) } else { Some(n) };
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

fn read_text_or_blob(val: ValueRef<'_>) -> Option<Vec<u8>> {
    match val {
        ValueRef::Text(b) | ValueRef::Blob(b) => Some(b.to_vec()),
        _ => None,
    }
}

fn tool_ran(status: Option<&str>) -> bool {
    matches!(
        status.map(|s| s.to_ascii_lowercase()).as_deref(),
        Some("completed" | "success" | "succeeded" | "ok")
    )
}

pub fn discover(home: &Path, appdata: Option<&Path>) -> Option<PathBuf> {
    if let Some(ad) = appdata {
        let p = ad.join("Cursor/User/globalStorage/state.vscdb");
        if p.is_file() {
            return Some(p);
        }
    }
    let candidates = [
        home.join("Library/Application Support/Cursor/User/globalStorage/state.vscdb"),
        home.join(".config/Cursor/User/globalStorage/state.vscdb"),
        home.join("AppData/Roaming/Cursor/User/globalStorage/state.vscdb"),
    ];
    candidates.into_iter().find(|p| p.is_file())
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
                warning: Some(format!("Cursor database could not be opened ({e})")),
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
                    warning: Some(format!("Cursor database is unavailable ({e})")),
                };
            }
        },
        Err(e) => {
            return ReadResult {
                sessions: Vec::new(),
                bytes: 0,
                files: 0,
                skipped_records: 0,
                warning: Some(format!("Cursor database is unavailable ({e})")),
            };
        }
    }
    if !tables.contains("cursorDiskKV") {
        return ReadResult {
            sessions: Vec::new(),
            bytes: 0,
            files: 0,
            skipped_records: 0,
            warning: None,
        };
    }

    let mut warnings: Vec<String> = Vec::new();
    let mut skipped_records = 0u64;
    let mut composers: Vec<(String, Option<String>, Vec<String>)> = Vec::new();
    match conn.prepare(
        "select key, case when octet_length(value) <= ?1 then value else null end, octet_length(value) from cursorDiskKV where key like 'composerData:%'",
    ) {
        Ok(mut stmt) => match stmt.query_map([MAX_KV_VALUE_BYTES], |r| {
            let k = r.get::<_, String>(0)?;
            let v = read_text_or_blob(r.get_ref(1)?);
            let blen = r.get::<_, i64>(2).unwrap_or(0);
            Ok((k, v, blen))
        }) {
            Ok(rows) => {
                for (k, val, blen) in rows.flatten() {
                    let Some(val) = val else {
                        if blen > MAX_KV_VALUE_BYTES {
                            skipped_records += 1;
                        }
                        continue;
                    };
                    let Ok(o) = serde_json::from_slice::<Value>(&val) else { continue };
                    let ts_c = ts_value(o.get("createdAt"));
                    let ts_u = ts_value(o.get("lastUpdatedAt"));
                    let in_win = ts_c.is_some_and(|t| t >= from && t <= to)
                        || ts_u.is_some_and(|t| t >= from && t <= to);
                    if !in_win {
                        continue;
                    }
                    let Some(hdrs) = o.get("fullConversationHeadersOnly").and_then(Value::as_array) else {
                        continue;
                    };
                    if hdrs.is_empty() {
                        continue;
                    }
                    let bids: Vec<String> = hdrs
                        .iter()
                        .filter_map(|h| h.get("bubbleId").and_then(Value::as_str).map(str::to_owned))
                        .collect();
                    if bids.is_empty() {
                        continue;
                    }
                    let cid = k.split_once(':').map(|(_, rest)| rest.to_owned()).unwrap_or(k);
                    let default_model = o
                        .get("modelConfig")
                        .and_then(|mc| mc.get("modelName"))
                        .and_then(Value::as_str)
                        .filter(|m| !m.is_empty() && *m != "default")
                        .map(str::to_owned);
                    composers.push((cid, default_model, bids));
                }
            }
            Err(e) => warnings.push(format!("Cursor composer query failed ({e})")),
        },
        Err(e) => warnings.push(format!("Cursor composer query failed ({e})")),
    }

    let mut bubble_q = match conn.prepare(
        "select case when octet_length(value) <= ?2 then value else null end, octet_length(value) from cursorDiskKV where key = ?1",
    ) {
        Ok(q) => q,
        Err(e) => {
            warnings.push(format!("Cursor bubble query failed ({e})"));
            return ReadResult {
                sessions: Vec::new(),
                bytes,
                files: 1,
                skipped_records,
                warning: Some(warnings.join("; ")),
            };
        }
    };
    let mut sessions = Vec::new();
    for (cid, default_model, bids) in composers {
        let mut acc = SessionAcc::new(SourceId::Cursor, cid.to_ascii_lowercase(), from, to);
        if export_meta {
            acc.enable_export_meta();
        }
        acc.emit(Event::Session { id: Some(&cid.to_ascii_lowercase()), parent: None, cwd: None, origin: None });
        for bid in bids {
            let key_str = format!("bubbleId:{cid}:{bid}");
            let Ok((val_opt, blen)) = bubble_q.query_row(rusqlite::params![&key_str, MAX_KV_VALUE_BYTES], |r| {
                Ok((read_text_or_blob(r.get_ref(0)?), r.get::<_, i64>(1).unwrap_or(0)))
            }) else {
                continue;
            };
            let Some(val) = val_opt else {
                if blen > MAX_KV_VALUE_BYTES {
                    skipped_records += 1;
                }
                continue;
            };
            let Ok(bo) = serde_json::from_slice::<Value>(&val) else { continue };
            let ts = ts_value(bo.get("createdAt")).or_else(|| {
                let ti = bo.get("timingInfo")?;
                ts_value(ti.get("clientStartTime")).or_else(|| ts_value(ti.get("clientEndTime")))
            });
            let Some(ts) = ts.filter(|&t| t >= from && t <= to) else {
                continue;
            };
            match bo.get("type").and_then(Value::as_i64) {
                Some(1) => {
                    let txt = bo.get("text").and_then(Value::as_str).unwrap_or("");
                    let key = hash(format!("cur:{cid}:{bid}").as_bytes());
                    acc.emit(Event::Prompt { ts, key, text: txt, quoted: false });
                }
                Some(2) => {
                    let mname = bo
                        .get("modelInfo")
                        .and_then(|mi| mi.get("modelName"))
                        .and_then(Value::as_str)
                        .filter(|m| !m.is_empty() && *m != "default")
                        .or(default_model.as_deref());
                    if let Some(model) = mname {
                        let tc = bo.get("tokenCount").and_then(Value::as_object);
                        let tokens = Tokens {
                            input: tc.and_then(|t| t.get("inputTokens")).and_then(Value::as_u64).unwrap_or(0),
                            output: tc.and_then(|t| t.get("outputTokens")).and_then(Value::as_u64).unwrap_or(0),
                            cache_read: 0,
                            cache_write: 0,
                            reasoning: 0,
                        };
                        acc.emit(Event::Model { name: model });
                        acc.emit(Event::Response {
                            ts,
                            key: Some(hash(format!("curm:{cid}:{bid}").as_bytes())),
                            model,
                            tokens,
                        });
                    }
                    if let Some(tf) = bo.get("toolFormerData").and_then(Value::as_object) {
                        if let Some(tname) = tf.get("name").and_then(Value::as_str).filter(|n| !n.is_empty()) {
                            let ran = tool_ran(tf.get("status").and_then(Value::as_str));
                            acc.emit(Event::ToolCall { ts, name: tname, done: true });
                            if ran {
                                if let Some(params) = tf.get("params").and_then(Value::as_str).filter(|p| !p.is_empty()) {
                                    if let Ok(po) = serde_json::from_str::<Value>(params) {
                                        if let Some(map) = po.as_object() {
                                            if let Some(cmd) = map.get("command").and_then(Value::as_str) {
                                                acc.emit(Event::Shell { ts, command: cmd });
                                            }
                                            let low = tname.to_ascii_lowercase();
                                            if low.contains("edit") || low.contains("write") {
                                                for fk in ["target_file", "relative_workspace_path", "file_path", "path"] {
                                                    if let Some(fp) = map.get(fk).and_then(Value::as_str).filter(|p| !p.is_empty()) {
                                                        acc.emit(Event::FileEdit { ts, path: fp });
                                                        break;
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            continue;
                        }
                    }
                    acc.emit(Event::Activity { ts });
                }
                _ => {}
            }
        }
        if let Some(s) = acc.finish(0) {
            sessions.push(s);
        }
    }
    let warning = (!warnings.is_empty()).then(|| warnings.join("; "));
    ReadResult {
        sessions,
        bytes,
        files: 1,
        skipped_records,
        warning,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_composers_and_bubbles_from_synthetic_vscdb() {
        let dir = std::env::temp_dir().join(format!("wrapped-cursor-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let gs = dir.join("Library/Application Support/Cursor/User/globalStorage");
        std::fs::create_dir_all(&gs).unwrap();
        let db = gs.join("state.vscdb");
        let conn = Connection::open(&db).unwrap();
        // Multibyte UTF-8 text: 2,000,000 3-byte chars = 6,000,000 bytes (> 4 MiB) even though
        // character length < 4,194,304! Must be capped by UTF-8 bytes and counted in skipped_records.
        let multibyte_big = format!(
            "{{\"type\":1,\"createdAt\":1770000045000,\"text\":\"{}\"}}",
            "€".repeat(2_000_000)
        );
        conn.execute_batch(
            r#"
            create table cursorDiskKV (key text primary key, value blob);
            insert into cursorDiskKV values (
                'composerData:comp-1',
                cast('{"createdAt":1770000000000,"lastUpdatedAt":1770000060000,"modelConfig":{"modelName":"claude-4.5-sonnet"},"fullConversationHeadersOnly":[{"bubbleId":"b1"},{"bubbleId":"b2"},{"bubbleId":"b3"},{"bubbleId":"b4"},{"bubbleId":"b5"}]}' as blob)
            );
            insert into cursorDiskKV values (
                'bubbleId:comp-1:b1',
                '{"type":1,"createdAt":1770000000000,"text":"add dark mode"}'
            );
            insert into cursorDiskKV values (
                'bubbleId:comp-1:b2',
                '{"type":2,"createdAt":1770000030000,"modelInfo":{"modelName":"claude-4.5-sonnet"},"toolFormerData":{"name":"edit_file","status":"completed","params":"{\"target_file\":\"src/theme.ts\"}"}}'
            );
            insert into cursorDiskKV values (
                'bubbleId:comp-1:b3',
                '{"type":2,"createdAt":1770000040000,"modelInfo":{"modelName":"claude-4.5-sonnet"},"toolFormerData":{"name":"edit_file","status":"cancelled","params":"{\"target_file\":\"src/cancelled.ts\"}"}}'
            );
            insert into cursorDiskKV values (
                'bubbleId:comp-1:b4',
                '{"type":2,"createdAt":1770000042000,"modelInfo":{"modelName":"claude-4.5-sonnet"},"toolFormerData":{"name":"edit_file","params":"{\"target_file\":\"src/nostatus.ts\"}"}}'
            );
            "#,
        ).unwrap();
        conn.execute(
            "insert into cursorDiskKV values ('bubbleId:comp-1:b5', ?1)",
            [&multibyte_big],
        ).unwrap();
        drop(conn);

        assert_eq!(discover(&dir, None).as_deref(), Some(db.as_path()));
        let res = read(&db, 1769999000000, 1770001000000);
        assert!(res.warning.is_none());
        assert_eq!(res.files, 1);
        assert_eq!(res.skipped_records, 1, "oversized multibyte UTF-8 bubble must be skipped and counted");
        assert_eq!(res.sessions.len(), 1);
        let s = &res.sessions[0];
        assert_eq!(s.id, "comp-1");
        assert_eq!(s.msgs.len(), 1);
        assert_eq!(s.tool_calls, 3);
        assert_eq!(s.files.len(), 1, "cancelled and status-less Cursor edits must not count");
        assert_eq!(s.models, vec!["claude-4.5-sonnet"]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
