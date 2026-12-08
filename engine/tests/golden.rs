//! Scans the synthetic homes in `fixtures/` and checks the recap against
//! answers counted by hand, with and without T3 Code's record, and that no
//! canary text leaks into anything the engine writes.

use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};

/// An empty folder for one scan. The tests run as threads of one process, so the process id alone is shared.
fn scratch(tag: &str) -> PathBuf {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    let tmp = std::env::temp_dir().join(format!("wrapped-golden-{}-{n}-{tag}", std::process::id()));
    let _ = fs::remove_dir_all(&tmp);
    tmp
}

fn copy_dir(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for e in fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        let dest = to.join(e.file_name());
        if e.file_type().unwrap().is_dir() {
            copy_dir(&e.path(), &dest);
        } else {
            fs::copy(e.path(), dest).unwrap();
        }
    }
}

struct Run {
    recap: Value,
    text: String,
    classification: Value,
    class_text: String,
    sample: Vec<Value>,
}

/// Copies the fixtures to a fresh home, compresses one Codex rollout as
/// Codex does with older sessions, builds T3's database from its SQL, and
/// scans only those fixture directories.
fn scan(tag: &str, how: &[&str]) -> Run {
    scan_with(tag, how, "")
}

/// As `scan`, with more SQL run on T3's database after its fixture.
fn scan_with(tag: &str, how: &[&str], t3_sql: &str) -> Run {
    // Read at run time: env!() would keep the checkout that compiled the test, and cargo
    // reuses a test binary from another checkout that shares the target folder.
    let root = PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("run through cargo test")).join("fixtures");
    let tmp = scratch(tag);
    let home = tmp.join("home");
    copy_dir(&root.join("claude"), &home.join(".claude"));
    copy_dir(&root.join("codex"), &home.join(".codex"));
    let day = home.join(".codex/sessions/2026/03/03");
    let plain = day.join("rollout-2026-03-03T12-00-00-55555555-5555-4555-8555-555555555555.jsonl");
    let packed = zstd::stream::encode_all(fs::File::open(&plain).unwrap(), 3).unwrap();
    fs::write(plain.with_extension("jsonl.zst"), packed).unwrap();
    fs::remove_file(&plain).unwrap();
    let t3_home = home.join("t3 fixture");
    let db = t3_home.join("userdata/statev2.sqlite");
    fs::create_dir_all(db.parent().unwrap()).unwrap();
    rusqlite::Connection::open(&db).unwrap().execute_batch(&(fs::read_to_string(root.join("t3.sql")).unwrap() + t3_sql)).unwrap();

    let out = tmp.join("recap.json");
    let class = tmp.join("classification.json");
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_wrapped"));
    cmd.env("TZ", "UTC").env("HOME", &home).env("USERPROFILE", &home).env("WYWO_TEST_HOME", &home).env_remove("CLAUDE_CONFIG_DIR").env_remove("CODEX_HOME").env_remove("T3CODE_HOME");
    cmd.args(["scan", "--only-dirs", "--quiet", "--from", "2026-03-01", "--to", "2026-03-07"])
        .arg("--claude-dir").arg(home.join(".claude")).arg("--codex-dir").arg(home.join(".codex")).arg("--t3-db").arg(&db)
        .args(how);
    let sampled = how.contains(&"--sample") || how.contains(&"--sample-agent");
    let result = cmd.arg("--out").arg(if sampled { Path::new("-") } else { &out }).arg("--classification-out").arg(&class).output().unwrap();
    assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
    let (text, sample) = if sampled {
        let output: Value = serde_json::from_slice(&result.stdout).unwrap();
        (output["recap"].to_string(), output["sample"].as_array().unwrap().clone())
    } else {
        (fs::read_to_string(&out).unwrap(), Vec::new())
    };
    let class_text = fs::read_to_string(&class).unwrap();
    let _ = fs::remove_dir_all(&tmp);
    Run { recap: serde_json::from_str(&text).unwrap(), text, classification: serde_json::from_str(&class_text).unwrap(), class_text, sample }
}

