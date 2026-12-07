//! Finds the agent homes on this machine instead of assuming them:
//! `CLAUDE_CONFIG_DIR`, `~/.claude` and every `~/.claude-*` that holds
//! `projects/` or `history.jsonl`; `CODEX_HOME`, `~/.codex` and every
//! `~/.codex-*` that holds `sessions/`; and T3 Code's database, under
//! `T3CODE_HOME` or `~/.t3`.

mod pi;

use crate::event::SourceId;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

pub struct Home {
    pub source: SourceId,
    /// Folders of session files.
    pub transcripts: Vec<PathBuf>,
    pub history: Option<PathBuf>,
    /// Days the client keeps session records, by its own settings.
    pub retention_days: Option<u64>,
    /// Pi's ordinary session stores among `transcripts`, as against worker folders and folders named directly: a
    /// session file directly in one is the person's own, whatever else links to it.
    pub stores: Vec<PathBuf>,
}

/// Claude Code deletes transcripts older than `cleanupPeriodDays`, 30 unless
/// its `settings.json` says otherwise. Only that one key is read.
const CLAUDE_DEFAULT_RETENTION_DAYS: u64 = 30;

fn claude_retention(home: &Path) -> u64 {
    let settings = home.join("settings.json");
    std::fs::metadata(&settings).ok().filter(|m| m.is_file())
        .and_then(|_| std::fs::read(settings).ok())
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
        .and_then(|v| v.get("cleanupPeriodDays")?.as_u64())
        .unwrap_or(CLAUDE_DEFAULT_RETENTION_DAYS)
}

#[derive(Default)]
pub struct Homes {
    pub homes: Vec<Home>,
    pub t3: Option<PathBuf>,
    pub opencode: Option<PathBuf>,
    pub antigravity: Vec<PathBuf>,
    pub cursor: Option<PathBuf>,
    pub gemini_cli: Vec<PathBuf>,
}

impl Homes {
    pub fn count(&self, source: SourceId) -> u64 {
        self.homes.iter().filter(|h| h.source == source).count() as u64
    }

    /// The shortest retention among this source's homes that hold session
    /// files: the one that decides how much agent work is gone.
    pub fn retention_days(&self, source: SourceId) -> Option<u64> {
        self.homes.iter().filter(|h| h.source == source && !h.transcripts.is_empty()).filter_map(|h| h.retention_days).min()
    }
}

fn inside(root: &Path, path: &Path) -> bool {
    root.canonicalize().ok().zip(path.canonicalize().ok()).is_some_and(|(root, target)| target.starts_with(root))
}

fn file(root: &Path, name: &str) -> Option<PathBuf> {
    let p = root.join(name);
    (p.is_file() && inside(root, &p)).then_some(p)
}

fn folder(root: &Path, name: &str) -> Option<PathBuf> {
    let p = root.join(name);
    (p.is_dir() && inside(root, &p)).then_some(p)
}

fn transcript_folder(home: &Path, name: &str) -> Option<PathBuf> {
    let path = home.join(name);
    path.is_dir().then_some(path)
}

fn prompt_history(home: &Path) -> Option<PathBuf> {
    let path = home.join("history.jsonl").canonicalize().ok()?;
    (path.extension().is_some_and(|e| e == "jsonl") && path.is_file()).then_some(path)
}

/// A Claude Code home, or a folder of its session files when named by a flag.
fn claude_home(dir: &Path, explicit: bool) -> Option<Home> {
    let transcripts: Vec<_> = transcript_folder(dir, "projects").into_iter().collect();
    let history = prompt_history(dir);
    if !transcripts.is_empty() || history.is_some() {
        return Some(Home { source: SourceId::ClaudeCode, transcripts, history, retention_days: Some(claude_retention(dir)), stores: Vec::new() });
    }
    if !explicit || !dir.is_dir() {
        return None;
    }
    let home = (dir.file_name()? == "projects").then(|| dir.parent()).flatten();
    let history = home.and_then(prompt_history);
    let retention_days = Some(claude_retention(home.unwrap_or(dir)));
    Some(Home { source: SourceId::ClaudeCode, transcripts: vec![dir.to_path_buf()], history, retention_days, stores: Vec::new() })
}

