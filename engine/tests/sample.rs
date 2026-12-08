//! The `--sample` rows do not depend on which scan thread finishes first.

use serde_json::Value;
use std::fs;
use std::path::Path;
use std::process::Command;

fn transcript(id: &str, reply: &str, pad: usize) -> String {
    let lines = [
        format!(r#"{{"type":"assistant","message":{{"role":"assistant","model":"claude-opus-4-6","id":"{id}-reply","content":[{{"type":"text","text":"{reply}"}}]}},"timestamp":"2026-03-02T10:00:00Z","sessionId":"{id}","uuid":"{id}-reply"}}"#),
        format!(r#"{{"type":"user","message":{{"role":"user","content":"show me the tests"}},"uuid":"copied-prompt-uuid","timestamp":"2026-03-02T10:01:00Z","sessionId":"{id}"}}"#),
        format!(r#"{{"ignored":"{}"}}"#, "x".repeat(pad)),
    ];
    lines.join("\n") + "\n"
}

/// The recap and sample, with the run's clock and duration taken out.
fn scan(dir: &Path, threads: usize) -> String {
    let out = Command::new(env!("CARGO_BIN_EXE_wrapped"))
        .args(["scan", "--only-dirs", "--from", "2026-03-01", "--to", "2026-03-04", "--out", "-", "--no-app-record", "--sample", "--quiet"])
        .arg("--threads")
        .arg(threads.to_string())
        .arg("--claude-dir")
        .arg(dir)
        .env("HOME", dir)
        .env_remove("CLAUDE_CONFIG_DIR")
        .env_remove("CODEX_HOME")
        .env_remove("T3CODE_HOME")
        .output()
        .unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    let mut out: Value = serde_json::from_slice(&out.stdout).unwrap();
    out["recap"].as_object_mut().unwrap().remove("generatedAt");
    out["recap"]["engine"].as_object_mut().unwrap().remove("scanMs");
    out.to_string()
}

#[test]
fn a_prompt_in_two_files_keeps_the_context_of_the_earlier_job_on_any_thread_count() {
    let dir = std::env::temp_dir().join(format!("wrapped-sample-order-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    // The larger file comes first in the job order.
    fs::write(dir.join("00000001-1111-4111-8111-111111111111.jsonl"), transcript("00000001-1111-4111-8111-111111111111", "First context, from the smaller copy", 200)).unwrap();
    fs::write(dir.join("00000002-1111-4111-8111-111111111111.jsonl"), transcript("00000002-1111-4111-8111-111111111111", "Second context, from the larger copy", 8192)).unwrap();
    for i in 0..32 {
        fs::write(dir.join(format!("00{:06}-1111-4111-8111-111111111111.jsonl", i + 100)), "{}\n").unwrap();
    }
    let want = scan(&dir, 1);
    let got: Value = serde_json::from_str(&want).unwrap();
    let row = got["sample"].as_array().unwrap().iter().find(|r| r["text"] == "show me the tests").expect("the prompt is sampled");
    assert!(row["context"].as_str().unwrap().contains("Second context"), "{row}");
    for threads in [1, 2, 8] {
        for _ in 0..3 {
            assert_eq!(scan(&dir, threads), want, "{threads} threads");
        }
    }
    fs::remove_dir_all(&dir).unwrap();
}

/// A Claude Code session: one prompt at `start` minutes past 10:00, then a tool call every two minutes for `minutes`.
fn claude_session(id: &str, model: &str, start: u32, minutes: u32, prompt: &str) -> String {
    let at = |m: u32| format!("2026-03-02T{:02}:{:02}:00Z", 10 + m / 60, m % 60);
    let mut lines = vec![format!(r#"{{"type":"user","message":{{"role":"user","content":"{prompt}"}},"uuid":"{id}-u","timestamp":"{}","sessionId":"{id}","cwd":"/Users/test/code/app"}}"#, at(start))];
    for k in (1..=minutes).step_by(2) {
        lines.push(format!(r#"{{"type":"assistant","message":{{"role":"assistant","model":"{model}","id":"{id}-{k}","content":[{{"type":"tool_use","id":"t{k}","name":"Bash","input":{{"command":"ls"}}}}],"usage":{{"input_tokens":1,"output_tokens":1}}}},"timestamp":"{}","sessionId":"{id}","uuid":"{id}-a{k}"}}"#, at(start + k)));
    }
    lines.join("\n") + "\n"
}

fn scan_routes(dir: &Path, pi_route: &str) -> String {
    let out = Command::new(env!("CARGO_BIN_EXE_wrapped"))
        .args(["scan", "--only-dirs", "--from", "2026-03-01", "--to", "2026-03-04", "--out", "-", "--no-app-record", "--sample", "--quiet", "--pi-route", pi_route])
        .arg("--claude-dir")
        .arg(dir.join("claude"))
        .arg("--pi-dir")
        .arg(dir.join(".pi"))
        .env("HOME", dir)
        .env("TZ", "UTC")
        .env_remove("CLAUDE_CONFIG_DIR")
        .env_remove("CODEX_HOME")
        .env_remove("T3CODE_HOME")
        .output()
        .unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    let out: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert!(!out["recap"].to_string().contains("CANARY"), "the recap holds nothing typed");
    let mut rest = out.as_object().unwrap().clone();
    rest.remove("recap");
    Value::Object(rest).to_string()
}

/// Claude's dossier quotes Claude's own sessions. A stretch a session on another provider's model worked in is left
/// out whole, and a Pi session reaches Claude only when the person routes Pi by model family.
#[test]
fn a_dossier_holds_only_its_own_route() {
    let dir = std::env::temp_dir().join(format!("wrapped-dossier-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(dir.join("claude")).unwrap();
    fs::write(dir.join("claude/00000001-1111-4111-8111-111111111111.jsonl"), claude_session("00000001-1111-4111-8111-111111111111", "claude-opus-4-6", 0, 50, "CANARY-OWN refactor the parser")).unwrap();
    fs::write(dir.join("claude/00000002-1111-4111-8111-111111111111.jsonl"), claude_session("00000002-1111-4111-8111-111111111111", "claude-opus-4-6", 120, 50, "CANARY-SHARED tidy the docs")).unwrap();
    fs::write(dir.join("claude/00000003-1111-4111-8111-111111111111.jsonl"), claude_session("00000003-1111-4111-8111-111111111111", "kimi-k2", 125, 40, "CANARY-PROXY other provider")).unwrap();
    let pi = dir.join(".pi/agent/sessions/--Users-test-code-app--");
    fs::create_dir_all(&pi).unwrap();
    fs::write(pi.join("2026-03-02T15-00-00-000Z_55555555-5555-4555-8555-555555555555.jsonl"), [
        r#"{"type":"session","version":3,"id":"55555555-5555-4555-8555-555555555555","timestamp":"2026-03-02T15:00:00.000Z","cwd":"/Users/test/code/app"}"#,
        r#"{"type":"model_change","id":"m1","timestamp":"2026-03-02T15:00:00.100Z","provider":"anthropic","modelId":"claude-sonnet-4-5"}"#,
        r#"{"type":"message","id":"u1","timestamp":"2026-03-02T15:00:01.000Z","message":{"role":"user","content":"CANARY-PI fix the build"}}"#,
        r#"{"type":"message","id":"a1","timestamp":"2026-03-02T15:00:30.000Z","message":{"role":"assistant","content":[{"type":"text","text":"done"}],"usage":{"input":1,"output":1},"stopReason":"stop"}}"#,
    ].join("\n") + "\n").unwrap();

    let direct = scan_routes(&dir, "direct");
    let dossiers = serde_json::from_str::<Value>(&direct).unwrap()["dossiers"].to_string();
    assert!(dossiers.contains("CANARY-OWN"), "the session's own agent reads it in its dossier");
    assert!(!dossiers.contains("CANARY-SHARED"), "a stretch another provider's session worked in is left out whole");
    assert!(!direct.contains("CANARY-PROXY"), "a session on another provider's model goes to no one");
    assert!(!direct.contains("CANARY-PI"), "no Pi record proves its route, so direct sends Pi to no one");
    assert!(!scan_routes(&dir, "off").contains("CANARY-PI"));
    let family = scan_routes(&dir, "family");
    let routed: Value = serde_json::from_str(&family).unwrap();
    assert!(routed["sample"].as_array().unwrap().iter().any(|r| r["agent"] == "claude" && r["text"].as_str().unwrap().contains("CANARY-PI")), "family routes a Pi session on Claude models to claude");
    fs::remove_dir_all(&dir).unwrap();
}

/// A Claude Code session with `n` prompts, each answered.
fn claude_prompts(id: &str, n: usize) -> String {
    let at = |i: usize| format!("2026-03-02T{:02}:{:02}:{:02}Z", 10 + i / 3600, i / 60 % 60, i % 60);
    (0..n).flat_map(|i| [
        format!(r#"{{"type":"user","message":{{"role":"user","content":"claude prompt {i}"}},"uuid":"{id}-u{i}","timestamp":"{}","sessionId":"{id}","cwd":"/Users/test/code/app"}}"#, at(2 * i)),
        format!(r#"{{"type":"assistant","message":{{"role":"assistant","model":"claude-opus-4-6","id":"{id}-a{i}","content":[{{"type":"text","text":"ok"}}],"usage":{{"input_tokens":1,"output_tokens":1}}}},"timestamp":"{}","sessionId":"{id}","uuid":"{id}-a{i}"}}"#, at(2 * i + 1)),
    ]).collect::<Vec<_>>().join("\n") + "\n"
}

/// A Pi session with `n` prompts, every call on `model`.
fn pi_prompts(id: &str, provider: &str, model: &str, n: usize) -> String {
    let at = |i: usize| format!("2026-03-02T{:02}:{:02}:{:02}.000Z", 14 + i / 3600, i / 60 % 60, i % 60);
    let mut lines = vec![
        format!(r#"{{"type":"session","version":3,"id":"{id}","timestamp":"2026-03-02T14:00:00.000Z","cwd":"/Users/test/code/app"}}"#),
        format!(r#"{{"type":"model_change","id":"m0","timestamp":"2026-03-02T14:00:00.000Z","provider":"{provider}","modelId":"{model}"}}"#),
    ];
    for i in 0..n {
        lines.push(format!(r#"{{"type":"message","id":"u{i}","timestamp":"{}","message":{{"role":"user","content":"pi prompt {i}"}}}}"#, at(2 * i + 1)));
        lines.push(format!(r#"{{"type":"message","id":"a{i}","timestamp":"{}","message":{{"role":"assistant","content":[{{"type":"text","text":"ok"}}],"usage":{{"input":1,"output":1}},"stopReason":"stop"}}}}"#, at(2 * i + 2)));
    }
    lines.join("\n") + "\n"
}

/// The sample rows of a family-routed scan that asks only `agents`.
fn family_sample(dir: &Path, agents: &[&str]) -> Vec<Value> {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_wrapped"));
    cmd.args(["scan", "--only-dirs", "--from", "2026-03-01", "--to", "2026-03-04", "--out", "-", "--no-app-record", "--quiet", "--pi-route", "family"])
        .arg("--claude-dir").arg(dir.join("claude"))
        .arg("--pi-dir").arg(dir.join(".pi"))
        .env("HOME", dir).env("TZ", "UTC")
        .env_remove("CLAUDE_CONFIG_DIR").env_remove("CODEX_HOME").env_remove("T3CODE_HOME");
    for agent in agents {
        cmd.args(["--sample-agent", agent]);
    }
    let out = cmd.output().unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    let out: Value = serde_json::from_slice(&out.stdout).unwrap();
    out["sample"].as_array().unwrap().clone()
}

/// The sample holds 600 prompts of the agents asked. A Pi session routed to an agent not asked takes none of them, so
/// the agent asked still gets a full sample; asked too, that agent's Pi prompts share the 600 with the rest.
#[test]
fn a_pi_session_routed_to_an_agent_not_asked_takes_no_place_in_the_sample() {
    let dir = std::env::temp_dir().join(format!("wrapped-sample-cap-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(dir.join("claude")).unwrap();
    let id = "00000001-1111-4111-8111-111111111111";
    fs::write(dir.join(format!("claude/{id}.jsonl")), claude_prompts(id, 700)).unwrap();
    let pi = dir.join(".pi/agent/sessions/--Users-test-code-app--");
    fs::create_dir_all(&pi).unwrap();
    let pid = "66666666-6666-4666-8666-666666666666";
    fs::write(pi.join(format!("2026-03-02T14-00-00-000Z_{pid}.jsonl")), pi_prompts(pid, "openai", "gpt-5.3-codex", 700)).unwrap();

    let claude = family_sample(&dir, &["claude"]);
    assert_eq!(claude.len(), 600, "claude gets a full sample of its own prompts");
    assert!(claude.iter().all(|r| r["agent"] == "claude" && r["text"].as_str().unwrap().starts_with("claude prompt")));

    let both = family_sample(&dir, &["claude", "codex"]);
    assert_eq!(both.len(), 600);
    let routed = both.iter().filter(|r| r["text"].as_str().unwrap().starts_with("pi prompt")).collect::<Vec<_>>();
    assert!(!routed.is_empty() && routed.iter().all(|r| r["agent"] == "codex"), "a Pi session on GPT models is codex's to judge");
    fs::remove_dir_all(&dir).unwrap();
}

/// A Pi session whose calls named both families is no one agent's, so under the family route it goes to neither.
#[test]
fn a_pi_session_on_both_families_goes_to_no_agent() {
    let dir = std::env::temp_dir().join(format!("wrapped-sample-mixed-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(dir.join("claude")).unwrap();
    let pi = dir.join(".pi/agent/sessions/--Users-test-code-app--");
    fs::create_dir_all(&pi).unwrap();
    let pid = "77777777-7777-4777-8777-777777777777";
    fs::write(pi.join(format!("2026-03-02T14-00-00-000Z_{pid}.jsonl")), [
        format!(r#"{{"type":"session","version":3,"id":"{pid}","timestamp":"2026-03-02T14:00:00.000Z","cwd":"/Users/test/code/app"}}"#),
        r#"{"type":"model_change","id":"m1","timestamp":"2026-03-02T14:00:00.100Z","provider":"anthropic","modelId":"claude-sonnet-4-5"}"#.into(),
        r#"{"type":"message","id":"u1","timestamp":"2026-03-02T14:00:01.000Z","message":{"role":"user","content":"pi prompt one"}}"#.into(),
        r#"{"type":"message","id":"a1","timestamp":"2026-03-02T14:00:30.000Z","message":{"role":"assistant","content":[{"type":"text","text":"ok"}],"usage":{"input":1,"output":1},"stopReason":"stop"}}"#.into(),
        r#"{"type":"model_change","id":"m2","timestamp":"2026-03-02T14:01:00.000Z","provider":"openai","modelId":"gpt-5.3-codex"}"#.into(),
        r#"{"type":"message","id":"u2","timestamp":"2026-03-02T14:01:01.000Z","message":{"role":"user","content":"pi prompt two"}}"#.into(),
        r#"{"type":"message","id":"a2","timestamp":"2026-03-02T14:01:30.000Z","message":{"role":"assistant","content":[{"type":"text","text":"ok"}],"usage":{"input":1,"output":1},"stopReason":"stop"}}"#.into(),
    ].join("\n") + "\n").unwrap();
    // The same session on one family is routed, so the scan reads it and only the mix keeps it back.
    let one = dir.join(".pi-one/agent/sessions/--Users-test-code-app--");
    fs::create_dir_all(&one).unwrap();
    fs::write(one.join(format!("2026-03-02T14-00-00-000Z_{pid}.jsonl")), pi_prompts(pid, "anthropic", "claude-sonnet-4-5", 2)).unwrap();
    let mixed = family_sample(&dir, &["claude", "codex"]);
    assert!(mixed.iter().all(|r| !r["text"].as_str().unwrap().starts_with("pi prompt")), "{mixed:?}");
    fs::rename(dir.join(".pi"), dir.join(".pi-mixed")).unwrap();
    fs::rename(dir.join(".pi-one"), dir.join(".pi")).unwrap();
    assert!(family_sample(&dir, &["claude", "codex"]).iter().any(|r| r["agent"] == "claude" && r["text"].as_str().unwrap().starts_with("pi prompt")));
    fs::remove_dir_all(&dir).unwrap();
}
