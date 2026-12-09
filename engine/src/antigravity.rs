//! Adapter for Antigravity session transcripts (`brain/<uuid>/.system_generated/logs/transcript.jsonl`).

use crate::event::{hash, Event, Sink, SourceId, Tokens};
use crate::rules;
use crate::session::{SessionAcc, SessionSummary};
use crate::time::{parse_ts, Ms};
use rayon::prelude::*;
use serde_json::Value;
use std::borrow::Cow;
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

const MAX_LINE_BYTES: usize = 4 * 1024 * 1024;

pub struct ReadResult {
    pub sessions: Vec<SessionSummary>,
    pub bytes: u64,
    pub files: u64,
    pub skipped_records: u64,
}

fn walk(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > 8 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut children: Vec<(String, PathBuf, bool)> = Vec::new();
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else { continue };
        if ft.is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if ft.is_file() && name == "transcript.jsonl" {
            out.push(entry.path());
        } else if ft.is_dir() {
            children.push((name, entry.path(), true));
        }
    }
    children.sort_by(|a, b| a.0.cmp(&b.0));
    for (_, path, _) in children {
        walk(&path, depth + 1, out);
    }
}

fn conv_id(path: &Path) -> Option<String> {
    // brain/<uuid>/.system_generated/logs/transcript.jsonl
    let logs = path.parent()?;
    if logs.file_name()?.to_str()? != "logs" {
        return None;
    }
    let sys = logs.parent()?;
    if sys.file_name()?.to_str()? != ".system_generated" {
        return None;
    }
    let id = sys.parent()?.file_name()?.to_str()?;
    (!id.is_empty()).then(|| id.to_ascii_lowercase())
}

pub fn discover(home: &Path, t3_userdata: Option<&Path>) -> Vec<PathBuf> {
    let mut roots = Vec::with_capacity(5);
    if let Some(ud) = t3_userdata {
        roots.push(ud.join("providers/antigravity"));
    }
    roots.push(home.join(".t3/userdata/providers/antigravity"));
    roots.push(home.join(".gemini/antigravity-acp"));
    roots.push(home.join(".gemini/antigravity-cli"));
    roots.push(home.join(".gemini/antigravity"));
    let mut seen: HashSet<String> = HashSet::new();
    let mut files = Vec::new();
    for root in roots {
        if !root.is_dir() {
            continue;
        }
        let mut found = Vec::new();
        walk(&root, 0, &mut found);
        found.sort();
        for p in found {
            if let Some(id) = conv_id(&p) {
                if seen.insert(id) {
                    files.push(p);
                }
            }
        }
    }
    files
}

/// Reads up to `MAX_LINE_BYTES` into `buf` without failing on invalid UTF-8.
/// Returns `Ok(Some(true))` for a normal line, `Ok(Some(false))` if the line exceeded the cap
/// (drained to the next newline), or `Ok(None)` at EOF.
fn read_bounded_line(reader: &mut BufReader<File>, buf: &mut Vec<u8>) -> std::io::Result<Option<bool>> {
    buf.clear();
    let mut truncated = false;
    let mut saw_any = false;
    loop {
        let avail = reader.fill_buf()?;
        if avail.is_empty() {
            return Ok(saw_any.then_some(!truncated));
        }
        saw_any = true;
        if let Some(nl) = memchr::memchr(b'\n', avail) {
            let chunk = &avail[..nl];
            if !truncated && buf.len() + chunk.len() <= MAX_LINE_BYTES {
                buf.extend_from_slice(chunk);
            } else {
                truncated = true;
            }
            reader.consume(nl + 1);
            return Ok(Some(!truncated));
        }
        let len = avail.len();
        if !truncated && buf.len() + len <= MAX_LINE_BYTES {
            buf.extend_from_slice(avail);
        } else {
            truncated = true;
        }
        reader.consume(len);
    }
}

