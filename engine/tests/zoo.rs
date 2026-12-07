use chrono::{DateTime, TimeDelta, Utc};
use serde::{ser::SerializeMap, Serialize};
use serde_json::{json, Value};
use std::fs::{self, File};
use std::io::{BufWriter, Write};
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

const START: &str = "2026-03-02T10:00:00Z";
const NEXT: &str = "2026-03-02T10:04:00Z";
const ID: &str = "11111111-1111-4111-8111-111111111111";
const CODEX_ID: &str = "22222222-2222-4222-8222-222222222222";

#[derive(Serialize)]
struct CodexRecord<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    timestamp: Option<&'a str>,
    #[serde(rename = "type")]
    kind: &'a str,
    payload: CodexPayload,
}

struct CodexPayload(Value);

impl Serialize for CodexPayload {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let fields = self.0.as_object().unwrap();
        let mut map = serializer.serialize_map(Some(fields.len()))?;
        if let Some(kind) = fields.get("type") {
            map.serialize_entry("type", kind)?;
        }
        for (key, value) in fields {
            if key != "type" {
                map.serialize_entry(key, value)?;
            }
        }
        map.end()
    }
}

struct Zoo {
    root: PathBuf,
    home: PathBuf,
    canary: String,
    zone: &'static str,
    from: String,
    to: String,
    seconds: u64,
    measure: bool,
}

impl Zoo {
    fn new(case: &str) -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let canary = format!("ZOO-CANARY-{case}");
        let root = std::env::temp_dir().join(format!("wrapped-zoo-{}-{n}-{canary}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir(&root).unwrap();
        let home = root.join("home");
        fs::create_dir(&home).unwrap();
        Self {
            root,
            home,
            canary,
            zone: "UTC",
            from: "2026-03-01".into(),
            to: "2026-03-07".into(),
            seconds: 10,
            measure: false,
        }
    }

    fn cwd(&self, project: &str) -> String {
        // The recap may carry the project basename. The canary marks the private path.
        format!("/Users/test/{}/{project}", self.canary)
    }

    fn prompt(&self, n: usize) -> String {
        format!("Please check sample {n}, {}", self.canary)
    }

    fn history(&self, n: usize) -> Vec<u8> {
        let entries = (0..n).map(|i| {
            json!({
                "display": self.prompt(i),
                "project": self.cwd("fern"),
                "sessionId": format!("history-{i}"),
                "timestamp": ms(START) + i as i64 * 1000,
                "pastedContents": {"1": {"type": "text", "content": self.canary}}
            })
        });
        jsonl(entries)
    }

    fn claude(&self, id: &str, t: &str, n: usize) -> Value {
        let mut line = json!({
            "type": "user", "uuid": format!("{id}-{n}"), "cwd": self.cwd("fern"),
            "sessionId": id, "message": {"role": "user", "content": self.prompt(n)}
        });
        if !t.is_empty() {
            line["timestamp"] = json!(t);
        }
        line
    }

    fn assistant(&self, t: &str, n: usize) -> Value {
        json!({
            "type": "assistant", "timestamp": t, "cwd": self.cwd("fern"),
            "message": {"id": format!("response-{n}"), "model": "claude-sonnet-4-6",
                "usage": {"input_tokens": 3, "output_tokens": 2},
                "content": [{"type": "text", "text": self.canary}]}
        })
    }

    fn shell(&self, t: &str, n: usize) -> Value {
        let mut line = self.assistant(t, n);
        line["message"]["content"] = json!([{
            "type": "tool_use", "id": format!("tool-{n}"), "name": "Bash",
            "input": {"command": format!("cd {} && git commit -m '{}'", self.cwd("fern"), self.canary)},
        }]);
        line
    }

    fn tool_ok(&self, t: &str, ids: &[&str]) -> Value {
        json!({
            "type": "user", "timestamp": t, "cwd": self.cwd("fern"), "sessionId": ID,
            "message": {"role": "user", "content": ids.iter().map(|id| json!({"type": "tool_result", "tool_use_id": id, "content": "ok", "is_error": false})).collect::<Vec<_>>()}
        })
    }

    fn meta<'a>(&self, t: &'a str) -> CodexRecord<'a> {
        self.codex(t, "session_meta", json!({"id": CODEX_ID, "cwd": self.cwd("moss"), "source": "cli"}))
    }

    fn codex<'a>(&self, t: &'a str, kind: &'a str, data: Value) -> CodexRecord<'a> {
        CodexRecord { timestamp: (!t.is_empty()).then_some(t), kind, payload: CodexPayload(data) }
    }

    fn codex_prompt<'a>(&self, t: &'a str, n: usize) -> CodexRecord<'a> {
        self.codex(t, "event_msg", json!({"type": "user_message", "message": self.prompt(n)}))
    }

    fn write(&self, path: &str, data: impl AsRef<[u8]>) -> PathBuf {
        let path = self.home.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, data).unwrap();
        path
    }

    fn write_claude(&self, lines: impl IntoIterator<Item = Value>) -> PathBuf {
        self.write(&format!(".claude/projects/{}/{ID}.jsonl", self.canary), jsonl(lines))
    }

    fn write_history(&self, bytes: impl AsRef<[u8]>) {
        self.write(".claude/history.jsonl", bytes);
    }

    fn rollout(&self, folder: &str, extension: &str, data: impl AsRef<[u8]>) {
        self.write(&format!(".codex/{folder}/rollout-2026-03-02T10-00-00-{CODEX_ID}.{extension}"), data);
    }

    fn database(&self) -> PathBuf {
        self.write(".t3/userdata/statev2.sqlite", [])
    }

    fn scan(&self, name: &str) -> (String, String) {
        self.scan_with_details(name, false)
    }

    fn scan_with_details(&self, name: &str, details: bool) -> (String, String) {
        let out = self.root.join(format!("{name}.json"));
        let err = self.root.join(format!("{name}.stderr"));
        let binary = env!("CARGO_BIN_EXE_wrapped");
        let mut cmd = if self.measure && cfg!(target_os = "macos") {
            let mut time = Command::new("/usr/bin/time");
            time.args(["-l", binary]);
            time
        } else {
            Command::new(binary)
        };
        cmd.env("HOME", &self.home)
            .env("WYWO_TEST_HOME", &self.home)
            .env("USERPROFILE", &self.home)
            .env("TZ", self.zone)
            .env_remove("CLAUDE_CONFIG_DIR")
            .env_remove("CODEX_HOME")
            .env_remove("T3CODE_HOME");
        cmd.args(["scan", "--only-dirs", "--from", &self.from, "--to", &self.to]);
        if !details {
            cmd.arg("--quiet");
        }
        for (flag, path) in [
            ("--claude-dir", ".claude"), ("--claude-dir", ".claude-other"),
            ("--codex-dir", ".codex"), ("--codex-dir", ".codex-other"),
            ("--t3-db", ".t3/userdata/statev2.sqlite"),
        ] {
            let path = self.home.join(path);
            if path.exists() {
                cmd.arg(flag).arg(path);
            }
        }
        cmd.arg("--out")
            .arg(&out)
            .stdout(Stdio::null())
            .stderr(File::create(&err).unwrap());

        #[cfg(unix)]
        cmd.process_group(0);
        let start = Instant::now();
        let timeout = Duration::from_secs(self.seconds);
        let mut child = cmd.spawn().unwrap();
        let status = loop {
            if let Some(status) = child.try_wait().unwrap() {
                break status;
            }
            if start.elapsed() >= timeout {
                #[cfg(unix)]
                if self.measure {
                    let _ = Command::new("/bin/kill").args(["-KILL", "--", &format!("-{}", child.id())]).status();
                }
                let _ = child.kill();
                let _ = child.wait();
                panic!("{} exceeded {:?}", self.canary, timeout);
            }
            std::thread::sleep(Duration::from_millis(5));
        };
        let wall = start.elapsed();
        assert!(wall < timeout, "{} took {wall:?}", self.canary);
        let stderr = fs::read_to_string(err).unwrap();
        assert_eq!(status.code(), Some(0), "{}: {stderr}", self.canary);
        assert!(!stderr.contains(&self.canary), "stderr exposed a private string");

        let mut engine_stderr = String::new();
        if self.measure && cfg!(target_os = "macos") {
            let mut peak = None;
            for line in stderr.lines() {
                if let Some((value, _)) = line.trim().split_once("  maximum resident set size") {
                    peak = Some(value.trim().parse::<u64>().unwrap());
                } else if !line.trim_start().starts_with(|c: char| c.is_ascii_digit()) {
                    engine_stderr.push_str(line);
                    engine_stderr.push('\n');
                }
            }
            let peak = peak.expect("macOS time -l peak RSS");
            assert!(peak < 1_000_000_000, "peak RSS {peak} bytes");
            eprintln!("{} {name}: wall {:.3} s, peak RSS {peak} bytes", self.canary, wall.as_secs_f64());
        } else {
            engine_stderr = stderr;
        }
        (fs::read_to_string(out).unwrap(), engine_stderr)
    }

    fn check(&self, counts: &[(&str, u64)], warnings: &[&str]) -> Value {
        let (a, a_err) = self.scan("first");
        let (b, b_err) = self.scan("second");
        assert_eq!(a_err, b_err);
        for text in [&a, &b] {
            assert!(!text.contains(&self.canary), "{} leaked into recap", self.canary);
            assert!(!text.contains("/Users/test/"), "recap exposed an absolute path");
        }
        assert!(stable_bytes(&a) == stable_bytes(&b), "{} wrote different recaps", self.canary);
        let recap: Value = serde_json::from_str(&a).unwrap();
        check_numbers(&recap);
        let second: Value = serde_json::from_str(&b).unwrap();
        assert!(second["generatedAt"].is_string());
        assert!(second["engine"]["scanMs"].is_u64());
        let checker = Path::new(env!("CARGO_MANIFEST_DIR")).join("scripts/check-schema.ts");
        let check = Command::new("bun").arg(checker).arg(self.root.join("first.json")).output().unwrap();
        assert!(check.status.success(), "schema check failed: {}", String::from_utf8_lossy(&check.stderr));
        let found: Vec<_> = a_err.lines().collect();
        assert_eq!(found.len(), warnings.len(), "unexpected stderr: {a_err:?}");
        for (line, expected) in found.iter().zip(warnings) {
            assert!(line.contains(expected), "{line:?} should contain {expected:?}");
        }
        for &(pointer, n) in counts {
            assert_eq!(recap.pointer(pointer), Some(&json!(n)), "{pointer}");
        }
        recap
    }

    fn prompts(&self, prompts: u64, sessions: u64) -> Value {
        self.check(&[("/totals/prompts", prompts), ("/totals/sessions", sessions)], &[])
    }

    fn orphan_prompts(&self, n: u64) {
        self.check(
            &[
                ("/totals/prompts", n),
                ("/totals/sessions", 0),
                ("/coverage/promptsWithoutSession", n),
                ("/agentWork/minutes", 0),
            ],
            &[],
        );
    }
}