#[test]
fn sample_is_opt_in_repeatable_and_keeps_the_receiving_provider() {
    assert!(scan("sample-off", &[]).sample.is_empty());
    let a = scan("sample-a", &["--sample"]);
    let b = scan("sample-b", &["--sample"]);
    assert_eq!(a.sample, b.sample);
    assert_eq!(a.recap["schema"], 1);
    let has = |cli, text| a.sample.iter().any(|r| r["agent"] == cli && r["text"].as_str().unwrap().contains(text));
    assert!(!has("claude", "CANARY-T3-OFF-DISK"));
    assert!(has("claude", "CANARY-T3-AGENT-TEXT"));
    assert!(has("codex", "add a footer to the page"));
    let context = |text: &str| a.sample.iter().find(|r| r["text"] == text).map(|r| r["context"].clone());
    assert_eq!(context("fix the login bug please"), Some(json!("")), "no agent message before the first in a T3 thread");
    assert_eq!(context("No, not that. Revert the README change"), Some(json!("CANARY-T3-ASSISTANT")), "the T3 thread's agent message just before");
    assert!(a.sample.iter().all(|r| r["context"].is_string()));
    let codex = scan("sample-codex", &["--sample-agent", "codex"]);
    assert!(!codex.sample.is_empty());
    assert!(codex.sample.iter().all(|r| r["agent"] == "codex"));
    assert!(!has("codex", "CANARY-T3-OFF-DISK"));
    assert!(!a.sample.iter().any(|r| r["text"] == "try the other model"));
    assert!(!a.text.contains("CANARY-T3-OFF-DISK"));
}

#[test]
fn t3_context_comes_only_from_the_same_provider_session() {
    // Between m1 and m2, t-main also holds replies from another Claude session, from a Codex run on the same
    // provider thread, and blank replies (spaces, a newline, a tab and newline) from its own session.
    // None of them is m2's context.
    let run = scan_with("t3-context", &["--sample"], r#"
        insert into orchestration_v2_projection_runs values
          ('r-other', 't-main', 'claudeAgent', 'p-other', '{}'),
          ('r-swap', 't-main', 'codex', 'p-main', '{}');
        insert into orchestration_v2_projection_messages values
          ('a2', 't-main', 'r-other', 'assistant', '2026-03-02T10:04:00Z', '{"createdBy":"agent","text":"CANARY-OTHER-SESSION"}'),
          ('a3', 't-main', 'r-swap', 'assistant', '2026-03-02T10:04:30Z', '{"createdBy":"agent","text":"CANARY-OTHER-PROVIDER"}'),
          ('a4', 't-main', 'r-main', 'assistant', '2026-03-02T10:04:50Z', '{"createdBy":"agent","text":"  "}'),
          ('a5', 't-main', 'r-main', 'assistant', '2026-03-02T10:04:55Z', '{"createdBy":"agent","text":"\n"}'),
          ('a6', 't-main', 'r-main', 'assistant', '2026-03-02T10:04:58Z', '{"createdBy":"agent","text":"\t\n"}');
    "#);
    let context = |text: &str| run.sample.iter().find(|r| r["text"] == text).map(|r| r["context"].clone());
    assert_eq!(context("No, not that. Revert the README change"), Some(json!("CANARY-T3-ASSISTANT")));
    assert!(run.sample.iter().all(|r| !r["context"].as_str().unwrap().contains("CANARY-OTHER")));
}

fn at<'a>(v: &'a Value, ptr: &str) -> &'a Value {
    v.pointer(ptr).unwrap_or_else(|| panic!("missing {ptr}"))
}

fn grid(cells: &[(usize, usize, u64)]) -> Value {
    let mut g = vec![vec![0u64; 24]; 7];
    for &(d, h, v) in cells {
        g[d][h] = v;
    }
    json!(g)
}

