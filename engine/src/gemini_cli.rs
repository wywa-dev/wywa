//! Adapter for Gemini CLI chat sessions (`~/.gemini/tmp/*/chats/session-*.json`).

use crate::event::{hash, Event, Sink, SourceId, Tokens};
use crate::session::{SessionAcc, SessionSummary};
use crate::time::{parse_ts, Ms};
use rayon::prelude::*;
use serde::Deserialize;
use std::fs::{self, File};
use std::io::BufReader;
use std::path::{Path, PathBuf};

const MAX_SESSION_FILE_BYTES: u64 = 64 * 1024 * 1024;

pub struct ReadResult {
    pub sessions: Vec<SessionSummary>,
    pub bytes: u64,
    pub files: u64,
    pub skipped_records: u64,
}

#[derive(Deserialize)]
struct GeminiSession {
    #[serde(rename = "sessionId", default)]
    session_id: Option<String>,
    #[serde(default)]
    messages: Vec<GeminiMessage>,
}

#[derive(Deserialize)]
struct GeminiMessage {
    #[serde(default)]
    id: Option<String>,
    #[serde(rename = "type", default)]
    kind: Option<String>,
    #[serde(default)]
    timestamp: Option<String>,
    #[serde(default)]
    content: Option<GeminiContent>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    tokens: Option<GeminiTokens>,
    #[serde(rename = "toolCalls", default)]
    tool_calls: Vec<GeminiToolCall>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum GeminiContent {
    Text(String),
    Parts(Vec<GeminiPart>),
    Other(serde::de::IgnoredAny),
}

#[derive(Deserialize)]
struct GeminiPart {
    #[serde(default)]
    text: Option<String>,
}

#[derive(Deserialize, Default)]
struct GeminiTokens {
    #[serde(default)]
    input: u64,
    #[serde(default)]
    output: u64,
    #[serde(default)]
    cached: u64,
    #[serde(default)]
    thoughts: u64,
}

#[derive(Deserialize)]
struct GeminiToolCall {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    args: Option<GeminiToolArgs>,
}

#[derive(Deserialize, Default)]
struct GeminiToolArgs {
    #[serde(default)]
    command: Option<String>,
    #[serde(default)]
    file_path: Option<String>,
    #[serde(default)]
    path: Option<String>,
}

fn walk(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > 4 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else { continue };
        if ft.is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if ft.is_file() && name.starts_with("session-") && name.ends_with(".json") {
            out.push(entry.path());
        } else if ft.is_dir() {
            walk(&entry.path(), depth + 1, out);
        }
    }
}

pub fn discover(home: &Path) -> Vec<PathBuf> {
    let root = home.join(".gemini/tmp");
    if !root.is_dir() {
        return Vec::new();
    }
    let mut files = Vec::new();
    walk(&root, 0, &mut files);
    files.sort();
    files
}

fn tool_ran(status: Option<&str>) -> bool {
    matches!(
        status.map(|s| s.to_ascii_lowercase()).as_deref(),
        Some("success" | "completed" | "succeeded" | "ok")
    )
}

fn read_one(path: &Path, from: Ms, to: Ms, export_meta: bool) -> (Option<SessionSummary>, u64, u64) {
    let Ok(meta) = fs::metadata(path) else { return (None, 0, 0) };
    let bytes = meta.len();
    if bytes > MAX_SESSION_FILE_BYTES {
        return (None, bytes, 1);
    }
    let Ok(file) = File::open(path) else { return (None, 0, 0) };
    let Ok(o) = serde_json::from_reader::<_, GeminiSession>(BufReader::new(file)) else {
        return (None, bytes, 0);
    };
    let (sid, from_filename) = match o.session_id.as_deref().filter(|s| !s.is_empty()) {
        Some(s) => (s.to_ascii_lowercase(), false),
        None => {
            let stem = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("gemini")
                .to_ascii_lowercase();
            let non_canon = !crate::session::is_canonical_id(&stem);
            (stem, non_canon)
        }
    };
    let mut acc = SessionAcc::new(SourceId::GeminiCli, sid.clone(), from, to);
    if export_meta {
        acc.enable_export_meta();
    }
    if from_filename {
        acc.mark_id_from_filename();
    }
    acc.emit(Event::Session { id: Some(&sid), parent: None, cwd: None, origin: None });
    for m in o.messages {
        let Some(ts) = m.timestamp.as_deref().and_then(|s| parse_ts(s.as_bytes())) else {
            continue;
        };
        if ts < from || ts > to {
            continue;
        }
        let mid = m.id.as_deref().unwrap_or("");
        match m.kind.as_deref() {
            Some("user") => {
                let txt = match m.content {
                    Some(GeminiContent::Text(s)) => s,
                    Some(GeminiContent::Parts(parts)) => parts
                        .into_iter()
                        .filter_map(|p| p.text)
                        .collect::<Vec<_>>()
                        .join("\n"),
                    _ => String::new(),
                };
                let key = hash(format!("gem:{sid}:{mid}:{ts}").as_bytes());
                acc.emit(Event::Prompt { ts, key, text: &txt, quoted: false });
            }
            Some("gemini") => {
                if let Some(model) = m.model.as_deref().filter(|s| !s.is_empty()) {
                    let tok = m.tokens.unwrap_or_default();
                    let tokens = Tokens {
                        input: tok.input,
                        output: tok.output,
                        cache_read: tok.cached,
                        cache_write: 0,
                        reasoning: tok.thoughts.min(tok.output),
                    };
                    acc.emit(Event::Model { name: model });
                    acc.emit(Event::Response {
                        ts,
                        key: Some(hash(format!("gemm:{sid}:{mid}:{ts}").as_bytes())),
                        model,
                        tokens,
                    });
                }
                for tc in m.tool_calls {
                    let tname = tc.name.as_deref().unwrap_or("unknown");
                    acc.emit(Event::ToolCall { ts, name: tname, done: true });
                    if !tool_ran(tc.status.as_deref()) {
                        continue;
                    }
                    if let Some(args) = tc.args {
                        if tname == "run_shell_command" {
                            if let Some(cmd) = args.command.as_deref() {
                                acc.emit(Event::Shell { ts, command: cmd });
                            }
                        } else if matches!(tname, "write_file" | "replace" | "edit_file") {
                            if let Some(fp) = args
                                .file_path
                                .as_deref()
                                .or(args.path.as_deref())
                                .filter(|p| !p.is_empty())
                            {
                                acc.emit(Event::FileEdit { ts, path: fp });
                            }
                        }
                    }
                }
                acc.emit(Event::TurnEnd { ts });
            }
            _ => {}
        }
    }
    (acc.finish(bytes), bytes, 0)
}