impl Drop for Zoo {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.root).unwrap();
    }
}

fn stable_bytes(text: &str) -> Vec<&str> {
    text.split_inclusive('\n')
        .filter(|line| !line.starts_with("  \"generatedAt\":") && !line.starts_with("    \"scanMs\":"))
        .collect()
}

fn check_numbers(value: &Value) {
    match value {
        Value::Null => panic!("recap contains null"),
        Value::Number(n) => assert!(n.as_f64().is_some_and(|v| v.is_finite() && v >= 0.0), "invalid number {n}"),
        Value::String(s) => assert!(!matches!(s.as_str(), "NaN" | "Infinity" | "-Infinity"), "invalid number {s}"),
        Value::Array(a) => a.iter().for_each(check_numbers),
        Value::Object(o) => {
            for (name, value) in o {
                if name == "longestRunStartedAt" && value.is_null() {
                    assert_eq!(o.get("longestRunMinutes"), Some(&json!(0)));
                } else {
                    check_numbers(value);
                }
            }
        }
        Value::Bool(_) => {}
    }
}

fn jsonl(lines: impl IntoIterator<Item = impl Serialize>) -> Vec<u8> {
    let mut bytes = Vec::new();
    for line in lines {
        serde_json::to_writer(&mut bytes, &line).unwrap();
        bytes.push(b'\n');
    }
    bytes
}

fn ms(ts: &str) -> i64 {
    DateTime::parse_from_rfc3339(ts).unwrap().timestamp_millis()
}