fn days(v: &[u64]) -> Value {
    json!(v)
}

#[test]
fn recap_matches_hand_counts() {
    let r = scan("counts", &[]).recap;
    let expect = |ptr: &str, want: Value| assert_eq!(at(&r, ptr), &want, "{ptr}");

    expect("/schema", json!(1));
    expect("/engine/filesRead", json!(11));
    expect("/engine/homesFound", json!(3));
    expect("/period", json!({"from": "2026-03-01", "to": "2026-03-07", "firstActivity": "2026-03-01", "lastActivity": "2026-03-05"}));
    expect("/coverage", json!({"promptsFrom": "2026-03-01", "agentWorkFrom": "2026-03-02", "partial": true, "promptsWithoutSession": 6}));
    expect(
        "/sources",
        json!([
            {"id": "claude-code", "homes": 1, "sessions": 5, "promptsFrom": "2026-03-01", "sessionsFrom": "2026-03-02", "agentWorkFrom": "2026-03-02", "retentionDays": 45, "lastActivity": "2026-03-03"},
            {"id": "codex", "homes": 1, "sessions": 2, "promptsFrom": "2026-03-03", "sessionsFrom": "2026-03-03", "agentWorkFrom": "2026-03-03", "lastActivity": "2026-03-04"},
            {"id": "t3", "homes": 1, "sessions": 2, "promptsFrom": "2026-03-02", "sessionsFrom": "2026-03-02", "agentWorkFrom": "2026-03-02", "lastActivity": "2026-03-05"}
        ]),
    );
    expect(
        "/totals",
        json!({
            "prompts": 13, "sessions": 7, "subagentSessions": 2, "agentStartedSessions": 4, "scriptedSessions": 1, "toolCalls": 18,
            "tokens": {"input": 4244, "output": 1032, "cacheRead": 50000, "cacheWrite": 1360, "reasoning": 133},
            "activeDays": 5, "projects": 2
        }),
    );
    let models: Vec<(String, Value, u64, Value)> = at(&r, "/models")
        .as_array()
        .unwrap()
        .iter()
        .map(|m| (m["id"].as_str().unwrap().to_string(), m["tokens"].clone(), m["sessions"].as_u64().unwrap(), m["sources"].clone()))
        .collect();
    assert_eq!(
        models,
        vec![
            ("claude-test-5".into(), json!({"input": 44, "output": 492, "cacheRead": 46200, "cacheWrite": 1360, "reasoning": 3}), 6, json!(["claude-code"])),
            ("gpt-test-1".into(), json!({"input": 2500, "output": 410, "cacheRead": 2300, "cacheWrite": 0, "reasoning": 110}), 3, json!(["codex"])),
            ("gpt-test-2".into(), json!({"input": 1000, "output": 110, "cacheRead": 1500, "cacheWrite": 0, "reasoning": 20}), 1, json!(["codex"])),
            ("claude-advisor-1".into(), json!({"input": 700, "output": 20, "cacheRead": 0, "cacheWrite": 0, "reasoning": 0}), 1, json!(["claude-code"])),
        ]
    );

    expect(
        "/rhythm/promptsByWeekdayHour",
        grid(&[(6, 22, 1), (6, 23, 1), (0, 4, 1), (0, 10, 4), (0, 11, 1), (1, 9, 2), (2, 8, 1), (2, 21, 1), (3, 12, 1)]),
    );
    let by_day: Vec<u64> = at(&r, "/rhythm/promptsByDay").as_array().unwrap().iter().map(|d| d["prompts"].as_u64().unwrap()).collect();
    assert_eq!(by_day, [2, 6, 2, 2, 1, 0, 0]);
    expect("/rhythm/promptsByDay/0/date", json!("2026-03-01"));
    expect("/rhythm/busiestDay", json!({"date": "2026-03-02", "prompts": 6}));
    expect("/rhythm/latestNight/at", json!("2026-03-02T04:30:00+00:00"));
    expect("/rhythm/firstPrompt/at", json!("2026-03-01T22:30:00+00:00"));

    expect("/agentWork/presenceWindowMinutes", json!(5));
    expect("/agentWork/minutes", json!(56));
    expect("/agentWork/minutesAlone", json!(35));
    expect("/agentWork/minutesAloneOvernight", json!(0));
    expect("/agentWork/minutesSummed", json!(63));
    let work: Vec<(u64, u64)> =
        at(&r, "/agentWork/byDay").as_array().unwrap().iter().map(|d| (d["minutes"].as_u64().unwrap(), d["minutesAlone"].as_u64().unwrap())).collect();
    assert_eq!(work, [(0, 0), (29, 15), (27, 20), (0, 0), (0, 0), (0, 0), (0, 0)]);
    expect("/agentWork/aloneByWeekdayHour", grid(&[(0, 9, 1), (0, 10, 14), (1, 9, 19), (1, 12, 1)]));
    expect(
        "/agentWork/longestRun",
        json!({"minutes": 20, "minutesAlone": 15, "toolCalls": 2, "source": "codex", "startedAt": "2026-03-03T09:10:07+00:00", "endedAt": "2026-03-03T09:30:20+00:00", "toolKinds": ["agent", "agent"], "projectLabel": "tidepool",
            "toolMix": [{"kind": "agent", "calls": 2}], "endedBy": "quiet", "minutesAloneOvernight": 0, "maxParallel": 3, "route": "codex"}),
    );
    expect("/agentWork/runs/endedBy", json!({"prompt": 3, "stop": 2, "quiet": 9}));
    expect("/agentWork/medianRunMinutes", json!(0.4));
    expect("/timeline/months/0/sources/t3", json!({
        "agentMinutes": 29, "presentMinutes": 14, "longestRunMinutes": 10,
        "longestRunStartedAt": "2026-03-02T10:20:00+00:00", "maxParallel": 1, "activeDays": 3
    }));


    expect(
        "/trust",
        json!({
            "corrections": {"count": 2, "rate": 0.2857, "byDay": [0, 1, 1, 0, 0, 0, 0]},
            "interruptions": {"count": 2, "rate": 0.2857, "byDay": [0, 1, 1, 0, 0, 0, 0]}
        }),
    );

    expect("/fleet/peakParallel", json!({"sessions": 3, "at": "2026-03-03T09:30:04+00:00", "sessionIds": [0, 2, 3], "scripted": 0}));
    expect("/fleet/maxParallelByDay", days(&[0, 2, 3, 0, 0, 0, 0]));
    expect("/fleet/subagentsSpawned", json!(2));
    expect("/fleet/deepestDelegation", json!(2));
    expect(
        "/fleet/peakDay",
        json!({"date": "2026-03-03", "total": 6, "startedByPerson": 1, "startedByAgents": 4, "startedByScript": 1, "startedByUnknown": 0, "sessions": [
            {"id": 0, "start": "2026-03-03T09:00:01+00:00", "end": "2026-03-03T09:40:10+00:00", "source": "codex", "kind": "session", "startedBy": "person", "decidedBy": "rules"},
            {"id": 1, "start": "2026-03-03T09:10:08+00:00", "end": "2026-03-03T09:10:40+00:00", "source": "codex", "kind": "subagent", "startedBy": "agent", "parent": 0, "decidedBy": "structure"},
            {"id": 2, "start": "2026-03-03T09:30:03+00:00", "end": "2026-03-03T09:31:00+00:00", "source": "claude-code", "kind": "session", "startedBy": "agent", "parent": 0, "decidedBy": "structure"},
            {"id": 3, "start": "2026-03-03T09:30:04+00:00", "end": "2026-03-03T09:32:00+00:00", "source": "claude-code", "kind": "session", "startedBy": "agent", "decidedBy": "rules"},
            {"id": 4, "start": "2026-03-03T09:40:30+00:00", "end": "2026-03-03T09:41:00+00:00", "source": "claude-code", "kind": "session", "startedBy": "agent", "parent": 0, "decidedBy": "structure"},
            {"id": 5, "start": "2026-03-03T12:00:01+00:00", "end": "2026-03-03T12:00:10+00:00", "source": "codex", "kind": "session", "startedBy": "script", "decidedBy": "structure"}
        ]}),
    );

    expect("/voices", json!({"person": 7, "agent": 7, "uncertain": 0, "appRecordShare": 0.5}));
    expect(
        "/projects",
        json!([
            {"label": "tidepool", "sessions": 5, "prompts": 2, "minutes": 27, "minutesAlone": 20, "firstActivity": "2026-03-03", "lastActivity": "2026-03-03",
                "sources": ["claude-code", "codex"],
                "stack": ["typescript"], "toolMix": [{"kind":"shell","calls":3},{"kind":"agent","calls":3},{"kind":"read","calls":1},{"kind":"edit","calls":1},{"kind":"search","calls":1}],
                "shipping": {"commitsByAgents":1,"pullRequestsOpened":1,"testRuns":1,"filesEdited":2}},
            {"label": "moonbase", "sessions": 2, "prompts": 5, "minutes": 29, "minutesAlone": 15, "firstActivity": "2026-03-02", "lastActivity": "2026-03-02",
                "sources": ["claude-code"],
                "stack": ["rust"], "toolMix": [{"kind":"shell","calls":4},{"kind":"edit","calls":2},{"kind":"read","calls":1},{"kind":"search","calls":1},{"kind":"agent","calls":1}],
                "shipping": {"commitsByAgents":0,"pullRequestsOpened":0,"testRuns":1,"filesEdited":1}}
        ]),
    );
    expect("/shipping", json!({"commitsByAgents": 1, "pullRequestsOpened": 1, "testRuns": 2, "filesEdited": 3}));

    expect("/archetype/id", json!("polyglot"));
    expect("/archetype/evidence", json!([{"label": "Model families", "value": "claude, gpt"}, {"label": "Sources in steady use", "value": "2"}]));
    let scores = at(&r, "/archetype/scores").as_array().unwrap();
    let ids: Vec<&str> = scores.iter().map(|s| s["id"].as_str().unwrap()).collect();
    assert_eq!(ids.len(), 8);
    assert_eq!(&ids[..2], ["polyglot", "delegator"]);
    assert_eq!((scores[0]["score"].clone(), scores[1]["score"].clone()), (json!(0.75), json!(0.733)));
    assert!(scores.windows(2).all(|w| w[0]["score"].as_f64() >= w[1]["score"].as_f64()));

    let keys: Vec<&String> = r.as_object().unwrap().keys().collect();
    for gone in ["modelTimeline", "autonomy", "voice", "tools", "shellCommands", "languages", "awards"] {
        assert!(!keys.iter().any(|k| *k == gone), "v0 field {gone} is still written");
    }
}

