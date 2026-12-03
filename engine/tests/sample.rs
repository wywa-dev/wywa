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
