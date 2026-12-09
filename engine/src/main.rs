mod analysis;
mod antigravity;
mod archetype;
mod behaviour;
mod dossier;
mod authorship;
mod claude;
mod codex;
mod cursor;
mod event;
mod export;
mod gemini_cli;
mod history;
mod homes;
mod json;
mod model;
mod nfc;
mod opencode;
mod pi;
mod project;
mod recap;
mod rules;
mod ruleset;
mod sample;
mod scan;
mod session;
mod shell;
mod stamp;
mod t3;
mod time;
mod timeline;

use authorship::{Start, Tier};
use chrono::{Datelike, Local, NaiveDate};
use event::SourceId;
use std::io::{BufRead, IsTerminal, Write};
use std::path::{Component, Path, PathBuf};
use std::process::ExitCode;
use std::time::Instant;

const USAGE: &str = "usage: wrapped scan [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--tz IANA] [--claude-dir DIR]... [--codex-dir DIR]... [--pi-dir DIR]... [--session-dir DIR] [--t3-db FILE] [--only-dirs] [--import FILE]... [--imports-stdin] [--only-imports] [--salt HEX32] [--out FILE|-]
       wrapped export [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--from-ms MS --to-ms MS] [--tz IANA] [--salt HEX32] [--claude-dir DIR]... [--codex-dir DIR]... [--pi-dir DIR]... [--session-dir DIR] [--t3-db FILE] [--only-dirs] [--out FILE|-]
       wrapped validate-export FILE [--salt HEX32]
       wrapped bounds [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--tz IANA] [--each-day]
  checking: [--no-app-record] [--classification-out FILE] [--rules DIR] [--threads N] [--quiet]";

#[derive(Clone, Copy, PartialEq, Eq)]
enum Command {
    Scan,
    Export,
    ValidateExport,
    Bounds,
}

struct Args {
    command: Command,
    from: NaiveDate,
    to: NaiveDate,
    from_ms: Option<i64>,
    to_ms: Option<i64>,
    each_day: bool,
    tz: Option<String>,
    salt: Option<export::ExportSalt>,
    claude: Vec<PathBuf>,
    codex: Vec<PathBuf>,
    pi: Vec<PathBuf>,
    session_dir: Option<PathBuf>,
    t3_db: Option<PathBuf>,
    only_dirs: bool,
    imports: Vec<PathBuf>,
    imports_stdin: bool,
    only_imports: bool,
    exact_window: bool,
    out: PathBuf,
    no_app_record: bool,
    classification_out: Option<PathBuf>,
    rules: Option<PathBuf>,
    threads: Option<usize>,
    quiet: bool,
    sample: Vec<SourceId>,
    /// The person routes Pi sessions by model family: each goes to the agent whose family every call named.
    pi_family: bool,
}

fn tz_is_loadable(tz: &str) -> bool {
    if matches!(tz, "UTC" | "GMT" | "Etc/UTC" | "Etc/GMT" | "Etc/GMT+0" | "Etc/GMT-0") {
        return true;
    }
    if let Some(rest) = tz.strip_prefix("Etc/GMT") {
        if let Some(n) = rest.strip_prefix('+').or_else(|| rest.strip_prefix('-')) {
            if n.parse::<u8>().is_ok_and(|v| v <= 14) {
                return true;
            }
        }
    }
    #[cfg(unix)]
    {
        let mut dirs: Vec<PathBuf> = Vec::new();
        if let Some(tzdir) = std::env::var_os("TZDIR").filter(|v| !v.is_empty()) {
            dirs.push(PathBuf::from(tzdir));
        }
        for d in [
            "/usr/share/zoneinfo",
            "/var/db/timezone/zoneinfo",
            "/etc/zoneinfo",
            "/usr/lib/zoneinfo",
        ] {
            dirs.push(PathBuf::from(d));
        }
        for base in dirs {
            let p = base.join(tz);
            if let Ok(mut f) = std::fs::File::open(&p) {
                use std::io::Read;
                let mut magic = [0u8; 4];
                if f.read_exact(&mut magic).is_ok() && &magic == b"TZif" {
                    return true;
                }
            }
        }
        false
    }
    #[cfg(not(unix))]
    {
        false
    }
}

fn validate_iana_tz(s: &str) -> Result<String, String> {
    if s.is_empty() || s.len() > 64 || s.starts_with('/') || s.ends_with('/') || s.contains("..") {
        return Err(format!("invalid timezone {s:?}"));
    }
    let parts: Vec<&str> = s.split('/').collect();
    if parts.len() > 3
        || parts.iter().any(|p| {
            p.is_empty()
                || !p.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'+' | b'.'))
        })
    {
        return Err(format!("invalid timezone {s:?}"));
    }
    if !tz_is_loadable(s) {
        return Err(format!("timezone {s:?} could not be loaded on this machine (missing tzdata or unknown zone)"));
    }
    Ok(s.to_string())
}

fn apply_tz(tz: &str) {
    std::env::set_var("TZ", tz);
    #[cfg(unix)]
    {
        extern "C" {
            fn tzset();
        }
        unsafe { tzset() };
    }
}

#[cfg(not(windows))]
fn home() -> String {
    std::env::var("HOME").unwrap_or_else(|_| "/".into())
}

/// The profile folder, where Claude Code, Codex and T3 Code keep their homes on Windows: `USERPROFILE` first,
/// as Node's `os.homedir()` reads it; Codex asks Windows for the same folder. PowerShell and cmd set no `HOME`.
#[cfg(windows)]
fn home() -> String {
    std::env::home_dir().map_or_else(|| "C:\\".into(), |p| p.to_string_lossy().into_owned())
}