#[test]
fn rules_alone_without_the_app_record() {
    let r = scan("rules", &["--no-app-record"]).recap;
    let expect = |ptr: &str, want: Value| assert_eq!(at(&r, ptr), &want, "{ptr}");
    expect("/engine/homesFound", json!(2));
    expect("/totals/prompts", json!(13));
    expect("/totals/agentStartedSessions", json!(4));
    expect("/totals/scriptedSessions", json!(1));
    expect("/coverage/promptsWithoutSession", json!(4));
    let by_day: Vec<u64> = at(&r, "/rhythm/promptsByDay").as_array().unwrap().iter().map(|d| d["prompts"].as_u64().unwrap()).collect();
    assert_eq!(by_day, [2, 8, 2, 1, 0, 0, 0], "session 1111's seven prompts by the rules; no T3 prompts");
    expect("/agentWork/minutesAlone", json!(28));
    let work: Vec<u64> = at(&r, "/agentWork/byDay").as_array().unwrap().iter().map(|d| d["minutesAlone"].as_u64().unwrap()).collect();
    assert_eq!(&work[..3], [0, 8, 20]);
    expect("/voices", json!({"person": 9, "agent": 6, "uncertain": 1, "appRecordShare": 0.0}));
    expect("/trust/corrections/rate", json!(0.2222));
    assert!(at(&r, "/sources").as_array().unwrap().iter().all(|s| s["id"] != "t3"));
}

