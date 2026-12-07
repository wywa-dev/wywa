use crate::authorship::Decision;
use crate::event::hash;
use crate::recap::{ProjectUsage, Shipping, ToolUse};
use crate::ruleset::TOOL_KINDS;
use crate::session::SessionSummary;
use std::borrow::Cow;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Component, Path, PathBuf};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProjectRef {
    /// Canonical repository identity, used for attribution, source allowlisting, and file dedup.
    pub key: String,
    /// Display label shown in recap output.
    pub label: String,
    /// Display group shared by sibling runtime workspaces (merged locally for display and counted once in `totals.projects`, never merged in smarter-mode packs).
    pub group: Option<String>,
    /// True only for inferred non-project buckets (`~`, `tmp`, `other`, or container-collapsed folders).
    pub bucket: bool,
}

#[derive(Clone, Copy)]
enum Label<'a> {
    Folder(&'a str),
    Git {
        name: &'a str,
        key: &'a str,
        root: Option<&'a str>,
    },
    Worktree {
        name: &'a str,
        root: &'a str,
    },
    /// Runtime-ID directory (e.g. `<app>/Agents/agent-<uuid>`): displays `<app>` but keeps an
    /// isolated canonical key under the runtime directory so it never merges with `<app>`.
    Isolated {
        name: &'a str,
        root: &'a str,
        group: Option<&'a str>,
    },
    Fixed(&'a str),
}

#[cfg(test)]
impl<'a> Label<'a> {
    fn name(self) -> &'a str {
        match self {
            Self::Folder(name)
            | Self::Git { name, .. }
            | Self::Worktree { name, .. }
            | Self::Isolated { name, .. }
            | Self::Fixed(name) => name,
        }
    }
}

#[derive(Default)]
struct Folder<'a> {
    name: Option<&'a str>,
    inferred_sessions: usize,
    git: HashMap<(&'a str, &'a str), usize>,
}

impl<'a> Folder<'a> {
    fn git_info(&self) -> Option<(&'a str, &'a str)> {
        (self.git.len() == 1).then(|| *self.git.keys().next().unwrap())
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Project<'a> {
    Folder(&'a str),
    Git(&'a str),
}

fn is_t3_tracked(idx: usize, decisions: &[Decision]) -> bool {
    let mut cur = Some(idx);
    for _ in 0..16 {
        let Some(i) = cur else { return false };
        if decisions[i].app.is_some() {
            return true;
        }
        cur = decisions[i].parent;
    }
    false
}

fn resolve_worktree_root<'a>(
    cwd: &str,
    worktree_roots: &'a HashMap<String, String>,
) -> Option<&'a str> {
    if worktree_roots.is_empty() {
        return None;
    }
    worktree_roots.get(folder_key(cwd).as_ref()).map(String::as_str)
}

pub fn labels_for<'a>(
    sessions: &'a [SessionSummary],
    decisions: &[Decision],
    home: &str,
    worktree_roots: &'a HashMap<String, String>,
) -> Vec<Option<ProjectRef>> {
    let home = folder_key(home);
    let effective_cwds: Vec<Option<&'a str>> = sessions
        .iter()
        .enumerate()
        .map(|(i, s)| {
            s.cwd.as_deref().map(|cwd| {
                if is_t3_tracked(i, decisions) {
                    resolve_worktree_root(cwd, worktree_roots).unwrap_or(cwd)
                } else {
                    cwd
                }
            })
        })
        .collect();
    let labels = folder_labels(sessions, &effective_cwds, &home);
    let paths: Vec<_> = effective_cwds
        .iter()
        .zip(&labels)
        .map(|(cwd, label)| {
            let root = match label {
                Some(Label::Git { root, .. }) => *root,
                Some(Label::Worktree { root, .. }) | Some(Label::Isolated { root, .. }) => Some(*root),
                _ => None,
            };
            root.or(*cwd).map(folder_key)
        })
        .collect();
    let mut folders: HashMap<&str, Folder<'_>> = HashMap::new();
    for ((session, decision), (&label, path)) in sessions
        .iter()
        .zip(decisions)
        .zip(labels.iter().zip(&paths))
    {
        let (Some(label), Some(path)) = (label, path.as_deref()) else {
            continue;
        };
        if decision.subagent || session.intervals.is_empty() || path == home.as_ref() {
            continue;
        }
        match label {
            Label::Folder(name) | Label::Worktree { name, .. } => {
                let folder = folders.entry(path).or_default();
                folder.name.get_or_insert(name);
                folder.inferred_sessions += 1;
            }
            Label::Git { name, key, .. } => {
                let folder = folders.entry(path).or_default();
                if folder.name.is_none() {
                    folder.name = path.rsplit('/').next();
                }
                *folder.git.entry((key, name)).or_default() += 1;
            }
            Label::Isolated { .. } | Label::Fixed(_) => {}
        }
    }

    let mut ordered: Vec<_> = folders.keys().copied().collect();
    ordered.sort_unstable();
    let candidates = container_candidates(&folders, &ordered);
    let mut roots = HashMap::new();
    for &path in &ordered {
        let root = if folders[path].git.is_empty() {
            ancestors(path)
                .find_map(|p| roots.get(p).copied())
                .or_else(|| (!candidates.contains(path)).then_some(path))
        } else {
            Some(path)
        };
        if let Some(root) = root {
            roots.insert(path, root);
        }
    }

    let aliases: HashMap<_, _> = roots
        .iter()
        .filter_map(|(&path, &root)| {
            if path != root || !folders[path].git.is_empty() {
                return None;
            }
            aliases(path)
                .find(|p| roots.contains_key(p))
                .map(|base| (path, base))
        })
        .collect();
    let bases: HashSet<_> = aliases.values().copied().collect();
    let resolved: HashMap<&str, (&str, Option<&str>, &str)> = roots
        .into_iter()
        .map(|(path, root)| {
            let project = if bases.contains(root) {
                root
            } else {
                aliases.get(root).copied().unwrap_or(root)
            };
            let git = folders[project].git_info();
            let git_key = git.map(|(k, _)| k);
            let name = git.map(|(_, n)| n).or(folders[project].name).unwrap();
            (path, (project, git_key, name))
        })
        .collect();

    sessions
        .iter()
        .zip(labels.into_iter().zip(&paths))
        .map(|(_session, (label, path))| {
            let label = label?;
            let pref = match (label, path.as_deref()) {
                (Label::Fixed(name), _) => ProjectRef {
                    key: format!("bucket:{name}"),
                    label: name.to_string(),
                    group: None,
                    bucket: true,
                },
                (Label::Isolated { name, group, .. }, Some(path)) => ProjectRef {
                    key: format!("runtime:{path}"),
                    label: name.to_string(),
                    group: group.map(str::to_string),
                    bucket: false,
                },
                (Label::Isolated { name, root, group }, None) => ProjectRef {
                    key: format!("runtime:{}", folder_key(root)),
                    label: name.to_string(),
                    group: group.map(str::to_string),
                    bucket: false,
                },
                (Label::Git { name, key, .. }, _) => ProjectRef {
                    key: format!("git:{key}"),
                    label: name.to_string(),
                    group: None,
                    bucket: false,
                },
                (Label::Folder(name) | Label::Worktree { name, .. }, Some(path)) => {
                    if let Some(&(project, git, display)) = resolved.get(path) {
                        let key = match git {
                            Some(g) => format!("git:{g}"),
                            None => format!("dir:{project}"),
                        };
                        ProjectRef { key, label: display.to_string(), group: None, bucket: false }
                    } else if candidates.contains(path) {
                        ProjectRef { key: "bucket:other".to_string(), label: "other".to_string(), group: None, bucket: true }
                    } else if let Some((project, git, display)) = containing_project(path, &resolved) {
                        let key = match git {
                            Some(g) => format!("git:{g}"),
                            None => format!("dir:{project}"),
                        };
                        ProjectRef { key, label: display.to_string(), group: None, bucket: false }
                    } else {
                        ProjectRef { key: format!("dir:{path}"), label: name.to_string(), group: None, bucket: false }
                    }
                }
                (Label::Folder(name) | Label::Worktree { name, .. }, None) => ProjectRef {
                    key: format!("label:{}", name.to_ascii_lowercase()),
                    label: name.to_string(),
                    group: None,
                    bucket: false,
                },
            };
            Some(pref)
        })
        .collect()
}

