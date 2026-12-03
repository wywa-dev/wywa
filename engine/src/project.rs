use crate::authorship::Decision;
use crate::recap::{ProjectUsage, Shipping, ToolUse};
use crate::ruleset::TOOL_KINDS;
use crate::session::SessionSummary;
use std::borrow::Cow;
use std::collections::{BTreeSet, HashMap, HashSet};

#[derive(Clone, Copy)]
enum Label<'a> {
    Folder(&'a str),
    Git {
        name: &'a str,
        root: Option<&'a str>,
    },
    Worktree {
        name: &'a str,
        root: &'a str,
    },
    Fixed(&'a str),
}

impl<'a> Label<'a> {
    fn name(self) -> &'a str {
        match self {
            Self::Folder(name)
            | Self::Git { name, .. }
            | Self::Worktree { name, .. }
            | Self::Fixed(name) => name,
        }
    }
}

#[derive(Default)]
struct Folder<'a> {
    name: Option<&'a str>,
    inferred_sessions: usize,
    git: HashMap<&'a str, usize>,
}

impl<'a> Folder<'a> {
    fn git_name(&self) -> Option<&'a str> {
        (self.git.len() == 1).then(|| *self.git.keys().next().unwrap())
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Project<'a> {
    Folder(&'a str),
    Git(&'a str),
}

pub fn labels_for(
    sessions: &[SessionSummary],
    decisions: &[Decision],
    home: &str,
) -> Vec<Option<String>> {
    let home = folder_key(home);
    let labels = folder_labels(sessions, &home);
    let paths: Vec<_> = sessions
        .iter()
        .zip(&labels)
        .map(|(s, label)| {
            let root = match label {
                Some(Label::Git { root, .. }) => *root,
                Some(Label::Worktree { root, .. }) => Some(*root),
                _ => None,
            };
            root.or(s.cwd.as_deref()).map(folder_key)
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
            Label::Git { name, .. } => {
                let folder = folders.entry(path).or_default();
                if folder.name.is_none() {
                    folder.name = path.rsplit('/').next();
                }
                *folder.git.entry(name).or_default() += 1;
            }
            Label::Fixed(_) => {}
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
    let names: HashMap<_, _> = roots
        .into_iter()
        .map(|(path, root)| {
            let project = if bases.contains(root) {
                root
            } else {
                aliases.get(root).copied().unwrap_or(root)
            };
            (
                path,
                folders[project]
                    .git_name()
                    .or(folders[project].name)
                    .unwrap(),
            )
        })
        .collect();

    labels
        .into_iter()
        .zip(&paths)
        .map(|(label, path)| {
            let label = label?;
            let name = match (label, path.as_deref()) {
                (Label::Folder(name) | Label::Worktree { name, .. }, Some(path)) => names
                    .get(path)
                    .copied()
                    .or_else(|| {
                        if candidates.contains(path) {
                            Some("other")
                        } else {
                            containing_project(path, &names)
                        }
                    })
                    .unwrap_or(name),
                _ => label.name(),
            };
            Some(name.to_string())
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
        for (&name, &count) in &folder.git {
            *projects.entry(Project::Git(name)).or_default() += count;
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
        .git_name()
        .map(Project::Git)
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

fn containing_project<'a>(path: &str, names: &HashMap<&str, &'a str>) -> Option<&'a str> {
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

fn folder_key(path: &str) -> Cow<'_, str> {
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

fn long_id(label: &str) -> bool {
    let hex = |part: &str| part.bytes().all(|b| b.is_ascii_hexdigit());
    if label.len() == 36
        && label.split('-').map(str::len).eq([8, 4, 4, 4, 12])
        && label.split('-').all(hex)
    {
        return true;
    }
    if label.len() >= 24 && hex(label) {
        return true;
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

fn folder_labels<'a>(ss: &'a [SessionSummary], home: &str) -> Vec<Option<Label<'a>>> {
    let folders: HashSet<&str> = ss.iter().filter_map(|s| s.cwd.as_deref()).collect();
    let mut shared: HashMap<(usize, &str), u32> = HashMap::new();
    for f in &folders {
        if let Some((x, y)) = worktree_pair(f) {
            *shared.entry((0, x)).or_insert(0) += 1;
            *shared.entry((1, y)).or_insert(0) += 1;
        }
    }
    ss.iter()
        .map(|s| {
            let label = s.cwd.as_deref().map(|cwd| {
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
                let root = match label {
                    Some(Label::Worktree { root, .. }) => Some(root),
                    _ => None,
                };
                Some(Label::Git { name, root })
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
    let mut end = 0;
    let parts: Vec<_> = cwd
        .split(['/', '\\'])
        .filter_map(|name| {
            end += name.len() + 1;
            (!name.is_empty()).then(|| (&cwd[..end - 1], name))
        })
        .collect();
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
        Some(name) if long_id(name) => Label::Fixed("other"),
        Some(name) if worktree.is_some() => Label::Worktree { name, root },
        Some(name) => Label::Folder(name),
        None => Label::Fixed("~"),
    }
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

fn worktree_project<'a>(
    parts: &[(&'a str, &'a str)],
    managed: Option<&str>,
) -> Option<(&'a str, &'a str)> {
    for (i, &(path, name)) in parts.iter().enumerate() {
        let lower = name.to_ascii_lowercase();
        if let Some(repo) = lower
            .strip_suffix("-worktrees")
            .or(lower.strip_suffix(".worktrees"))
            .filter(|r| !r.is_empty())
        {
            let suffix_len = name.len() - repo.len();
            return Some((&path[..path.len() - suffix_len], &name[..repo.len()]));
        }
        if !matches!(lower.as_str(), "worktrees" | ".worktrees") || i == 0 {
            continue;
        }
        let (parent, directory) = parts[i - 1];
        if directory.eq_ignore_ascii_case(".claude") {
            return i.checked_sub(2).map(|repo| parts[repo]);
        }
        if directory.starts_with('.') {
            let first = parts.get(i + 1).copied();
            let second = parts.get(i + 2).copied();
            return second.filter(|&(_, repo)| Some(repo) == managed).or(first);
        }
        return Some((parent, directory));
    }
    None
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

pub fn fill(projects: &mut [ProjectUsage], labels: &[Option<String>], sessions: &[SessionSummary]) {
    let mut by_label: HashMap<String, ProjectFacts> = projects.iter().map(|p| (p.label.clone(), ProjectFacts::default())).collect();
    for (label, session) in labels.iter().zip(sessions) {
        let Some(facts) = label.as_ref().and_then(|label| by_label.get_mut(label)) else { continue };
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
        facts.files.extend(&session.files);
    }
    for project in projects {
        let facts = by_label.remove(&project.label).unwrap();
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
}