#[test]
fn classification_names_the_tier_for_every_session() {
    let run = scan("classification", &[]);
    let mut rows: Vec<Value> = run.classification["sessions"].as_array().unwrap().clone();
    rows.sort_by_key(|r| r["sessionId"].as_str().unwrap().to_string());
    let got: Vec<(String, String, String, String, String, Value, Value, Value)> = rows
        .iter()
        .map(|r| {
            let s = |k: &str| r[k].as_str().unwrap_or("-").to_string();
            (s("sessionId")[..8].to_string(), s("kind"), s("startedBy"), s("decidedBy"), s("rulesRule"), r["appStartedBy"].clone(), r["prompts"].clone(), r["voices"].clone())
        })
        .collect();
    let row = |id: &str, kind: &str, start: &str, tier: &str, rule: &str, app: Value, prompts: u64, voices: [u64; 3]| {
        (id.to_string(), kind.to_string(), start.to_string(), tier.to_string(), rule.to_string(), app, json!(prompts), json!(voices))
    };
    assert_eq!(
        got,
        vec![
            row("11111111", "session", "person", "app-record", "no agent rule matched", json!("person"), 4, [4, 1, 0]),
            row("22222222", "session", "agent", "app-record", "orchestrator brief", json!("agent"), 1, [1, 1, 0]),
            row("33333333", "session", "person", "rules", "no agent rule matched", Value::Null, 2, [2, 0, 0]),
            row("44444444", "subagent", "agent", "structure", "subagent source", Value::Null, 0, [0, 1, 0]),
            row("55555555", "session", "script", "structure", "script client", Value::Null, 0, [0, 0, 0]),
            row("66666666", "session", "agent", "structure", "first message sent by another agent", Value::Null, 0, [0, 1, 0]),
            row("77777777", "session", "agent", "structure", "first message sent by another agent", Value::Null, 0, [0, 1, 0]),
            row("88888888", "session", "agent", "rules", "opened just after an agent's message tool call", Value::Null, 0, [0, 1, 0]),
            row("agent-a1", "subagent", "agent", "structure", "subagent file", Value::Null, 0, [0, 1, 0]),
        ]
    );
}