fn container_candidates<'a>(
    folders: &HashMap<&'a str, Folder<'a>>,
    ordered: &[&'a str],
) -> HashSet<&'a str> {
    let mut candidates = HashSet::new();
    let mut descendants: HashMap<&str, HashMap<Project<'_>, usize>> = HashMap::new();
    for &path in ordered.iter().rev() {
        let parent = ancestors(path).find(|p| folders.contains_key(p));
        let folder = &folders[path];
        let mut projects = descendants.remove(path).unwrap_or_default();
        let own = folder.inferred_sessions + folder.git.values().sum::<usize>();
        let is_container = folder.git.is_empty()
            && projects.len() >= 2
            && own < projects.values().sum::<usize>()
            && distinct_projects(projects.keys().copied(), folders, &candidates);
        if is_container {
            candidates.insert(path);
        }
        let Some(parent) = parent else { continue };
        if let Some(project) = folder_project(path, folder).filter(|_| !is_container) {
            let mut inferred = folder.inferred_sessions;
            projects.retain(|p, count| {
                if matches!(p, Project::Folder(_)) {
                    inferred += *count;
                    false
                } else {
                    true
                }
            });
            if inferred > 0 {
                *projects.entry(project).or_default() += inferred;
            }
        }
        for (&(git_key, _), &count) in &folder.git {
            *projects.entry(Project::Git(git_key)).or_default() += count;
        }
        let into = descendants.entry(parent).or_default();
        for (project, sessions) in projects {
            *into.entry(project).or_default() += sessions;
        }
    }
    candidates
}

fn folder_project<'a>(path: &'a str, folder: &Folder<'a>) -> Option<Project<'a>> {
    folder
        .git_info()
        .map(|(k, _)| Project::Git(k))
        .or(folder.name.map(|_| Project::Folder(path)))
}

fn distinct_projects<'a>(
    projects: impl Iterator<Item = Project<'a>>,
    folders: &HashMap<&str, Folder<'a>>,
    containers: &HashSet<&str>,
) -> bool {
    let mut projects = projects.map(|project| match project {
        Project::Folder(path) => aliases(path)
            .filter(|p| !containers.contains(p))
            .find_map(|p| folder_project(p, folders.get(p)?))
            .unwrap_or(project),
        Project::Git(_) => project,
    });
    projects
        .next()
        .is_some_and(|first| projects.any(|project| project != first))
}

fn containing_project<'a, T: Copy>(path: &str, names: &HashMap<&str, T>) -> Option<T> {
    ancestors(path)
        .chain(aliases(path))
        .find_map(|p| names.get(p).copied())
}

fn ancestors(path: &str) -> impl Iterator<Item = &str> {
    std::iter::successors(path.rsplit_once('/').map(|(p, _)| p), |p| {
        p.rsplit_once('/').map(|(p, _)| p)
    })
}

fn aliases(path: &str) -> impl Iterator<Item = &str> {
    let basename = path.rsplit('/').next().unwrap();
    let offset = path.len() - basename.len();
    basename
        .rmatch_indices('.')
        .filter(|(i, _)| *i > 0 && *i + 1 < basename.len())
        .map(move |(i, _)| &path[..offset + i])
}

pub(crate) fn folder_key(path: &str) -> Cow<'_, str> {
    let path = path
        .strip_prefix(r"\\?\")
        .unwrap_or(path)
        .trim_end_matches(['/', '\\']);
    let windows =
        path.as_bytes().get(1) == Some(&b':') || path.starts_with("\\\\") || path.starts_with("//");
    let path = if path.contains('\\') {
        Cow::Owned(path.replace('\\', "/"))
    } else {
        Cow::Borrowed(path)
    };
    if windows && path.bytes().any(|b| b.is_ascii_uppercase()) {
        Cow::Owned(path.to_ascii_lowercase())
    } else if cfg!(target_os = "macos") && !windows && path.chars().any(char::is_uppercase) {
        Cow::Owned(path.to_lowercase())
    } else {
        path
    }
}

fn is_uuid(s: &str) -> bool {
    s.len() == 36
        && s.split('-').map(str::len).eq([8, 4, 4, 4, 12])
        && s.split('-').all(|part| part.bytes().all(|b| b.is_ascii_hexdigit()))
}

fn is_hex(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn long_id(label: &str) -> bool {
    if is_uuid(label) {
        return true;
    }
    if label.len() >= 24 && is_hex(label) {
        return true;
    }
    // Prefixed UUID or hex identifier, e.g. `agent-<uuid>`, `t3-<uuid>`, `session-<hex16+>`.
    if let Some((_, tail)) = label.split_once(['-', '_']) {
        if is_uuid(tail) || (tail.len() >= 16 && is_hex(tail)) {
            return true;
        }
    }
    // Dated scratch/worktree folder ending with a hex token, e.g. `2026-05-10-task-a1b2c3d4`.
    if label.len() >= 19
        && label.as_bytes()[0..4].iter().all(u8::is_ascii_digit)
        && label.as_bytes()[4] == b'-'
        && label.as_bytes()[7] == b'-'
        && label.as_bytes()[10] == b'-'
    {
        if let Some((_, tail)) = label.rsplit_once('-') {
            if tail.len() >= 8 && is_hex(tail) {
                return true;
            }
        }
    }
    let label = label.as_bytes();
    if label.len() == 26
        && matches!(label[0], b'0'..=b'7')
        && label
            .iter()
            .all(|b| b"0123456789ABCDEFGHJKMNPQRSTVWXYZ".contains(&b.to_ascii_uppercase()))
    {
        return true;
    }
    if label.len() < 26 {
        return false;
    }
    let upper = label.iter().any(u8::is_ascii_uppercase);
    let lower = label.iter().any(u8::is_ascii_lowercase);
    let digits = label.iter().filter(|b| b.is_ascii_digit()).count();
    // At least one digit per four characters, above the 6-in-32 share of the alphabet.
    upper != lower
        && digits * 4 >= label.len()
        && label
            .iter()
            .all(|&b| b.is_ascii_alphabetic() || (b'2'..=b'7').contains(&b))
}

/// The two folders under a tool's worktree home, `~/.<tool>/worktrees/X/Y`.
/// One names the repository and the other the task; which is which varies,
/// so the caller picks the one more folders share.
fn worktree_pair(cwd: &str) -> Option<(&str, &str)> {
    let parts: Vec<&str> = cwd.split(['/', '\\']).filter(|p| !p.is_empty()).collect();
    let i = parts
        .iter()
        .position(|p| p.eq_ignore_ascii_case("worktrees"))?;
    if i == 0 || !parts[i - 1].starts_with('.') || parts[i - 1].eq_ignore_ascii_case(".claude") {
        return None;
    }
    Some((parts.get(i + 1)?, parts.get(i + 2)?))
}

fn folder_labels<'a>(
    ss: &'a [SessionSummary],
    effective_cwds: &[Option<&'a str>],
    home: &str,
) -> Vec<Option<Label<'a>>> {
    let folders: HashSet<&str> = effective_cwds.iter().filter_map(|c| *c).collect();
    let mut shared: HashMap<(usize, &str), u32> = HashMap::new();
    for f in &folders {
        if let Some((x, y)) = worktree_pair(f) {
            *shared.entry((0, x)).or_insert(0) += 1;
            *shared.entry((1, y)).or_insert(0) += 1;
        }
    }
    ss.iter()
        .zip(effective_cwds)
        .map(|(s, cwd)| {
            let label = cwd.map(|cwd| {
                let managed = worktree_pair(cwd).map(|(x, y)| {
                    if shared[&(1, y)] > shared[&(0, x)] {
                        y
                    } else {
                        x
                    }
                });
                project_label(cwd, home, managed)
            });
            if let Some(name) = s.repo.as_deref() {
                let key = s.repo_key.as_deref().unwrap_or(name);
                let root = match label {
                    Some(Label::Worktree { root, .. }) => Some(root),
                    _ => None,
                };
                Some(Label::Git { name, key, root })
            } else {
                label
            }
        })
        .collect()
}