/// A Codex home, or a folder of its rollout files when named by a flag.
fn codex_home(dir: &Path, explicit: bool, allow_archive_only: bool) -> Option<Home> {
    let sessions = transcript_folder(dir, "sessions");
    let archive = transcript_folder(dir, "archived_sessions");
    let history = prompt_history(dir);
    if sessions.is_some() || (allow_archive_only && (archive.is_some() || history.is_some())) {
        let transcripts = sessions.into_iter().chain(archive).collect();
        return Some(Home { source: SourceId::Codex, transcripts, history, retention_days: None, stores: Vec::new() });
    }
    if !explicit || !dir.is_dir() {
        return None;
    }
    let mut transcripts = vec![dir.to_path_buf()];
    let mut history = None;
    if dir.file_name()? == "sessions" {
        if let Some(parent) = dir.parent() {
            transcripts.extend(transcript_folder(parent, "archived_sessions"));
            history = prompt_history(parent);
        }
    }
    Some(Home { source: SourceId::Codex, transcripts, history, retention_days: None, stores: Vec::new() })
}

fn dotted(home: &Path, prefix: &str) -> Vec<PathBuf> {
    let Ok(rd) = std::fs::read_dir(home) else { return Vec::new() };
    let mut out: Vec<PathBuf> = rd
        .flatten()
        .filter(|e| {
            let n = e.file_name();
            let n = n.to_string_lossy();
            n == prefix || n.strip_prefix(prefix).is_some_and(|r| r.starts_with('-'))
        })
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    out.sort();
    out
}

/// T3 Code's home as T3 Code reads `T3CODE_HOME`: trimmed, with `~` for the home folder, and unset when blank.
fn t3_home(raw: &Path, home: &Path) -> Option<PathBuf> {
    let Some(s) = raw.to_str() else { return Some(raw.to_path_buf()) };
    match s.trim() {
        "" => None,
        "~" => Some(home.to_path_buf()),
        s => Some(s.strip_prefix("~/").or_else(|| s.strip_prefix("~\\")).map_or_else(|| PathBuf::from(s), |r| home.join(r))),
    }
}

pub struct Search<'a> {
    pub home: &'a Path,
    pub claude_config_dir: Option<PathBuf>,
    pub codex_home: Option<PathBuf>,
    pub claude_dirs: &'a [PathBuf],
    pub pi_dirs: &'a [PathBuf],
    pub pi_agent_dir: Option<PathBuf>,
    pub pi_session_dir: Option<&'a Path>,
    pub pi_session_env: Option<PathBuf>,
    pub codex_dirs: &'a [PathBuf],
    pub t3_db: Option<&'a Path>,
    pub t3_home: Option<PathBuf>,
    pub xdg_data_home: Option<PathBuf>,
    pub appdata: Option<PathBuf>,
    pub only_dirs: bool,
}