fn env_dir(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from)
}

fn test_scan_paths(args: &Args, expected: &Path) -> Result<(), &'static str> {
    if (!args.only_dirs && !args.only_imports) || !expected.is_absolute() || Path::new(&home()) != expected {
        return Err("test scans require --only-dirs (or --only-imports) and HOME set to WYWO_TEST_HOME");
    }
    let root = expected.canonicalize().map_err(|_| "WYWO_TEST_HOME must exist")?;
    let cwd = std::env::current_dir().map_err(|_| "test scans require a working directory")?;
    let session_dir = args.session_dir.as_ref().map(|p| {
        p.strip_prefix("~").map_or_else(|_| p.clone(), |rest| expected.join(rest))
    });
    let inputs = args
        .claude
        .iter()
        .chain(&args.codex)
        .chain(&args.pi)
        .chain(&session_dir)
        .chain(&args.t3_db)
        .chain(&args.imports);
    if inputs.map(|p| cwd.join(p)).any(|p| !inside_test_home(&p, &root)) {
        return Err("test scan input paths must be inside WYWO_TEST_HOME");
    }
    Ok(())
}

fn inside_test_home(path: &Path, root: &Path) -> bool {
    use std::io::ErrorKind::NotFound;
    for candidate in path.ancestors() {
        match candidate.canonicalize() {
            Ok(resolved) => return resolved.starts_with(root),
            Err(e) if e.kind() == NotFound => {
                if candidate.symlink_metadata().is_ok() || candidate.components().any(|c| c == Component::ParentDir) {
                    return false;
                }
            }
            Err(_) => return false,
        }
    }
    false
}

fn parse_args() -> Result<Args, String> {
    let mut it = std::env::args().skip(1);
    let command = match it.next().as_deref() {
        Some("scan") => Command::Scan,
        Some("export") => Command::Export,
        Some("validate-export") => Command::ValidateExport,
        Some("bounds") => Command::Bounds,
        _ => return Err(USAGE.into()),
    };
    let mut from_arg: Option<NaiveDate> = None;
    let mut to_arg: Option<NaiveDate> = None;
    let mut a = Args {
        command,
        from: NaiveDate::from_ymd_opt(2026, 1, 1).unwrap(),
        to: NaiveDate::from_ymd_opt(2026, 1, 1).unwrap(),
        from_ms: None,
        to_ms: None,
        each_day: false,
        tz: None,
        salt: None,
        claude: Vec::new(),
        codex: Vec::new(),
        pi: Vec::new(),
        session_dir: None,
        t3_db: None,
        only_dirs: false,
        imports: Vec::new(),
        imports_stdin: false,
        only_imports: false,
        exact_window: false,
        out: if command == Command::Export {
            PathBuf::from("-")
        } else {
            PathBuf::from(home()).join(".cache/agent-wrapped/recap.v1.json")
        },
        no_app_record: false,
        classification_out: None,
        rules: None,
        threads: None,
        quiet: false,
        sample: Vec::new(),
        pi_family: false,
    };
    if command == Command::ValidateExport {
        let mut target: Option<PathBuf> = None;
        while let Some(arg) = it.next() {
            match arg.as_str() {
                "--salt" => a.salt = Some(export::ExportSalt::from_hex(&it.next().ok_or("missing salt")?)?),
                _ if !arg.starts_with('-') && target.is_none() => target = Some(PathBuf::from(arg)),
                _ => return Err(format!("unknown flag {arg}\n{USAGE}")),
            }
        }
        let file = target.ok_or_else(|| format!("validate-export needs a FILE\n{USAGE}"))?;
        a.imports.push(file);
        a.only_imports = true;
        return Ok(a);
    }
    let date = |s: Option<String>| -> Result<NaiveDate, String> {
        let s = s.ok_or("missing date")?;
        NaiveDate::parse_from_str(&s, "%Y-%m-%d").map_err(|_| format!("bad date {s}"))
    };
    if command == Command::Bounds {
        while let Some(flag) = it.next() {
            match flag.as_str() {
                "--from" => from_arg = Some(date(it.next())?),
                "--to" => to_arg = Some(date(it.next())?),
                "--tz" => a.tz = Some(validate_iana_tz(&it.next().ok_or("missing timezone")?)?),
                "--each-day" => a.each_day = true,
                _ => return Err(format!("unknown flag {flag}\n{USAGE}")),
            }
        }
        if let Some(tz) = &a.tz {
            apply_tz(tz);
        }
        let today = Local::now().date_naive();
        a.to = to_arg.unwrap_or(today);
        a.from = from_arg.unwrap_or_else(|| NaiveDate::from_ymd_opt(a.to.year(), 1, 1).unwrap());
        if a.from > a.to {
            return Err("--from is after --to".into());
        }
        return Ok(a);
    }
    while let Some(flag) = it.next() {
        match flag.as_str() {
            "--from" => from_arg = Some(date(it.next())?),
            "--to" => to_arg = Some(date(it.next())?),
            "--from-ms" => {
                let raw = it.next().ok_or("missing --from-ms value")?;
                let ms: i64 = raw.parse().map_err(|_| format!("bad --from-ms {raw}"))?;
                a.from_ms = Some(ms);
            }
            "--to-ms" => {
                let raw = it.next().ok_or("missing --to-ms value")?;
                let ms: i64 = raw.parse().map_err(|_| format!("bad --to-ms {raw}"))?;
                a.to_ms = Some(ms);
            }
            "--tz" => a.tz = Some(validate_iana_tz(&it.next().ok_or("missing timezone")?)?),
            "--salt" => a.salt = Some(export::ExportSalt::from_hex(&it.next().ok_or("missing salt")?)?),
            "--claude-dir" => a.claude.push(it.next().ok_or("missing dir")?.into()),
            "--codex-dir" => a.codex.push(it.next().ok_or("missing dir")?.into()),
            "--session-dir" => a.session_dir = Some(it.next().ok_or("missing dir")?.into()),
            "--pi-dir" => a.pi.push(it.next().ok_or("missing dir")?.into()),
            "--t3-db" => a.t3_db = Some(it.next().ok_or("missing file")?.into()),
            "--only-dirs" => a.only_dirs = true,
            "--import" => a.imports.push(it.next().ok_or("missing export file")?.into()),
            "--imports-stdin" => a.imports_stdin = true,
            "--only-imports" => a.only_imports = true,
            "--exact-window" => a.exact_window = true,
            "--out" => a.out = it.next().ok_or("missing file")?.into(),
            "--no-app-record" => a.no_app_record = true,
            "--classification-out" => a.classification_out = Some(it.next().ok_or("missing file")?.into()),
            "--rules" => a.rules = Some(it.next().ok_or("missing dir")?.into()),
            "--threads" => a.threads = Some(it.next().and_then(|n| n.parse().ok()).ok_or("bad thread count")?),
            "--quiet" => a.quiet = true,
            "--sample" => a.sample.extend([SourceId::ClaudeCode, SourceId::Codex]),
            "--sample-agent" => a.sample.push(match it.next().as_deref() {
                Some("claude") => SourceId::ClaudeCode,
                Some("codex") => SourceId::Codex,
                _ => return Err("--sample-agent needs claude or codex".into()),
            }),
            "--pi-route" => a.pi_family = match it.next().as_deref() {
                Some("family") => true,
                // No Pi record names the server a call reached, so under direct no Pi session proves its route.
                Some("direct" | "off") => false,
                _ => return Err("--pi-route needs direct, family or off".into()),
            },
            _ => return Err(format!("unknown flag {flag}\n{USAGE}")),
        }
    }
    if let Some(tz) = &a.tz {
        apply_tz(tz);
    }
    let today = Local::now().date_naive();
    a.to = to_arg.unwrap_or(today);
    a.from = from_arg.unwrap_or_else(|| NaiveDate::from_ymd_opt(a.to.year(), 1, 1).unwrap());
    if a.from > a.to {
        return Err("--from is after --to".into());
    }
    match (a.from_ms, a.to_ms) {
        (Some(f), Some(t)) if f > t => return Err("--from-ms is after --to-ms".into()),
        (Some(_), None) | (None, Some(_)) => return Err("--from-ms and --to-ms must be given together".into()),
        _ => {}
    }
    if a.command == Command::Export && (!a.sample.is_empty() || !a.imports.is_empty() || a.only_imports || a.imports_stdin) {
        return Err("export does not accept --sample, --import, --imports-stdin or --only-imports".into());
    }
    if a.exact_window && (a.command != Command::Export || a.from_ms.is_none() || a.to_ms.is_none()) {
        return Err("--exact-window requires export with --from-ms and --to-ms".into());
    }
    if a.only_imports && a.imports.is_empty() && !a.imports_stdin {
        return Err("--only-imports needs at least one --import FILE or --imports-stdin".into());
    }
    if !a.sample.is_empty() && (a.out.as_os_str() != "-" || std::io::stdout().is_terminal() || a.classification_out.as_ref().is_some_and(|p| p.as_os_str() == "-")) {
        return Err("--sample needs piped recap output and no classification on stdout".into());
    }
    Ok(a)
}