/// Windows' temp folders, on any drive and in either slash: `%TEMP%`, which is
/// `Users\<name>\AppData\Local\Temp` unless moved, and `Windows\Temp`.
fn windows_temp(cwd: &str) -> bool {
    let p = cwd
        .strip_prefix(r"\\?\")
        .unwrap_or(cwd)
        .replace('\\', "/")
        .to_ascii_lowercase();
    let b = p.as_bytes();
    if b.len() < 3 || !b[0].is_ascii_alphabetic() || &b[1..3] != b":/" {
        return false;
    }
    let under = |path: &str, dir: &str| {
        path.strip_prefix(dir)
            .is_some_and(|r| r.is_empty() || r.starts_with('/'))
    };
    let rest = &p[3..];
    under(rest, "windows/temp")
        || rest
            .strip_prefix("users/")
            .and_then(|r| r.split_once('/'))
            .is_some_and(|(_, r)| under(r, "appdata/local/temp"))
}

/// The project a working directory belongs to: the repository a recorded
/// remote names, or else the repository folder, with worktree folders
/// grouped under the repository they were made from. Known layouts:
/// `~/.<tool>/worktrees/<repo>/<task>`, `<repo>/.claude/worktrees/<task>`,
/// `<repo>/.worktrees/<task>`, `<repo>/worktrees/<task>` and
/// `<repo>-worktrees/<task>`.
fn project_label<'a>(cwd: &'a str, home: &str, managed: Option<&str>) -> Label<'a> {
    let key = folder_key(cwd);
    if key == home
        || key
            .strip_prefix(home)
            .and_then(|tail| tail.strip_prefix('/'))
            .is_some_and(home_worktree)
    {
        return Label::Fixed("~");
    }
    let parts = split_path_parts(cwd);
    // Collapse hidden tool scratch/temp directories (e.g. `~/.t3/scratch/*`,
    // `~/.t3/userdata/antigravity-tmp/*`) into `tmp`, while leaving non-hidden
    // repositories literally named `tmp` and hidden worktree homes intact.
    if let Some(dot_idx) = parts.iter().position(|(_, seg)| seg.starts_with('.')) {
        let is_worktree_home = parts.get(dot_idx + 1).is_some_and(|(_, s)| {
            s.eq_ignore_ascii_case("worktrees") || s.eq_ignore_ascii_case(".worktrees")
        });
        if !is_worktree_home
            && parts[dot_idx + 1..].iter().any(|(_, seg)| {
                let low = seg.to_ascii_lowercase();
                matches!(low.as_str(), "scratch" | "tmp" | "temp")
                    || low.ends_with("-tmp")
                    || low.ends_with("_tmp")
            })
        {
            return Label::Fixed("tmp");
        }
    }
    let worktree = worktree_project(&parts, managed);
    let root = worktree.map_or(cwd, |(root, _)| root);
    if folder_key(root) == home {
        return Label::Fixed("~");
    }
    if ["/tmp", "/private/tmp", "/var/folders", "/private/var"]
        .iter()
        .any(|p| cwd.starts_with(p))
        || windows_temp(cwd)
    {
        return Label::Fixed("tmp");
    }
    let name = worktree
        .map(|(_, name)| name)
        .or_else(|| parts.last().map(|(_, name)| *name));
    match name {
        Some(name) if long_id(name) => {
            if worktree.is_none() {
                if let Some((_, anc_name)) =
                    enclosing_project_for_runtime(&parts, home, true)
                {
                    return Label::Isolated { name: anc_name, root: cwd, group: Some(anc_name) };
                }
            }
            Label::Fixed("other")
        }
        Some(_) if worktree.is_none() && is_generated_run_checkout(&parts) => {
            if let Some((runtime_root, anc_name)) =
                enclosing_project_for_runtime(&parts, home, false)
            {
                return Label::Isolated { name: anc_name, root: runtime_root, group: None };
            }
            Label::Fixed("other")
        }
        Some(name) if worktree.is_some() => Label::Worktree { name, root },
        Some(name) => Label::Folder(name),
        None => Label::Fixed("~"),
    }
}

fn is_phase_dir(seg: &str) -> bool {
    let low = seg.to_ascii_lowercase();
    if matches!(
        low.as_str(),
        "evals" | "benchmarks" | "bench" | "harness" | "phases" | "stages"
    ) {
        return true;
    }
    for prefix in ["phase", "stage", "batch", "round", "iter"] {
        if let Some(rest) = low.strip_prefix(prefix) {
            let rest = rest.strip_prefix(['-', '_']).unwrap_or(rest);
            if !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()) {
                return true;
            }
        }
    }
    false
}

fn is_generated_run_checkout(parts: &[(&str, &str)]) -> bool {
    let Some(r) = parts.iter().rposition(|(_, seg)| {
        seg.eq_ignore_ascii_case("runs") || seg.eq_ignore_ascii_case("sandboxes")
    }) else {
        return false;
    };
    if r + 1 >= parts.len() {
        return false;
    }
    let tail = &parts[r + 1..];
    let leaf = tail.last().unwrap().1;
    let leaf_low = leaf.to_ascii_lowercase();
    matches!(
        leaf_low.as_str(),
        "checkout" | "repo" | "work" | "workspace" | "sandbox" | "clone" | "trial" | "attempt"
    ) || [
        "repo-", "attempt-", "trial-", "eval-", "judge-", "case-", "run-", "task-", "worker-",
    ]
    .iter()
    .any(|p| leaf_low.starts_with(p))
        || tail.iter().any(|(_, s)| long_id(s))
}

fn enclosing_project_for_runtime<'a>(
    parts: &[(&'a str, &'a str)],
    home: &str,
    from_long_id: bool,
) -> Option<(&'a str, &'a str)> {
    let mut i = if from_long_id {
        parts.len()
    } else {
        parts.iter().rposition(|(_, seg)| {
            seg.eq_ignore_ascii_case("runs") || seg.eq_ignore_ascii_case("sandboxes")
        })?
    };
    let mut saw_runtime = !from_long_id;
    while i > 0 {
        i -= 1;
        let (path, seg) = parts[i];
        if folder_key(path) == home || seg.ends_with(':') {
            return None;
        }
        let low = seg.to_ascii_lowercase();
        if !saw_runtime && long_id(seg) {
            continue;
        }
        if matches!(
            low.as_str(),
            "agents" | "runs" | "sessions" | "tasks" | "workspaces" | "sandboxes" | "threads"
        ) {
            saw_runtime = true;
            continue;
        }
        if !saw_runtime {
            return None;
        }
        if is_phase_dir(seg) {
            continue;
        }
        if matches!(
            low.as_str(),
            "code" | "projects" | "project" | "dev" | "development" | "repos" | "repo"
                | "src" | "work" | "workspace" | "tmp" | "temp" | "users" | "home" | "var"
                | "desktop" | "downloads" | "documents" | "library" | "applications" | "public"
        ) || seg.starts_with('.')
        {
            return None;
        }
        return Some((path, seg));
    }
    None
}

fn home_worktree(path: &str) -> bool {
    let mut parts = path.split('/');
    match parts.next() {
        Some(dir) if dir.eq_ignore_ascii_case(".claude") => parts
            .next()
            .is_some_and(|marker| marker.eq_ignore_ascii_case("worktrees")),
        Some(dir) => {
            dir.eq_ignore_ascii_case("worktrees") || dir.eq_ignore_ascii_case(".worktrees")
        }
        None => false,
    }
}

struct WorktreeMatch<'a> {
    root: &'a str,
    name: &'a str,
    rel_start: usize,
}

fn split_path_parts(path: &str) -> Vec<(&str, &str)> {
    let mut end = 0;
    path.split(['/', '\\'])
        .filter_map(|name| {
            end += name.len() + 1;
            (!name.is_empty()).then(|| (&path[..end - 1], name))
        })
        .collect()
}

fn parse_worktree<'a>(
    parts: &[(&'a str, &'a str)],
    managed: Option<&str>,
) -> Option<WorktreeMatch<'a>> {
    for (i, &(path, name)) in parts.iter().enumerate() {
        let lower = name.to_ascii_lowercase();
        if let Some(repo) = lower
            .strip_suffix("-worktrees")
            .or(lower.strip_suffix(".worktrees"))
            .filter(|r| !r.is_empty())
        {
            if name.starts_with('.') {
                let (root, rname) = i.checked_sub(1).map(|p| parts[p])?;
                return Some(WorktreeMatch { root, name: rname, rel_start: i + 2 });
            }
            let suffix_len = name.len() - repo.len();
            return Some(WorktreeMatch {
                root: &path[..path.len() - suffix_len],
                name: &name[..repo.len()],
                rel_start: i + 2,
            });
        }
        if !matches!(lower.as_str(), "worktrees" | ".worktrees") || i == 0 {
            continue;
        }
        let (parent, directory) = parts[i - 1];
        if directory.eq_ignore_ascii_case(".claude") {
            let (root, rname) = i.checked_sub(2).map(|repo| parts[repo])?;
            return Some(WorktreeMatch { root, name: rname, rel_start: i + 2 });
        }
        if directory.starts_with('.') {
            if let Some(&(root, rname)) = parts.get(i + 2).filter(|&&(_, repo)| Some(repo) == managed) {
                return Some(WorktreeMatch { root, name: rname, rel_start: i + 4 });
            }
            let &(root, rname) = parts.get(i + 1)?;
            return Some(WorktreeMatch { root, name: rname, rel_start: i + 3 });
        }
        return Some(WorktreeMatch { root: parent, name: directory, rel_start: i + 2 });
    }
    None
}

fn worktree_project<'a>(
    parts: &[(&'a str, &'a str)],
    managed: Option<&str>,
) -> Option<(&'a str, &'a str)> {
    parse_worktree(parts, managed).map(|m| (m.root, m.name))
}

const TEMP_PREFIXES: &[&str] = &["/tmp/", "/private/tmp/", "/var/folders/", "/private/var/folders/"];
const TOOL_SUFFIXES: &[&str] = &[".sumo", ".claude", ".codex", ".t3", ".pi"];

fn strip_tool_suffix(name: &str) -> &str {
    for suf in TOOL_SUFFIXES {
        if let Some(stem) = name.strip_suffix(suf) {
            if !stem.is_empty() {
                return stem;
            }
        }
    }
    name
}

fn canonical_root_dir(dir: &str) -> String {
    let norm = folder_key(dir);
    let Some((parent, base)) = norm.rsplit_once('/') else {
        return strip_tool_suffix(&norm).to_string();
    };
    let low = base.to_ascii_lowercase();
    let stripped = strip_tool_suffix(&low);
    if stripped.len() < base.len() {
        format!("{parent}/{}", &base[..stripped.len()])
    } else {
        norm.into_owned()
    }
}

fn path_basename_lower(norm: &str) -> &str {
    norm.rsplit('/').next().unwrap_or(norm)
}

