use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};

fn scratch() -> PathBuf {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    let tmp = std::env::temp_dir().join(format!("wrapped-pi-{}-{n}", std::process::id()));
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

struct Fixture {
    root: PathBuf,
    pi: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let root = scratch();
        let pi = root.join(".pi/agent");
        copy_dir(&Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/pi/agent/sessions"), &pi.join("sessions"));
        Self { root, pi }
    }

    fn scan(&self, setup: impl FnOnce(&mut Command)) -> Value {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_wrapped"));
        let home = &self.root;
        cmd.current_dir(&self.root).env("TZ", "UTC").env("USERPROFILE", home).env("HOME", home).env("WYWO_TEST_HOME", home);
        for name in ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "T3CODE_HOME", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR"] {
            cmd.env_remove(name);
        }
        cmd.args(["scan", "--only-dirs", "--pi-dir"]).arg(&self.pi)
            .args(["--quiet", "--from", "2026-03-01", "--to", "2026-03-07", "--out", "-"]);
        setup(&mut cmd);
        let result = cmd.output().unwrap();
        assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
        serde_json::from_slice(&result.stdout).unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn at<'a>(v: &'a Value, ptr: &str) -> &'a Value {
    v.pointer(ptr).unwrap_or_else(|| panic!("missing {ptr}"))
}

#[test]
fn pi_fixtures_match_hand_counts_and_privacy() {
    let home = Fixture::new();
    let r = home.scan(|_| {});
    let text = r.to_string();
    let expect = |ptr: &str, want: Value| assert_eq!(at(&r, ptr), &want, "{ptr}");

    expect("/schema", json!(1));
    expect("/engine/filesRead", json!(4));
    expect("/engine/homesFound", json!(1));
    expect("/period", json!({"from": "2026-03-01", "to": "2026-03-07", "firstActivity": "2026-03-02", "lastActivity": "2026-03-04"}));
    expect("/coverage", json!({"promptsFrom": "2026-03-02", "agentWorkFrom": "2026-03-02", "partial": false, "promptsWithoutSession": 0}));
    expect(
        "/sources",
        json!([{"id": "pi", "homes": 1, "sessions": 4, "promptsFrom": "2026-03-02", "sessionsFrom": "2026-03-02", "agentWorkFrom": "2026-03-02", "lastActivity": "2026-03-04"}]),
    );
    expect(
        "/totals",
        json!({
            "prompts": 5,
            "sessions": 4,
            "subagentSessions": 0,
            "agentStartedSessions": 0,
            "scriptedSessions": 0,
            "toolCalls": 8,
            "tokens": {"input": 2800, "output": 650, "cacheRead": 3750, "cacheWrite": 100, "reasoning": 93},
            "activeDays": 3,
            "projects": 3
        }),
    );
    expect("/agentWork/minutes", json!(24));
    expect("/agentWork/minutesAlone", json!(9));
    expect("/agentWork/minutesAloneOvernight", json!(4));
    expect("/agentWork/minutesSummed", json!(24));
    expect("/agentWork/longestRun/minutes", json!(9));
    expect("/agentWork/longestRun/toolCalls", json!(3));
    expect("/agentWork/longestRun/source", json!("pi"));
    expect("/agentWork/longestRun/toolKinds", json!(["read", "edit", "shell"]));
    expect("/agentWork/longestRun/projectLabel", json!("myapp"));
    expect("/trust/corrections/count", json!(1));
    expect("/trust/interruptions/count", json!(0));
    expect("/fleet/peakParallel/sessions", json!(1));
    expect("/voices", json!({"person": 5, "agent": 0, "uncertain": 0, "appRecordShare": 0.0}));
    expect("/shipping", json!({"commitsByAgents": 1, "pullRequestsOpened": 1, "testRuns": 2, "filesEdited": 3}));

    let model = r["models"].as_array().unwrap().iter().find(|m| m["id"] == "gpt-5.3-codex").unwrap();
    assert_eq!(model["tokens"]["input"], 650);
    assert_eq!(model["sources"], json!(["pi"]));
    assert!(!text.contains("fixture-alias"));
    assert!(!text.contains("CANARY-PI"), "canary leaked into recap");
    assert!(!text.contains("/Users/"), "absolute POSIX path leaked into recap");
    assert!(!text.contains("C:\\\\Users"), "absolute Windows path leaked into recap");
}