#[test]
fn canaries_never_reach_the_recap() {
    for (tag, how) in [("canary-app", vec![]), ("canary-rules", vec!["--no-app-record"])] {
        let run = scan(tag, &how);
        for (what, text) in [("recap", &run.text), ("classification", &run.class_text)] {
            assert!(!text.contains("CANARY"), "{what}: a marker from a message, history, paste, tool output, file or T3's record leaked");
            assert!(!text.contains("/Users/"), "{what}: an absolute path leaked");
            for prompt in ["fix the login", "not what I asked", "parser crate", "rename the footer", "hello there", "Profile the export", "make it blue", "is this right"] {
                assert!(!text.contains(prompt), "{what}: prompt text leaked: {prompt}");
            }
        }
    }
}

/// A Claude Code home with prompt history and no transcripts, as Claude Code leaves most people's older months, is
/// the Open Sky and says its records are gone. fixtures/edge/expired-records.json is this scan, for the story and
/// share files to play; regenerate it as fixtures/README.md says when this answer changes.
#[test]
fn expired_records_are_the_open_sky() {
    let repo = PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("run through cargo test")).join("..");
    let tmp = scratch("expired");
    fs::create_dir_all(&tmp).unwrap();
    let out = tmp.join("recap.json");
    let claude = tmp.join("claude");
    copy_dir(&repo.join("fixtures/expired-home/claude"), &claude);
    let status = Command::new(env!("CARGO_BIN_EXE_wrapped"))
        .env("TZ", "UTC")
        .env("HOME", &tmp)
        .env("USERPROFILE", &tmp)
        .env("WYWO_TEST_HOME", &tmp)
        .env_remove("CLAUDE_CONFIG_DIR")
        .env_remove("CODEX_HOME")
        .env_remove("T3CODE_HOME")
        .args(["scan", "--quiet", "--only-dirs", "--from", "2026-01-01", "--to", "2026-11-23", "--claude-dir"])
        .arg(claude)
        .arg("--out")
        .arg(&out)
        .status()
        .unwrap();
    assert!(status.success());
    let r: Value = serde_json::from_slice(&fs::read(&out).unwrap()).unwrap();
    assert_eq!(at(&r, "/agentWork/minutes"), &json!(0));
    assert_eq!(at(&r, "/archetype/id"), &json!("open-sky"));
    assert_eq!(at(&r, "/archetype/evidence"), &json!([{"label": "Prompts", "value": "283"}, {"label": "Active days", "value": "94"}, {"label": "Agent records", "value": "gone"}]));
    let kept: Value = serde_json::from_slice(&fs::read(repo.join("fixtures/edge/expired-records.json")).unwrap()).unwrap();
    for ptr in ["/archetype", "/totals", "/coverage", "/rhythm", "/agentWork", "/fleet", "/trust", "/timeline"] {
        assert_eq!(at(&kept, ptr), at(&r, ptr), "fixtures/edge/expired-records.json{ptr} is not what the engine writes");
    }
    let _ = fs::remove_dir_all(&tmp);
}