fn is_temp_path(norm: &str, tmpdir: Option<&str>) -> bool {
    let low = norm.to_ascii_lowercase();
    let with_slash = format!("{low}/");
    if TEMP_PREFIXES.iter().any(|p| with_slash.starts_with(p)) {
        return true;
    }
    tmpdir.is_some_and(|t| with_slash.starts_with(t))
}

fn clean_lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in path.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn worktree_layout(norm: &str) -> Option<(String, String, String)> {
    let parts = split_path_parts(norm);
    let m = parse_worktree(&parts, None)?;
    if m.rel_start >= parts.len() {
        return None;
    }
    let repo_name = strip_tool_suffix(&m.name.to_ascii_lowercase()).to_string();
    let wt_root = parts[m.rel_start - 1].0.to_string();
    let rel = parts[m.rel_start..].iter().map(|(_, s)| *s).collect::<Vec<_>>().join("/");
    Some((repo_name, wt_root, rel))
}

/// Resolves edited file paths to stable file identities: drops temp scratch folders, keeps home
/// dot-folders, and merges worktrees with their main checkout via `.git` on disk (falling back to
/// worktree path layout, then the session's working folder).
pub struct FileIdentity {
    tmpdir: Option<String>,
    git_cache: HashMap<PathBuf, Option<(String, String)>>,
    by_name: HashMap<String, Option<String>>,
}

impl Default for FileIdentity {
    fn default() -> Self {
        let tmpdir = std::env::var_os("TMPDIR")
            .map(|v| folder_key(&v.to_string_lossy()).to_ascii_lowercase())
            .filter(|t| !t.is_empty() && t != "/")
            .map(|t| format!("{t}/"));
        Self { tmpdir, git_cache: HashMap::new(), by_name: HashMap::new() }
    }
}

impl FileIdentity {
    pub fn new(sessions: &[SessionSummary], refs: &[Option<ProjectRef>]) -> Self {
        let mut id = Self::default();
        for (s, pref) in sessions.iter().zip(refs) {
            if let Some(cwd) = s.cwd.as_deref() {
                if let Some((main_root, _)) = id.git_root(cwd) {
                    id.register_root(&main_root);
                }
            }
            if let Some(p) = pref.as_ref().filter(|p| !p.bucket) {
                if let Some(dir_root) = p.key.strip_prefix("dir:") {
                    let low = dir_root.to_ascii_lowercase();
                    if !low.contains("/worktrees/") && !low.contains("/.worktrees/") {
                        let canon = canonical_root_dir(dir_root);
                        id.register_root(&canon);
                    }
                }
            }
        }
        id
    }

    fn register_root(&mut self, main_root: &str) {
        let name = strip_tool_suffix(&path_basename_lower(main_root).to_ascii_lowercase()).to_string();
        if name.is_empty() {
            return;
        }
        match self.by_name.get_mut(&name) {
            None => {
                self.by_name.insert(name, Some(main_root.to_string()));
            }
            Some(slot) if slot.as_deref() != Some(main_root) => {
                *slot = None;
            }
            _ => {}
        }
    }

    /// Walks up from `raw_path` (or its nearest existing ancestor) to find a `.git` entry.
    /// Returns `(canonical_main_checkout_dir, normalized_this_checkout_root)`.
    fn git_root(&mut self, raw_path: &str) -> Option<(String, String)> {
        let mut d = Path::new(raw_path).to_path_buf();
        while !d.is_dir() {
            if !d.pop() || d.as_os_str().is_empty() {
                return None;
            }
        }
        let mut chain = Vec::new();
        let mut res = None;
        loop {
            if d.parent().is_none() {
                break;
            }
            if let Some(cached) = self.git_cache.get(&d) {
                res = cached.clone();
                break;
            }
            chain.push(d.clone());
            let g = d.join(".git");
            if g.is_dir() {
                let this_root = folder_key(&d.to_string_lossy()).into_owned();
                let main_root = canonical_root_dir(&this_root);
                res = Some((main_root, this_root));
                break;
            }
            if g.is_file() {
                let main_path = std::fs::read_to_string(&g)
                    .ok()
                    .and_then(|txt| {
                        let gd = txt.split_once("gitdir:")?.1.lines().next()?.trim();
                        if gd.is_empty() {
                            return None;
                        }
                        let resolved = if Path::new(gd).is_absolute() {
                            clean_lexical(Path::new(gd))
                        } else {
                            clean_lexical(&d.join(gd))
                        };
                        let s = resolved.to_string_lossy().replace('\\', "/");
                        if let Some((main, _)) = s.split_once("/.git/worktrees/") {
                            Some(main.to_string())
                        } else if let Some(main) = s.strip_suffix("/.git") {
                            Some(main.to_string())
                        } else {
                            None
                        }
                    });
                let this_root = folder_key(&d.to_string_lossy()).into_owned();
                let main_root = canonical_root_dir(main_path.as_deref().unwrap_or(&this_root));
                res = Some((main_root, this_root));
                break;
            }
            if !d.pop() {
                break;
            }
        }
        if let Some((ref main_root, _)) = res {
            self.register_root(main_root);
        }
        for c in chain {
            self.git_cache.insert(c, res.clone());
        }
        res
    }

    pub fn key(&mut self, path: &str, cwd: Option<&str>, project: Option<&ProjectRef>) -> Option<u64> {
        let norm = folder_key(path);
        if is_temp_path(&norm, self.tmpdir.as_deref()) {
            return None;
        }
        if let Some((wt_repo, wt_root, rel)) = worktree_layout(&norm) {
            let live_main = Path::new(&wt_root)
                .join(".git")
                .exists()
                .then(|| self.git_root(&wt_root))
                .flatten()
                .map(|(main_root, _)| format!("dir:{main_root}"));
            let root = live_main
                .or_else(|| self.by_name.get(&wt_repo).and_then(|v| v.as_deref()).map(|r| format!("dir:{r}")))
                .or_else(|| {
                    project
                        .filter(|p| !p.bucket && strip_tool_suffix(&p.label.to_ascii_lowercase()) == wt_repo)
                        .map(|p| p.key.strip_prefix("dir:").map_or_else(|| p.key.clone(), |d| format!("dir:{}", canonical_root_dir(d))))
                })
                .unwrap_or_else(|| format!("repo:{wt_repo}"));
            return Some(hash(format!("{root}\0{rel}").as_bytes()));
        }
        if let Some((main_root, this_root)) = self.git_root(path) {
            if let Some(rel) = norm.strip_prefix(&this_root).and_then(|r| r.strip_prefix('/')) {
                return Some(hash(format!("dir:{main_root}\0{rel}").as_bytes()));
            }
        }
        if let Some(proj) = project.filter(|p| !p.bucket) {
            if let Some(dir_root) = proj.key.strip_prefix("dir:") {
                let norm_dir = folder_key(dir_root);
                let canon_root = canonical_root_dir(&norm_dir);
                if let Some(rel) = norm.strip_prefix(norm_dir.as_ref()).and_then(|r| r.strip_prefix('/')) {
                    return Some(hash(format!("dir:{canon_root}\0{rel}").as_bytes()));
                }
                if let Some(after) = norm.strip_prefix(&canon_root) {
                    if let Some((suf, rel)) = after.split_once('/') {
                        if suf.starts_with('.') {
                            return Some(hash(format!("dir:{canon_root}\0{rel}").as_bytes()));
                        }
                    }
                }
            }
        }
        if let Some(cwd) = cwd {
            let cwd_norm = folder_key(cwd);
            if let Some(rel) = norm.strip_prefix(cwd_norm.as_ref()).and_then(|r| r.strip_prefix('/')) {
                if let Some((main_root, this_root)) = self.git_root(cwd) {
                    if let Some(git_rel) = norm.strip_prefix(&this_root).and_then(|r| r.strip_prefix('/')) {
                        return Some(hash(format!("dir:{main_root}\0{git_rel}").as_bytes()));
                    }
                }
                if let Some((wt_repo, _, _)) = worktree_layout(&format!("{cwd_norm}/__probe__")) {
                    let root = self
                        .by_name
                        .get(&wt_repo)
                        .and_then(|v| v.as_deref())
                        .map(|r| format!("dir:{r}"))
                        .unwrap_or_else(|| format!("repo:{wt_repo}"));
                    return Some(hash(format!("{root}\0{rel}").as_bytes()));
                }
                let root = project
                    .filter(|p| !p.bucket)
                    .map(|p| p.key.strip_prefix("dir:").map_or_else(|| p.key.clone(), |d| format!("dir:{}", canonical_root_dir(d))))
                    .unwrap_or_else(|| format!("dir:{}", canonical_root_dir(&cwd_norm)));
                return Some(hash(format!("{root}\0{rel}").as_bytes()));
            }
        }
        Some(hash(norm.as_bytes()))
    }
}

/// Normalizes an edited file path relative to its repository or worktree checkout root, returning
/// `None` for edits inside temporary scratch folders.
#[cfg(test)]
pub fn file_key(path: &str, cwd: Option<&str>, project: Option<&ProjectRef>) -> Option<u64> {
    FileIdentity::default().key(path, cwd, project)
}