#[test]
fn an_explicit_pi_session_dir_does_not_discover_other_stores() {
    let home = Fixture::new();
    fs::rename(home.pi.join("sessions"), home.root.join("chosen")).unwrap();
    fs::write(home.pi.join("settings.json"), r#"{"sessionDir":"chosen"}"#).unwrap();
    let scan = |explicit: bool| {
        home.scan(|cmd| {
            cmd.env("PI_CODING_AGENT_SESSION_DIR", "chosen");
            if explicit {
                cmd.args(["--session-dir", "chosen"]);
            }
        })
    };
    assert_eq!(scan(false)["totals"]["prompts"], 0);
    assert_eq!(scan(true)["totals"]["prompts"], 5);
}

fn app_session(home: &Fixture, id: &str) -> PathBuf {
    fs::read_dir(home.pi.join("sessions/--Users-test-myapp--")).unwrap().flatten()
        .map(|e| e.path()).find(|p| p.file_name().unwrap().to_str().unwrap().contains(id)).unwrap()
}

#[test]
fn a_fork_keeps_copied_work_when_the_parent_is_missing_or_outside_the_scan() {
    let home = Fixture::new();
    let parent = app_session(&home, "_1111");
    let fork = app_session(&home, "_2222");
    let outside = home.root.join(parent.file_name().unwrap());
    let body = fs::read_to_string(&fork).unwrap();
    let (header, entries) = body.split_once('\n').unwrap();
    let mut header: Value = serde_json::from_str(header).unwrap();
    header["parentSession"] = json!(parent);
    fs::write(&fork, format!("{header}\n{entries}")).unwrap();
    assert_eq!(home.scan(|_| {})["totals"]["toolCalls"], 8, "both files are in the scan");
    header["parentSession"] = json!(home.root.join("previous").join(parent.file_name().unwrap()));
    fs::write(&fork, format!("{header}\n{entries}")).unwrap();
    assert_eq!(home.scan(|_| {})["totals"]["toolCalls"], 8, "the parent moved and is still in the scan");
    let archive = home.pi.join("sessions/--Archive--");
    fs::create_dir(&archive).unwrap();
    let saved = archive.join(parent.file_name().unwrap());
    fs::copy(&parent, &saved).unwrap();
    assert_eq!(home.scan(|_| {})["totals"]["toolCalls"], 8, "archived copies resolve to the same parent");
    fs::remove_file(saved).unwrap();
    fs::rename(parent, &outside).unwrap();
    header["parentSession"] = json!(outside);
    fs::write(fork, format!("{header}\n{entries}")).unwrap();
    for present in [true, false] {
        if !present { fs::remove_file(&outside).unwrap(); }
        let r = home.scan(|_| {});
        assert_eq!(r["totals"]["prompts"], 4);
        assert_eq!(r["totals"]["toolCalls"], 8);
        assert_eq!(r["agentWork"]["minutes"], 22);
        assert_eq!(r["shipping"]["commitsByAgents"], 1);
    }
}

#[test]
fn a_timeout_followed_by_continue_is_not_a_human_interruption() {
    let home = Fixture::new();
    let parent = app_session(&home, "_1111");
    let mut body = fs::read_to_string(&parent).unwrap().replace("Request was aborted", "Request timed out");
    body.push_str(r#"{"type":"message","id":"continue","timestamp":"2026-03-02T10:11:00Z","message":{"role":"user","content":"continue"}}"#);
    fs::write(parent, body).unwrap();
    let r = home.scan(|_| {});
    assert_eq!(r["totals"]["prompts"], 6);
    assert_eq!(r["trust"]["interruptions"]["count"], 0);
}

#[test]
fn an_undated_or_future_header_keeps_entries_with_valid_dates() {
    let home = Fixture::new();
    let fork = app_session(&home, "_2222");
    let body = fs::read_to_string(&fork).unwrap();
    let (header, entries) = body.split_once('\n').unwrap();
    let mut header: Value = serde_json::from_str(header).unwrap();
    for ts in [None, Some("2999-01-01T00:00:00Z")] {
        header.as_object_mut().unwrap().remove("timestamp");
        if let Some(ts) = ts { header["timestamp"] = json!(ts); }
        fs::write(&fork, format!("{header}\n{entries}")).unwrap();
        let r = home.scan(|_| {});
        assert_eq!(r["totals"]["prompts"], 5);
        assert_eq!(r["totals"]["toolCalls"], 8);
        assert_eq!(r["agentWork"]["minutes"], 24);
    }
}

#[test]
fn t3_links_the_absolute_session_path_and_supplies_authors_and_stops() {
    let home = Fixture::new();
    let dir = home.pi.join("sessions/--C-Users-test-web--");
    let transcript = fs::read_dir(&dir).unwrap().next().unwrap().unwrap().path();
    let db = home.root.join("t3.sqlite");
    let conn = rusqlite::Connection::open(&db).unwrap();
    conn.execute_batch(include_str!("../fixtures/t3.sql")).unwrap();
    conn.execute_batch(
        r#"delete from orchestration_v2_projection_messages;
                delete from orchestration_v2_projection_turn_items;
                insert into orchestration_v2_projection_messages values
                ('human','t-pi','r-pi','user','2026-03-03T02:00:00Z','{"createdBy":"user"}'),
                ('agent','t-pi','r-pi','user','2026-03-03T02:01:00Z','{"createdBy":"agent"}');
                insert into orchestration_v2_projection_turn_items values
                ('stop','t-pi','r-pi','p-pi','run_interrupt_request','2026-03-03T02:07:00Z','{"message":"Stopped by user"}');"#,
    )
    .unwrap();
    let with_ref = |path: &Path| {
        conn.execute(
            "update orchestration_v2_projection_provider_threads set payload_json=?1 where provider_thread_id='p-pi'",
            [json!({"nativeThreadRef":{"nativeId":path}}).to_string()],
        )
        .unwrap();
        home.scan(|cmd| {
            cmd.arg("--t3-db").arg(&db);
        })
    };
    let moved = with_ref(&home.root.join("elsewhere").join(transcript.file_name().unwrap()));
    assert_eq!(moved["totals"]["prompts"], 5);
    assert_eq!(moved["coverage"]["promptsWithoutSession"], 0);
    assert_eq!(moved["trust"]["interruptions"]["count"], 1);
    let sources = &moved["timeline"]["months"][0]["sources"];
    assert_eq!(sources["t3"]["activeDays"], 1);
    assert_eq!(sources["pi"]["activeDays"], 3);
    let old_root = if cfg!(windows) { "/restored/" } else { r"C:\restored\" };
    let old_path = format!("{old_root}{}", transcript.file_name().unwrap().to_str().unwrap());
    assert_eq!(with_ref(Path::new(&old_path))["totals"]["prompts"], 5);
    let other = home.root.join(transcript.file_name().unwrap());
    fs::copy(&transcript, &other).unwrap();
    assert_eq!(with_ref(&other)["totals"]["prompts"], 6, "a different existing file is outside the scan");
    let archive = home.pi.join("sessions/--Archive--");
    copy_dir(&dir, &archive);
    let restored = home.root.join("restored").join(transcript.file_name().unwrap());
    assert_eq!(with_ref(&restored)["totals"]["prompts"], 5, "identical copies have one session identity");
    let archived = archive.join(transcript.file_name().unwrap());
    let mut different = fs::read(&archived).unwrap();
    different.push(b'\n');
    fs::write(&archived, different).unwrap();
    assert_eq!(with_ref(&restored)["coverage"]["promptsWithoutSession"], 1, "a filename shared by different sessions is ambiguous");
    fs::copy(&transcript, archived).unwrap();
    let sender = fs::read_dir(home.pi.join("sessions/--Users-test-myapp--")).unwrap().flatten().map(|e| e.path()).min().unwrap();
    let sent = json!({"type":"message","id":"send","timestamp":"2026-03-03T01:59:59Z","message":{"role":"assistant",
        "content":[{"type":"toolCall","name":"subagent_send","arguments":{"message":"run the web tests"}}]}});
    use std::io::Write;
    writeln!(fs::OpenOptions::new().append(true).open(sender).unwrap(), "{sent}").unwrap();
    conn.execute(
        "insert into orchestration_v2_projection_provider_threads values ('pi-import','t-imported','pi','pi',?1)",
        [json!({"nativeThreadRef":{"nativeId":transcript}}).to_string()],
    ).unwrap();
    conn.execute_batch(r#"insert into orchestration_v2_projection_runs values ('pi-copy','t-imported','pi','pi-import','{}');
        insert into orchestration_v2_projection_messages values
        ('imported-copy','t-imported','pi-copy','user','2026-03-03T02:00:00Z','{"createdBy":"user"}');"#).unwrap();
    let r = with_ref(&transcript);
    assert_eq!(r["totals"]["agentStartedSessions"], 0, "T3's person-started thread overrides a matching agent message");
    assert_eq!(r["totals"]["toolCalls"], 9, "the archived copy is counted once");
    assert_eq!(r["totals"]["sessions"], 4);
    assert_eq!(r["totals"]["prompts"], 5, "the transcript and the app share one prompt");
    assert_eq!(r["coverage"]["promptsWithoutSession"], 0);
    assert_eq!(r["voices"]["agent"], 1);
    assert_eq!(r["trust"]["interruptions"]["count"], 1, "the app recorded one human stop");
    assert_eq!(r["sources"].as_array().unwrap().iter().find(|s| s["id"] == "t3").unwrap()["sessions"], 1);
}

#[test]
fn pi_extension_workers_report_work_and_the_retained_worker_has_a_parent() {
    let home = Fixture::new();
    copy_dir(&Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/pi/agent/state"), &home.pi.join("state"));
    let r = home.scan(|cmd| {
        cmd.arg("--pi-dir").arg(home.pi.join("sessions"));
    });
    assert_eq!(r["totals"]["sessions"], 4);
    assert_eq!(r["totals"]["subagentSessions"], 2);
    assert_eq!(r["fleet"]["deepestDelegation"], 2);
    assert_eq!(r["totals"]["prompts"], 5);
    assert_eq!(r["voices"]["agent"], 3);
    assert_eq!(r["totals"]["toolCalls"], 10);
    assert_eq!(r["trust"]["interruptions"]["count"], 0);
}

/// What a scan of the fixtures counts, and how many files it read.
fn counts(r: &Value) -> Value {
    json!({
        "sessions": r["totals"]["sessions"],
        "subagents": r["totals"]["subagentSessions"],
        "prompts": r["totals"]["prompts"],
        "deepest": r["fleet"]["deepestDelegation"],
        "subagentsWithParent": r["fleet"]["peakDay"]["sessions"].as_array().map_or(0, |ss| ss.iter().filter(|s| s["kind"] == "subagent" && !s["parent"].is_null()).count()),
        "filesRead": r["engine"]["filesRead"],
    })
}

/// A Pi home with the fixture's sessions and its extension's workers, changed by `setup` before the scan.
fn scan_workers(setup: impl FnOnce(&Fixture, &Path)) -> Value {
    scan_workers_with(setup, |_, _| {})
}

/// The same, with more flags for the scan from `flags`.
fn scan_workers_with(setup: impl FnOnce(&Fixture, &Path), flags: impl FnOnce(&Fixture, &mut Command)) -> Value {
    let home = Fixture::new();
    let state = home.pi.join("state");
    copy_dir(&Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/pi/agent/state"), &state);
    setup(&home, &state);
    counts(&home.scan(|cmd| {
        cmd.arg("--pi-dir").arg(home.pi.join("sessions"));
        flags(&home, cmd);
    }))
}

/// One of the fixture's ordinary session files, named as Pi names them.
fn a_session_file(home: &Fixture) -> PathBuf {
    fs::read_dir(home.pi.join("sessions/--Users-test-myapp--")).unwrap().flatten().map(|e| e.path()).min().unwrap()
}

#[test]
fn any_pi_extensions_subagent_folder_counts_and_another_layout_does_not() {
    let moved = |to: &'static str, stray: bool| {
        scan_workers(move |home, state| {
            let from = state.join("example-ext/subagents/sessions");
            if to.is_empty() {
                fs::remove_dir_all(&from).unwrap();
                return;
            }
            let to = state.join(to);
            if to != from {
                fs::create_dir_all(to.parent().unwrap()).unwrap();
                fs::rename(&from, &to).unwrap();
            }
            if stray {
                // A session file the folder holds directly, so only a walker that wrongly took the folder would read it.
                let file = a_session_file(home);
                fs::copy(&file, to.join(file.file_name().unwrap())).unwrap();
            }
        })
    };
    let counted = moved("example-ext/subagents/sessions", false);
    let gone = moved("", false);
    assert_eq!((&counted["sessions"], &counted["subagents"]), (&json!(4), &json!(2)), "the fixture's own extension: two subagents");
    assert_eq!((&gone["sessions"], &gone["subagents"]), (&json!(4), &json!(1)), "without its disposable worker: one");
    assert_eq!(moved("another-tool/subagents/sessions", false), counted, "a second extension, named otherwise, laid out the same");
    assert_eq!(moved("another-tool/workers/sessions", true), gone, "a folder laid out otherwise is not read at all");
    assert_eq!(moved("another-tool/subagents/archive", true), gone, "nor is another folder beside sessions/ and v2/");
}

#[cfg(unix)]
#[test]
fn a_session_linked_in_as_a_worker_stays_the_persons_session() {
    use std::os::unix::fs::symlink;
    let baseline = scan_workers(|_, _| {});
    let linked = scan_workers(|home, state| {
        let task = state.join("example-ext/subagents/v2/tasks/sa-linked");
        fs::create_dir_all(&task).unwrap();
        symlink(home.pi.join("sessions/--Users-test-myapp--"), task.join("session")).unwrap();
    });
    assert_eq!(linked, baseline, "a file the primary store holds is read as the person's, whatever else links to it");
}

#[cfg(unix)]
#[test]
fn a_workers_alias_in_another_extension_keeps_the_parent_its_registry_records() {
    use std::os::unix::fs::symlink;
    let baseline = scan_workers(|_, _| {});
    assert_eq!(baseline["subagentsWithParent"], json!(1), "the retained worker's registry gives it a parent");
    let aliased = scan_workers(|_, state| {
        let tasks = state.join("zz-alias/subagents/v2/tasks");
        fs::create_dir_all(&tasks).unwrap();
        symlink(state.join("example-ext/subagents/v2/tasks/sa-two"), tasks.join("sa-two")).unwrap();
    });
    assert_eq!(aliased, baseline, "the retained path with a registry record wins over an alias without one");
}

#[cfg(unix)]
#[test]
fn a_session_directly_in_the_primary_store_stays_the_persons_when_a_worker_links_to_the_store() {
    use std::os::unix::fs::symlink;
    let direct = |home: &Fixture| {
        let file = a_session_file(home);
        fs::rename(&file, home.pi.join("sessions").join(file.file_name().unwrap())).unwrap();
    };
    let baseline = scan_workers(|home, _| direct(home));
    let linked = scan_workers(|home, state| {
        direct(home);
        let task = state.join("example-ext/subagents/v2/tasks/sa-store");
        fs::create_dir_all(&task).unwrap();
        symlink(home.pi.join("sessions"), task.join("session")).unwrap();
    });
    assert_eq!(linked, baseline, "a file directly in the person's own store is theirs, whatever links to the store");
}

#[cfg(unix)]
#[test]
fn a_blank_owner_in_an_alias_registry_does_not_hide_the_workers_parent() {
    use std::os::unix::fs::symlink;
    let baseline = scan_workers(|_, _| {});
    let blank = scan_workers(|_, state| {
        let v2 = state.join("aa-alias/subagents/v2");
        fs::create_dir_all(v2.join("tasks")).unwrap();
        fs::create_dir_all(v2.join("registry")).unwrap();
        fs::write(v2.join("registry/sa-two.json"), r#"{"schemaVersion":2,"id":"sa-two","ownerSessionId":"","backend":"headless"}"#).unwrap();
        symlink(state.join("example-ext/subagents/v2/tasks/sa-two"), v2.join("tasks/sa-two")).unwrap();
    });
    assert_eq!(blank, baseline, "an alias whose record names no owner, sorting first, must not win over the record that does");
}

#[cfg(unix)]
#[test]
fn a_worker_alias_selected_as_the_session_dir_keeps_the_parent_its_registry_records() {
    use std::os::unix::fs::symlink;
    let baseline = scan_workers(|_, _| {});
    let alias = |state: &Path| {
        let v2 = state.join("aa-alias/subagents/v2");
        fs::create_dir_all(v2.join("tasks")).unwrap();
        fs::create_dir_all(v2.join("registry")).unwrap();
        fs::write(v2.join("registry/sa-two.json"), r#"{"schemaVersion":2,"id":"sa-two","ownerSessionId":"","backend":"headless"}"#).unwrap();
        symlink(state.join("example-ext/subagents/v2/tasks/sa-two"), v2.join("tasks/sa-two")).unwrap();
    };
    let selected = scan_workers_with(|_, state| alias(state), |home, cmd| {
        cmd.arg("--session-dir").arg(home.pi.join("state/aa-alias/subagents/v2/tasks/sa-two/session"));
    });
    assert_eq!(selected, baseline, "naming a worker's alias as the store does not make it the person's, nor drop the parent");
}

#[cfg(unix)]
#[test]
fn a_folder_named_like_a_project_but_named_directly_does_not_outrank_a_retained_worker() {
    use std::os::unix::fs::symlink;
    let baseline = scan_workers(|_, _| {});
    let copy = scan_workers_with(
        |home, state| symlink(state.join("example-ext/subagents/v2/tasks/sa-two/session"), home.root.join("--worker-copy--")).unwrap(),
        |home, cmd| {
            cmd.arg("--pi-dir").arg(home.root.join("--worker-copy--"));
        },
    );
    assert_eq!(copy, baseline, "only a project folder in a known store is the person's; a folder named directly says nothing");
}

#[test]
fn a_selected_store_inside_a_task_folder_is_walked_unless_it_is_the_tasks_session() {
    let home = Fixture::new();
    let baseline = counts(&home.scan(|_| {}));
    let archive = home.pi.join("state/tool/subagents/v2/tasks/task/archive");
    fs::create_dir_all(archive.parent().unwrap()).unwrap();
    fs::rename(home.pi.join("sessions"), &archive).unwrap();
    fs::create_dir(home.pi.join("sessions")).unwrap();
    let moved = counts(&home.scan(|cmd| {
        cmd.arg("--session-dir").arg(&archive);
    }));
    assert_eq!(moved, baseline, "a store named by --session-dir is walked as a store, wherever it sits");
}

#[test]
fn a_session_file_directly_in_a_disposable_store_is_not_read() {
    let baseline = scan_workers(|_, _| {});
    let stray = scan_workers(|home, state| {
        let file = a_session_file(home);
        fs::copy(&file, state.join("example-ext/subagents/sessions").join(file.file_name().unwrap())).unwrap();
    });
    assert_eq!(stray, baseline, "disposable workers live in sa-* folders; a file beside them is neither a worker nor the person's");
}

#[cfg(target_os = "linux")]
#[test]
fn an_extension_whose_name_is_not_utf8_is_skipped_as_the_command_skips_it() {
    use std::os::unix::ffi::OsStrExt;
    let baseline = scan_workers(|_, _| {});
    let odd = scan_workers(|_, state| {
        let name = std::ffi::OsStr::from_bytes(b"ext-\xff");
        let to = state.join(name).join("subagents/sessions");
        fs::create_dir_all(to.parent().unwrap()).unwrap();
        fs::rename(state.join("example-ext/subagents/sessions"), &to).unwrap();
        fs::create_dir_all(state.join("example-ext/subagents/sessions")).unwrap();
    });
    let gone = scan_workers(|_, state| fs::remove_dir_all(state.join("example-ext/subagents/sessions")).unwrap());
    assert_ne!(baseline, gone);
    assert_eq!(odd, gone, "cli/lib/pi-homes.js reads folder names as UTF-8, so the engine reads only those too");
}

#[test]
fn an_abort_needs_a_followup_from_the_person() {
    let home = Fixture::new();
    let original = fs::read_dir(home.pi.join("sessions/--Users-test-myapp--")).unwrap().flatten().map(|e| e.path()).min().unwrap();
    let mut file = fs::OpenOptions::new().append(true).open(original).unwrap();
    use std::io::Write;
    for (id, minute, message) in [
        ("manual-stop", 11, json!({"role":"assistant","stopReason":"aborted"})),
        ("same", 12, json!({"role":"user", "content":"Please try the other color."})),
        ("abort", 13, json!({"role":"assistant","stopReason":"aborted"})),
        ("same", 14, json!({"role":"user","content":"Act as the review sub-agent for this change."})),
        ("abort", 15, json!({"role":"assistant","stopReason":"aborted"})),
        ("retry", 16, json!({"role":"assistant","stopReason":"stop"})),
        ("same", 17, json!({"role":"user", "content":"<div>Can this use the other color?</div>"})),
    ] {
        writeln!(file, "{}", json!({"type":"message","id":id,"timestamp":format!("2026-03-02T10:{minute}:00Z"),"message":message})).unwrap();
    }
    let r = home.scan(|_| {});
    assert_eq!(r["totals"]["prompts"], 7, "the same id at another time is a separate prompt");
    assert_eq!(r["trust"]["interruptions"]["count"], 1);
}

#[cfg(unix)]
#[test]
fn symlinked_pi_sessions_keep_worker_lineage_and_t3_authorship() {
    use std::os::unix::fs::symlink;
    let home = Fixture::new();
    copy_dir(&Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/pi/agent/state"), &home.pi.join("state"));
    let sessions = home.pi.join("sessions");
    let workers = home.pi.join("state/example-ext/subagents");
    let move_and_link = |logical: &Path, name: &str| {
        let target = home.root.join(name);
        fs::rename(logical, &target).unwrap();
        symlink(&target, logical).unwrap();
        target
    };
    move_and_link(&sessions, "primary");
    let web = move_and_link(&sessions.join("--C-Users-test-web--"), "web");
    symlink(&web, sessions.join("--alias--")).unwrap();
    symlink(&sessions, sessions.join("--cycle--")).unwrap();
    move_and_link(&workers.join("sessions"), "disposable");
    move_and_link(&workers.join("sessions/sa-one-123456"), "worker");
    move_and_link(&workers.join("v2/tasks"), "retained");
    move_and_link(&workers.join("v2/tasks/sa-two"), "task");
    let retained = move_and_link(&workers.join("v2/tasks/sa-two/session"), "retained-session");
    let transcript = fs::read_dir(&web).unwrap().next().unwrap().unwrap().file_name();

    let unrelated = home.root.join("unrelated");
    fs::create_dir(&unrelated).unwrap();
    fs::copy(web.join(&transcript), unrelated.join(&transcript)).unwrap();
    symlink(&unrelated, sessions.join("reports")).unwrap();
    copy_dir(&unrelated, &web.join("node_modules"));
    fs::copy(web.join(&transcript), web.join("report.jsonl")).unwrap();
    symlink(web.join(&transcript), web.join("2026-03-03T02-00-00-000Z_pointer.jsonl")).unwrap();
    fs::write(home.root.join("settings.json"), r#"{"sessionDir":"missing"}"#).unwrap();
    symlink(home.root.join("settings.json"), home.pi.join("settings.json")).unwrap();

    let db = home.root.join("t3.sqlite");
    let conn = rusqlite::Connection::open(&db).unwrap();
    conn.execute_batch(include_str!("../fixtures/t3.sql")).unwrap();
    conn.execute_batch("delete from orchestration_v2_projection_messages where message_id != 'm9';
        update orchestration_v2_projection_messages set created_at='2026-03-03T02:00:00Z';").unwrap();
    for native in [sessions.join("--C-Users-test-web--").join(&transcript), sessions.join("--alias--").join(&transcript), web.join(&transcript)] {
        conn.execute("update orchestration_v2_projection_provider_threads set payload_json=?1 where provider_thread_id='p-pi'",
            [json!({"nativeThreadRef":{"nativeId":native}}).to_string()]).unwrap();
        let r = home.scan(|cmd| {
            cmd.arg("--pi-dir").arg(&retained).arg("--t3-db").arg(&db);
        });
        assert_eq!(r["engine"]["filesRead"], 6, "only the six physical session files");
        assert_eq!(r["totals"]["sessions"], 4);
        assert_eq!(r["totals"]["subagentSessions"], 2);
        assert_eq!(r["fleet"]["deepestDelegation"], 2);
        assert_eq!(r["totals"]["toolCalls"], 10);
        assert_eq!(r["totals"]["prompts"], 5);
        assert_eq!(r["coverage"]["promptsWithoutSession"], 0);
        assert_eq!(r["sources"].as_array().unwrap().iter().find(|s| s["id"] == "t3").unwrap()["sessions"], 1);
    }
    move_and_link(&home.pi, "agent-store");
    let r = home.scan(|_| {});
    assert_eq!(r["engine"]["filesRead"], 6, "an explicit Pi home can be symlinked");
}

#[test]
fn pi_user_messages_and_worker_relays_have_no_smarter_mode_destination() {
    let home = Fixture::new();
    copy_dir(&Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/pi/agent/state"), &home.pi.join("state"));
    let native = fs::read_dir(home.pi.join("sessions/--C-Users-test-web--")).unwrap().next().unwrap().unwrap().path();
    let db = home.root.join("t3.sqlite");
    let conn = rusqlite::Connection::open(&db).unwrap();
    conn.execute_batch(include_str!("../fixtures/t3.sql")).unwrap();
    conn.execute(
        "update orchestration_v2_projection_provider_threads set payload_json=?1 where provider_thread_id='p-pi'",
        [json!({"nativeThreadRef":{"nativeId":native}}).to_string()],
    ).unwrap();
    conn.execute_batch(r#"delete from orchestration_v2_projection_messages where message_id != 'm9';
        update orchestration_v2_projection_messages set created_at='2026-03-03T02:00:00Z', payload_json='{"createdBy":"agent","text":"CANARY-PI-T3-SAMPLE"}'
        where message_id='m9';"#).unwrap();

    let r = home.scan(|cmd| { cmd.arg("--sample").arg("--t3-db").arg(&db); });
    let recap = &r["recap"];
    assert_eq!(recap["totals"]["subagentSessions"], 2, "the scan includes the workers");
    assert_eq!(recap["voices"]["agent"], 4, "the T3 agent message and three worker relays count");
    assert_eq!(r["sample"], json!([]));
    assert!(recap["models"].as_array().unwrap().iter().all(|m| m["sources"] == json!(["pi"])));

    let projects = recap["projects"].as_array().unwrap();
    assert!(projects.iter().any(|p| p["label"] == "web"));
    assert!(projects.iter().all(|p| p["sources"] == json!([])), "Pi-only projects do not grant name disclosure");
    assert!(!r.to_string().contains("CANARY-PI"), "Pi text escaped the workers");
}

#[test]
fn a_first_message_marker_excludes_a_pi_worker_and_its_t3_record() {
    let home = Fixture::new();
    copy_dir(&Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/pi/agent/state"), &home.pi.join("state"));
    let worker_dir = home.pi.join("state/example-ext/subagents/sessions/sa-one-123456");
    let worker = fs::read_dir(worker_dir).unwrap().next().unwrap().unwrap().path();
    let transcript = fs::read_to_string(&worker).unwrap();
    let marked = transcript.replacen("Check the result", "[wywo-facts-pack v1] Synthetic worker invocation.", 1);
    assert_ne!(marked, transcript);
    fs::write(&worker, marked).unwrap();

    let db = home.root.join("t3.sqlite");
    let conn = rusqlite::Connection::open(&db).unwrap();
    conn.execute_batch(include_str!("../fixtures/t3.sql")).unwrap();
    conn.execute(
        "update orchestration_v2_projection_provider_threads set payload_json=?1 where provider_thread_id='p-pi'",
        [json!({"nativeThreadRef":{"nativeId":worker}}).to_string()],
    ).unwrap();
    conn.execute_batch(r#"delete from orchestration_v2_projection_messages where message_id != 'm9';
        update orchestration_v2_projection_messages set created_at='2026-03-02T15:00:01Z';"#).unwrap();

    let r = home.scan(|cmd| { cmd.arg("--t3-db").arg(&db); });
    assert_eq!(r["totals"]["subagentSessions"], 1, "only the retained worker counts");
    assert_eq!(r["coverage"]["promptsWithoutSession"], 0, "the matching T3 record is excluded too");
}