pub fn find(a: &Search) -> Homes {
    let mut out = Homes::default();
    let mut transcripts = HashSet::new();
    let mut histories = HashSet::new();
    let mut add = |h: Option<Home>, out: &mut Homes| {
        let Some(mut h) = h else { return };
        h.transcripts.retain(|path| path.canonicalize().is_ok_and(|key| transcripts.insert((h.source, key))));
        h.history = h.history.filter(|path| histories.insert((h.source, path.clone())));
        if !h.transcripts.is_empty() || h.history.is_some() {
            out.homes.push(h);
        }
    };
    for d in a.claude_dirs {
        add(claude_home(d, true), &mut out);
    }
    for d in a.codex_dirs {
        add(codex_home(d, true, true), &mut out);
    }
    if !a.only_dirs {
        let claude = a.claude_config_dir.iter().cloned().chain(dotted(a.home, ".claude"));
        for d in claude {
            add(claude_home(&d, false), &mut out);
        }
        let default_codex = a.home.join(".codex");
        let codex = a.codex_home.iter().cloned().chain(dotted(a.home, ".codex"));
        for d in codex {
            let named = a.codex_home.as_ref() == Some(&d) || d == default_codex;
            add(codex_home(&d, false, named), &mut out);
        }
    }
    out.homes.extend(pi::find(a));
    out.t3 = match a.t3_db {
        Some(p) => Some(p.to_path_buf()),
        None if !a.only_dirs => {
            let name = "userdata/statev2.sqlite";
            a.t3_home.as_deref().and_then(|h| t3_home(h, a.home)).and_then(|h| file(&h, name))
                .or_else(|| folder(a.home, ".t3").and_then(|h| file(&h, name)))
        }
        None => None,
    };
    out.opencode = if !a.only_dirs {
        crate::opencode::discover(a.home, a.xdg_data_home.as_deref())
    } else {
        None
    };
    if !a.only_dirs {
        let t3_userdata = out.t3.as_deref().and_then(Path::parent);
        out.antigravity = crate::antigravity::discover(a.home, t3_userdata);
        out.cursor = crate::cursor::discover(a.home, a.appdata.as_deref());
        out.gemini_cli = crate::gemini_cli::discover(a.home);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn finds_every_home_once() {
        let root = std::env::temp_dir().join(format!("wrapped-homes-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        for d in [".claude/projects", ".claude-work/projects", ".claude-empty", ".codex/sessions", ".codex/archived_sessions", ".codex-old/sessions", ".codexbar", "elsewhere/projects", ".t3/userdata"] {
            fs::create_dir_all(root.join(d)).unwrap();
        }
        fs::write(root.join(".claude/history.jsonl"), "").unwrap();
        fs::write(root.join(".claude/settings.json"), r#"{"cleanupPeriodDays": 90}"#).unwrap();
        fs::write(root.join(".claude-work/settings.json"), r#"{"cleanupPeriodDays": 14, "env": {}}"#).unwrap();
        fs::write(root.join(".claude.json"), "{}").unwrap();
        fs::write(root.join(".t3/userdata/statev2.sqlite"), "").unwrap();
        let ask = |dirs: &[PathBuf], only: bool| {
            find(&Search {
                home: &root,
                claude_config_dir: Some(root.join(".claude")),
                codex_home: None, pi_dirs: &[], pi_agent_dir: None, pi_session_dir: None, pi_session_env: None,
                claude_dirs: dirs,
                codex_dirs: &[],
                t3_db: None,
                t3_home: None,
                xdg_data_home: None,
                appdata: None,
                only_dirs: only,
            })
        };
        let h = ask(&[root.join("elsewhere/projects")], false);
        assert_eq!((h.count(SourceId::ClaudeCode), h.count(SourceId::Codex)), (3, 2));
        assert!(h.t3.is_some());
        assert_eq!(h.retention_days(SourceId::ClaudeCode), Some(14), "the shortest wins; a home with no settings keeps 30");
        assert_eq!(h.retention_days(SourceId::Codex), None);
        let codex = h.homes.iter().find(|x| x.source == SourceId::Codex && x.history.is_none() && x.transcripts.len() == 2).is_some();
        assert!(codex, "~/.codex reads sessions and archived_sessions");
        let only = ask(&[root.join("elsewhere/projects")], true);
        assert_eq!((only.homes.len(), only.t3.is_none()), (1, true));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn t3code_home_names_the_database() {
        let root = std::env::temp_dir().join(format!("wrapped-t3home-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let home = root.join("home");
        let db = |h: &Path| h.join("userdata/statev2.sqlite");
        for h in [home.join(".t3"), root.join("t3 elsewhere"), home.join("t3-tilde")] {
            fs::create_dir_all(h.join("userdata")).unwrap();
            fs::write(db(&h), "").unwrap();
        }
        fs::create_dir_all(root.join("empty")).unwrap();
        let ask = |t3_home: Option<PathBuf>, only_dirs: bool| {
            find(&Search { home: &home, claude_config_dir: None, codex_home: None, pi_dirs: &[], pi_agent_dir: None, pi_session_dir: None, pi_session_env: None, claude_dirs: &[], codex_dirs: &[], t3_db: None, t3_home, xdg_data_home: None, appdata: None, only_dirs }).t3
        };
        assert_eq!(ask(Some(root.join("t3 elsewhere")), false), Some(db(&root.join("t3 elsewhere"))));
        assert_eq!(ask(Some(" ~/t3-tilde ".into()), false), Some(db(&home.join("t3-tilde"))), "trimmed, ~ is the home, as T3 Code reads it");
        assert_eq!(ask(Some("~\\t3-tilde".into()), false), Some(db(&home.join("t3-tilde"))));
        assert_eq!(ask(Some(root.join("empty")), false), Some(db(&home.join(".t3"))), "a T3 home with no database leaves ~/.t3's");
        assert_eq!(ask(Some("  ".into()), false), Some(db(&home.join(".t3"))));
        assert_eq!(ask(None, false), Some(db(&home.join(".t3"))));
        assert_eq!(ask(Some(root.join("t3 elsewhere")), true), None, "--only-dirs reads no T3CODE_HOME");
        let _ = fs::remove_dir_all(&root);
    }
}