fn write(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    if path.as_os_str() == "-" {
        let mut out = std::io::stdout().lock();
        out.write_all(bytes)?;
        return out.write_all(b"\n");
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(path, bytes)
}

/// One line per session: ids, rule names and counts. No text, no paths.
fn classification(ss: &[session::SessionSummary], ds: &[authorship::Decision]) -> serde_json::Value {
    let rows: Vec<serde_json::Value> = ss
        .iter()
        .zip(ds)
        .map(|(s, d)| {
            serde_json::json!({
                "source": s.source.id(),
                "sessionId": s.id,
                "kind": if d.subagent { "subagent" } else { "session" },
                "client": s.client,
                "startedBy": d.start.id(),
                "decidedBy": d.tier.id(),
                "rule": d.rule,
                "rulesStartedBy": d.rules_start.id(),
                "rulesRule": d.rules_rule,
                "appStartedBy": d.app.map(|a| a.0.id()),
                "firstWords": s.first.words,
                "firstLines": s.first.lines,
                "firstStructuredLines": s.first.structured_lines,
                "firstCallGapMs": d.first_call_gap,
                "messages": s.msgs.len(),
                "interruptions": s.interruptions.len(),
                "quoted": s.msgs.iter().filter(|m| m.quoted).count(),
                "spanMinutes": s.msgs.last().zip(s.msgs.first()).map(|(b, a)| (b.ts - a.ts) / 60_000),
                "prompts": d.prompts.len(),
                "rulesPrompts": d.rules_prompts,
                "voices": d.voices,
                "rulesVoices": d.rules_voices,
                "appVoices": d.app.map(|a| a.1),
            })
        })
        .collect();
    serde_json::json!({ "sessions": rows })
}

fn main() -> ExitCode {
    let args = match parse_args() {
        Ok(a) => a,
        Err(e) => {
            eprintln!("{e}");
            return ExitCode::from(2);
        }
    };
    if args.command != Command::Bounds {
        if let Some(expected) = env_dir("WYWO_TEST_HOME") {
            if let Err(reason) = test_scan_paths(&args, &expected) {
                eprintln!("{reason}");
                return ExitCode::from(2);
            }
        }
    }
    if args.command == Command::Bounds {
        let mut clock = time::Clock::default();
        let json = if args.each_day {
            let mut days = Vec::new();
            let mut d = args.from;
            while d <= args.to {
                let next = d.succ_opt().unwrap();
                days.push(serde_json::json!({
                    "date": d.format("%Y-%m-%d").to_string(),
                    "fromMs": clock.start_of(d),
                    "toMs": clock.start_of(next) - 1,
                }));
                d = next;
            }
            serde_json::to_vec(&days).expect("bounds serialises")
        } else {
            let next = args.to.succ_opt().unwrap();
            serde_json::to_vec(&serde_json::json!({
                "fromMs": clock.start_of(args.from),
                "toMs": clock.start_of(next) - 1,
            }))
            .expect("bounds serialises")
        };
        if let Err(e) = write(Path::new("-"), &json) {
            eprintln!("could not write bounds: {e}");
            return ExitCode::FAILURE;
        }
        return ExitCode::SUCCESS;
    }
    if args.command == Command::ValidateExport {
        let path = &args.imports[0];
        let imp = match export::read_file(path) {
            Ok(imp) => imp,
            Err(e) => {
                eprintln!("{e}");
                return ExitCode::from(2);
            }
        };
        if let Some(salt) = args.salt.as_ref() {
            if imp.salt_check != salt.check_value() {
                eprintln!(
                    "{}: export was created with a different salt (re-export with the same --export-salt / --salt, or use --host)",
                    path.display()
                );
                return ExitCode::from(2);
            }
        }
        return ExitCode::SUCCESS;
    }
    if let Err(e) = ruleset::init(args.rules.as_deref()) {
        eprintln!("bad rules: {e}");
        return ExitCode::from(2);
    }
    if let Some(n) = args.threads {
        rayon::ThreadPoolBuilder::new().num_threads(n).build_global().ok();
    }
    let t0 = Instant::now();
    let mut clock = time::Clock::default();
    let from_ms = args.from_ms.unwrap_or_else(|| clock.start_of(args.from));
    let to_ms = args.to_ms.unwrap_or_else(|| clock.start_of(args.to.succ_opt().unwrap()) - 1);
    let future_cutoff = (chrono::Utc::now() + chrono::TimeDelta::days(1)).timestamp_millis();
    let read_to = to_ms.min(future_cutoff);
    let mut validated_imports = Vec::with_capacity(args.imports.len());
    for path in &args.imports {
        match export::read_file(path) {
            Ok(imp) => validated_imports.push(imp),
            Err(e) => {
                eprintln!("{e}");
                return ExitCode::from(2);
            }
        }
    }
    if !validated_imports.is_empty() {
        let expected_check = if let Some(salt) = args.salt.as_ref() {
            Some(salt.check_value())
        } else if !args.only_imports {
            eprintln!("cannot merge exported files with a local scan without a shared --salt (pass the same --export-salt when exporting and scanning, or use --host which coordinates it automatically)");
            return ExitCode::from(2);
        } else if validated_imports.len() > 1 {
            Some(validated_imports[0].salt_check.clone())
        } else {
            None
        };
        if let Some(expected) = expected_check {
            for (path, imp) in args.imports.iter().zip(&validated_imports) {
                if imp.salt_check != expected {
                    eprintln!(
                        "{}: export was created with a different salt (re-export with the same --export-salt / --salt, or use --host)",
                        path.display()
                    );
                    return ExitCode::from(2);
                }
            }
        }
        for (path, imp) in args.imports.iter().zip(&validated_imports) {
            if let Some(reason) = export::exact_window_mismatch_reason(imp, from_ms, to_ms) {
                eprintln!("{}: {reason}", path.display());
                return ExitCode::from(2);
            }
            let narrower_dates = imp.from > args.from || imp.to < args.to;
            let narrower_ms = imp.from_ms.is_some_and(|m| m > from_ms)
                || (to_ms <= future_cutoff && imp.to_ms.is_some_and(|m| m < to_ms));
            if narrower_dates || narrower_ms {
                eprintln!(
                    "warning: import {} covers {}..{}, which is narrower than the scan period {}..{} (totals may be missing data)",
                    path.display(),
                    imp.from,
                    imp.to,
                    args.from,
                    args.to
                );
            }
        }
    }
    if args.imports_stdin && !args.only_imports && args.salt.is_none() {
        eprintln!("cannot merge exported files with a local scan without a shared --salt (pass the same --export-salt when exporting and scanning, or use --host which coordinates it automatically)");
        return ExitCode::from(2);
    }
    let stdin_thread = args.imports_stdin.then(|| {
        let mut expected_check = args
            .salt
            .as_ref()
            .map(export::ExportSalt::check_value)
            .or_else(|| validated_imports.first().map(|i| i.salt_check.clone()));
        let scan_from = args.from;
        let scan_to = args.to;
        let test_guard = env_dir("WYWO_TEST_HOME").and_then(|expected| {
            let root = expected.canonicalize().ok()?;
            let cwd = std::env::current_dir().ok()?;
            Some((root, cwd))
        });
        std::thread::spawn(move || {
            #[derive(serde::Deserialize)]
            struct StdinEntry {
                #[serde(default)]
                seq: Option<usize>,
                path: String,
            }
            let emit_skip = |path: &str, reason: &str| {
                eprintln!("import-skipped: {}", serde_json::json!({ "path": path, "reason": reason }));
            };
            let mut loaded: Vec<(usize, usize, export::ValidatedImport)> = Vec::new();
            let stdin = std::io::stdin();
            for (arrival, line) in stdin.lock().lines().enumerate() {
                let Ok(raw) = line else { break };
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let (seq, path) = if trimmed.starts_with('{') {
                    match serde_json::from_str::<StdinEntry>(trimmed) {
                        Ok(entry) => (entry.seq.unwrap_or(arrival), entry.path),
                        Err(_) => {
                            emit_skip("", "invalid import entry on stdin");
                            continue;
                        }
                    }
                } else {
                    (arrival, trimmed.to_string())
                };
                if let Some((root, cwd)) = &test_guard {
                    if !inside_test_home(&cwd.join(&path), root) {
                        emit_skip(&path, "test scan input paths must be inside WYWO_TEST_HOME");
                        continue;
                    }
                }
                let imp = match export::read_file(Path::new(&path)) {
                    Ok(imp) => imp,
                    Err(e) => {
                        let prefix = format!("{path}: ");
                        let io_prefix = format!("could not read export {path}: ");
                        let reason = e
                            .strip_prefix(&prefix)
                            .map(str::to_string)
                            .or_else(|| e.strip_prefix(&io_prefix).map(|s| format!("could not read export: {s}")))
                            .unwrap_or(e);
                        emit_skip(&path, &reason);
                        continue;
                    }
                };
                if let Some(expected) = expected_check.as_deref() {
                    if imp.salt_check != expected {
                        emit_skip(
                            &path,
                            "export was created with a different salt (re-export with the same --export-salt / --salt, or use --host)",
                        );
                        continue;
                    }
                } else {
                    expected_check = Some(imp.salt_check.clone());
                }
                if let Some(reason) = export::exact_window_mismatch_reason(&imp, from_ms, to_ms) {
                    emit_skip(&path, &reason);
                    continue;
                }
                let narrower_dates = imp.from > scan_from || imp.to < scan_to;
                let narrower_ms = imp.from_ms.is_some_and(|m| m > from_ms)
                    || (to_ms <= future_cutoff && imp.to_ms.is_some_and(|m| m < to_ms));
                if narrower_dates || narrower_ms {
                    eprintln!(
                        "warning: import {path} covers {}..{}, which is narrower than the scan period {scan_from}..{scan_to} (totals may be missing data)",
                        imp.from,
                        imp.to,
                    );
                }
                loaded.push((seq, arrival, imp));
            }
            loaded.sort_by_key(|&(seq, arrival, _)| (seq, arrival));
            loaded.into_iter().map(|(_, _, imp)| imp).collect::<Vec<_>>()
        })
    });
    let home_dir = PathBuf::from(home());
    let isolated_home = env_dir("WYWO_TEST_HOME").is_some();
    let found = if args.only_imports {
        homes::Homes::default()
    } else {
        homes::find(&homes::Search {
            home: &home_dir,
            claude_config_dir: env_dir("CLAUDE_CONFIG_DIR"),
            codex_home: env_dir("CODEX_HOME"),
            pi_agent_dir: env_dir("PI_CODING_AGENT_DIR"),
            pi_session_dir: args.session_dir.as_deref(),
            pi_session_env: env_dir("PI_CODING_AGENT_SESSION_DIR"),
            claude_dirs: &args.claude,
            codex_dirs: &args.codex,
            pi_dirs: &args.pi,
            t3_db: args.t3_db.as_deref(),
            t3_home: env_dir("T3CODE_HOME"),
            xdg_data_home: (!isolated_home).then(|| env_dir("XDG_DATA_HOME")).flatten(),
            appdata: (!isolated_home).then(|| env_dir("APPDATA")).flatten(),
            only_dirs: args.only_dirs,
        })
    };

    let for_export = args.command == Command::Export;
    let record_clip_meta = for_export && !args.exact_window;
    let need_content_digest = for_export || !validated_imports.is_empty() || args.imports_stdin;

    let t3_path = found.t3.clone().filter(|_| !args.no_app_record);
    let t3_thread = t3_path.map(|p| {
        std::thread::spawn(move || {
            let t = Instant::now();
            (t3::read(&p, from_ms, read_to), t.elapsed())
        })
    });
    let oc_thread = found.opencode.clone().map(|p| {
        std::thread::spawn(move || opencode::read_with_options(&p, from_ms, read_to, record_clip_meta))
    });
    let ag_paths = found.antigravity.clone();
    let ag_thread = (!ag_paths.is_empty()).then(|| {
        std::thread::spawn(move || antigravity::read_with_options(&ag_paths, from_ms, read_to, record_clip_meta))
    });
    let cur_thread = found.cursor.clone().map(|p| {
        std::thread::spawn(move || cursor::read_with_options(&p, from_ms, read_to, record_clip_meta))
    });
    let gem_paths = found.gemini_cli.clone();
    let gem_thread = (!gem_paths.is_empty()).then(|| {
        std::thread::spawn(move || gemini_cli::read_with_options(&gem_paths, from_ms, read_to, record_clip_meta))
    });

    let jobs = scan::discover(&found.homes, from_ms);
    let t_discover = t0.elapsed();
    let mut hist_entries = Vec::new();
    let (mut hist_lines, mut hist_bad, mut hist_local, mut hist_bytes, mut hist_files) = (0u64, 0u64, 0u64, 0u64, 0u64);
    let mut unreadable_history = 0;
    for h in &found.homes {
        if let Some(p) = &h.history {
            let r = history::read(p, h.source, from_ms, read_to);
            if r.unreadable {
                unreadable_history += 1;
                continue;
            }
            hist_files += 1;
            hist_lines += r.lines;
            hist_bad += r.bad;
            hist_local += r.local;
            hist_bytes += r.bytes;
            hist_entries.extend(r.entries);
        }
    }
    let join_t3 = |result: Option<std::thread::JoinHandle<_>>| match result.map(|h| h.join()) {
        Some(Ok((Ok(rec), d))) => (Some(rec), Some(d), None),
        Some(Ok((Err(e), d))) => (None, Some(d), Some(e)),
        Some(Err(_)) => (None, None, Some("the T3 reader stopped".to_string())),
        None => (None, None, None),
    };
    let (app_before_scan, t3_after_scan) = if args.sample.is_empty() {
        (None, t3_thread)
    } else {
        (Some(join_t3(t3_thread)), None)
    };
    let scans = scan::scan_all_with_options(
        &jobs,
        from_ms,
        read_to,
        future_cutoff,
        &args.sample,
        args.pi_family,
        app_before_scan.as_ref().and_then(|(app, _, _)| app.as_ref()),
        need_content_digest,
        record_clip_meta,
    );
    let unreadable_files = scans.unreadable + unreadable_history;
    if !scans.excluded.is_empty() {
        hist_entries.retain(|h| !scans.excluded.contains(&(h.source, h.session.clone())));
    }
    let mut sessions = scans.sessions;
    let oc = oc_thread.and_then(|h| h.join().ok());
    let (oc_bytes, oc_files, oc_home, oc_skipped, oc_truncated, oc_warning) = match oc {
        Some(r) => {
            let has = (!r.sessions.is_empty()) as u64;
            sessions.extend(r.sessions);
            (r.bytes, r.files, has, r.skipped_records, r.truncated_records, r.warning)
        }
        None => (0, 0, 0, 0, 0, None),
    };
    let ag = ag_thread.and_then(|h| h.join().ok());
    let (ag_bytes, ag_files, ag_home, ag_skipped) = match ag {
        Some(r) => {
            let has = (!r.sessions.is_empty()) as u64;
            sessions.extend(r.sessions);
            (r.bytes, r.files, has, r.skipped_records)
        }
        None => (0, 0, 0, 0),
    };
    let cur = cur_thread.and_then(|h| h.join().ok());
    let (cur_bytes, cur_files, cur_home, cur_skipped, cur_warning) = match cur {
        Some(r) => {
            let has = (!r.sessions.is_empty()) as u64;
            sessions.extend(r.sessions);
            (r.bytes, r.files, has, r.skipped_records, r.warning)
        }
        None => (0, 0, 0, 0, None),
    };
    let gem = gem_thread.and_then(|h| h.join().ok());
    let (gem_bytes, gem_files, gem_home, gem_skipped) = match gem {
        Some(r) => {
            let has = (!r.sessions.is_empty()) as u64;
            sessions.extend(r.sessions);
            (r.bytes, r.files, has, r.skipped_records)
        }
        None => (0, 0, 0, 0),
    };
    let mut skipped_records = oc_skipped + ag_skipped + cur_skipped + gem_skipped;
    let mut truncated_records = oc_truncated;
    let t_scan = t0.elapsed();

    let (mut app, t3_ms, t3_error) = app_before_scan.unwrap_or_else(|| join_t3(t3_after_scan));
    if let Some(app) = &mut app {
        app.link_pi(&scans.pi_files);
        for (_, id) in &scans.excluded {
            app.sessions.remove(&id.to_ascii_lowercase());
        }
    }
    let t_app = t0.elapsed();

    let mut home_counts = [0u64; SourceId::ALL.len()];
    let mut retentions = [None; SourceId::ALL.len()];
    for s in SourceId::ALL {
        home_counts[s as usize] = found.count(s);
        retentions[s as usize] = found.retention_days(s);
    }
    home_counts[SourceId::OpenCode as usize] = oc_home;
    home_counts[SourceId::Antigravity as usize] = ag_home;
    home_counts[SourceId::Cursor as usize] = cur_home;
    home_counts[SourceId::GeminiCli as usize] = gem_home;

    if args.command == Command::Export {
        let local_mid = export::local_machine_id(&home_dir, env_dir("XDG_CONFIG_HOME").as_deref());
        let salt = args.salt.unwrap_or_else(export::ExportSalt::random);
        let doc = export::build(export::ExportInput {
            sessions: &sessions,
            history: &hist_entries,
            app: app.as_ref(),
            excluded: &scans.excluded,
            excluded_file_ids: &scans.excluded_file_ids,
            from: args.from,
            to: args.to,
            from_ms,
            to_ms: read_to,
            exact_window: args.exact_window.then_some(export::ExportExactWindow { from_ms, to_ms }),
            home: &home(),
            machine_id: local_mid,
            salt,
            homes: home_counts,
            retention_days: retentions,
            skipped_records,
            truncated_records,
        });
        let json = serde_json::to_vec(&doc).expect("export serialises");
        let write_res = if args.out.as_os_str() == "-" {
            write(&args.out, &json)
        } else {
            export::write_private_file(&args.out, &json)
        };
        if let Err(e) = write_res {
            eprintln!("could not write the export: {e}");
            return ExitCode::FAILURE;
        }
        return ExitCode::SUCCESS;
    }

    let stdin_wait_start = Instant::now();
    if let Some(handle) = stdin_thread {
        if let Ok(stdin_imports) = handle.join() {
            validated_imports.extend(stdin_imports);
        }
    }
    let stdin_wait = stdin_wait_start.elapsed();

    let mut machine_ids: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut t3_homes = (!args.only_imports && app.is_some()) as u64;
    let mut excluded = scans.excluded;
    if !validated_imports.is_empty() {
        let mut seen_machines: std::collections::HashSet<String> = std::collections::HashSet::new();
        if !args.only_imports {
            let local_mid = export::local_machine_id(&home_dir, env_dir("XDG_CONFIG_HOME").as_deref());
            machine_ids.insert(local_mid.clone());
            seen_machines.insert(local_mid);
        }
        for imp in &validated_imports {
            machine_ids.insert(imp.machine_id.clone());
        }
        if let Some(salt) = args.salt.as_ref() {
            if !args.only_imports {
                export::salt_local_state(&mut sessions, &mut hist_entries, &mut excluded, &scans.excluded_file_ids, app.as_mut(), &home(), salt);
            }
        }
        let mut state = export::MergeState {
            sessions,
            history: hist_entries,
            app,
            excluded,
            home_counts,
            t3_homes,
            retentions,
            skipped_records,
            truncated_records,
            seen_machines,
            case_folding: !args.only_imports && cfg!(any(target_os = "macos", target_os = "windows")),
        };
        export::merge(&mut state, validated_imports, from_ms, read_to);
        sessions = state.sessions;
        hist_entries = state.history;
        app = state.app;
        home_counts = state.home_counts;
        t3_homes = state.t3_homes;
        retentions = state.retentions;
        skipped_records = state.skipped_records;
        truncated_records = state.truncated_records;
    }

    let outcome = authorship::decide(authorship::Input { sessions: &sessions, history: hist_entries, app: app.as_ref() });
    if sessions.iter().any(|s| s.precomputed_project.is_some()) {
        project::reconcile_dir_projects(&mut sessions, &outcome.decisions);
    }
    let t_decide = t0.elapsed();

    let bytes_on_disk = scans.bytes + hist_bytes + oc_bytes + ag_bytes + cur_bytes + gem_bytes;
    let n_files = scans.files + hist_files + oc_files + ag_files + cur_files + gem_files;
    let homes_found = home_counts.iter().fold(0u64, |acc, &n| acc.saturating_add(n)).saturating_add(t3_homes);
    let machines_count = machine_ids.len() as u64;
    let empty_worktrees = std::collections::HashMap::new();
    let (recap, extra) = analysis::build(analysis::Input {
        sessions: &sessions,
        decisions: &outcome.decisions,
        orphan_prompts: &outcome.orphan_prompts,
        orphan_folders: &outcome.orphan_folders,
        orphan_labels: &outcome.orphan_labels,
        from: args.from,
        to: args.to,
        home: home(),
        engine: recap::Engine {
            version: env!("CARGO_PKG_VERSION").into(),
            scan_ms: 0,
            bytes_read: bytes_on_disk,
            files_read: n_files,
            homes_found,
            machines: (machines_count > 1).then_some(machines_count),
        },
        homes: home_counts,
        retention_days: retentions,
        t3_homes,
        worktree_roots: app.as_ref().map_or(&empty_worktrees, |a| &a.worktree_roots),
        presence_window_minutes: analysis::PRESENCE_WINDOW_MINUTES,
        skipped_records,
        truncated_records,
    });
    let t_analysis = t0.elapsed();
    let mut recap = recap;
    recap.engine.scan_ms = t_analysis.as_millis() as u64;

    let json = if let Some(sample) = scans.sample {
        #[derive(serde::Serialize)]
        struct ScanOutput<'a> {
            recap: &'a recap::Recap,
            sample: Vec<sample::Snippet>,
            dossiers: Vec<dossier::Dossier>,
        }
        let rows = sample.finish(found.t3.as_deref().zip(app.as_ref()), &sessions, &args.sample);
        let dossiers = dossier::dossiers(&sessions, &outcome.decisions, &extra.behaviour, &args.sample, args.pi_family, &mut time::Clock::default());
        serde_json::to_vec(&ScanOutput { recap: &recap, sample: rows, dossiers })
    } else {
        serde_json::to_vec_pretty(&recap)
    }.expect("recap serialises");
    if let Err(e) = write(&args.out, &json) {
        eprintln!("could not write the recap: {e}");
        return ExitCode::FAILURE;
    }
    if let Some(path) = &args.classification_out {
        let doc = classification(&sessions, &outcome.decisions);
        if let Err(e) = write(path, &serde_json::to_vec(&doc).expect("classification serialises")) {
            eprintln!("could not write the classification: {e}");
            return ExitCode::FAILURE;
        }
    }
    let t_total = t0.elapsed();
    if let Some(e) = &t3_error {
        eprintln!("T3 Code's record was not read: {e}");
    }
    if let Some(e) = &oc_warning {
        eprintln!("{e}");
    }
    if let Some(e) = &cur_warning {
        eprintln!("{e}");
    }
    if scans.future > 0 {
        eprintln!("skipped {} future records (dated more than 24 hours after scan start)", scans.future);
    }
    if unreadable_files > 0 {
        eprintln!("skipped {unreadable_files} unreadable files");
    }
    if skipped_records > 0 {
        eprintln!("skipped {skipped_records} oversized records (marked coverage partial)");
    }
    if truncated_records > 0 {
        eprintln!("truncated {truncated_records} oversized text records at adapter cap");
    }
    if args.imports_stdin {
        let local_ms = t_analysis.saturating_sub(stdin_wait).as_millis() as u64;
        eprintln!("local-scan-ms: {local_ms}");
    }
    if args.quiet {
        return ExitCode::SUCCESS;
    }

    let decoded: u64 = sessions.iter().map(|s| s.counts.decoded_bytes).sum();
    let lines: u64 = sessions.iter().map(|s| s.counts.lines).sum();
    let bad: u64 = sessions.iter().map(|s| s.counts.bad).sum();
    eprintln!(
        "homes: claude-code {}  codex {}  pi {}  oh-my-pi {}  t3 {}   files {n_files}  on disk {:.2} GB  decoded {:.2} GB  lines {lines}  unreadable lines {bad}",
        found.count(SourceId::ClaudeCode),
        found.count(SourceId::Codex),
        found.count(SourceId::Pi),
        found.count(SourceId::OhMyPi),
        app.is_some() as u8,
        bytes_on_disk as f64 / 1e9,
        decoded as f64 / 1e9
    );
    let ds = &outcome.decisions;
    let mut tiers: std::collections::BTreeMap<(&str, &str, &str), u64> = Default::default();
    for d in ds {
        *tiers.entry((if d.subagent { "subagent" } else { "session" }, d.start.id(), d.tier.id())).or_insert(0) += 1;
    }
    eprintln!("sessions by kind, start and tier: {tiers:?}");
    let mut rules_used: std::collections::BTreeMap<&str, u64> = Default::default();
    for d in ds.iter().filter(|d| !d.subagent) {
        *rules_used.entry(d.rule).or_insert(0) += 1;
    }
    eprintln!("top-level sessions by deciding rule: {rules_used:?}");
    let st = &outcome.stats;
    eprintln!(
        "history: {hist_files} files, {hist_lines} lines, {hist_bad} unreadable, {hist_local} local commands; {} entries: {} covered by a transcript, {} in the app record, {} prompts without a session, dropped by rule {:?}",
        st.history_entries, st.history_covered, st.history_in_app_record, st.history_prompts, st.history_dropped
    );
    if let Some(a) = &app {
        eprintln!(
            "t3: {} threads, {} sessions in the record: {} matched to a transcript, {} imported (left to the rules), {} not on disk ({} prompts), {} unplaced prompts",
            a.threads,
            a.sessions.len(),
            st.app_sessions_matched,
            st.app_sessions_imported,
            st.app_sessions_off_disk,
            st.app_prompts_off_disk,
            st.app_unplaced_prompts
        );
        eprintln!("t3 query times (ms): {:?}", a.timings);
        let sc = authorship::score(ds);
        eprintln!(
            "rules alone against the app record, {} sessions: started by a person tp {} fp {} fn {} tn {} unknown(person {} agent {})  precision {:.3} recall {:.3}",
            sc.sessions, sc.tp, sc.fp, sc.fn_, sc.tn, sc.unknown_person, sc.unknown_agent, sc.precision(), sc.recall()
        );
        eprintln!(
            "  messages: app person {} agent {}; rules person {} agent {} uncertain {}; rules prompts beyond the app's person count {}",
            sc.app_person, sc.app_agent, sc.rules_voices[0], sc.rules_voices[1], sc.rules_voices[2], sc.rules_person_beyond_app
        );
        for ((rule, said, truth), n) in &sc.by_rule {
            eprintln!("  {rule:<40} rules {said:<7} record {truth:<7} {n}");
        }
    }
    let r = &recap;
    eprintln!(
        "prompts {} ({} with a session, {} without)  sessions {} (+{} subagents, {} started by agents, {} unknown)  duplicate messages {}",
        r.totals.prompts,
        extra.prompts_with_session,
        r.coverage.prompts_without_session,
        r.totals.sessions,
        r.totals.subagent_sessions,
        r.totals.agent_started_sessions,
        ds.iter().filter(|d| !d.subagent && d.start == Start::Unknown).count(),
        st.duplicate_messages
    );
    if let Some((kinds, gaps)) = &extra.longest_run_records {
        eprintln!("longest run: {} records {kinds:?}, longest gaps (min) {gaps:?}", r.agent_work.longest_run.source);
    }
    eprintln!(
        "agent minutes {}  alone {}  overnight {}  summed {}  alone by presence window {:?}",
        r.agent_work.minutes, r.agent_work.minutes_alone, r.agent_work.minutes_alone_overnight, r.agent_work.minutes_summed, extra.alone_by_window
    );
    eprintln!(
        "voices: person {} agent {} uncertain {} app-record share {}  corrections {}  interruptions {}  peak {} at once  deepest {}  app-record sessions {}",
        r.voices.person,
        r.voices.agent,
        r.voices.uncertain,
        r.voices.app_record_share,
        r.trust.corrections.count,
        r.trust.interruptions.count,
        r.fleet.peak_parallel.sessions,
        r.fleet.deepest_delegation,
        ds.iter().filter(|d| d.tier == Tier::AppRecord).count()
    );
    eprintln!(
        "timings  discover {} ms  history+scan {} ms  t3 {} ms (wait {} ms)  decide {} ms  analysis {} ms  total {} ms",
        t_discover.as_millis(),
        (t_scan - t_discover).as_millis(),
        t3_ms.map_or(0, |d| d.as_millis()),
        (t_app - t_scan).as_millis(),
        (t_decide - t_app).as_millis(),
        (t_analysis - t_decide).as_millis(),
        t_total.as_millis()
    );
    ExitCode::SUCCESS
}
