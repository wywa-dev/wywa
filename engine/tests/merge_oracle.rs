//! Merge oracle, privacy, timezone, clipping, validation, and mutation-sensitive
//! tests for multi-machine export & import.
//!
//! All data is synthetic and written inside temporary directories with HOME isolated.

use rusqlite::Connection;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicUsize, Ordering};

const TEST_SALT: &str = "0123456789abcdef0123456789abcdef";

fn bin() -> &'static str {
    env!("CARGO_BIN_EXE_wrapped")
}

fn scratch(label: &str) -> PathBuf {
    static N: AtomicUsize = AtomicUsize::new(0);
    let dir = std::env::temp_dir().join(format!(
        "wrapped-merge-{}-{}-{label}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn run_wrapped_env(home: &Path, args: &[&str], tz: &str) -> Output {
    let mut cmd = Command::new(bin());
    cmd.env("HOME", home)
        .env("USERPROFILE", home)
        .env("XDG_CONFIG_HOME", home.join(".config"))
        .env("XDG_DATA_HOME", home.join(".local/share"))
        .env("TZ", tz)
        .env_remove("CLAUDE_CONFIG_DIR")
        .env_remove("CODEX_HOME")
        .env_remove("T3CODE_HOME")
        .env_remove("PI_CODING_AGENT_DIR")
        .env_remove("PI_CODING_AGENT_SESSION_DIR")
        .env_remove("WYWO_TEST_HOME")
        .args(args);
    cmd.output().expect("wrapped should launch")
}

fn run_wrapped(home: &Path, args: &[&str]) -> Output {
    run_wrapped_env(home, args, "UTC")
}

/// Strips volatile scan timing / byte / file / generatedAt / machine-count fields (including per-source machine counts)
/// so two recaps can be compared field-for-field.
fn strip_volatile(v: &mut Value) {
    v["generatedAt"] = Value::Null;
    v["engine"]["scanMs"] = Value::Null;
    v["engine"]["bytesRead"] = Value::Null;
    v["engine"]["filesRead"] = Value::Null;
    if let Some(eng) = v["engine"].as_object_mut() {
        eng.remove("machines");
    }
    if let Some(sources) = v["sources"].as_array_mut() {
        for s in sources.iter_mut().filter_map(|s| s.as_object_mut()) {
            s.remove("machinesWithRecords");
            s.remove("machinesWithoutRecords");
        }
    }
}

fn write_file(path: &Path, content: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, content).unwrap();
}

fn claude_session_lines(sid: &str, cwd: &str, start_hour: u32, prompt_text: &str, edit_file: &str, cmd_text: &str) -> String {
    let t0 = format!("2026-03-02T{start_hour:02}:00:00.000Z");
    let t1 = format!("2026-03-02T{start_hour:02}:01:00.000Z");
    let t2 = format!("2026-03-02T{start_hour:02}:08:00.000Z");
    let t3 = format!("2026-03-02T{start_hour:02}:14:00.000Z");
    let u1 = format!("{sid}-u1");
    let a1 = format!("{sid}-a1");
    let a2 = format!("{sid}-a2");
    format!(
        concat!(
            r#"{{"type":"user","timestamp":"{t0}","cwd":"{cwd}","sessionId":"{sid}","uuid":"{u1}","message":{{"role":"user","content":"{prompt_text}"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"{t1}","cwd":"{cwd}","sessionId":"{sid}","uuid":"{a1}","message":{{"id":"msg-{a1}","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"Working on it CANARY_REPLY_{sid}"}},{{"type":"tool_use","id":"tu1-{sid}","name":"Edit","input":{{"file_path":"{edit_file}","old_string":"CANARY_ARG_OLD","new_string":"CANARY_ARG_NEW"}}}}],"usage":{{"input_tokens":500,"output_tokens":200,"cache_read_input_tokens":100,"cache_creation_input_tokens":50}}}}}}"#, "\n",
            r#"{{"type":"user","timestamp":"{t2}","cwd":"{cwd}","sessionId":"{sid}","uuid":"tr1-{sid}","message":{{"role":"user","content":[{{"type":"tool_result","tool_use_id":"tu1-{sid}","content":"edited ok"}}]}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"{t2}","cwd":"{cwd}","sessionId":"{sid}","uuid":"{a2}","message":{{"id":"msg-{a2}","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"tool_use","id":"tu2-{sid}","name":"Bash","input":{{"command":"{cmd_text}"}}}}],"usage":{{"input_tokens":300,"output_tokens":120,"cache_read_input_tokens":50,"cache_creation_input_tokens":0}}}}}}"#, "\n",
            r#"{{"type":"user","timestamp":"{t3}","cwd":"{cwd}","sessionId":"{sid}","uuid":"tr2-{sid}","message":{{"role":"user","content":[{{"type":"tool_result","tool_use_id":"tu2-{sid}","content":"tests passed"}}]}}}}"#, "\n",
        ),
        t0 = t0, t1 = t1, t2 = t2, t3 = t3, cwd = cwd, sid = sid, u1 = u1, a1 = a1, a2 = a2,
        prompt_text = prompt_text, edit_file = edit_file, cmd_text = cmd_text,
    )
}

fn codex_session_lines(sid: &str, cwd: &str, day: u32, start_hour: u32, start_min: u32, prompt_text: &str, edit_file: &str) -> String {
    let t0 = format!("2026-03-{day:02}T{start_hour:02}:{start_min:02}:00.000Z");
    let t1 = format!("2026-03-{day:02}T{start_hour:02}:{:02}:00.000Z", start_min + 2);
    let t2 = format!("2026-03-{day:02}T{start_hour:02}:{:02}:00.000Z", start_min + 12);
    format!(
        concat!(
            r#"{{"timestamp":"{t0}","type":"session_meta","payload":{{"id":"{sid}","timestamp":"{t0}","cwd":"{cwd}","originator":"codex_cli_rs","source":"cli","git":{{"repository_url":"https://github.com/example/lantern.git"}}}}}}"#, "\n",
            r#"{{"timestamp":"{t0}","type":"event_msg","payload":{{"type":"user_message","message":"{prompt_text}"}}}}"#, "\n",
            r#"{{"timestamp":"{t1}","type":"turn_context","payload":{{"cwd":"{cwd}","model":"gpt-5.3-codex"}}}}"#, "\n",
            r#"{{"timestamp":"{t1}","type":"response_item","payload":{{"type":"function_call","name":"apply_patch","arguments":"*** Begin Patch\n*** Update File: {edit_file}\n@@\n-old\n+new\n*** End Patch","call_id":"call-{sid}"}}}}"#, "\n",
            r#"{{"timestamp":"{t2}","type":"response_item","payload":{{"type":"function_call_output","call_id":"call-{sid}","output":"Success. Updated the following files:\nM {edit_file}"}}}}"#, "\n",
            r#"{{"timestamp":"{t2}","type":"event_msg","payload":{{"type":"token_count","info":{{"total_token_usage":{{"input_tokens":800,"cached_input_tokens":200,"output_tokens":300,"reasoning_output_tokens":100}}}}}}}}"#, "\n",
        ),
        t0 = t0, t1 = t1, t2 = t2, sid = sid, cwd = cwd, prompt_text = prompt_text, edit_file = edit_file,
    )
}

fn pi_session_lines(sid: &str, cwd: &str, day: u32, hour: u32, min: u32, prompt_text: &str) -> String {
    let t0 = format!("2026-03-{day:02}T{hour:02}:{min:02}:00.000Z");
    let t1 = format!("2026-03-{day:02}T{hour:02}:{min:02}:05.000Z");
    let t2 = format!("2026-03-{day:02}T{hour:02}:{:02}:00.000Z", min + 3);
    let t3 = format!("2026-03-{day:02}T{hour:02}:{:02}:00.000Z", min + 6);
    format!(
        concat!(
            r#"{{"type":"session","version":3,"id":"{sid}","timestamp":"{t0}","cwd":"{cwd}"}}"#, "\n",
            r#"{{"type":"message","id":"m1-{sid}","timestamp":"{t1}","message":{{"role":"user","content":"{prompt_text}"}}}}"#, "\n",
            r#"{{"type":"message","id":"m2-{sid}","timestamp":"{t2}","message":{{"role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"working"}}],"usage":{{"input":200,"output":75,"cacheRead":25,"cacheWrite":10}}}}}}"#, "\n",
            r#"{{"type":"message","id":"m3-{sid}","timestamp":"{t3}","message":{{"role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"done"}}],"usage":{{"input":200,"output":75,"cacheRead":25,"cacheWrite":15}}}}}}"#, "\n",
        ),
        sid = sid, t0 = t0, t1 = t1, t2 = t2, t3 = t3, cwd = cwd, prompt_text = prompt_text,
    )
}

fn create_t3_db(db_path: &Path, sql: &str) {
    fs::create_dir_all(db_path.parent().unwrap()).unwrap();
    let conn = Connection::open(db_path).unwrap();
    conn.execute_batch(
        r#"
        create table orchestration_v2_projection_threads (thread_id text primary key, created_at text, deleted_at text, payload_json text);
        create table orchestration_v2_projection_provider_threads (provider_thread_id text primary key, thread_id text, driver text, provider text, payload_json text);
        create table orchestration_v2_projection_subagents (subagent_id text primary key, thread_id text, provider_thread_id text, child_thread_id text, origin text, driver text, payload_json text);
        create table orchestration_v2_projection_runs (run_id text primary key, thread_id text, driver text, provider_thread_id text, payload_json text);
        create table orchestration_v2_projection_messages (message_id text primary key, thread_id text, run_id text, role text, created_at text, payload_json text);
        create table orchestration_v2_projection_turn_items (item_id text primary key, thread_id text, run_id text, provider_thread_id text, type text, updated_at text, payload_json text);
        create table projection_projects (project_id text primary key, workspace_root text);
        create table projection_threads (thread_id text primary key, project_id text, worktree_path text, deleted_at text);
        "#,
    )
    .unwrap();
    conn.execute_batch(sql).unwrap();
}

/// Core 2-home merge oracle covering:
/// - overlapping & concurrent sessions across machines
/// - duplicated sessions (Claude + Pi)
/// - duplicated orphan history line across both machines (B4: history dedup)
/// - remote T3 Code records, remote T3 stops, remote T3 off-disk session, and T3 message dedup (B4)
/// - imported corrections & interruptions on transcript and T3 (B4)
/// - Claude subagent link and Pi nested subagent parent-id remapping across machines (B4)
#[test]
fn merge_oracle_two_homes_overlapping_duplicated_and_concurrent() {
    let root = scratch("two-homes");
    let home_a = root.join("home_a");
    let home_b = root.join("home_b");
    let home_ab = root.join("home_ab");
    for h in [&home_a, &home_b, &home_ab] {
        fs::create_dir_all(h).unwrap();
    }

    let proj_lantern = "/Users/test/code/lantern";
    let proj_harbor = "/Users/test/code/harbor";

    // Session 1 (Claude, home A only): 10:00..10:15 on 2026-03-02 (strictly longest so tie-break order never varies)
    let c1_id = "11111111-1111-4111-8111-111111111111";
    let c1 = format!(
        "{}{}\n",
        claude_session_lines(c1_id, proj_lantern, 10, "build the parser", "/Users/test/code/lantern/src/a.rs", "cargo test"),
        format!(r#"{{"type":"assistant","timestamp":"2026-03-02T10:15:30.000Z","cwd":"{proj_lantern}","sessionId":"{c1_id}","uuid":"{c1_id}-a3","message":{{"id":"msg-{c1_id}-a3","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"all green"}}],"usage":{{"input_tokens":50,"output_tokens":20}}}}}}"#),
    );
    // Session 2 (Claude, duplicated identically on home A AND home B): 12:00..12:14
    let cdup_id = "22222222-2222-4222-8222-222222222222";
    let cdup = claude_session_lines(cdup_id, proj_lantern, 12, "fix the linter", "/Users/test/code/lantern/src/shared.rs", "git commit -m ok");
    // Session 3 (Claude, home B only): runs CONCURRENTLY with A's c1 at 10:00:10..10:16, WITH a correction and interruption!
    let c3_id = "33333333-3333-4333-8333-333333333333";
    let c3 = format!(
        "{base}{corr}{intr}",
        base = claude_session_lines(c3_id, proj_harbor, 10, "implement server", "/Users/test/code/harbor/src/b.rs", "cargo test")
            .replace("2026-03-02T10:00:00.000Z", "2026-03-02T10:00:10.000Z"),
        corr = format!(
            r#"{{"type":"user","timestamp":"2026-03-02T10:15:00.000Z","cwd":"{proj_harbor}","sessionId":"{c3_id}","uuid":"{c3_id}-u2","message":{{"role":"user","content":"no, revert that and use the helper"}}}}"#,
        ) + "\n",
        intr = format!(
            r#"{{"type":"user","timestamp":"2026-03-02T10:16:00.000Z","cwd":"{proj_harbor}","sessionId":"{c3_id}","uuid":"{c3_id}-u3","message":{{"role":"user","content":[{{"type":"text","text":"[Request interrupted by user]"}}]}}}}"#,
        ) + "\n",
    );
    // Claude subagent under c3 on Home B (starts at 10:00:20)
    let c3_sub_id = "agent-sub-b1";
    let c3_sub = claude_session_lines(c3_sub_id, proj_harbor, 10, "run subagent check", "/Users/test/code/harbor/src/sub.rs", "cargo test")
        .replace("2026-03-02T10:00:00.000Z", "2026-03-02T10:00:20.000Z");

    // Orphan history prompts: A unique, B unique (cross-machine presence), AND one shared line duplicated on BOTH A and B!
    let hist_a = format!(
        r#"{{"display":"plan the release","pastedContents":{{}},"project":"{proj_lantern}","sessionId":"expired-a","timestamp":1772359200000}}"#
    );
    let hist_b = format!(
        r#"{{"display":"check status","pastedContents":{{}},"project":"{proj_harbor}","sessionId":"expired-b","timestamp":1772446020000}}"#
    );
    let hist_shared = format!(
        r#"{{"display":"review changelog","pastedContents":{{}},"project":"{proj_lantern}","sessionId":"expired-shared","timestamp":1772362800000}}"#
    );

    // Codex sessions: A has x1 (10:03..10:15, overlapping c1 and c3); B has x2 (14:00..14:12 on 2026-03-03) with a transcript correction!
    let x1_id = "44444444-4444-4444-8444-444444444444";
    let x1 = codex_session_lines(x1_id, proj_lantern, 2, 10, 3, "add metrics", "src/a.rs");
    let x2_id = "55555555-5555-4555-8555-555555555555";
    let x2 = format!(
        "{}{}\n",
        codex_session_lines(x2_id, proj_lantern, 3, 14, 0, "refine chart", "src/b.rs"),
        r#"{"timestamp":"2026-03-03T14:13:00.000Z","type":"event_msg","payload":{"type":"user_message","message":"no, undo that change"}}"#,
    );

    // Pi parent session duplicated on BOTH Home A and Home B on the peak day (2026-03-02 10:00..10:09),
    // PLUS a nested Pi subagent ONLY on Home B pointing at Home B's copy of pi_dup_id!
    // Merging A + B deduplicates B's copy of pi_dup_id -> id_remap MUST remap B's subagent parent to A's file_key!
    let pi_dup_id = "pi-dup-uuid-1";
    let pi_dup = pi_session_lines(pi_dup_id, proj_lantern, 2, 10, 0, "check pi dedup");
    let pi_sub_id = "pi-sub-b-1";
    let pi_sub = pi_session_lines(pi_sub_id, proj_lantern, 2, 10, 2, "nested pi worker on b");
    let pi_b_id = "pi-only-b-uuid";
    let pi_b = pi_session_lines(pi_b_id, proj_harbor, 4, 11, 0, "run pi task on b");

    // T3 databases:
    // - Home A has T3 tracking cdup_id (shared session) + an off-disk T3 session `t-off-shared` + a shared unplaced message.
    // - Home B has the SAME shared T3 entries (testing T3 message dedup!) PLUS remote-only T3 records:
    //   tracking c3_id as agent-started with a correction & stop, plus a remote-only off-disk T3 session!
    let t3_shared_sql = format!(
        r#"
        insert into orchestration_v2_projection_threads values ('t-dup', '2026-03-02T12:00:00Z', null, '{{"createdBy":"user"}}');
        insert into orchestration_v2_projection_provider_threads values ('p-dup', 't-dup', 'claudeAgent', 'claudeAgent', '{{"nativeThreadRef":{{"nativeId":"{cdup_id}"}},"createdAt":"2026-03-02T12:00:00Z"}}');
        insert into orchestration_v2_projection_runs values ('r-dup', 't-dup', 'claudeAgent', 'p-dup', '{{}}');
        insert into orchestration_v2_projection_messages values ('m-dup1', 't-dup', 'r-dup', 'user', '2026-03-02T12:00:00Z', '{{"createdBy":"user","text":"fix the linter"}}');

        insert into orchestration_v2_projection_threads values ('t-off-shared', '2026-03-03T09:00:00Z', null, '{{"createdBy":"user"}}');
        insert into orchestration_v2_projection_provider_threads values ('p-off-shared', 't-off-shared', 'claudeAgent', 'claudeAgent', '{{"nativeThreadRef":{{"nativeId":"offdisk-shared-1"}},"createdAt":"2026-03-03T09:00:00Z"}}');
        insert into orchestration_v2_projection_runs values ('r-off-shared', 't-off-shared', 'claudeAgent', 'p-off-shared', '{{}}');
        insert into orchestration_v2_projection_messages values ('m-off-shared', 't-off-shared', 'r-off-shared', 'user', '2026-03-03T09:00:00Z', '{{"createdBy":"user","text":"shared off-disk prompt"}}');

        insert into orchestration_v2_projection_threads values ('t-unplaced-shared', '2026-03-03T15:00:00Z', null, '{{"createdBy":"user"}}');
        insert into orchestration_v2_projection_messages values ('m-unp-shared', 't-unplaced-shared', null, 'user', '2026-03-03T15:00:00Z', '{{"createdBy":"user","text":"shared unplaced prompt"}}');
        "#
    );
    let t3_remote_b_only_sql = format!(
        r#"
        insert into orchestration_v2_projection_threads values ('t-b-only', '2026-03-02T10:00:10Z', null, '{{"createdBy":"agent"}}');
        insert into orchestration_v2_projection_provider_threads values ('p-b-only', 't-b-only', 'claudeAgent', 'claudeAgent', '{{"nativeThreadRef":{{"nativeId":"{c3_id}"}},"createdAt":"2026-03-02T10:00:10Z"}}');
        insert into orchestration_v2_projection_runs values ('r-b-only', 't-b-only', 'claudeAgent', 'p-b-only', '{{}}');
        insert into orchestration_v2_projection_messages values ('m-b1', 't-b-only', 'r-b-only', 'user', '2026-03-02T10:00:10Z', '{{"createdBy":"agent","text":"implement server"}}');
        insert into orchestration_v2_projection_messages values ('m-b2', 't-b-only', 'r-b-only', 'user', '2026-03-02T10:15:00Z', '{{"createdBy":"user","text":"no, revert that and use the helper"}}');
        insert into orchestration_v2_projection_turn_items values ('s-b1', 't-b-only', 'r-b-only', 'p-b-only', 'run_interrupt_request', '2026-03-02T10:16:00Z', '{{"message":"Stopped by user","startedAt":"2026-03-02T10:16:00Z"}}');

        insert into orchestration_v2_projection_threads values ('t-off-b', '2026-03-04T08:00:00Z', null, '{{"createdBy":"user"}}');
        insert into orchestration_v2_projection_provider_threads values ('p-off-b', 't-off-b', 'claudeAgent', 'claudeAgent', '{{"nativeThreadRef":{{"nativeId":"offdisk-b-1"}},"createdAt":"2026-03-04T08:00:00Z"}}');
        insert into orchestration_v2_projection_runs values ('r-off-b', 't-off-b', 'claudeAgent', 'p-off-b', '{{}}');
        insert into orchestration_v2_projection_messages values ('m-off-b', 't-off-b', 'r-off-b', 'user', '2026-03-04T08:00:00Z', '{{"createdBy":"user","text":"no, redo the remote task"}}');
        "#
    );

    // Populate Home A
    write_file(&home_a.join(format!(".claude/projects/lantern/{c1_id}.jsonl")), &c1);
    write_file(&home_a.join(format!(".claude/projects/lantern/{cdup_id}.jsonl")), &cdup);
    write_file(&home_a.join(".claude/history.jsonl"), &format!("{hist_a}\n{hist_shared}\n"));
    write_file(&home_a.join(format!(".codex/sessions/2026/03/02/rollout-2026-03-02T10-03-00-{x1_id}.jsonl")), &x1);
    write_file(&home_a.join(format!(".pi/agent/sessions/--Users-synth-code-lantern--/2026-03-02T10-00-00-000Z_{pi_dup_id}.jsonl")), &pi_dup);
    create_t3_db(&home_a.join(".t3/userdata/statev2.sqlite"), &t3_shared_sql);

    // Populate Home B
    write_file(&home_b.join(format!(".claude/projects/lantern/{cdup_id}.jsonl")), &cdup);
    write_file(&home_b.join(format!(".claude/projects/harbor/{c3_id}.jsonl")), &c3);
    write_file(&home_b.join(format!(".claude/projects/harbor/{c3_id}/subagents/{c3_sub_id}.jsonl")), &c3_sub);
    write_file(&home_b.join(".claude/history.jsonl"), &format!("{hist_b}\n{hist_shared}\n"));
    write_file(&home_b.join(format!(".codex/sessions/2026/03/03/rollout-2026-03-03T14-00-00-{x2_id}.jsonl")), &x2);
    write_file(&home_b.join(format!(".pi/agent/sessions/--Users-synth-code-lantern--/2026-03-02T10-00-00-000Z_{pi_dup_id}.jsonl")), &pi_dup);
    write_file(&home_b.join(format!(".pi/agent/sessions/--Users-synth-code-lantern--/2026-03-02T10-00-00-000Z_{pi_dup_id}/ab12cd34/run-0/session.jsonl")), &pi_sub);
    write_file(&home_b.join(format!(".pi/agent/sessions/--Users-synth-code-harbor--/2026-03-04T11-00-00-000Z_{pi_b_id}.jsonl")), &pi_b);
    create_t3_db(&home_b.join(".t3/userdata/statev2.sqlite"), &format!("{t3_shared_sql}\n{t3_remote_b_only_sql}"));

    // Populate combined Home AB oracle (union of A and B with matching home counts; shared history & T3 appear once in oracle)
    let ab_claude_a = home_ab.join(".claude");
    let ab_claude_b = home_ab.join(".claude-b");
    let ab_codex_a = home_ab.join(".codex");
    let ab_codex_b = home_ab.join(".codex-b");
    let ab_pi_a = home_ab.join("pi-a");
    let ab_pi_b = home_ab.join("pi-b");
    let ab_t3 = home_ab.join(".t3/userdata/statev2.sqlite");
    write_file(&ab_claude_a.join(format!("projects/lantern/{c1_id}.jsonl")), &c1);
    write_file(&ab_claude_a.join(format!("projects/lantern/{cdup_id}.jsonl")), &cdup);
    write_file(&ab_claude_a.join("history.jsonl"), &format!("{hist_a}\n{hist_shared}\n"));
    write_file(&ab_claude_b.join(format!("projects/lantern/{cdup_id}.jsonl")), &cdup);
    write_file(&ab_claude_b.join(format!("projects/harbor/{c3_id}.jsonl")), &c3);
    write_file(&ab_claude_b.join(format!("projects/harbor/{c3_id}/subagents/{c3_sub_id}.jsonl")), &c3_sub);
    write_file(&ab_claude_b.join("history.jsonl"), &format!("{hist_b}\n"));
    write_file(&ab_codex_a.join(format!("sessions/2026/03/02/rollout-2026-03-02T10-03-00-{x1_id}.jsonl")), &x1);
    write_file(&ab_codex_b.join(format!("sessions/2026/03/03/rollout-2026-03-03T14-00-00-{x2_id}.jsonl")), &x2);
    write_file(&ab_pi_a.join(format!("sessions/--Users-synth-code-lantern--/2026-03-02T10-00-00-000Z_{pi_dup_id}.jsonl")), &pi_dup);
    write_file(&ab_pi_b.join(format!("sessions/--Users-synth-code-lantern--/2026-03-02T10-00-00-000Z_{pi_dup_id}.jsonl")), &pi_dup);
    write_file(&ab_pi_b.join(format!("sessions/--Users-synth-code-lantern--/2026-03-02T10-00-00-000Z_{pi_dup_id}/ab12cd34/run-0/session.jsonl")), &pi_sub);
    write_file(&ab_pi_b.join(format!("sessions/--Users-synth-code-harbor--/2026-03-04T11-00-00-000Z_{pi_b_id}.jsonl")), &pi_b);
    create_t3_db(&ab_t3, &format!("{t3_shared_sql}\n{t3_remote_b_only_sql}"));

    // 1. Oracle: single engine run scanning A and B together
    let oracle_file = root.join("oracle.json");
    let oracle_res = run_wrapped(
        &home_ab,
        &[
            "scan", "--only-dirs", "--quiet", "--from", "2026-03-01", "--to", "2026-03-07",
            "--claude-dir", ab_claude_a.to_str().unwrap(),
            "--claude-dir", ab_claude_b.to_str().unwrap(),
            "--codex-dir", ab_codex_a.to_str().unwrap(),
            "--codex-dir", ab_codex_b.to_str().unwrap(),
            "--pi-dir", ab_pi_a.to_str().unwrap(),
            "--pi-dir", ab_pi_b.to_str().unwrap(),
            "--t3-db", ab_t3.to_str().unwrap(),
            "--out", oracle_file.to_str().unwrap(),
        ],
    );
    assert!(oracle_res.status.success(), "oracle failed: {}", String::from_utf8_lossy(&oracle_res.stderr));
    let mut oracle: Value = serde_json::from_slice(&fs::read(&oracle_file).unwrap()).unwrap();
    assert!(oracle["engine"].get("machines").is_none(), "single scan must not set engine.machines");

    // 2. Export A and Export B separately with shared per-run salt
    let exp_a = root.join("export_a.json");
    let exp_b = root.join("export_b.json");
    let res_ea = run_wrapped(&home_a, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_a.to_str().unwrap()]);
    assert!(res_ea.status.success(), "export A failed: {}", String::from_utf8_lossy(&res_ea.stderr));
    let res_eb = run_wrapped(&home_b, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_b.to_str().unwrap()]);
    assert!(res_eb.status.success(), "export B failed: {}", String::from_utf8_lossy(&res_eb.stderr));

    // 3. Merge local(A) + import(B)
    let merged_local_file = root.join("merged_local.json");
    let res_ml = run_wrapped(
        &home_a,
        &[
            "scan", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet",
            "--import", exp_b.to_str().unwrap(),
            "--out", merged_local_file.to_str().unwrap(),
        ],
    );
    assert!(res_ml.status.success(), "merge local+B failed: {}", String::from_utf8_lossy(&res_ml.stderr));
    let mut merged_local: Value = serde_json::from_slice(&fs::read(&merged_local_file).unwrap()).unwrap();
    assert_eq!(merged_local["engine"]["machines"], 2);

    // 4. Merge import(A) + import(B) via --only-imports
    let merged_both_file = root.join("merged_both.json");
    let res_mb = run_wrapped(
        &home_ab,
        &[
            "scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet",
            "--only-imports",
            "--import", exp_a.to_str().unwrap(),
            "--import", exp_b.to_str().unwrap(),
            "--out", merged_both_file.to_str().unwrap(),
        ],
    );
    assert!(res_mb.status.success(), "merge A+B failed: {}", String::from_utf8_lossy(&res_mb.stderr));
    let mut merged_both: Value = serde_json::from_slice(&fs::read(&merged_both_file).unwrap()).unwrap();
    assert_eq!(merged_both["engine"]["machines"], 2);

    // Sanity assertions proving all mutation-sensitive paths are exercised:
    assert_eq!(oracle["totals"]["sessions"], 7, "7 top-level sessions (c1, cdup, c3, x1, x2, pi_dup, pi_b)");
    assert_eq!(oracle["totals"]["subagentSessions"], 2, "c3_sub (Claude) + pi_sub (Pi)");
    assert!(oracle["totals"]["agentStartedSessions"].as_u64().unwrap() >= 1, "remote T3 marks c3 as agent-started");
    assert!(oracle["trust"]["corrections"]["count"].as_u64().unwrap() >= 2, "remote transcript + T3 corrections must survive");
    assert!(oracle["trust"]["interruptions"]["count"].as_u64().unwrap() >= 1, "remote interruptions must survive");
    let peak_parent_links = oracle["fleet"]["peakDay"]["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|s| !s["parent"].is_null())
        .count();
    assert_eq!(peak_parent_links, 2, "both c3_sub and remapped pi_sub must keep valid parent links on peak day");

    // Both machines have their own T3 database, so the merge counts 2 T3 homes (8 total),
    // while the single-machine oracle accepts only one `--t3-db` (7 total).
    assert_eq!(oracle["engine"]["homesFound"], 7);
    assert_eq!(merged_local["engine"]["homesFound"], 8);
    assert_eq!(merged_both["engine"]["homesFound"], 8);
    let t3_homes = |v: &Value| {
        v["sources"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["id"] == "t3")
            .unwrap()["homes"]
            .as_u64()
            .unwrap()
    };
    assert_eq!(t3_homes(&oracle), 1);
    assert_eq!(t3_homes(&merged_local), 2);
    assert_eq!(t3_homes(&merged_both), 2);
    oracle["engine"]["homesFound"] = Value::from(8u64);
    oracle["sources"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|s| s["id"] == "t3")
        .unwrap()["homes"] = Value::from(2u64);

    strip_volatile(&mut oracle);
    strip_volatile(&mut merged_local);
    strip_volatile(&mut merged_both);
    assert_eq!(merged_local, oracle, "local(A) + export(B) must match single scan of A+B exactly");
    assert_eq!(merged_both, oracle, "export(A) + export(B) must match single scan of A+B exactly");

    let _ = fs::remove_dir_all(&root);
}

/// B1: Same-id, different-content files on one home must NEVER collapse within one export,
/// and the same pair copied to a second home must deduplicate cleanly by content across homes.
#[test]
fn merge_oracle_b1_same_id_different_content_and_cross_host_copy() {
    let root = scratch("b1-same-id");
    let home_a = root.join("home_a");
    let home_b = root.join("home_b");
    let home_ab = root.join("home_ab");
    for h in [&home_a, &home_b, &home_ab] {
        fs::create_dir_all(h).unwrap();
    }

    // Two Gemini CLI chat files with the SAME sessionId ("gem-dup-id") but DIFFERENT content/tokens/times
    let gem_1 = r#"{
        "sessionId": "gem-dup-id",
        "messages": [
            {"id":"u1","type":"user","timestamp":"2026-03-02T10:00:00Z","content":[{"text":"first gemini chat"}]},
            {"id":"g1","type":"gemini","timestamp":"2026-03-02T10:05:00Z","model":"gemini-3-pro","tokens":{"input":400,"output":100,"cached":50},"toolCalls":[
                {"name":"run_shell_command","status":"success","args":{"command":"cargo test"}}
            ]}
        ]
    }"#;
    let gem_2 = r#"{
        "sessionId": "gem-dup-id",
        "messages": [
            {"id":"u2","type":"user","timestamp":"2026-03-02T14:00:00Z","content":[{"text":"second gemini chat with same session id"}]},
            {"id":"g2","type":"gemini","timestamp":"2026-03-02T14:06:00Z","model":"gemini-3-pro","tokens":{"input":600,"output":200,"cached":80},"toolCalls":[
                {"name":"run_shell_command","status":"success","args":{"command":"cargo test"}}
            ]}
        ]
    }"#;
    let gem_b_only = r#"{
        "sessionId": "gem-b-only",
        "messages": [
            {"id":"u3","type":"user","timestamp":"2026-03-03T11:00:00Z","content":[{"text":"third gemini chat only on b"}]},
            {"id":"g3","type":"gemini","timestamp":"2026-03-03T11:04:00Z","model":"gemini-3-pro","tokens":{"input":250,"output":90,"cached":20}}
        ]
    }"#;

    // Two Codex rollout files with the SAME session id ("codex-same-id") and DIFFERENT content
    let cx_1 = codex_session_lines("codex-same-id", "/Users/test/code/lantern", 2, 11, 0, "first codex run", "src/one.rs");
    let cx_2 = codex_session_lines("codex-same-id", "/Users/test/code/lantern", 2, 16, 0, "second codex run", "src/two.rs");

    // Home A has both same-id Gemini files and both same-id Codex files
    write_file(&home_a.join(".gemini/tmp/proj-a/chats/session-1.json"), gem_1);
    write_file(&home_a.join(".gemini/tmp/proj-a/chats/session-2.json"), gem_2);
    write_file(&home_a.join(".codex/sessions/2026/03/02/rollout-2026-03-02T11-00-00-a.jsonl"), &cx_1);
    write_file(&home_a.join(".codex/sessions/2026/03/02/rollout-2026-03-02T16-00-00-b.jsonl"), &cx_2);

    // 1. Single-home round trip: direct(A) MUST equal export(A) -> --only-imports
    let direct_a_file = root.join("direct_a.json");
    assert!(run_wrapped(&home_a, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", direct_a_file.to_str().unwrap()]).status.success());
    let mut direct_a: Value = serde_json::from_slice(&fs::read(&direct_a_file).unwrap()).unwrap();
    assert_eq!(direct_a["totals"]["sessions"], 4, "same-id different-content files must all count as separate sessions");
    assert_eq!(direct_a["totals"]["prompts"], 4);

    let exp_a = root.join("exp_a.json");
    assert!(run_wrapped(&home_a, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_a.to_str().unwrap()]).status.success());
    let roundtrip_a_file = root.join("roundtrip_a.json");
    assert!(run_wrapped(&home_ab, &["scan", "--only-imports", "--import", exp_a.to_str().unwrap(), "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", roundtrip_a_file.to_str().unwrap()]).status.success());
    let mut roundtrip_a: Value = serde_json::from_slice(&fs::read(&roundtrip_a_file).unwrap()).unwrap();
    strip_volatile(&mut direct_a);
    strip_volatile(&mut roundtrip_a);
    assert_eq!(roundtrip_a, direct_a, "export -> --only-imports must never collapse same-id different-content sessions");

    // 2. Copy the exact same pair to Home B + add one unique Gemini session on Home B
    write_file(&home_b.join(".gemini/tmp/proj-a/chats/session-1.json"), gem_1);
    write_file(&home_b.join(".gemini/tmp/proj-a/chats/session-2.json"), gem_2);
    write_file(&home_b.join(".gemini/tmp/proj-b/chats/session-3.json"), gem_b_only);
    write_file(&home_b.join(".codex/sessions/2026/03/02/rollout-2026-03-02T11-00-00-a.jsonl"), &cx_1);
    write_file(&home_b.join(".codex/sessions/2026/03/02/rollout-2026-03-02T16-00-00-b.jsonl"), &cx_2);

    let exp_b = root.join("exp_b.json");
    assert!(run_wrapped(&home_b, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_b.to_str().unwrap()]).status.success());

    // Combined oracle: A's 4 distinct sessions + B's 1 unique session = 5 sessions
    write_file(&home_ab.join(".gemini/tmp/proj-a/chats/session-1.json"), gem_1);
    write_file(&home_ab.join(".gemini/tmp/proj-a/chats/session-2.json"), gem_2);
    write_file(&home_ab.join(".gemini/tmp/proj-b/chats/session-3.json"), gem_b_only);
    write_file(&home_ab.join(".codex/sessions/2026/03/02/rollout-2026-03-02T11-00-00-a.jsonl"), &cx_1);
    write_file(&home_ab.join(".codex/sessions/2026/03/02/rollout-2026-03-02T16-00-00-b.jsonl"), &cx_2);
    write_file(&home_ab.join(".codex-b/sessions/2026/03/02/rollout-2026-03-02T11-00-00-a.jsonl"), &cx_1);
    write_file(&home_ab.join(".codex-b/sessions/2026/03/02/rollout-2026-03-02T16-00-00-b.jsonl"), &cx_2);

    let merged_file = root.join("merged_ab.json");
    assert!(run_wrapped(&home_a, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--import", exp_b.to_str().unwrap(), "--out", merged_file.to_str().unwrap()]).status.success());
    let merged: Value = serde_json::from_slice(&fs::read(&merged_file).unwrap()).unwrap();
    assert_eq!(merged["engine"]["machines"], 2);
    assert_eq!(merged["totals"]["sessions"], 5, "copied pairs must dedup by content across homes, keeping 4 + 1 = 5");
    assert_eq!(merged["totals"]["prompts"], 5);
    assert_eq!(merged["totals"]["tokens"]["input"], 400 + 600 + 250 + 600 + 600);

    let _ = fs::remove_dir_all(&root);
}

/// B2: Remote running in TZ=UTC exporting with `--tz America/Los_Angeles` must include
/// sessions at 2026-03-08T02:00Z (18:00 PST on 2026-03-07) when merged locally in America/Los_Angeles.
#[test]
fn merge_oracle_b2_cross_timezone_remote_export() {
    let root = scratch("b2-cross-tz");
    let home_local = root.join("local");
    let home_remote = root.join("remote");
    let home_all = root.join("all");
    for h in [&home_local, &home_remote, &home_all] {
        fs::create_dir_all(h).unwrap();
    }

    let proj = "/Users/test/code/lantern";
    let local_sid = "11111111-1111-4111-8111-111111111111";
    let local_s = claude_session_lines(local_sid, proj, 18, "local work", "/Users/test/code/lantern/a.rs", "cargo test");

    // Remote session at 2026-03-08T02:00:00Z -> 2026-03-07 18:00 PST (inside 03-01..03-07 in America/Los_Angeles, outside in UTC!)
    let remote_sid = "22222222-2222-4222-8222-222222222222";
    let remote_s = format!(
        concat!(
            r#"{{"type":"user","timestamp":"2026-03-08T02:00:00.000Z","cwd":"{proj}","sessionId":"{sid}","uuid":"u1","message":{{"role":"user","content":"late pacific session on utc server"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-03-08T02:05:00.000Z","cwd":"{proj}","sessionId":"{sid}","uuid":"a1","message":{{"id":"m1","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"done"}}],"usage":{{"input_tokens":300,"output_tokens":100}}}}}}"#, "\n",
        ),
        proj = proj,
        sid = remote_sid,
    );

    write_file(&home_local.join(format!(".claude/projects/lantern/{local_sid}.jsonl")), &local_s);
    write_file(&home_remote.join(format!(".claude/projects/lantern/{remote_sid}.jsonl")), &remote_s);
    write_file(&home_all.join(format!(".claude/projects/lantern/{local_sid}.jsonl")), &local_s);
    write_file(&home_all.join(format!(".claude-b/projects/lantern/{remote_sid}.jsonl")), &remote_s);

    // Oracle in America/Los_Angeles sees BOTH sessions (2)
    let oracle_file = root.join("oracle_tz.json");
    assert!(run_wrapped_env(
        &home_all,
        &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", oracle_file.to_str().unwrap()],
        "America/Los_Angeles",
    ).status.success());
    let mut oracle: Value = serde_json::from_slice(&fs::read(&oracle_file).unwrap()).unwrap();
    assert_eq!(oracle["totals"]["sessions"], 2);

    // Export remote running with TZ=UTC in its environment, passing --tz America/Los_Angeles
    let exp_remote = root.join("exp_remote.json");
    let exp_res = run_wrapped_env(
        &home_remote,
        &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--tz", "America/Los_Angeles", "--salt", TEST_SALT, "--quiet", "--out", exp_remote.to_str().unwrap()],
        "UTC",
    );
    assert!(exp_res.status.success(), "remote export failed: {}", String::from_utf8_lossy(&exp_res.stderr));

    // Merge into local running in TZ=America/Los_Angeles
    let merged_file = root.join("merged_tz.json");
    let merge_res = run_wrapped_env(
        &home_local,
        &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--import", exp_remote.to_str().unwrap(), "--out", merged_file.to_str().unwrap()],
        "America/Los_Angeles",
    );
    assert!(merge_res.status.success(), "merge failed: {}", String::from_utf8_lossy(&merge_res.stderr));
    let mut merged: Value = serde_json::from_slice(&fs::read(&merged_file).unwrap()).unwrap();
    assert_eq!(merged["totals"]["sessions"], 2);

    strip_volatile(&mut oracle);
    strip_volatile(&mut merged);
    assert_eq!(merged, oracle, "cross-timezone remote export with --tz must match local-zone oracle exactly");

    let _ = fs::remove_dir_all(&root);
}

/// B3: Exporting over a wider period (02-27..03-09) and merging into a narrower period (03-01..03-07)
/// with sessions crossing BOTH boundaries must clip toolCalls, spawns, commits, pullRequests,
/// testRuns, filesEdited, stack, and models identically to a direct scan of 03-01..03-07.
#[test]
fn merge_oracle_b3_mismatched_export_period_clips_all_counters() {
    let root = scratch("b3-clip");
    let home = root.join("home");
    let empty = root.join("empty");
    fs::create_dir_all(&home).unwrap();
    fs::create_dir_all(&empty).unwrap();

    let proj = "/Users/test/code/lantern";
    let sid = "77777777-7777-4777-8777-777777777777";
    // One session crossing BOTH boundaries:
    // - 2026-02-28 (before window): claude-haiku-4-5, Edit .rs file, Bash `cargo test && git commit -m before`, Task spawn
    // - 2026-03-03 (inside window): claude-sonnet-4-6, Edit .py file, Bash `pytest && git commit -m inside && gh pr create`, Task spawn
    // - 2026-03-08 (after window): claude-opus-4-6, Edit .go file, Bash `go test ./... && git commit -m after`, Task spawn
    let lines = format!(
        concat!(
            // Before window (02-28)
            r#"{{"type":"user","timestamp":"2026-02-28T22:00:00.000Z","cwd":"{proj}","sessionId":"{sid}","uuid":"u0","message":{{"role":"user","content":"work before window"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-02-28T22:01:00.000Z","cwd":"{proj}","sessionId":"{sid}","uuid":"a0","message":{{"id":"m0","role":"assistant","model":"claude-haiku-4-5","content":[{{"type":"tool_use","id":"e0","name":"Edit","input":{{"file_path":"{proj}/before.rs","old_string":"a","new_string":"b"}}}},{{"type":"tool_use","id":"b0","name":"Bash","input":{{"command":"cargo test && git commit -m before"}}}},{{"type":"tool_use","id":"s0","name":"Task","input":{{"prompt":"spawn before"}}}}],"usage":{{"input_tokens":100,"output_tokens":50}}}}}}"#, "\n",
            r#"{{"type":"user","timestamp":"2026-02-28T22:03:00.000Z","cwd":"{proj}","sessionId":"{sid}","uuid":"r0","message":{{"role":"user","content":[{{"type":"tool_result","tool_use_id":"e0","content":"ok"}},{{"type":"tool_result","tool_use_id":"b0","content":"ok"}},{{"type":"tool_result","tool_use_id":"s0","content":"ok"}}]}}}}"#, "\n",
            // Inside window (03-03)
            r#"{{"type":"user","timestamp":"2026-03-03T10:00:00.000Z","cwd":"{proj}","sessionId":"{sid}","uuid":"u1","message":{{"role":"user","content":"work inside window"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-03-03T10:01:00.000Z","cwd":"{proj}","sessionId":"{sid}","uuid":"a1","message":{{"id":"m1","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"tool_use","id":"e1","name":"Edit","input":{{"file_path":"{proj}/inside.py","old_string":"a","new_string":"b"}}}},{{"type":"tool_use","id":"b1","name":"Bash","input":{{"command":"pytest && git commit -m inside && gh pr create --title x"}}}},{{"type":"tool_use","id":"s1","name":"Task","input":{{"prompt":"spawn inside"}}}}],"usage":{{"input_tokens":500,"output_tokens":200}}}}}}"#, "\n",
            r#"{{"type":"user","timestamp":"2026-03-03T10:05:00.000Z","cwd":"{proj}","sessionId":"{sid}","uuid":"r1","message":{{"role":"user","content":[{{"type":"tool_result","tool_use_id":"e1","content":"ok"}},{{"type":"tool_result","tool_use_id":"b1","content":"ok"}},{{"type":"tool_result","tool_use_id":"s1","content":"ok"}}]}}}}"#, "\n",
            // After window (03-08)
            r#"{{"type":"user","timestamp":"2026-03-08T10:00:00.000Z","cwd":"{proj}","sessionId":"{sid}","uuid":"u2","message":{{"role":"user","content":"work after window"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-03-08T10:01:00.000Z","cwd":"{proj}","sessionId":"{sid}","uuid":"a2","message":{{"id":"m2","role":"assistant","model":"claude-opus-4-6","content":[{{"type":"tool_use","id":"e2","name":"Edit","input":{{"file_path":"{proj}/after.go","old_string":"a","new_string":"b"}}}},{{"type":"tool_use","id":"b2","name":"Bash","input":{{"command":"go test ./... && git commit -m after"}}}},{{"type":"tool_use","id":"s2","name":"Task","input":{{"prompt":"spawn after"}}}}],"usage":{{"input_tokens":700,"output_tokens":300}}}}}}"#, "\n",
            r#"{{"type":"user","timestamp":"2026-03-08T10:05:00.000Z","cwd":"{proj}","sessionId":"{sid}","uuid":"r2","message":{{"role":"user","content":[{{"type":"tool_result","tool_use_id":"e2","content":"ok"}},{{"type":"tool_result","tool_use_id":"b2","content":"ok"}},{{"type":"tool_result","tool_use_id":"s2","content":"ok"}}]}}}}"#, "\n",
        ),
        proj = proj,
        sid = sid,
    );
    write_file(&home.join(format!(".claude/projects/lantern/{sid}.jsonl")), &lines);

    // Direct oracle for 03-01..03-07
    let oracle_file = root.join("oracle.json");
    assert!(run_wrapped(&home, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", oracle_file.to_str().unwrap()]).status.success());
    let mut oracle: Value = serde_json::from_slice(&fs::read(&oracle_file).unwrap()).unwrap();

    // Export over padded 02-27..03-09, then import into 03-01..03-07
    let exp_padded = root.join("exp_padded.json");
    assert!(run_wrapped(&home, &["export", "--from", "2026-02-27", "--to", "2026-03-09", "--salt", TEST_SALT, "--quiet", "--out", exp_padded.to_str().unwrap()]).status.success());
    let clipped_file = root.join("clipped.json");
    assert!(run_wrapped(&empty, &["scan", "--only-imports", "--import", exp_padded.to_str().unwrap(), "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", clipped_file.to_str().unwrap()]).status.success());
    let mut clipped: Value = serde_json::from_slice(&fs::read(&clipped_file).unwrap()).unwrap();

    assert_eq!(oracle["totals"]["toolCalls"], 3);
    assert_eq!(oracle["shipping"]["commitsByAgents"], 1);
    assert_eq!(oracle["shipping"]["pullRequestsOpened"], 1);
    assert_eq!(oracle["shipping"]["testRuns"], 1);
    assert_eq!(oracle["shipping"]["filesEdited"], 1);
    assert_eq!(oracle["models"].as_array().unwrap().len(), 1);
    assert_eq!(oracle["models"][0]["id"], "claude-sonnet-4-6");

    strip_volatile(&mut oracle);
    strip_volatile(&mut clipped);
    assert_eq!(clipped, oracle, "clipping a padded export must match a direct scan of the narrower window on every counter, file, stack, and model");

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn merge_oracle_three_homes_all_sources() {
    let root = scratch("three-homes-all-sources");
    let home_a = root.join("home_a");
    let home_b = root.join("home_b");
    let home_c = root.join("home_c");
    let home_all = root.join("home_all");
    for h in [&home_a, &home_b, &home_c, &home_all] {
        fs::create_dir_all(h).unwrap();
    }

    let proj_alpha = "/Users/test/code/alpha";
    let proj_beta = "/Users/test/code/beta";

    // Home A: Claude + T3 + OpenCode + Antigravity
    let ca_id = "aaaaaaaa-1111-4111-8111-111111111111";
    let ca = claude_session_lines(ca_id, proj_alpha, 9, "work on alpha", "/Users/test/code/alpha/a.rs", "cargo test");
    write_file(&home_a.join(format!(".claude/projects/alpha/{ca_id}.jsonl")), &ca);
    write_file(&home_all.join(format!(".claude/projects/alpha/{ca_id}.jsonl")), &ca);

    let t3_sql_a = format!(
        r#"
        insert into orchestration_v2_projection_threads values ('t-a', '2026-03-02T09:00:00Z', null, '{{"createdBy":"user"}}');
        insert into orchestration_v2_projection_provider_threads values ('p-a', 't-a', 'claudeAgent', 'claudeAgent', '{{"nativeThreadRef":{{"nativeId":"{ca_id}"}},"createdAt":"2026-03-02T09:00:00Z"}}');
        insert into orchestration_v2_projection_runs values ('r-a', 't-a', 'claudeAgent', 'p-a', '{{}}');
        insert into orchestration_v2_projection_messages values ('m-a1', 't-a', 'r-a', 'user', '2026-03-02T09:00:00Z', '{{"createdBy":"user","text":"work on alpha"}}');
        insert into orchestration_v2_projection_turn_items values ('s-a1', 't-a', 'r-a', 'p-a', 'run_interrupt_request', '2026-03-02T09:05:00Z', '{{"message":"Stopped by user","startedAt":"2026-03-02T09:05:00Z"}}');
        "#
    );
    create_t3_db(&home_a.join(".t3/userdata/statev2.sqlite"), &t3_sql_a);
    create_t3_db(&home_all.join(".t3/userdata/statev2.sqlite"), &t3_sql_a);

    let oc_sql = r#"
        create table session (id text primary key, parent_id text, directory text, time_created integer, time_updated integer);
        create table message (id text primary key, session_id text, time_created integer, time_updated integer, data text);
        create table part (id text primary key, message_id text, session_id text, time_created integer, time_updated integer, data text);
        insert into session values ('ses_oc1', null, '/Users/test/code/alpha', 1772442120000, 1772442600000);
        insert into message values ('om1', 'ses_oc1', 1772442120000, 1772442120000, '{"role":"user","time":{"created":1772442120000}}');
        insert into part values ('op1', 'om1', 'ses_oc1', 1772442120000, 1772442120000, '{"type":"text","text":"add opencode feature"}');
        insert into message values ('om2', 'ses_oc1', 1772442130000, 1772442600000, '{"role":"assistant","modelID":"claude-sonnet-4-6","finish":"stop","tokens":{"input":200,"output":100,"cache":{"read":50,"write":10}},"time":{"created":1772442130000,"completed":1772442600000}}');
    "#;
    for base in [&home_a, &home_all] {
        let p = base.join(".local/share/opencode/opencode.db");
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        Connection::open(&p).unwrap().execute_batch(oc_sql).unwrap();
    }

    let ag_log = concat!(
        r#"{"type":"USER_INPUT","source":"USER_EXPLICIT","step_index":0,"created_at":"2026-03-02T09:03:00Z","content":"check antigravity"}"#, "\n",
        r#"{"type":"MODEL_RESPONSE","step_index":1,"created_at":"2026-03-02T09:09:00Z","model":"gemini-3-pro","content":"done"}"#, "\n",
    );
    let ag_rel = ".gemini/antigravity/brain/aaaaaaaa-2222-3333-4444-555555555555/.system_generated/logs/transcript.jsonl";
    write_file(&home_a.join(ag_rel), ag_log);
    write_file(&home_all.join(ag_rel), ag_log);

    // Home B: Codex + Pi + Cursor
    let xb_id = "bbbbbbbb-1111-4111-8111-111111111111";
    let xb = codex_session_lines(xb_id, proj_beta, 2, 9, 4, "codex on beta", "src/beta.rs");
    write_file(&home_b.join(format!(".codex/sessions/2026/03/02/rollout-2026-03-02T09-04-00-{xb_id}.jsonl")), &xb);
    write_file(&home_all.join(format!(".codex/sessions/2026/03/02/rollout-2026-03-02T09-04-00-{xb_id}.jsonl")), &xb);

    let pib = pi_session_lines("pi-b-1", proj_beta, 3, 10, 0, "pi session on b");
    write_file(&home_b.join(".pi/agent/sessions/--Users-synth-code-beta--/2026-03-03T10-00-00-000Z_pi-b-1.jsonl"), &pib);
    write_file(&home_all.join(".pi/agent/sessions/--Users-synth-code-beta--/2026-03-03T10-00-00-000Z_pi-b-1.jsonl"), &pib);

    let cursor_sql = r#"
        create table cursorDiskKV (key text primary key, value blob);
        insert into cursorDiskKV values (
            'composerData:comp-b1',
            cast('{"createdAt":1772442300000,"lastUpdatedAt":1772442720000,"modelConfig":{"modelName":"claude-4.5-sonnet"},"fullConversationHeadersOnly":[{"bubbleId":"b1"},{"bubbleId":"b2"}]}' as blob)
        );
        insert into cursorDiskKV values ('bubbleId:comp-b1:b1', '{"type":1,"createdAt":1772442300000,"text":"cursor edit"}');
        insert into cursorDiskKV values ('bubbleId:comp-b1:b2', '{"type":2,"createdAt":1772442720000,"text":"done","tokenCount":{"inputTokens":300,"outputTokens":100}}');
    "#;
    for base in [&home_b, &home_all] {
        let p = base.join("Library/Application Support/Cursor/User/globalStorage/state.vscdb");
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        Connection::open(&p).unwrap().execute_batch(cursor_sql).unwrap();
    }

    // Home C: Oh My Pi + Gemini CLI + duplicated Claude session from Home A
    write_file(&home_c.join(format!(".claude/projects/alpha/{ca_id}.jsonl")), &ca);
    write_file(&home_all.join(format!(".claude-c/projects/alpha/{ca_id}.jsonl")), &ca);

    let omp_c = pi_session_lines("omp-c-1", proj_alpha, 2, 9, 0, "oh my pi on c");
    write_file(&home_c.join(".omp/agent/sessions/-Users-synth-code-alpha/2026-03-02T09-00-00-000Z_omp-c-1.jsonl"), &omp_c);
    write_file(&home_all.join(".omp/agent/sessions/-Users-synth-code-alpha/2026-03-02T09-00-00-000Z_omp-c-1.jsonl"), &omp_c);

    let gem_json = r#"{
        "sessionId": "gem-c-1",
        "messages": [
            {"id":"u1","type":"user","timestamp":"2026-03-02T09:06:00Z","content":[{"text":"check gemini cli"}]},
            {"id":"g1","type":"gemini","timestamp":"2026-03-02T09:11:00Z","model":"gemini-3-pro","tokens":{"input":400,"output":150,"cached":100},"toolCalls":[
                {"name":"run_shell_command","status":"success","args":{"command":"cargo test"}}
            ]}
        ]
    }"#;
    let gem_rel = ".gemini/tmp/proj-c/chats/session-2026-03-02-gemc1.json";
    write_file(&home_c.join(gem_rel), gem_json);
    write_file(&home_all.join(gem_rel), gem_json);

    let oracle_file = root.join("oracle3.json");
    let oracle_res = run_wrapped(
        &home_all,
        &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", oracle_file.to_str().unwrap()],
    );
    assert!(oracle_res.status.success(), "oracle3 failed: {}", String::from_utf8_lossy(&oracle_res.stderr));
    let mut oracle: Value = serde_json::from_slice(&fs::read(&oracle_file).unwrap()).unwrap();

    let exp_b = root.join("exp_b.json");
    let exp_c = root.join("exp_c.json");
    assert!(run_wrapped(&home_b, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_b.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home_c, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_c.to_str().unwrap()]).status.success());

    let merged_file = root.join("merged3.json");
    let merged_res = run_wrapped(
        &home_a,
        &[
            "scan", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet",
            "--import", exp_b.to_str().unwrap(),
            "--import", exp_c.to_str().unwrap(),
            "--out", merged_file.to_str().unwrap(),
        ],
    );
    assert!(merged_res.status.success(), "merge3 failed: {}", String::from_utf8_lossy(&merged_res.stderr));
    let mut merged: Value = serde_json::from_slice(&fs::read(&merged_file).unwrap()).unwrap();

    assert_eq!(merged["engine"]["machines"], 3);
    let src_ids: Vec<&str> = merged["sources"].as_array().unwrap().iter().map(|s| s["id"].as_str().unwrap()).collect();
    for expected in ["claude-code", "codex", "pi", "oh-my-pi", "opencode", "antigravity", "cursor", "gemini-cli", "t3"] {
        assert!(src_ids.contains(&expected), "missing source {expected} in {src_ids:?}");
    }

    strip_volatile(&mut oracle);
    strip_volatile(&mut merged);
    assert_eq!(merged, oracle, "3-home merge across all 8 sources + T3 must match single scan exactly");

    let _ = fs::remove_dir_all(&root);
}

fn unsalted_fnv1a(bytes: &[u8]) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}")
}

/// Should-fix 1 + Nit 2: Canaries never leak, exported hashes are per-run salted (irreversible
/// against unsalted FNV-1a guessing), export files are written 0600, and importing an export
/// from the same machine does not increment `engine.machines`.
#[test]
fn export_privacy_canaries_salted_hashes_0600_and_same_machine_id() {
    let root = scratch("privacy-canary");
    let home = root.join("home");
    fs::create_dir_all(&home).unwrap();

    let canaries = [
        "CANARY_SECRET_PROMPT_ALPHA",
        "CANARY_SECRET_REPLY_BETA",
        "CANARY_SECRET_TOOL_ARG_GAMMA",
        "CANARY_SECRET_SHELL_CMD_DELTA",
        "CANARY_SECRET_FILE_PATH_EPSILON",
        "CANARY_SECRET_PARENT_DIR_ZETA",
        "CANARY_SECRET_HISTORY_DISPLAY_ETA",
        "CANARY_SECRET_PASTED_THETA",
    ];
    let sid = "99999999-9999-4999-8999-999999999999";
    let cwd = format!("/Users/test/CANARY_SECRET_PARENT_DIR_ZETA/private/my-app");
    let edit_path = format!("{cwd}/CANARY_SECRET_FILE_PATH_EPSILON.rs");
    let lines = format!(
        concat!(
            r#"{{"type":"user","timestamp":"2026-03-02T10:00:00.000Z","cwd":"{cwd}","sessionId":"{sid}","uuid":"u1","message":{{"role":"user","content":"do the thing"}}}}"#, "\n",
            r#"{{"type":"user","timestamp":"2026-03-02T10:00:30.000Z","cwd":"{cwd}","sessionId":"{sid}","uuid":"u2","message":{{"role":"user","content":"please fix CANARY_SECRET_PROMPT_ALPHA"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-03-02T10:01:00.000Z","cwd":"{cwd}","sessionId":"{sid}","uuid":"a1","message":{{"id":"m1","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"I fixed CANARY_SECRET_REPLY_BETA"}},{{"type":"tool_use","id":"tu1","name":"Edit","input":{{"file_path":"{edit_path}","old_string":"CANARY_SECRET_TOOL_ARG_GAMMA","new_string":"x"}}}},{{"type":"tool_use","id":"tu2","name":"Bash","input":{{"command":"echo CANARY_SECRET_SHELL_CMD_DELTA && cargo test"}}}}],"usage":{{"input_tokens":100,"output_tokens":50}}}}}}"#, "\n",
            r#"{{"type":"user","timestamp":"2026-03-02T10:03:00.000Z","cwd":"{cwd}","sessionId":"{sid}","uuid":"tr1","message":{{"role":"user","content":[{{"type":"tool_result","tool_use_id":"tu1","content":"ok"}},{{"type":"tool_result","tool_use_id":"tu2","content":"ok"}}]}}}}"#, "\n",
        ),
        cwd = cwd, sid = sid, edit_path = edit_path,
    );
    write_file(&home.join(format!(".claude/projects/my-app/{sid}.jsonl")), &lines);
    write_file(
        &home.join(".claude/history.jsonl"),
        &format!(r#"{{"display":"CANARY_SECRET_HISTORY_DISPLAY_ETA","pastedContents":{{"1":{{"id":1,"type":"text","content":"CANARY_SECRET_PASTED_THETA"}}}},"project":"{cwd}","sessionId":"old-sid","timestamp":1772359200000}}"#),
    );

    let exp_1 = root.join("export1.json");
    let exp_2 = root.join("export2.json");
    let res1 = run_wrapped(&home, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", exp_1.to_str().unwrap()]);
    assert!(res1.status.success(), "export1 failed: {}", String::from_utf8_lossy(&res1.stderr));
    let res2 = run_wrapped(&home, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", exp_2.to_str().unwrap()]);
    assert!(res2.status.success(), "export2 failed: {}", String::from_utf8_lossy(&res2.stderr));

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(&exp_1).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "engine export file must be written 0600, got {mode:o}");
    }

    let text1 = fs::read_to_string(&exp_1).unwrap();
    for c in canaries {
        assert!(!text1.contains(c), "privacy canary leaked into export: {c}");
    }
    assert!(!text1.contains("/Users/"), "absolute path leaked into export");
    assert!(!text1.contains("/private/"), "folder path leaked into export");
    assert!(text1.contains("\"my-app\""), "project display label should be preserved");

    // Verify unsalted FNV-1a hashes of short prompt ("do the thing") and project path do NOT match!
    assert!(!text1.contains(&unsalted_fnv1a(b"do the thing")), "short prompt hash must be per-run salted");
    assert!(!text1.contains(&unsalted_fnv1a(cwd.as_bytes())), "project dir key hash must be per-run salted");

    // Verify two standalone exports use different per-run salts while keeping the same random machineId
    let doc1: Value = serde_json::from_str(&text1).unwrap();
    let doc2: Value = serde_json::from_str(&fs::read_to_string(&exp_2).unwrap()).unwrap();
    assert_eq!(doc1["machineId"], doc2["machineId"], "machineId must persist across runs on the same machine");
    assert_ne!(doc1["sessions"][0]["project"]["key"], doc2["sessions"][0]["project"]["key"], "standalone exports must use fresh random salts");
    assert_ne!(doc1["sessions"][0]["msgs"][0]["short"], doc2["sessions"][0]["msgs"][0]["short"], "short prompt hash must differ across fresh salts");

    // Nit 2: importing an export from THIS same machine (with matching salt) must NOT set engine.machines = 2!
    let exp_self = root.join("exp_self.json");
    assert!(run_wrapped(&home, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_self.to_str().unwrap()]).status.success());
    let self_import_out = root.join("self_import.json");
    let self_res = run_wrapped(&home, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--import", exp_self.to_str().unwrap(), "--out", self_import_out.to_str().unwrap()]);
    assert!(self_res.status.success(), "self-import failed: {}", String::from_utf8_lossy(&self_res.stderr));
    let self_recap: Value = serde_json::from_slice(&fs::read(&self_import_out).unwrap()).unwrap();
    assert!(self_recap["engine"].get("machines").is_none(), "importing an export from the same machine must not increment engine.machines");

    let _ = fs::remove_dir_all(&root);
}

/// Should-fix 2: Import validation refuses bad schema versions, path-bearing keys/labels,
/// control characters, oversized labels, and capped numeric overflows.
#[test]
fn import_refuses_bad_schema_labels_and_numeric_overflows() {
    let root = scratch("bad-schema");
    let home = root.join("home");
    fs::create_dir_all(&home).unwrap();

    let base_session = |project_json: &str, extra_fields: &str| -> String {
        format!(
            r#"{{"schema":1,"engineVersion":"0.1.1","machineId":"0123456789abcdef0123456789abcdef","saltCheck":"0123456789abcdef","period":{{"from":"2026-03-01","to":"2026-03-07"}},"homes":{{}},"appRecord":false,"skippedRecords":0,"truncatedRecords":0,"excluded":[],"sessions":[{{"source":"claude-code","id":"s1","contentHash":"0123456789abcdef","origin":"open","sampleRoute":true,"project":{project_json},"msgs":[],"first":{{"words":0,"lines":0,"structuredLines":0,"alt":[]}},"sent":[],"sentHeads":[],"sentShort":[],"sentCalls":[],"interruptions":[],"abortBefore":[],"models":["claude-sonnet-4-6"],"responses":[],"toolCalls":0,"spawns":0,"commits":0,"pullRequests":0,"testRuns":0,"fileKeys":[],"stack":{{}},"intervals":[],"acts":[],"bytes":0{extra_fields}}}],"history":[]}}"#
        )
    };

    let long_label = "a".repeat(200);
    let cases: [(&str, String, &str); 7] = [
        (
            "wrong-schema.json",
            r#"{"schema":99,"engineVersion":"9.0.0","machineId":"0123456789abcdef0123456789abcdef","period":{"from":"2026-03-01","to":"2026-03-07"},"homes":{},"appRecord":false,"skippedRecords":0,"truncatedRecords":0,"excluded":[],"sessions":[],"history":[]}"#.to_string(),
            "schema version 99 is not supported (expected 1)",
        ),
        (
            "path-key.json",
            base_session(r#"{"key":"dir:/Users/test/app","label":"app","bucket":false}"#, ""),
            "must not contain a file path",
        ),
        (
            "slash-label.json",
            base_session(r#"{"key":"dir:0123456789abcdef","label":"foo/bar","bucket":false}"#, ""),
            "must not contain a file path",
        ),
        (
            "ctrl-label.json",
            base_session(r#"{"key":"dir:0123456789abcdef","label":"bad\u0007label","bucket":false}"#, ""),
            "must not contain control characters",
        ),
        (
            "long-label.json",
            base_session(&format!(r#"{{"key":"dir:0123456789abcdef","label":"{long_label}","bucket":false}}"#), ""),
            "exceeds maximum length",
        ),
        (
            "huge-tokens.json",
            format!(
                r#"{{"schema":1,"engineVersion":"0.1.1","machineId":"0123456789abcdef0123456789abcdef","saltCheck":"0123456789abcdef","period":{{"from":"2026-03-01","to":"2026-03-07"}},"homes":{{}},"appRecord":false,"skippedRecords":0,"truncatedRecords":0,"excluded":[],"sessions":[{{"source":"claude-code","id":"s1","contentHash":"0123456789abcdef","origin":"open","sampleRoute":true,"project":null,"msgs":[],"first":{{"words":0,"lines":0,"structuredLines":0,"alt":[]}},"sent":[],"sentHeads":[],"sentShort":[],"sentCalls":[],"interruptions":[],"abortBefore":[],"models":["claude-sonnet-4-6"],"responses":[{{"ts":1772442000000,"model":0,"tokens":{{"input":18446744073709551615,"output":0,"cacheRead":0,"cacheWrite":0,"reasoning":0}}}}],"toolCalls":0,"spawns":0,"commits":0,"pullRequests":0,"testRuns":0,"fileKeys":[],"stack":{{}},"intervals":[],"acts":[],"bytes":0}}],"history":[]}}"#
            ),
            "token count exceeds cap",
        ),
        (
            "huge-counter.json",
            format!(
                r#"{{"schema":1,"engineVersion":"0.1.1","machineId":"0123456789abcdef0123456789abcdef","saltCheck":"0123456789abcdef","period":{{"from":"2026-03-01","to":"2026-03-07"}},"homes":{{}},"appRecord":false,"skippedRecords":0,"truncatedRecords":0,"excluded":[],"sessions":[{{"source":"claude-code","id":"s1","contentHash":"0123456789abcdef","origin":"open","sampleRoute":true,"project":null,"msgs":[],"first":{{"words":0,"lines":0,"structuredLines":0,"alt":[]}},"sent":[],"sentHeads":[],"sentShort":[],"sentCalls":[],"interruptions":[],"abortBefore":[],"models":[],"responses":[],"toolCalls":99999999,"spawns":0,"commits":0,"pullRequests":0,"testRuns":0,"fileKeys":[],"stack":{{}},"intervals":[],"acts":[],"bytes":0}}],"history":[]}}"#
            ),
            "counter exceeds cap",
        ),
    ];

    for (name, body, expected_err) in cases {
        let path = root.join(name);
        fs::write(&path, body).unwrap();
        let res = run_wrapped(&home, &["scan", "--only-imports", "--import", path.to_str().unwrap(), "--out", "-"]);
        assert_eq!(res.status.code(), Some(2), "{name} must exit 2");
        let err = String::from_utf8_lossy(&res.stderr);
        assert!(err.contains(expected_err), "{name}: expected {expected_err:?} in stderr, got: {err}");
    }

    let _ = fs::remove_dir_all(&root);
}

/// Council #1: Pi/Oh My Pi `pi-file-*` IDs in exports must be re-keyed with the run salt across
/// session IDs, parents, excluded IDs, and T3 keys/parents so absolute paths cannot be reversed.
#[test]
fn council_1_pi_ids_rekeyed_with_salt() {
    let root = scratch("council-1-pi-ids");
    let home = root.join("home");
    fs::create_dir_all(&home).unwrap();

    let cwd = "/Users/test/code/pi-secret";
    let parent_sid = "aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb";
    let child_sid = "cccccccc-1111-4222-8333-dddddddddddd";
    let excl_sid = "eeeeeeee-1111-4222-8333-ffffffffffff";
    let parent_rel = format!(".pi/agent/sessions/--Users-synth-code-pi-secret--/2026-03-02T10-00-00-000Z_{parent_sid}.jsonl");
    let child_rel = format!(".pi/agent/sessions/--Users-synth-code-pi-secret--/2026-03-02T10-00-00-000Z_{parent_sid}/ab12cd34/run-0/session.jsonl");
    let excl_rel = format!(".pi/agent/sessions/--Users-synth-code-pi-secret--/2026-03-02T10-05-00-000Z_{excl_sid}.jsonl");

    let parent_path = home.join(&parent_rel);
    write_file(&parent_path, &pi_session_lines(parent_sid, cwd, 2, 10, 0, "build the parent task"));
    let child_lines = format!(
        concat!(
            r#"{{"type":"session","version":3,"id":"{child_sid}","timestamp":"2026-03-02T10:01:00.000Z","cwd":"{cwd}"}}"#, "\n",
            r#"{{"type":"message","id":"mc1","timestamp":"2026-03-02T10:01:05.000Z","message":{{"role":"user","content":"subagent step"}}}}"#, "\n",
            r#"{{"type":"message","id":"mc2","timestamp":"2026-03-02T10:03:00.000Z","message":{{"role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"done"}}],"usage":{{"input":100,"output":40,"cacheRead":0,"cacheWrite":0}}}}}}"#, "\n",
        ),
        child_sid = child_sid, cwd = cwd,
    );
    write_file(&home.join(&child_rel), &child_lines);
    let excl_lines = format!(
        concat!(
            r#"{{"type":"session","version":3,"id":"{excl_sid}","timestamp":"2026-03-02T10:05:00.000Z","cwd":"{cwd}"}}"#, "\n",
            r#"{{"type":"message","id":"me1","timestamp":"2026-03-02T10:05:05.000Z","message":{{"role":"user","content":"[wywo-facts-pack v1] internal"}}}}"#, "\n",
        ),
        excl_sid = excl_sid, cwd = cwd,
    );
    write_file(&home.join(&excl_rel), &excl_lines);

    let canon_parent = fs::canonicalize(&parent_path).unwrap();
    let unsalted_parent_id = format!("pi-file-{}", unsalted_fnv1a(canon_parent.as_os_str().as_encoded_bytes()));

    let t3_sql = format!(
        r#"
        insert into orchestration_v2_projection_threads values ('t-pi', '2026-03-02T10:00:00Z', null, '{{"createdBy":"user"}}');
        insert into orchestration_v2_projection_provider_threads values ('pt-pi', 't-pi', 'pi', 'pi', '{{"nativeThreadRef":{{"nativeId":"{}"}},"createdAt":"2026-03-02T10:00:00Z"}}');
        insert into orchestration_v2_projection_runs values ('r-pi', 't-pi', 'pi', 'pt-pi', '{{}}');
        insert into orchestration_v2_projection_messages values ('m-pi1', 't-pi', 'r-pi', 'user', '2026-03-02T10:00:05Z', '{{"createdBy":"user","text":"build the parent task"}}');
        "#,
        canon_parent.to_str().unwrap()
    );
    create_t3_db(&home.join(".t3/userdata/statev2.sqlite"), &t3_sql);

    let salt1 = "11111111111111111111111111111111";
    let salt2 = "22222222222222222222222222222222";
    let e1 = root.join("e1.json");
    let e2 = root.join("e2.json");
    assert!(run_wrapped(&home, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", salt1, "--quiet", "--out", e1.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", salt2, "--quiet", "--out", e2.to_str().unwrap()]).status.success());

    let t1 = fs::read_to_string(&e1).unwrap();
    let t2 = fs::read_to_string(&e2).unwrap();
    assert!(!t1.contains(&unsalted_parent_id), "unsalted Pi file hash must never appear in export 1");
    assert!(!t2.contains(&unsalted_parent_id), "unsalted Pi file hash must never appear in export 2");

    let d1: Value = serde_json::from_str(&t1).unwrap();
    let d2: Value = serde_json::from_str(&t2).unwrap();
    let p1 = d1["sessions"].as_array().unwrap().iter().find(|s| s["dedupId"] == parent_sid).unwrap()["id"].as_str().unwrap();
    let p2 = d2["sessions"].as_array().unwrap().iter().find(|s| s["dedupId"] == parent_sid).unwrap()["id"].as_str().unwrap();
    assert!(p1.starts_with("pi-file-") && p2.starts_with("pi-file-"));
    assert_ne!(p1, p2, "Pi session IDs must change across salts");

    let c1_parent = d1["sessions"].as_array().unwrap().iter().find(|s| s["dedupId"] == child_sid).unwrap()["parent"].as_str().unwrap();
    assert_eq!(c1_parent, p1, "Pi child parent link must match re-keyed parent ID");
    assert!(d1["t3"]["sessions"].as_object().unwrap().contains_key(p1), "T3 Pi key must match re-keyed parent ID");

    let ex1 = d1["excluded"][0]["sessionId"].as_str().unwrap();
    let ex2 = d2["excluded"][0]["sessionId"].as_str().unwrap();
    assert_ne!(ex1, ex2, "excluded Pi session IDs must change across salts");

    // Round-trip must still match direct scan identically
    let direct_out = root.join("direct.json");
    let imp_out = root.join("imp.json");
    let empty = root.join("empty");
    fs::create_dir_all(&empty).unwrap();
    assert!(run_wrapped(&home, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", direct_out.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&empty, &["scan", "--only-imports", "--import", e1.to_str().unwrap(), "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", imp_out.to_str().unwrap()]).status.success());
    let mut direct: Value = serde_json::from_slice(&fs::read(&direct_out).unwrap()).unwrap();
    let mut imp: Value = serde_json::from_slice(&fs::read(&imp_out).unwrap()).unwrap();
    strip_volatile(&mut direct);
    strip_volatile(&mut imp);
    assert_eq!(imp, direct, "re-keyed Pi export round-trip must match direct scan");

    let _ = fs::remove_dir_all(&root);
}

/// Council #2: Mismatched salts must exit 2 with a plain message instead of silently doubling
/// projects and filesEdited; shared-salt merge on a shared edited file must match direct scan
/// (and leaving local file keys unsalted must fail this oracle).
#[test]
fn council_2_mismatched_salts_rejected_and_shared_file_oracle() {
    let root = scratch("council-2-salts");
    let home_a = root.join("a");
    let home_b = root.join("b");
    let home_all = root.join("all");
    let empty = root.join("empty");
    for h in [&home_a, &home_b, &home_all, &empty] {
        fs::create_dir_all(h).unwrap();
    }

    let cwd = "/Users/test/code/lantern";
    let shared_file = "/Users/test/code/lantern/src/shared.rs";
    let sa = "22222222-2222-4222-8222-222222222220";
    let sb = "22222222-2222-4222-8222-222222222221";
    let la = claude_session_lines(sa, cwd, 10, "edit shared on A", shared_file, "cargo test");
    let lb = claude_session_lines(sb, cwd, 14, "edit shared on B", shared_file, "cargo test");
    write_file(&home_a.join(format!(".claude/projects/lantern/{sa}.jsonl")), &la);
    write_file(&home_b.join(format!(".claude/projects/lantern/{sb}.jsonl")), &lb);
    write_file(&home_all.join(format!(".claude/projects/lantern/{sa}.jsonl")), &la);
    write_file(&home_all.join(format!(".claude-b/projects/lantern/{sb}.jsonl")), &lb);

    let oracle_out = root.join("oracle.json");
    assert!(run_wrapped(&home_all, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", oracle_out.to_str().unwrap()]).status.success());
    let mut oracle: Value = serde_json::from_slice(&fs::read(&oracle_out).unwrap()).unwrap();
    assert_eq!(oracle["shipping"]["filesEdited"], 1);
    assert_eq!(oracle["totals"]["projects"], 1);

    // (i) Coordinated salt: local(a) + export(b) must match oracle exactly (filesEdited == 1, projects == 1)
    let exp_b_same = root.join("exp_b_same.json");
    assert!(run_wrapped(&home_b, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_b_same.to_str().unwrap()]).status.success());
    let merged_out = root.join("merged_same.json");
    let merged_res = run_wrapped(&home_a, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--import", exp_b_same.to_str().unwrap(), "--quiet", "--out", merged_out.to_str().unwrap()]);
    assert!(merged_res.status.success(), "shared-salt merge failed: {}", String::from_utf8_lossy(&merged_res.stderr));
    let mut merged: Value = serde_json::from_slice(&fs::read(&merged_out).unwrap()).unwrap();
    strip_volatile(&mut oracle);
    strip_volatile(&mut merged);
    assert_eq!(merged, oracle, "shared-salt merge on a file edited on both homes must match direct scan (filesEdited=1)");

    // (ii) Standalone export imported into local scan with no --salt -> must exit 2
    let exp_b_rand = root.join("exp_b_rand.json");
    assert!(run_wrapped(&home_b, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", exp_b_rand.to_str().unwrap()]).status.success());
    let res_no_salt = run_wrapped(&home_a, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--import", exp_b_rand.to_str().unwrap(), "--quiet", "--out", "-"]);
    assert_eq!(res_no_salt.status.code(), Some(2), "local + random-salt import without --salt must exit 2");
    assert!(String::from_utf8_lossy(&res_no_salt.stderr).to_ascii_lowercase().contains("salt"));

    // (iii) Two standalone exports with independent random salts -> --only-imports must exit 2
    let exp_a_rand = root.join("exp_a_rand.json");
    assert!(run_wrapped(&home_a, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", exp_a_rand.to_str().unwrap()]).status.success());
    let res_two_rand = run_wrapped(&empty, &["scan", "--only-imports", "--from", "2026-03-01", "--to", "2026-03-07", "--import", exp_a_rand.to_str().unwrap(), "--import", exp_b_rand.to_str().unwrap(), "--quiet", "--out", "-"]);
    assert_eq!(res_two_rand.status.code(), Some(2), "two imports with different salts must exit 2");
    assert!(String::from_utf8_lossy(&res_two_rand.stderr).to_ascii_lowercase().contains("salt"));

    // (iv) Local scan with --salt + import created with a different salt -> must exit 2
    let res_mismatch = run_wrapped(&home_a, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--import", exp_b_rand.to_str().unwrap(), "--quiet", "--out", "-"]);
    assert_eq!(res_mismatch.status.code(), Some(2), "mismatched scan --salt vs import salt must exit 2");
    assert!(String::from_utf8_lossy(&res_mismatch.stderr).to_ascii_lowercase().contains("salt"));

    // (v) Single --only-imports stays allowed without --salt
    let res_single = run_wrapped(&empty, &["scan", "--only-imports", "--from", "2026-03-01", "--to", "2026-03-07", "--import", exp_b_rand.to_str().unwrap(), "--quiet", "--out", "-"]);
    assert!(res_single.status.success(), "single --only-imports must stay allowed: {}", String::from_utf8_lossy(&res_single.stderr));

    let _ = fs::remove_dir_all(&root);
}

/// Council #3: Clipping a wider export must reset `first`, recompute `"loop"` attribution on
/// remaining messages, and include `abort_before`, `interruptions`, and `sent_calls` in `all_in_range`.
#[test]
fn council_3_clip_start_edge_first_msg_loop_and_missing_fields() {
    let root = scratch("council-3-clip-edge");
    let home_brief = root.join("home_brief");
    let home_loop = root.join("home_loop");
    let home_intr = root.join("home_intr");
    let empty = root.join("empty");
    for h in [&home_brief, &home_loop, &home_intr, &empty] {
        fs::create_dir_all(h).unwrap();
    }
    let cwd = "/Users/test/code/clip-edge";

    // Case A: Agent sends a brief on 02-28, child session starts 02-28 with that brief, then receives a human prompt on 03-02.
    let brief_text = "Implement the nightly export pipeline and verify every edge case in tests.";
    let sender_sid = "33333333-1111-4111-8111-111111111111";
    let child_sid = "33333333-2222-4222-8222-222222222222";
    let sender_lines = format!(
        concat!(
            r#"{{"type":"user","timestamp":"2026-02-28T23:00:00.000Z","cwd":"{cwd}","sessionId":"{sender_sid}","uuid":"su1","message":{{"role":"user","content":"delegate this work"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-02-28T23:01:00.000Z","cwd":"{cwd}","sessionId":"{sender_sid}","uuid":"sa1","message":{{"id":"sm1","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"tool_use","id":"stu1","name":"Agent","input":{{"prompt":"{brief_text}"}}}}],"usage":{{"input_tokens":50,"output_tokens":30}}}}}}"#, "\n",
            r#"{{"type":"user","timestamp":"2026-02-28T23:02:00.000Z","cwd":"{cwd}","sessionId":"{sender_sid}","uuid":"str1","message":{{"role":"user","content":[{{"type":"tool_result","tool_use_id":"stu1","content":"ok"}}]}}}}"#, "\n",
        ),
        cwd = cwd, sender_sid = sender_sid, brief_text = brief_text,
    );
    let child_lines = format!(
        concat!(
            r#"{{"type":"user","timestamp":"2026-02-28T23:01:05.000Z","cwd":"{cwd}","sessionId":"{child_sid}","uuid":"cu1","message":{{"role":"user","content":"{brief_text}"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-02-28T23:05:00.000Z","cwd":"{cwd}","sessionId":"{child_sid}","uuid":"ca1","message":{{"id":"cm1","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"working"}}],"usage":{{"input_tokens":100,"output_tokens":50}}}}}}"#, "\n",
            r#"{{"type":"user","timestamp":"2026-03-02T10:00:00.000Z","cwd":"{cwd}","sessionId":"{child_sid}","uuid":"cu2","message":{{"role":"user","content":"looks good, please ship it"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-03-02T10:02:00.000Z","cwd":"{cwd}","sessionId":"{child_sid}","uuid":"ca2","message":{{"id":"cm2","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"shipped"}}],"usage":{{"input_tokens":100,"output_tokens":50}}}}}}"#, "\n",
        ),
        cwd = cwd, child_sid = child_sid, brief_text = brief_text,
    );
    write_file(&home_brief.join(format!(".claude/projects/clip-edge/{sender_sid}.jsonl")), &sender_lines);
    write_file(&home_brief.join(format!(".claude/projects/clip-edge/{child_sid}.jsonl")), &child_lines);

    let direct_a_f = root.join("direct_a.json");
    let exp_a_f = root.join("exp_a.json");
    let clip_a_f = root.join("clip_a.json");
    assert!(run_wrapped(&home_brief, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", direct_a_f.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home_brief, &["export", "--from", "2026-02-27", "--to", "2026-03-09", "--salt", TEST_SALT, "--quiet", "--out", exp_a_f.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&empty, &["scan", "--only-imports", "--import", exp_a_f.to_str().unwrap(), "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", clip_a_f.to_str().unwrap()]).status.success());
    let mut direct_a: Value = serde_json::from_slice(&fs::read(&direct_a_f).unwrap()).unwrap();
    let mut clip_a: Value = serde_json::from_slice(&fs::read(&clip_a_f).unwrap()).unwrap();
    strip_volatile(&mut direct_a);
    strip_volatile(&mut clip_a);
    assert_eq!(clip_a, direct_a, "Case A: clipped session starting before window with agent brief must match direct scan");

    // Case B: Same prompt 3x before midnight on 03-01 and 1x after midnight on 03-02, clipped to 03-02..03-02.
    let loop_sid = "33333333-3333-4333-8333-333333333333";
    let mut loop_lines = String::new();
    for (i, ts) in [
        "2026-03-01T23:10:00.000Z",
        "2026-03-01T23:25:00.000Z",
        "2026-03-01T23:45:00.000Z",
        "2026-03-02T00:05:00.000Z",
    ].iter().enumerate() {
        let ats = ts.replace(":00.000Z", ":30.000Z");
        loop_lines.push_str(&format!(
            concat!(
                r#"{{"type":"user","timestamp":"{ts}","cwd":"{cwd}","sessionId":"{loop_sid}","uuid":"lu{i}","message":{{"role":"user","content":"please check the import pipeline and report any errors"}}}}"#, "\n",
                r#"{{"type":"assistant","timestamp":"{ats}","cwd":"{cwd}","sessionId":"{loop_sid}","uuid":"la{i}","message":{{"id":"lm{i}","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"checked"}}],"usage":{{"input_tokens":50,"output_tokens":20}}}}}}"#, "\n",
            ),
            ts = ts, ats = ats, cwd = cwd, loop_sid = loop_sid, i = i,
        ));
    }
    write_file(&home_loop.join(format!(".claude/projects/clip-edge/{loop_sid}.jsonl")), &loop_lines);

    let direct_b_f = root.join("direct_b.json");
    let exp_b_f = root.join("exp_b.json");
    let clip_b_f = root.join("clip_b.json");
    assert!(run_wrapped(&home_loop, &["scan", "--from", "2026-03-02", "--to", "2026-03-02", "--quiet", "--out", direct_b_f.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home_loop, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_b_f.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&empty, &["scan", "--only-imports", "--import", exp_b_f.to_str().unwrap(), "--from", "2026-03-02", "--to", "2026-03-02", "--quiet", "--out", clip_b_f.to_str().unwrap()]).status.success());
    let mut direct_b: Value = serde_json::from_slice(&fs::read(&direct_b_f).unwrap()).unwrap();
    let mut clip_b: Value = serde_json::from_slice(&fs::read(&clip_b_f).unwrap()).unwrap();
    assert_eq!(direct_b["totals"]["prompts"], 1);
    assert_eq!(direct_b["totals"]["agentStartedSessions"], 0);
    strip_volatile(&mut direct_b);
    strip_volatile(&mut clip_b);
    assert_eq!(clip_b, direct_b, "Case B: clipped loop prompt after midnight must match direct scan (1 prompt, 0 agentStarted)");

    // Case C: Interruption timestamp outside range when acts/msgs are inside range (tests all_in_range completeness).
    let intr_sid = "33333333-4444-4444-8444-444444444444";
    let intr_lines = format!(
        concat!(
            r#"{{"type":"user","timestamp":"2026-02-28T23:55:00.000Z","cwd":"{cwd}","sessionId":"{intr_sid}","uuid":"iu0","message":{{"role":"user","content":"[Request interrupted by user]"}}}}"#, "\n",
            r#"{{"type":"user","timestamp":"2026-03-02T10:00:00.000Z","cwd":"{cwd}","sessionId":"{intr_sid}","uuid":"iu1","message":{{"role":"user","content":"continue cleanly"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-03-02T10:02:00.000Z","cwd":"{cwd}","sessionId":"{intr_sid}","uuid":"ia1","message":{{"id":"im1","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"done"}}],"usage":{{"input_tokens":50,"output_tokens":20}}}}}}"#, "\n",
        ),
        cwd = cwd, intr_sid = intr_sid,
    );
    write_file(&home_intr.join(format!(".claude/projects/clip-edge/{intr_sid}.jsonl")), &intr_lines);
    let direct_c_f = root.join("direct_c.json");
    let exp_c_f = root.join("exp_c.json");
    let clip_c_f = root.join("clip_c.json");
    assert!(run_wrapped(&home_intr, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", direct_c_f.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home_intr, &["export", "--from", "2026-02-27", "--to", "2026-03-09", "--salt", TEST_SALT, "--quiet", "--out", exp_c_f.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&empty, &["scan", "--only-imports", "--import", exp_c_f.to_str().unwrap(), "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", clip_c_f.to_str().unwrap()]).status.success());
    let mut direct_c: Value = serde_json::from_slice(&fs::read(&direct_c_f).unwrap()).unwrap();
    let mut clip_c: Value = serde_json::from_slice(&fs::read(&clip_c_f).unwrap()).unwrap();
    strip_volatile(&mut direct_c);
    strip_volatile(&mut clip_c);
    assert_eq!(clip_c, direct_c, "Case C: clipped interruption before window must match direct scan");

    let _ = fs::remove_dir_all(&root);
}

/// Council #4: Two same-ID Claude transcripts with identical timestamps and counters that differ
/// only in prompt text must remain 2 sessions after a shared-salt merge, matching direct scan.
#[test]
fn council_4_same_id_different_prompt_text_stay_separate() {
    let root = scratch("council-4-same-id-text");
    let left = root.join("left");
    let right = root.join("right");
    let both = root.join("both");
    let empty = root.join("empty");
    for h in [&left, &right, &both, &empty] {
        fs::create_dir_all(h).unwrap();
    }

    let sid = "55555555-5555-4555-8555-555555555555";
    let cwd = "/work/example/review";
    let f = "/work/example/review/index.ts";
    let l1 = claude_session_lines(sid, cwd, 10, "review the changes", f, "cargo test");
    let l2 = claude_session_lines(sid, cwd, 10, "rerun the build", f, "cargo test");
    write_file(&left.join(format!(".claude/projects/original/{sid}.jsonl")), &l1);
    write_file(&right.join(format!(".claude/projects/edited-copy/{sid}.jsonl")), &l2);
    write_file(&both.join(format!(".claude/projects/original/{sid}.jsonl")), &l1);
    write_file(&both.join(format!(".claude-b/projects/edited-copy/{sid}.jsonl")), &l2);

    let direct_f = root.join("direct.json");
    let exp_l = root.join("exp_l.json");
    let exp_r = root.join("exp_r.json");
    let merged_f = root.join("merged.json");
    assert!(run_wrapped(&both, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", direct_f.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&left, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_l.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&right, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_r.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&empty, &["scan", "--only-imports", "--import", exp_l.to_str().unwrap(), "--import", exp_r.to_str().unwrap(), "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", merged_f.to_str().unwrap()]).status.success());

    let mut direct: Value = serde_json::from_slice(&fs::read(&direct_f).unwrap()).unwrap();
    let mut merged: Value = serde_json::from_slice(&fs::read(&merged_f).unwrap()).unwrap();
    assert_eq!(direct["totals"]["sessions"], 2);
    assert_eq!(merged["totals"]["sessions"], 2, "different-text same-ID sessions must not collapse on merge");
    strip_volatile(&mut direct);
    strip_volatile(&mut merged);
    assert_eq!(merged, direct);

    let _ = fs::remove_dir_all(&root);
}

/// Council #5: Distinct unplaced T3 messages at the exact same millisecond must not collapse
/// on single-machine round trip or cross-machine merge, while identical copies still dedup.
#[test]
fn council_5_t3_distinct_messages_same_millisecond() {
    let root = scratch("council-5-t3-same-ms");
    let one = root.join("one");
    let two = root.join("two");
    let both = root.join("both");
    let empty = root.join("empty");
    for h in [&one, &two, &both, &empty] {
        fs::create_dir_all(h).unwrap();
    }

    let sql_alpha = r#"
        insert into orchestration_v2_projection_threads values ('thread-alpha', '2026-03-02T14:25:00.000Z', null, '{"createdBy":"user"}');
        insert into orchestration_v2_projection_provider_threads values ('thread-alpha-provider', 'thread-alpha', 'claudeAgent', 'claudeAgent', '{}');
        insert into orchestration_v2_projection_messages values ('thread-alpha-message', 'thread-alpha', null, 'user', '2026-03-02T14:25:00.000Z', '{"createdBy":"user","text":"check thread-alpha"}');
    "#;
    let sql_beta = r#"
        insert into orchestration_v2_projection_threads values ('thread-beta', '2026-03-02T14:25:00.000Z', null, '{"createdBy":"user"}');
        insert into orchestration_v2_projection_provider_threads values ('thread-beta-provider', 'thread-beta', 'claudeAgent', 'claudeAgent', '{}');
        insert into orchestration_v2_projection_messages values ('thread-beta-message', 'thread-beta', null, 'user', '2026-03-02T14:25:00.000Z', '{"createdBy":"user","text":"check thread-beta"}');
    "#;
    create_t3_db(&one.join(".t3/userdata/statev2.sqlite"), sql_alpha);
    create_t3_db(&two.join(".t3/userdata/statev2.sqlite"), &format!("{sql_alpha}\n{sql_beta}"));
    create_t3_db(&both.join(".t3/userdata/statev2.sqlite"), &format!("{sql_alpha}\n{sql_beta}"));

    let direct_f = root.join("direct.json");
    let exp_one = root.join("exp_one.json");
    let exp_two = root.join("exp_two.json");
    let exp_both = root.join("exp_both.json");
    let rt_f = root.join("rt.json");
    let merged_f = root.join("merged.json");
    assert!(run_wrapped(&both, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", direct_f.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&one, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_one.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&two, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_two.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&both, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_both.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&empty, &["scan", "--only-imports", "--import", exp_both.to_str().unwrap(), "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", rt_f.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&empty, &["scan", "--only-imports", "--import", exp_one.to_str().unwrap(), "--import", exp_two.to_str().unwrap(), "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", merged_f.to_str().unwrap()]).status.success());

    let direct: Value = serde_json::from_slice(&fs::read(&direct_f).unwrap()).unwrap();
    let rt: Value = serde_json::from_slice(&fs::read(&rt_f).unwrap()).unwrap();
    let merged: Value = serde_json::from_slice(&fs::read(&merged_f).unwrap()).unwrap();
    assert_eq!(direct["totals"]["prompts"], 2);
    assert_eq!(rt["totals"]["prompts"], 2, "single-machine round-trip must preserve 2 distinct T3 messages at same ms");
    assert_eq!(merged["totals"]["prompts"], 2, "cross-machine merge must dedup alpha copy while keeping beta at same ms");

    let _ = fs::remove_dir_all(&root);
}

/// Council #6: Local filesystem model paths must never leak into exports and must be rejected on import.
#[test]
fn council_6_local_model_paths_sanitized_and_rejected_on_import() {
    let root = scratch("council-6-local-models");
    let home = root.join("home");
    fs::create_dir_all(&home).unwrap();

    let sid = "44444444-4444-4444-8444-444444444444";
    let cwd = "/work/example/review";
    let local_model = "/Users/someone/synthetic_secret_user/models/private.gguf";
    let claude_lines = format!(
        concat!(
            r#"{{"type":"user","timestamp":"2026-03-02T12:00:00.000Z","cwd":"{cwd}","sessionId":"{sid}","uuid":"u1","message":{{"role":"user","content":"run local model"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-03-02T12:01:00.000Z","cwd":"{cwd}","sessionId":"{sid}","uuid":"a1","message":{{"id":"m1","role":"assistant","model":"{local_model}","content":[{{"type":"text","text":"ok"}}],"usage":{{"input_tokens":50,"output_tokens":20}}}}}}"#, "\n",
        ),
        cwd = cwd, sid = sid, local_model = local_model,
    );
    write_file(&home.join(format!(".claude/projects/example/{sid}.jsonl")), &claude_lines);

    let pi_sid = "66666666-6666-4666-8666-666666666666";
    let pi_lines = format!(
        concat!(
            r#"{{"type":"session","version":3,"id":"{pi_sid}","timestamp":"2026-03-02T12:05:00.000Z","cwd":"{cwd}"}}"#, "\n",
            r#"{{"type":"message","id":"p1","timestamp":"2026-03-02T12:05:05.000Z","message":{{"role":"user","content":"run pi local"}}}}"#, "\n",
            r#"{{"type":"message","id":"p2","timestamp":"2026-03-02T12:06:00.000Z","message":{{"role":"assistant","model":"{local_model}","content":[{{"type":"text","text":"ok"}}],"usage":{{"input":20,"output":10,"cacheRead":0,"cacheWrite":0}}}}}}"#, "\n",
        ),
        pi_sid = pi_sid, cwd = cwd, local_model = local_model,
    );
    write_file(&home.join(format!(".pi/agent/sessions/--work-example-review--/2026-03-02T12-05-00-000Z_{pi_sid}.jsonl")), &pi_lines);

    let exp_f = root.join("exp.json");
    assert!(run_wrapped(&home, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_f.to_str().unwrap()]).status.success());
    let exp_text = fs::read_to_string(&exp_f).unwrap();
    assert!(!exp_text.contains("synthetic_secret_user"), "local model directory path leaked into export");
    assert!(!exp_text.contains("/Users/"), "absolute path leaked into export via models");
    assert!(!exp_text.contains("private.gguf"), "local weight filename must not leak into export");
    let exp_doc_check: Value = serde_json::from_str(&exp_text).unwrap();
    assert!(
        exp_doc_check["sessions"][0]["models"].as_array().unwrap().iter().any(|m| m.is_object() && m["family"].is_string() && m["id"].is_string()),
        "local model paths must be exported as redacted {{family, id}} objects"
    );

    // Importing a crafted export containing a path-like model must exit 2.
    let bad_path = root.join("bad_model.json");
    let mut doc: Value = serde_json::from_str(&exp_text).unwrap();
    doc["sessions"][0]["models"] = serde_json::json!(["/Users/someone/models/private.gguf"]);
    fs::write(&bad_path, serde_json::to_vec(&doc).unwrap()).unwrap();
    let res = run_wrapped(&home, &["scan", "--only-imports", "--import", bad_path.to_str().unwrap(), "--out", "-"]);
    assert_eq!(res.status.code(), Some(2), "path-like model in import must exit 2");

    let _ = fs::remove_dir_all(&root);
}

/// Council #8: Unloadable --tz must exit 2 (never silently fall back to UTC), while --from-ms/--to-ms
/// lets a UTC remote export exact local-timezone epoch bounds without needing tzdata.
#[test]
fn council_8_unloadable_tz_fails_and_epoch_bounds_work() {
    let root = scratch("council-8-tz-and-epoch");
    let home_local = root.join("local");
    let home_remote = root.join("remote");
    let home_all = root.join("all");
    for h in [&home_local, &home_remote, &home_all] {
        fs::create_dir_all(h).unwrap();
    }

    let cwd = "/Users/test/code/lantern";
    let sa = "88888888-1111-4111-8111-111111111111";
    let sb = "88888888-2222-4222-8222-222222222222";
    let la = claude_session_lines(sa, cwd, 18, "local work", "/Users/test/code/lantern/a.rs", "cargo test");
    let lb = format!(
        concat!(
            r#"{{"type":"user","timestamp":"2026-03-08T02:00:00.000Z","cwd":"{cwd}","sessionId":"{sb}","uuid":"u1","message":{{"role":"user","content":"evening LA work"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-03-08T02:05:00.000Z","cwd":"{cwd}","sessionId":"{sb}","uuid":"a1","message":{{"id":"m1","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"ok"}}],"usage":{{"input_tokens":100,"output_tokens":40}}}}}}"#, "\n",
        ),
        cwd = cwd, sb = sb,
    );
    write_file(&home_local.join(format!(".claude/projects/lantern/{sa}.jsonl")), &la);
    write_file(&home_remote.join(format!(".claude/projects/lantern/{sb}.jsonl")), &lb);
    write_file(&home_all.join(format!(".claude/projects/lantern/{sa}.jsonl")), &la);
    write_file(&home_all.join(format!(".claude-b/projects/lantern/{sb}.jsonl")), &lb);

    // 1. Unloadable timezone must exit 2
    let bad_tz = run_wrapped_env(
        &home_remote,
        &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--tz", "America/No_Such_City", "--salt", TEST_SALT, "--quiet", "--out", "-"],
        "UTC",
    );
    assert_eq!(bad_tz.status.code(), Some(2), "unloadable --tz must exit 2, stderr={}", String::from_utf8_lossy(&bad_tz.stderr));

    // 2. Exact epoch bounds for 2026-03-01..2026-03-07 in America/Los_Angeles (PST = UTC-8):
    // 2026-03-01T00:00:00-08:00 = 2026-03-01T08:00:00Z = 1772352000000
    // 2026-03-08T00:00:00-08:00 - 1ms = 2026-03-08T07:59:59.999Z = 1772956799999
    let exp_ms = root.join("exp_ms.json");
    let exp_res = run_wrapped_env(
        &home_remote,
        &[
            "export", "--from", "2026-03-01", "--to", "2026-03-07",
            "--from-ms", "1772352000000", "--to-ms", "1772956799999",
            "--salt", TEST_SALT, "--quiet", "--out", exp_ms.to_str().unwrap(),
        ],
        "UTC",
    );
    assert!(exp_res.status.success(), "epoch-bounded export failed: {}", String::from_utf8_lossy(&exp_res.stderr));

    let oracle_f = root.join("oracle_la.json");
    let merged_f = root.join("merged_la.json");
    assert!(run_wrapped_env(&home_all, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", oracle_f.to_str().unwrap()], "America/Los_Angeles").status.success());
    assert!(run_wrapped_env(&home_local, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--import", exp_ms.to_str().unwrap(), "--quiet", "--out", merged_f.to_str().unwrap()], "America/Los_Angeles").status.success());

    let mut oracle: Value = serde_json::from_slice(&fs::read(&oracle_f).unwrap()).unwrap();
    let mut merged: Value = serde_json::from_slice(&fs::read(&merged_f).unwrap()).unwrap();
    assert_eq!(oracle["totals"]["sessions"], 2);
    strip_volatile(&mut oracle);
    strip_volatile(&mut merged);
    assert_eq!(merged, oracle, "epoch-bounded UTC export must match America/Los_Angeles direct scan");

    let _ = fs::remove_dir_all(&root);
}

/// Council #10: FileIdentity must be independent of call/session order so direct scan and export
/// round-trip agree on per-project and global filesEdited even when an earlier session edits a
/// deleted worktree path and a later session discovers a live git root.
#[test]
fn council_10_file_identity_order_independent() {
    let root = scratch("council-10-file-id-order");
    let home = root.join("home");
    let empty = root.join("empty");
    fs::create_dir_all(&home).unwrap();
    fs::create_dir_all(&empty).unwrap();

    // Create a real live git checkout outside TMPDIR/var/folders (under $HOME/.cache/agent-wrapped,
    // so this works even when CARGO_TARGET_DIR is inside /tmp or TMPDIR).
    let real_home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| Path::new(bin()).parent().unwrap().to_path_buf());
    let work_base = real_home
        .join(".cache/agent-wrapped")
        .join(format!("test-c10-order-{}", std::process::id()));
    let _ = fs::remove_dir_all(&work_base);
    let main_repo = work_base.join("real-repos/myproj");
    fs::create_dir_all(main_repo.join(".git")).unwrap();
    let main_file = main_repo.join("src/lib.rs");
    write_file(&main_file, "fn main() {}\n");

    // Deleted worktree paths (do not exist on disk) whose repo name matches `myproj`.
    // Both sessions belong to project `myproj` (via `.t3/worktrees/myproj/<task>`).
    // Session 1 (larger file -> scanned first) edits `deleted_wt_1/src/lib.rs` while `by_name["myproj"]` is empty
    // (because neither session's cwd exists on disk!).
    // Session 2 (smaller file -> scanned second) edits `main_repo/src/lib.rs`, which triggers `git_root()` and
    // lazily registers `main_repo` in `by_name["myproj"]`.
    // Before the fix: fill_with_raw sees `myproj` with 2 distinct file keys (dir:deleted_wt vs dir:main_repo),
    // while export::build pre-warms `by_name` and sees 1 file key!
    let deleted_wt_1 = work_base.join("fake-home/.t3/worktrees/myproj/old-branch-1");
    let deleted_wt_2 = work_base.join("fake-home/.t3/worktrees/myproj/old-branch-2");
    let deleted_wt_file = deleted_wt_1.join("src/lib.rs");

    let s1 = "10101010-1111-4111-8111-111111111111";
    let s2 = "10101010-2222-4222-8222-222222222222";
    let pad = "x".repeat(400);
    let l1 = claude_session_lines(s1, deleted_wt_1.to_str().unwrap(), 9, &format!("edit in deleted worktree {pad}"), deleted_wt_file.to_str().unwrap(), "cargo test");
    let l2 = format!(
        concat!(
            r#"{{"type":"user","timestamp":"2026-03-02T11:00:00.000Z","cwd":"{cwd}","sessionId":"{s2}","uuid":"u2","message":{{"role":"user","content":"edit main repo file"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-03-02T11:01:00.000Z","cwd":"{cwd}","sessionId":"{s2}","uuid":"a2","message":{{"id":"m2","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"tool_use","id":"tu2","name":"Edit","input":{{"file_path":"{mf}","old_string":"a","new_string":"b"}}}}],"usage":{{"input_tokens":50,"output_tokens":20}}}}}}"#, "\n",
            r#"{{"type":"user","timestamp":"2026-03-02T11:02:00.000Z","cwd":"{cwd}","sessionId":"{s2}","uuid":"tr2","message":{{"role":"user","content":[{{"type":"tool_result","tool_use_id":"tu2","content":"ok"}}]}}}}"#, "\n",
        ),
        cwd = deleted_wt_2.to_str().unwrap(), s2 = s2, mf = main_file.to_str().unwrap(),
    );
    write_file(&home.join(format!(".claude/projects/a/{s1}.jsonl")), &l1);
    write_file(&home.join(format!(".claude/projects/b/{s2}.jsonl")), &l2);

    let direct_f = root.join("direct.json");
    let exp_f = root.join("exp.json");
    let rt_f = root.join("rt.json");
    assert!(run_wrapped(&home, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", direct_f.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_f.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&empty, &["scan", "--only-imports", "--import", exp_f.to_str().unwrap(), "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", rt_f.to_str().unwrap()]).status.success());

    let mut direct: Value = serde_json::from_slice(&fs::read(&direct_f).unwrap()).unwrap();
    let mut rt: Value = serde_json::from_slice(&fs::read(&rt_f).unwrap()).unwrap();
    let _ = fs::remove_dir_all(&work_base);
    let _ = fs::remove_dir_all(&root);

    assert_eq!(direct["shipping"]["filesEdited"], 1, "global filesEdited must be 1");
    assert_eq!(direct["projects"][0]["shipping"]["filesEdited"], 1, "per-project filesEdited must be 1");
    strip_volatile(&mut direct);
    strip_volatile(&mut rt);
    assert_eq!(rt, direct, "direct scan and export round-trip must agree on every project's filesEdited");
}

/// Council #11: Plain scans must NOT write `~/.config/wywo/machine-id`; only export/import writes it.
#[test]
fn council_11_machine_id_written_only_on_export_or_import() {
    let root = scratch("council-11-machine-id");
    let home = root.join("home");
    fs::create_dir_all(&home).unwrap();
    let sid = "11111111-1111-4111-8111-111111111111";
    write_file(
        &home.join(format!(".claude/projects/app/{sid}.jsonl")),
        &claude_session_lines(sid, "/work/app", 10, "plain scan", "/work/app/a.rs", "cargo test"),
    );

    let mid_file = home.join(".config/wywo/machine-id");
    assert!(run_wrapped(&home, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", root.join("plain.json").to_str().unwrap()]).status.success());
    assert!(!mid_file.exists(), "plain scan must NOT create machine-id");

    assert!(run_wrapped(&home, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", root.join("exp.json").to_str().unwrap()]).status.success());
    assert!(mid_file.exists(), "export must create machine-id");

    let _ = fs::remove_dir_all(&root);
}

/// Council #18: Importing an export whose period is narrower than the scan's period must warn on stderr.
#[test]
fn council_18_warn_on_narrower_import_period() {
    let root = scratch("council-18-narrower-period");
    let home = root.join("home");
    let empty = root.join("empty");
    fs::create_dir_all(&home).unwrap();
    fs::create_dir_all(&empty).unwrap();
    let sid = "18181818-1111-4111-8111-111111111111";
    write_file(
        &home.join(format!(".claude/projects/app/{sid}.jsonl")),
        &claude_session_lines(sid, "/work/app", 10, "narrow export", "/work/app/a.rs", "cargo test"),
    );

    let exp_f = root.join("exp.json");
    assert!(run_wrapped(&home, &["export", "--from", "2026-03-02", "--to", "2026-03-06", "--quiet", "--out", exp_f.to_str().unwrap()]).status.success());
    let res = run_wrapped(&empty, &["scan", "--only-imports", "--import", exp_f.to_str().unwrap(), "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", root.join("out.json").to_str().unwrap()]);
    assert!(res.status.success());
    let err = String::from_utf8_lossy(&res.stderr);
    assert!(err.contains("2026-03-02") && err.contains("2026-03-06") && err.to_ascii_lowercase().contains("narrower"), "expected narrower-period warning in stderr, got: {err}");

    let _ = fs::remove_dir_all(&root);
}

fn non_temp_work_base(label: &str) -> PathBuf {
    static N: AtomicUsize = AtomicUsize::new(0);
    let real_home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| Path::new(bin()).parent().unwrap().to_path_buf());
    let dir = real_home.join(".cache/agent-wrapped").join(format!(
        "test-r2-{}-{}-{label}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

/// Council R2 #1: Cross-machine projects and files must merge across different home roots
/// (/Users/test vs /home/someone) by git origin remote (read from .git/config on disk too)
/// or home-relative path for non-git folders, while non-git folders in different places under
/// home still stay split and direct scan uses the exact same keying.
#[test]
fn council_r2_1_cross_machine_different_home_paths_git_and_nongit() {
    let work = non_temp_work_base("cross-home");
    let mac_home = work.join("Users/alice");
    let linux_home = work.join("home/alice");
    let direct_home = work.join("direct/alice");
    let empty = work.join("empty");
    for d in [&mac_home, &linux_home, &direct_home, &empty] {
        fs::create_dir_all(d).unwrap();
    }

    // Git repo checked out at different paths and even different folder names on Mac vs Linux,
    // sharing the same git origin remote in `.git/config`.
    let mac_git = mac_home.join("code/lantern");
    let linux_git = linux_home.join("src/lantern-linux");
    fs::create_dir_all(mac_git.join(".git")).unwrap();
    fs::create_dir_all(linux_git.join(".git")).unwrap();
    write_file(&mac_git.join(".git/config"), "[core]\n\trepositoryformatversion = 0\n[remote \"origin\"]\n\turl = git@github.com:alice/lantern.git\n");
    write_file(&linux_git.join(".git/config"), "[remote \"origin\"]\n\turl = https://github.com/alice/lantern.git\n");
    write_file(&mac_git.join("src/main.rs"), "fn main() {}\n");
    write_file(&linux_git.join("src/main.rs"), "fn main() {}\n");

    // Non-git project at the same home-relative path (`~/code/notes`) on both machines.
    let mac_notes = mac_home.join("code/notes");
    let linux_notes = linux_home.join("code/notes");
    fs::create_dir_all(&mac_notes).unwrap();
    fs::create_dir_all(&linux_notes).unwrap();
    write_file(&mac_notes.join("todo.md"), "- ship\n");
    write_file(&linux_notes.join("todo.md"), "- ship\n");

    // Non-git project at DIFFERENT home-relative paths (`~/code/splitonly` vs `~/docs/splitonly`) must stay split.
    let mac_split = mac_home.join("code/splitonly");
    let linux_split = linux_home.join("docs/splitonly");
    fs::create_dir_all(&mac_split).unwrap();
    fs::create_dir_all(&linux_split).unwrap();
    write_file(&mac_split.join("a.md"), "a\n");
    write_file(&linux_split.join("b.md"), "b\n");

    // Direct-scan home holds the same non-git `~/code/notes`, both `~/code/splitonly` & `~/docs/splitonly`,
    // and two clones of `lantern` (mac_git & linux_git).
    let direct_notes = direct_home.join("code/notes");
    let direct_split_a = direct_home.join("code/splitonly");
    let direct_split_b = direct_home.join("docs/splitonly");
    fs::create_dir_all(&direct_notes).unwrap();
    fs::create_dir_all(&direct_split_a).unwrap();
    fs::create_dir_all(&direct_split_b).unwrap();
    write_file(&direct_notes.join("todo.md"), "- ship\n");
    write_file(&direct_split_a.join("a.md"), "a\n");
    write_file(&direct_split_b.join("b.md"), "b\n");

    let sg1 = "aa111111-1111-4111-8111-111111111111";
    let sg2 = "aa222222-2222-4222-8222-222222222222";
    let sn1 = "bb111111-1111-4111-8111-111111111111";
    let sn2 = "bb222222-2222-4222-8222-222222222222";
    let ss1 = "cc111111-1111-4111-8111-111111111111";
    let ss2 = "cc222222-2222-4222-8222-222222222222";

    let lg1 = claude_session_lines(sg1, mac_git.to_str().unwrap(), 9, "work on lantern mac", mac_git.join("src/main.rs").to_str().unwrap(), "cargo test");
    let lg2 = claude_session_lines(sg2, linux_git.to_str().unwrap(), 10, "work on lantern linux", linux_git.join("src/main.rs").to_str().unwrap(), "cargo test");
    let ln1 = claude_session_lines(sn1, mac_notes.to_str().unwrap(), 11, "edit notes mac", mac_notes.join("todo.md").to_str().unwrap(), "echo ok");
    let ln2 = claude_session_lines(sn2, linux_notes.to_str().unwrap(), 12, "edit notes linux", linux_notes.join("todo.md").to_str().unwrap(), "echo ok");
    let ls1 = claude_session_lines(ss1, mac_split.to_str().unwrap(), 13, "edit split mac", mac_split.join("a.md").to_str().unwrap(), "echo ok");
    let ls2 = claude_session_lines(ss2, linux_split.to_str().unwrap(), 14, "edit split linux", linux_split.join("b.md").to_str().unwrap(), "echo ok");

    write_file(&mac_home.join(format!(".claude/projects/g/{sg1}.jsonl")), &lg1);
    write_file(&mac_home.join(format!(".claude/projects/n/{sn1}.jsonl")), &ln1);
    write_file(&mac_home.join(format!(".claude/projects/s/{ss1}.jsonl")), &ls1);

    write_file(&linux_home.join(format!(".claude/projects/g/{sg2}.jsonl")), &lg2);
    write_file(&linux_home.join(format!(".claude/projects/n/{sn2}.jsonl")), &ln2);
    write_file(&linux_home.join(format!(".claude/projects/s/{ss2}.jsonl")), &ls2);

    // Direct scan oracle on `direct_home` (two clones of lantern + shared notes + two split non-git dirs)
    let dn1 = claude_session_lines(sn1, direct_notes.to_str().unwrap(), 11, "edit notes mac", direct_notes.join("todo.md").to_str().unwrap(), "echo ok");
    let dn2 = claude_session_lines(sn2, direct_notes.to_str().unwrap(), 12, "edit notes linux", direct_notes.join("todo.md").to_str().unwrap(), "echo ok");
    let ds1 = claude_session_lines(ss1, direct_split_a.to_str().unwrap(), 13, "edit split mac", direct_split_a.join("a.md").to_str().unwrap(), "echo ok");
    let ds2 = claude_session_lines(ss2, direct_split_b.to_str().unwrap(), 14, "edit split linux", direct_split_b.join("b.md").to_str().unwrap(), "echo ok");
    write_file(&direct_home.join(format!(".claude/projects/g1/{sg1}.jsonl")), &lg1);
    write_file(&direct_home.join(format!(".claude-b/projects/g2/{sg2}.jsonl")), &lg2);
    write_file(&direct_home.join(format!(".claude/projects/n1/{sn1}.jsonl")), &dn1);
    write_file(&direct_home.join(format!(".claude-b/projects/n2/{sn2}.jsonl")), &dn2);
    write_file(&direct_home.join(format!(".claude/projects/s1/{ss1}.jsonl")), &ds1);
    write_file(&direct_home.join(format!(".claude-b/projects/s2/{ss2}.jsonl")), &ds2);

    let exp_mac = work.join("exp_mac.json");
    let exp_linux = work.join("exp_linux.json");
    let merged_f = work.join("merged.json");
    let direct_f = work.join("direct.json");

    assert!(run_wrapped(&mac_home, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_mac.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&linux_home, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_linux.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&empty, &["scan", "--only-imports", "--import", exp_mac.to_str().unwrap(), "--import", exp_linux.to_str().unwrap(), "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", merged_f.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&direct_home, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", direct_f.to_str().unwrap()]).status.success());

    let mut merged: Value = serde_json::from_slice(&fs::read(&merged_f).unwrap()).unwrap();
    let mut direct: Value = serde_json::from_slice(&fs::read(&direct_f).unwrap()).unwrap();
    let _ = fs::remove_dir_all(&work);

    // Expect 4 projects total: 1 merged `lantern`, 1 merged `notes`, and 2 separate `splitonly`.
    assert_eq!(merged["totals"]["projects"], 4, "merged projects must be 4 (lantern + notes + 2x splitonly), got: {}", merged["projects"]);
    assert_eq!(merged["shipping"]["filesEdited"], 4, "same git file and same ~/ relative file must dedup across machines");
    let lantern = merged["projects"].as_array().unwrap().iter().find(|p| p["label"] == "lantern").expect("lantern project");
    assert_eq!(lantern["sessions"], 2, "git-keyed lantern must merge across /Users/test and /home/someone");
    assert_eq!(lantern["shipping"]["filesEdited"], 1, "lantern src/main.rs must dedup across machines");
    let notes = merged["projects"].as_array().unwrap().iter().find(|p| p["label"] == "notes").expect("notes project");
    assert_eq!(notes["sessions"], 2, "home-relative ~/code/notes must merge across /Users/test and /home/someone");
    assert_eq!(notes["shipping"]["filesEdited"], 1, "notes todo.md must dedup across machines");

    strip_volatile(&mut merged);
    strip_volatile(&mut direct);
    assert_eq!(merged, direct, "cross-machine merge must equal direct scan oracle");
}

/// Council R2 #3: Relative model directories and bare weight filenames must normalize to
/// `local-model` before interning and be rejected on import, while known cloud provider/model IDs stay intact.
#[test]
fn council_r2_3_relative_and_weight_models_sanitized_to_local_model() {
    let root = scratch("council-r2-3-local-models");
    let home = root.join("home");
    fs::create_dir_all(&home).unwrap();

    let sid = "33333333-3333-4333-8333-333333333333";
    let cwd = "/work/example/review";
    let mut lines = format!(
        r#"{{"type":"user","timestamp":"2026-03-02T12:00:00.000Z","cwd":"{cwd}","sessionId":"{sid}","uuid":"u1","message":{{"role":"user","content":"run models"}}}}"#,
    );
    lines.push('\n');
    let local_cases = [
        "checkpoints/internal-adapter",
        "/Users/someone/models/private.gguf",
        "private.gguf",
        "weights.safetensors",
        "model.bin",
        "adapter.pt",
        "anthropic/secret-weights.gguf",
    ];
    for (idx, model) in local_cases.iter().enumerate() {
        lines.push_str(&format!(
            r#"{{"type":"assistant","timestamp":"2026-03-02T12:0{idx}:00.000Z","cwd":"{cwd}","sessionId":"{sid}","uuid":"a{idx}","message":{{"id":"m{idx}","role":"assistant","model":"{model}","content":[{{"type":"text","text":"ok"}}],"usage":{{"input_tokens":10,"output_tokens":5}}}}}}"#,
        ));
        lines.push('\n');
    }
    // Valid public cloud provider/model must survive unchanged.
    lines.push_str(&format!(
        r#"{{"type":"assistant","timestamp":"2026-03-02T12:09:00.000Z","cwd":"{cwd}","sessionId":"{sid}","uuid":"ac","message":{{"id":"mc","role":"assistant","model":"anthropic/claude-sonnet-4-6","content":[{{"type":"text","text":"ok"}}],"usage":{{"input_tokens":10,"output_tokens":5}}}}}}"#,
    ));
    lines.push('\n');
    write_file(&home.join(format!(".claude/projects/example/{sid}.jsonl")), &lines);

    let exp_f = root.join("exp.json");
    assert!(run_wrapped(&home, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_f.to_str().unwrap()]).status.success());
    let exp_text = fs::read_to_string(&exp_f).unwrap();
    for secret in ["checkpoints", "internal-adapter", "private.gguf", "weights.safetensors", "model.bin", "adapter.pt", "secret-weights"] {
        assert!(!exp_text.contains(secret), "local model token {secret:?} leaked into export");
    }
    let exp_doc_check: Value = serde_json::from_str(&exp_text).unwrap();
    assert!(
        exp_doc_check["sessions"][0]["models"].as_array().unwrap().iter().any(|m| m.is_object() && m["family"].is_string() && m["id"].is_string()),
        "local models must be exported as redacted {{family, id}} objects"
    );
    assert!(exp_text.contains("\"anthropic/claude-sonnet-4-6\""), "known cloud provider/model must be preserved");

    // Importing any crafted export with relative path or weight filename must exit 2.
    for bad in ["checkpoints/internal-adapter", "private.gguf", "weights.safetensors", "model.bin", "adapter.pt"] {
        let mut doc: Value = serde_json::from_str(&exp_text).unwrap();
        doc["sessions"][0]["models"] = serde_json::json!([bad]);
        let bad_f = root.join(format!("bad_{}.json", bad.replace('/', "_")));
        fs::write(&bad_f, serde_json::to_vec(&doc).unwrap()).unwrap();
        let res = run_wrapped(&home, &["scan", "--only-imports", "--import", bad_f.to_str().unwrap(), "--out", "-"]);
        assert_eq!(res.status.code(), Some(2), "model {bad:?} must be rejected on import with exit 2");
    }

    let _ = fs::remove_dir_all(&root);
}

/// Council R2 #4: Renamed transcript filenames (Claude, Codex, Gemini CLI, Antigravity)
/// must never leak into exported session/parent IDs.
#[test]
fn council_r2_4_renamed_transcripts_never_leak_filenames() {
    let root = scratch("council-r2-4-renamed-filenames");
    let home = root.join("home");
    fs::create_dir_all(&home).unwrap();

    // 1. Claude transcript renamed to secret filename, WITH canonical body sessionId.
    let body_uuid = "44444444-1111-4111-8111-111111111111";
    write_file(
        &home.join(".claude/projects/proj/customer-private-case-label.jsonl"),
        &claude_session_lines(body_uuid, "/work/proj", 10, "fix bug", "/work/proj/a.rs", "cargo test"),
    );

    // 2. Claude transcript renamed to secret filename, WITHOUT body sessionId.
    let no_body_id = concat!(
        r#"{"type":"user","timestamp":"2026-03-02T11:00:00.000Z","cwd":"/work/proj","uuid":"u1","message":{"role":"user","content":"no body id"}}"#, "\n",
        r#"{"type":"assistant","timestamp":"2026-03-02T11:01:00.000Z","cwd":"/work/proj","uuid":"a1","message":{"id":"m1","role":"assistant","model":"claude-sonnet-4-6","content":[{"type":"text","text":"ok"}],"usage":{"input_tokens":10,"output_tokens":5}}}"#, "\n",
    );
    write_file(&home.join(".claude/projects/proj/secret-claude-no-body.jsonl"), no_body_id);

    // 3. Claude subagent under renamed parent folder + renamed subagent file.
    write_file(
        &home.join(".claude/projects/proj/secret-parent-folder/subagents/agent-secret-worker.jsonl"),
        no_body_id,
    );

    // 4. Codex transcript renamed without session_meta id.
    let codex_no_meta = concat!(
        r#"{"timestamp":"2026-03-02T12:00:00.000Z","type":"event_msg","payload":{"type":"user_message","message":"codex no meta"}}"#, "\n",
        r#"{"timestamp":"2026-03-02T12:01:00.000Z","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":10,"output_tokens":5}}}}"#, "\n",
    );
    write_file(&home.join(".codex/sessions/2026/03/02/rollout-secret-codex-case.jsonl"), codex_no_meta);

    // 5. Gemini CLI transcript renamed without sessionId.
    let gemini_no_id = r#"{"messages":[{"id":"g1","type":"user","timestamp":"2026-03-02T13:00:00.000Z","content":"hello gemini"},{"id":"g2","type":"gemini","timestamp":"2026-03-02T13:01:00.000Z","model":"gemini-2.5-pro","tokens":{"input":10,"output":5}}]}"#;
    write_file(&home.join(".gemini/tmp/hash/chats/session-secret-gemini.json"), gemini_no_id);

    // 6. Antigravity transcript with non-UUID brain folder name.
    let ag_lines = concat!(
        r#"{"step_index":0,"type":"USER_INPUT","source":"USER","created_at":"2026-03-02T14:00:00.000Z","content":"hello ag"}"#, "\n",
        r#"{"step_index":1,"type":"PLANNER_RESPONSE","created_at":"2026-03-02T14:01:00.000Z","model":"gemini-2.5-pro","token_usage":{"input_tokens":10,"output_tokens":5}}"#, "\n",
    );
    write_file(&home.join(".gemini/antigravity/brain/secret-ag-folder/.system_generated/logs/transcript.jsonl"), ag_lines);

    let exp_a = root.join("exp_a.json");
    let exp_b = root.join("exp_b.json");
    let salt_b = "fedcba9876543210fedcba9876543210";
    assert!(run_wrapped(&home, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_a.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", salt_b, "--quiet", "--out", exp_b.to_str().unwrap()]).status.success());

    let txt_a = fs::read_to_string(&exp_a).unwrap();
    let txt_b = fs::read_to_string(&exp_b).unwrap();
    for secret in [
        "customer-private-case-label",
        "secret-claude-no-body",
        "secret-parent-folder",
        "agent-secret-worker",
        "secret-codex-case",
        "secret-gemini",
        "secret-ag-folder",
    ] {
        assert!(!txt_a.contains(secret), "filename secret {secret:?} leaked into export");
        assert!(!txt_b.contains(secret), "filename secret {secret:?} leaked into export under salt B");
    }
    assert!(txt_a.contains(body_uuid), "Claude transcript with body sessionId must export its canonical UUID");
    let doc_a: Value = serde_json::from_str(&txt_a).unwrap();
    let doc_b: Value = serde_json::from_str(&txt_b).unwrap();
    let file_ids_a: Vec<String> = doc_a["sessions"].as_array().unwrap().iter()
        .filter_map(|s| s["id"].as_str())
        .filter(|id| id.starts_with("file-id-"))
        .map(String::from)
        .collect();
    let file_ids_b: Vec<String> = doc_b["sessions"].as_array().unwrap().iter()
        .filter_map(|s| s["id"].as_str())
        .filter(|id| id.starts_with("file-id-"))
        .map(String::from)
        .collect();
    assert_eq!(file_ids_a.len(), 5, "all 5 non-canonical filename-derived sessions must get salted file-id-* IDs, got {file_ids_a:?}");
    assert_ne!(file_ids_a, file_ids_b, "file-id-* IDs must change under a different salt");

    let _ = fs::remove_dir_all(&root);
}

/// Council R2 #5: A streamed Claude response whose usage updates span midnight must clip
/// accurately to both Day 1 (pre-midnight tokens only) and Day 2 (post-midnight tokens & session present).
#[test]
fn council_r2_5_midnight_response_usage_updates_clip_exactly() {
    let root = scratch("council-r2-5-midnight-usage");
    let home = root.join("home");
    let empty = root.join("empty");
    fs::create_dir_all(&home).unwrap();
    fs::create_dir_all(&empty).unwrap();

    let sid = "55555555-1111-4111-8111-111111111111";
    let lines = format!(
        concat!(
            r#"{{"type":"user","timestamp":"2026-03-01T23:59:50.000Z","cwd":"/work/mid","sessionId":"{sid}","uuid":"u1","message":{{"role":"user","content":"stream across midnight"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-03-01T23:59:59.000Z","requestId":"req_mid","cwd":"/work/mid","sessionId":"{sid}","uuid":"a1","message":{{"id":"msg_mid","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"part 1"}}],"usage":{{"input_tokens":100,"output_tokens":2}}}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-03-02T00:00:02.000Z","requestId":"req_mid","cwd":"/work/mid","sessionId":"{sid}","uuid":"a2","message":{{"id":"msg_mid","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"part 2"}}],"usage":{{"input_tokens":100,"output_tokens":200}}}}}}"#, "\n",
        ),
        sid = sid,
    );
    write_file(&home.join(format!(".claude/projects/mid/{sid}.jsonl")), &lines);

    let exp_f = root.join("exp_wide.json");
    assert!(run_wrapped(&home, &["export", "--from", "2026-03-01", "--to", "2026-03-02", "--salt", TEST_SALT, "--quiet", "--out", exp_f.to_str().unwrap()]).status.success());

    for (label, from, to, want_sessions, want_output) in [
        ("day1", "2026-03-01", "2026-03-01", 1u64, 2u64),
        ("day2", "2026-03-02", "2026-03-02", 1u64, 200u64),
        ("both", "2026-03-01", "2026-03-02", 1u64, 200u64),
    ] {
        let dir_f = root.join(format!("direct_{label}.json"));
        let imp_f = root.join(format!("import_{label}.json"));
        assert!(run_wrapped(&home, &["scan", "--from", from, "--to", to, "--quiet", "--out", dir_f.to_str().unwrap()]).status.success());
        assert!(run_wrapped(&empty, &["scan", "--only-imports", "--import", exp_f.to_str().unwrap(), "--from", from, "--to", to, "--quiet", "--out", imp_f.to_str().unwrap()]).status.success());
        let mut direct: Value = serde_json::from_slice(&fs::read(&dir_f).unwrap()).unwrap();
        let mut imp: Value = serde_json::from_slice(&fs::read(&imp_f).unwrap()).unwrap();
        assert_eq!(direct["totals"]["sessions"], want_sessions, "{label}: direct sessions");
        assert_eq!(direct["totals"]["tokens"]["output"], want_output, "{label}: direct output tokens");
        assert_eq!(imp["totals"]["sessions"], want_sessions, "{label}: clipped import sessions");
        assert_eq!(imp["totals"]["tokens"]["output"], want_output, "{label}: clipped import output tokens");
        strip_volatile(&mut direct);
        strip_volatile(&mut imp);
        assert_eq!(imp, direct, "{label}: clipped import must match direct scan on every field");
    }

    let _ = fs::remove_dir_all(&root);
}

/// Council R2 #6: `wrapped validate-export <FILE> [--salt HEX32]` validates one export file
/// and exits 2 on bad schema, missing saltCheck, or salt mismatch.
#[test]
fn council_r2_6_validate_export_subcommand() {
    let root = scratch("council-r2-6-validate-export");
    let home = root.join("home");
    fs::create_dir_all(&home).unwrap();
    let sid = "66666666-1111-4111-8111-111111111111";
    write_file(
        &home.join(format!(".claude/projects/app/{sid}.jsonl")),
        &claude_session_lines(sid, "/work/app", 10, "hi", "/work/app/a.rs", "cargo test"),
    );

    let exp_f = root.join("exp.json");
    assert!(run_wrapped(&home, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_f.to_str().unwrap()]).status.success());

    let ok = run_wrapped(&home, &["validate-export", exp_f.to_str().unwrap(), "--salt", TEST_SALT]);
    assert!(ok.status.success(), "valid export + matching salt must exit 0, stderr={}", String::from_utf8_lossy(&ok.stderr));

    let wrong_salt = run_wrapped(&home, &["validate-export", exp_f.to_str().unwrap(), "--salt", "fedcba9876543210fedcba9876543210"]);
    assert_eq!(wrong_salt.status.code(), Some(2), "mismatched salt must exit 2");

    let mut no_salt_doc: Value = serde_json::from_slice(&fs::read(&exp_f).unwrap()).unwrap();
    no_salt_doc.as_object_mut().unwrap().remove("saltCheck");
    let no_salt_f = root.join("no_salt.json");
    fs::write(&no_salt_f, serde_json::to_vec(&no_salt_doc).unwrap()).unwrap();
    let bad = run_wrapped(&home, &["validate-export", no_salt_f.to_str().unwrap(), "--salt", TEST_SALT]);
    assert_eq!(bad.status.code(), Some(2), "missing saltCheck must exit 2");

    let _ = fs::remove_dir_all(&root);
}

/// Council R2 #9: Clipping only the end of a session whose exported messages omit optional
/// `msgs[].first` must preserve `session.first`.
#[test]
fn council_r2_9_end_only_clip_preserves_first_without_msg_first() {
    let root = scratch("council-r2-9-end-clip-first");
    let home = root.join("home");
    let empty = root.join("empty");
    fs::create_dir_all(&home).unwrap();
    fs::create_dir_all(&empty).unwrap();

    let sid = "99999999-1111-4111-8111-111111111111";
    let lines = format!(
        concat!(
            r##"{{"type":"user","timestamp":"2026-03-02T10:00:00.000Z","cwd":"/work/app","sessionId":"{sid}","uuid":"u1","message":{{"role":"user","content":"# Brief\n- Item one\n- Item two\nImplement the feature carefully with full unit tests."}}}}"##, "\n",
            r#"{{"type":"assistant","timestamp":"2026-03-02T10:02:00.000Z","cwd":"/work/app","sessionId":"{sid}","uuid":"a1","message":{{"id":"m1","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"done"}}],"usage":{{"input_tokens":50,"output_tokens":20}}}}}}"#, "\n",
            r#"{{"type":"user","timestamp":"2026-03-05T10:00:00.000Z","cwd":"/work/app","sessionId":"{sid}","uuid":"u2","message":{{"role":"user","content":"follow up"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-03-05T10:02:00.000Z","cwd":"/work/app","sessionId":"{sid}","uuid":"a2","message":{{"id":"m2","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"ok"}}],"usage":{{"input_tokens":50,"output_tokens":20}}}}}}"#, "\n",
        ),
        sid = sid,
    );
    write_file(&home.join(format!(".claude/projects/app/{sid}.jsonl")), &lines);

    let exp_f = root.join("exp.json");
    assert!(run_wrapped(&home, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_f.to_str().unwrap()]).status.success());

    // Strip optional `first` from `sessions[0].msgs[*]` to simulate an export omitting per-msg `first`.
    let mut doc: Value = serde_json::from_slice(&fs::read(&exp_f).unwrap()).unwrap();
    for m in doc["sessions"][0]["msgs"].as_array_mut().unwrap() {
        m.as_object_mut().unwrap().remove("first");
    }
    let stripped_f = root.join("exp_no_msg_first.json");
    fs::write(&stripped_f, serde_json::to_vec(&doc).unwrap()).unwrap();

    let cls_dir = root.join("cls_dir.json");
    let cls_imp = root.join("cls_imp.json");
    assert!(run_wrapped(&home, &["scan", "--from", "2026-03-01", "--to", "2026-03-04", "--quiet", "--classification-out", cls_dir.to_str().unwrap(), "--out", root.join("d.json").to_str().unwrap()]).status.success());
    assert!(run_wrapped(&empty, &["scan", "--only-imports", "--import", stripped_f.to_str().unwrap(), "--from", "2026-03-01", "--to", "2026-03-04", "--quiet", "--classification-out", cls_imp.to_str().unwrap(), "--out", root.join("i.json").to_str().unwrap()]).status.success());

    let cd: Value = serde_json::from_slice(&fs::read(&cls_dir).unwrap()).unwrap();
    let ci: Value = serde_json::from_slice(&fs::read(&cls_imp).unwrap()).unwrap();
    assert!(cd["sessions"][0]["firstWords"].as_u64().unwrap() > 10);
    assert_eq!(ci["sessions"][0]["firstWords"], cd["sessions"][0]["firstWords"], "end-only clip must preserve session.first");
    assert_eq!(ci["sessions"][0]["firstStructuredLines"], cd["sessions"][0]["firstStructuredLines"]);

    let _ = fs::remove_dir_all(&root);
}

/// Council R2 #12: Guards catching all 6 surviving Fable mutations (m7, m8, m10, m13, m14, m15).
#[test]
fn council_r2_12_fable_mutation_guards() {
    let root = scratch("council-r2-12-fable-mutants");
    let home_a = root.join("home_a");
    let home_b = root.join("home_b");
    let empty = root.join("empty");
    let shared_pi = root.join("shared_pi");
    for d in [&home_a, &home_b, &empty, &shared_pi] {
        fs::create_dir_all(d).unwrap();
    }

    // --- Guard m7 (local excluded Pi id rekeyed) ---
    let ex_pi_file = shared_pi.join("--work-app--/2026-03-02T10-00-00-000Z_ex-pi-1.jsonl");
    let normal_pi = concat!(
        r#"{"type":"session","version":3,"id":"ex-pi-1","timestamp":"2026-03-02T10:00:00Z","cwd":"/work/app"}"#, "\n",
        r#"{"type":"message","id":"m1","timestamp":"2026-03-02T10:00:05Z","message":{"role":"user","content":"normal work"}}"#, "\n",
    );
    write_file(&ex_pi_file, normal_pi);
    let canon_ex_pi = fs::canonicalize(&ex_pi_file).unwrap();
    let m7_sql = format!(
        r#"
        insert into orchestration_v2_projection_threads values ('t-m7', '2026-03-02T10:00:00.000Z', null, '{{"createdBy":"user"}}');
        insert into orchestration_v2_projection_provider_threads values ('pt-m7', 't-m7', 'pi', 'pi', '{{"nativeThreadRef":{{"nativeId":"{}"}}}}');
        insert into orchestration_v2_projection_messages values ('msg-m7', 't-m7', null, 'user', '2026-03-02T10:00:05.000Z', '{{"createdBy":"user","text":"t3 prompt for excluded pi"}}');
        "#,
        canon_ex_pi.to_str().unwrap(),
    );
    let m7_b = root.join("m7_b");
    fs::create_dir_all(&m7_b).unwrap();
    create_t3_db(&m7_b.join(".t3/userdata/statev2.sqlite"), &m7_sql);
    let exp_m7_b = root.join("exp_m7_b.json");
    assert!(run_wrapped(&m7_b, &["export", "--pi-dir", shared_pi.to_str().unwrap(), "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_m7_b.to_str().unwrap()]).status.success());
    // Now overwrite `ex_pi_file` with wywa's own marker so Home A excludes it locally.
    let wywo_pi = concat!(
        r#"{"type":"session","version":3,"id":"ex-pi-1","timestamp":"2026-03-02T10:00:00Z","cwd":"/work/app"}"#, "\n",
        r#"{"type":"message","id":"m1","timestamp":"2026-03-02T10:00:05Z","message":{"role":"user","content":"[wywo-facts-pack v1] internal call"}}"#, "\n",
    );
    write_file(&ex_pi_file, wywo_pi);
    let m7_a = root.join("m7_a");
    fs::create_dir_all(&m7_a).unwrap();
    let m7_out = root.join("m7_out.json");
    assert!(run_wrapped(&m7_a, &["scan", "--pi-dir", shared_pi.to_str().unwrap(), "--salt", TEST_SALT, "--import", exp_m7_b.to_str().unwrap(), "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", m7_out.to_str().unwrap()]).status.success());
    let m7_recap: Value = serde_json::from_slice(&fs::read(&m7_out).unwrap()).unwrap();
    // Wait: m7_b's export has the session itself (which is NOT excluded in m7_b), PLUS t3.sessions[pi-file-<salted>].
    // When m7_a excludes pi-file-<raw> locally, rekeying removes t3.sessions[pi-file-<salted>], so T3 must NOT
    // match it (voices.appRecordShare must be 0!). Without rekeying (m7), T3 still matches and appRecordShare > 0!
    assert_eq!(m7_recap["voices"]["appRecordShare"], 0.0, "m7: locally excluded Pi ID must be rekeyed so imported T3 record for that Pi file is removed");

    // --- Guard m8 (local T3 Pi key rekeyed) & m14 (local Pi parent rekeyed) ---
    let pi_proj_a = home_a.join(".pi/agent/sessions/--work-app--");
    let pi_parent = pi_proj_a.join("2026-03-02T11-00-00-000Z_pi-top.jsonl");
    let pi_child = pi_proj_a.join("2026-03-02T11-00-00-000Z_pi-top/deadbeef/run-0/session.jsonl");
    write_file(
        &pi_parent,
        concat!(
            r#"{"type":"session","version":3,"id":"pi-top","timestamp":"2026-03-02T11:00:00Z","cwd":"/work/app"}"#, "\n",
            r#"{"type":"message","id":"p1","timestamp":"2026-03-02T11:00:05Z","message":{"role":"user","content":"please inspect"}}"#, "\n",
            r#"{"type":"message","id":"p2","timestamp":"2026-03-02T11:02:00Z","message":{"role":"assistant","model":"claude-sonnet-4-6","content":[{"type":"text","text":"ok"}],"usage":{"input":20,"output":10,"cacheRead":0,"cacheWrite":0}}}"#, "\n",
        ),
    );
    write_file(
        &pi_child,
        concat!(
            r#"{"type":"session","version":3,"id":"pi-sub","timestamp":"2026-03-02T11:00:30Z","cwd":"/work/app"}"#, "\n",
            r#"{"type":"message","id":"c1","timestamp":"2026-03-02T11:00:35Z","message":{"role":"user","content":"sub work"}}"#, "\n",
            r#"{"type":"message","id":"c2","timestamp":"2026-03-02T11:01:30Z","message":{"role":"assistant","model":"claude-sonnet-4-6","content":[{"type":"text","text":"done"}],"usage":{"input":10,"output":5,"cacheRead":0,"cacheWrite":0}}}"#, "\n",
        ),
    );
    let canon_pi_parent = fs::canonicalize(&pi_parent).unwrap();
    // Mark `pi-top` as agent-started in Home A's local T3 DB -> depth(pi-top) = 2, depth(pi-sub) = 3!
    let m8_m14_sql = format!(
        r#"
        insert into orchestration_v2_projection_threads values ('t-pi-top', '2026-03-02T11:00:00.000Z', null, '{{"createdBy":"agent"}}');
        insert into orchestration_v2_projection_provider_threads values ('pt-pi-top', 't-pi-top', 'pi', 'pi', '{{"nativeThreadRef":{{"nativeId":"{}"}}}}');
        insert into orchestration_v2_projection_messages values ('msg-pi-top', 't-pi-top', null, 'user', '2026-03-02T11:00:05.000Z', '{{"createdBy":"agent","text":"please inspect"}}');
        "#,
        canon_pi_parent.to_str().unwrap(),
    );
    create_t3_db(&home_a.join(".t3/userdata/statev2.sqlite"), &m8_m14_sql);

    // --- Guard m10 (local history pi-file-* session ID rekeyed) ---
    let hist_line = r#"{"display":"same pi history prompt","timestamp":1772463600000,"project":"/work/app","sessionId":"pi-file-1234567890abcdef"}"#;
    write_file(&home_a.join(".claude/history.jsonl"), &format!("{hist_line}\n"));
    write_file(&home_b.join(".claude/history.jsonl"), &format!("{hist_line}\n"));

    // --- Guard m13 (T3 stops clipped) & m15 (T3 unplaced prompts clipped) ---
    let sid_b = "13131313-1111-4111-8111-111111111111";
    let claude_b = format!(
        concat!(
            r#"{{"type":"user","timestamp":"2026-02-28T12:00:00.000Z","cwd":"/work/app","sessionId":"{sid}","uuid":"u0","message":{{"role":"user","content":"feb work"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-02-28T12:02:00.000Z","cwd":"/work/app","sessionId":"{sid}","uuid":"a0","message":{{"id":"m0","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"ok"}}],"usage":{{"input_tokens":10,"output_tokens":5}}}}}}"#, "\n",
            r#"{{"type":"user","timestamp":"2026-03-02T12:00:00.000Z","cwd":"/work/app","sessionId":"{sid}","uuid":"u1","message":{{"role":"user","content":"mar work"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-03-02T12:02:00.000Z","cwd":"/work/app","sessionId":"{sid}","uuid":"a1","message":{{"id":"m1","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"ok"}}],"usage":{{"input_tokens":10,"output_tokens":5}}}}}}"#, "\n",
        ),
        sid = sid_b,
    );
    write_file(&home_b.join(format!(".claude/projects/app/{sid_b}.jsonl")), &claude_b);
    let m13_m15_sql = format!(
        r#"
        insert into orchestration_v2_projection_threads values ('t-b1', '2026-02-28T12:00:00.000Z', null, '{{"createdBy":"user"}}');
        insert into orchestration_v2_projection_provider_threads values ('pt-b1', 't-b1', 'claudeAgent', 'claudeAgent', '{{"nativeThreadRef":{{"nativeId":"{sid}"}}}}');
        insert into orchestration_v2_projection_messages values ('msg-b0', 't-b1', null, 'user', '2026-02-28T12:00:00.000Z', '{{"createdBy":"user","text":"feb work"}}');
        insert into orchestration_v2_projection_messages values ('msg-b1', 't-b1', null, 'user', '2026-03-02T12:00:00.000Z', '{{"createdBy":"user","text":"mar work"}}');
        insert into orchestration_v2_projection_turn_items values ('ev-stop', 't-b1', null, 'pt-b1', 'run_interrupt_request', '2026-02-28T12:01:00.000Z', '{{"message":"Stopped by user","startedAt":"2026-02-28T12:01:00.000Z"}}');
        insert into orchestration_v2_projection_threads values ('t-unp', '2026-02-28T12:00:00.000Z', null, '{{"createdBy":"user"}}');
        insert into orchestration_v2_projection_provider_threads values ('pt-unp', 't-unp', 'claudeAgent', 'claudeAgent', '{{}}');
        insert into orchestration_v2_projection_messages values ('msg-unp-feb', 't-unp', null, 'user', '2026-02-28T12:05:00.000Z', '{{"createdBy":"user","text":"feb unplaced"}}');
        insert into orchestration_v2_projection_messages values ('msg-unp-mar', 't-unp', null, 'user', '2026-03-02T12:05:00.000Z', '{{"createdBy":"user","text":"mar unplaced"}}');
        "#,
        sid = sid_b,
    );
    create_t3_db(&home_b.join(".t3/userdata/statev2.sqlite"), &m13_m15_sql);

    // Export Home B over a wider window (02-27..03-09), then merge into Home A over 03-01..03-07!
    let exp_b = root.join("exp_b.json");
    assert!(run_wrapped(&home_b, &["export", "--from", "2026-02-27", "--to", "2026-03-09", "--salt", TEST_SALT, "--quiet", "--out", exp_b.to_str().unwrap()]).status.success());

    let merged_f = root.join("merged.json");
    // Run WITHOUT --quiet so stderr includes T3's `unplaced prompts` count (guards m15 directly).
    let scan_res = run_wrapped(&home_a, &["scan", "--salt", TEST_SALT, "--import", exp_b.to_str().unwrap(), "--from", "2026-03-01", "--to", "2026-03-07", "--out", merged_f.to_str().unwrap()]);
    assert!(scan_res.status.success(), "merge failed: {}", String::from_utf8_lossy(&scan_res.stderr));
    let stderr = String::from_utf8_lossy(&scan_res.stderr);
    let merged: Value = serde_json::from_slice(&fs::read(&merged_f).unwrap()).unwrap();

    // m8: local T3 marks pi-top agent-started -> agentStartedSessions == 1
    assert_eq!(merged["totals"]["agentStartedSessions"], 1, "m8: local T3 Pi key must be rekeyed");
    // m14: local Pi child links to agent-started pi-top -> deepestDelegation == 3
    assert_eq!(merged["fleet"]["deepestDelegation"], 3, "m14: local Pi parent link must be rekeyed (depth 3)");
    // m10: shared pi-file-* history entry dedups (1 history + 1 claude_b + 1 unplaced mar = 3 prompts, NOT 4!)
    assert_eq!(merged["totals"]["prompts"], 3, "m10: local history pi-file-* session ID must be rekeyed so duplicate history entry deduplicates");
    // m13: Feb 28 T3 stop must be clipped out -> interruptions == 0
    assert_eq!(merged["trust"]["interruptions"]["count"], 0, "m13: out-of-window T3 stop must be clipped");
    // m15: Feb 28 T3 unplaced prompt must be clipped out -> exactly 1 unplaced prompt
    assert!(stderr.contains("1 unplaced prompts"), "m15: out-of-window T3 unplaced prompt must be clipped, stderr:\n{stderr}");

    let _ = fs::remove_dir_all(&root);
}

/// Council R3 #1: Live checkout + deleted .claude/worktrees + deleted .t3/worktrees
/// (including a stale renamed remote in an older session) editing the same file must count 1.
#[test]
fn council_r3_1_deleted_worktrees_and_renamed_remote_do_not_double_count_files() {
    let work = non_temp_work_base("r3-deleted-wt");
    let home = work.join("Users/alice");
    let main_repo = home.join("code/lantern");
    fs::create_dir_all(main_repo.join(".git")).unwrap();
    write_file(&main_repo.join(".git/config"), "[remote \"origin\"]\n\turl = git@github.com:new-org/lantern.git\n");
    write_file(&main_repo.join("src/lib.rs"), "pub fn run() {}\n");

    let del_claude_wt = main_repo.join(".claude/worktrees/gone-claude-wt");
    let del_t3_wt = home.join(".t3/worktrees/lantern/gone-t3-wt");

    let s1 = "a1111111-1111-4111-8111-111111111111";
    let s2 = "a2222222-2222-4222-8222-222222222222";
    let s3 = "a3333333-3333-4333-8333-333333333333";
    let s4 = "a4444444-4444-4444-8444-444444444444";

    // Session 1: live main checkout
    write_file(
        &home.join(format!(".claude/projects/main/{s1}.jsonl")),
        &claude_session_lines(s1, main_repo.to_str().unwrap(), 9, "edit main", main_repo.join("src/lib.rs").to_str().unwrap(), "cargo test"),
    );
    // Session 2: deleted .claude/worktrees checkout
    write_file(
        &home.join(format!(".claude/projects/cwt/{s2}.jsonl")),
        &claude_session_lines(s2, del_claude_wt.to_str().unwrap(), 10, "edit claude wt", del_claude_wt.join("src/lib.rs").to_str().unwrap(), "cargo test"),
    );
    // Session 3: deleted .t3/worktrees checkout (Codex session with stale pre-rename remote URL!)
    let codex_stale = format!(
        concat!(
            r#"{{"timestamp":"2026-03-02T11:00:00.000Z","type":"session_meta","payload":{{"id":"{s3}","cwd":"{cwd}","git":{{"repository_url":"https://github.com/old-org/lantern.git"}}}}}}"#, "\n",
            r#"{{"timestamp":"2026-03-02T11:00:05.000Z","type":"event_msg","payload":{{"type":"user_message","message":"edit in old t3 worktree"}}}}"#, "\n",
            r#"{{"timestamp":"2026-03-02T11:01:00.000Z","type":"event_msg","payload":{{"type":"patch_apply_end","call_id":"c1","success":true,"changes":{{"src/lib.rs":{{"type":"update"}}}}}}}}"#, "\n",
            r#"{{"timestamp":"2026-03-02T11:02:00.000Z","type":"event_msg","payload":{{"type":"token_count","info":{{"last_token_usage":{{"input_tokens":50,"output_tokens":20}}}}}}}}"#, "\n",
        ),
        s3 = s3,
        cwd = del_t3_wt.to_str().unwrap(),
    );
    write_file(&home.join(format!(".codex/sessions/2026/03/02/rollout-2026-03-02-{s3}.jsonl")), &codex_stale);
    // Session 4: home bucket session editing the file in main checkout directly
    write_file(
        &home.join(format!(".claude/projects/home/{s4}.jsonl")),
        &claude_session_lines(s4, home.to_str().unwrap(), 12, "edit from home", main_repo.join("src/lib.rs").to_str().unwrap(), "echo ok"),
    );

    // Second repo (`beacon`): NO session has cwd == beacon_repo; one session ran in a deleted
    // `.claude/worktrees/gone-b` and a home-bucket session edited `beacon/src/app.rs` directly.
    // Reproduces the deleted-worktree `dir:` vs `git:` double-count!
    let beacon_repo = home.join("code/beacon");
    fs::create_dir_all(beacon_repo.join(".git")).unwrap();
    write_file(&beacon_repo.join(".git/config"), "[remote \"origin\"]\n\turl = git@github.com:org/beacon.git\n");
    write_file(&beacon_repo.join("src/app.rs"), "pub fn b() {}\n");
    let del_beacon_wt = beacon_repo.join(".claude/worktrees/gone-b");
    let s5 = "a5555555-5555-4555-8555-555555555555";
    let s6 = "a6666666-6666-4666-8666-666666666666";
    write_file(
        &home.join(format!(".claude/projects/beacon-wt/{s5}.jsonl")),
        &claude_session_lines(s5, del_beacon_wt.to_str().unwrap(), 13, "edit deleted beacon wt", del_beacon_wt.join("src/app.rs").to_str().unwrap(), "cargo test"),
    );
    write_file(
        &home.join(format!(".claude/projects/beacon-home/{s6}.jsonl")),
        &claude_session_lines(s6, home.to_str().unwrap(), 14, "edit beacon from home", beacon_repo.join("src/app.rs").to_str().unwrap(), "echo ok"),
    );

    let direct_f = work.join("direct.json");
    let exp_f = work.join("exp.json");
    let rt_f = work.join("rt.json");
    let empty = work.join("empty");
    fs::create_dir_all(&empty).unwrap();
    assert!(run_wrapped(&home, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", direct_f.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_f.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&empty, &["scan", "--only-imports", "--import", exp_f.to_str().unwrap(), "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", rt_f.to_str().unwrap()]).status.success());

    let mut direct: Value = serde_json::from_slice(&fs::read(&direct_f).unwrap()).unwrap();
    let mut rt: Value = serde_json::from_slice(&fs::read(&rt_f).unwrap()).unwrap();
    let _ = fs::remove_dir_all(&work);

    assert_eq!(direct["shipping"]["filesEdited"], 2, "lantern/src/lib.rs (1) + beacon/src/app.rs (1) must count 2 total");
    let lantern = direct["projects"].as_array().unwrap().iter().find(|p| p["label"] == "lantern").expect("lantern project");
    assert_eq!(lantern["shipping"]["filesEdited"], 1, "lantern per-project filesEdited must be 1");
    let beacon = direct["projects"].as_array().unwrap().iter().find(|p| p["label"] == "beacon").expect("beacon project");
    assert_eq!(beacon["shipping"]["filesEdited"], 1, "beacon per-project filesEdited must be 1");
    strip_volatile(&mut direct);
    strip_volatile(&mut rt);
    assert_eq!(rt, direct, "export round-trip must equal direct scan");
}

/// Council R3 #2: Provider-prefixed local model IDs (e.g. `openai/customer-private-adapter`)
/// must become `local-model` on export and exit 2 on validate-export/import, while plain
/// local scans keep showing the user's own model names untouched (matching 0.1.1).
#[test]
fn council_r3_2_provider_prefixed_local_model_sanitized_only_at_export_boundary() {
    let root = scratch("council-r3-2-provider-local-model");
    let home = root.join("home");
    fs::create_dir_all(&home).unwrap();

    let sid = "22222222-3333-4444-8555-666666666666";
    let cwd = "/work/example/review";
    let mut lines = format!(
        r#"{{"type":"user","timestamp":"2026-03-02T12:00:00.000Z","cwd":"{cwd}","sessionId":"{sid}","uuid":"u1","message":{{"role":"user","content":"run models"}}}}"#,
    );
    lines.push('\n');
    let models = [
        "openai/customer-private-adapter",
        "anthropic/my-secret-lora",
        "checkpoints/internal-adapter",
        "private.gguf",
        "anthropic/claude-sonnet-4-6",
        "openai/gpt-5.2:high",
        "google/gemini-3.5-pro",
    ];
    for (idx, model) in models.iter().enumerate() {
        lines.push_str(&format!(
            r#"{{"type":"assistant","timestamp":"2026-03-02T12:0{idx}:00.000Z","cwd":"{cwd}","sessionId":"{sid}","uuid":"a{idx}","message":{{"id":"m{idx}","role":"assistant","model":"{model}","content":[{{"type":"text","text":"ok"}}],"usage":{{"input_tokens":10,"output_tokens":5}}}}}}"#,
        ));
        lines.push('\n');
    }
    write_file(&home.join(format!(".claude/projects/example/{sid}.jsonl")), &lines);

    // 1. Plain local scan must keep the user's own model names (exact 0.1.1 behavior)
    let plain_f = root.join("plain.json");
    assert!(run_wrapped(&home, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", plain_f.to_str().unwrap()]).status.success());
    let plain_txt = fs::read_to_string(&plain_f).unwrap();
    assert!(plain_txt.contains("\"openai/customer-private-adapter\""), "plain local scan must keep user's own model names");
    assert!(plain_txt.contains("\"checkpoints/internal-adapter\""), "plain local scan must not hide user's own local model names");

    // 2. Export must sanitize provider-prefixed non-public models and weight files to `local-model`
    let exp_f = root.join("exp.json");
    assert!(run_wrapped(&home, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_f.to_str().unwrap()]).status.success());
    let exp_txt = fs::read_to_string(&exp_f).unwrap();
    for secret in ["customer-private-adapter", "my-secret-lora", "checkpoints", "internal-adapter", "private.gguf"] {
        assert!(!exp_txt.contains(secret), "secret model {secret:?} leaked into export");
    }
    for pub_m in ["anthropic/claude-sonnet-4-6", "openai/gpt-5.2:high", "google/gemini-3.5-pro"] {
        assert!(exp_txt.contains(&format!("\"{pub_m}\"")), "recognised public model {pub_m:?} must survive export");
    }
    let exp_doc: Value = serde_json::from_str(&exp_txt).unwrap();
    let redacted_count = exp_doc["sessions"][0]["models"].as_array().unwrap().iter().filter(|m| m.is_object() && m["family"].is_string() && m["id"].is_string()).count();
    assert_eq!(redacted_count, 4, "each distinct non-public model in one session must export its own salted redacted entry");

    // 3. validate-export and import must reject provider-prefixed local models with exit 2
    for bad in ["openai/customer-private-adapter", "anthropic/my-secret-lora", "openai/claude-sonnet-4-6"] {
        let mut doc = exp_doc.clone();
        doc["sessions"][0]["models"] = serde_json::json!([bad]);
        let bad_f = root.join(format!("bad_{}.json", bad.replace('/', "_")));
        fs::write(&bad_f, serde_json::to_vec(&doc).unwrap()).unwrap();
        let val = run_wrapped(&home, &["validate-export", bad_f.to_str().unwrap(), "--salt", TEST_SALT]);
        assert_eq!(val.status.code(), Some(2), "validate-export must reject {bad:?} with exit 2");
        let imp = run_wrapped(&home, &["scan", "--only-imports", "--import", bad_f.to_str().unwrap(), "--out", "-"]);
        assert_eq!(imp.status.code(), Some(2), "import must reject {bad:?} with exit 2");
    }

    let _ = fs::remove_dir_all(&root);
}

/// Council R3 #4: Git matrix — submodule inside worktree must not collide with parent;
/// normal submodules and bare-repo worktrees read their remote; nested repo inside managed
/// worktree merges its file with standalone clone; URL normalization strips user:token@,
/// default ports, and handles numeric SCP-style orgs like git@github.com:37signals/once.git.
#[test]
fn council_r3_4_git_matrix_submodules_bare_worktrees_nested_and_urls() {
    let work = non_temp_work_base("r3-git-matrix");
    let mac = work.join("Users/alice");
    let lin = work.join("home/alice");
    let empty = work.join("empty");
    for d in [&mac, &lin, &empty] {
        fs::create_dir_all(d).unwrap();
    }

    let run_pair = |case: &str, cwd_a: &Path, file_a: &Path, cwd_b: &Path, file_b: &Path| -> (u64, u64) {
        let ha = work.join(format!("{case}_a"));
        let hb = work.join(format!("{case}_b"));
        fs::create_dir_all(&ha).unwrap();
        fs::create_dir_all(&hb).unwrap();
        let sa = "11111111-1111-4111-8111-111111111111";
        let sb = "22222222-2222-4222-8222-222222222222";
        write_file(&ha.join(format!(".claude/projects/p/{sa}.jsonl")), &claude_session_lines(sa, cwd_a.to_str().unwrap(), 9, "work a", file_a.to_str().unwrap(), "echo a"));
        write_file(&hb.join(format!(".claude/projects/p/{sb}.jsonl")), &claude_session_lines(sb, cwd_b.to_str().unwrap(), 10, "work b", file_b.to_str().unwrap(), "echo b"));
        let ea = work.join(format!("{case}_ea.json"));
        let eb = work.join(format!("{case}_eb.json"));
        let mf = work.join(format!("{case}_merged.json"));
        assert!(run_wrapped(&ha, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", ea.to_str().unwrap()]).status.success());
        assert!(run_wrapped(&hb, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", eb.to_str().unwrap()]).status.success());
        assert!(run_wrapped(&empty, &["scan", "--only-imports", "--import", ea.to_str().unwrap(), "--import", eb.to_str().unwrap(), "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", mf.to_str().unwrap()]).status.success());
        let v: Value = serde_json::from_slice(&fs::read(&mf).unwrap()).unwrap();
        (v["totals"]["projects"].as_u64().unwrap(), v["shipping"]["filesEdited"].as_u64().unwrap())
    };

    // 4a. Submodule inside a git worktree must NOT collide with parent repo!
    let par = mac.join("code/parent");
    let par_wt = mac.join("code/parent-wt");
    let par_wt_sub = par_wt.join("sub");
    fs::create_dir_all(par.join(".git/worktrees/parent-wt/modules/sub")).unwrap();
    fs::create_dir_all(&par_wt_sub).unwrap();
    write_file(&par.join(".git/config"), "[remote \"origin\"]\n\turl = https://github.com/org/parent.git\n");
    write_file(&par.join(".git/worktrees/parent-wt/commondir"), "../..\n");
    write_file(&par.join(".git/worktrees/parent-wt/modules/sub/config"), "[remote \"origin\"]\n\turl = https://github.com/org/submod.git\n");
    write_file(&par_wt.join(".git"), &format!("gitdir: {}\n", par.join(".git/worktrees/parent-wt").display()));
    write_file(&par_wt_sub.join(".git"), &format!("gitdir: {}\n", par.join(".git/worktrees/parent-wt/modules/sub").display()));
    write_file(&par_wt.join("src/index.ts"), "export const p = 1;\n");
    write_file(&par_wt_sub.join("src/index.ts"), "export const s = 2;\n");
    assert_eq!(
        run_pair("sub_in_wt", &par_wt, &par_wt.join("src/index.ts"), &par_wt_sub, &par_wt_sub.join("src/index.ts")),
        (2, 2),
        "submodule inside a git worktree must stay distinct from its parent repo"
    );

    // 4b. Normal submodule vs standalone clone must merge (1 project, 1 file)!
    let par2 = mac.join("code/par2");
    let par2_sub = par2.join("libs/submod");
    let standalone_sub = lin.join("src/submod");
    fs::create_dir_all(par2.join(".git/modules/libs/submod")).unwrap();
    fs::create_dir_all(&par2_sub).unwrap();
    fs::create_dir_all(standalone_sub.join(".git")).unwrap();
    write_file(&par2.join(".git/config"), "[remote \"origin\"]\n\turl = https://github.com/org/par2.git\n");
    write_file(&par2.join(".git/modules/libs/submod/config"), "[remote \"origin\"]\n\turl = git@github.com:org/submod.git\n");
    write_file(&par2_sub.join(".git"), "gitdir: ../../.git/modules/libs/submod\n");
    write_file(&standalone_sub.join(".git/config"), "[remote \"origin\"]\n\turl = https://github.com/org/submod.git\n");
    write_file(&par2_sub.join("lib.rs"), "pub fn f() {}\n");
    write_file(&standalone_sub.join("lib.rs"), "pub fn f() {}\n");
    assert_eq!(
        run_pair("normal_sub", &par2_sub, &par2_sub.join("lib.rs"), &standalone_sub, &standalone_sub.join("lib.rs")),
        (1, 1),
        "normal submodule must read its module config remote and merge with standalone clone"
    );

    // 4c. Bare-repo worktree vs standalone clone must merge (1 project, 1 file)!
    let bare = mac.join("code/bareproj.git");
    let bare_wt = mac.join("code/bareproj-wt");
    let bare_clone = lin.join("src/bareproj");
    fs::create_dir_all(bare.join("worktrees/wt1")).unwrap();
    fs::create_dir_all(&bare_wt).unwrap();
    fs::create_dir_all(bare_clone.join(".git")).unwrap();
    write_file(&bare.join("config"), "[core]\n\tbare = true\n[remote \"origin\"]\n\turl = git@github.com:org/bareproj.git\n");
    write_file(&bare.join("worktrees/wt1/commondir"), "../..\n");
    write_file(&bare_wt.join(".git"), &format!("gitdir: {}\n", bare.join("worktrees/wt1").display()));
    write_file(&bare_clone.join(".git/config"), "[remote \"origin\"]\n\turl = https://github.com/org/bareproj.git\n");
    write_file(&bare_wt.join("main.rs"), "fn main() {}\n");
    write_file(&bare_clone.join("main.rs"), "fn main() {}\n");
    assert_eq!(
        run_pair("bare_wt", &bare_wt, &bare_wt.join("main.rs"), &bare_clone, &bare_clone.join("main.rs")),
        (1, 1),
        "bare-repo worktree must follow commondir to read bare config remote"
    );

    // 4d. Nested live git repo inside a managed worktree vs standalone clone must merge (1 project, 1 file)!
    let mwt_nested = mac.join(".t3/worktrees/hostapp/task-1/vendor/nested");
    let standalone_nested = lin.join("code/nested");
    fs::create_dir_all(mwt_nested.join(".git")).unwrap();
    fs::create_dir_all(standalone_nested.join(".git")).unwrap();
    write_file(&mwt_nested.join(".git/config"), "[remote \"origin\"]\n\turl = https://github.com/org/nested.git\n");
    write_file(&standalone_nested.join(".git/config"), "[remote \"origin\"]\n\turl = git@github.com:org/nested.git\n");
    write_file(&mwt_nested.join("src/a.rs"), "pub fn a() {}\n");
    write_file(&standalone_nested.join("src/a.rs"), "pub fn a() {}\n");
    assert_eq!(
        run_pair("nested_in_wt", &mwt_nested, &mwt_nested.join("src/a.rs"), &standalone_nested, &standalone_nested.join("src/a.rs")),
        (1, 1),
        "nested live git repo inside managed worktree must merge both project and file with standalone clone"
    );

    // 4e. URL normalization: token-in-https, default ports (:22/:443), and numeric SCP org (37signals/once)
    let https_auth_url = format!("https://user:ghp_token123{}{}/org/tokapp.git", "@", "github.com");
    for (name, url_a, url_b) in [
        ("https_auth", https_auth_url.as_str(), "https://github.com/org/tokapp.git"),
        ("default_ports", "ssh://git@github.com:22/org/portapp.git", "https://github.com:443/org/portapp.git"),
        ("numeric_org", "git@github.com:37signals/once.git", "https://github.com/37signals/once.git"),
    ] {
        let ra = mac.join(format!("code/{name}_a"));
        let rb = lin.join(format!("src/{name}_b"));
        fs::create_dir_all(ra.join(".git")).unwrap();
        fs::create_dir_all(rb.join(".git")).unwrap();
        write_file(&ra.join(".git/config"), &format!("[remote \"origin\"]\n\turl = {url_a}\n"));
        write_file(&rb.join(".git/config"), &format!("[remote \"origin\"]\n\turl = {url_b}\n"));
        write_file(&ra.join("app.rs"), "fn main() {}\n");
        write_file(&rb.join("app.rs"), "fn main() {}\n");
        assert_eq!(
            run_pair(name, &ra, &ra.join("app.rs"), &rb, &rb.join("app.rs")),
            (1, 1),
            "URL normalization case {name} ({url_a} vs {url_b}) must merge to (1, 1)"
        );
    }

    let _ = fs::remove_dir_all(&work);
}

/// Council R3 #3: On case-sensitive Linux filesystems, `Foo.ts` and `foo.ts` stay 2 distinct files
/// (matching 0.1.1); on case-insensitive macOS/Windows filesystems they collapse to 1.
#[test]
fn council_r3_3_case_sensitive_files_preserved_on_linux() {
    let work = non_temp_work_base("r3-case-files");
    let home = work.join("home");
    let repo = home.join("code/caseapp");
    fs::create_dir_all(repo.join(".git")).unwrap();
    write_file(&repo.join(".git/config"), "[remote \"origin\"]\n\turl = https://github.com/org/caseapp.git\n");

    let sid = "33333333-1111-4111-8111-111111111111";
    let cwd = repo.to_str().unwrap();
    let f_upper = repo.join("src/Foo.ts");
    let f_lower = repo.join("src/foo.ts");
    let lines = format!(
        concat!(
            r#"{{"type":"user","timestamp":"2026-03-02T10:00:00.000Z","cwd":"{cwd}","sessionId":"{sid}","uuid":"u1","message":{{"role":"user","content":"edit both"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-03-02T10:01:00.000Z","cwd":"{cwd}","sessionId":"{sid}","uuid":"a1","message":{{"id":"m1","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"tool_use","id":"tu1","name":"Edit","input":{{"file_path":"{fu}","old_string":"a","new_string":"b"}}}},{{"type":"tool_use","id":"tu2","name":"Edit","input":{{"file_path":"{fl}","old_string":"c","new_string":"d"}}}}],"usage":{{"input_tokens":50,"output_tokens":20}}}}}}"#, "\n",
            r#"{{"type":"user","timestamp":"2026-03-02T10:02:00.000Z","cwd":"{cwd}","sessionId":"{sid}","uuid":"tr1","message":{{"role":"user","content":[{{"type":"tool_result","tool_use_id":"tu1","content":"ok"}},{{"type":"tool_result","tool_use_id":"tu2","content":"ok"}}]}}}}"#, "\n",
        ),
        cwd = cwd,
        sid = sid,
        fu = f_upper.to_str().unwrap(),
        fl = f_lower.to_str().unwrap(),
    );
    write_file(&home.join(format!(".claude/projects/caseapp/{sid}.jsonl")), &lines);

    let out_f = work.join("out.json");
    assert!(run_wrapped(&home, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", out_f.to_str().unwrap()]).status.success());
    let recap: Value = serde_json::from_slice(&fs::read(&out_f).unwrap()).unwrap();
    let _ = fs::remove_dir_all(&work);

    let expected = if cfg!(any(target_os = "macos", target_os = "windows")) { 1 } else { 2 };
    assert_eq!(recap["shipping"]["filesEdited"], expected, "filesEdited must match native OS case semantics");
}

/// Council2 #1: A no-remote repo stored under a path containing `/modules/` must NOT be
/// misclassified as a git submodule, so its live worktree merges its edited files (matching 0.1.1).
#[test]
fn council2_1_no_remote_repo_under_modules_dir_merges_with_worktree() {
    let work = non_temp_work_base("c2-1-modules-path");
    let home = work.join("Users/alice");
    let repo = home.join("infra/modules/vpc");
    let wt_sib = home.join("infra/modules/vpc-feat");
    let wt_t3 = home.join(".t3/worktrees/vpc/feat-1");
    fs::create_dir_all(repo.join(".git/worktrees/vpc-feat")).unwrap();
    fs::create_dir_all(repo.join(".git/worktrees/feat-1")).unwrap();
    fs::create_dir_all(&wt_sib).unwrap();
    fs::create_dir_all(&wt_t3).unwrap();
    write_file(&repo.join(".git/worktrees/vpc-feat/commondir"), "../..\n");
    write_file(&repo.join(".git/worktrees/feat-1/commondir"), "../..\n");
    write_file(&wt_sib.join(".git"), &format!("gitdir: {}\n", repo.join(".git/worktrees/vpc-feat").display()));
    write_file(&wt_t3.join(".git"), &format!("gitdir: {}\n", repo.join(".git/worktrees/feat-1").display()));
    write_file(&repo.join("src/a.rs"), "pub fn a() {}\n");
    write_file(&wt_sib.join("src/a.rs"), "pub fn a() {}\n");
    write_file(&wt_t3.join("src/a.rs"), "pub fn a() {}\n");

    let s1 = "c2010001-1111-4111-8111-111111111111";
    let s2 = "c2010002-2222-4222-8222-222222222222";
    let s3 = "c2010003-3333-4333-8333-333333333333";
    write_file(&home.join(format!(".claude/projects/m/{s1}.jsonl")), &claude_session_lines(s1, repo.to_str().unwrap(), 9, "edit main", repo.join("src/a.rs").to_str().unwrap(), "cargo test"));
    write_file(&home.join(format!(".claude/projects/w1/{s2}.jsonl")), &claude_session_lines(s2, wt_sib.to_str().unwrap(), 10, "edit sib wt", wt_sib.join("src/a.rs").to_str().unwrap(), "cargo test"));
    write_file(&home.join(format!(".claude/projects/w2/{s3}.jsonl")), &claude_session_lines(s3, wt_t3.to_str().unwrap(), 11, "edit t3 wt", wt_t3.join("src/a.rs").to_str().unwrap(), "cargo test"));

    let out_f = work.join("out.json");
    assert!(run_wrapped(&home, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", out_f.to_str().unwrap()]).status.success());
    let recap: Value = serde_json::from_slice(&fs::read(&out_f).unwrap()).unwrap();
    let _ = fs::remove_dir_all(&work);

    assert_eq!(recap["shipping"]["filesEdited"], 1, "no-remote repo under .../modules/ must merge with its live worktrees");
}

/// Council2 #2: Relative local remotes (`../origin.git` resolving to different bare repos) and
/// non-forge home-relative SSH remotes (`alice@server:repo.git` vs `bob@server:repo.git`) must stay
/// distinct, while clones sharing the same resolved local bare repo or known-forge SSH/HTTPS merge.
#[test]
fn council2_2_relative_git_remotes_and_nonforge_ssh_accounts_stay_separate() {
    let work = non_temp_work_base("c2-2-remotes");
    let home = work.join("Users/alice");

    // 2a. Independent repos both with `origin = ../origin.git` -> 2 projects, 2 files
    let a_app = home.join("work/a/app");
    let b_app = home.join("work/b/app");
    fs::create_dir_all(a_app.join(".git")).unwrap();
    fs::create_dir_all(b_app.join(".git")).unwrap();
    write_file(&a_app.join(".git/config"), "[remote \"origin\"]\n\turl = ../origin.git\n");
    write_file(&b_app.join(".git/config"), "[remote \"origin\"]\n\turl = ../origin.git\n");
    write_file(&a_app.join("src/lib.rs"), "pub fn a() {}\n");
    write_file(&b_app.join("src/lib.rs"), "pub fn b() {}\n");

    let s1 = "c2020001-1111-4111-8111-111111111111";
    let s2 = "c2020002-2222-4222-8222-222222222222";
    write_file(&home.join(format!(".claude/projects/a/{s1}.jsonl")), &claude_session_lines(s1, a_app.to_str().unwrap(), 9, "work a", a_app.join("src/lib.rs").to_str().unwrap(), "echo ok"));
    write_file(&home.join(format!(".claude/projects/b/{s2}.jsonl")), &claude_session_lines(s2, b_app.to_str().unwrap(), 10, "work b", b_app.join("src/lib.rs").to_str().unwrap(), "echo ok"));

    let out_rel = work.join("rel.json");
    assert!(run_wrapped(&home, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", out_rel.to_str().unwrap()]).status.success());
    let rel: Value = serde_json::from_slice(&fs::read(&out_rel).unwrap()).unwrap();
    assert_eq!(rel["totals"]["projects"], 2, "independent ../origin.git repos must stay 2 projects");
    assert_eq!(rel["shipping"]["filesEdited"], 2, "independent ../origin.git repos must stay 2 files");

    // 2b. Non-forge home-relative SSH remotes with different accounts (`alice@server:repo.git` vs `bob@server:repo.git`) -> 2 projects, 2 files
    let home_ssh = work.join("Users/sshuser");
    let r_alice = home_ssh.join("code/r1");
    let r_bob = home_ssh.join("code/r2");
    fs::create_dir_all(r_alice.join(".git")).unwrap();
    fs::create_dir_all(r_bob.join(".git")).unwrap();
    write_file(&r_alice.join(".git/config"), "[remote \"origin\"]\n\turl = alice@gitbox.example:repo.git\n");
    write_file(&r_bob.join(".git/config"), "[remote \"origin\"]\n\turl = bob@gitbox.example:repo.git\n");
    write_file(&r_alice.join("main.rs"), "fn main() {}\n");
    write_file(&r_bob.join("main.rs"), "fn main() {}\n");

    let s3 = "c2020003-3333-4333-8333-333333333333";
    let s4 = "c2020004-4444-4444-8444-444444444444";
    write_file(&home_ssh.join(format!(".claude/projects/r1/{s3}.jsonl")), &claude_session_lines(s3, r_alice.to_str().unwrap(), 11, "work alice", r_alice.join("main.rs").to_str().unwrap(), "echo ok"));
    write_file(&home_ssh.join(format!(".claude/projects/r2/{s4}.jsonl")), &claude_session_lines(s4, r_bob.to_str().unwrap(), 12, "work bob", r_bob.join("main.rs").to_str().unwrap(), "echo ok"));

    let out_ssh = work.join("ssh.json");
    assert!(run_wrapped(&home_ssh, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", out_ssh.to_str().unwrap()]).status.success());
    let ssh: Value = serde_json::from_slice(&fs::read(&out_ssh).unwrap()).unwrap();
    assert_eq!(ssh["totals"]["projects"], 2, "alice@server:repo.git vs bob@server:repo.git must stay 2 projects");
    assert_eq!(ssh["shipping"]["filesEdited"], 2, "alice@server:repo.git vs bob@server:repo.git must stay 2 files");

    // 2c. Control: two clones resolving to the SAME local bare repo merge, and absolute SSH paths on one server merge.
    let home_same = work.join("Users/same");
    let c1 = home_same.join("work/a/c1");
    let c2 = home_same.join("work/a/c2");
    fs::create_dir_all(c1.join(".git")).unwrap();
    fs::create_dir_all(c2.join(".git")).unwrap();
    write_file(&c1.join(".git/config"), "[remote \"origin\"]\n\turl = ../origin.git\n");
    write_file(&c2.join(".git/config"), "[remote \"origin\"]\n\turl = ../origin.git\n");
    write_file(&c1.join("a.rs"), "fn a() {}\n");
    write_file(&c2.join("a.rs"), "fn a() {}\n");
    let s5 = "c2020005-5555-4555-8555-555555555555";
    let s6 = "c2020006-6666-4666-8666-666666666666";
    write_file(&home_same.join(format!(".claude/projects/c1/{s5}.jsonl")), &claude_session_lines(s5, c1.to_str().unwrap(), 9, "c1", c1.join("a.rs").to_str().unwrap(), "echo ok"));
    write_file(&home_same.join(format!(".claude/projects/c2/{s6}.jsonl")), &claude_session_lines(s6, c2.to_str().unwrap(), 10, "c2", c2.join("a.rs").to_str().unwrap(), "echo ok"));
    let out_same = work.join("same.json");
    assert!(run_wrapped(&home_same, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", out_same.to_str().unwrap()]).status.success());
    let same: Value = serde_json::from_slice(&fs::read(&out_same).unwrap()).unwrap();
    assert_eq!(same["totals"]["projects"], 1, "two clones of the same ../origin.git bare repo must merge");
    assert_eq!(same["shipping"]["filesEdited"], 1, "two clones of the same ../origin.git bare repo must dedup files");

    let _ = fs::remove_dir_all(&work);
}

/// Council2 #3: A Codex rollout stored uncompressed (.jsonl) on one machine and zstd-compressed
/// (.jsonl.zst) on another must deduplicate to 1 session and exact tokens across merge.
#[test]
fn council2_3_compressed_zst_codex_rollout_deduplicates_with_plain_jsonl() {
    let root = scratch("c2-3-zst-dedup");
    let home_a = root.join("home_a");
    let home_b = root.join("home_b");
    let empty = root.join("empty");
    for d in [&home_a, &home_b, &empty] {
        fs::create_dir_all(d).unwrap();
    }

    let sid = "c2030001-1111-4111-8111-111111111111";
    let content = codex_session_lines(sid, "/work/lantern", 2, 10, 0, "build zst dedup feature", "src/lib.rs");
    write_file(&home_a.join(format!(".codex/sessions/2026/03/02/rollout-2026-03-02-{sid}.jsonl")), &content);

    let zst_path = home_b.join(format!(".codex/archived_sessions/rollout-2026-03-02-{sid}.jsonl.zst"));
    fs::create_dir_all(zst_path.parent().unwrap()).unwrap();
    let compressed = zstd::stream::encode_all(content.as_bytes(), 3).unwrap();
    assert_ne!(compressed.len(), content.len(), "compressed size must differ from plain size");
    fs::write(&zst_path, compressed).unwrap();

    let exp_a = root.join("exp_a.json");
    let exp_b = root.join("exp_b.json");
    let merged_f = root.join("merged.json");
    let direct_f = root.join("direct.json");
    assert!(run_wrapped(&home_a, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_a.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home_b, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_b.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&empty, &["scan", "--only-imports", "--import", exp_a.to_str().unwrap(), "--import", exp_b.to_str().unwrap(), "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", merged_f.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home_a, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", direct_f.to_str().unwrap()]).status.success());

    let merged: Value = serde_json::from_slice(&fs::read(&merged_f).unwrap()).unwrap();
    let direct: Value = serde_json::from_slice(&fs::read(&direct_f).unwrap()).unwrap();
    let _ = fs::remove_dir_all(&root);

    assert_eq!(merged["totals"]["sessions"], 1, "plain .jsonl and compressed .jsonl.zst of the same rollout must count 1 session");
    assert_eq!(merged["tokens"], direct["tokens"], "tokens must not double across .jsonl and .jsonl.zst");
}

/// Council2 #4: Non-git sessions starting in `~/code/book` on Machine A and `~/code/book/chapters`
/// on Machine B both editing `~/code/book/chapters/index.md` must merge to 1 project and 1 file
/// in direct scan, local+import, and import+import.
#[test]
fn council2_4_nongit_subdir_start_folder_merges_across_machines() {
    let work = non_temp_work_base("c2-4-nongit-subdir");
    let home_a = work.join("Users/alice");
    let home_b = work.join("home/alice");
    let home_direct = work.join("direct/alice");
    let empty = work.join("empty");
    for d in [&home_a, &home_b, &home_direct, &empty] {
        fs::create_dir_all(d).unwrap();
    }

    let a_book = home_a.join("code/book");
    let a_file = a_book.join("chapters/index.md");
    write_file(&a_file, "# Chapter 1\n");

    let b_chapters = home_b.join("code/book/chapters");
    let b_file = b_chapters.join("index.md");
    write_file(&b_file, "# Chapter 1\n");

    let d_book = home_direct.join("code/book");
    let d_chapters = d_book.join("chapters");
    let d_file = d_chapters.join("index.md");
    write_file(&d_file, "# Chapter 1\n");

    let s1 = "c2040001-1111-4111-8111-111111111111";
    let s2 = "c2040002-2222-4222-8222-222222222222";
    write_file(&home_a.join(format!(".claude/projects/book/{s1}.jsonl")), &claude_session_lines(s1, a_book.to_str().unwrap(), 9, "edit index from root", a_file.to_str().unwrap(), "echo ok"));
    write_file(&home_b.join(format!(".claude/projects/chapters/{s2}.jsonl")), &claude_session_lines(s2, b_chapters.to_str().unwrap(), 10, "edit index from subdir", b_file.to_str().unwrap(), "echo ok"));
    write_file(&home_direct.join(format!(".claude/projects/book/{s1}.jsonl")), &claude_session_lines(s1, d_book.to_str().unwrap(), 9, "edit index from root", d_file.to_str().unwrap(), "echo ok"));
    write_file(&home_direct.join(format!(".claude-b/projects/chapters/{s2}.jsonl")), &claude_session_lines(s2, d_chapters.to_str().unwrap(), 10, "edit index from subdir", d_file.to_str().unwrap(), "echo ok"));

    let exp_a = work.join("exp_a.json");
    let exp_b = work.join("exp_b.json");
    let direct_f = work.join("direct.json");
    let local_imp_f = work.join("local_imp.json");
    let imp_imp_f = work.join("imp_imp.json");

    assert!(run_wrapped(&home_a, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_a.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home_b, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_b.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home_direct, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", direct_f.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home_a, &["scan", "--salt", TEST_SALT, "--import", exp_b.to_str().unwrap(), "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", local_imp_f.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&empty, &["scan", "--only-imports", "--import", exp_a.to_str().unwrap(), "--import", exp_b.to_str().unwrap(), "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", imp_imp_f.to_str().unwrap()]).status.success());

    let mut direct: Value = serde_json::from_slice(&fs::read(&direct_f).unwrap()).unwrap();
    let mut local_imp: Value = serde_json::from_slice(&fs::read(&local_imp_f).unwrap()).unwrap();
    let mut imp_imp: Value = serde_json::from_slice(&fs::read(&imp_imp_f).unwrap()).unwrap();
    let _ = fs::remove_dir_all(&work);

    for (name, v) in [("direct", &direct), ("local+import", &local_imp), ("import+import", &imp_imp)] {
        assert_eq!(v["totals"]["projects"], 1, "{name}: ~/code/book and ~/code/book/chapters must merge to 1 project");
        assert_eq!(v["projects"][0]["label"], "book", "{name}: merged project label must be book");
        assert_eq!(v["shipping"]["filesEdited"], 1, "{name}: chapters/index.md must count 1 file");
    }
    strip_volatile(&mut direct);
    strip_volatile(&mut local_imp);
    strip_volatile(&mut imp_imp);
    assert_eq!(local_imp, direct, "local+import must equal direct scan");
    assert_eq!(imp_imp, direct, "import+import must equal direct scan");
}

/// Council2 #5: Private model aliases such as `openai/gpt-oss-client-meridian` must become
/// `local-model` on export and exit 2 on validate-export/import, while plain local scans stay intact
/// and recognised public catalog models pass unchanged.
#[test]
fn council2_5_private_model_alias_blocked_by_strict_public_catalog() {
    let root = scratch("c2-5-model-catalog");
    let home = root.join("home");
    fs::create_dir_all(&home).unwrap();

    let sid = "c2050001-1111-4111-8111-111111111111";
    let cwd = "/work/example/review";
    let mut lines = format!(
        r#"{{"type":"user","timestamp":"2026-03-02T12:00:00.000Z","cwd":"{cwd}","sessionId":"{sid}","uuid":"u1","message":{{"role":"user","content":"run models"}}}}"#,
    );
    lines.push('\n');
    let private_cases = [
        "openai/gpt-oss-client-meridian",
        "anthropic/claude-client-acme",
        "google/gemini-private-fork",
        "my-custom-internal-model",
        "gpt-oss-client-meridian",
    ];
    let public_cases = [
        "claude-opus-4-6[1m]",
        "claude-sonnet-4-5@20250929",
        "anthropic/claude-sonnet-4-6",
        "openai/gpt-5.2:high",
        "openai/gpt-oss-120b",
        "gpt-5.3-codex",
        "o3-mini",
        "google/gemini-3.5-pro",
        "bedrock/us.anthropic.claude-opus-4-6-v1:0",
    ];
    let mut idx = 0usize;
    for model in private_cases.iter().chain(public_cases.iter()) {
        lines.push_str(&format!(
            r#"{{"type":"assistant","timestamp":"2026-03-02T12:{idx:02}:00.000Z","cwd":"{cwd}","sessionId":"{sid}","uuid":"a{idx}","message":{{"id":"m{idx}","role":"assistant","model":"{model}","content":[{{"type":"text","text":"ok"}}],"usage":{{"input_tokens":10,"output_tokens":5}}}}}}"#,
        ));
        lines.push('\n');
        idx += 1;
    }
    write_file(&home.join(format!(".claude/projects/example/{sid}.jsonl")), &lines);

    // 1. Plain local scan keeps private aliases untouched
    let plain_f = root.join("plain.json");
    assert!(run_wrapped(&home, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", plain_f.to_str().unwrap()]).status.success());
    let plain_txt = fs::read_to_string(&plain_f).unwrap();
    assert!(plain_txt.contains("\"openai/gpt-oss-client-meridian\""), "plain local scan must keep user's own model names");

    // 2. Export strips all private aliases and keeps all recognised public catalog models
    let exp_f = root.join("exp.json");
    assert!(run_wrapped(&home, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_f.to_str().unwrap()]).status.success());
    let exp_txt = fs::read_to_string(&exp_f).unwrap();
    for secret in ["client-meridian", "client-acme", "private-fork", "custom-internal"] {
        assert!(!exp_txt.contains(secret), "private model token {secret:?} leaked into export");
    }
    let exp_doc: Value = serde_json::from_str(&exp_txt).unwrap();
    let redacted_count = exp_doc["sessions"][0]["models"].as_array().unwrap().iter().filter(|m| m.is_object() && m["family"].is_string() && m["id"].is_string()).count();
    assert_eq!(redacted_count, private_cases.len(), "export must redact each private model to its own salted {{family, id}} object");
    for pub_m in public_cases {
        assert!(exp_txt.contains(&format!("\"{pub_m}\"")), "recognised public model {pub_m:?} must survive export");
    }

    // 3. validate-export and import reject every private alias with exit 2
    for bad in private_cases {
        let mut doc = exp_doc.clone();
        doc["sessions"][0]["models"] = serde_json::json!([bad]);
        let bad_f = root.join(format!("bad_{}.json", bad.replace('/', "_")));
        fs::write(&bad_f, serde_json::to_vec(&doc).unwrap()).unwrap();
        let val = run_wrapped(&home, &["validate-export", bad_f.to_str().unwrap(), "--salt", TEST_SALT]);
        assert_eq!(val.status.code(), Some(2), "validate-export must reject {bad:?} with exit 2");
        let imp = run_wrapped(&home, &["scan", "--only-imports", "--import", bad_f.to_str().unwrap(), "--out", "-"]);
        assert_eq!(imp.status.code(), Some(2), "import must reject {bad:?} with exit 2");
    }

    let _ = fs::remove_dir_all(&root);
}

/// Council2 #6: Merging a case-folding machine (macOS/Windows) with a case-preserving machine
/// (Linux) must deduplicate uppercase filenames (`README.md`, `Sources/App/AppDelegate.swift`) via
/// exported case-folded keys, while pure-Linux merges keep `Foo.ts` vs `foo.ts` distinct.
#[test]
fn council2_6_cross_os_mac_and_linux_case_folding_file_merge() {
    let work = non_temp_work_base("c2-6-cross-os-case");
    let home_a = work.join("Users/alice");
    let empty = work.join("empty");
    fs::create_dir_all(&home_a).unwrap();
    fs::create_dir_all(&empty).unwrap();

    let repo = home_a.join("code/lantern");
    fs::create_dir_all(repo.join(".git")).unwrap();
    write_file(&repo.join(".git/config"), "[remote \"origin\"]\n\turl = https://github.com/acme/lantern.git\n");

    let sa = "c2060001-1111-4111-8111-111111111111";
    let cwd = repo.to_str().unwrap();
    let f1 = repo.join("README.md");
    let f2 = repo.join("src/lib.rs");
    let f3 = repo.join("Sources/App/AppDelegate.swift");
    let lines = format!(
        concat!(
            r#"{{"type":"user","timestamp":"2026-03-02T10:00:00.000Z","cwd":"{cwd}","sessionId":"{sid}","uuid":"u1","message":{{"role":"user","content":"edit 3 files"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-03-02T10:01:00.000Z","cwd":"{cwd}","sessionId":"{sid}","uuid":"a1","message":{{"id":"m1","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"tool_use","id":"t1","name":"Edit","input":{{"file_path":"{f1}","old_string":"a","new_string":"b"}}}},{{"type":"tool_use","id":"t2","name":"Edit","input":{{"file_path":"{f2}","old_string":"a","new_string":"b"}}}},{{"type":"tool_use","id":"t3","name":"Edit","input":{{"file_path":"{f3}","old_string":"a","new_string":"b"}}}}],"usage":{{"input_tokens":50,"output_tokens":20}}}}}}"#, "\n",
            r#"{{"type":"user","timestamp":"2026-03-02T10:02:00.000Z","cwd":"{cwd}","sessionId":"{sid}","uuid":"tr1","message":{{"role":"user","content":[{{"type":"tool_result","tool_use_id":"t1","content":"ok"}},{{"type":"tool_result","tool_use_id":"t2","content":"ok"}},{{"type":"tool_result","tool_use_id":"t3","content":"ok"}}]}}}}"#, "\n",
        ),
        cwd = cwd, sid = sa, f1 = f1.to_str().unwrap(), f2 = f2.to_str().unwrap(), f3 = f3.to_str().unwrap(),
    );
    write_file(&home_a.join(format!(".claude/projects/lantern/{sa}.jsonl")), &lines);

    let exp_mac_f = work.join("exp_mac.json");
    assert!(run_wrapped(&home_a, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_mac_f.to_str().unwrap()]).status.success());
    let mac_doc: Value = serde_json::from_slice(&fs::read(&exp_mac_f).unwrap()).unwrap();

    // Craft a Linux-shaped export (caseFolding: false) of a second session editing the same 3 files:
    // its exact `fileKeys` differ on uppercase files (2 distinct hashes), while `fileKeysFolded`
    // holds the folded keys matching mac_doc!
    let folded_keys = mac_doc["sessions"][0]["fileKeysFolded"]
        .as_array()
        .filter(|a| !a.is_empty())
        .or_else(|| mac_doc["sessions"][0]["fileKeys"].as_array())
        .unwrap()
        .clone();
    assert_eq!(folded_keys.len(), 3);
    let mut linux_doc = mac_doc.clone();
    linux_doc["machineId"] = serde_json::json!("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
    linux_doc["caseFolding"] = serde_json::json!(false);
    linux_doc["sessions"][0]["id"] = serde_json::json!("c2060002-2222-4222-8222-222222222222");
    linux_doc["sessions"][0]["contentHash"] = serde_json::json!("1111111111111111");
    linux_doc["sessions"][0]["fileKeys"] = serde_json::json!(["aaaa000000000001", folded_keys[1].as_str().unwrap(), "aaaa000000000003"]);
    linux_doc["sessions"][0]["fileKeysFolded"] = Value::Array(folded_keys.clone());
    linux_doc["sessions"][0]["fileEdits"] = serde_json::json!([
        ["aaaa000000000001", 1772445660000i64],
        [folded_keys[1].as_str().unwrap(), 1772445660000i64],
        ["aaaa000000000003", 1772445660000i64],
    ]);
    linux_doc["sessions"][0]["fileEditsFolded"] = serde_json::json!([
        [folded_keys[0].as_str().unwrap(), 1772445660000i64],
        [folded_keys[1].as_str().unwrap(), 1772445660000i64],
        [folded_keys[2].as_str().unwrap(), 1772445660000i64],
    ]);
    let exp_lin_f = work.join("exp_lin.json");
    fs::write(&exp_lin_f, serde_json::to_vec(&linux_doc).unwrap()).unwrap();

    // Ensure mac_doc explicitly marks caseFolding: true for the cross-OS merge test
    let mut mac_doc_marked = mac_doc.clone();
    mac_doc_marked["caseFolding"] = serde_json::json!(true);
    let exp_mac_marked_f = work.join("exp_mac_marked.json");
    fs::write(&exp_mac_marked_f, serde_json::to_vec(&mac_doc_marked).unwrap()).unwrap();

    // 1. Mac (caseFolding: true) + Linux (caseFolding: false) -> MUST fold to 3 files!
    let cross_f = work.join("cross.json");
    assert!(run_wrapped(&empty, &["scan", "--only-imports", "--import", exp_mac_marked_f.to_str().unwrap(), "--import", exp_lin_f.to_str().unwrap(), "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", cross_f.to_str().unwrap()]).status.success());
    let cross: Value = serde_json::from_slice(&fs::read(&cross_f).unwrap()).unwrap();
    assert_eq!(cross["shipping"]["filesEdited"], 3, "Mac + Linux merge must fold file keys to 3 (not 5)");
    assert_eq!(cross["projects"][0]["shipping"]["filesEdited"], 3, "per-project Mac + Linux filesEdited must be 3");

    // 2. Linux (caseFolding: false) + Linux (caseFolding: false) with Foo.ts vs foo.ts -> MUST stay 2 distinct files!
    let mut lin_a = linux_doc.clone();
    lin_a["machineId"] = serde_json::json!("cccccccccccccccccccccccccccccccc");
    lin_a["sessions"][0]["id"] = serde_json::json!("c2060003-3333-4333-8333-333333333333");
    lin_a["sessions"][0]["fileKeys"] = serde_json::json!(["dddd000000000001"]);
    lin_a["sessions"][0]["fileKeysFolded"] = serde_json::json!(["eeee000000000001"]);
    lin_a["sessions"][0]["fileEdits"] = serde_json::json!([["dddd000000000001", 1772445660000i64]]);
    lin_a["sessions"][0]["fileEditsFolded"] = serde_json::json!([["eeee000000000001", 1772445660000i64]]);

    let mut lin_b = lin_a.clone();
    lin_b["machineId"] = serde_json::json!("dddddddddddddddddddddddddddddddd");
    lin_b["sessions"][0]["id"] = serde_json::json!("c2060004-4444-4444-8444-444444444444");
    lin_b["sessions"][0]["fileKeys"] = serde_json::json!(["dddd000000000002"]);
    lin_b["sessions"][0]["fileKeysFolded"] = serde_json::json!(["eeee000000000001"]);
    lin_b["sessions"][0]["fileEdits"] = serde_json::json!([["dddd000000000002", 1772445660000i64]]);
    lin_b["sessions"][0]["fileEditsFolded"] = serde_json::json!([["eeee000000000001", 1772445660000i64]]);

    let lin_a_f = work.join("lin_a.json");
    let lin_b_f = work.join("lin_b.json");
    fs::write(&lin_a_f, serde_json::to_vec(&lin_a).unwrap()).unwrap();
    fs::write(&lin_b_f, serde_json::to_vec(&lin_b).unwrap()).unwrap();
    let pure_lin_f = work.join("pure_lin.json");
    assert!(run_wrapped(&empty, &["scan", "--only-imports", "--import", lin_a_f.to_str().unwrap(), "--import", lin_b_f.to_str().unwrap(), "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", pure_lin_f.to_str().unwrap()]).status.success());
    let pure_lin: Value = serde_json::from_slice(&fs::read(&pure_lin_f).unwrap()).unwrap();
    assert_eq!(pure_lin["shipping"]["filesEdited"], 2, "pure-Linux merge must preserve case and keep Foo.ts vs foo.ts as 2 files");

    let _ = fs::remove_dir_all(&work);
}

/// Council2 #7: Relative paths in session transcripts must not probe against `wrapped`'s process CWD.
#[test]
fn council2_7_relative_path_does_not_probe_engine_cwd() {
    let work = non_temp_work_base("c2-7-relative-cwd");
    let home = work.join("home");
    let repo_cwd = work.join("host_repo");
    let plain_cwd = work.join("empty_cwd");
    fs::create_dir_all(repo_cwd.join("sub/.git")).unwrap();
    fs::create_dir_all(repo_cwd.join("sub/nested")).unwrap();
    fs::create_dir_all(&plain_cwd).unwrap();
    write_file(&repo_cwd.join("sub/.git/config"), "[remote \"origin\"]\n\turl = https://github.com/org/ambient-cwd-repo.git\n");
    write_file(&repo_cwd.join("sub/nested/file.rs"), "fn main() {}\n");

    let sid = "c2070001-1111-4111-8111-111111111111";
    write_file(
        &home.join(format!(".claude/projects/rel/{sid}.jsonl")),
        &claude_session_lines(sid, "sub/nested", 10, "relative session", "sub/nested/file.rs", "echo ok"),
    );

    let run_in = |dir: &Path, out: &Path| {
        let mut cmd = Command::new(bin());
        cmd.current_dir(dir)
            .env("HOME", &home)
            .env("USERPROFILE", &home)
            .env("XDG_CONFIG_HOME", home.join(".config"))
            .env("TZ", "UTC")
            .env_remove("CLAUDE_CONFIG_DIR")
            .env_remove("CODEX_HOME")
            .env_remove("T3CODE_HOME")
            .env_remove("PI_CODING_AGENT_DIR")
            .args(["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", out.to_str().unwrap()]);
        assert!(cmd.output().unwrap().status.success());
    };

    let out_repo = work.join("in_repo.json");
    let out_plain = work.join("in_plain.json");
    run_in(&repo_cwd, &out_repo);
    run_in(&plain_cwd, &out_plain);

    let mut r1: Value = serde_json::from_slice(&fs::read(&out_repo).unwrap()).unwrap();
    let mut r2: Value = serde_json::from_slice(&fs::read(&out_plain).unwrap()).unwrap();
    let _ = fs::remove_dir_all(&work);

    strip_volatile(&mut r1);
    strip_volatile(&mut r2);
    assert_eq!(r1, r2, "relative paths in transcripts must produce identical recaps regardless of wrapped's working directory");
    assert_eq!(r1["projects"][0]["label"], "nested", "relative cwd must never pick up ambient git repo from wrapped's CWD");
}

/// Council2 #8: `first_local_minute` must pick the EARLIEST valid instant when a clock fall-back
/// repeats midnight (Atlantic/Azores 2026-10-25 repeats 00:00 at 00:00Z and 01:00Z).
#[test]
fn council2_8_azores_fall_back_midnight_picks_earliest_instant() {
    let root = scratch("c2-8-azores");
    let home = root.join("home");
    fs::create_dir_all(&home).unwrap();

    let out_24 = root.join("az24.json");
    let out_25 = root.join("az25.json");
    assert!(run_wrapped(&home, &["export", "--from", "2026-10-24", "--to", "2026-10-24", "--tz", "Atlantic/Azores", "--salt", TEST_SALT, "--quiet", "--out", out_24.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home, &["export", "--from", "2026-10-25", "--to", "2026-10-25", "--tz", "Atlantic/Azores", "--salt", TEST_SALT, "--quiet", "--out", out_25.to_str().unwrap()]).status.success());

    let d24: Value = serde_json::from_slice(&fs::read(&out_24).unwrap()).unwrap();
    let d25: Value = serde_json::from_slice(&fs::read(&out_25).unwrap()).unwrap();
    let _ = fs::remove_dir_all(&root);

    // 2026-10-25T00:00:00.000Z = 1792886400000 ms (first midnight in Atlantic/Azores, UTC+0 before falling back to UTC-1 at 01:00Z)
    let expected_start_25: i64 = 1792886400000;
    assert_eq!(d25["period"]["fromMs"], expected_start_25, "2026-10-25 in Atlantic/Azores must start at the earlier midnight (00:00Z)");
    assert_eq!(d24["period"]["toMs"], expected_start_25 - 1, "2026-10-24 in Atlantic/Azores must end 1ms before the earlier 2026-10-25 midnight");
}

/// Council2 #9: Kills mutations `n1_submodule_never` (no-remote submodule inside no-remote worktree)
/// and `n5_no_mapped_worktree_root` (deleted T3 worktree when two live repos share the basename `api`).
#[test]
fn council2_9_kills_n1_submodule_never_and_n5_mapped_worktree_root() {
    let work = non_temp_work_base("c2-9-mutants");
    let home = work.join("Users/alice");

    // Part A (kills n1_submodule_never): no-remote parent worktree + no-remote submodule inside it,
    // both editing `src/index.ts`. If `is_submodule` is forced false, submodule collapses to parent -> 1 file!
    let par = home.join("code/parent_noremote");
    let par_wt = home.join("code/parent_noremote_wt");
    let par_wt_sub = par_wt.join("sub");
    fs::create_dir_all(par.join(".git/worktrees/wt1/modules/sub")).unwrap();
    fs::create_dir_all(&par_wt_sub).unwrap();
    write_file(&par.join(".git/worktrees/wt1/commondir"), "../..\n");
    write_file(&par_wt.join(".git"), &format!("gitdir: {}\n", par.join(".git/worktrees/wt1").display()));
    write_file(&par_wt_sub.join(".git"), &format!("gitdir: {}\n", par.join(".git/worktrees/wt1/modules/sub").display()));
    write_file(&par_wt.join("src/index.ts"), "export const p = 1;\n");
    write_file(&par_wt_sub.join("src/index.ts"), "export const s = 2;\n");

    let s1 = "c2090001-1111-4111-8111-111111111111";
    let s2 = "c2090002-2222-4222-8222-222222222222";
    write_file(&home.join(format!(".claude/projects/pwt/{s1}.jsonl")), &claude_session_lines(s1, par_wt.to_str().unwrap(), 9, "edit parent wt", par_wt.join("src/index.ts").to_str().unwrap(), "echo ok"));
    write_file(&home.join(format!(".claude/projects/sub/{s2}.jsonl")), &claude_session_lines(s2, par_wt_sub.to_str().unwrap(), 10, "edit submod", par_wt_sub.join("src/index.ts").to_str().unwrap(), "echo ok"));

    let out_a = work.join("out_a.json");
    assert!(run_wrapped(&home, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", out_a.to_str().unwrap()]).status.success());
    let ra: Value = serde_json::from_slice(&fs::read(&out_a).unwrap()).unwrap();
    assert_eq!(ra["shipping"]["filesEdited"], 2, "n1: no-remote submodule inside no-remote worktree must not collapse into parent");

    // Part B (kills n5_no_mapped_worktree_root): TWO live repos named `api` (ambiguous basename ->
    // by_name_disk["api"] == None!), plus a deleted `.t3/worktrees/api/task-1` mapped via T3 DB
    // `worktree_roots` to `team-a/api`. Both `team-a/api` and the deleted worktree edit `src/lib.rs`,
    // and `team-b/api` also edits `src/lib.rs` -> total files must be 2 (NOT 3!).
    let home_b = work.join("Users/bob");
    let api_a = home_b.join("work/team-a/api");
    let api_b = home_b.join("work/team-b/api");
    let del_wt = home_b.join(".t3/worktrees/api/task-1");
    fs::create_dir_all(api_a.join(".git")).unwrap();
    fs::create_dir_all(api_b.join(".git")).unwrap();
    write_file(&api_a.join(".git/config"), "[remote \"origin\"]\n\turl = https://github.com/team-a/api.git\n");
    write_file(&api_b.join(".git/config"), "[remote \"origin\"]\n\turl = https://github.com/team-b/api.git\n");
    write_file(&api_a.join("src/lib.rs"), "pub fn a() {}\n");
    write_file(&api_b.join("src/lib.rs"), "pub fn b() {}\n");

    let s3 = "c2090003-3333-4333-8333-333333333333";
    let s4 = "c2090004-4444-4444-8444-444444444444";
    let s5 = "c2090005-5555-4555-8555-555555555555";
    write_file(&home_b.join(format!(".claude/projects/a/{s3}.jsonl")), &claude_session_lines(s3, api_a.to_str().unwrap(), 9, "edit a", api_a.join("src/lib.rs").to_str().unwrap(), "echo ok"));
    write_file(&home_b.join(format!(".claude/projects/b/{s4}.jsonl")), &claude_session_lines(s4, api_b.to_str().unwrap(), 10, "edit b", api_b.join("src/lib.rs").to_str().unwrap(), "echo ok"));
    // Use home_b as cwd for s5 (so s5's project is bucket `~`, NOT `api`!), while editing the deleted T3 worktree file!
    write_file(&home_b.join(format!(".claude/projects/wt/{s5}.jsonl")), &claude_session_lines(s5, home_b.to_str().unwrap(), 11, "edit deleted wt", del_wt.join("src/lib.rs").to_str().unwrap(), "echo ok"));

    let sql = format!(
        r#"
        insert into projection_projects values ('proj-a', '{api_a}');
        insert into projection_threads values ('th-a', 'proj-a', '{del_wt}', null);
        "#,
        api_a = api_a.to_str().unwrap(),
        del_wt = del_wt.to_str().unwrap(),
    );
    create_t3_db(&home_b.join(".t3/userdata/statev2.sqlite"), &sql);

    let out_b = work.join("out_b.json");
    assert!(run_wrapped(&home_b, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", out_b.to_str().unwrap()]).status.success());
    let rb: Value = serde_json::from_slice(&fs::read(&out_b).unwrap()).unwrap();
    let _ = fs::remove_dir_all(&work);

    assert_eq!(rb["shipping"]["filesEdited"], 2, "n5: T3 worktree_roots mapping must resolve deleted worktree even when basename api is ambiguous");
}

/// Council2 #10: Importing this machine's own export must not double `sources[].homes`,
/// `engine.homesFound`, `coverage.skippedRecords`, or `coverage.truncatedRecords`.
#[test]
fn council2_10_importing_own_export_does_not_double_homes_or_skipped() {
    let root = scratch("c2-10-self-import");
    let home = root.join("home");
    fs::create_dir_all(&home).unwrap();

    let sid = "c2100001-1111-4111-8111-111111111111";
    write_file(
        &home.join(format!(".claude/projects/app/{sid}.jsonl")),
        &claude_session_lines(sid, "/work/app", 10, "self import test", "/work/app/a.rs", "cargo test"),
    );

    let exp_f = root.join("own_exp.json");
    let direct_f = root.join("direct.json");
    let self_merged_f = root.join("self_merged.json");

    assert!(run_wrapped(&home, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_f.to_str().unwrap()]).status.success());
    // Bump skippedRecords/truncatedRecords in a copy of own_exp? No, first test exact self-import directly!
    assert!(run_wrapped(&home, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", direct_f.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home, &["scan", "--salt", TEST_SALT, "--import", exp_f.to_str().unwrap(), "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", self_merged_f.to_str().unwrap()]).status.success());

    let direct: Value = serde_json::from_slice(&fs::read(&direct_f).unwrap()).unwrap();
    let self_m: Value = serde_json::from_slice(&fs::read(&self_merged_f).unwrap()).unwrap();

    assert_eq!(self_m["engine"]["homesFound"], direct["engine"]["homesFound"], "self-import must not double engine.homesFound");
    assert_eq!(self_m["sources"][0]["homes"], direct["sources"][0]["homes"], "self-import must not double sources[].homes");
    assert!(self_m["engine"].get("machines").is_none(), "self-import must stay 1 machine");

    // Also test importing the same export file twice with non-zero skippedRecords/truncatedRecords!
    let mut exp_doc: Value = serde_json::from_slice(&fs::read(&exp_f).unwrap()).unwrap();
    exp_doc["skippedRecords"] = serde_json::json!(4);
    exp_doc["truncatedRecords"] = serde_json::json!(3);
    let exp_skip_f = root.join("own_exp_skip.json");
    fs::write(&exp_skip_f, serde_json::to_vec(&exp_doc).unwrap()).unwrap();
    let dup_imp_f = root.join("dup_imp.json");
    let empty = root.join("empty");
    fs::create_dir_all(&empty).unwrap();
    assert!(run_wrapped(&empty, &["scan", "--only-imports", "--import", exp_skip_f.to_str().unwrap(), "--import", exp_skip_f.to_str().unwrap(), "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", dup_imp_f.to_str().unwrap()]).status.success());
    let dup_imp: Value = serde_json::from_slice(&fs::read(&dup_imp_f).unwrap()).unwrap();
    let _ = fs::remove_dir_all(&root);

    assert_eq!(dup_imp["engine"]["homesFound"], 1, "duplicate machine import must not double homesFound");
    assert_eq!(dup_imp["coverage"]["skippedRecords"], 4, "duplicate machine import must not double skippedRecords");
    assert_eq!(dup_imp["coverage"]["truncatedRecords"], 3, "duplicate machine import must not double truncatedRecords");
}

/// Council2 #11: Antigravity sessions with no user messages must still produce different exported
/// `contentHash` values under different salts, while still deduplicating across machines.
#[test]
fn council2_11_antigravity_content_hash_salted_across_salts() {
    let root = scratch("c2-11-ag-hash");
    let home_a = root.join("home_a");
    let home_b = root.join("home_b");
    let empty = root.join("empty");
    for d in [&home_a, &home_b, &empty] {
        fs::create_dir_all(d).unwrap();
    }

    let ag_sid = "c2110001-1111-4111-8111-111111111111";
    let ag_log = concat!(
        r#"{"step_index":1,"type":"PLANNER_RESPONSE","created_at":"2026-03-02T14:00:00.000Z","model":"gemini-2.5-pro","status":"DONE","input_tokens":100,"output_tokens":40}"#, "\n",
        r#"{"step_index":2,"type":"PLANNER_RESPONSE","created_at":"2026-03-02T14:02:00.000Z","model":"gemini-2.5-pro","status":"DONE","input_tokens":120,"output_tokens":50}"#, "\n",
    );
    write_file(&home_a.join(format!(".gemini/antigravity/brain/{ag_sid}/.system_generated/logs/transcript.jsonl")), ag_log);
    write_file(&home_b.join(format!(".gemini/antigravity/brain/{ag_sid}/.system_generated/logs/transcript.jsonl")), ag_log);

    let salt1 = "11111111111111111111111111111111";
    let salt2 = "22222222222222222222222222222222";
    let exp_s1 = root.join("exp_s1.json");
    let exp_s2 = root.join("exp_s2.json");
    let exp_b1 = root.join("exp_b1.json");
    let merged_f = root.join("merged.json");

    assert!(run_wrapped(&home_a, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", salt1, "--quiet", "--out", exp_s1.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home_a, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", salt2, "--quiet", "--out", exp_s2.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home_b, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", salt1, "--quiet", "--out", exp_b1.to_str().unwrap()]).status.success());

    let doc1: Value = serde_json::from_slice(&fs::read(&exp_s1).unwrap()).unwrap();
    let doc2: Value = serde_json::from_slice(&fs::read(&exp_s2).unwrap()).unwrap();
    let h1 = doc1["sessions"][0]["contentHash"].as_str().unwrap();
    let h2 = doc2["sessions"][0]["contentHash"].as_str().unwrap();
    assert_ne!(h1, h2, "Antigravity contentHash without user messages must differ across salts");

    assert!(run_wrapped(&empty, &["scan", "--only-imports", "--import", exp_s1.to_str().unwrap(), "--import", exp_b1.to_str().unwrap(), "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", merged_f.to_str().unwrap()]).status.success());
    let merged: Value = serde_json::from_slice(&fs::read(&merged_f).unwrap()).unwrap();
    let _ = fs::remove_dir_all(&root);

    assert_eq!(merged["totals"]["sessions"], 1, "salted wire contentHash must still deduplicate identical Antigravity sessions across machines");
}

/// Council3 #1: Future public codenames + exact catalog IDs survive export by name; private/test
/// aliases are redacted to structured `{family, version?, id}` (salted across salts) while
/// preserving exact per-model counts, `timeline.generations`, generic labels, and local+import == imports-only.
#[test]
fn council3_1_model_grammar_and_redacted_export_preserves_counts() {
    let root = non_temp_work_base("c3-1-models");
    let home_a = root.join("home_a");
    let home_b = root.join("home_b");
    let empty = root.join("empty");
    for d in [&home_a, &home_b, &empty] {
        fs::create_dir_all(d).unwrap();
    }

    let make_claude_model = |home: &Path, idx: u32, day: &str, hour: u32, model: &str, tok: u64| {
        let sid = format!("c3010001-1111-4111-8111-{idx:012x}");
        let cwd = home.join("work/app");
        fs::create_dir_all(&cwd).unwrap();
        let cwd_s = cwd.to_string_lossy();
        let lines = format!(
            "{}\n{}\n",
            serde_json::json!({
                "type": "user",
                "timestamp": format!("{day}T{hour:02}:00:00.000Z"),
                "cwd": cwd_s,
                "sessionId": sid,
                "uuid": format!("u-{idx}"),
                "message": { "role": "user", "content": format!("run task {idx}") }
            }),
            serde_json::json!({
                "type": "assistant",
                "timestamp": format!("{day}T{hour:02}:03:00.000Z"),
                "cwd": cwd_s,
                "sessionId": sid,
                "uuid": format!("a-{idx}"),
                "message": {
                    "id": format!("msg-{idx}"),
                    "role": "assistant",
                    "model": model,
                    "content": [{ "type": "text", "text": "done" }],
                    "usage": { "input_tokens": tok, "output_tokens": tok / 2 }
                }
            }),
        );
        write_file(&home.join(format!(".claude/projects/app/{sid}.jsonl")), &lines);
    };

    // Baseline early session on 2026-01-05 so 14-day generation dating threshold is met for March.
    make_claude_model(&home_a, 1, "2026-01-05", 10, "claude-opus-4-6", 100);
    // Future public codenames & exact catalog entries that MUST survive by name.
    let public_ids = [
        "claude-mythos-5-2",
        "gpt-7-orion",
        "gpt-5.6-luna",
        "gemini-5-argon",
        "muse-spark-1",
        "k2p5",
        "big-pickle",
        "ox-alpha-free",
    ];
    for (i, m) in public_ids.iter().enumerate() {
        make_claude_model(&home_a, 10 + i as u32, "2026-03-02", 8 + (i as u32 % 10), m, 200 + i as u64 * 10);
    }
    // Private & test aliases that MUST be redacted to {family, version?, id} (never raw name on wire).
    let private_ids = [
        "openai/gpt-oss-client-meridian",
        "claude-opus-4-6-client-acme",
        "gemini-3-pro-private-fork",
        "gpt-5-corp-staging",
        "gpt-5.6-foo-bar",
        "my-custom-internal-model",
        "acme/model-4-6",
        "faux-gpt-5",
        "deterministic",
    ];
    for (i, m) in private_ids.iter().enumerate() {
        make_claude_model(&home_a, 100 + i as u32, "2026-03-03", 8 + (i as u32 % 10), m, 500 + i as u64 * 37);
    }
    // Machine B uses the SAME private model `gpt-5.6-foo-bar` so local+import must merge it into 1 entry
    // and match `--only-imports` on every field including `models` and `timeline.generations`.
    make_claude_model(&home_b, 200, "2026-03-04", 12, "gpt-5.6-foo-bar", 900);

    let salt1 = "11111111111111111111111111111111";
    let salt2 = "22222222222222222222222222222222";
    let exp_a1 = root.join("exp_a1.json");
    let exp_a2 = root.join("exp_a2.json");
    let exp_b1 = root.join("exp_b1.json");
    assert!(run_wrapped(&home_a, &["export", "--from", "2026-01-01", "--to", "2026-03-10", "--salt", salt1, "--quiet", "--out", exp_a1.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home_a, &["export", "--from", "2026-01-01", "--to", "2026-03-10", "--salt", salt2, "--quiet", "--out", exp_a2.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home_b, &["export", "--from", "2026-01-01", "--to", "2026-03-10", "--salt", salt1, "--quiet", "--out", exp_b1.to_str().unwrap()]).status.success());

    let raw_a1 = fs::read_to_string(&exp_a1).unwrap();
    let raw_a2 = fs::read_to_string(&exp_a2).unwrap();
    for m in &public_ids {
        assert!(raw_a1.contains(m), "public model {m:?} must survive export by name");
    }
    for bad in &private_ids {
        assert!(!raw_a1.contains(bad), "private/test model {bad:?} must never appear in export JSON");
    }
    // Redacted models on wire must be structured `{family, version?, id}` and rotate across salts.
    let doc_a1: Value = serde_json::from_str(&raw_a1).unwrap();
    let doc_a2: Value = serde_json::from_str(&raw_a2).unwrap();
    let redacted_ids = |doc: &Value| -> std::collections::HashSet<String> {
        doc["sessions"].as_array().unwrap().iter()
            .flat_map(|s| s["models"].as_array().unwrap())
            .filter_map(|m| m.as_object().and_then(|o| o.get("id")).and_then(Value::as_str).map(String::from))
            .collect()
    };
    let r1 = redacted_ids(&doc_a1);
    let r2 = redacted_ids(&doc_a2);
    assert_eq!(r1.len(), private_ids.len(), "each distinct private model must get its own salted redacted object, got {r1:?}");
    assert!(r1.is_disjoint(&r2), "salted redacted model IDs must rotate across salts");

    // Validate-export must still reject every private/test alias if injected as a plain string.
    for bad in &private_ids {
        let mut tampered = doc_a1.clone();
        tampered["sessions"][0]["models"] = serde_json::json!([bad]);
        let tf = root.join("tampered.json");
        fs::write(&tf, serde_json::to_vec(&tampered).unwrap()).unwrap();
        let out = run_wrapped(&empty, &["validate-export", tf.to_str().unwrap()]);
        assert_eq!(out.status.code(), Some(2), "validate-export must reject {bad:?}");
    }

    // Round-trip on home_a: direct scan vs export -> --only-imports must preserve exact models count
    // AND exact timeline.generations (e.g. GPT 5.6 includes both `gpt-5.6-luna` AND redacted `gpt-5.6-foo-bar`).
    let dir_a_f = root.join("dir_a.json");
    let rt_a_f = root.join("rt_a.json");
    assert!(run_wrapped(&home_a, &["scan", "--from", "2026-01-01", "--to", "2026-03-10", "--quiet", "--out", dir_a_f.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&empty, &["scan", "--only-imports", "--import", exp_a1.to_str().unwrap(), "--salt", salt1, "--from", "2026-01-01", "--to", "2026-03-10", "--quiet", "--out", rt_a_f.to_str().unwrap()]).status.success());
    let dir_a: Value = serde_json::from_slice(&fs::read(&dir_a_f).unwrap()).unwrap();
    let rt_a: Value = serde_json::from_slice(&fs::read(&rt_a_f).unwrap()).unwrap();
    assert_eq!(dir_a["models"].as_array().unwrap().len(), rt_a["models"].as_array().unwrap().len(), "round trip must keep exact per-model row count without collapsing unlisted models together");
    assert_eq!(dir_a["timeline"]["generations"], rt_a["timeline"]["generations"], "round trip must keep exact timeline.generations");

    // Local A + import B MUST equal `--only-imports` of A + B on EVERY field including `models` and `timeline.generations`!
    let local_imp_f = root.join("local_imp.json");
    let only_imp_f = root.join("only_imp.json");
    assert!(run_wrapped(&home_a, &["scan", "--import", exp_b1.to_str().unwrap(), "--salt", salt1, "--from", "2026-01-01", "--to", "2026-03-10", "--quiet", "--out", local_imp_f.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&empty, &["scan", "--only-imports", "--import", exp_a1.to_str().unwrap(), "--import", exp_b1.to_str().unwrap(), "--salt", salt1, "--from", "2026-01-01", "--to", "2026-03-10", "--quiet", "--out", only_imp_f.to_str().unwrap()]).status.success());
    let local_imp: Value = serde_json::from_slice(&fs::read(&local_imp_f).unwrap()).unwrap();
    let only_imp: Value = serde_json::from_slice(&fs::read(&only_imp_f).unwrap()).unwrap();
    let _ = fs::remove_dir_all(&root);

    assert_eq!(local_imp["models"], only_imp["models"], "local+import and --only-imports must match on models (no duplicate rows for shared private model)");
    assert_eq!(local_imp["timeline"]["generations"], only_imp["timeline"]["generations"], "local+import and --only-imports must match on timeline.generations");
}

/// Council3 #2: Non-git folder reconciliation across machines must match the single-scan union oracle
/// on r03 (git child), r04 (one-instant parent), r05 (`clients/alpha/site` vs `clients/beta/site` + `clients`),
/// Astra's `work` + `work/alpha` vs `work/bravo`, and 30/300 parent sessions with git children (including T3 worktrees).
#[test]
fn council3_2_nongit_reconciliation_oracle_r03_r04_r05_astra_30_300() {
    let root = non_temp_work_base("c3-2-reconcile");

    let run_split_case = |case_name: &str,
                          setup_git: &dyn Fn(&Path),
                          a_specs: &[(&str, &str, u32)],
                          b_specs: &[(&str, &str, u32)],
                          want_projects: u64,
                          want_labels: &[&str]| {
        let dir = root.join(case_name);
        let home = dir.join("h");
        fs::create_dir_all(&home).unwrap();
        setup_git(&home);

        let mut seq = 1u32;
        for (store, specs) in [(".claude-a", a_specs), (".claude-b", b_specs)] {
            for (kind, rel, count) in specs {
                let cwd = home.join(rel);
                fs::create_dir_all(&cwd).unwrap();
                let fpath = cwd.join(format!("f_{}.txt", rel.replace('/', "_")));
                write_file(&fpath, "content\n");
                for j in 0..*count {
                    seq += 1;
                    let sid = format!("c3020001-1111-4111-8111-{seq:012x}");
                    let day = format!("2026-03-{:02}", 2 + (j % 5));
                    let hour = 6 + ((seq + j) % 14);
                    let cwd_s = cwd.to_string_lossy();
                    let lines = if *kind == "idle" {
                        format!(
                            "{}\n",
                            serde_json::json!({
                                "type": "user",
                                "timestamp": format!("{day}T{hour:02}:00:00.000Z"),
                                "cwd": cwd_s,
                                "sessionId": sid,
                                "uuid": format!("u-{seq}"),
                                "message": { "role": "user", "content": format!("one instant {seq}") }
                            })
                        )
                    } else {
                        format!(
                            "{}\n{}\n{}\n",
                            serde_json::json!({
                                "type": "user",
                                "timestamp": format!("{day}T{hour:02}:00:00.000Z"),
                                "cwd": cwd_s,
                                "sessionId": sid,
                                "uuid": format!("u-{seq}"),
                                "message": { "role": "user", "content": format!("work {seq}") }
                            }),
                            serde_json::json!({
                                "type": "assistant",
                                "timestamp": format!("{day}T{hour:02}:01:00.000Z"),
                                "cwd": cwd_s,
                                "sessionId": sid,
                                "uuid": format!("a-{seq}"),
                                "message": {
                                    "id": format!("m-{seq}"),
                                    "role": "assistant",
                                    "model": "claude-sonnet-4-6",
                                    "content": [{ "type": "tool_use", "id": format!("t-{seq}"), "name": "Edit", "input": { "file_path": fpath.to_string_lossy() } }],
                                    "usage": { "input_tokens": 50, "output_tokens": 20 }
                                }
                            }),
                            serde_json::json!({
                                "type": "user",
                                "timestamp": format!("{day}T{hour:02}:02:00.000Z"),
                                "cwd": cwd_s,
                                "sessionId": sid,
                                "uuid": format!("r-{seq}"),
                                "message": { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": format!("t-{seq}"), "content": "ok" }] }
                            }),
                        )
                    };
                    write_file(&home.join(format!("{store}/projects/p/{sid}.jsonl")), &lines);
                }
            }
        }

        let dir_a = home.join(".claude-a").to_string_lossy().into_owned();
        let dir_b = home.join(".claude-b").to_string_lossy().into_owned();
        let union_f = dir.join("union.json");
        let exp_a = dir.join("exp_a.json");
        let exp_b = dir.join("exp_b.json");
        let rt_a = dir.join("rt_a.json");
        let dir_a_scan = dir.join("dir_a.json");
        let m_ab = dir.join("m_ab.json");
        let m_ba = dir.join("m_ba.json");
        let m_imp = dir.join("m_imp.json");

        assert!(run_wrapped(&home, &["scan", "--only-dirs", "--claude-dir", &dir_a, "--claude-dir", &dir_b, "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", union_f.to_str().unwrap()]).status.success());
        assert!(run_wrapped(&home, &["scan", "--only-dirs", "--claude-dir", &dir_a, "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", dir_a_scan.to_str().unwrap()]).status.success());
        assert!(run_wrapped(&home, &["export", "--only-dirs", "--claude-dir", &dir_a, "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_a.to_str().unwrap()]).status.success());
        assert!(run_wrapped(&home, &["export", "--only-dirs", "--claude-dir", &dir_b, "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_b.to_str().unwrap()]).status.success());
        assert!(run_wrapped(&home, &["scan", "--only-imports", "--import", exp_a.to_str().unwrap(), "--salt", TEST_SALT, "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", rt_a.to_str().unwrap()]).status.success());
        assert!(run_wrapped(&home, &["scan", "--only-dirs", "--claude-dir", &dir_a, "--import", exp_b.to_str().unwrap(), "--salt", TEST_SALT, "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", m_ab.to_str().unwrap()]).status.success());
        assert!(run_wrapped(&home, &["scan", "--only-dirs", "--claude-dir", &dir_b, "--import", exp_a.to_str().unwrap(), "--salt", TEST_SALT, "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", m_ba.to_str().unwrap()]).status.success());
        assert!(run_wrapped(&home, &["scan", "--only-imports", "--import", exp_a.to_str().unwrap(), "--import", exp_b.to_str().unwrap(), "--salt", TEST_SALT, "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", m_imp.to_str().unwrap()]).status.success());

        let rows = |p: &Path| -> (u64, Vec<(String, u64, u64)>) {
            let v: Value = serde_json::from_slice(&fs::read(p).unwrap()).unwrap();
            let mut r: Vec<(String, u64, u64)> = v["projects"].as_array().unwrap().iter()
                .map(|p| (p["label"].as_str().unwrap().to_string(), p["sessions"].as_u64().unwrap(), p["shipping"]["filesEdited"].as_u64().unwrap()))
                .collect();
            r.sort();
            (v["totals"]["projects"].as_u64().unwrap(), r)
        };
        let u = rows(&union_f);
        assert_eq!(u.0, want_projects, "{case_name}: oracle project count mismatch: {u:?}");
        let got_labels: Vec<&str> = u.1.iter().map(|(l, _, _)| l.as_str()).collect();
        assert_eq!(got_labels, want_labels, "{case_name}: oracle labels mismatch");
        assert_eq!(rows(&dir_a_scan), rows(&rt_a), "{case_name}: A round trip must match A direct");
        assert_eq!(rows(&m_ab), u, "{case_name}: A local + import B must match oracle");
        assert_eq!(rows(&m_ba), u, "{case_name}: B local + import A must match oracle");
        assert_eq!(rows(&m_imp), u, "{case_name}: import A + import B must match oracle");
    };

    // r03: A: ~/code x3 | B: ~/code/x (git) x5, ~/code/notes x1 -> container `code`, projects = [notes, x]
    run_split_case(
        "r03",
        &|h| {
            write_file(&h.join("code/x/.git/config"), "[remote \"origin\"]\n\turl = git@github.com:acme/x.git\n");
        },
        &[("work", "code", 3)],
        &[("work", "code/x", 5), ("work", "code/notes", 1)],
        2,
        &["notes", "x"],
    );

    // r04: A: ~/x one-instant x1 + ~/x/y x2 | B: ~/z x1 -> projects = [y, z] (y never renamed to x)
    run_split_case(
        "r04",
        &|_| {},
        &[("idle", "x", 1), ("work", "x/y", 2)],
        &[("work", "z", 1)],
        2,
        &["y", "z"],
    );

    // r05: A: ~/clients/alpha/site x2 | B: ~/clients/beta/site x2, ~/clients x1 -> container `clients`, projects = [site, site]
    run_split_case(
        "r05",
        &|_| {},
        &[("work", "clients/alpha/site", 2)],
        &[("work", "clients/beta/site", 2), ("work", "clients", 1)],
        2,
        &["site", "site"],
    );

    // Astra alpha/bravo: A: ~/work x1 + ~/work/alpha x2 | B: ~/work/bravo x2 -> container `work`, projects = [alpha, bravo]
    run_split_case(
        "astra_ab",
        &|_| {},
        &[("work", "work", 1), ("work", "work/alpha", 2)],
        &[("work", "work/bravo", 2)],
        2,
        &["alpha", "bravo"],
    );

    // 30-session and 300-session parent cases with git children (including live worktree outside ~/code).
    for parent_n in [30u32, 300u32] {
        let git_n = parent_n + 60;
        run_split_case(
            &format!("parent_{parent_n}"),
            &|h| {
                let main_a = h.join("code/repo-a");
                write_file(&main_a.join(".git/config"), "[remote \"origin\"]\n\turl = git@github.com:acme/repo-a.git\n");
                let wt_dir = h.join(".t3/worktrees/repo-a/task-1");
                fs::create_dir_all(&wt_dir).unwrap();
                let gitdir = main_a.join(".git/worktrees/task-1");
                write_file(&gitdir.join("commondir"), "../..\n");
                write_file(&wt_dir.join(".git"), &format!("gitdir: {}\n", gitdir.to_string_lossy()));
                write_file(&h.join("code/repo-b/.git/config"), "[remote \"origin\"]\n\turl = git@github.com:acme/repo-b.git\n");
            },
            &[("work", ".t3/worktrees/repo-a/task-1", git_n / 2), ("work", "code/repo-b", git_n / 2), ("work", "code/notes", 3)],
            &[("work", "code", parent_n)],
            3,
            &["notes", "repo-a", "repo-b"],
        );
    }

    let _ = fs::remove_dir_all(&root);
}

/// Council3 #3: SSH path forms on self-hosted servers:
/// - `host:repos/app.git` (implicit user, home-relative) vs `host:/repos/app.git` (absolute) stay distinct (2 projects, 2 files);
/// - `git@host:team/app.git`, `https://host/team/app.git`, and `ssh://git@host/team/app.git` merge (1 project, 1 file);
/// - `alice@host:team/app.git` and `bob@host:team/app.git` stay distinct from each other, implicit user, and absolute path;
/// - `ssh://alice@host/~/team/app.git` merges with `alice@host:team/app.git`.
#[test]
fn council3_3_ssh_path_forms_self_hosted() {
    let root = non_temp_work_base("c3-3-ssh-forms");
    let home = root.join("home");
    let empty = root.join("empty");
    fs::create_dir_all(&home).unwrap();
    fs::create_dir_all(&empty).unwrap();

    let add_repo_session = |idx: u32, folder: &str, remote: &str| {
        let repo = home.join(format!("code/{folder}"));
        write_file(&repo.join(".git/config"), &format!("[remote \"origin\"]\n\turl = {remote}\n"));
        let file = repo.join("src/main.rs");
        write_file(&file, "fn main() {}\n");
        let sid = format!("c3030001-1111-4111-8111-{idx:012x}");
        write_file(
            &home.join(format!(".claude/projects/{folder}/{sid}.jsonl")),
            &claude_session_lines(&sid, repo.to_str().unwrap(), 8 + idx, &format!("edit {folder}"), file.to_str().unwrap(), "cargo test"),
        );
    };

    // Group 1 (2 distinct): implicit-user home-relative vs absolute path.
    add_repo_session(1, "imp-rel", "git.corp.example:repos/app.git");
    add_repo_session(2, "abs-root", "git.corp.example:/repos/app.git");

    // Group 2 (1 merged across 3 URLs): forge-convention `git@` == `https://` == `ssh://git@`.
    add_repo_session(3, "forge-scp", "git@git.corp.example:team/svc.git");
    add_repo_session(4, "forge-https", "https://git.corp.example/team/svc.git");
    add_repo_session(5, "forge-ssh", "ssh://git@git.corp.example/team/svc.git");

    // Group 3 (2 distinct users, alice merged across scp + ssh://~/):
    add_repo_session(6, "alice-scp", "alice@git.corp.example:repos/app.git");
    add_repo_session(7, "alice-uri", "ssh://alice@git.corp.example/~/repos/app.git");
    add_repo_session(8, "bob-scp", "bob@git.corp.example:repos/app.git");

    let dir_f = root.join("direct.json");
    let exp_f = root.join("exp.json");
    let rt_f = root.join("rt.json");
    assert!(run_wrapped(&home, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", dir_f.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_f.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&empty, &["scan", "--only-imports", "--import", exp_f.to_str().unwrap(), "--salt", TEST_SALT, "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", rt_f.to_str().unwrap()]).status.success());
    let direct: Value = serde_json::from_slice(&fs::read(&dir_f).unwrap()).unwrap();
    let rt: Value = serde_json::from_slice(&fs::read(&rt_f).unwrap()).unwrap();
    let _ = fs::remove_dir_all(&root);

    // Expected: 5 distinct projects & 5 distinct files:
    // 1. git.corp.example:~repos/app (1 session)
    // 2. git.corp.example/repos/app (1 session)
    // 3. git.corp.example/team/svc (3 sessions merged)
    // 4. alice@git.corp.example:~repos/app (2 sessions merged)
    // 5. bob@git.corp.example:~repos/app (1 session)
    let mut rows: Vec<(String, u64)> = direct["projects"].as_array().unwrap().iter()
        .map(|p| (p["label"].as_str().unwrap().to_string(), p["sessions"].as_u64().unwrap()))
        .collect();
    rows.sort();
    assert_eq!(
        rows,
        vec![
            ("app".into(), 1),
            ("app".into(), 1),
            ("app".into(), 1),
            ("app".into(), 2),
            ("svc".into(), 3),
        ],
        "direct SSH path forms must keep implicit-home vs abs distinct and merge git@ with https/ssh://git@"
    );
    assert_eq!(direct["totals"]["projects"], 5, "direct SSH path forms must yield 5 projects: {:?}", direct["projects"]);
    assert_eq!(direct["shipping"]["filesEdited"], 5, "direct SSH path forms must yield 5 files");
    assert_eq!(rt["totals"]["projects"], 5, "round-trip SSH path forms must yield 5 projects");
    assert_eq!(rt["shipping"]["filesEdited"], 5, "round-trip SSH path forms must yield 5 files");
}

/// Council3 #4: Unicode NFC/NFD normalization in folded keys merges composed `Café.md` (Linux)
/// with decomposed `Cafe\u{0301}.md` (macOS) during cross-OS merge, while keeping exact Linux keys untouched.
#[test]
fn council3_4_unicode_nfc_nfd_cross_os_merge() {
    let root = non_temp_work_base("c3-4-nfc-nfd");
    let home_mac = root.join("home_mac");
    let home_lin = root.join("home_lin");
    let empty = root.join("empty");
    for d in [&home_mac, &home_lin, &empty] {
        fs::create_dir_all(d).unwrap();
    }

    let nfd_dir = home_mac.join("Work/Cafe\u{0301}");
    let nfd_file = nfd_dir.join("Cafe\u{0301}.md");
    let nfc_dir = home_lin.join("Work/Caf\u{00e9}");
    let nfc_file = nfc_dir.join("Caf\u{00e9}.md");
    fs::create_dir_all(&nfd_dir).unwrap();
    fs::create_dir_all(&nfc_dir).unwrap();
    write_file(&nfd_file, "mac nfd\n");
    write_file(&nfc_file, "linux nfc\n");

    let sid_m = "c3040001-1111-4111-8111-111111111111";
    let sid_l = "c3040002-1111-4111-8111-222222222222";
    write_file(
        &home_mac.join(format!(".claude/projects/cafe/{sid_m}.jsonl")),
        &claude_session_lines(sid_m, nfd_dir.to_str().unwrap(), 9, "edit nfd", nfd_file.to_str().unwrap(), "true"),
    );
    write_file(
        &home_lin.join(format!(".claude/projects/cafe/{sid_l}.jsonl")),
        &claude_session_lines(sid_l, nfc_dir.to_str().unwrap(), 11, "edit nfc", nfc_file.to_str().unwrap(), "true"),
    );

    let exp_m = root.join("exp_mac.json");
    let exp_l = root.join("exp_lin.json");
    assert!(run_wrapped(&home_mac, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_m.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home_lin, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_l.to_str().unwrap()]).status.success());

    // Simulate Linux export (caseFolding: false) vs macOS export (caseFolding: true)
    let mut doc_m: Value = serde_json::from_slice(&fs::read(&exp_m).unwrap()).unwrap();
    doc_m["caseFolding"] = Value::Bool(true);
    let exp_m_sim = root.join("exp_mac_sim.json");
    fs::write(&exp_m_sim, serde_json::to_vec(&doc_m).unwrap()).unwrap();
    let mut doc_l: Value = serde_json::from_slice(&fs::read(&exp_l).unwrap()).unwrap();
    doc_l["caseFolding"] = Value::Bool(false);
    let exp_l_sim = root.join("exp_lin_sim.json");
    fs::write(&exp_l_sim, serde_json::to_vec(&doc_l).unwrap()).unwrap();

    let merged_f = root.join("merged.json");
    assert!(run_wrapped(&empty, &["scan", "--only-imports", "--import", exp_m_sim.to_str().unwrap(), "--import", exp_l_sim.to_str().unwrap(), "--salt", TEST_SALT, "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", merged_f.to_str().unwrap()]).status.success());
    let merged: Value = serde_json::from_slice(&fs::read(&merged_f).unwrap()).unwrap();
    let _ = fs::remove_dir_all(&root);

    assert_eq!(merged["totals"]["projects"], 1, "NFC and NFD Café folders must merge into 1 project across Mac and Linux: {:?}", merged["projects"]);
    assert_eq!(merged["shipping"]["filesEdited"], 1, "NFC and NFD Café.md must merge into 1 file across Mac and Linux");
}

/// Council3 #5: `runtime:` isolated workspaces must emit `foldedKey` when uppercase/non-NFC so
/// cross-OS merges fold `runtime:` projects too.
#[test]
fn council3_5_runtime_project_emits_folded_key() {
    let root = non_temp_work_base("c3-5-runtime-fold");
    let home = root.join("home");
    let ws = home.join("Work/Cafe\u{0301}/runs/trial-1");
    fs::create_dir_all(&ws).unwrap();
    let file = ws.join("Note.md");
    write_file(&file, "hi\n");

    let sid = "c3050001-1111-4111-8111-111111111111";
    write_file(
        &home.join(format!(".claude/projects/ws/{sid}.jsonl")),
        &claude_session_lines(sid, ws.to_str().unwrap(), 10, "runtime edit", file.to_str().unwrap(), "true"),
    );

    let exp_f = root.join("exp.json");
    assert!(run_wrapped(&home, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_f.to_str().unwrap()]).status.success());
    let doc: Value = serde_json::from_slice(&fs::read(&exp_f).unwrap()).unwrap();
    let _ = fs::remove_dir_all(&root);

    let proj = &doc["sessions"][0]["project"];
    assert!(proj["key"].as_str().unwrap().starts_with("runtime:"), "expected runtime: key, got {proj}");
    assert!(proj["foldedKey"].as_str().is_some_and(|k| k.starts_with("runtime:")), "runtime: project with uppercase/NFD must emit foldedKey, got {proj}");
}

/// Council3 #8: `wrapped bounds` must reject flags it does not use (`--out`, `--import`, `--from-ms`, `--salt`).
#[test]
fn council3_8_bounds_rejects_unused_flags() {
    let root = scratch("c3-8-bounds-flags");
    fs::create_dir_all(&root).unwrap();
    for args in [
        &["bounds", "--from", "2026-01-01", "--to", "2026-01-01", "--out", "/tmp/nope.json"][..],
        &["bounds", "--from", "2026-01-01", "--to", "2026-01-01", "--import", "/etc/hosts"][..],
        &["bounds", "--from", "2026-01-01", "--to", "2026-01-01", "--from-ms", "1", "--to-ms", "2"][..],
        &["bounds", "--from", "2026-01-01", "--to", "2026-01-01", "--salt", TEST_SALT][..],
    ] {
        let out = run_wrapped(&root, args);
        assert_eq!(out.status.code(), Some(2), "bounds must reject {args:?} with exit 2, got {:?} stdout={} stderr={}", out.status.code(), String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    }
    let _ = fs::remove_dir_all(&root);
}

/// Dotted sibling folders (e.g. `~/code/lantern.worktrees/feat-1` beside git checkout `~/code/lantern`)
/// must merge into `lantern` identically in direct scan, round trip, and cross-machine merge.
#[test]
fn council3_2b_dotted_worktree_sibling_alias_matches_direct_scan() {
    let root = non_temp_work_base("c3-2b-dotted-alias");
    let home = root.join("home");
    let repo = home.join("code/lantern");
    fs::create_dir_all(repo.join(".git")).unwrap();
    write_file(
        &repo.join(".git/config"),
        "[remote \"origin\"]\n\turl = git@github.com:acme/lantern.git\n",
    );
    let file_a = repo.join("src/a.rs");
    write_file(&file_a, "fn a() {}\n");

    // Deleted dotted worktree sibling (not on disk, so `raw_refs` sees dir:~/code/lantern.worktrees with alias dir:~/code/lantern)
    let wt_deleted = home.join("code/lantern.worktrees/feat-1");
    let wt_file = wt_deleted.join("src/a.rs");

    let s1 = "c32b0001-1111-4111-8111-111111111111";
    let s2 = "c32b0002-2222-4222-8222-222222222222";
    write_file(
        &home.join(format!(".claude/projects/lantern/{s1}.jsonl")),
        &claude_session_lines(s1, repo.to_str().unwrap(), 10, "main edit", file_a.to_str().unwrap(), "true"),
    );
    write_file(
        &home.join(format!(".claude/projects/lantern-wt/{s2}.jsonl")),
        &claude_session_lines(s2, wt_deleted.to_str().unwrap(), 11, "deleted dotted wt edit", wt_file.to_str().unwrap(), "true"),
    );

    let direct_f = root.join("direct.json");
    let exp_f = root.join("exp.json");
    let rt_f = root.join("rt.json");
    assert!(run_wrapped(&home, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", direct_f.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_f.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home, &["scan", "--only-imports", "--import", exp_f.to_str().unwrap(), "--salt", TEST_SALT, "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", rt_f.to_str().unwrap()]).status.success());

    let mut direct: Value = serde_json::from_slice(&fs::read(&direct_f).unwrap()).unwrap();
    let mut rt: Value = serde_json::from_slice(&fs::read(&rt_f).unwrap()).unwrap();
    strip_volatile(&mut direct);
    strip_volatile(&mut rt);
    let _ = fs::remove_dir_all(&root);

    assert_eq!(direct["totals"]["projects"], 1, "direct scan must merge dotted worktree sibling into git repo");
    assert_eq!(direct["projects"][0]["sessions"], 2);
    assert_eq!(rt, direct, "round trip must match direct scan on dotted sibling alias folders");
}

/// 0.2.1 speed: `--exact-window` export omits clipping-only metadata (`responseUpdates`, `fileEdits`,
/// `stackTs`, `spawnTs`, `commitTs`, `prTs`, `testTs`, `msgs[].first`), preserves strict privacy &
/// schema validation, and merges to the exact same recap as a full export for the same window.
#[test]
fn exact_window_export_omits_clip_meta_and_merges_identically_to_full_export() {
    let root = scratch("exact-window-export");
    let home_a = root.join("home_a");
    let home_b = root.join("home_b");
    fs::create_dir_all(&home_a).unwrap();
    fs::create_dir_all(&home_b).unwrap();

    // Shared session on both A and B (verifies contentHash & cross-machine dedup stay identical).
    let shared = claude_session_lines(
        "e0010001-1111-4111-8111-111111111111",
        "/work/lantern",
        10,
        "CANARY_SHARED_PROMPT check build",
        "/work/lantern/src/main.rs",
        "cargo test",
    );
    write_file(&home_a.join(".claude/projects/lantern/shared.jsonl"), &shared);
    write_file(&home_b.join(".claude/projects/lantern/shared.jsonl"), &shared);

    // Rich remote-only session on B with multiple prompts, streaming response updates across timestamps,
    // file edits, spawn tool call, git commit, PR, and test run.
    let sid_b = "e0010002-1111-4111-8111-222222222222";
    let rich_b = format!(
        concat!(
            r#"{{"type":"user","timestamp":"2026-03-03T09:00:00.000Z","cwd":"/work/harbor","sessionId":"{sid}","uuid":"u1","message":{{"role":"user","content":"CANARY_PROMPT_1 first prompt with several words"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-03-03T09:01:00.000Z","cwd":"/work/harbor","sessionId":"{sid}","uuid":"a1a","message":{{"id":"msg-stream-1","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"CANARY_REPLY_PART1"}}],"usage":{{"input_tokens":100,"output_tokens":20,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-03-03T09:02:00.000Z","cwd":"/work/harbor","sessionId":"{sid}","uuid":"a1b","message":{{"id":"msg-stream-1","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"tool_use","id":"tu-ed","name":"Edit","input":{{"file_path":"/work/harbor/src/lib.rs","old_string":"a","new_string":"b"}}}},{{"type":"tool_use","id":"tu-sp","name":"Task","input":{{"prompt":"CANARY_SUB_PROMPT"}}}}],"usage":{{"input_tokens":100,"output_tokens":95,"cache_read_input_tokens":40,"cache_creation_input_tokens":10}}}}}}"#, "\n",
            r#"{{"type":"user","timestamp":"2026-03-03T09:04:00.000Z","cwd":"/work/harbor","sessionId":"{sid}","uuid":"tr1","message":{{"role":"user","content":[{{"type":"tool_result","tool_use_id":"tu-ed","content":"ok"}},{{"type":"tool_result","tool_use_id":"tu-sp","content":"ok"}}]}}}}"#, "\n",
            r#"{{"type":"user","timestamp":"2026-03-03T09:06:00.000Z","cwd":"/work/harbor","sessionId":"{sid}","uuid":"u2","message":{{"role":"user","content":"CANARY_PROMPT_2 run tests commit and open pr"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-03-03T09:07:00.000Z","cwd":"/work/harbor","sessionId":"{sid}","uuid":"a2","message":{{"id":"msg-2","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"tool_use","id":"tu-sh","name":"Bash","input":{{"command":"cargo test && git commit -m ok && gh pr create --fill"}}}}],"usage":{{"input_tokens":220,"output_tokens":60,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}}}}"#, "\n",
            r#"{{"type":"user","timestamp":"2026-03-03T09:09:00.000Z","cwd":"/work/harbor","sessionId":"{sid}","uuid":"tr2","message":{{"role":"user","content":[{{"type":"tool_result","tool_use_id":"tu-sh","content":"https://github.com/example/harbor/pull/1"}}]}}}}"#, "\n",
        ),
        sid = sid_b,
    );
    write_file(&home_b.join(".claude/projects/harbor/rich.jsonl"), &rich_b);

    let bounds_out = run_wrapped(&home_a, &["bounds", "--from", "2026-03-01", "--to", "2026-03-07"]);
    assert!(bounds_out.status.success());
    let bounds: Value = serde_json::from_slice(&bounds_out.stdout).unwrap();
    let from_ms = bounds["fromMs"].as_i64().unwrap().to_string();
    let to_ms = bounds["toMs"].as_i64().unwrap().to_string();

    let exp_full = root.join("exp_full.json");
    let exp_exact = root.join("exp_exact.json");
    assert!(run_wrapped(&home_b, &[
        "export", "--from", "2026-03-01", "--to", "2026-03-07",
        "--from-ms", &from_ms, "--to-ms", &to_ms,
        "--salt", TEST_SALT, "--quiet", "--out", exp_full.to_str().unwrap(),
    ]).status.success());
    assert!(run_wrapped(&home_b, &[
        "export", "--from", "2026-03-01", "--to", "2026-03-07",
        "--from-ms", &from_ms, "--to-ms", &to_ms, "--exact-window",
        "--salt", TEST_SALT, "--quiet", "--out", exp_exact.to_str().unwrap(),
    ]).status.success());

    let raw_full = fs::read_to_string(&exp_full).unwrap();
    let raw_exact = fs::read_to_string(&exp_exact).unwrap();
    assert!(raw_exact.len() < raw_full.len(), "exact-window export ({}) must be smaller than full export ({})", raw_exact.len(), raw_full.len());

    // Privacy contract holds identically: zero canaries or raw paths.
    for forbidden in ["CANARY_PROMPT_1", "CANARY_PROMPT_2", "CANARY_REPLY_PART1", "CANARY_SUB_PROMPT", "/work/harbor", "/work/lantern"] {
        assert!(!raw_exact.contains(forbidden), "exact-window export must not contain {forbidden}");
    }

    // Strict validation passes on exact-window export.
    assert!(run_wrapped(&home_a, &["validate-export", exp_exact.to_str().unwrap(), "--salt", TEST_SALT]).status.success());

    let full_doc: Value = serde_json::from_str(&raw_full).unwrap();
    let exact_doc: Value = serde_json::from_str(&raw_exact).unwrap();
    assert!(full_doc.get("exactWindow").is_none(), "full export must omit exactWindow marker");
    assert_eq!(
        exact_doc["exactWindow"],
        serde_json::json!({
            "fromMs": bounds["fromMs"].as_i64().unwrap(),
            "toMs": bounds["toMs"].as_i64().unwrap(),
        }),
        "exact-window export must record exactWindow: {{fromMs, toMs}}",
    );
    fn find_rich<'a>(doc: &'a Value, sid: &str) -> &'a Value {
        doc["sessions"].as_array().unwrap().iter().find(|s| s["id"] == sid).unwrap()
    }
    let full_s = find_rich(&full_doc, sid_b);
    let exact_s = find_rich(&exact_doc, sid_b);

    // Full export keeps clipping metadata; exact-window export omits all of it.
    assert!(!full_s["responseUpdates"].as_array().unwrap().is_empty(), "full export must record responseUpdates");
    assert!(!full_s["fileEdits"].as_array().unwrap().is_empty(), "full export must record fileEdits");
    assert!(!full_s["stackTs"].as_array().unwrap().is_empty(), "full export must record stackTs");
    assert!(!full_s["spawnTs"].as_array().unwrap().is_empty(), "full export must record spawnTs");
    assert!(!full_s["commitTs"].as_array().unwrap().is_empty(), "full export must record commitTs");
    assert!(!full_s["testTs"].as_array().unwrap().is_empty(), "full export must record testTs");
    assert!(full_s["msgs"][0].get("first").is_some(), "full export must record msgs[].first");

    for omitted in ["responseUpdates", "fileEdits", "fileEditsFolded", "stackTs", "spawnTs", "commitTs", "prTs", "testTs"] {
        assert!(exact_s.get(omitted).is_none(), "exact-window export must omit {omitted}");
    }
    for m in exact_s["msgs"].as_array().unwrap() {
        assert!(m.get("first").is_none(), "exact-window export must omit msgs[].first");
    }
    assert_eq!(exact_s["contentHash"], full_s["contentHash"], "contentHash must match between full and exact-window exports");

    // Merging local A + full export B vs local A + exact-window export B must yield the exact same recap.
    let recap_full_f = root.join("recap_full.json");
    let recap_exact_f = root.join("recap_exact.json");
    assert!(run_wrapped(&home_a, &[
        "scan", "--from", "2026-03-01", "--to", "2026-03-07",
        "--import", exp_full.to_str().unwrap(), "--salt", TEST_SALT,
        "--quiet", "--out", recap_full_f.to_str().unwrap(),
    ]).status.success());
    assert!(run_wrapped(&home_a, &[
        "scan", "--from", "2026-03-01", "--to", "2026-03-07",
        "--import", exp_exact.to_str().unwrap(), "--salt", TEST_SALT,
        "--quiet", "--out", recap_exact_f.to_str().unwrap(),
    ]).status.success());

    let mut recap_full: Value = serde_json::from_slice(&fs::read(&recap_full_f).unwrap()).unwrap();
    let mut recap_exact: Value = serde_json::from_slice(&fs::read(&recap_exact_f).unwrap()).unwrap();
    assert_eq!(recap_exact["engine"]["machines"], 2);
    strip_volatile(&mut recap_full);
    strip_volatile(&mut recap_exact);
    // Refusal checks: --exact-window requires --from-ms/--to-ms, and importing an exact-window export
    // into a different scan window must be refused (exit 2 for --import, import-skipped for --imports-stdin)
    // instead of clipping silently.
    let no_ms = run_wrapped(&home_b, &[
        "export", "--from", "2026-03-01", "--to", "2026-03-07", "--exact-window",
        "--salt", TEST_SALT, "--quiet", "--out", root.join("bad_exact.json").to_str().unwrap(),
    ]);
    assert_eq!(no_ms.status.code(), Some(2), "--exact-window without --from-ms/--to-ms must exit 2");
    assert!(String::from_utf8_lossy(&no_ms.stderr).contains("--from-ms"), "{}", String::from_utf8_lossy(&no_ms.stderr));

    let narrow_manual = run_wrapped(&home_a, &[
        "scan", "--from", "2026-03-04", "--to", "2026-03-07",
        "--import", exp_exact.to_str().unwrap(), "--salt", TEST_SALT,
        "--quiet", "--out", root.join("narrow_manual.json").to_str().unwrap(),
    ]);
    assert_eq!(narrow_manual.status.code(), Some(2), "narrower --import of exact-window export must exit 2");
    assert!(
        String::from_utf8_lossy(&narrow_manual.stderr).contains("--exact-window"),
        "error must explain exact-window refusal: {}",
        String::from_utf8_lossy(&narrow_manual.stderr)
    );

    {
        use std::io::Write;
        use std::process::Stdio;
        let narrow_stdin_f = root.join("narrow_stdin.json");
        let mut child = Command::new(bin())
            .env("HOME", &home_a)
            .env("USERPROFILE", &home_a)
            .env("XDG_CONFIG_HOME", home_a.join(".config"))
            .env("XDG_DATA_HOME", home_a.join(".local/share"))
            .env("TZ", "UTC")
            .env_remove("CLAUDE_CONFIG_DIR")
            .env_remove("CODEX_HOME")
            .env_remove("T3CODE_HOME")
            .env_remove("PI_CODING_AGENT_DIR")
            .env_remove("PI_CODING_AGENT_SESSION_DIR")
            .env_remove("WYWO_TEST_HOME")
            .args([
                "scan", "--from", "2026-03-04", "--to", "2026-03-07",
                "--imports-stdin", "--salt", TEST_SALT,
                "--quiet", "--out", narrow_stdin_f.to_str().unwrap(),
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        writeln!(
            child.stdin.as_mut().unwrap(),
            "{}",
            serde_json::json!({"seq": 0, "path": exp_exact.to_str().unwrap()})
        )
        .unwrap();
        drop(child.stdin.take());
        let out = child.wait_with_output().unwrap();
        assert!(out.status.success(), "stdin scan must succeed while skipping mismatched exact-window import: {}", String::from_utf8_lossy(&out.stderr));
        let stderr = String::from_utf8_lossy(&out.stderr);
        assert!(stderr.contains("import-skipped:") && stderr.contains("--exact-window"), "expected import-skipped exact-window reason, got: {stderr}");
        let narrow_recap: Value = serde_json::from_slice(&fs::read(&narrow_stdin_f).unwrap()).unwrap();
        assert!(narrow_recap["engine"].get("machines").is_none(), "skipped exact-window import must not merge as a 2nd machine");
    }

    let _ = fs::remove_dir_all(&root);

    assert_eq!(recap_exact, recap_full, "exact-window host export must merge to the exact same recap as full export");
}

/// 0.2.1 speed: `wrapped scan --imports-stdin` merges identically to `--import`, respects `seq` order
/// regardless of arrival order, skips bad imports resiliently with structured `import-skipped:` lines,
/// and falls back cleanly to local-only when every stdin import is invalid or none arrive.
#[test]
fn imports_stdin_merges_identically_and_skips_bad_imports_resiliently() {
    use std::io::Write;
    use std::process::Stdio;

    let root = scratch("imports-stdin");
    let home_a = root.join("home_a");
    let home_b = root.join("home_b");
    let home_c = root.join("home_c");
    for d in [&home_a, &home_b, &home_c] {
        fs::create_dir_all(d).unwrap();
    }

    write_file(
        &home_a.join(".claude/projects/alpha/a1.jsonl"),
        &claude_session_lines("f0010001-1111-4111-8111-111111111111", "/work/alpha", 9, "local task", "/work/alpha/a.rs", "cargo test"),
    );
    write_file(
        &home_b.join(".claude/projects/beta/b1.jsonl"),
        &claude_session_lines("f0010002-1111-4111-8111-222222222222", "/work/beta", 10, "remote b task", "/work/beta/b.rs", "cargo test"),
    );
    write_file(
        &home_c.join(".codex/sessions/2026/03/02/c1.jsonl"),
        &codex_session_lines("f0010003-1111-4111-8111-333333333333", "/work/lantern", 2, 10, 5, "remote c task", "src/c.rs"),
    );

    let exp_b = root.join("exp_b.json");
    let exp_c = root.join("exp_c.json");
    let exp_wrong_salt = root.join("exp_wrong_salt.json");
    let exp_bad_schema = root.join("exp_bad_schema.json");
    let exp_bad_model = root.join("exp_bad_model.json");
    let bounds_out = run_wrapped(&home_b, &["bounds", "--from", "2026-03-01", "--to", "2026-03-07"]);
    assert!(bounds_out.status.success());
    let bounds: Value = serde_json::from_slice(&bounds_out.stdout).unwrap();
    let from_ms = bounds["fromMs"].as_i64().unwrap().to_string();
    let to_ms = bounds["toMs"].as_i64().unwrap().to_string();
    assert!(run_wrapped(&home_b, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--from-ms", &from_ms, "--to-ms", &to_ms, "--exact-window", "--salt", TEST_SALT, "--quiet", "--out", exp_b.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home_c, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--from-ms", &from_ms, "--to-ms", &to_ms, "--exact-window", "--salt", TEST_SALT, "--quiet", "--out", exp_c.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home_b, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", "fedcba9876543210fedcba9876543210", "--quiet", "--out", exp_wrong_salt.to_str().unwrap()]).status.success());
    fs::write(&exp_bad_schema, r#"{"schema":99,"sessions":[],"history":[]}"#).unwrap();
    let mut bad_m: Value = serde_json::from_slice(&fs::read(&exp_b).unwrap()).unwrap();
    bad_m["sessions"][0]["models"] = serde_json::json!(["checkpoints/private-adapter"]);
    fs::write(&exp_bad_model, serde_json::to_vec(&bad_m).unwrap()).unwrap();

    // Baseline serial `--import` merge
    let serial_f = root.join("serial.json");
    assert!(run_wrapped(&home_a, &[
        "scan", "--from", "2026-03-01", "--to", "2026-03-07",
        "--import", exp_b.to_str().unwrap(),
        "--import", exp_c.to_str().unwrap(),
        "--salt", TEST_SALT, "--quiet", "--out", serial_f.to_str().unwrap(),
    ]).status.success());

    let run_stdin = |home: &Path, lines: &[String], out_path: &Path| -> Output {
        let mut child = Command::new(bin())
            .env("HOME", home)
            .env("USERPROFILE", home)
            .env("XDG_CONFIG_HOME", home.join(".config"))
            .env("XDG_DATA_HOME", home.join(".local/share"))
            .env("TZ", "UTC")
            .env_remove("CLAUDE_CONFIG_DIR")
            .env_remove("CODEX_HOME")
            .env_remove("T3CODE_HOME")
            .env_remove("PI_CODING_AGENT_DIR")
            .env_remove("PI_CODING_AGENT_SESSION_DIR")
            .env_remove("WYWO_TEST_HOME")
            .args([
                "scan", "--from", "2026-03-01", "--to", "2026-03-07",
                "--imports-stdin", "--salt", TEST_SALT,
                "--quiet", "--out", out_path.to_str().unwrap(),
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        {
            let mut stdin = child.stdin.take().unwrap();
            for l in lines {
                writeln!(stdin, "{l}").unwrap();
            }
        }
        child.wait_with_output().unwrap()
    };

    // 1. Out-of-order valid imports + 3 bad imports -> skips bad with structured stderr, merges valid identically
    let stdin_f = root.join("stdin_merged.json");
    let out = run_stdin(
        &home_a,
        &[
            serde_json::json!({"seq": 1, "path": exp_c.to_str().unwrap()}).to_string(),
            serde_json::json!({"seq": 2, "path": exp_wrong_salt.to_str().unwrap()}).to_string(),
            serde_json::json!({"seq": 3, "path": exp_bad_schema.to_str().unwrap()}).to_string(),
            serde_json::json!({"seq": 4, "path": exp_bad_model.to_str().unwrap()}).to_string(),
            serde_json::json!({"seq": 0, "path": exp_b.to_str().unwrap()}).to_string(),
        ],
        &stdin_f,
    );
    assert!(out.status.success(), "stdin scan must succeed despite bad imports: {}", String::from_utf8_lossy(&out.stderr));
    let stderr = String::from_utf8_lossy(&out.stderr);
    let skipped: Vec<Value> = stderr
        .lines()
        .filter_map(|l| l.strip_prefix("import-skipped: "))
        .map(|j| serde_json::from_str(j).unwrap())
        .collect();
    assert_eq!(skipped.len(), 3, "expected 3 import-skipped lines, got stderr: {stderr}");
    assert!(skipped.iter().any(|s| s["path"] == exp_wrong_salt.to_str().unwrap() && s["reason"].as_str().unwrap().contains("different salt")));
    assert!(skipped.iter().any(|s| s["path"] == exp_bad_schema.to_str().unwrap() && s["reason"].as_str().unwrap().contains("schema version 99")));
    assert!(skipped.iter().any(|s| s["path"] == exp_bad_model.to_str().unwrap() && s["reason"].as_str().unwrap().contains("session.models")));

    let mut serial: Value = serde_json::from_slice(&fs::read(&serial_f).unwrap()).unwrap();
    let mut from_stdin: Value = serde_json::from_slice(&fs::read(&stdin_f).unwrap()).unwrap();
    assert_eq!(from_stdin["engine"]["machines"], 3);
    strip_volatile(&mut serial);
    strip_volatile(&mut from_stdin);
    assert_eq!(from_stdin, serial, "--imports-stdin merge must match serial --import merge");

    // 2. All-bad stdin imports -> local-only recap, no machines field, no machine-id written on fresh config
    let fresh_a = root.join("fresh_a");
    fs::create_dir_all(&fresh_a).unwrap();
    write_file(
        &fresh_a.join(".claude/projects/alpha/a1.jsonl"),
        &claude_session_lines("f0010001-1111-4111-8111-111111111111", "/work/alpha", 9, "local task", "/work/alpha/a.rs", "cargo test"),
    );
    let local_direct_f = root.join("local_direct.json");
    let local_stdin_f = root.join("local_stdin.json");
    assert!(run_wrapped(&fresh_a, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", local_direct_f.to_str().unwrap()]).status.success());
    let out_bad_only = run_stdin(&fresh_a, &[serde_json::json!({"seq": 0, "path": exp_bad_schema.to_str().unwrap()}).to_string()], &local_stdin_f);
    assert!(out_bad_only.status.success());
    assert!(!fresh_a.join(".config/wywo/machine-id").exists(), "all-skipped --imports-stdin must not create machine-id");
    let mut local_direct: Value = serde_json::from_slice(&fs::read(&local_direct_f).unwrap()).unwrap();
    let mut local_stdin: Value = serde_json::from_slice(&fs::read(&local_stdin_f).unwrap()).unwrap();
    assert!(local_stdin["engine"].get("machines").is_none());
    strip_volatile(&mut local_direct);
    strip_volatile(&mut local_stdin);
    let _ = fs::remove_dir_all(&root);
    assert_eq!(local_stdin, local_direct, "all-skipped --imports-stdin must equal plain local scan");
}

#[test]
fn cross_machine_authorship_keeps_delegation_depth_and_human_prompts() {
    let root = scratch("cross-machine-authorship");
    let home_a = root.join("home_a");
    let home_b = root.join("home_b");
    let home_empty = root.join("home_empty");
    for h in [&home_a, &home_b, &home_empty] {
        fs::create_dir_all(h).unwrap();
    }

    let brief_1 = "Audit the widget parser error handling across all entrypoints carefully.";
    let brief_2 = "Verify every parser fallback branch and summarize any edge case.";
    let human_followup = "Please double check the parser output format on empty strings.";
    let cwd = "/Users/test/code/lantern";

    let send_session = |sid: &str, prompt: &str, t_prompt: &str, t_send: &str, sent_text: &str, t_end: &str| {
        format!(
            concat!(
                r#"{{"type":"user","timestamp":"{t_prompt}","cwd":"{cwd}","sessionId":"{sid}","uuid":"u1-{sid}","message":{{"role":"user","content":"{prompt}"}}}}"#, "\n",
                r#"{{"type":"assistant","timestamp":"{t_send}","cwd":"{cwd}","sessionId":"{sid}","uuid":"a1-{sid}","message":{{"id":"msg-{sid}","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"tool_use","id":"tu-{sid}","name":"send_message","input":{{"message":"{sent_text}"}}}}],"usage":{{"input_tokens":100,"output_tokens":50,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}}}}"#, "\n",
                r#"{{"type":"user","timestamp":"{t_end}","cwd":"{cwd}","sessionId":"{sid}","uuid":"tr-{sid}","message":{{"role":"user","content":[{{"type":"tool_result","tool_use_id":"tu-{sid}","content":"sent"}}]}}}}"#, "\n",
            ),
            t_prompt = t_prompt, t_send = t_send, t_end = t_end, cwd = cwd, sid = sid, prompt = prompt, sent_text = sent_text,
        )
    };

    // Machine A: 3-deep chain (root -> mid -> leaf), plus a human session opened 3s after Machine B's tool call
    // with an interruption and a follow-up prompt whose text matches a message sent on Machine B.
    let a_root = send_session(
        "a1000001-1111-4111-8111-111111111111",
        "start audit",
        "2026-03-02T10:00:00.000Z",
        "2026-03-02T10:00:10.000Z",
        brief_1,
        "2026-03-02T10:01:00.000Z",
    );
    let a_mid = send_session(
        "a1000002-1111-4111-8111-111111111111",
        brief_1,
        "2026-03-02T10:00:20.000Z",
        "2026-03-02T10:00:30.000Z",
        brief_2,
        "2026-03-02T10:02:00.000Z",
    );
    let a_leaf = format!(
        concat!(
            r#"{{"type":"user","timestamp":"2026-03-02T10:01:00.000Z","cwd":"{cwd}","sessionId":"a1000003-1111-4111-8111-111111111111","uuid":"u1-leaf","message":{{"role":"user","content":"{brief_2}"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-03-02T10:02:00.000Z","cwd":"{cwd}","sessionId":"a1000003-1111-4111-8111-111111111111","uuid":"a1-leaf","message":{{"id":"msg-leaf","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"done"}}],"usage":{{"input_tokens":100,"output_tokens":50,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}}}}"#, "\n",
        ),
        cwd = cwd, brief_2 = brief_2,
    );
    let a_human = format!(
        concat!(
            r#"{{"type":"user","timestamp":"2026-03-02T11:00:05.000Z","cwd":"{cwd}","sessionId":"a1000004-1111-4111-8111-111111111111","uuid":"u1-hum","message":{{"role":"user","content":"fix the lint warning"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-03-02T11:00:30.000Z","cwd":"{cwd}","sessionId":"a1000004-1111-4111-8111-111111111111","uuid":"a1-hum","message":{{"id":"msg-hum1","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"working"}}],"usage":{{"input_tokens":100,"output_tokens":50,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}}}}"#, "\n",
            r#"{{"type":"user","timestamp":"2026-03-02T11:01:00.000Z","cwd":"{cwd}","sessionId":"a1000004-1111-4111-8111-111111111111","uuid":"u2-hum","message":{{"role":"user","content":"[Request interrupted by user]"}}}}"#, "\n",
            r#"{{"type":"user","timestamp":"2026-03-02T11:01:05.000Z","cwd":"{cwd}","sessionId":"a1000004-1111-4111-8111-111111111111","uuid":"u3-hum","message":{{"role":"user","content":"{human_followup}"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-03-02T11:02:00.000Z","cwd":"{cwd}","sessionId":"a1000004-1111-4111-8111-111111111111","uuid":"a2-hum","message":{{"id":"msg-hum2","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"fixed"}}],"usage":{{"input_tokens":100,"output_tokens":50,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}}}}"#, "\n",
        ),
        cwd = cwd, human_followup = human_followup,
    );

    // Machine B: sends brief_2 AFTER a_mid (10:00:45 vs 10:00:30) so a cross-machine lookup would reparent a_leaf
    // onto Machine B's root and drop depth from 3 to 2; also calls send_message 3s before a_human (11:00:02)
    // and sends human_followup text.
    let b_reparent = send_session(
        "b2000001-2222-4222-8222-222222222222",
        "unrelated task on b",
        "2026-03-02T10:00:00.000Z",
        "2026-03-02T10:00:45.000Z",
        brief_2,
        "2026-03-02T10:02:00.000Z",
    );
    let b_caller = send_session(
        "b2000002-2222-4222-8222-222222222222",
        "run check on b",
        "2026-03-02T11:00:00.000Z",
        "2026-03-02T11:00:02.000Z",
        human_followup,
        "2026-03-02T11:01:00.000Z",
    );

    write_file(&home_a.join(".claude/projects/lantern/a1000001-1111-4111-8111-111111111111.jsonl"), &a_root);
    write_file(&home_a.join(".claude/projects/lantern/a1000002-1111-4111-8111-111111111111.jsonl"), &a_mid);
    write_file(&home_a.join(".claude/projects/lantern/a1000003-1111-4111-8111-111111111111.jsonl"), &a_leaf);
    write_file(&home_a.join(".claude/projects/lantern/a1000004-1111-4111-8111-111111111111.jsonl"), &a_human);
    write_file(&home_b.join(".claude/projects/lantern/b2000001-2222-4222-8222-222222222222.jsonl"), &b_reparent);
    write_file(&home_b.join(".claude/projects/lantern/b2000002-2222-4222-8222-222222222222.jsonl"), &b_caller);

    let a_out = root.join("a.json");
    let b_out = root.join("b.json");
    let exp_a = root.join("exp_a.json");
    let exp_b = root.join("exp_b.json");
    let merged_local = root.join("merged_local.json");
    let merged_imports = root.join("merged_imports.json");

    assert!(run_wrapped(&home_a, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", a_out.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home_b, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--quiet", "--out", b_out.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home_a, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_a.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home_b, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--quiet", "--out", exp_b.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home_a, &["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--salt", TEST_SALT, "--import", exp_b.to_str().unwrap(), "--quiet", "--out", merged_local.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home_empty, &["scan", "--only-imports", "--from", "2026-03-01", "--to", "2026-03-07", "--import", exp_a.to_str().unwrap(), "--import", exp_b.to_str().unwrap(), "--quiet", "--out", merged_imports.to_str().unwrap()]).status.success());

    let a: Value = serde_json::from_slice(&fs::read(&a_out).unwrap()).unwrap();
    let b: Value = serde_json::from_slice(&fs::read(&b_out).unwrap()).unwrap();
    let ml: Value = serde_json::from_slice(&fs::read(&merged_local).unwrap()).unwrap();
    let mi: Value = serde_json::from_slice(&fs::read(&merged_imports).unwrap()).unwrap();
    let _ = fs::remove_dir_all(&root);

    assert_eq!(a["fleet"]["deepestDelegation"], 3, "Machine A alone has a 3-deep chain");
    assert_eq!(b["fleet"]["deepestDelegation"], 1, "Machine B alone has depth 1");
    assert_eq!(a["totals"]["prompts"], 3, "Machine A: start audit + fix lint + human_followup");
    assert_eq!(a["trust"]["interruptions"]["count"], 1, "Machine A: 1 human interruption");
    assert_eq!(b["totals"]["prompts"], 2, "Machine B: 2 human prompts");

    for (label, m) in [("local+import", &ml), ("only-imports", &mi)] {
        assert_eq!(m["fleet"]["deepestDelegation"], 3, "{label}: merged depth must not shrink below Machine A's 3");
        assert_eq!(m["totals"]["prompts"], 5, "{label}: cross-machine sends/calls must not steal Machine A's human prompts");
        assert_eq!(m["voices"]["person"], 5, "{label}: person voice count must equal sum of machines");
        assert_eq!(m["trust"]["interruptions"]["count"], 1, "{label}: human interruption must survive merge");
    }
}

#[test]
fn merge_counts_t3_homes_per_machine_and_uses_latest_partial_sessions_from() {
    let root = scratch("t3-homes-and-partial-since");
    let home_a = root.join("home_a");
    let home_b = root.join("home_b");
    let home_c = root.join("home_c");
    for h in [&home_a, &home_b, &home_c] {
        fs::create_dir_all(h).unwrap();
    }

    let make_claude = |sid: &str, date: &str| {
        format!(
            concat!(
                r#"{{"type":"user","timestamp":"{date}T10:00:00.000Z","cwd":"/Users/test/code/lantern","sessionId":"{sid}","uuid":"u1-{sid}","message":{{"role":"user","content":"work on lantern"}}}}"#, "\n",
                r#"{{"type":"assistant","timestamp":"{date}T10:05:00.000Z","cwd":"/Users/test/code/lantern","sessionId":"{sid}","uuid":"a1-{sid}","message":{{"id":"msg-{sid}","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"done"}}],"usage":{{"input_tokens":100,"output_tokens":50,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}}}}"#, "\n",
            ),
            date = date, sid = sid,
        )
    };
    let make_hist = |sid: &str, ts_ms: i64| {
        format!(r#"{{"display":"early prompt","project":"/Users/test/code/lantern","sessionId":"{sid}","timestamp":{ts_ms}}}"#)
    };

    // Machine A: Claude prompts from 2026-01-10, sessions from 2026-07-02 (partial), plus T3 DB.
    write_file(&home_a.join(".claude/history.jsonl"), &format!("{}\n", make_hist("a-old", 1_768_039_200_000))); // 2026-01-10T10:00:00Z
    write_file(&home_a.join(".claude/projects/lantern/a0000001-1111-4111-8111-111111111111.jsonl"), &make_claude("a0000001-1111-4111-8111-111111111111", "2026-07-02"));
    create_t3_db(
        &home_a.join(".t3/userdata/statev2.sqlite"),
        r#"
        insert into orchestration_v2_projection_threads values ('ta', '2026-07-02T10:00:00Z', null, '{"createdBy":"user"}');
        insert into orchestration_v2_projection_provider_threads values ('pa', 'ta', 'claudeAgent', 'claudeAgent', '{"nativeThreadRef":{"nativeId":"a0000001-1111-4111-8111-111111111111"},"createdAt":"2026-07-02T10:00:00Z"}');
        insert into orchestration_v2_projection_runs values ('ra', 'ta', 'claudeAgent', 'pa', '{}');
        insert into orchestration_v2_projection_messages values ('ma', 'ta', 'ra', 'user', '2026-07-02T10:00:00Z', '{"createdBy":"user","text":"work on lantern"}');
        "#,
    );

    // Machine B: Claude prompts from 2026-02-15, sessions from 2026-08-28 (partial), plus its own T3 DB.
    write_file(&home_b.join(".claude/history.jsonl"), &format!("{}\n", make_hist("b-old", 1_771_149_600_000))); // 2026-02-15T10:00:00Z
    write_file(&home_b.join(".claude/projects/lantern/b0000001-2222-4222-8222-222222222222.jsonl"), &make_claude("b0000001-2222-4222-8222-222222222222", "2026-08-28"));
    create_t3_db(
        &home_b.join(".t3/userdata/statev2.sqlite"),
        r#"
        insert into orchestration_v2_projection_threads values ('tb', '2026-08-28T10:00:00Z', null, '{"createdBy":"user"}');
        insert into orchestration_v2_projection_provider_threads values ('pb', 'tb', 'claudeAgent', 'claudeAgent', '{"nativeThreadRef":{"nativeId":"b0000001-2222-4222-8222-222222222222"},"createdAt":"2026-08-28T10:00:00Z"}');
        insert into orchestration_v2_projection_runs values ('rb', 'tb', 'claudeAgent', 'pb', '{}');
        insert into orchestration_v2_projection_messages values ('mb', 'tb', 'rb', 'user', '2026-08-28T10:00:00Z', '{"createdBy":"user","text":"work on lantern"}');
        "#,
    );

    // Machine C: Claude started on 2026-09-15 with NO missing records (non-partial), no T3 DB.
    write_file(&home_c.join(".claude/projects/lantern/c0000001-3333-4333-8333-333333333333.jsonl"), &make_claude("c0000001-3333-4333-8333-333333333333", "2026-09-15"));

    let exp_b = root.join("exp_b.json");
    let exp_c = root.join("exp_c.json");
    let merged_f = root.join("merged.json");
    assert!(run_wrapped(&home_b, &["export", "--from", "2026-01-01", "--to", "2026-12-31", "--salt", TEST_SALT, "--quiet", "--out", exp_b.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home_c, &["export", "--from", "2026-01-01", "--to", "2026-12-31", "--salt", TEST_SALT, "--quiet", "--out", exp_c.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home_a, &["scan", "--from", "2026-01-01", "--to", "2026-12-31", "--salt", TEST_SALT, "--import", exp_b.to_str().unwrap(), "--import", exp_c.to_str().unwrap(), "--quiet", "--out", merged_f.to_str().unwrap()]).status.success());

    let merged: Value = serde_json::from_slice(&fs::read(&merged_f).unwrap()).unwrap();
    let _ = fs::remove_dir_all(&root);

    assert_eq!(merged["engine"]["machines"], 3);
    assert_eq!(merged["engine"]["homesFound"], 5, "3 Claude homes + 2 T3 homes");
    let src = |id: &str| merged["sources"].as_array().unwrap().iter().find(|s| s["id"] == id).unwrap();
    assert_eq!(src("t3")["homes"], 2, "each machine with T3 counts as one T3 home");
    assert_eq!(src("claude-code")["promptsFrom"], "2026-01-10");
    assert_eq!(src("claude-code")["sessionsFrom"], "2026-08-28", "latest partial machine's start wins; non-partial Machine C does not push it to 2026-09-15");
    assert_eq!(src("claude-code")["agentWorkFrom"], "2026-08-28");
    assert_eq!(merged["coverage"]["partial"], true);
}

#[test]
fn imports_stdin_scopes_authorship_per_machine_regardless_of_arrival_order() {
    use std::io::Write;
    use std::process::Stdio;

    let root = scratch("imports-stdin-authorship-order");
    let home_a = root.join("home_a");
    let home_b = root.join("home_b");
    let home_empty = root.join("home_empty");
    for h in [&home_a, &home_b, &home_empty] {
        fs::create_dir_all(h).unwrap();
    }

    let brief_1 = "Audit the widget parser error handling across all entrypoints carefully.";
    let brief_2 = "Verify every parser fallback branch and summarize any edge case.";
    let human_followup = "Please double check the parser output format on empty strings.";
    let cwd = "/Users/test/code/lantern";

    let send_session = |sid: &str, prompt: &str, t_prompt: &str, t_send: &str, sent_text: &str, t_end: &str| {
        format!(
            concat!(
                r#"{{"type":"user","timestamp":"{t_prompt}","cwd":"{cwd}","sessionId":"{sid}","uuid":"u1-{sid}","message":{{"role":"user","content":"{prompt}"}}}}"#, "\n",
                r#"{{"type":"assistant","timestamp":"{t_send}","cwd":"{cwd}","sessionId":"{sid}","uuid":"a1-{sid}","message":{{"id":"msg-{sid}","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"tool_use","id":"tu-{sid}","name":"send_message","input":{{"message":"{sent_text}"}}}}],"usage":{{"input_tokens":100,"output_tokens":50,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}}}}"#, "\n",
                r#"{{"type":"user","timestamp":"{t_end}","cwd":"{cwd}","sessionId":"{sid}","uuid":"tr-{sid}","message":{{"role":"user","content":[{{"type":"tool_result","tool_use_id":"tu-{sid}","content":"sent"}}]}}}}"#, "\n",
            ),
            t_prompt = t_prompt, t_send = t_send, t_end = t_end, cwd = cwd, sid = sid, prompt = prompt, sent_text = sent_text,
        )
    };

    write_file(&home_a.join(".claude/projects/lantern/a1.jsonl"), &send_session("a3000001-1111-4111-8111-111111111111", "start audit", "2026-03-02T10:00:00.000Z", "2026-03-02T10:00:10.000Z", brief_1, "2026-03-02T10:01:00.000Z"));
    write_file(&home_a.join(".claude/projects/lantern/a2.jsonl"), &send_session("a3000002-1111-4111-8111-111111111111", brief_1, "2026-03-02T10:00:20.000Z", "2026-03-02T10:00:30.000Z", brief_2, "2026-03-02T10:02:00.000Z"));
    write_file(
        &home_a.join(".claude/projects/lantern/a3.jsonl"),
        &format!(
            concat!(
                r#"{{"type":"user","timestamp":"2026-03-02T10:01:00.000Z","cwd":"{cwd}","sessionId":"a3000003-1111-4111-8111-111111111111","uuid":"u1-leaf","message":{{"role":"user","content":"{brief_2}"}}}}"#, "\n",
                r#"{{"type":"assistant","timestamp":"2026-03-02T10:02:00.000Z","cwd":"{cwd}","sessionId":"a3000003-1111-4111-8111-111111111111","uuid":"a1-leaf","message":{{"id":"msg-leaf","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"done"}}],"usage":{{"input_tokens":100,"output_tokens":50,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}}}}"#, "\n",
            ),
            cwd = cwd, brief_2 = brief_2,
        ),
    );
    write_file(
        &home_a.join(".claude/projects/lantern/a4.jsonl"),
        &format!(
            concat!(
                r#"{{"type":"user","timestamp":"2026-03-02T11:00:05.000Z","cwd":"{cwd}","sessionId":"a3000004-1111-4111-8111-111111111111","uuid":"u1-hum","message":{{"role":"user","content":"fix the lint warning"}}}}"#, "\n",
                r#"{{"type":"assistant","timestamp":"2026-03-02T11:00:30.000Z","cwd":"{cwd}","sessionId":"a3000004-1111-4111-8111-111111111111","uuid":"a1-hum","message":{{"id":"msg-hum1","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"working"}}],"usage":{{"input_tokens":100,"output_tokens":50,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}}}}"#, "\n",
                r#"{{"type":"user","timestamp":"2026-03-02T11:01:05.000Z","cwd":"{cwd}","sessionId":"a3000004-1111-4111-8111-111111111111","uuid":"u3-hum","message":{{"role":"user","content":"{human_followup}"}}}}"#, "\n",
                r#"{{"type":"assistant","timestamp":"2026-03-02T11:02:00.000Z","cwd":"{cwd}","sessionId":"a3000004-1111-4111-8111-111111111111","uuid":"a2-hum","message":{{"id":"msg-hum2","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"fixed"}}],"usage":{{"input_tokens":100,"output_tokens":50,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}}}}"#, "\n",
            ),
            cwd = cwd, human_followup = human_followup,
        ),
    );
    write_file(&home_b.join(".claude/projects/lantern/b1.jsonl"), &send_session("b4000001-2222-4222-8222-222222222222", "unrelated task on b", "2026-03-02T10:00:00.000Z", "2026-03-02T10:00:45.000Z", brief_2, "2026-03-02T10:02:00.000Z"));
    write_file(&home_b.join(".claude/projects/lantern/b2.jsonl"), &send_session("b4000002-2222-4222-8222-222222222222", "run check on b", "2026-03-02T11:00:00.000Z", "2026-03-02T11:00:02.000Z", human_followup, "2026-03-02T11:01:00.000Z"));

    let exp_a = root.join("exp_a.json");
    let exp_b = root.join("exp_b.json");
    let bounds_out = run_wrapped(&home_a, &["bounds", "--from", "2026-03-01", "--to", "2026-03-07"]);
    assert!(bounds_out.status.success());
    let bounds: Value = serde_json::from_slice(&bounds_out.stdout).unwrap();
    let from_ms = bounds["fromMs"].as_i64().unwrap().to_string();
    let to_ms = bounds["toMs"].as_i64().unwrap().to_string();
    assert!(run_wrapped(&home_a, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--from-ms", &from_ms, "--to-ms", &to_ms, "--exact-window", "--salt", TEST_SALT, "--quiet", "--out", exp_a.to_str().unwrap()]).status.success());
    assert!(run_wrapped(&home_b, &["export", "--from", "2026-03-01", "--to", "2026-03-07", "--from-ms", &from_ms, "--to-ms", &to_ms, "--exact-window", "--salt", TEST_SALT, "--quiet", "--out", exp_b.to_str().unwrap()]).status.success());

    let run_stdin = |home: &Path, extra: &[&str], lines: &[String], out_path: &Path| -> Value {
        let mut child = Command::new(bin())
            .env("HOME", home)
            .env("USERPROFILE", home)
            .env("XDG_CONFIG_HOME", home.join(".config"))
            .env("XDG_DATA_HOME", home.join(".local/share"))
            .env("TZ", "UTC")
            .env_remove("CLAUDE_CONFIG_DIR")
            .env_remove("CODEX_HOME")
            .env_remove("T3CODE_HOME")
            .env_remove("PI_CODING_AGENT_DIR")
            .env_remove("PI_CODING_AGENT_SESSION_DIR")
            .env_remove("WYWO_TEST_HOME")
            .args(["scan", "--from", "2026-03-01", "--to", "2026-03-07", "--imports-stdin", "--salt", TEST_SALT, "--quiet", "--out", out_path.to_str().unwrap()])
            .args(extra)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        {
            let mut stdin = child.stdin.take().unwrap();
            for l in lines {
                writeln!(stdin, "{l}").unwrap();
            }
        }
        let out = child.wait_with_output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        serde_json::from_slice(&fs::read(out_path).unwrap()).unwrap()
    };

    let mut local_plus_b = run_stdin(&home_a, &[], &[serde_json::json!({"seq": 0, "path": exp_b.to_str().unwrap()}).to_string()], &root.join("local_plus_b.json"));
    let mut order_ab = run_stdin(
        &home_empty,
        &["--only-imports"],
        &[
            serde_json::json!({"seq": 0, "path": exp_a.to_str().unwrap()}).to_string(),
            serde_json::json!({"seq": 1, "path": exp_b.to_str().unwrap()}).to_string(),
        ],
        &root.join("order_ab.json"),
    );
    let mut order_ba = run_stdin(
        &home_empty,
        &["--only-imports"],
        &[
            serde_json::json!({"seq": 1, "path": exp_b.to_str().unwrap()}).to_string(),
            serde_json::json!({"seq": 0, "path": exp_a.to_str().unwrap()}).to_string(),
        ],
        &root.join("order_ba.json"),
    );
    let mut seq_reversed = run_stdin(
        &home_empty,
        &["--only-imports"],
        &[
            serde_json::json!({"seq": 0, "path": exp_b.to_str().unwrap()}).to_string(),
            serde_json::json!({"seq": 1, "path": exp_a.to_str().unwrap()}).to_string(),
        ],
        &root.join("seq_reversed.json"),
    );
    let _ = fs::remove_dir_all(&root);

    for (label, m) in [("local+stdin-b", &local_plus_b), ("ab", &order_ab), ("ba-arrival", &order_ba), ("ba-seq", &seq_reversed)] {
        assert_eq!(m["fleet"]["deepestDelegation"], 3, "{label}: deepestDelegation must stay 3");
        assert_eq!(m["totals"]["prompts"], 5, "{label}: human prompts must stay 5");
        assert_eq!(m["voices"]["person"], 5, "{label}: person voice count must stay 5");
    }
    strip_volatile(&mut local_plus_b);
    strip_volatile(&mut order_ab);
    strip_volatile(&mut order_ba);
    strip_volatile(&mut seq_reversed);
    assert_eq!(order_ab, order_ba, "arrival order must not change merged recap");
    for field in ["totals", "voices", "trust", "sources", "agentWork"] {
        assert_eq!(order_ab[field], seq_reversed[field], "host seq order must not change {field}");
    }
    assert_eq!(order_ab["fleet"]["deepestDelegation"], seq_reversed["fleet"]["deepestDelegation"]);
    assert_eq!(order_ab["fleet"]["peakParallel"], seq_reversed["fleet"]["peakParallel"]);
}

/// A session present byte-for-byte on two machines is kept once by the merge's dedup. Its children on
/// the machine whose copy was dropped must still find it as their sender (review-021 engine S1).
#[test]
fn deduped_session_keeps_sender_links_on_every_machine_it_was_on() {
    let root = scratch("dedup-sender-machine-set");
    let home_a = root.join("home_a");
    let home_b = root.join("home_b");
    let home_empty = root.join("home_empty");
    for h in [&home_a, &home_b, &home_empty] {
        fs::create_dir_all(h).unwrap();
    }
    let cwd = "/Users/test/code/lantern";
    let brief = "Audit the widget parser error handling across all entrypoints carefully and report every failure.";
    let rid = "d5000001-1111-4111-8111-111111111111";
    let cid = "d5000002-2222-4222-8222-222222222222";
    let root_session = format!(
        concat!(
            r#"{{"type":"user","timestamp":"2026-03-02T10:00:00.000Z","cwd":"{cwd}","sessionId":"{rid}","uuid":"u1-r","message":{{"role":"user","content":"start the audit"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-03-02T10:00:10.000Z","cwd":"{cwd}","sessionId":"{rid}","uuid":"a1-r","message":{{"id":"msg-r","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"tool_use","id":"tu-r","name":"send_message","input":{{"message":"{brief}"}}}}],"usage":{{"input_tokens":100,"output_tokens":50,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}}}}"#, "\n",
            r#"{{"type":"user","timestamp":"2026-03-02T10:01:00.000Z","cwd":"{cwd}","sessionId":"{rid}","uuid":"tr-r","message":{{"role":"user","content":[{{"type":"tool_result","tool_use_id":"tu-r","content":"sent"}}]}}}}"#, "\n",
        ),
        cwd = cwd, rid = rid, brief = brief,
    );
    // The child opens a minute after the send, outside any cross-machine start window.
    let child = format!(
        concat!(
            r#"{{"type":"user","timestamp":"2026-03-02T10:01:10.000Z","cwd":"{cwd}","sessionId":"{cid}","uuid":"u1-c","message":{{"role":"user","content":"{brief}"}}}}"#, "\n",
            r#"{{"type":"assistant","timestamp":"2026-03-02T10:02:00.000Z","cwd":"{cwd}","sessionId":"{cid}","uuid":"a1-c","message":{{"id":"msg-c","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"done"}}],"usage":{{"input_tokens":100,"output_tokens":50,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}}}}"#, "\n",
        ),
        cwd = cwd, cid = cid, brief = brief,
    );
    write_file(&home_a.join(format!(".claude/projects/lantern/{rid}.jsonl")), &root_session);
    write_file(&home_b.join(format!(".claude/projects/lantern/{rid}.jsonl")), &root_session);
    write_file(&home_b.join(format!(".claude/projects/lantern/{cid}.jsonl")), &child);

    let b_out = root.join("b.json");
    let exp_a = root.join("exp_a.json");
    let exp_b = root.join("exp_b.json");
    let merged_local = root.join("merged_local.json");
    let merged_ab = root.join("merged_ab.json");
    let merged_ba = root.join("merged_ba.json");
    let range = ["--from", "2026-03-01", "--to", "2026-03-07"];
    let ok = |home: &Path, extra: &[&str]| {
        let mut args = vec!["scan"];
        args.extend_from_slice(&range);
        args.extend_from_slice(extra);
        let out = run_wrapped(home, &args);
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    };
    ok(&home_b, &["--quiet", "--out", b_out.to_str().unwrap()]);
    for (home, exp) in [(&home_a, &exp_a), (&home_b, &exp_b)] {
        let mut args = vec!["export"];
        args.extend_from_slice(&range);
        args.extend_from_slice(&["--salt", TEST_SALT, "--quiet", "--out", exp.to_str().unwrap()]);
        assert!(run_wrapped(home, &args).status.success());
    }
    ok(&home_a, &["--salt", TEST_SALT, "--import", exp_b.to_str().unwrap(), "--quiet", "--out", merged_local.to_str().unwrap()]);
    ok(&home_empty, &["--only-imports", "--import", exp_a.to_str().unwrap(), "--import", exp_b.to_str().unwrap(), "--quiet", "--out", merged_ab.to_str().unwrap()]);
    ok(&home_empty, &["--only-imports", "--import", exp_b.to_str().unwrap(), "--import", exp_a.to_str().unwrap(), "--quiet", "--out", merged_ba.to_str().unwrap()]);

    let read = |p: &Path| -> Value { serde_json::from_slice(&fs::read(p).unwrap()).unwrap() };
    let b = read(&b_out);
    let merged = [("local A + B", read(&merged_local)), ("A then B", read(&merged_ab)), ("B then A", read(&merged_ba))];
    let _ = fs::remove_dir_all(&root);

    assert_eq!(b["fleet"]["deepestDelegation"], 2, "B alone: root sends the brief that starts the child");
    assert_eq!(b["totals"]["prompts"], 1, "B alone: only the root's opening is a person prompt");
    for (label, m) in &merged {
        assert_eq!(m["engine"]["machines"], 2, "{label}");
        assert_eq!(m["fleet"]["deepestDelegation"], 2, "{label}: the kept root copy must still send to B's child");
        assert_eq!(m["totals"]["prompts"], 1, "{label}: the brief must not become a person prompt");
    }
}

/// An agent on one machine that opens a session on another (over ssh, say) is matched only when nothing
/// on the session's own machine sent its first message, and only within the start window (review-021 engine S2).
#[test]
fn cross_machine_sender_matches_only_within_the_start_window() {
    let root = scratch("cross-machine-start-window");
    let home_a = root.join("home_a");
    let home_b = root.join("home_b");
    let home_empty = root.join("home_empty");
    for h in [&home_a, &home_b, &home_empty] {
        fs::create_dir_all(h).unwrap();
    }
    let cwd = "/Users/test/code/lantern";
    let near_brief = "Rebuild the lantern release bundle on this box and report the checksum back here.";
    let far_brief = "Profile the lantern indexer cold start on this box and list the three slowest phases.";
    let session = |sid: &str, first: &str, t_first: &str, send: Option<(&str, &str)>| {
        let mut out = format!(
            r#"{{"type":"user","timestamp":"{t_first}","cwd":"{cwd}","sessionId":"{sid}","uuid":"u1-{sid}","message":{{"role":"user","content":"{first}"}}}}"#,
        );
        out.push('\n');
        if let Some((t_send, text)) = send {
            out.push_str(&format!(
                r#"{{"type":"assistant","timestamp":"{t_send}","cwd":"{cwd}","sessionId":"{sid}","uuid":"a1-{sid}","message":{{"id":"msg-{sid}","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"tool_use","id":"tu-{sid}","name":"send_message","input":{{"message":"{text}"}}}}],"usage":{{"input_tokens":100,"output_tokens":50,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}}}}"#,
            ));
        } else {
            out.push_str(&format!(
                r#"{{"type":"assistant","timestamp":"{t_first}","cwd":"{cwd}","sessionId":"{sid}","uuid":"a1-{sid}","message":{{"id":"msg-{sid}","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"ok"}}],"usage":{{"input_tokens":100,"output_tokens":50,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}}}}"#,
            ));
        }
        out.push('\n');
        out
    };
    // A's agent sends both briefs; B opens one session 3 s after the first send and one 90 s after the second.
    write_file(
        &home_a.join(".claude/projects/lantern/e6000001-1111-4111-8111-111111111111.jsonl"),
        &session("e6000001-1111-4111-8111-111111111111", "ship the lantern release", "2026-03-02T10:00:00.000Z", Some(("2026-03-02T10:00:10.000Z", near_brief))),
    );
    write_file(
        &home_a.join(".claude/projects/lantern/e6000002-1111-4111-8111-111111111111.jsonl"),
        &session("e6000002-1111-4111-8111-111111111111", "profile the lantern indexer", "2026-03-02T12:00:00.000Z", Some(("2026-03-02T12:00:10.000Z", far_brief))),
    );
    write_file(
        &home_b.join(".claude/projects/lantern/e6000003-2222-4222-8222-222222222222.jsonl"),
        &session("e6000003-2222-4222-8222-222222222222", near_brief, "2026-03-02T10:00:13.000Z", None),
    );
    write_file(
        &home_b.join(".claude/projects/lantern/e6000004-2222-4222-8222-222222222222.jsonl"),
        &session("e6000004-2222-4222-8222-222222222222", far_brief, "2026-03-02T12:01:40.000Z", None),
    );

    let exp_a = root.join("exp_a.json");
    let exp_b = root.join("exp_b.json");
    let merged = root.join("merged.json");
    let b_out = root.join("b.json");
    let range = ["--from", "2026-03-01", "--to", "2026-03-07"];
    for (home, exp) in [(&home_a, &exp_a), (&home_b, &exp_b)] {
        let mut args = vec!["export"];
        args.extend_from_slice(&range);
        args.extend_from_slice(&["--salt", TEST_SALT, "--quiet", "--out", exp.to_str().unwrap()]);
        assert!(run_wrapped(home, &args).status.success());
    }
    let mut args = vec!["scan"];
    args.extend_from_slice(&range);
    args.extend_from_slice(&["--quiet", "--out", b_out.to_str().unwrap()]);
    assert!(run_wrapped(&home_b, &args).status.success());
    let mut args = vec!["scan", "--only-imports"];
    args.extend_from_slice(&range);
    args.extend_from_slice(&["--import", exp_a.to_str().unwrap(), "--import", exp_b.to_str().unwrap(), "--quiet", "--out", merged.to_str().unwrap()]);
    let out = run_wrapped(&home_empty, &args);
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));

    let b: Value = serde_json::from_slice(&fs::read(&b_out).unwrap()).unwrap();
    let m: Value = serde_json::from_slice(&fs::read(&merged).unwrap()).unwrap();
    let _ = fs::remove_dir_all(&root);

    assert_eq!(b["totals"]["prompts"], 2, "B alone: both briefs look typed");
    assert_eq!(m["fleet"]["deepestDelegation"], 2, "the session opened 3 s after A's send is A's child");
    // A's two openings, plus the brief B received 90 s after A sent it: outside the window, so it stays a person prompt.
    assert_eq!(m["totals"]["prompts"], 3, "only the in-window brief leaves the person count");
    assert_eq!(m["voices"]["person"], 3);
    assert_eq!(m["voices"]["agent"], 1);
}

/// "on all machines since" may only count a machine that has the tool's sessions in the period: a machine with
/// the tool's prompts but none of its sessions is reported as such (review-021 engine S3).
#[test]
fn merge_counts_machines_with_and_without_a_tools_records() {
    let root = scratch("machines-without-records");
    let homes: Vec<PathBuf> = ["home_a", "home_b", "home_c"].iter().map(|h| root.join(h)).collect();
    for h in &homes {
        fs::create_dir_all(h).unwrap();
    }
    let claude = |sid: &str, date: &str| {
        format!(
            concat!(
                r#"{{"type":"user","timestamp":"{date}T10:00:00.000Z","cwd":"/Users/test/code/lantern","sessionId":"{sid}","uuid":"u1-{sid}","message":{{"role":"user","content":"work on lantern"}}}}"#, "\n",
                r#"{{"type":"assistant","timestamp":"{date}T10:05:00.000Z","cwd":"/Users/test/code/lantern","sessionId":"{sid}","uuid":"a1-{sid}","message":{{"id":"msg-{sid}","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"done"}}],"usage":{{"input_tokens":100,"output_tokens":50,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}}}}"#, "\n",
            ),
            date = date, sid = sid,
        )
    };
    // A and B have Claude Code sessions; C has Claude Code prompt history in the period and no transcripts at all.
    write_file(&homes[0].join(".claude/projects/lantern/f7000001-1111-4111-8111-111111111111.jsonl"), &claude("f7000001-1111-4111-8111-111111111111", "2026-03-02"));
    write_file(&homes[1].join(".claude/projects/lantern/f7000002-2222-4222-8222-222222222222.jsonl"), &claude("f7000002-2222-4222-8222-222222222222", "2026-03-03"));
    write_file(
        &homes[2].join(".claude/history.jsonl"),
        "{\"display\":\"an old prompt\",\"project\":\"/Users/test/code/lantern\",\"sessionId\":\"c-gone\",\"timestamp\":1772445600000}\n",
    );

    let range = ["--from", "2026-03-01", "--to", "2026-03-07"];
    let exps: Vec<PathBuf> = (0..3).map(|i| root.join(format!("exp_{i}.json"))).collect();
    for (h, e) in homes.iter().zip(&exps) {
        let mut args = vec!["export"];
        args.extend_from_slice(&range);
        args.extend_from_slice(&["--salt", TEST_SALT, "--quiet", "--out", e.to_str().unwrap()]);
        assert!(run_wrapped(h, &args).status.success());
    }
    let scan = |home: &Path, imports: &[&PathBuf], out: &Path| -> Value {
        let mut args = vec!["scan"];
        args.extend_from_slice(&range);
        args.extend_from_slice(&["--salt", TEST_SALT, "--quiet", "--out", out.to_str().unwrap()]);
        for i in imports {
            args.extend_from_slice(&["--import", i.to_str().unwrap()]);
        }
        let o = run_wrapped(home, &args);
        assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
        serde_json::from_slice(&fs::read(out).unwrap()).unwrap()
    };
    let alone = scan(&homes[2], &[], &root.join("c.json"));
    let two = scan(&homes[0], &[&exps[1]], &root.join("ab.json"));
    let three = scan(&homes[0], &[&exps[1], &exps[2]], &root.join("abc.json"));
    let _ = fs::remove_dir_all(&root);

    let claude_of = |r: &Value| r["sources"].as_array().unwrap().iter().find(|s| s["id"] == "claude-code").unwrap().clone();
    let c = claude_of(&alone);
    assert!(c.get("machinesWithRecords").is_none() && c.get("machinesWithoutRecords").is_none(), "single-machine recaps carry no machine counts");
    assert_eq!(claude_of(&two)["machinesWithRecords"], 2);
    assert_eq!(claude_of(&two)["machinesWithoutRecords"], 0);
    let cc = claude_of(&three);
    assert_eq!(cc["machinesWithRecords"], 2, "C's prompts without sessions don't count it as a machine with records");
    assert_eq!(cc["machinesWithoutRecords"], 1);
    assert_eq!(three["coverage"]["partial"], true);

    // The story's test of this case reads this exact recap (story/test/engine-fields.test.ts); keep the two in step.
    // WYWO_WRITE_STORY_FIXTURE=1 rewrites it after an intended change.
    let mut pinned = three.clone();
    for k in ["scanMs", "bytesRead", "filesRead", "version"] {
        pinned["engine"][k] = Value::Null;
    }
    pinned["generatedAt"] = Value::Null;
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("../story/test/three-machines-records-gone.json");
    if std::env::var_os("WYWO_WRITE_STORY_FIXTURE").is_some() {
        fs::write(&fixture, serde_json::to_string_pretty(&pinned).unwrap() + "\n").unwrap();
    }
    let on_disk: Value = serde_json::from_slice(&fs::read(&fixture).expect("story fixture")).unwrap();
    assert_eq!(pinned, on_disk, "the story fixture no longer matches this merge; rerun with WYWO_WRITE_STORY_FIXTURE=1");
}

/// Harness templates are recognised across all merged machines: a template belongs to the harness, not the
/// machine. A long message in 2 sessions on A and 1 on B is a person prompt on each machine alone and a template
/// once merged (review-021 engine N1).
#[test]
fn templates_pool_across_merged_machines() {
    let root = scratch("template-pooling");
    let home_a = root.join("home_a");
    let home_b = root.join("home_b");
    let home_empty = root.join("home_empty");
    for h in [&home_a, &home_b, &home_empty] {
        fs::create_dir_all(h).unwrap();
    }
    let opening = "You are running inside the lantern nightly harness. Read the task file, follow the repository conventions, run the checks, and reply with a short summary when finished.";
    let session = |sid: &str, day: u32| {
        format!(
            concat!(
                r#"{{"type":"user","timestamp":"2026-03-0{day}T10:00:00.000Z","cwd":"/Users/test/code/lantern","sessionId":"{sid}","uuid":"u1-{sid}","message":{{"role":"user","content":"{opening}"}}}}"#, "\n",
                r#"{{"type":"assistant","timestamp":"2026-03-0{day}T10:05:00.000Z","cwd":"/Users/test/code/lantern","sessionId":"{sid}","uuid":"a1-{sid}","message":{{"id":"msg-{sid}","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"done"}}],"usage":{{"input_tokens":100,"output_tokens":50,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}}}}"#, "\n",
            ),
            day = day, sid = sid, opening = opening,
        )
    };
    write_file(&home_a.join(".claude/projects/lantern/a8000001-1111-4111-8111-111111111111.jsonl"), &session("a8000001-1111-4111-8111-111111111111", 2));
    write_file(&home_a.join(".claude/projects/lantern/a8000002-1111-4111-8111-111111111111.jsonl"), &session("a8000002-1111-4111-8111-111111111111", 3));
    write_file(&home_b.join(".claude/projects/lantern/b8000001-2222-4222-8222-222222222222.jsonl"), &session("b8000001-2222-4222-8222-222222222222", 4));

    let range = ["--from", "2026-03-01", "--to", "2026-03-07"];
    let run = |home: &Path, extra: &[&str], out: &Path| -> Value {
        let mut args = vec!["scan"];
        args.extend_from_slice(&range);
        args.extend_from_slice(extra);
        args.extend_from_slice(&["--quiet", "--out", out.to_str().unwrap()]);
        let o = run_wrapped(home, &args);
        assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
        serde_json::from_slice(&fs::read(out).unwrap()).unwrap()
    };
    let exp_a = root.join("exp_a.json");
    let exp_b = root.join("exp_b.json");
    for (h, e) in [(&home_a, &exp_a), (&home_b, &exp_b)] {
        let mut args = vec!["export"];
        args.extend_from_slice(&range);
        args.extend_from_slice(&["--salt", TEST_SALT, "--quiet", "--out", e.to_str().unwrap()]);
        assert!(run_wrapped(h, &args).status.success());
    }
    let a = run(&home_a, &[], &root.join("a.json"));
    let b = run(&home_b, &[], &root.join("b.json"));
    let merged = run(&home_empty, &["--only-imports", "--import", exp_a.to_str().unwrap(), "--import", exp_b.to_str().unwrap()], &root.join("m.json"));
    let _ = fs::remove_dir_all(&root);

    assert_eq!(a["totals"]["prompts"], 2, "A alone: 2 sessions are below template-sessions, so both openings are typed");
    assert_eq!(b["totals"]["prompts"], 1, "B alone: one session");
    assert_eq!(merged["totals"]["prompts"], 0, "merged: 3 sessions share the opening, so it is a harness template");
    assert_eq!(merged["voices"]["person"], 0);
    assert_eq!(merged["voices"]["agent"], 3);
}

/// Per-machine coverage counts a session kept once for identical copies on several machines for every one of them,
/// so the recap never depends on which machine's export came first (final-neon SF1).
#[test]
fn shared_session_counts_for_every_machine_in_either_import_order() {
    let root = scratch("shared-session-coverage-order");
    let home_a = root.join("home_a");
    let home_b = root.join("home_b");
    let home_empty = root.join("home_empty");
    for h in [&home_a, &home_b, &home_empty] {
        fs::create_dir_all(h).unwrap();
    }
    let claude = |sid: &str, date: &str| {
        format!(
            concat!(
                r#"{{"type":"user","timestamp":"{date}T10:00:00.000Z","cwd":"/Users/test/code/lantern","sessionId":"{sid}","uuid":"u1-{sid}","message":{{"role":"user","content":"work on lantern"}}}}"#, "\n",
                r#"{{"type":"assistant","timestamp":"{date}T10:05:00.000Z","cwd":"/Users/test/code/lantern","sessionId":"{sid}","uuid":"a1-{sid}","message":{{"id":"msg-{sid}","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"done"}}],"usage":{{"input_tokens":100,"output_tokens":50,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}}}}"#, "\n",
            ),
            date = date, sid = sid,
        )
    };
    let shared = "a9000001-1111-4111-8111-111111111111";
    // Both machines hold the same session S on 2 Mar and older prompt history; only A has a later session of its own.
    for h in [&home_a, &home_b] {
        write_file(&h.join(format!(".claude/projects/lantern/{shared}.jsonl")), &claude(shared, "2026-03-02"));
    }
    write_file(&home_a.join(".claude/projects/lantern/a9000002-1111-4111-8111-111111111111.jsonl"), &claude("a9000002-1111-4111-8111-111111111111", "2026-03-05"));
    write_file(&home_a.join(".claude/history.jsonl"), "{\"display\":\"an old prompt\",\"project\":\"/Users/test/code/lantern\",\"sessionId\":\"a-old\",\"timestamp\":1768039200000}\n");
    write_file(&home_b.join(".claude/history.jsonl"), "{\"display\":\"another old prompt\",\"project\":\"/Users/test/code/lantern\",\"sessionId\":\"b-old\",\"timestamp\":1768471200000}\n");

    let range = ["--from", "2026-01-01", "--to", "2026-03-31"];
    let exp_a = root.join("exp_a.json");
    let exp_b = root.join("exp_b.json");
    for (h, e) in [(&home_a, &exp_a), (&home_b, &exp_b)] {
        let mut args = vec!["export"];
        args.extend_from_slice(&range);
        args.extend_from_slice(&["--salt", TEST_SALT, "--quiet", "--out", e.to_str().unwrap()]);
        assert!(run_wrapped(h, &args).status.success());
    }
    let merge = |first: &Path, second: &Path, out: &Path| -> Value {
        let mut args = vec!["scan", "--only-imports"];
        args.extend_from_slice(&range);
        args.extend_from_slice(&["--import", first.to_str().unwrap(), "--import", second.to_str().unwrap(), "--quiet", "--out", out.to_str().unwrap()]);
        let o = run_wrapped(&home_empty, &args);
        assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
        let mut v: Value = serde_json::from_slice(&fs::read(out).unwrap()).unwrap();
        v["generatedAt"] = Value::Null;
        v["engine"]["scanMs"] = Value::Null;
        v
    };
    let ab = merge(&exp_a, &exp_b, &root.join("ab.json"));
    let ba = merge(&exp_b, &exp_a, &root.join("ba.json"));
    let _ = fs::remove_dir_all(&root);

    let cc = |r: &Value| r["sources"].as_array().unwrap().iter().find(|s| s["id"] == "claude-code").unwrap().clone();
    for (label, r) in [("A then B", &ab), ("B then A", &ba)] {
        let c = cc(r);
        assert_eq!(c["sessionsFrom"], "2026-03-02", "{label}: both machines have Claude Code sessions from 2 Mar");
        assert_eq!(c["agentWorkFrom"], "2026-03-02", "{label}");
        assert_eq!(c["machinesWithRecords"], 2, "{label}: B's copy of S is its record");
        assert_eq!(c["machinesWithoutRecords"], 0, "{label}: no machine's records are gone");
    }
    assert_eq!(ab, ba, "the merged recap must not depend on import order");
}

/// A short message is something a person types anywhere: an agent's `send_message("continue")` on one machine must
/// not claim a person's "continue" opening a session on another machine moments later (final-neon SF3).
#[test]
fn a_short_message_never_matches_across_machines() {
    let root = scratch("cross-machine-short");
    let home_a = root.join("home_a");
    let home_b = root.join("home_b");
    let home_empty = root.join("home_empty");
    for h in [&home_a, &home_b, &home_empty] {
        fs::create_dir_all(h).unwrap();
    }
    let cwd = "/Users/test/code/lantern";
    let a_sid = "ab000001-1111-4111-8111-111111111111";
    let b_sid = "ab000002-2222-4222-8222-222222222222";
    write_file(
        &home_a.join(format!(".claude/projects/lantern/{a_sid}.jsonl")),
        &format!(
            concat!(
                r#"{{"type":"user","timestamp":"2026-03-02T10:00:00.000Z","cwd":"{cwd}","sessionId":"{a_sid}","uuid":"u1-a","message":{{"role":"user","content":"keep the lantern build going"}}}}"#, "\n",
                r#"{{"type":"assistant","timestamp":"2026-03-02T10:00:10.000Z","cwd":"{cwd}","sessionId":"{a_sid}","uuid":"a1-a","message":{{"id":"msg-a","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"tool_use","id":"tu-a","name":"send_message","input":{{"message":"continue"}}}}],"usage":{{"input_tokens":100,"output_tokens":50,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}}}}"#, "\n",
                r#"{{"type":"user","timestamp":"2026-03-02T10:01:00.000Z","cwd":"{cwd}","sessionId":"{a_sid}","uuid":"tr-a","message":{{"role":"user","content":[{{"type":"tool_result","tool_use_id":"tu-a","content":"sent"}}]}}}}"#, "\n",
            ),
            cwd = cwd, a_sid = a_sid,
        ),
    );
    write_file(
        &home_b.join(format!(".claude/projects/lantern/{b_sid}.jsonl")),
        &format!(
            concat!(
                r#"{{"type":"user","timestamp":"2026-03-02T10:00:13.000Z","cwd":"{cwd}","sessionId":"{b_sid}","uuid":"u1-b","message":{{"role":"user","content":"continue"}}}}"#, "\n",
                r#"{{"type":"assistant","timestamp":"2026-03-02T10:00:40.000Z","cwd":"{cwd}","sessionId":"{b_sid}","uuid":"a1-b","message":{{"id":"msg-b","role":"assistant","model":"claude-sonnet-4-6","content":[{{"type":"text","text":"ok"}}],"usage":{{"input_tokens":100,"output_tokens":50,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}}}}"#, "\n",
            ),
            cwd = cwd, b_sid = b_sid,
        ),
    );
    let range = ["--from", "2026-03-01", "--to", "2026-03-07"];
    let exp_a = root.join("exp_a.json");
    let exp_b = root.join("exp_b.json");
    for (h, e) in [(&home_a, &exp_a), (&home_b, &exp_b)] {
        let mut args = vec!["export"];
        args.extend_from_slice(&range);
        args.extend_from_slice(&["--salt", TEST_SALT, "--quiet", "--out", e.to_str().unwrap()]);
        assert!(run_wrapped(h, &args).status.success());
    }
    let merged = root.join("merged.json");
    let mut args = vec!["scan", "--only-imports"];
    args.extend_from_slice(&range);
    args.extend_from_slice(&["--import", exp_a.to_str().unwrap(), "--import", exp_b.to_str().unwrap(), "--quiet", "--out", merged.to_str().unwrap()]);
    let o = run_wrapped(&home_empty, &args);
    assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
    let m: Value = serde_json::from_slice(&fs::read(&merged).unwrap()).unwrap();
    let _ = fs::remove_dir_all(&root);

    assert_eq!(m["fleet"]["deepestDelegation"], 1, "B's session is the person's, not A's agent's");
    assert_eq!(m["totals"]["prompts"], 2, "both openings are typed");
    assert_eq!(m["voices"]["person"], 2);
    assert_eq!(m["voices"]["agent"], 0);
}