/// Codex on Windows, as its rollouts record it (`fixtures/windows/codex`): each command under the shell Codex
/// chose (`pwsh.exe -Command`, `powershell.exe -NoProfile -Command`, `cmd.exe /c`), the wrappers and Windows
/// executable names an agent writes inside the script, and sessions in Windows' temp folders.
#[test]
fn codex_on_windows() {
    let (r, text) = scan_codex("windows/codex", "2026-03-01", "2026-03-07");
    assert_eq!(at(&r, "/totals/sessions"), &json!(3));
    assert_eq!(at(&r, "/shipping"), &json!({"commitsByAgents": 3, "pullRequestsOpened": 1, "testRuns": 3, "filesEdited": 0}));
    let mut labels: Vec<&str> = at(&r, "/projects").as_array().unwrap().iter().map(|p| p["label"].as_str().unwrap()).collect();
    labels.sort();
    assert_eq!((labels, at(&r, "/totals/projects")), (vec!["tidepool"], &json!(1)), "Windows temp folders are excluded from named projects");
    assert!(!text.contains("CANARY") && !text.contains("Users"), "no marker and no Windows path in the recap");
}

/// Codex's legacy history (`fixtures/legacy`), where a command is only a `function_call` (`shell`, `container.exec`,
/// `shell_command`, `exec_command`) or a `local_shell_call`, and an edit only an `apply_patch` call or a
/// `patch_apply_end`; and a thread migrated from it to paginated history and resumed there, whose later commands are
/// both a call and a `CommandExecution` item with the call's id, and count once.
#[test]
fn codex_legacy_history() {
    let cases = [
        ("macos", json!({"commitsByAgents": 2, "pullRequestsOpened": 1, "testRuns": 2, "filesEdited": 5}), 11),
        ("windows", json!({"commitsByAgents": 2, "pullRequestsOpened": 1, "testRuns": 3, "filesEdited": 3}), 8),
        ("mixed", json!({"commitsByAgents": 2, "pullRequestsOpened": 1, "testRuns": 3, "filesEdited": 1}), 7),
    ];
    for (home, shipping, tool_calls) in cases {
        let (r, text) = scan_codex(&format!("legacy/{home}/codex"), "2026-01-01", "2026-11-23");
        assert_eq!((home, at(&r, "/shipping")), (home, &shipping));
        assert_eq!((home, at(&r, "/totals/toolCalls")), (home, &json!(tool_calls)));
        assert_eq!((home, at(&r, "/totals/sessions")), (home, &json!(1)));
        assert!(!text.contains("CANARY") && !text.contains("Users"), "{home}: no marker and no path in the recap");
    }
}