fn unquote_arg(s: &str) -> Cow<'_, str> {
    if s.len() >= 2 && s.starts_with('"') && s.ends_with('"') {
        if let Ok(inner) = serde_json::from_str::<String>(s) {
            return Cow::Owned(inner);
        }
        return Cow::Borrowed(&s[1..s.len() - 1]);
    }
    Cow::Borrowed(s)
}

fn tool_ran(planner_status: Option<&str>, tc_status: Option<&str>) -> bool {
    if let Some(st) = tc_status {
        return matches!(
            st.to_ascii_lowercase().as_str(),
            "done" | "completed" | "success" | "succeeded" | "ok"
        );
    }
    matches!(
        planner_status.map(|s| s.to_ascii_uppercase()).as_deref(),
        Some("DONE" | "COMPLETED" | "SUCCESS")
    )
}

/// Strips a named XML block (`<tag>...</tag>`) from `text` wherever it appears.
fn strip_xml_block(mut text: String, open: &str, close: &str) -> String {
    while let Some(s) = text.find(open) {
        if let Some(rel_e) = text[s + open.len()..].find(close) {
            let e = s + open.len() + rel_e + close.len();
            text.replace_range(s..e, "");
        } else {
            break;
        }
    }
    text
}

/// Unwraps Antigravity's outer XML framing (`<USER_REQUEST>...</USER_REQUEST>`,
/// `<ADDITIONAL_METADATA>`, `<CONTEXT_SUMMARY>`) and strips T3's universal
/// `<t3_code_instructions>...</t3_code_instructions>` block (injected into human and agent
/// sessions alike) so authorship rules inspect the actual user or harness payload.
fn unwrap_user_input(raw: &str) -> String {
    let mut inner = if let Some(s) = raw.find("<USER_REQUEST>") {
        let after = &raw[s + "<USER_REQUEST>".len()..];
        if let Some(e) = after.rfind("</USER_REQUEST>") {
            after[..e].to_string()
        } else {
            after.to_string()
        }
    } else {
        raw.to_string()
    };
    inner = strip_xml_block(inner, "<ADDITIONAL_METADATA>", "</ADDITIONAL_METADATA>");
    inner = strip_xml_block(inner, "<CONTEXT_SUMMARY>", "</CONTEXT_SUMMARY>");
    inner = strip_xml_block(inner, "<t3_code_instructions>", "</t3_code_instructions>");
    inner.trim().to_string()
}

