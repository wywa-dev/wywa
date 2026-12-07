use super::{folder, inside, transcript_folder, Home, Search, SourceId};
use std::path::{Path, PathBuf};

fn setting(root: &Path) -> Option<PathBuf> {
    #[derive(serde::Deserialize)]
    struct Settings {
        #[serde(rename = "sessionDir")]
        dir: PathBuf,
    }
    let file = root.join("settings.json");
    if !file.symlink_metadata().ok()?.is_file() {
        return None;
    }
    let bytes = std::fs::read(file).ok()?;
    let path = serde_json::from_slice::<Settings>(&bytes).ok()?.dir;
    (!path.as_os_str().is_empty()).then_some(path)
}

/// The session folders of every Pi extension that keeps subagents under `state/<extension>/subagents`: `sessions/`,
/// and `v2/tasks/*/session/` for retained workers. A folder laid out any other way adds nothing.
fn workers(agent: &Path) -> Vec<PathBuf> {
    let mut transcripts = Vec::new();
    let Some(state) = folder(agent, "state") else { return transcripts };
    let Ok(entries) = std::fs::read_dir(&state) else { return transcripts };
    let mut extensions: Vec<_> = entries.flatten().map(|e| e.file_name()).collect();
    extensions.sort();
    for name in extensions {
        // cli/lib/pi-homes.js reads folder names as UTF-8, and a name that is not becomes a path that is not there; the
        // engine skips those names too, so the two find the same folders.
        if name.to_str().is_none() {
            continue;
        }
        let root = state.join(name).join("subagents");
        if !root.is_dir() || !inside(&state, &root) {
            continue;
        }
        transcripts.extend(transcript_folder(&root, "sessions"));
        let tasks = folder(&root, "v2").and_then(|v2| transcript_folder(&v2, "tasks"));
        if let Some(tasks) = tasks.and_then(|p| std::fs::read_dir(p).ok()) {
            for task in tasks.flatten() {
                if task.file_type().is_ok_and(|t| t.is_dir() || t.is_symlink() && task.file_name().as_encoded_bytes().starts_with(b"sa-")) {
                    transcripts.extend(transcript_folder(&task.path(), "session"));
                }
            }
        }
    }
    transcripts
}

/// One Pi home from its transcript folders, `stores` being those that are ordinary session stores, merged with any
/// home already found that shares a folder with it.
fn add(homes: &mut Vec<Home>, source: SourceId, dirs: impl IntoIterator<Item = PathBuf>, stores: impl IntoIterator<Item = PathBuf>) {
    let mut transcripts: Vec<_> = dirs.into_iter().collect();
    let mut stores: Vec<_> = stores.into_iter().collect();
    let keys: std::collections::HashSet<_> = transcripts.iter().filter_map(|p| p.canonicalize().ok()).collect();
    if transcripts.is_empty() {
        return;
    }
    homes.retain(|h| {
        if h.source != source || !h.transcripts.iter().filter_map(|p| p.canonicalize().ok()).any(|key| keys.contains(&key)) {
            return true;
        }
        transcripts.extend(h.transcripts.iter().cloned());
        stores.extend(h.stores.iter().cloned());
        false
    });
    transcripts.sort();
    transcripts.dedup();
    stores.sort();
    stores.dedup();
    homes.push(Home { source, transcripts, history: None, retention_days: None, stores });
}

fn expand(dir: &Path, home: &Path) -> Option<PathBuf> {
    let path = dir.strip_prefix("~").map_or_else(|_| dir.to_owned(), |rest| home.join(rest));
    path.is_dir().then_some(path)
}

fn archive_folders(agent: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(agent) else { return Vec::new() };
    let mut names: Vec<_> = entries.flatten().map(|e| e.file_name()).collect();
    names.sort();
    names
        .into_iter()
        .filter_map(|name| {
            let s = name.to_str()?;
            s.starts_with("sessions-archive-").then(|| transcript_folder(agent, s)).flatten()
        })
        .collect()
}

fn pi_dir_source(dir: &Path) -> SourceId {
    if crate::pi::is_omp_store(dir)
        || dir.components().collect::<Vec<_>>().windows(2).any(|w| w[0].as_os_str() == ".omp" && w[1].as_os_str() == "agent")
    {
        SourceId::OhMyPi
    } else {
        SourceId::Pi
    }
}