fn iso(ms: i64) -> String {
    DateTime::from_timestamp_millis(ms).unwrap().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

#[test]
fn missing_homes() {
    Zoo::new("01").check(&[("/totals/prompts", 0), ("/totals/sessions", 0), ("/engine/homesFound", 0)], &[]);
}

#[test]
fn empty_claude_home() {
    let z = Zoo::new("02");
    fs::create_dir_all(z.home.join(".claude")).unwrap();
    z.prompts(0, 0);
}

#[test]
fn empty_codex_sessions() {
    let z = Zoo::new("03");
    fs::create_dir_all(z.home.join(".codex/sessions")).unwrap();
    z.prompts(0, 0);
}

#[test]
fn empty_history() {
    let z = Zoo::new("06");
    z.write_history([]);
    z.orphan_prompts(0);
}

#[test]
fn one_history_line() {
    let z = Zoo::new("07");
    z.write_history(z.history(1));
    z.orphan_prompts(1);
}

#[test]
fn malformed_history_line() {
    let z = Zoo::new("08");
    let mut history = z.history(100);
    let halfway = history.iter().enumerate().filter(|&(_, b)| *b == b'\n').nth(49).unwrap().0 + 1;
    history.splice(halfway..halfway, format!("{{bad {}\n", z.canary).bytes());
    z.write_history(history);
    z.orphan_prompts(100);
}

#[test]
fn long_history_line() {
    let z = Zoo::new("09");
    let mut line: Value = serde_json::from_slice(&z.history(1)).unwrap();
    line["pastedContents"]["1"]["content"] = json!(format!("{}{}", z.canary, "x".repeat(11 * 1024 * 1024)));
    z.write_history(jsonl([line]));
    z.orphan_prompts(1);
}

#[test]
fn invalid_utf8_in_history() {
    let z = Zoo::new("10");
    let mut history = format!("{{\"display\":\"{}", z.canary).into_bytes();
    history.extend_from_slice(b"\xff\",\"sessionId\":\"bad\",\"timestamp\":");
    history.extend_from_slice(ms(START).to_string().as_bytes());
    history.extend_from_slice(b"}\n");
    history.extend(z.history(1));
    z.write_history(history);
    z.orphan_prompts(1);
}

#[test]
fn history_bom() {
    let z = Zoo::new("11");
    let mut history = b"\xef\xbb\xbf".to_vec();
    history.extend(z.history(1));
    z.write_history(history);
    z.orphan_prompts(1);
}

#[test]
fn history_crlf() {
    let z = Zoo::new("12");
    let history = String::from_utf8(z.history(2)).unwrap().replace('\n', "\r\n");
    z.write_history(history);
    z.orphan_prompts(2);
}

#[test]
fn history_partial_tail() {
    let z = Zoo::new("13");
    let mut history = z.history(1);
    history.extend(format!("{{\"display\":\"{}", z.canary).bytes());
    z.write_history(history);
    z.orphan_prompts(1);
}

#[test]
fn truncated_transcripts() {
    let z = Zoo::new("14");
    let mut claude = jsonl([z.claude(ID, START, 1)]);
    write!(
        claude,
        r#"{{"type":"user","timestamp":"{NEXT}","message":{{"content":[{{"type":"tool_result","content":"{}"#,
        z.canary
    )
    .unwrap();
    z.write(".claude/projects/fern/session.jsonl", claude);
    let mut codex = jsonl([z.meta(START), z.codex_prompt(START, 2)]);
    write!(codex, r#"{{"timestamp":"{NEXT}","type":"response_item","payload":{{"type":"function_call","name":"exec_command","arguments":"{}"#, z.canary).unwrap();
    z.rollout("sessions", "jsonl", codex);
    z.check(
        &[("/totals/prompts", 2), ("/totals/sessions", 2), ("/totals/toolCalls", 0), ("/agentWork/minutes", 0)],
        &[],
    );
}

#[test]
fn unknown_transcript_types_and_fields() {
    let z = Zoo::new("15");
    let mut prompt = z.claude(ID, START, 1);
    prompt["newField"] = json!({"text": z.canary});
    z.write_claude([prompt, json!({"type": "new_type", "timestamp": NEXT, "text": z.canary})]);
    z.rollout(
        "sessions",
        "jsonl",
        jsonl([z.meta(START), z.codex_prompt(START, 2), z.codex(NEXT, "new_type", json!({"text": z.canary}))]),
    );
    z.prompts(2, 2);
}

#[test]
fn undated_records() {
    let z = Zoo::new("16");
    z.write_claude([z.claude(ID, "", 1), z.claude(ID, START, 2), z.claude(ID, "", 3)]);
    z.rollout("sessions", "jsonl", jsonl([z.meta(START), z.codex_prompt(START, 4), z.codex_prompt("", 5)]));
    z.prompts(2, 2);
}

#[test]
fn out_of_order_timestamps() {
    let z = Zoo::new("17");
    z.write_claude([z.assistant(NEXT, 1), z.claude(ID, START, 2)]);
    z.rollout("sessions", "jsonl", jsonl([z.meta(START), z.codex_prompt(NEXT, 3), z.codex_prompt(START, 4)]));
    z.check(
        &[("/totals/prompts", 3), ("/totals/sessions", 2), ("/agentWork/minutes", 5), ("/agentWork/minutesSummed", 10)],
        &[],
    );
}

#[test]
fn future_records_are_skipped() {
    let mut z = Zoo::new("18");
    let future = Utc::now().max(DateTime::from_timestamp_millis(ms(START)).unwrap()) + TimeDelta::days(3);
    let ts = iso(future.timestamp_millis());
    z.to = future.format("%Y-%m-%d").to_string();
    z.write_claude([z.claude(ID, &ts, 1), z.claude(ID, START, 2), z.shell(&ts, 3)]);
    z.rollout("sessions", "jsonl", jsonl([z.meta(START), z.codex_prompt(START, 4), z.codex_prompt(&ts, 5)]));
    z.check(
        &[
            ("/totals/prompts", 2),
            ("/totals/sessions", 2),
            ("/totals/tokens/input", 0),
            ("/shipping/commitsByAgents", 0),
        ],
        &["3 future records"],
    );
}

#[test]
fn mixed_timestamp_offsets() {
    let z = Zoo::new("19");
    z.write_claude([
        z.claude(ID, START, 1),
        z.claude(ID, "2026-03-02T15:32:00+05:30", 2),
        z.claude(ID, "2026-03-02T02:04:00-08:00", 3),
    ]);
    z.rollout(
        "sessions",
        "jsonl",
        jsonl([
            z.meta(START),
            z.codex_prompt("2026-03-02T15:31:00+05:30", 4),
            z.codex_prompt("2026-03-02T02:03:00-08:00", 5),
            z.codex_prompt(NEXT, 6),
        ]),
    );
    let r = z.check(
        &[
            ("/totals/prompts", 6),
            ("/totals/sessions", 2),
            ("/rhythm/promptsByWeekdayHour/0/10", 6),
            ("/agentWork/minutes", 5),
        ],
        &[],
    );
    assert_eq!(r["rhythm"]["firstPrompt"]["at"], "2026-03-02T10:00:00+00:00");
}

#[cfg(unix)]
#[test]
fn crosses_midnight_and_fall_back() {
    let mut z = Zoo::new("20");
    z.zone = "America/New_York";
    z.from = "2026-10-31".into();
    z.to = "2026-11-01".into();
    let start = ms("2026-11-01T03:58:00Z");
    let mut lines = vec![z.claude(ID, &iso(start), 1)];
    lines.extend((1..=46).map(|i| z.assistant(&iso(start + i as i64 * 240_000), i)));
    lines.push(z.claude(ID, "2026-11-01T01:10:00-04:00", 2));
    lines.push(z.claude(ID, "2026-11-01T01:10:00-05:00", 3));
    z.write_claude(lines);
    let r = z.check(
        &[
            ("/totals/prompts", 3),
            ("/rhythm/promptsByDay/0/prompts", 1),
            ("/rhythm/promptsByDay/1/prompts", 2),
            ("/rhythm/promptsByWeekdayHour/5/23", 1),
            ("/rhythm/promptsByWeekdayHour/6/1", 2),
            ("/agentWork/minutes", 185),
            ("/agentWork/minutesAlone", 170),
            ("/agentWork/minutesAloneOvernight", 170),
            ("/agentWork/byDay/0/minutes", 2),
            ("/agentWork/byDay/1/minutes", 183),
            ("/agentWork/aloneByWeekdayHour/6/0", 57),
            ("/agentWork/aloneByWeekdayHour/6/1", 110),
            ("/agentWork/aloneByWeekdayHour/6/2", 3),
        ],
        &[],
    );
    assert_eq!(r["fleet"]["peakDay"]["date"], "2026-10-31");
}

#[test]
fn longest_run_excludes_alone_minutes_from_other_runs() {
    let z = Zoo::new("longest-run-presence");
    z.write_claude([
        z.claude(ID, START, 1),
        z.assistant("2026-03-02T10:01:00Z", 2),
        z.assistant(NEXT, 3),
        z.assistant("2026-03-02T10:08:00Z", 4),
        z.assistant("2026-03-02T10:12:00Z", 5),
    ]);
    let other = "33333333-3333-4333-8333-333333333333";
    z.write(&format!(".claude/projects/fern/{other}.jsonl"), jsonl([
        z.claude(other, NEXT, 6),
        z.claude(other, "2026-03-02T10:08:00Z", 7),
        z.claude(other, "2026-03-02T10:12:00Z", 8),
    ]));
    let later = "44444444-4444-4444-8444-444444444444";
    z.write(&format!(".claude/projects/fern/{later}.jsonl"), jsonl([
        z.claude(later, "2026-03-02T16:00:00Z", 9),
        z.assistant("2026-03-02T16:01:00Z", 10),
        z.assistant("2026-03-02T16:04:00Z", 11),
        z.assistant("2026-03-02T16:07:00Z", 12),
    ]));
    let recap = z.check(
        &[
            ("/totals/sessions", 3),
            ("/agentWork/minutesAlone", 3),
            ("/agentWork/longestRun/minutes", 12),
            ("/agentWork/longestRun/minutesAlone", 0),
        ],
        &[],
    );
    assert_eq!(recap["agentWork"]["longestRun"]["startedAt"], "2026-03-02T10:00:00+00:00");
}

#[cfg(unix)]
#[test]
fn longest_run_reports_both_clocks_across_offset_changes() {
    for (zone, started_at, ended_at, minutes) in [
        ("Europe/London", "2026-10-25T00:30:00+01:00", "2026-10-25T01:00:00+00:00", 90),
        ("Australia/Lord_Howe", "2026-10-04T01:45:00+10:30", "2026-10-04T02:45:00+11:00", 30),
    ] {
        let mut z = Zoo::new("run-offset-change");
        z.zone = zone;
        z.from = started_at[..10].into();
        z.to = z.from.clone();
        let start = ms(started_at);
        z.write_claude(
            std::iter::once(z.claude(ID, &iso(start), 0))
                .chain((1..=minutes as usize / 5).map(|i| z.assistant(&iso(start + i as i64 * 300_000), i))),
        );
        let recap = z.check(&[("/agentWork/longestRun/minutes", minutes)], &[]);
        let run = &recap["agentWork"]["longestRun"];
        assert_eq!(run["startedAt"], started_at);
        assert_eq!(run["endedAt"], ended_at);
    }
}

#[test]
fn a_retained_prompt_only_transcript_counts_for_its_source() {
    let z = Zoo::new("retained-prompt-only");
    z.write_claude([z.claude(ID, START, 1)]);
    let recap = z.check(
        &[("/totals/prompts", 1), ("/totals/sessions", 1), ("/agentWork/minutes", 0), ("/sources/0/sessions", 1)],
        &[],
    );
    assert_eq!(recap["sources"][0]["id"], "claude-code");
}

#[test]
fn the_longest_run_can_begin_with_agent_work_after_a_gap() {
    let z = Zoo::new("work-only-run");
    z.write_claude([
        z.claude(ID, START, 1),
        z.assistant("2026-03-02T10:01:00Z", 2),
        z.assistant("2026-03-02T12:00:00Z", 3),
        z.assistant("2026-03-02T12:04:00Z", 4),
        z.assistant("2026-03-02T12:08:00Z", 5),
    ]);
    let (json, details) = z.scan_with_details("work-only-run", true);
    let recap: Value = serde_json::from_str(&json).unwrap();
    let run = &recap["agentWork"]["longestRun"];
    assert_eq!(recap["totals"]["prompts"], 1);
    assert_eq!(run["startedAt"], "2026-03-02T12:00:00+00:00");
    assert_eq!(run["minutes"], 8);
    let line = details.lines().find(|line| line.starts_with("longest run:")).unwrap();
    assert!(!line.contains("started by"), "{line}");
}

#[test]
fn fifty_hour_session() {
    let z = Zoo::new("21");
    let lines = std::iter::once(z.claude(ID, START, 0))
        .chain((1..=600).map(|i| z.assistant(&iso(ms(START) + i as i64 * 300_000), i)));
    z.write_claude(lines);
    z.check(
        &[
            ("/totals/prompts", 1),
            ("/totals/sessions", 1),
            ("/agentWork/minutes", 3001),
            ("/agentWork/longestRun/minutes", 3000),
            ("/agentWork/longestRun/minutesAlone", 2995),
        ],
        &[],
    );
}

#[test]
fn empty_transcripts() {
    let z = Zoo::new("22");
    z.write_claude([]);
    z.rollout("sessions", "jsonl", []);
    z.check(&[("/totals/prompts", 0), ("/totals/sessions", 0), ("/engine/filesRead", 2)], &[]);
}

#[test]
fn copied_sessions_across_homes_count_once() {
    let z = Zoo::new("23");
    let claude = z.write_claude([z.claude(ID, START, 1), z.shell(NEXT, 1), z.tool_ok(NEXT, &["tool-1"])]);
    let copy = z.home.join(format!(".claude-other/projects/{}/{ID}.jsonl", z.canary));
    fs::create_dir_all(copy.parent().unwrap()).unwrap();
    fs::copy(claude, copy).unwrap();
    let codex = jsonl([z.meta(START), z.codex_prompt(START, 2), z.codex_prompt(NEXT, 3)]);
    z.rollout("sessions", "jsonl", &codex);
    z.rollout("../.codex-other/sessions", "jsonl", &codex);
    z.check(
        &[
            ("/engine/homesFound", 4),
            ("/totals/sessions", 2),
            ("/totals/prompts", 3),
            ("/totals/tokens/input", 3),
            ("/shipping/commitsByAgents", 1),
            ("/agentWork/minutesSummed", 10),
            ("/fleet/peakParallel/sessions", 2),
        ],
        &[],
    );
}

#[test]
fn project_details_count_tools_and_shipping_without_file_paths() {
    let z = Zoo::new("project-details");
    let mut tools = z.assistant(NEXT, 2);
    tools["message"]["content"] = json!([
        {"type":"tool_use", "id":"r1", "name":"Read", "input":{"file_path":format!("C:\\{}\\Cargo.toml", z.canary)}},
        {"type":"tool_use", "id":"r2", "name":"Read", "input":{"file_path":"src/lib.rs"}},
        {"type":"tool_use", "id":"e1", "name":"Edit", "input":{"file_path":"src/page.ts"}},
        {"type":"tool_use", "id":"b1", "name":"Bash", "input":{"command":"cat pyproject.toml && git commit -m synthetic && cargo test"}}
    ]);
    z.write_claude([z.claude(ID, START, 1), tools, z.tool_ok(NEXT, &["e1", "b1"])]);
    let (recap, _) = z.scan("details");
    let r: Value = serde_json::from_str(&recap).unwrap();
    let project = &r["projects"][0];
    assert_eq!(project["stack"], json!(["rust", "python", "typescript"]));
    assert_eq!(project["toolMix"], json!([{"kind":"read", "calls":2}, {"kind":"edit", "calls":1}, {"kind":"shell", "calls":1}]));
    assert_eq!(project["shipping"], json!({"commitsByAgents":1,"pullRequestsOpened":0,"testRuns":1,"filesEdited":1}));
    assert!(!recap.contains(&z.canary));
}

#[test]
fn wywo_calls_are_excluded_even_when_the_marker_precedes_the_scan_window() {
    let z = Zoo::new("wywo-marker");
    let mut marker = z.claude(ID, "2026-02-28T00:00:00Z", 1);
    marker["message"]["content"] = json!("[wywo-facts-pack v1]\nSynthetic agent request");
    z.write_claude([marker, z.claude(ID, START, 2), z.shell(NEXT, 3)]);
    z.write_history(jsonl([json!({"display":z.prompt(2),"sessionId":ID,"timestamp":ms(START)})]));
    let (recap, _) = z.scan("excluded");
    let r: Value = serde_json::from_str(&recap).unwrap();
    assert_eq!(r["totals"]["sessions"], 0);
    assert_eq!(r["totals"]["prompts"], 0);
    assert_eq!(r["shipping"]["commitsByAgents"], 0);
}

#[cfg(unix)]
#[test]
fn projects_symlink_loop() {
    let z = Zoo::new("24");
    let file = z.write_claude([z.claude(ID, START, 1)]);
    let project = file.parent().unwrap();
    let projects = project.parent().unwrap();
    std::os::unix::fs::symlink(projects, projects.join("loop")).unwrap();
    std::os::unix::fs::symlink(project, projects.join("alias")).unwrap();
    z.check(&[("/totals/sessions", 1), ("/engine/filesRead", 1)], &[]);
}

#[cfg(unix)]
#[test]
fn symlinks_follow_only_session_paths() {
    use std::os::unix::fs::symlink;

    let z = Zoo::new("25");
    let linked = "99999999-9999-4999-8999-999999999999";
    let project = z.write(&format!("../project/{linked}.jsonl"), jsonl([z.claude(linked, START, 1)]));
    let other = z.write("../project/notes.txt", jsonl([z.claude("notes", START, 2)]));
    let projects = z.write_claude([z.claude(ID, NEXT, 3)]).parent().unwrap().parent().unwrap().to_owned();
    symlink(project.parent().unwrap(), projects.join("linked-project")).unwrap();
    symlink(other, projects.join("notes.jsonl")).unwrap();
    let history = z.write("../outside/history.jsonl", z.history(1));
    symlink(history, z.home.join(".claude/history.jsonl")).unwrap();

    let archived = z.write("../archive/rollout-outside.jsonl", jsonl([z.meta(START), z.codex_prompt(NEXT, 4)]));
    z.write("../archive/notes.jsonl", jsonl([z.meta(START), z.codex_prompt(NEXT, 5)]));
    let active_meta = z.codex(START, "session_meta", json!({"id": "active", "cwd": z.cwd("moss"), "source": "cli"}));
    let active = jsonl([active_meta, z.codex_prompt(START, 6)]);
    let active = z.write("../day/rollout-active.jsonl.zst", zstd::stream::encode_all(&*active, 3).unwrap());
    fs::create_dir_all(z.home.join(".codex/sessions/2026/03")).unwrap();
    symlink(archived.parent().unwrap(), z.home.join(".codex/archived_sessions")).unwrap();
    symlink(active.parent().unwrap(), z.home.join(".codex/sessions/2026/03/02")).unwrap();
    let history = z.write("../outside/codex-history.jsonl", jsonl([json!({"session_id": "expired", "ts": ms(START) / 1000, "text": z.prompt(7)})]));
    symlink(history, z.home.join(".codex/history.jsonl")).unwrap();

    z.check(&[("/totals/prompts", 6), ("/totals/sessions", 4), ("/engine/filesRead", 6)], &[]);
}

#[cfg(unix)]
#[test]
fn relocated_projects_folder() {
    let z = Zoo::new("39");
    z.write_claude([z.claude(ID, START, 1), z.claude(ID, NEXT, 2)]);
    let projects = z.home.join(".claude/projects");
    z.write(&format!(".claude/projects/.cache/{ID}.jsonl"), jsonl([z.claude("cache", NEXT, 3)]));
    let relocation = z.root.join("other-disk");
    fs::rename(&projects, &relocation).unwrap();
    std::os::unix::fs::symlink(relocation, projects).unwrap();
    z.check(&[("/totals/prompts", 2), ("/totals/sessions", 1), ("/engine/filesRead", 1)], &[]);
}

#[cfg(unix)]
#[test]
fn an_explicit_home_can_be_a_symlink() {
    let z = Zoo::new("40");
    z.write_claude([z.claude(ID, START, 1)]);
    let home = z.home.join(".claude");
    let relocation = z.home.join("relocated-home");
    fs::rename(&home, &relocation).unwrap();
    std::os::unix::fs::symlink(relocation, home).unwrap();
    z.check(&[("/totals/prompts", 1), ("/totals/sessions", 1), ("/engine/homesFound", 1)], &[]);
}

#[cfg(unix)]
#[test]
fn unrelated_symlink_inside_a_home_is_skipped() {
    let z = Zoo::new("41");
    let real = z.write_claude([z.claude(ID, START, 1)]);
    let unrelated = z.write(".claude/cache/unused.jsonl", jsonl([z.claude("unrelated", NEXT, 2)]));
    std::os::unix::fs::symlink(unrelated.parent().unwrap(), real.with_file_name("cache")).unwrap();
    z.check(&[("/totals/prompts", 1), ("/totals/sessions", 1), ("/engine/filesRead", 1)], &[]);
}

#[cfg(unix)]
#[test]
fn linked_claude_project_reads_only_sessions_and_their_subagents() {
    let z = Zoo::new("42");
    let transcript = z.write(&format!("../project/{ID}.jsonl"), jsonl([z.claude(ID, START, 1)]));
    z.write(&format!("../project/{ID}/subagents/agent-a1.jsonl"), jsonl([z.claude("agent-a1", NEXT, 2)]));
    for (n, other) in ["data.jsonl", "misc/deep/data.jsonl", ".cache/data.jsonl", "node_modules/data.jsonl"].into_iter().enumerate() {
        let id = format!("stray-{n}");
        z.write(&format!("../project/{other}"), jsonl([z.claude(&id, NEXT, n + 3)]));
    }
    let projects = z.home.join(".claude/projects");
    fs::create_dir_all(&projects).unwrap();
    std::os::unix::fs::symlink(transcript.parent().unwrap(), projects.join("linked-project")).unwrap();
    z.check(&[("/totals/sessions", 1), ("/totals/subagentSessions", 1), ("/engine/filesRead", 2)], &[]);
}

#[cfg(unix)]
#[test]
fn linked_claude_settings_set_retention() {
    let z = Zoo::new("43");
    z.write_claude([z.claude(ID, START, 1)]);
    let settings = z.write("../managed/claude-settings.json", r#"{"cleanupPeriodDays":365}"#);
    std::os::unix::fs::symlink(settings, z.home.join(".claude/settings.json")).unwrap();
    z.check(&[("/sources/0/retentionDays", 365), ("/engine/filesRead", 1)], &[]);
}

#[cfg(unix)]
#[test]
fn unreadable_files_get_one_warning() {
    use std::os::unix::fs::PermissionsExt;
    let z = Zoo::new("26");
    let closed = z.write(".claude/projects/closed.jsonl", jsonl([z.claude(ID, NEXT, 2)]));
    let history = z.write(".claude/history.jsonl", z.history(1));
    for path in [closed, history] {
        fs::set_permissions(path, fs::Permissions::from_mode(0)).unwrap();
    }
    z.write_claude([z.claude(ID, START, 1)]);
    z.check(&[("/totals/prompts", 1), ("/totals/sessions", 1), ("/engine/filesRead", 1)], &["2 unreadable files"]);
}

#[test]
fn directory_with_jsonl_suffix() {
    let z = Zoo::new("27");
    z.write(".claude/projects/abc.jsonl/session.jsonl", jsonl([z.claude(ID, START, 1)]));
    z.check(&[("/totals/prompts", 1), ("/totals/sessions", 1), ("/engine/filesRead", 1)], &[]);
}

#[test]
fn forty_nested_directories() {
    let z = Zoo::new("28");
    z.write(&format!(".claude/projects/{}session.jsonl", "deep/".repeat(40)), jsonl([z.claude(ID, START, 1)]));
    z.prompts(1, 1);
}

#[test]
fn unicode_and_spaces_in_paths() {
    let z = Zoo::new("29");
    let mut first = z.claude(ID, START, 1);
    first["cwd"] = json!(z.cwd("café 🌱"));
    let mut last = z.assistant(NEXT, 2);
    last["cwd"] = json!(z.cwd("café 🌱"));
    z.write(".claude/projects/esp ace café 🌱/séssion 🌱.jsonl", jsonl([first, last]));
    let r = z.prompts(1, 1);
    assert_eq!(r["projects"][0]["label"], "café 🌱");
}

#[test]
fn peak_day_counts_sessions_beyond_the_drawing_cap() {
    let z = Zoo::new("fleet-cap");
    for i in 0..500 {
        let id = format!("fleet-person-{i}");
        let path = format!(".claude/projects/fern/{id}.jsonl");
        z.write(&path, jsonl([z.claude(&id, START, i), z.assistant(NEXT, i)]));
    }
    for i in 500..503 {
        let id = format!("fleet-agent-{i}");
        let path = format!(".claude/projects/fern/{id}.jsonl");
        let mut prompt = z.claude(&id, "2026-03-02T11:00:00Z", i);
        prompt["message"]["content"] = json!("Act as the build agent");
        z.write(&path, jsonl([prompt, z.assistant("2026-03-02T11:01:00Z", i)]));
    }
    let (text, warnings) = z.scan("peak-day");
    assert!(warnings.is_empty(), "{warnings}");
    let recap: Value = serde_json::from_str(&text).unwrap();
    let day = &recap["fleet"]["peakDay"];
    assert_eq!(day["total"], 503);
    assert_eq!(day["startedByPerson"], 500);
    assert_eq!(day["startedByAgents"], 3);
    let drawn = day["sessions"].as_array().unwrap();
    assert_eq!(drawn.len(), 500);
    assert!(drawn.iter().all(|session| session["startedBy"] == "person"));
}

#[test]
fn project_labels_fold_working_aliases_containers_and_long_ids() {
    let z = Zoo::new("project-folding");
    let paths = [
        "app",
        "app.release",
        "workbench",
        "workbench/leaf",
        "workbench-tools",
        "dotted.only",
        "tree",
        "tree/tree.dev",
        "7d10e61b-7bee-4fa4-a66e-09af6af2b5e0",
        "abc123def4567890abc12345",
        "JBSWY3DPEHPK3PXPJBSWY3DP",
        "12ab34cd",
        "stableapplicationworkspace",
        "orphan",
        "orphan.run",
    ];
    for (i, path) in paths.into_iter().enumerate() {
        let id = format!("project-{i}");
        let mut prompt = z.claude(&id, START, i);
        prompt["cwd"] = json!(z.cwd(path));
        let mut lines = vec![prompt];
        if path != "orphan" {
            lines.push(z.assistant(NEXT, i));
        }
        if path == "app.release" {
            lines.push(z.assistant("2026-03-02T10:08:00Z", 100));
        }
        z.write(&format!(".claude/projects/example/{id}.jsonl"), jsonl(lines));
    }

    let (output, warnings) = z.scan("projects");
    assert!(warnings.is_empty(), "{warnings}");
    let recap: Value = serde_json::from_str(&output).unwrap();
    let projects = recap["projects"].as_array().unwrap();
    let session_counts: std::collections::BTreeMap<_, _> = projects.iter().map(|project| {
        (project["label"].as_str().unwrap(), project["sessions"].as_u64().unwrap())
    }).collect();
    assert_eq!(session_counts, [
        ("12ab34cd", 1),
        ("JBSWY3DPEHPK3PXPJBSWY3DP", 1),
        ("app", 2),
        ("dotted.only", 1),
        ("orphan.run", 1),
        ("stableapplicationworkspace", 1),
        ("tree", 2),
        ("workbench", 2),
        ("workbench-tools", 1),
    ].into_iter().collect());
    assert_eq!(recap["totals"]["projects"], 9);
    assert_eq!(recap["agentWork"]["longestRun"]["projectLabel"], "app");
}

fn write_project_sessions(z: &Zoo, folders: &[(&str, usize)]) {
    let mut i = 0;
    for &(cwd, count) in folders {
        for _ in 0..count {
            let id = format!("project-{i}");
            let mut prompt = z.claude(&id, START, i);
            prompt["cwd"] = json!(cwd);
            let mut reply = z.assistant(NEXT, i);
            reply["cwd"] = json!(cwd);
            z.write(
                &format!(".claude/projects/example/{id}.jsonl"),
                jsonl([prompt, reply]),
            );
            i += 1;
        }
    }
}

fn write_project_repo(z: &Zoo, cwd: &str, repo: &str) {
    let mut meta = z.meta(START);
    meta.payload.0["cwd"] = json!(cwd);
    meta.payload.0["git"] = json!({"repository_url":format!("https://example.invalid/team/{repo}.git")});
    let records = [
        meta,
        z.codex_prompt(START, 1000),
        z.codex(NEXT, "event_msg", json!({"type":"agent_message","message":"Example reply"})),
    ];
    z.rollout("sessions", "jsonl", jsonl(records));
}

fn project_counts(z: &Zoo) -> std::collections::BTreeMap<String, u64> {
    let (output, warnings) = z.scan("project-names");
    assert!(warnings.is_empty(), "{warnings}");
    let recap: Value = serde_json::from_str(&output).unwrap();
    let projects = recap["projects"].as_array().unwrap();
    assert_eq!(recap["totals"]["projects"], projects.len());
    projects
        .iter()
        .map(|p| {
            (
                p["label"].as_str().unwrap().into(),
                p["sessions"].as_u64().unwrap(),
            )
        })
        .collect()
}

#[test]
fn monorepo_packages_join_the_root_and_keep_explicit_git_names() {
    let z = Zoo::new("project-monorepo");
    write_project_sessions(
        &z,
        &[
            (&z.cwd("mono-one"), 5),
            (&z.cwd("mono-one/packages/web"), 1),
            (&z.cwd("mono-two"), 5),
            (&z.cwd("mono-two/packages/api"), 1),
            (&z.cwd("mono-two/packages/web"), 1),
            (&z.cwd("mono-two/packages/web/pages"), 1),
            (&z.cwd("balanced"), 2),
            (&z.cwd("balanced/frontend"), 1),
            (&z.cwd("balanced/backend"), 1),
        ],
    );
    write_project_repo(&z, &z.cwd("mono-two"), "mono-two");
    assert_eq!(
        project_counts(&z),
        [
            ("balanced".into(), 4),
            ("mono-one".into(), 6),
            ("mono-two".into(), 9),
        ]
        .into()
    );
}

#[test]
fn home_is_separate_and_dotted_names_only_join_project_siblings() {
    let z = Zoo::new("project-siblings");
    write_project_sessions(
        &z,
        &[
            (z.home.to_str().unwrap(), 1),
            (z.home.join("scratch").to_str().unwrap(), 1),
            (&z.cwd("code"), 1),
            (&z.cwd("code/alpha"), 2),
            (&z.cwd("code/beta"), 2),
            (&z.cwd("code.backup"), 1),
            (&z.cwd("work/api"), 1),
            (&z.cwd("work/api.docs"), 1),
            (&z.cwd("labs/api.v2"), 1),
            (&z.cwd("docs-hub"), 1),
            (&z.cwd("docs-hub/docs"), 1),
            (&z.cwd("docs-hub/docs.preview"), 2),
        ],
    );
    write_project_repo(&z, &z.cwd("work/api.release"), "api.release");
    assert_eq!(
        project_counts(&z),
        [
            ("alpha".into(), 2),
            ("api".into(), 2),
            ("api.release".into(), 1),
            ("api.v2".into(), 1),
            ("beta".into(), 2),
            ("code.backup".into(), 1),
            ("docs-hub".into(), 4),
        ]
        .into()
    );
}

#[test]
fn long_ids_do_not_catch_real_project_names() {
    let z = Zoo::new("project-ids");
    let names = [
        "SuperAwesomeApplication2",
        "internalAnalyticsService2",
        "AuthenticationProviderV2",
        "stableapplicationworkspace2",
        "01ARZ3NDEKTSV4RRFFQ69G5FAV",
        "K7BY23LMF4R2X6A2WZQ7T3EMN5",
    ];
    let paths: Vec<_> = names.iter().map(|name| z.cwd(name)).collect();
    let folders: Vec<_> = paths.iter().map(|path| (path.as_str(), 1)).collect();
    write_project_sessions(&z, &folders);
    assert_eq!(
        project_counts(&z),
        [
            ("SuperAwesomeApplication2".into(), 1),
            ("internalAnalyticsService2".into(), 1),
            ("AuthenticationProviderV2".into(), 1),
            ("stableapplicationworkspace2".into(), 1),
        ]
        .into()
    );
}

#[test]
fn a_project_root_keeps_an_intermediate_folder_and_its_children() {
    let z = Zoo::new("deep-monorepo");
    write_project_sessions(
        &z,
        &[
            (&z.cwd("mono"), 10),
            (&z.cwd("mono/packages"), 1),
            (&z.cwd("mono/packages/api"), 2),
            (&z.cwd("mono/packages/web"), 2),
        ],
    );
    assert_eq!(project_counts(&z), [("mono".into(), 15)].into());
}

#[test]
fn worktrees_count_as_projects_under_their_repository_parent() {
    let z = Zoo::new("worktree-container");
    write_project_sessions(
        &z,
        &[
            (&z.cwd("code"), 1),
            (&z.cwd("code/alpha/.claude/worktrees/feat"), 5),
            (&z.cwd("code/beta"), 2),
        ],
    );
    assert_eq!(
        project_counts(&z),
        [("alpha".into(), 5), ("beta".into(), 2)].into()
    );
}

#[test]
fn home_worktrees_do_not_become_projects_or_hide_other_projects() {
    let z = Zoo::new("home-direct");
    write_project_sessions(
        &z,
        &[
            (z.home.join(".claude/worktrees/fix-1").to_str().unwrap(), 1),
            (z.home.join(".worktrees/x").to_str().unwrap(), 1),
            (z.home.join("worktrees/x").to_str().unwrap(), 1),
            (&z.cwd("mono"), 1),
            (&z.cwd("mono/packages/web"), 1),
        ],
    );
    assert_eq!(
        project_counts(&z),
        [("mono".into(), 2)].into()
    );
}

#[test]
fn git_anchors_the_project_even_with_more_sessions_in_the_packages() {
    let z = Zoo::new("git-monorepo");
    write_project_sessions(
        &z,
        &[
            (&z.cwd("mono"), 1),
            (&z.cwd("mono/packages/api"), 2),
            (&z.cwd("mono/packages/web"), 2),
        ],
    );
    write_project_repo(&z, &z.cwd("mono"), "mono");
    assert_eq!(project_counts(&z), [("mono".into(), 6)].into());
}

#[test]
fn worktree_names_follow_the_same_id_and_ancestor_rules_as_folders() {
    let z = Zoo::new("worktree-labels");
    write_project_sessions(
        &z,
        &[
            (&z.cwd("mono"), 3),
            (&z.cwd("mono/packages/web/.claude/worktrees/feat"), 1),
            (&z.cwd("01ARZ3NDEKTSV4RRFFQ69G5FAV.worktrees/feat"), 1),
        ],
    );
    assert_eq!(
        project_counts(&z),
        [("mono".into(), 4)].into()
    );
}

#[test]
fn worktree_markers_are_case_insensitive() {
    let z = Zoo::new("worktree-case");
    write_project_sessions(
        &z,
        &[
            (&z.cwd("alpha/.ClAuDe/worktrees/feat/src"), 1),
            (&z.cwd("beta/.CLauDE/WorkTrees/feat/src"), 1),
        ],
    );
    assert_eq!(
        project_counts(&z),
        [("alpha".into(), 1), ("beta".into(), 1)].into()
    );
}

#[test]
fn path_case_matches_the_platform_default() {
    let z = Zoo::new("project-path-case");
    write_project_sessions(&z, &[(&z.cwd("code/App"), 2), (&z.cwd("code/app/web"), 1)]);
    let mut expected = [("App".into(), 3)].into();
    if !cfg!(target_os = "macos") {
        expected = [("App".into(), 2), ("web".into(), 1)].into();
    }
    assert_eq!(project_counts(&z), expected);
}

#[test]
fn an_alias_joins_the_closest_sibling_base() {
    let z = Zoo::new("multidot-alias");
    write_project_sessions(
        &z,
        &[
            (&z.cwd("app"), 1),
            (&z.cwd("app.v2"), 1),
            (&z.cwd("app.v2.docs"), 1),
        ],
    );
    assert_eq!(
        project_counts(&z),
        [("app".into(), 1), ("app.v2".into(), 2)].into()
    );
}

#[test]
fn fifty_thousand_session_files() {
    let mut z = Zoo::new("30");
    z.seconds = 30;
    for n in 0..50_000 {
        let id = format!("session-{n}");
        let path = format!(".claude/projects/{}/batch-{}/{id}.jsonl", z.canary, n / 1000);
        z.write(&path, jsonl([z.claude(&id, START, n)]));
    }
    z.check(&[("/totals/prompts", 50_000), ("/totals/sessions", 50_000), ("/engine/filesRead", 50_000)], &[]);
}

#[test]
fn codex_metadata_only() {
    let z = Zoo::new("31");
    z.rollout("sessions", "jsonl", jsonl([z.meta(START)]));
    z.check(&[("/totals/prompts", 0), ("/totals/sessions", 0), ("/engine/filesRead", 1)], &[]);
}

#[test]
fn codex_unknown_items() {
    let z = Zoo::new("32");
    z.rollout(
        "sessions",
        "jsonl",
        jsonl([
            z.meta(START),
            z.codex_prompt(START, 1),
            z.codex(
                NEXT,
                "event_msg",
                json!({"type": "item_completed", "item": {"type": "NewItem", "text": z.canary}}),
            ),
            z.codex(NEXT, "response_item", json!({"type": "other", "text": z.canary})),
        ]),
    );
    z.prompts(1, 1);
}

#[test]
fn codex_archived_rollout() {
    let z = Zoo::new("33");
    z.rollout("archived_sessions", "jsonl", jsonl([z.meta(START), z.codex_prompt(START, 1)]));
    z.prompts(1, 1);
}

#[test]
fn codex_compressed_rollout() {
    let z = Zoo::new("34");
    let plain = jsonl([z.meta(START), z.codex_prompt(START, 1)]);
    z.rollout("sessions", "jsonl.zst", zstd::stream::encode_all(&*plain, 3).unwrap());
    z.prompts(1, 1);
}

fn rules_fallback(z: &Zoo) {
    z.write_claude([z.claude(ID, START, 1), z.assistant(NEXT, 1)]);
    let r = z.check(
        &[("/totals/prompts", 1), ("/totals/sessions", 1), ("/engine/homesFound", 1)],
        &["T3 Code's record was not read"],
    );
    assert_eq!(r["fleet"]["peakDay"]["sessions"][0]["decidedBy"], "rules");
}

#[test]
fn t3_locked_by_another_process() {
    let z = Zoo::new("35");
    let conn = rusqlite::Connection::open(z.database()).unwrap();
    conn.execute_batch("PRAGMA journal_mode = DELETE; BEGIN EXCLUSIVE; CREATE TABLE locked (x);").unwrap();
    rules_fallback(&z);
    conn.execute_batch("ROLLBACK;").unwrap();
}

#[test]
fn t3_schema_mismatch() {
    let z = Zoo::new("36");
    let conn = rusqlite::Connection::open(z.database()).unwrap();
    conn.execute_batch("CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT);").unwrap();
    rules_fallback(&z);
}

#[test]
fn t3_corrupt_database() {
    let z = Zoo::new("37");
    let mut seed = 1234u32;
    let data: Vec<u8> = (0..4096)
        .map(|_| {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            seed as u8
        })
        .collect();
    z.write(".t3/userdata/statev2.sqlite", data);
    rules_fallback(&z);
}

#[test]
#[ignore = "writes a 300 MB transcript and measures wrapped with macOS time -l"]
fn three_hundred_mb_transcript() {
    let mut z = Zoo::new("38");
    z.measure = true;
    let path = z.write_claude([z.claude(ID, START, 1)]);
    let mut out = BufWriter::new(File::options().append(true).open(&path).unwrap());
    let blob = "x".repeat(1_000_000);
    for n in 0..300 {
        let mut line = z.assistant(NEXT, n);
        line["message"]["content"][0]["text"] = json!(format!("{} {blob}", z.canary));
        serde_json::to_writer(&mut out, &line).unwrap();
        out.write_all(b"\n").unwrap();
    }
    out.flush().unwrap();
    let bytes = fs::metadata(path).unwrap().len();
    assert!((300_000_000..301_000_000).contains(&bytes), "{bytes} bytes");
    z.check(
        &[("/totals/prompts", 1), ("/totals/sessions", 1), ("/totals/tokens/input", 900), ("/engine/bytesRead", bytes)],
        &[],
    );
}

#[test]
fn only_sessions_on_the_cli_route_supply_messages_and_project_names() {
    let cases = [
        ("claude-first-party", "claude", None, Some("claude-sonnet-4-6"), true),
        ("claude-bedrock", "claude", None, Some("anthropic.claude-sonnet-4-6-v1:0"), false),
        ("claude-vertex", "claude", None, Some("claude-sonnet-4-6@20260217"), false),
        ("claude-arn", "claude", None, Some("arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/abc"), false),
        ("claude-glm", "claude", None, Some("glm-4.6"), false),
        ("claude-deepseek", "claude", None, Some("deepseek-chat"), false),
        ("claude-missing-model", "claude", None, None, false),
        ("codex-openai", "codex", Some("openai"), Some("gpt-5"), true),
        ("codex-openai-missing-model", "codex", Some("openai"), None, false),
        ("codex-openai-glm", "codex", Some("openai"), Some("glm-4.6"), false),
        ("codex-openai-oss", "codex", Some("openai"), Some("gpt-oss-120b"), false),
        ("codex-legacy-oss", "codex", None, Some("gpt-oss-20b"), false),
        ("codex-other-provider", "codex", Some("other"), Some("gpt-5"), false),
        ("codex-legacy-gpt", "codex", None, Some("gpt-5"), true),
        ("codex-legacy-o", "codex", None, Some("o3-mini"), true),
        ("codex-legacy-codex", "codex", None, Some("codex-mini"), true),
        ("codex-legacy-other-model", "codex", None, Some("deepseek-chat"), false),
        ("codex-legacy-missing-model", "codex", None, None, false),
    ];
    for (tag, agent, provider, model, allowed) in cases {
        let z = Zoo::new(tag);
        if agent == "claude" {
            let mut lines = vec![z.claude(ID, START, 1)];
            if let Some(model) = model {
                let mut response = z.assistant(NEXT, 2);
                response["message"]["model"] = json!(model);
                response["message"].as_object_mut().unwrap().remove("usage");
                lines.push(response);
            }
            lines.push(z.claude(ID, NEXT, 3));
            z.write_claude(lines);
        } else {
            let mut meta = json!({"id":CODEX_ID, "cwd":z.cwd("moss"), "source":"cli"});
            if let Some(provider) = provider {
                meta["model_provider"] = json!(provider);
            }
            let mut lines = vec![z.codex(START, "session_meta", meta), z.codex_prompt(START, 1)];
            if let Some(model) = model {
                lines.push(z.codex(NEXT, "turn_context", json!({"model":model})));
            }
            lines.push(z.codex_prompt(NEXT, 3));
            z.rollout("sessions", "jsonl", jsonl(lines));
        }
        let output = Command::new(env!("CARGO_BIN_EXE_wrapped"))
            .env("HOME", &z.home)
            .env("WYWO_TEST_HOME", &z.home)
            .env("USERPROFILE", &z.home)
            .env_remove("CLAUDE_CONFIG_DIR")
            .env_remove("CODEX_HOME")
            .env_remove("T3CODE_HOME")
            .args(["scan", "--only-dirs", "--quiet", "--from", &z.from, "--to", &z.to, "--sample", "--out", "-"])
            .arg(if agent == "claude" { "--claude-dir" } else { "--codex-dir" })
            .arg(z.home.join(if agent == "claude" { ".claude" } else { ".codex" }))
            .output().unwrap();
        assert!(output.status.success(), "{tag}: {}", String::from_utf8_lossy(&output.stderr));
        let data: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(data["recap"]["totals"]["sessions"], 1, "{tag}");
        let sample = data["sample"].as_array().unwrap();
        assert_eq!(sample.len(), if allowed { 2 } else { 0 }, "{tag}");
        assert!(sample.iter().all(|row| row["agent"] == agent), "{tag}");
        let sources = if allowed { json!([if agent == "claude" { "claude-code" } else { "codex" }]) } else { json!([]) };
        assert_eq!(data["recap"]["projects"][0]["sources"], sources, "{tag}");
    }
}

#[test]
fn marker_skips_codex_and_orphan_history_but_only_if_it_is_first() {
    let z = Zoo::new("first-marker");
    let marker = "[wywo-facts-pack v1]\nDraft notes.";
    let mut later = z.claude(ID, NEXT, 2);
    later["message"]["content"] = json!(marker);
    z.write_claude([z.claude(ID, START, 1), later]);
    z.rollout("sessions", "jsonl", jsonl([
        z.meta(START),
        z.codex(START, "event_msg", json!({"type": "user_message", "message": marker})),
        z.codex_prompt(NEXT, 3),
    ]));
    z.write_history(jsonl([
        json!({"display": marker, "sessionId":"history-only", "timestamp":ms(START)}),
        json!({"display":z.prompt(4), "sessionId":"history-only", "timestamp":ms(NEXT)}),
    ]));
    z.check(&[("/totals/sessions", 1), ("/coverage/promptsWithoutSession", 0)], &[]);
}

#[test]
fn test_scans_refuse_history_inputs_outside_the_synthetic_home() {
    let z = Zoo::new("outside-test-home");
    let outside = z.root.join("outside");
    fs::create_dir(&outside).unwrap();
    let db = outside.join("statev2.sqlite");
    fs::write(&db, []).unwrap();
    let missing = outside.join("missing");
    let mut inputs = vec![
        ("--claude-dir", outside.as_path()), ("--codex-dir", outside.as_path()),
        ("--pi-dir", outside.as_path()), ("--session-dir", missing.as_path()), ("--t3-db", db.as_path()),
    ];
    #[cfg(unix)]
    let linked = z.home.join(".claude-external");
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&outside, &linked).unwrap();
        inputs.push(("--claude-dir", &linked));
    }
    for (flag, path) in inputs.drain(..) {
        let output = Command::new(env!("CARGO_BIN_EXE_wrapped"))
            .env("HOME", &z.home)
            .env("USERPROFILE", &z.home)
            .env("WYWO_TEST_HOME", &z.home)
            .args(["scan", "--only-dirs", "--out", "-"])
            .arg(flag).arg(path)
            .output().unwrap();
        assert_eq!(output.status.code(), Some(2), "{flag}");
        assert!(String::from_utf8_lossy(&output.stderr).contains("inside WYWO_TEST_HOME"), "{flag}");
        assert!(output.stdout.is_empty(), "{flag}");
    }
}

#[test]
fn sample_rows_carry_the_agent_message_before_them_trimmed_to_head_and_tail() {
    let z = Zoo::new("context");
    let long: String = format!("{}{}{}", "h".repeat(200), "m".repeat(300), "t".repeat(450));
    let fits = "f".repeat(670);
    let reply = |t: &str, id: &str, blocks: Vec<Value>| {
        let mut line = z.assistant(t, 0);
        line["message"]["id"] = json!(id);
        line["message"]["content"] = json!(blocks);
        line
    };
    let text = |s: &str| json!({"type": "text", "text": s});
    let at = |minute: u32| format!("2026-03-02T10:{minute:02}:00Z");
    z.write_claude([
        z.claude(ID, &at(0), 1),
        reply(&at(1), "r1", vec![text("Looking.")]),
        reply(&at(1), "r1", vec![text(&long[..500])]),
        reply(&at(1), "r1", vec![json!({"type": "tool_use", "name": "Bash", "input": {"command": "ls"}})]),
        reply(&at(2), "r2", vec![text(&long)]),
        z.claude(ID, &at(3), 2),
        reply(&at(4), "r3", vec![text(&fits)]),
        z.claude(ID, &at(5), 3),
        reply(&at(6), "r4", vec![text("First block.")]),
        reply(&at(6), "r4", vec![json!({"type": "thinking", "thinking": "hidden"})]),
        reply(&at(6), "r4", vec![text("Second block.")]),
        z.claude(ID, &at(7), 4),
    ]);
    let model = z.codex(START, "turn_context", json!({"model": "gpt-5"}));
    let said = |t: &'static str| z.codex(t, "response_item", json!({"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": "Codex "}, {"type": "output_text", "text": "replied."}]}));
    let echoed = |t: &'static str| z.codex(t, "event_msg", json!({"type": "agent_message", "message": "Codex replied."}));
    z.rollout("sessions", "jsonl", jsonl([z.meta(START), model, z.codex_prompt(START, 10), said(NEXT), echoed(NEXT), z.codex_prompt(NEXT, 11)]));

    let output = Command::new(env!("CARGO_BIN_EXE_wrapped"))
        .env("HOME", &z.home).env("WYWO_TEST_HOME", &z.home).env("USERPROFILE", &z.home)
        .env_remove("CLAUDE_CONFIG_DIR").env_remove("CODEX_HOME").env_remove("T3CODE_HOME")
        .args(["scan", "--only-dirs", "--quiet", "--from", &z.from, "--to", &z.to, "--sample", "--out", "-"])
        .arg("--claude-dir").arg(z.home.join(".claude")).arg("--codex-dir").arg(z.home.join(".codex"))
        .output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    let data: Value = serde_json::from_slice(&output.stdout).unwrap();
    let context = |n: usize| {
        let row = data["sample"].as_array().unwrap().iter().find(|r| r["text"] == z.prompt(n)).unwrap_or_else(|| panic!("no row for prompt {n}"));
        row["context"].as_str().unwrap().to_owned()
    };
    assert_eq!(context(1), "", "nothing comes before the first message");
    assert_eq!(context(2), format!("{} […] {}", "h".repeat(200), "t".repeat(450)), "the latest message, cut to its first 200 and last 450 characters");
    assert_eq!(context(3), fits, "670 characters fit whole");
    assert_eq!(context(4), "First block.\n\nSecond block.", "text blocks of one message join; thinking is left out");
    assert_eq!(context(10), "");
    assert_eq!(context(11), "Codex replied.", "Codex logs a reply twice; it is kept once");
    assert!(!String::from_utf8_lossy(&output.stdout).contains("hidden"));
}

fn sample_scan(z: &Zoo) -> Value {
    let output = Command::new(env!("CARGO_BIN_EXE_wrapped"))
        .env("HOME", &z.home).env("WYWO_TEST_HOME", &z.home).env("USERPROFILE", &z.home)
        .env_remove("CLAUDE_CONFIG_DIR").env_remove("CODEX_HOME").env_remove("T3CODE_HOME")
        .args(["scan", "--only-dirs", "--quiet", "--from", &z.from, "--to", &z.to, "--sample", "--out", "-"])
        .arg("--claude-dir").arg(z.home.join(".claude")).arg("--codex-dir").arg(z.home.join(".codex"))
        .output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    serde_json::from_slice(&output.stdout).unwrap()
}

fn context_of(data: &Value, text: &str) -> String {
    let row = data["sample"].as_array().unwrap().iter().find(|r| r["text"] == text).unwrap_or_else(|| panic!("no row for {text}"));
    row["context"].as_str().unwrap().to_owned()
}

#[test]
fn sample_context_survives_blank_blocks_repeats_and_multibyte_text_in_both_codex_formats() {
    let z = Zoo::new("context-edges");
    let at = |minute: u32| format!("2026-03-02T10:{minute:02}:00Z");
    let reply = |t: &str, id: Option<&str>, blocks: Vec<&str>| {
        let mut line = z.assistant(t, 0);
        match id {
            Some(id) => line["message"]["id"] = json!(id),
            None => { line["message"].as_object_mut().unwrap().remove("id"); }
        }
        line["message"]["content"] = json!(blocks.iter().map(|s| json!({"type": "text", "text": s})).collect::<Vec<_>>());
        line
    };
    let fits = "日".repeat(670);
    let over = format!("{}{}{}", "前".repeat(200), "中".repeat(21), "後".repeat(450));
    z.write_claude([
        reply(&at(0), Some("r1"), vec!["Same words."]),
        reply(&at(0), Some("r1"), vec!["More words."]),
        reply(&at(1), Some("r2"), vec!["Same words."]),
        z.claude(ID, &at(2), 1),
        reply(&at(3), Some("r3"), vec!["Real reply."]),
        reply(&at(4), Some("r4"), vec!["   \n"]),
        z.claude(ID, &at(5), 2),
        reply(&at(6), None, vec!["One line,", "two blocks."]),
        z.claude(ID, &at(7), 3),
        reply(&at(8), Some("r5"), vec![&fits]),
        z.claude(ID, &at(9), 4),
        reply(&at(10), Some("r6"), vec![&over]),
        z.claude(ID, &at(11), 5),
    ]);
    let said = |t: &'static str, text: &str| z.codex(t, "response_item", json!({"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": text}]}));
    let echoed = |t: &'static str, text: &str| z.codex(t, "event_msg", json!({"type": "agent_message", "message": text}));
    let model = |t: &'static str| z.codex(t, "turn_context", json!({"model": "gpt-5"}));
    z.rollout("sessions", "jsonl", jsonl([z.meta(START), model(START), said(START, "Legacy reply."), echoed(START, ""), z.codex_prompt(NEXT, 10)]));
    let modern_id = "33333333-3333-4333-8333-333333333333";
    // Codex writes an item's type first, which the reader relies on; json! would sort it after content.
    let item = |t: &str, id: &str, text: &str| format!(
        r#"{{"timestamp":"{t}","type":"event_msg","payload":{{"type":"item_completed","item":{{"type":"UserMessage","id":"{id}","content":[{{"type":"text","text":{}}}]}}}}}}"#,
        json!(text));
    let record = |r: CodexRecord| serde_json::to_string(&r).unwrap();
    let modern = [
        record(z.codex(START, "session_meta", json!({"id": modern_id, "cwd": z.cwd("moss"), "source": "cli"}))),
        record(model(START)),
        item(START, "u1", &z.prompt(20)),
        record(said(NEXT, "Modern reply.")),
        record(echoed(NEXT, "Modern reply.")),
        item("2026-03-02T10:05:00Z", "u2", &z.prompt(21)),
    ];
    z.write(&format!(".codex/sessions/rollout-2026-03-02T10-00-00-{modern_id}.jsonl"), modern.join("\n") + "\n");

    let data = sample_scan(&z);
    assert_eq!(context_of(&data, &z.prompt(1)), "Same words.", "a fresh message equal to an earlier first block replaces the joined one");
    assert_eq!(context_of(&data, &z.prompt(2)), "Real reply.", "a blank block does not wipe the reply");
    assert_eq!(context_of(&data, &z.prompt(3)), "One line,\n\ntwo blocks.", "blocks on one line without an id join");
    assert_eq!(context_of(&data, &z.prompt(4)), fits, "670 multi-byte characters fit whole");
    assert_eq!(context_of(&data, &z.prompt(5)), format!("{} […] {}", "前".repeat(200), "後".repeat(450)), "671 are cut on character boundaries");
    assert_eq!(context_of(&data, &z.prompt(10)), "Legacy reply.", "an empty agent_message does not wipe the reply");
    assert_eq!(context_of(&data, &z.prompt(20)), "");
    assert_eq!(context_of(&data, &z.prompt(21)), "Modern reply.", "item-format rollouts carry context too");
}

/// The rules' correction count stays in the recap for the engine's own tests, but no archetype reads it: a year whose
/// only stepping in is phrase-found corrections, with no interruption, earns no Hawk (docs/SPEC.md, Corrections).
#[test]
fn rule_found_corrections_never_score_an_archetype() {
    let z = Zoo::new("corrections");
    let lines: Vec<Value> = (0..60)
        .flat_map(|i| {
            let t = ms(START) + i as i64 * 600_000;
            let mut user = z.claude(ID, &iso(t), i);
            if i % 2 == 0 {
                user["message"]["content"] = json!(format!("No, not that one. {}", z.canary));
            }
            [user, z.assistant(&iso(t + 240_000), i)]
        })
        .collect();
    z.write_claude(lines);
    let r = z.check(&[("/totals/prompts", 60), ("/trust/interruptions/count", 0)], &[]);
    assert!(r["trust"]["corrections"]["count"].as_u64().unwrap() >= 20, "{}", r["trust"]);
    let hawk = r["archetype"]["scores"].as_array().unwrap().iter().find(|s| s["id"] == "hawk").unwrap();
    assert_eq!(hawk["score"], json!(0.0));
    assert_ne!(r["archetype"]["id"], "hawk");
}