#[derive(Default, Debug, PartialEq, Eq)]
pub struct Stack(HashMap<&'static str, u64>);

impl Stack {
    pub fn touch(&mut self, path: &str) {
        let file = path.rsplit(['/', '\\']).next().unwrap_or(path).to_ascii_lowercase();
        let tag = match file.as_str() {
            "cargo.toml" | "cargo.lock" => "rust",
            "package.json" => "javascript",
            "tsconfig.json" => "typescript",
            "pyproject.toml" | "requirements.txt" | "pipfile" => "python",
            "package.swift" => "swift",
            "go.mod" | "go.sum" => "go",
            "dockerfile" | "containerfile" => "docker",
            "gemfile" => "ruby",
            "composer.json" => "php",
            "mix.exs" => "elixir",
            _ => match file.rsplit_once('.').map(|(_, ext)| ext) {
                Some("rs") => "rust",
                Some("ts" | "tsx" | "mts" | "cts") => "typescript",
                Some("js" | "jsx" | "mjs" | "cjs") => "javascript",
                Some("py" | "pyi" | "ipynb") => "python",
                Some("swift") => "swift",
                Some("go") => "go",
                Some("rb") => "ruby",
                Some("php") => "php",
                Some("ex" | "exs") => "elixir",
                Some("c" | "h") => "c",
                Some("cc" | "cpp" | "cxx" | "hh" | "hpp") => "cpp",
                Some("cs" | "csproj") => "csharp",
                Some("java") => "java",
                Some("kt" | "kts") => "kotlin",
                Some("sql") => "sql",
                Some("sh" | "zsh" | "bash" | "ps1") => "shell",
                Some("html") => "html",
                Some("css" | "scss") => "css",
                Some("vue") => "vue",
                Some("svelte") => "svelte",
                _ => return,
            },
        };
        *self.0.entry(tag).or_default() += 1;
    }

    pub fn merge(&mut self, other: &Self) {
        for (&tag, &count) in &other.0 {
            *self.0.entry(tag).or_default() += count;
        }
    }

    fn top(self) -> Vec<&'static str> {
        let mut tags: Vec<_> = self.0.into_iter().collect();
        tags.sort_unstable_by(|(a, n), (b, m)| m.cmp(n).then(a.cmp(b)));
        tags.into_iter().take(6).map(|(tag, _)| tag).collect()
    }
}

#[derive(Default)]
struct ProjectFacts {
    sources: BTreeSet<&'static str>,
    stack: Stack,
    tools: [u64; TOOL_KINDS.len()],
    shipping: Shipping,
    files: HashSet<u64>,
}