pub(super) fn find(a: &Search) -> Vec<Home> {
    let mut homes = Vec::new();
    for dir in a.pi_dirs {
        let nested = transcript_folder(dir, "agent");
        let agent = nested.as_deref().unwrap_or(dir);
        let mut roots = workers(agent);
        let archives = archive_folders(agent);
        let mut stores = Vec::new();
        if nested.is_some() || !roots.is_empty() || !archives.is_empty() || agent.join("sessions").exists() || agent.join("settings.json").exists() {
            stores.extend(transcript_folder(agent, "sessions"));
            stores.extend(archives);
            roots.extend(stores.iter().cloned());
        } else if dir.is_dir() {
            roots.push(dir.clone());
        }
        add(&mut homes, pi_dir_source(agent), roots, stores);
    }
    if a.only_dirs {
        let store = a.pi_session_dir.and_then(|p| expand(p, a.home));
        let src = store.as_deref().map_or(SourceId::Pi, pi_dir_source);
        add(&mut homes, src, store.clone(), store);
    } else {
        let agent = match &a.pi_agent_dir {
            Some(named) => expand(named, a.home),
            None => transcript_folder(a.home, ".pi/agent"),
        };
        let configured = a.pi_session_dir.map(Path::to_owned)
            .or_else(|| a.pi_session_env.clone())
            .or_else(|| agent.as_deref().and_then(setting));
        let mut stores: Vec<_> = configured.as_deref().and_then(|p| expand(p, a.home)).into_iter().collect();
        let mut roots = Vec::new();
        if let Some(agent) = agent {
            stores.extend(transcript_folder(&agent, "sessions"));
            stores.extend(archive_folders(&agent));
            roots.extend(workers(&agent));
        }
        roots.extend(stores.iter().cloned());
        add(&mut homes, SourceId::Pi, roots, stores);
        if a.pi_agent_dir.is_none() {
            if let Some(omp) = transcript_folder(a.home, ".omp/agent") {
                let mut omp_stores: Vec<_> = transcript_folder(&omp, "sessions").into_iter().collect();
                omp_stores.extend(archive_folders(&omp));
                let mut omp_roots = workers(&omp);
                omp_roots.extend(omp_stores.iter().cloned());
                add(&mut homes, SourceId::OhMyPi, omp_roots, omp_stores);
            }
        }
    }
    homes
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn discovered_pi_stores_keep_old_sessions_and_respect_directory_precedence() {
        let home = std::env::temp_dir().join(format!("wrapped-pi-discovery-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        for dir in [".pi/agent/sessions", "named/sessions", "configured", "override", "flag"] {
            fs::create_dir_all(home.join(dir)).unwrap();
        }
        fs::write(home.join("named/settings.json"), r#"{"sessionDir":"~/configured"}"#).unwrap();
        let search = |named: bool, env: Option<&str>, flag: Option<&str>| {
            let mut roots: Vec<_> = find(&Search {
                home: &home,
                claude_config_dir: None,
                codex_home: None,
                claude_dirs: &[],
                codex_dirs: &[],
                pi_dirs: &[],
                pi_agent_dir: named.then(|| home.join("named")),
                pi_session_dir: flag.map(Path::new),
                pi_session_env: env.map(PathBuf::from),
                t3_db: None,
                t3_home: None,
                xdg_data_home: None,
                appdata: None,
                only_dirs: false,
            }).into_iter().flat_map(|h| h.transcripts).collect();
            roots.sort();
            roots
        };
        assert_eq!(search(false, None, None), [home.join(".pi/agent/sessions")]);
        assert_eq!(search(true, None, None), [home.join("configured"), home.join("named/sessions")]);
        assert_eq!(search(true, Some("~/override"), None), [home.join("named/sessions"), home.join("override")]);
        assert_eq!(search(true, Some("~/override"), Some("~/flag")), [home.join("flag"), home.join("named/sessions")]);
        fs::create_dir_all(home.join(".omp/agent/sessions")).unwrap();
        assert_eq!(search(false, None, None), [home.join(".omp/agent/sessions"), home.join(".pi/agent/sessions")]);
        fs::remove_dir_all(&home).unwrap();
    }
}