fn scan_codex(dir: &str, from: &str, to: &str) -> (Value, String) {
    let root = PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("run through cargo test")).join("fixtures").join(dir);
    let tmp = scratch("codex");
    fs::create_dir_all(&tmp).unwrap();
    let out = tmp.join("recap.json");
    let codex = tmp.join("codex");
    copy_dir(&root, &codex);
    let status = Command::new(env!("CARGO_BIN_EXE_wrapped"))
        .env("TZ", "UTC")
        .env("HOME", &tmp)
        .env("USERPROFILE", &tmp)
        .env("WYWO_TEST_HOME", &tmp)
        .env_remove("CLAUDE_CONFIG_DIR")
        .env_remove("CODEX_HOME")
        .env_remove("T3CODE_HOME")
        .args(["scan", "--quiet", "--only-dirs", "--from", from, "--to", to, "--codex-dir"])
        .arg(codex)
        .arg("--out")
        .arg(&out)
        .status()
        .unwrap();
    assert!(status.success());
    let text = fs::read_to_string(&out).unwrap();
    let _ = fs::remove_dir_all(&tmp);
    (serde_json::from_str(&text).unwrap(), text)
}

#[test]
fn non_activity_and_corrupt_lines_never_inflate_counts() {
    let root = PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("run through cargo test")).join("fixtures/non-activity");
    let tmp = scratch("non-activity");
    let home = tmp.join("home");
    copy_dir(&root.join("claude"), &home.join(".claude"));
    copy_dir(&root.join("codex"), &home.join(".codex"));
    let out = tmp.join("recap.json");
    let status = Command::new(env!("CARGO_BIN_EXE_wrapped"))
        .env("TZ", "UTC")
        .env("HOME", &home)
        .env("USERPROFILE", &home)
        .env("WYWO_TEST_HOME", &home)
        .env_remove("CLAUDE_CONFIG_DIR")
        .env_remove("CODEX_HOME")
        .env_remove("T3CODE_HOME")
        .args(["scan", "--quiet", "--only-dirs", "--from", "2026-03-01", "--to", "2026-03-07"])
        .arg("--claude-dir")
        .arg(home.join(".claude"))
        .arg("--codex-dir")
        .arg(home.join(".codex"))
        .arg("--out")
        .arg(&out)
        .status()
        .unwrap();
    assert!(status.success());
    let text = fs::read_to_string(&out).unwrap();
    let _ = fs::remove_dir_all(&tmp);
    assert!(!text.contains("CANARY"));
    let mut got: Value = serde_json::from_str(&text).unwrap();
    let mut want: Value = serde_json::from_slice(&fs::read(root.join("golden.json")).unwrap()).unwrap();
    assert_eq!(at(&got, "/agentWork/minutes"), &json!(5));
    assert_eq!(at(&got, "/agentWork/minutesAlone"), &json!(0));
    assert_eq!(at(&got, "/totals/prompts"), &json!(2));
    assert_eq!(at(&got, "/totals/sessions"), &json!(2));
    got["generatedAt"] = json!("");
    want["generatedAt"] = json!("");
    got["engine"]["scanMs"] = json!(0);
    want["engine"]["scanMs"] = json!(0);
    // The version moves with every release; what this fixture pins is what the engine counts.
    got["engine"]["version"] = json!("");
    want["engine"]["version"] = json!("");
    assert_eq!(got, want, "non-activity/golden.json does not match what the engine writes");
}