#[cfg(test)]
pub fn read(paths: &[PathBuf], from: Ms, to: Ms) -> ReadResult {
    read_with_options(paths, from, to, false)
}

pub fn read_with_options(paths: &[PathBuf], from: Ms, to: Ms, export_meta: bool) -> ReadResult {
    // Cap concurrent file parsing so large JSON files do not spike RSS across all cores.
    let items: Vec<(Option<SessionSummary>, u64, u64)> = paths
        .chunks(4)
        .flat_map(|chunk| chunk.par_iter().map(|p| read_one(p, from, to, export_meta)).collect::<Vec<_>>())
        .collect();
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
    fn discovers_and_reads_synthetic_gemini_cli_sessions() {
        let home = std::env::temp_dir().join(format!("wrapped-gemini-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        let chats = home.join(".gemini/tmp/proj-hash/chats");
        fs::create_dir_all(&chats).unwrap();
        let file = chats.join("session-2026-02-24-abc.json");
        fs::write(
            &file,
            r#"{
                "sessionId": "gem-ses-1",
                "messages": [
                    {"id":"u1","type":"user","timestamp":"2026-02-24T10:00:00Z","content":[{"text":"check tests"}]},
                    {"id":"g1","type":"gemini","timestamp":"2026-02-24T10:01:00Z","model":"gemini-3-pro","tokens":{"input":400,"output":150,"cached":100},"toolCalls":[
                        {"name":"run_shell_command","status":"success","args":{"command":"cargo test"}},
                        {"name":"write_file","status":"success","args":{"file_path":"/Users/x/code/aurora/a.rs"}},
                        {"name":"run_shell_command","status":"cancelled","args":{"command":"cargo test"}},
                        {"name":"write_file","status":"cancelled","args":{"file_path":"/Users/x/code/aurora/cancelled.rs"}}
                    ]}
                ]
            }"#,
        ).unwrap();

        let paths = discover(&home);
        assert_eq!(paths.len(), 1);
        let res = read(&paths, 0, i64::MAX);
        assert_eq!(res.files, 1);
        assert_eq!(res.sessions.len(), 1);
        let s = &res.sessions[0];
        assert_eq!(s.id, "gem-ses-1");
        assert_eq!(s.msgs.len(), 1);
        assert_eq!(s.tool_calls, 4);
        assert_eq!(s.test_runs, 1, "cancelled shell call must not count as test run");
        assert_eq!(s.files.len(), 1, "cancelled write_file must not count as edited file");
        assert_eq!(s.models, vec!["gemini-3-pro"]);
        assert_eq!(res.skipped_records, 0);

        // Status-less tool call must not count as executed.
        let file2 = chats.join("session-2026-02-25-def.json");
        fs::write(
            &file2,
            r#"{
                "sessionId": "gem-ses-2",
                "messages": [
                    {"id":"u1","type":"user","timestamp":"2026-02-25T10:00:00Z","content":"run"},
                    {"id":"g1","type":"gemini","timestamp":"2026-02-25T10:01:00Z","model":"gemini-3-pro","toolCalls":[
                        {"name":"run_shell_command","args":{"command":"cargo test"}}
                    ]}
                ]
            }"#,
        ).unwrap();
        let res2 = read(&[file2], 0, i64::MAX);
        assert_eq!(res2.sessions[0].test_runs, 0, "status-less Gemini tool call must not count");

        // Oversized >64 MiB file must be skipped and counted in skipped_records.
        let big = chats.join("session-2026-02-26-big.json");
        let f = File::create(&big).unwrap();
        f.set_len(MAX_SESSION_FILE_BYTES + 1).unwrap();
        drop(f);
        let res3 = read(&[big], 0, i64::MAX);
        assert_eq!(res3.skipped_records, 1, "oversized Gemini file must increment skipped_records");
        assert!(res3.sessions.is_empty());
        let _ = fs::remove_dir_all(&home);
    }
}