pub fn fill(
    projects: &mut [(String, ProjectUsage)],
    refs: &[Option<ProjectRef>],
    sessions: &[SessionSummary],
    file_id: &mut FileIdentity,
) {
    let mut by_key: HashMap<String, ProjectFacts> = projects.iter().map(|(k, _)| (k.clone(), ProjectFacts::default())).collect();
    for (pref, session) in refs.iter().zip(sessions) {
        let Some(pref) = pref.as_ref() else { continue };
        let Some(facts) = by_key.get_mut(pref.key.as_str()) else { continue };
        if session.sample_route {
            facts.sources.insert(session.source.id());
        }
        facts.stack.merge(&session.stack);
        for kind in session.acts.iter().filter_map(|(_, act)| act.tool_kind()) {
            facts.tools[kind as usize] += 1;
        }
        facts.shipping.commits_by_agents += session.commits as u64;
        facts.shipping.pull_requests_opened += session.pull_requests as u64;
        facts.shipping.test_runs += session.test_runs as u64;
        facts.files.extend(session.files.iter().filter_map(|p| file_id.key(p, session.cwd.as_deref(), Some(pref))));
    }
    for (key, project) in projects {
        let facts = by_key.remove(key.as_str()).unwrap();
        project.sources = facts.sources.into_iter().collect();
        project.stack = facts.stack.top();
        project.tool_mix = TOOL_KINDS.into_iter().zip(facts.tools).filter(|(_, calls)| *calls > 0)
            .map(|(kind, calls)| ToolUse { kind, calls }).collect();
        project.tool_mix.sort_by(|a, b| b.calls.cmp(&a.calls));
        project.shipping = Shipping { files_edited: facts.files.len() as u64, ..facts.shipping };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_existing_folder_labels() {
        let home = "/Users/x";
        let cases = [
            ("/Users/x/.t3/worktrees/moonbase/feat-1", "moonbase"),
            ("/Users/x/code/tidepool/", "tidepool"),
            ("/Users/x/code/tidepool/.claude/worktrees/fix-2", "tidepool"),
            ("/Users/x/code/tidepool/.worktrees/fix-2", "tidepool"),
            ("/Users/x/code/tidepool-worktrees/fix-2", "tidepool"),
            ("/Users/x", "~"),
            ("/private/var/folders/ab/cd/T/x", "tmp"),
            ("C:\\Users\\x\\AppData\\Local\\Temp\\wywo-scratch", "tmp"),
            (
                "C:\\Users\\x~1\\AppData\\Local\\Temp\\tmpab12cd\\",
                "tmp",
            ),
            ("c:/users/x/appdata/local/temp", "tmp"),
            ("\\\\?\\C:\\Users\\x\\AppData\\Local\\Temp\\y", "tmp"),
            ("C:\\Windows\\Temp\\ci-build", "tmp"),
            ("D:\\WINDOWS\\TEMP", "tmp"),
            ("C:\\Users\\x\\code\\tidepool", "tidepool"),
            (
                "C:\\Users\\x\\AppData\\Local\\Programs\\tidepool",
                "tidepool",
            ),
            ("C:\\Users\\x\\code\\Temp", "Temp"),
        ];
        for (cwd, want) in cases {
            assert_eq!(
                project_label(cwd, &folder_key(home), None).name(),
                want,
                "{cwd}"
            );
        }
        assert_eq!(
            worktree_pair("/Users/x/.t3/worktrees/moonbase/feat-1"),
            Some(("moonbase", "feat-1"))
        );
        assert_eq!(
            worktree_pair("/Users/x/code/tidepool/.claude/worktrees/fix-2"),
            None
        );
    }

    #[test]
    fn home_paths_never_use_the_home_basename_as_a_project() {
        let cases = [
            ("/Users/x", "/Users/x/.claude/worktrees/fix-1"),
            ("/Users/x", "/Users/x/.worktrees/x"),
            ("/Users/x", "/Users/x/worktrees/x"),
            (
                "/Users/x/sample-worktrees",
                "/Users/x/sample-worktrees/.worktrees/x",
            ),
            (r"C:\Users\x", r"\\?\C:\Users\x"),
            (
                r"C:\Users\x",
                r"\\?\C:\Users\x\.ClAuDe\WoRkTrEeS\fix-1",
            ),
        ];
        for (home, cwd) in cases {
            assert_eq!(
                project_label(cwd, &folder_key(home), None).name(),
                "~",
                "{cwd}"
            );
        }
        assert_eq!(
            folder_key(r"\\?\C:\Users\x\mono\packages"),
            folder_key(r"C:\Users\x\mono\packages"),
        );
    }

    #[test]
    fn cleans_scratch_hidden_worktrees_prefixed_ids_and_dedupes_worktree_edits() {
        let home = folder_key("/Users/x");
        assert_eq!(project_label("/Users/x/.t3/scratch/try-1", &home, None).name(), "tmp");
        assert_eq!(project_label("/Users/x/code/aurora/.tool-worktrees/feat-a", &home, None).name(), "aurora");
        assert_eq!(project_label("/Users/x/code/agent-11111111-2222-3333-4444-555555555555", &home, None).name(), "other");
        assert_eq!(project_label("/Users/x/WorkspaceApp/Agents/agent-11111111-2222-3333-4444-555555555555", &home, None).name(), "WorkspaceApp");
        assert_eq!(project_label("/Users/x/code/2026-05-10-spike-a1b2c3d4", &home, None).name(), "other");

        let aurora_dir = ProjectRef { key: format!("dir:{}", folder_key("/Users/x/code/aurora")), label: "aurora".into(), group: None, bucket: false };
        let aurora_git = ProjectRef { key: "git:aurora".into(), label: "aurora".into(), group: None, bucket: false };
        let api_a = ProjectRef { key: "dir:/work/team-a/api".into(), label: "api".into(), group: None, bucket: false };
        let api_b = ProjectRef { key: "dir:/work/team-b/api".into(), label: "api".into(), group: None, bucket: false };
        let main = file_key("/Users/x/code/aurora/src/lib.rs", Some("/Users/x/code/aurora"), Some(&aurora_dir));
        let sub = file_key("/Users/x/code/aurora/src/lib.rs", Some("/Users/x/code/aurora/packages/ui"), Some(&aurora_dir));
        let nocwd = file_key("/Users/x/code/aurora/src/lib.rs", None, Some(&aurora_dir));
        let dot = file_key("/Users/x/code/aurora.work/src/lib.rs", Some("/Users/x/code/aurora.work"), Some(&aurora_dir));
        let wt2 = file_key("/Users/x/code/aurora/.tool-worktrees/feat-2/src/lib.rs", Some("/Users/x/code/aurora/.tool-worktrees/feat-2"), Some(&aurora_dir));
        let git_main = file_key("/Users/x/code/aurora/src/lib.rs", Some("/Users/x/code/aurora"), Some(&aurora_git));
        let git_wt = file_key("/Users/x/.t3/worktrees/aurora/feat-1/src/lib.rs", Some("/Users/x/.t3/worktrees/aurora/feat-1"), Some(&aurora_git));
        let a_file = file_key("/work/team-a/api/src/main.rs", Some("/work/team-a/api"), Some(&api_a));
        let b_file = file_key("/work/team-b/api/src/main.rs", Some("/work/team-b/api"), Some(&api_b));
        assert_eq!(main, sub);
        assert_eq!(main, nocwd);
        assert_eq!(main, dot);
        assert_eq!(main, wt2);
        assert_eq!(git_main, git_wt);
        assert_ne!(a_file, b_file, "unrelated repos sharing basename must keep distinct file keys");

        // Linux-shaped home layout with mixed-case repo, subfolder cwd, and mixed-case worktrees.
        use crate::authorship::{decide, Input};
        use crate::event::{Event, Sink, SourceId, Tokens};
        use crate::session::SessionAcc;
        let make = |id: &str, cwd: &str, edit: &str, ts: i64| {
            let mut acc = SessionAcc::new(SourceId::Codex, id.into(), 0, i64::MAX);
            acc.emit(Event::Session { id: Some(id), parent: None, cwd: Some(cwd), origin: None });
            acc.emit(Event::Prompt { ts, key: ts as u64, text: "edit", quoted: false });
            acc.emit(Event::Response { ts: ts + 500, key: None, model: "gpt-5", tokens: Tokens::default() });
            acc.emit(Event::FileEdit { ts: ts + 1000, path: edit });
            acc.emit(Event::Activity { ts: ts + 62_000 });
            acc.finish(0).unwrap()
        };
        let linux_sessions = [
            make("lnx-main", "/home/x/code/Aurora", "/home/x/code/Aurora/src/lib.rs", 1_000),
            make("lnx-sub", "/home/x/code/Aurora/packages/ui", "/home/x/code/Aurora/src/lib.rs", 100_000),
            make("lnx-wt", "/home/x/.t3/Worktrees/Aurora/feat-1", "/home/x/.t3/Worktrees/Aurora/feat-1/src/lib.rs", 200_000),
        ];
        let linux_out = decide(Input { sessions: &linux_sessions, history: vec![], app: None });
        let linux_refs = labels_for(&linux_sessions, &linux_out.decisions, "/home/x", &HashMap::new());
        let mut linux_id = FileIdentity::new(&linux_sessions, &linux_refs);
        let k_lnx_main = linux_id.key("/home/x/code/Aurora/src/lib.rs", linux_sessions[0].cwd.as_deref(), linux_refs[0].as_ref());
        let k_lnx_sub = linux_id.key("/home/x/code/Aurora/src/lib.rs", linux_sessions[1].cwd.as_deref(), linux_refs[1].as_ref());
        let k_lnx_wt = linux_id.key("/home/x/.t3/Worktrees/Aurora/feat-1/src/lib.rs", linux_sessions[2].cwd.as_deref(), linux_refs[2].as_ref());
        assert!(k_lnx_main.is_some());
        assert_eq!(k_lnx_main, k_lnx_sub);
        assert_eq!(k_lnx_main, k_lnx_wt);
    }

    #[test]
    fn distinct_repositories_with_matching_labels_never_share_sources_or_stack() {
        use crate::authorship::{decide, Input};
        use crate::event::{Event, Sink, SourceId, Tokens};
        use crate::session::SessionAcc;
        // OpenCode worktree under /work/.lab/worktrees/code/public (Rust)
        // must not merge with Claude session in /work/genuine/public (TypeScript).
        let mut oc = SessionAcc::new(SourceId::OpenCode, "oc-1".into(), 0, i64::MAX);
        oc.emit(Event::Session { id: Some("oc-1"), parent: None, cwd: Some("/work/.lab/worktrees/code/public"), origin: None });
        oc.emit(Event::Model { name: "claude-sonnet-4-6" });
        oc.emit(Event::Prompt { ts: 1_000, key: 1, text: "fix rust", quoted: false });
        oc.emit(Event::Response { ts: 1_500, key: None, model: "claude-sonnet-4-6", tokens: Tokens::default() });
        oc.emit(Event::FileEdit { ts: 2_000, path: "/work/.lab/worktrees/code/public/src/main.rs" });
        oc.emit(Event::Activity { ts: 62_000 });

        let mut cl = SessionAcc::new(SourceId::ClaudeCode, "cl-1".into(), 0, i64::MAX);
        cl.emit(Event::Session { id: Some("cl-1"), parent: None, cwd: Some("/work/genuine/public"), origin: None });
        cl.emit(Event::Client { name: "cli" });
        cl.emit(Event::Model { name: "claude-sonnet-4-6" });
        cl.emit(Event::Prompt { ts: 100_000, key: 2, text: "fix ts", quoted: false });
        cl.emit(Event::Response { ts: 100_500, key: None, model: "claude-sonnet-4-6", tokens: Tokens::default() });
        cl.emit(Event::FileEdit { ts: 101_000, path: "/work/genuine/public/src/index.ts" });
        cl.emit(Event::Activity { ts: 162_000 });

        // Also verify a real repository literally named "tmp" is not marked as an inferred bucket.
        let mut real_tmp = SessionAcc::new(SourceId::ClaudeCode, "cl-tmp".into(), 0, i64::MAX);
        real_tmp.emit(Event::Session { id: Some("cl-tmp"), parent: None, cwd: Some("/work/repos/tmp"), origin: None });
        real_tmp.emit(Event::Prompt { ts: 200_000, key: 3, text: "build", quoted: false });
        real_tmp.emit(Event::Activity { ts: 262_000 });

        let sessions = [oc.finish(0).unwrap(), cl.finish(0).unwrap(), real_tmp.finish(0).unwrap()];
        let out = decide(Input { sessions: &sessions, history: vec![], app: None });
        let refs = labels_for(&sessions, &out.decisions, "/Users/x", &HashMap::new());
        let r_oc = refs[0].as_ref().unwrap();
        let r_cl = refs[1].as_ref().unwrap();
        let r_tmp = refs[2].as_ref().unwrap();
        assert_ne!(r_oc.key, r_cl.key);
        assert!(!r_tmp.bucket, "a real repo named tmp is not an inferred bucket");
        assert_eq!(r_tmp.label, "tmp");

        let mut rows = vec![
            (r_oc.key.clone(), ProjectUsage { label: r_oc.label.clone(), group: r_oc.group.clone(), sessions: 1, prompts: 1, minutes: 1, minutes_alone: 1, first_activity: "2026-01-01".into(), last_activity: "2026-01-01".into(), sources: vec![], stack: vec![], tool_mix: vec![], shipping: Shipping::default() }),
            (r_cl.key.clone(), ProjectUsage { label: r_cl.label.clone(), group: r_cl.group.clone(), sessions: 1, prompts: 1, minutes: 1, minutes_alone: 1, first_activity: "2026-01-01".into(), last_activity: "2026-01-01".into(), sources: vec![], stack: vec![], tool_mix: vec![], shipping: Shipping::default() }),
        ];
        let mut file_id = FileIdentity::new(&sessions, &refs);
        fill(&mut rows, &refs, &sessions, &mut file_id);
        assert!(rows[0].1.sources.is_empty(), "OpenCode-only repo must not inherit claude-code source");
        assert_eq!(rows[0].1.stack, vec!["rust"]);
        assert_eq!(rows[1].1.sources, vec!["claude-code"]);
        assert_eq!(rows[1].1.stack, vec!["typescript"]);
        assert_eq!(rows[1].1.shipping.files_edited, 1);
    }

    #[test]
    fn round2_blocker1_isolates_t3_worktrees_remotes_and_runtime_dirs_while_keeping_ordinary_joins() {
        use crate::authorship::{decide, Input};
        use crate::event::{Event, Sink, SourceId, Tokens};
        use crate::session::SessionAcc;

        let make = |source: SourceId, id: &str, cwd: &str, repo: Option<&str>, edit: &str, ts: i64| {
            let mut acc = SessionAcc::new(source, id.into(), 0, i64::MAX);
            acc.emit(Event::Session { id: Some(id), parent: None, cwd: Some(cwd), origin: None });
            if source == SourceId::ClaudeCode {
                acc.emit(Event::Client { name: "cli" });
            }
            if let Some(url) = repo {
                acc.emit(Event::Repo { url });
            }
            acc.emit(Event::Model { name: "claude-sonnet-4-6" });
            acc.emit(Event::Prompt { ts, key: ts as u64, text: "work", quoted: false });
            acc.emit(Event::Response { ts: ts + 500, key: None, model: "claude-sonnet-4-6", tokens: Tokens::default() });
            acc.emit(Event::FileEdit { ts: ts + 1000, path: edit });
            acc.emit(Event::Activity { ts: ts + 62_000 });
            acc.finish(0).unwrap()
        };

        // 1a/1b: Same-home .t3/worktrees/public/private-task (OpenCode) must NOT merge with
        // /Users/x/code/public (Claude) because permitted sample_route source sets differ.
        let s_t3_oc = make(SourceId::OpenCode, "t3-oc", "/Users/x/.t3/worktrees/public/private-task", None, "/Users/x/.t3/worktrees/public/private-task/src/lib.rs", 1_000);
        let s_pub_cl = make(SourceId::ClaudeCode, "pub-cl", "/Users/x/code/public", None, "/Users/x/code/public/src/app.ts", 100_000);

        // 1c: Distinct git remotes sharing basename `api` stay separate; HTTPS+SSH of org-a/api merge.
        let s_api_a_https = make(SourceId::OpenCode, "api-a1", "/work/a/api", Some("https://github.com/org-a/api.git"), "/work/a/api/src/a.rs", 200_000);
        let s_api_a_ssh = make(SourceId::OpenCode, "api-a2", "/work/a-alt/api", Some("git@github.com:org-a/api.git"), "/work/a-alt/api/src/b.rs", 300_000);
        let s_api_b = make(SourceId::ClaudeCode, "api-b", "/work/b/api", Some("https://github.com/org-b/api.git"), "/work/b/api/src/c.ts", 400_000);

        // 1d: Runtime subdir `/work/person/x/agents/<uuid>` (OpenCode) stays isolated from `/work/person/x` (Claude).
        let s_rt_oc = make(SourceId::OpenCode, "rt-oc", "/work/person/x/agents/11111111-2222-3333-4444-555555555555", None, "/work/person/x/agents/11111111-2222-3333-4444-555555555555/src/main.rs", 500_000);
        let s_parent_cl = make(SourceId::ClaudeCode, "par-cl", "/work/person/x", None, "/work/person/x/src/index.ts", 600_000);

        // Unlinked .t3 worktree stays isolated even with the same source set (no heuristic join).
        let s_atlas_wt = make(SourceId::ClaudeCode, "atlas-wt", "/Users/x/.t3/worktrees/atlas/feat-1", None, "/Users/x/.t3/worktrees/atlas/feat-1/src/a.ts", 700_000);
        let s_atlas_main = make(SourceId::ClaudeCode, "atlas-main", "/Users/x/code/atlas", None, "/Users/x/code/atlas/src/b.ts", 800_000);

        // Self-hosted case-sensitive Git paths stay distinct.
        let s_host_u = make(SourceId::Codex, "host-u", "/work/s1/Atlas", Some("https://git.corp.local/srv/repos/Atlas.git"), "/work/s1/Atlas/a.rs", 900_000);
        let s_host_l = make(SourceId::OpenCode, "host-l", "/work/s2/atlas", Some("https://git.corp.local/srv/repos/atlas.git"), "/work/s2/atlas/b.rs", 1_000_000);

        let sessions = [
            s_t3_oc, s_pub_cl, s_api_a_https, s_api_a_ssh, s_api_b, s_rt_oc, s_parent_cl, s_atlas_wt, s_atlas_main, s_host_u, s_host_l,
        ];
        let out = decide(Input { sessions: &sessions, history: vec![], app: None });
        let refs = labels_for(&sessions, &out.decisions, "/Users/x", &HashMap::new());
        let k = |i: usize| refs[i].as_ref().unwrap().key.as_str();

        assert_ne!(k(0), k(1), "OpenCode .t3 worktree must not join Claude repo with same basename");
        assert_eq!(k(2), k(3), "HTTPS and SSH remotes of the same org/repo must merge");
        assert_ne!(k(2), k(4), "distinct orgs sharing repo basename api must not merge");
        assert_ne!(k(5), k(6), "agents/<uuid> runtime dir must not join enclosing repo");
        assert_ne!(k(7), k(8), "unlinked .t3 worktree must stay isolated without T3 DB or git remote proof");
        assert_ne!(k(9), k(10), "self-hosted case-sensitive git paths must not merge");
    }

    #[test]
    fn t3_worktree_links_merge_proven_checkouts_and_collapse_run_checkouts_and_hidden_tmp() {
        use crate::authorship::{decide, Input};
        use crate::event::{Event, Sink, SourceId, Tokens};
        use crate::session::SessionAcc;
        use crate::t3::{AppRecord, T3Session, Who};

        let make = |source: SourceId, id: &str, cwd: &str, repo: Option<&str>, ts: i64| {
            let mut acc = SessionAcc::new(source, id.into(), 0, i64::MAX);
            acc.emit(Event::Session { id: Some(id), parent: None, cwd: Some(cwd), origin: None });
            if let Some(url) = repo {
                acc.emit(Event::Repo { url });
            }
            acc.emit(Event::Prompt { ts, key: ts as u64, text: "work", quoted: false });
            acc.emit(Event::Response { ts: ts + 500, key: None, model: "gpt-5", tokens: Tokens::default() });
            acc.emit(Event::Activity { ts: ts + 62_000 });
            acc.finish(0).unwrap()
        };

        // T3-tracked worktree session merges with main checkout and sibling -worktrees dir,
        // while unlinked, nested-repo, non-T3-in-worktree, and parent-of-nested-remote stay isolated.
        let s_wt = make(
            SourceId::Codex,
            "wt-1",
            "/Users/x/.t3/worktrees/atlas/task-1",
            Some("https://github.com/org/atlas.git"),
            1_000,
        );
        let s_main = make(SourceId::Pi, "pi-1", "/Users/x/code/atlas", None, 100_000);
        let s_sib = make(SourceId::Pi, "pi-2", "/Users/x/code/atlas-worktrees/fix-2", None, 200_000);
        let s_unlinked = make(
            SourceId::OpenCode,
            "oc-unlinked",
            "/Users/x/.t3/worktrees/atlas/private-task",
            None,
            300_000,
        );
        let s_nested = make(
            SourceId::OpenCode,
            "oc-nested",
            "/Users/x/.t3/worktrees/atlas/task-1/vendor/private-subrepo",
            None,
            320_000,
        );
        let s_nont3_in_wt = make(
            SourceId::OpenCode,
            "oc-nont3",
            "/Users/x/.t3/worktrees/atlas/task-1",
            None,
            340_000,
        );
        let s_parent_api = make(SourceId::OpenCode, "oc-api", "/Users/x/code/api", None, 360_000);
        let s_nested_api = make(
            SourceId::Codex,
            "cx-api",
            "/Users/x/code/api/vendor/api",
            Some("https://github.com/org/api.git"),
            380_000,
        );

        // Generated run checkouts across phases collapse into one isolated runtime project.
        let s_run1 = make(
            SourceId::Codex,
            "run-1",
            "/Users/x/code/eval-suite/phase1/runs/case-1/checkout",
            None,
            400_000,
        );
        let s_run2 = make(
            SourceId::Codex,
            "run-2",
            "/Users/x/code/eval-suite/phase2/runs/case-9/checkout",
            None,
            500_000,
        );
        let s_suite_main = make(SourceId::ClaudeCode, "suite-main", "/Users/x/code/eval-suite", None, 600_000);

        // Hidden-dir temp collapses to tmp bucket; OS folder Desktop/runs/<uuid> collapses to other.
        let s_htmp = make(
            SourceId::Antigravity,
            "ag-tmp",
            "/Users/x/.t3/userdata/antigravity-tmp/run-1/judge-a",
            None,
            700_000,
        );
        let s_desk = make(
            SourceId::Codex,
            "desk-run",
            "/Users/x/Desktop/runs/11111111-2222-3333-4444-555555555555",
            None,
            800_000,
        );

        let mut app = AppRecord::default();
        app.sessions.insert(
            "wt-1".into(),
            T3Session { started_by: Who::Person, subagent: false, parent: None, messages: vec![], stops: vec![] },
        );
        app.worktree_roots.insert(
            folder_key("/Users/x/.t3/worktrees/atlas/task-1").into_owned(),
            "/Users/x/code/atlas".to_owned(),
        );

        let sessions = [
            s_wt, s_main, s_sib, s_unlinked, s_nested, s_nont3_in_wt, s_parent_api, s_nested_api,
            s_run1, s_run2, s_suite_main, s_htmp, s_desk,
        ];
        let out = decide(Input { sessions: &sessions, history: vec![], app: Some(&app) });
        let refs = labels_for(&sessions, &out.decisions, "/Users/x", &app.worktree_roots);
        let r = |i: usize| refs[i].as_ref().unwrap();

        assert_eq!(r(0).key, r(1).key, "T3-linked worktree must merge with its main checkout");
        assert_eq!(r(0).key, r(2).key, "sibling -worktrees must merge with T3-linked checkout");
        assert_ne!(r(0).key, r(3).key, "unlinked .t3 worktree from another tool must stay isolated");
        assert_ne!(r(0).key, r(4).key, "nested repo inside T3 worktree must not inherit worktree root");
        assert_ne!(r(0).key, r(5).key, "non-T3 session in a T3 worktree path must not inherit T3 root");
        assert_ne!(r(6).key, r(7).key, "subfolder remote must not propagate upward to parent repo");
        assert_eq!(r(8).key, r(9).key, "phase1 and phase2 run checkouts collapse into one runtime project");
        assert_eq!(r(8).label, "eval-suite");
        assert_ne!(r(8).key, r(10).key, "runtime checkouts stay isolated from the enclosing repo");
        assert_eq!((r(11).label.as_str(), r(11).bucket), ("tmp", true));
        assert_eq!((r(12).label.as_str(), r(12).bucket), ("other", true));
    }

    #[test]
    fn file_identity_drops_temp_keeps_home_dotfiles_and_merges_git_worktrees() {
        let mut id = FileIdentity {
            tmpdir: Some("/custom/tmpdir/".into()),
            git_cache: HashMap::new(),
            by_name: HashMap::new(),
        };
        assert_eq!(id.key("/tmp/scratch.txt", None, None), None);
        assert_eq!(id.key("/private/tmp/scratch.txt", None, None), None);
        assert_eq!(id.key("/var/folders/ab/cd/T/scratch.txt", None, None), None);
        assert_eq!(id.key("/custom/tmpdir/scratch.txt", None, None), None);
        assert!(id.key("/Users/x/.claude/settings.json", None, None).is_some(), "home dot-folders must count");

        let base = PathBuf::from(std::env::var_os("HOME").unwrap_or_else(|| "/Users/x".into()))
            .join(".cache/agent-wrapped")
            .join(format!("test-file-id-{}", std::process::id()));
        let main = base.join("code/moonbase");
        let wt = base.join("wt/feat-9");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(main.join(".git/worktrees/feat-9")).unwrap();
        std::fs::create_dir_all(main.join("src")).unwrap();
        std::fs::create_dir_all(wt.join("src")).unwrap();
        std::fs::write(wt.join(".git"), format!("gitdir: {}/.git/worktrees/feat-9\n", main.display())).unwrap();

        let k_main = id.key(&main.join("src/lib.rs").to_string_lossy(), None, None);
        let k_wt = id.key(&wt.join("src/lib.rs").to_string_lossy(), None, None);
        let k_deleted_wt = id.key(&base.join(".t3/worktrees/moonbase/old-wt/src/lib.rs").to_string_lossy(), None, None);
        let k_deleted_claude_wt = id.key(&main.join(".claude/worktrees/gone-wt/src/lib.rs").to_string_lossy(), None, None);
        assert!(k_main.is_some());
        assert_eq!(k_main, k_wt, "on-disk worktree .git file must merge with main checkout");
        assert_eq!(k_main, k_deleted_wt, "deleted worktree layout must merge with live main checkout");
        assert_eq!(k_main, k_deleted_claude_wt, "deleted nested .claude/worktrees copy must merge with main checkout");
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn isolated_agent_workspaces_keep_separate_keys_sources_stacks_and_prompts() {
        use crate::authorship::{decide, Input};
        use crate::event::{Event, Sink, SourceId, Tokens};
        use crate::session::SessionAcc;

        let mut cl = SessionAcc::new(SourceId::ClaudeCode, "cl-ag".into(), 0, i64::MAX);
        cl.emit(Event::Session {
            id: Some("cl-ag"),
            parent: None,
            cwd: Some("/Users/x/WorkspaceApp/Agents/agent-11111111-2222-3333-4444-555555555555"),
            origin: None,
        });
        cl.emit(Event::Client { name: "cli" });
        cl.emit(Event::Model { name: "claude-sonnet-4-6" });
        cl.emit(Event::Prompt { ts: 1_000, key: 1, text: "build ui", quoted: false });
        cl.emit(Event::Response { ts: 1_500, key: None, model: "claude-sonnet-4-6", tokens: Tokens::default() });
        cl.emit(Event::FileEdit {
            ts: 2_000,
            path: "/Users/x/WorkspaceApp/Agents/agent-11111111-2222-3333-4444-555555555555/src/app.ts",
        });
        cl.emit(Event::Activity { ts: 62_000 });

        let mut cx = SessionAcc::new(SourceId::Codex, "cx-ag".into(), 0, i64::MAX);
        cx.emit(Event::Session {
            id: Some("cx-ag"),
            parent: None,
            cwd: Some("/Users/x/WorkspaceApp/Agents/agent-22222222-3333-4444-5555-666666666666"),
            origin: None,
        });
        cx.emit(Event::Client { name: "codex_cli_rs" });
        cx.emit(Event::Model { name: "gpt-5.4" });
        cx.emit(Event::Prompt { ts: 100_000, key: 2, text: "run py", quoted: false });
        cx.emit(Event::Response { ts: 100_500, key: None, model: "gpt-5.4", tokens: Tokens::default() });
        cx.emit(Event::FileEdit {
            ts: 101_000,
            path: "/Users/x/WorkspaceApp/Agents/agent-22222222-3333-4444-5555-666666666666/scripts/job.py",
        });
        cx.emit(Event::Activity { ts: 162_000 });

        let sessions = [cl.finish(0).unwrap(), cx.finish(0).unwrap()];
        let out = decide(Input { sessions: &sessions, history: vec![], app: None });
        let refs = labels_for(&sessions, &out.decisions, "/Users/x", &HashMap::new());
        let r_cl = refs[0].as_ref().unwrap();
        let r_cx = refs[1].as_ref().unwrap();
        assert_eq!(r_cl.label, "WorkspaceApp");
        assert_eq!(r_cx.label, "WorkspaceApp");
        assert_eq!(r_cl.group.as_deref(), Some("WorkspaceApp"));
        assert_eq!(r_cx.group.as_deref(), Some("WorkspaceApp"));
        assert_ne!(r_cl.key, r_cx.key, "sibling agent-<uuid> workspaces must not share one project key");

        let mut rows = vec![
            (r_cl.key.clone(), ProjectUsage { label: r_cl.label.clone(), group: r_cl.group.clone(), sessions: 1, prompts: 1, minutes: 1, minutes_alone: 1, first_activity: "2026-01-01".into(), last_activity: "2026-01-01".into(), sources: vec![], stack: vec![], tool_mix: vec![], shipping: Shipping::default() }),
            (r_cx.key.clone(), ProjectUsage { label: r_cx.label.clone(), group: r_cx.group.clone(), sessions: 1, prompts: 1, minutes: 1, minutes_alone: 1, first_activity: "2026-01-01".into(), last_activity: "2026-01-01".into(), sources: vec![], stack: vec![], tool_mix: vec![], shipping: Shipping::default() }),
        ];
        let mut file_id = FileIdentity::new(&sessions, &refs);
        fill(&mut rows, &refs, &sessions, &mut file_id);
        assert_eq!(rows[0].1.sources, vec!["claude-code"]);
        assert_eq!(rows[0].1.stack, vec!["typescript"]);
        assert_eq!(rows[1].1.sources, vec!["codex"]);
        assert_eq!(rows[1].1.stack, vec!["python"]);
        let groups: HashSet<&str> = rows.iter().map(|(k, p)| p.group.as_deref().unwrap_or(k.as_str())).collect();
        assert_eq!(groups.len(), 1, "sibling agent-<uuid> workspaces count as one display group in totals.projects");
    }
}

/// The project of each folder a prompt-history line names: that of a session in the same folder, else the folder's
/// own name. None for the home folder.
pub fn folder_refs<'a>(folders: impl Iterator<Item = &'a str>, sessions: &[SessionSummary], refs: &[Option<ProjectRef>], home: &str) -> Vec<Option<ProjectRef>> {
    let home = folder_key(home);
    let mut by_folder: HashMap<String, &ProjectRef> = HashMap::new();
    for (s, r) in sessions.iter().zip(refs) {
        if let (Some(cwd), Some(r)) = (s.cwd.as_deref(), r.as_ref()) {
            by_folder.entry(folder_key(cwd).into_owned()).or_insert(r);
        }
    }
    folders
        .map(|folder| {
            let key = folder_key(folder);
            if key.is_empty() || key == home {
                return None;
            }
            if let Some(r) = by_folder.get(key.as_ref()) {
                return Some((*r).clone());
            }
            // A folder no session names is labelled as a session there would be: a runtime workspace joins its
            // project's display group, scratch and temp folders their bucket, any other folder goes by its name.
            match project_label(folder, &home, None) {
                Label::Fixed(name) => Some(ProjectRef { key: format!("bucket:{name}"), label: name.to_string(), group: None, bucket: true }),
                Label::Isolated { name, root, group } => {
                    Some(ProjectRef { key: format!("runtime:{}", folder_key(root)), label: name.to_string(), group: group.map(str::to_string), bucket: false })
                }
                _ => {
                    let name = key.rsplit('/').next().filter(|n| !n.is_empty())?;
                    Some(ProjectRef { key: format!("dir:{key}"), label: name.to_string(), group: None, bucket: false })
                }
            }
        })
        .collect()
}