fn read_one(path: &Path, from: Ms, to: Ms, export_meta: bool) -> (Option<SessionSummary>, u64, u64) {
    let Some(id) = conv_id(path) else {
        return (None, 0, 0);
    };
    let bytes = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let Ok(f) = File::open(path) else {
        return (None, 0, 0);
    };
    let mut acc = SessionAcc::new(SourceId::Antigravity, id.clone(), from, to);
    if export_meta {
        acc.enable_export_meta();
    }
    if !crate::session::is_canonical_id(&id) {
        acc.mark_id_from_filename();
    }
    acc.emit(Event::Session { id: Some(&id), parent: None, cwd: None, origin: None });
    let mut reader = BufReader::new(f);
    let mut line: Vec<u8> = Vec::with_capacity(8192);
    let mut skipped_records = 0u64;
    loop {
        match read_bounded_line(&mut reader, &mut line) {
            Ok(Some(true)) => {}
            Ok(Some(false)) => {
                skipped_records += 1;
                continue;
            }
            Ok(None) | Err(_) => break,
        }
        if line.iter().all(|b| b.is_ascii_whitespace()) {
            continue;
        }
        // Invalid UTF-8 or malformed JSON skips only this line and marks skipped_records.
        let Ok(o) = serde_json::from_slice::<Value>(&line) else {
            skipped_records += 1;
            continue;
        };
        let Some(ts) = o.get("created_at").and_then(Value::as_str).and_then(|s| parse_ts(s.as_bytes())) else {
            continue;
        };
        if ts < from || ts > to {
            continue;
        }
        let step = o.get("step_index").and_then(Value::as_i64).unwrap_or(0);
        match o.get("type").and_then(Value::as_str) {
            Some("USER_INPUT") => {
                if o.get("source").and_then(Value::as_str) == Some("SYSTEM") {
                    acc.emit(Event::Activity { ts });
                    continue;
                }
                if let Some(txt) = o.get("content").and_then(Value::as_str) {
                    let clean = unwrap_user_input(txt);
                    let key = hash(format!("ag:{id}:{step}:{ts}").as_bytes());
                    acc.emit(Event::Prompt { ts, key, text: &clean, quoted: false });
                }
            }
            Some("PLANNER_RESPONSE") => {
                let planner_status = o.get("status").and_then(Value::as_str);
                let model = o.get("model").and_then(Value::as_str).filter(|m| !m.is_empty());
                let tokens = Tokens {
                    input: o.get("input_tokens").and_then(Value::as_u64).unwrap_or(0),
                    output: o.get("output_tokens").and_then(Value::as_u64).unwrap_or(0),
                    cache_read: o.get("cache_read_tokens").and_then(Value::as_u64).unwrap_or(0),
                    cache_write: 0,
                    reasoning: 0,
                };
                if let Some(m) = model {
                    acc.emit(Event::Model { name: m });
                    acc.emit(Event::Response {
                        ts,
                        key: Some(hash(format!("agr:{id}:{step}:{ts}").as_bytes())),
                        model: m,
                        tokens,
                    });
                }
                let tcs = o.get("tool_calls").and_then(Value::as_array);
                let mut had_tools = false;
                if let Some(tcs) = tcs {
                    for tc in tcs {
                        let Some(tobj) = tc.as_object() else { continue };
                        let tname = tobj.get("name").and_then(Value::as_str).unwrap_or("unknown");
                        let tc_status = tobj.get("status").and_then(Value::as_str);
                        had_tools = true;
                        acc.emit(Event::ToolCall { ts, name: tname, done: true });
                        let ran = tool_ran(planner_status, tc_status);
                        if ran && rules::is_pr_tool(tname) {
                            acc.emit(Event::PullRequest { ts });
                        }
                        if let Some(args) = tobj.get("args") {
                            if rules::is_message_tool(tname) {
                                crate::claude::sent_strings(args, ts, &mut acc);
                            }
                            if ran {
                                if let Some(map) = args.as_object() {
                                    if matches!(tname, "run_command" | "bash" | "shell") {
                                        if let Some(cmd) = map
                                            .get("CommandLine")
                                            .or_else(|| map.get("command"))
                                            .and_then(Value::as_str)
                                            .map(unquote_arg)
                                        {
                                            acc.emit(Event::Shell { ts, command: &cmd });
                                        }
                                    } else if matches!(
                                        tname,
                                        "edit_file" | "write_file" | "write_to_file" | "replace_file_content" | "multi_replace_file_content"
                                    ) {
                                        if let Some(fp) = map
                                            .get("Path")
                                            .or_else(|| map.get("TargetFile"))
                                            .or_else(|| map.get("file_path"))
                                            .or_else(|| map.get("path"))
                                            .and_then(Value::as_str)
                                            .map(unquote_arg)
                                            .filter(|p| !p.is_empty())
                                        {
                                            acc.emit(Event::FileEdit { ts, path: &fp });
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                if !had_tools && planner_status == Some("DONE") {
                    acc.emit(Event::TurnEnd { ts });
                } else if model.is_none() && !had_tools {
                    acc.emit(Event::Activity { ts });
                }
            }
            _ => {}
        }
    }
    (acc.finish(bytes), bytes, skipped_records)
}

#[cfg(test)]
pub fn read(paths: &[PathBuf], from: Ms, to: Ms) -> ReadResult {
    read_with_options(paths, from, to, false)
}

pub fn read_with_options(paths: &[PathBuf], from: Ms, to: Ms, export_meta: bool) -> ReadResult {
    let items: Vec<(Option<SessionSummary>, u64, u64)> = paths.par_iter().map(|p| read_one(p, from, to, export_meta)).collect();
    let mut sessions = Vec::new();
    let mut bytes = 0u64;
    let mut skipped_records = 0u64;
    for (s, b, sk) in items {
        bytes += b;
        skipped_records += sk;
        if let Some(s) = s {
            sessions.push(s);
        }
    }
    ReadResult { sessions, bytes, files: paths.len() as u64, skipped_records }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovers_and_reads_synthetic_antigravity_transcripts() {
        let home = std::env::temp_dir().join(format!("wrapped-ag-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        let logs = home.join(".gemini/antigravity/brain/11111111-2222-3333-4444-555555555555/.system_generated/logs");
        fs::create_dir_all(&logs).unwrap();
        let file = logs.join("transcript.jsonl");
        let mut raw = Vec::new();
        raw.extend_from_slice(br#"{"type":"USER_INPUT","source":"USER_EXPLICIT","step_index":0,"created_at":"2026-11-25T10:00:00Z","content":"implement the chart"}"#);
        raw.push(b'\n');
        // Invalid UTF-8 line must be skipped without stopping the rest of the transcript.
        raw.extend_from_slice(b"\xff\xfe bad utf8 line\n");
        raw.extend_from_slice(br#"{"type":"USER_INPUT","source":"SYSTEM","step_index":1,"created_at":"2026-11-25T10:00:05Z","content":"system notice"}"#);
        raw.push(b'\n');
        raw.extend_from_slice(br#"{"type":"PLANNER_RESPONSE","step_index":2,"created_at":"2026-11-25T10:01:00Z","model":"gemini-4-pro","status":"DONE","input_tokens":800,"output_tokens":300,"cache_read_tokens":2000,"tool_calls":[{"name":"edit_file","args":{"Path":"\"/Users/x/code/aurora/src/chart.ts\""}},{"name":"run_command","args":{"CommandLine":"\"git commit -m chart\""}},{"name":"mcp_t3-code_pull_request_create","args":{}},{"name":"run_command","status":"cancelled","args":{"CommandLine":"cargo test"}}]}"#);
        raw.push(b'\n');
        raw.extend_from_slice(br#"{"type":"PLANNER_RESPONSE","step_index":3,"created_at":"2026-11-25T10:02:00Z","model":"gemini-4-pro","status":"DONE","tool_calls":[]}"#);
        raw.push(b'\n');
        fs::write(&file, raw).unwrap();

        let paths = discover(&home, None);
        assert_eq!(paths.len(), 1);
        let res = read(&paths, 0, i64::MAX);
        assert_eq!(res.files, 1);
        assert_eq!(res.skipped_records, 1, "invalid UTF-8 line must increment skipped_records");
        assert_eq!(res.sessions.len(), 1);
        let s = &res.sessions[0];
        assert_eq!(s.id, "11111111-2222-3333-4444-555555555555");
        assert_eq!(s.msgs.len(), 1);
        assert!(!s.msgs[0].quoted, "USER_EXPLICIT must not disable authorship rules");
        assert_eq!(s.tool_calls, 4);
        assert_eq!(s.commits, 1);
        assert_eq!(s.pull_requests, 1);
        assert_eq!(s.test_runs, 0, "cancelled tool call must not count as test run");
        assert!(s.files.contains("/Users/x/code/aurora/src/chart.ts"));
        assert_eq!(s.models, vec!["gemini-4-pro"]);

        // Harness instructions wrapped in <USER_REQUEST> must still be caught as agent-started,
        // while human prompts wrapped in <USER_REQUEST> + <t3_code_instructions> + <ADDITIONAL_METADATA>
        // must stay person-started (even without a T3 DB!).
        let logs2 = home.join(".gemini/antigravity/brain/22222222-2222-3333-4444-555555555555/.system_generated/logs");
        fs::create_dir_all(&logs2).unwrap();
        fs::write(
            logs2.join("transcript.jsonl"),
            r#"{"type":"USER_INPUT","source":"USER_EXPLICIT","step_index":0,"created_at":"2026-11-25T11:00:00Z","content":"<USER_REQUEST>\n<openbot-developer-instructions>\nRun nightly routine.\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nlocal time\n</ADDITIONAL_METADATA>"}"#,
        ).unwrap();
        let logs_human = home.join(".gemini/antigravity/brain/44444444-2222-3333-4444-555555555555/.system_generated/logs");
        fs::create_dir_all(&logs_human).unwrap();
        let t3_bloat = "instruction ".repeat(500);
        let human_line = serde_json::json!({
            "type": "USER_INPUT",
            "source": "USER_EXPLICIT",
            "step_index": 0,
            "created_at": "2026-11-25T11:30:00Z",
            "content": format!("<USER_REQUEST>\n<t3_code_instructions>\n{t3_bloat}\n</t3_code_instructions>\nfix the sidebar\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\ntime\n</ADDITIONAL_METADATA>"),
        });
        fs::write(logs_human.join("transcript.jsonl"), human_line.to_string()).unwrap();

        let res2 = read(&discover(&home, None), 0, i64::MAX);
        let out = crate::authorship::decide(crate::authorship::Input {
            sessions: &res2.sessions,
            history: vec![],
            app: None,
        });
        let idx_bot = res2.sessions.iter().position(|x| x.id == "22222222-2222-3333-4444-555555555555").unwrap();
        assert_eq!(out.decisions[idx_bot].start, crate::authorship::Start::Agent);
        let idx_hum = res2.sessions.iter().position(|x| x.id == "44444444-2222-3333-4444-555555555555").unwrap();
        assert_eq!(out.decisions[idx_hum].start, crate::authorship::Start::Person, "T3-wrapped human Antigravity prompt must stay person-started");
        assert!(res2.sessions[idx_hum].first.words <= 5, "XML wrappers must be stripped before word count");

        // running tool inside DONE planner does not count as shipped,
        // and an oversized >4 MiB line is counted in skipped_records while later lines still parse.
        let logs3 = home.join(".gemini/antigravity/brain/33333333-2222-3333-4444-555555555555/.system_generated/logs");
        fs::create_dir_all(&logs3).unwrap();
        let mut r2_raw = Vec::new();
        r2_raw.extend_from_slice(br#"{"type":"USER_INPUT","source":"USER_EXPLICIT","step_index":0,"created_at":"2026-11-25T12:00:00Z","content":"first prompt"}"#);
        r2_raw.push(b'\n');
        r2_raw.extend_from_slice(format!("{{\"type\":\"USER_INPUT\",\"source\":\"USER_EXPLICIT\",\"step_index\":1,\"created_at\":\"2026-11-25T12:01:00Z\",\"content\":\"{}\"}}", "x".repeat(4_300_000)).as_bytes());
        r2_raw.push(b'\n');
        r2_raw.extend_from_slice(br#"{"type":"USER_INPUT","source":"USER_EXPLICIT","step_index":2,"created_at":"2026-11-25T12:02:00Z","content":"third prompt"}"#);
        r2_raw.push(b'\n');
        r2_raw.extend_from_slice(br#"{"type":"PLANNER_RESPONSE","step_index":3,"created_at":"2026-11-25T12:03:00Z","model":"gemini-4-pro","status":"DONE","tool_calls":[{"name":"run_command","status":"running","args":{"CommandLine":"cargo test"}},{"name":"edit_file","status":"running","args":{"Path":"/Users/x/code/a.rs"}}]}"#);
        r2_raw.push(b'\n');
        fs::write(logs3.join("transcript.jsonl"), r2_raw).unwrap();
        let res3 = read(&[logs3.join("transcript.jsonl")], 0, i64::MAX);
        assert_eq!(res3.skipped_records, 1, "oversized Antigravity line must increment skipped_records");
        assert_eq!(res3.sessions[0].msgs.len(), 2, "prompts before and after oversized line must survive");
        assert_eq!(res3.sessions[0].test_runs, 0, "running tool inside DONE planner must not count as test run");
        assert_eq!(res3.sessions[0].files.len(), 0, "running edit inside DONE planner must not count");
        let _ = fs::remove_dir_all(&home);
    }
}
