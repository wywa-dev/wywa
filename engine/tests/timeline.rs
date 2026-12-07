use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;

struct History(PathBuf);

impl History {
    fn new(name: &str) -> Self {
        let path =
            std::env::temp_dir().join(format!("wrapped-timeline-{}-{name}", std::process::id()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn claude(&self, id: u32, subagent: bool, prompt: &str, replies: &[(&str, &str)]) {
        let dir = self.0.join("claude/projects/example");
        let dir = if subagent {
            dir.join("session-1/subagents")
        } else {
            dir
        };
        let mut records = Vec::new();
        if !prompt.is_empty() {
            records.push(
                json!({"type":"user", "uuid":format!("u{id}"), "timestamp":prompt,
                "message":{"role":"user","content":"check the build"}}),
            );
        }
        for (n, (ts, model)) in replies.iter().enumerate() {
            records.push(json!({"type":"assistant", "uuid":format!("a{id}-{n}"), "timestamp":ts,
                "message":{"id":format!("msg-{id}-{n}"),"role":"assistant","model":model,
                    "content":[{"type":"text","text":"done"}],"usage":{"input_tokens":1,"output_tokens":1}}}));
        }
        write_records(&dir.join(format!("session-{id}.jsonl")), &records);
    }

    fn pi(&self, id: u32, prompt: &str, replies: &[(&str, &str)]) {
        let dir = self.0.join("pi/sessions/--example--");
        let mut records = vec![
            json!({"type":"session","id":format!("pi-{id}"),"version":3,"timestamp":prompt}),
            json!({"type":"message","id":format!("pu{id}"),"timestamp":prompt,
                "message":{"role":"user","content":"check the docs"}}),
        ];
        for (n, (ts, model)) in replies.iter().enumerate() {
            records.push(json!({"type":"message","id":format!("pa{id}-{n}"),"timestamp":ts,
                "message":{"role":"assistant","model":model,"content":[{"type":"text","text":"done"}],
                    "usage":{"input":1,"output":1}}}));
        }
        let stamp = prompt.replace(':', "-").replace("Z", "-000Z");
        write_records(&dir.join(format!("{stamp}_pi-{id}.jsonl")), &records);
    }

    fn scan(&self, tz: &str, from: &str, to: &str) -> Value {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_wrapped"));
        cmd.current_dir(&self.0)
            .env("TZ", tz)
            .env("HOME", &self.0)
            .env("USERPROFILE", &self.0)
            .env("WYWO_TEST_HOME", &self.0);
        for name in [
            "CLAUDE_CONFIG_DIR",
            "CODEX_HOME",
            "T3CODE_HOME",
            "PI_CODING_AGENT_DIR",
            "PI_CODING_AGENT_SESSION_DIR",
        ] {
            cmd.env_remove(name);
        }
        cmd.args([
            "scan",
            "--only-dirs",
            "--quiet",
            "--from",
            from,
            "--to",
            to,
            "--out",
            "-",
        ])
        .arg("--claude-dir")
        .arg(self.0.join("claude"))
        .arg("--pi-dir")
        .arg(self.0.join("pi"));
        let result = cmd.output().unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        serde_json::from_slice(&result.stdout).unwrap()
    }
}

impl Drop for History {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn write_records(path: &Path, records: &[Value]) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let mut file = fs::File::create(path).unwrap();
    for record in records {
        writeln!(file, "{record}").unwrap();
    }
}

#[test]
fn monthly_work_splits_at_local_midnight_and_presence_counts_each_minute_once() {
    let history = History::new("months");
    let model = "claude-opus-5-5";
    history.claude(
        1,
        false,
        "2026-03-31T18:27:00Z",
        &[
            ("2026-03-31T18:29:00Z", model),
            ("2026-03-31T18:33:00Z", model),
            ("2026-03-31T18:37:00Z", model),
        ],
    );
    history.claude(
        2,
        true,
        "",
        &[
            ("2026-03-31T18:29:00Z", model),
            ("2026-03-31T18:32:00Z", model),
        ],
    );
    history.pi(
        3,
        "2026-03-31T18:28:00Z",
        &[
            ("2026-03-31T18:30:00Z", model),
            ("2026-03-31T18:32:00Z", model),
        ],
    );
    write_records(
        &history.0.join("claude/history.jsonl"),
        &[json!({
            "display":"check the empty work day", "project":"/work/example", "sessionId":"expired",
            "timestamp":1775217600000_i64
        })],
    );

    let recap = history.scan("Asia/Kolkata", "2026-03-01", "2026-05-31");
    assert_eq!(recap["totals"]["subagentSessions"], 1);
    assert_eq!(recap["coverage"]["promptsWithoutSession"], 1);
    let april = recap["timeline"]["chapters"].as_array().unwrap().iter().find(|c| c["month"] == "2026-04").expect("April has a chapter");
    assert_eq!(april["projects"], json!([{"label": "example", "prompts": 1}]), "a prompt whose transcript is gone counts toward the folder its history names");
    assert!(recap["projects"].as_array().unwrap().iter().all(|p| p["label"] != "example"), "the projects list is the engine's own, of sessions on record");
    let all_months = recap["timeline"]["months"]
        .as_array()
        .expect("monthly timeline");
    let alone_sum: u64 = all_months.iter().map(|m| m["all"]["aloneMinutes"].as_u64().unwrap()).sum();
    assert_eq!(alone_sum, recap["agentWork"]["minutesAlone"].as_u64().unwrap(), "each month's minutes alone add up to the year's");
    let prompt_sum: u64 = all_months.iter().map(|m| m["all"]["prompts"].as_u64().unwrap()).sum();
    assert_eq!(prompt_sum, recap["totals"]["prompts"].as_u64().unwrap(), "each month's prompts add up to the year's");
    let months = &all_months
        .iter()
        .map(|m| {
            let mut m = m.clone();
            let all = m["all"].as_object_mut().unwrap();
            all.remove("aloneMinutes");
            all.remove("prompts");
            m
        })
        .collect::<Vec<_>>();
    let row = |agent, present, run, start: Option<&str>, peak, days| {
        json!({
            "agentMinutes":agent, "presentMinutes":present, "longestRunMinutes":run,
            "longestRunStartedAt":start, "maxParallel":peak, "activeDays":days,
        })
    };
    let march = Some("2026-03-31T23:57:00+05:30");
    let pi_start = Some("2026-03-31T23:58:00+05:30");
    assert_eq!(
        months,
        &vec![
            json!({"month":"2026-03", "all":row(6,3,10,march,3,1),
            "sources":{"claude-code":row(4,3,10,march,2,1),"pi":row(2,2,4,pi_start,1,1)}}),
            json!({"month":"2026-04", "all":row(14,3,0,None,3,1),
            "sources":{"claude-code":row(11,3,0,None,2,1),"pi":row(3,3,0,None,1,0)}}),
            json!({"month":"2026-05", "all":row(0,0,0,None,0,0),
            "sources":{"claude-code":row(0,0,0,None,0,0),"pi":row(0,0,0,None,0,0)}}),
        ]
    );
    let field = |key| months.iter().map(move |m| m["all"][key].as_u64().unwrap());
    let work = &recap["agentWork"];
    assert_eq!(field("agentMinutes").sum::<u64>(), work["minutesSummed"]);
    assert_eq!(
        field("presentMinutes").sum::<u64>(),
        work["minutes"].as_u64().unwrap() - work["minutesAlone"].as_u64().unwrap()
    );
    assert_eq!(
        field("longestRunMinutes").max().unwrap(),
        work["longestRun"]["minutes"]
    );
    assert_eq!(
        field("maxParallel").max().unwrap(),
        recap["fleet"]["peakParallel"]["sessions"]
    );
}

#[test]
fn work_keeps_its_local_date_when_a_clock_change_skips_midnight() {
    let history = History::new("midnight-gap");
    let model = "claude-opus-5";
    history.claude(
        1,
        false,
        "2023-10-01T03:58:00Z",
        &[
            ("2023-10-01T04:00:00Z", model),
            ("2023-10-01T04:03:00Z", model),
        ],
    );
    let recap = history.scan("America/Asuncion", "2023-09-30", "2023-10-01");
    let months = recap["timeline"]["months"]
        .as_array()
        .expect("monthly timeline");
    for path in ["/all", "/sources/claude-code"] {
        let september = months[0].pointer(path).unwrap();
        let october = months[1].pointer(path).unwrap();
        assert_eq!(september["agentMinutes"], 2);
        assert_eq!(september["presentMinutes"], 2);
        assert_eq!(
            september["longestRunStartedAt"],
            "2023-09-30T23:58:00-04:00"
        );
        assert_eq!(october["agentMinutes"], 4);
        assert_eq!(october["presentMinutes"], 3);
    }
}

#[test]
fn generations_group_tiers_and_respect_non_expired_and_expired_coverage() {
    let history = History::new("generations");
    history.claude(
        1,
        false,
        "2026-02-20T09:00:00Z",
        &[("2026-02-20T09:01:00Z", "claude-opus-5")],
    );
    history.pi(
        2,
        "2026-03-01T10:00:00Z",
        &[("2026-03-01T10:01:00Z", "gpt-6")],
    );
    history.pi(
        3,
        "2026-03-14T10:00:00Z",
        &[("2026-03-14T10:01:00Z", "anthropic/claude-opus-5-6")],
    );
    history.pi(
        4,
        "2026-03-15T10:00:00Z",
        &[("2026-03-15T10:01:00Z", "anthropic/claude-opus-4.7")],
    );
    history.claude(
        5,
        false,
        "2026-03-17T09:00:00Z",
        &[("2026-03-17T09:01:00Z", "claude-fable-5-2")],
    );
    history.claude(
        6,
        false,
        "2026-03-20T09:00:00Z",
        &[
            ("2026-03-20T09:01:00Z", "claude-opus-5-5"),
            ("2026-03-20T09:02:00Z", "claude-sonnet-5-5"),
            ("2026-03-20T09:03:00Z", "claude-haiku-5-5"),
            ("2026-03-20T09:04:00Z", "claude-opus-5-6"),
        ],
    );
    history.pi(
        7,
        "2026-03-19T10:00:00Z",
        &[("2026-03-19T10:01:00Z", "anthropic/claude-sonnet-5.5")],
    );
    history.pi(
        8,
        "2026-03-23T10:00:00Z",
        &[
            ("2026-03-23T10:01:00Z", "openai/gpt-6.1-sol"),
            ("2026-03-23T10:02:00Z", "other/unknown-42.1"),
        ],
    );
    history.pi(
        9,
        "2026-03-24T10:00:00Z",
        &[("2026-03-24T10:01:00Z", "gpt-5.6-luna")],
    );

    let recap = history.scan("UTC", "2026-02-01", "2026-05-31");
    assert_eq!(recap["sources"][1]["sessionsFrom"], "2026-03-01");
    assert_eq!(
        recap["timeline"]["generations"],
        json!([
            {"family":"claude","version":"5.6","label":"Claude 5.6","firstUsed":"2026-03-14","sessions":2},
            {"family":"claude","version":"4.7","label":"Claude 4.7","firstUsed":"2026-03-15","sessions":1},
            {"family":"claude","version":"5.2","label":"Claude 5.2","firstUsed":"2026-03-17","sessions":1},
            {"family":"claude","version":"5.5","label":"Claude 5.5","firstUsed":"2026-03-19","sessions":2},
            {"family":"gpt","version":"6.1","label":"GPT 6.1","firstUsed":"2026-03-23","sessions":1},
            {"family":"gpt","version":"5.6","label":"GPT 5.6","firstUsed":"2026-03-24","sessions":1},
        ])
    );

    // An expired source in its first 14 days stays undated even if a co-used 14d source used the model later.
    let exp = History::new("generations-expired");
    write_records(
        &exp.0.join("claude/history.jsonl"),
        &[json!({"display":"older prompt","project":"/tmp/p","sessionId":"expired-0","timestamp":1769904000000_i64})],
    );
    exp.pi(
        1,
        "2026-02-20T10:00:00Z",
        &[("2026-02-20T10:01:00Z", "gpt-6")],
    );
    exp.claude(
        2,
        false,
        "2026-03-20T09:00:00Z",
        &[("2026-03-20T09:01:00Z", "claude-opus-5-8")],
    );
    exp.pi(
        3,
        "2026-03-25T10:00:00Z",
        &[("2026-03-25T10:01:00Z", "anthropic/claude-opus-5-8")],
    );
    let exp_recap = exp.scan("UTC", "2026-02-01", "2026-05-31");
    assert_eq!(exp_recap["timeline"]["generations"], json!([]));
}

#[test]
fn any_source_on_the_first_local_day_can_date_a_generation() {
    let h = History::new("same-day");
    h.claude(
        1,
        false,
        "2026-03-01T09:00:00Z",
        &[("2026-03-01T09:01:00Z", "claude-opus-4")],
    );
    h.pi(
        2,
        "2026-03-14T23:55:00Z",
        &[("2026-03-14T23:56:00Z", "anthropic/claude-opus-4.6")],
    );
    h.claude(
        3,
        false,
        "2026-03-15T09:00:00Z",
        &[("2026-03-15T09:01:00Z", "claude-sonnet-4-6")],
    );
    let recap = h.scan("Asia/Kolkata", "2026-03-01", "2026-03-31");
    assert_eq!(
        recap["timeline"]["generations"],
        json!([
            {"family":"claude","version":"4.6","label":"Claude 4.6","firstUsed":"2026-03-15","sessions":2},
        ])
    );
}

#[test]
fn a_single_response_can_date_the_start_of_a_sources_records() {
    let h = History::new("one-response");
    h.claude(1, false, "", &[("2026-03-01T09:00:00Z", "claude-opus-4")]);
    h.claude(
        2,
        false,
        "2026-03-15T09:00:00Z",
        &[("2026-03-15T09:01:00Z", "claude-sonnet-4-6")],
    );
    let recap = h.scan("UTC", "2026-03-01", "2026-03-31");
    assert_eq!(recap["sources"][0]["sessionsFrom"], "2026-03-01");
    assert_eq!(recap["totals"]["sessions"], 2);
    assert_eq!(recap["sources"][0]["sessions"], 2);
    assert_eq!(
        recap["timeline"]["generations"],
        json!([
            {"family":"claude","version":"4.6","label":"Claude 4.6","firstUsed":"2026-03-15","sessions":1},
        ])
    );
}

#[test]
fn scan_bounds_use_the_first_local_minute_when_midnight_is_skipped() {
    let model = "claude-opus-4";
    for (zone, before, after) in [
        (
            "America/Santiago",
            (
                "2024-09-07",
                "2024-09-08T03:55:00Z",
                "2024-09-08T03:59:00Z",
                "2024-09-07T23:55:00-04:00",
            ),
            (
                "2024-09-08",
                "2024-09-08T04:00:00Z",
                "2024-09-08T04:04:00Z",
                "2024-09-08T01:00:00-03:00",
            ),
        ),
        (
            "America/Toronto",
            (
                "1919-03-30",
                "1919-03-31T03:55:00Z",
                "1919-03-31T03:59:00Z",
                "1919-03-30T22:55:00-05:00",
            ),
            (
                "1919-03-31",
                "1919-03-31T04:30:00Z",
                "1919-03-31T04:34:00Z",
                "1919-03-31T00:30:00-04:00",
            ),
        ),
    ] {
        let history = History::new("scan-bounds");
        let cases = [before, after];
        for (id, &(_, prompt, reply, _)) in cases.iter().enumerate() {
            history.claude(id as u32 + 1, false, prompt, &[(reply, model)]);
        }
        for (date, _, _, start) in cases {
            let recap = history.scan(zone, date, date);
            assert_eq!(recap["totals"]["prompts"], 1, "{zone} {date}");
            assert_eq!(
                recap["rhythm"]["promptsByDay"],
                json!([{ "date": date, "prompts": 1 }])
            );
            assert_eq!(recap["agentWork"]["minutesSummed"], 5);
            assert_eq!(
                recap["timeline"]["months"][0]["all"]["longestRunStartedAt"],
                start
            );
        }
    }
}

#[test]
fn zero_and_sub_minute_runs_have_no_monthly_start() {
    let h = History::new("short-runs");
    let model = "claude-opus-4";
    h.claude(
        1,
        false,
        "2026-03-01T09:00:00Z",
        &[("2026-03-01T09:00:00Z", model)],
    );
    h.claude(
        2,
        false,
        "2026-04-01T09:00:00Z",
        &[("2026-04-01T09:00:30Z", model)],
    );
    let recap = h.scan("UTC", "2026-03-01", "2026-04-30");
    for month in recap["timeline"]["months"].as_array().unwrap() {
        for row in [&month["all"], &month["sources"]["claude-code"]] {
            assert_eq!(row["longestRunMinutes"], 0);
            assert_eq!(row["longestRunStartedAt"], Value::Null);
        }
    }
}

#[test]
fn sources_report_agent_work_from_only_when_work_is_recorded() {
    let h = History::new("source-agent-work-from");
    h.pi(
        1,
        "2026-03-05T10:00:00Z",
        &[("2026-03-05T10:05:00Z", "claude-opus-5")],
    );
    write_records(
        &h.0.join("claude/history.jsonl"),
        &[json!({
            "display": "check the expired session", "project": "/tmp/example", "sessionId": "expired-1",
            "timestamp": 1772352000000_i64
        })],
    );
    let recap = h.scan("UTC", "2026-03-01", "2026-03-31");
    let srcs = recap["sources"].as_array().unwrap();
    let cl = srcs.iter().find(|s| s["id"] == "claude-code").unwrap();
    let pi = srcs.iter().find(|s| s["id"] == "pi").unwrap();
    assert_eq!(cl["promptsFrom"], "2026-03-01");
    assert!(cl.get("agentWorkFrom").is_none(), "prompt-only source must omit agentWorkFrom");
    assert_eq!(pi["agentWorkFrom"], "2026-03-05");
}
