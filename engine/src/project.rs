use crate::authorship::Decision;
use crate::event::hash;
use crate::recap::{ProjectUsage, Shipping, ToolUse};
use crate::ruleset::TOOL_KINDS;
use crate::session::SessionSummary;
use std::borrow::Cow;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Component, Path, PathBuf};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ProjectRef {
    /// Canonical repository identity, used for attribution, source allowlisting, and file dedup.
    pub key: String,
    /// Display label shown in recap output.
    pub label: String,
    /// Display group shared by sibling runtime workspaces (merged locally for display and counted once in `totals.projects`, never merged in smarter-mode packs).
    pub group: Option<String>,
    /// True only for inferred non-project buckets (`~`, `tmp`, `other`, or container-collapsed folders).
    pub bucket: bool,
    /// Outermost-to-innermost `dir:` ancestor keys for cross-machine non-git project grouping (never exported as plaintext).
    pub ancestors: Vec<String>,
    /// Dotted-sibling `dir:` alias keys (e.g. `dir:~/code/app.worktrees` -> `dir:~/code/app`) for cross-machine reconciliation.
    pub aliases: Vec<String>,
    /// Case-folded `dir:` key for cross-OS merging when a case-preserving Linux export meets a case-folding machine.
    pub folded_key: Option<String>,
    /// Case-folded `dir:` ancestor keys corresponding to `ancestors` for cross-OS merging.
    pub folded_ancestors: Vec<String>,
    /// Case-folded `dir:` alias keys corresponding to `aliases` for cross-OS merging.
    pub folded_aliases: Vec<String>,
}

impl ProjectRef {
    pub fn new(key: String, label: String, group: Option<String>, bucket: bool) -> Self {
        Self {
            key,
            label,
            group,
            bucket,
            ancestors: Vec::new(),
            aliases: Vec::new(),
            folded_key: None,
            folded_ancestors: Vec::new(),
            folded_aliases: Vec::new(),
        }
    }
}

/// Normalizes a path/file/project key for cross-OS case-folding merges: NFC-normalizes and
/// full-Unicode-lowercases paths and relative file segments while preserving non-forge git
/// remote prefixes before `\0`.
pub fn fold_key_string(s: &str) -> Cow<'_, str> {
    if let Some((prefix, rel)) = s.split_once('\0') {
        let rel_nfc = crate::nfc::nfc(rel);
        if matches!(rel_nfc, Cow::Owned(_)) || rel_nfc.chars().any(char::is_uppercase) {
            Cow::Owned(format!("{prefix}\0{}", rel_nfc.to_lowercase()))
        } else {
            Cow::Borrowed(s)
        }
    } else {
        let s_nfc = crate::nfc::nfc(s);
        if matches!(s_nfc, Cow::Owned(_)) || s_nfc.chars().any(char::is_uppercase) {
            Cow::Owned(s_nfc.to_lowercase())
        } else {
            Cow::Borrowed(s)
        }
    }
}

/// Returns outermost-to-innermost `dir:<ancestor>` keys for a portable `dir:` project key,
/// stopping before `~` and `/`.
pub fn dir_ancestors(dir_key: &str) -> Vec<String> {
    let Some(path) = dir_key.strip_prefix("dir:") else {
        return Vec::new();
    };
    let mut out: Vec<String> = ancestors(path)
        .filter(|a| !a.is_empty() && *a != "~" && *a != "/")
        .map(|a| format!("dir:{a}"))
        .collect();
    out.reverse();
    out
}

/// Returns dotted-sibling `dir:<alias>` keys for a portable `dir:` project key
/// (closest sibling first, matching `aliases(path)` in `labels_for`).
pub fn dir_aliases(dir_key: &str) -> Vec<String> {
    let Some(path) = dir_key.strip_prefix("dir:") else {
        return Vec::new();
    };
    aliases(path).map(|a| format!("dir:{a}")).collect()
}

/// Reconciles uncollapsed `dir:` projects across merged sessions using their salted ancestor keys,
/// dotted-sibling alias keys, and git checkouts' salted directory + ancestor chains, mirroring
/// `labels_for`'s container detection, git-folder promotion, dotted aliasing, and ancestor root
/// selection on the combined session set.
pub fn reconcile_dir_projects(sessions: &mut [SessionSummary], decisions: &[Decision]) {
    #[derive(Clone, Debug, PartialEq, Eq, Hash)]
    enum ChildProj {
        Dir(String),
        Git(String),
    }
    struct DirNode {
        label_counts: HashMap<String, usize>,
        depth: usize,
        ancestors: Vec<String>,
        aliases: Vec<String>,
        own_inferred: usize,
        git: HashMap<(String, String), usize>,
    }
    impl DirNode {
        fn git_info(&self) -> Option<(&str, &str)> {
            (self.git.len() == 1).then(|| {
                let (k, n) = self.git.keys().next().unwrap();
                (k.as_str(), n.as_str())
            })
        }
        fn proj(&self, key: &str) -> Option<ChildProj> {
            self.git_info()
                .map(|(gk, _)| ChildProj::Git(gk.to_string()))
                .or_else(|| (self.own_inferred > 0).then(|| ChildProj::Dir(key.to_string())))
        }
        fn best_label(&self) -> String {
            self.label_counts
                .iter()
                .max_by(|(la, ca), (lb, cb)| ca.cmp(cb).then_with(|| lb.cmp(la)))
                .map(|(l, _)| l.clone())
                .unwrap_or_default()
        }
    }

    let mut nodes: HashMap<String, DirNode> = HashMap::new();
    for (s, d) in sessions.iter().zip(decisions) {
        if d.subagent || s.intervals.is_empty() {
            continue;
        }
        let Some(Some(p)) = s.precomputed_project.as_ref() else {
            continue;
        };
        if p.bucket {
            continue;
        }
        if p.key.starts_with("dir:") {
            let entry = nodes.entry(p.key.clone()).or_insert_with(|| DirNode {
                label_counts: HashMap::new(),
                depth: p.ancestors.len(),
                ancestors: p.ancestors.clone(),
                aliases: p.aliases.clone(),
                own_inferred: 0,
                git: HashMap::new(),
            });
            if entry.ancestors.is_empty() && !p.ancestors.is_empty() {
                entry.ancestors = p.ancestors.clone();
                entry.depth = p.ancestors.len();
            }
            if entry.aliases.is_empty() && !p.aliases.is_empty() {
                entry.aliases = p.aliases.clone();
            }
            *entry.label_counts.entry(p.label.clone()).or_default() += 1;
            entry.own_inferred += 1;
        } else if p.key.starts_with("git:") && !p.ancestors.is_empty() {
            let self_dir = p.ancestors.last().unwrap().clone();
            let strict_ancs = p.ancestors[..p.ancestors.len() - 1].to_vec();
            let entry = nodes.entry(self_dir).or_insert_with(|| DirNode {
                label_counts: HashMap::new(),
                depth: strict_ancs.len(),
                ancestors: strict_ancs.clone(),
                aliases: Vec::new(),
                own_inferred: 0,
                git: HashMap::new(),
            });
            if entry.ancestors.is_empty() && !strict_ancs.is_empty() {
                entry.ancestors = strict_ancs;
                entry.depth = entry.ancestors.len();
            }
            *entry.git.entry((p.key.clone(), p.label.clone())).or_default() += 1;
        }
    }
    if nodes.is_empty() {
        return;
    }

    let mut ordered: Vec<String> = nodes.keys().cloned().collect();
    ordered.sort_by(|a, b| nodes[a].depth.cmp(&nodes[b].depth).then_with(|| a.cmp(b)));

    // Detect container folders identically to `container_candidates` in `labels_for`:
    // non-git folder with 2+ distinct child projects (after dotted-sibling alias collapsing)
    // and fewer own working sessions than child working sessions combined.
    let mut containers: HashSet<String> = HashSet::new();
    let mut descendants: HashMap<String, HashMap<ChildProj, usize>> = HashMap::new();
    for key in ordered.iter().rev() {
        let node = &nodes[key];
        let parent = node.ancestors.iter().rev().find(|a| nodes.contains_key(*a)).cloned();
        let mut children = descendants.remove(key).unwrap_or_default();
        let own = node.own_inferred + node.git.values().sum::<usize>();
        let child_sessions: usize = children.values().sum();
        let distinct_children = {
            let mut mapped = children.keys().map(|proj| match proj {
                ChildProj::Dir(dk) => nodes
                    .get(dk)
                    .and_then(|n| {
                        n.aliases
                            .iter()
                            .filter(|a| !containers.contains(*a))
                            .find_map(|a| nodes.get(a).and_then(|an| an.proj(a)))
                    })
                    .unwrap_or_else(|| proj.clone()),
                ChildProj::Git(_) => proj.clone(),
            });
            mapped.next().is_some_and(|first| mapped.any(|p| p != first))
        };
        let is_container = node.git.is_empty() && children.len() >= 2 && own < child_sessions && distinct_children;
        if is_container {
            containers.insert(key.clone());
        }
        let Some(parent) = parent else { continue };
        let node_proj = (!is_container).then(|| node.proj(key)).flatten();
        if let Some(proj) = node_proj {
            let mut inferred = node.own_inferred;
            children.retain(|p, count| {
                if matches!(p, ChildProj::Dir(_)) {
                    inferred += *count;
                    false
                } else {
                    true
                }
            });
            if inferred > 0 {
                *children.entry(proj).or_default() += inferred;
            }
        }
        for ((git_key, _), &count) in &node.git {
            *children.entry(ChildProj::Git(git_key.clone())).or_default() += count;
        }
        let into = descendants.entry(parent).or_default();
        for (proj, count) in children {
            *into.entry(proj).or_default() += count;
        }
    }

    let mut roots: HashMap<String, String> = HashMap::new();
    for key in &ordered {
        let root = if nodes[key].git.is_empty() {
            nodes[key]
                .ancestors
                .iter()
                .rev()
                .find_map(|a| roots.get(a).cloned())
                .or_else(|| (!containers.contains(key)).then(|| key.clone()))
        } else {
            Some(key.clone())
        };
        if let Some(r) = root {
            roots.insert(key.clone(), r);
        }
    }

    let alias_map: HashMap<String, String> = roots
        .iter()
        .filter_map(|(k, r)| {
            if k != r || !nodes[k].git.is_empty() {
                return None;
            }
            nodes[k]
                .aliases
                .iter()
                .find(|a| roots.contains_key(*a))
                .map(|base| (k.clone(), base.clone()))
        })
        .collect();
    let bases: HashSet<&str> = alias_map.values().map(String::as_str).collect();
    let resolved: HashMap<String, String> = roots
        .into_iter()
        .map(|(k, r)| {
            let project = if bases.contains(r.as_str()) {
                r
            } else {
                alias_map.get(&r).cloned().unwrap_or(r)
            };
            (k, project)
        })
        .collect();

    let best_labels: HashMap<String, String> = nodes
        .iter()
        .map(|(k, n)| (k.clone(), n.best_label()))
        .collect();

    for s in sessions.iter_mut() {
        let Some(Some(p)) = s.precomputed_project.as_mut() else {
            continue;
        };
        if p.bucket || !p.key.starts_with("dir:") {
            continue;
        }
        let resolved_root = resolved
            .get(&p.key)
            .cloned()
            .or_else(|| {
                (!containers.contains(&p.key))
                    .then(|| {
                        p.ancestors
                            .iter()
                            .rev()
                            .chain(p.aliases.iter())
                            .find_map(|a| resolved.get(a).cloned())
                    })
                    .flatten()
            });
        if let Some(root_key) = resolved_root {
            if let Some((git_key, git_label)) = nodes.get(&root_key).and_then(|n| n.git_info()) {
                p.key = git_key.to_string();
                p.label = git_label.to_string();
            } else {
                p.key = root_key.clone();
                if let Some(lbl) = best_labels.get(&root_key).filter(|l| !l.is_empty()) {
                    p.label = lbl.clone();
                }
            }
        } else if containers.contains(&p.key) {
            *p = ProjectRef::new("bucket:other".into(), "other".into(), None, true);
        }
    }
}

/// Replaces path- or remote-bearing prefixes (`git:`, `dir:`, `runtime:`) with a caller-supplied keyed
/// 64-bit hash so exported session summaries carry no file paths or reversible hashes.
pub fn canonical_project_key_with(key: &str, hash_fn: impl Fn(&[u8], &[u8]) -> u64) -> String {
    if let Some(rest) = key.strip_prefix("git:") {
        format!("git:{:016x}", hash_fn(b"proj:git", rest.as_bytes()))
    } else if let Some(rest) = key.strip_prefix("dir:") {
        format!("dir:{:016x}", hash_fn(b"proj:dir", rest.as_bytes()))
    } else if let Some(rest) = key.strip_prefix("runtime:") {
        format!("runtime:{:016x}", hash_fn(b"proj:runtime", rest.as_bytes()))
    } else {
        key.to_string()
    }
}

pub fn canonical_project_key(key: &str) -> String {
    canonical_project_key_with(key, |_, bytes| hash(bytes))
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

pub(crate) fn portable_dir_key(path: &str, home: Option<&str>) -> String {
    if let Some(h) = home.filter(|h| !h.is_empty() && *h != "/") {
        if path == h {
            return "~".to_string();
        }
        if let Some(rest) = path.strip_prefix(h).and_then(|r| r.strip_prefix('/')) {
            return format!("~/{rest}");
        }
    }
    path.to_string()
}

#[derive(Clone, Debug)]
struct GitRootInfo {
    main_root: String,
    this_root: String,
    git_dir: PathBuf,
    common_dir: PathBuf,
    base_dir: PathBuf,
}

fn is_submodule_gitdir(gd_slash: &str) -> bool {
    gd_slash.contains("/.git/modules/")
        || gd_slash
            .split_once("/.git/worktrees/")
            .is_some_and(|(_, tail)| tail.contains("/modules/"))
        || gd_slash
            .split_once("/worktrees/")
            .is_some_and(|(_, tail)| tail.contains("/modules/"))
}

fn read_git_remote_from_config(config: &Path, base_dir: &Path) -> Option<(String, String)> {
    let meta = std::fs::metadata(config).ok()?;
    if !meta.is_file() || meta.len() > 256 * 1024 {
        return None;
    }
    let text = std::fs::read_to_string(config).ok()?;
    let mut current_remote: Option<String> = None;
    let mut origin: Option<(String, String)> = None;
    let mut fallback: Option<(String, String, String)> = None;
    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            let inner = line[1..line.len() - 1].trim();
            current_remote = None;
            if let Some(rest) = inner.strip_prefix("remote").or_else(|| inner.strip_prefix("REMOTE")) {
                let rest = rest.trim();
                if rest.starts_with('"') && rest.ends_with('"') && rest.len() >= 2 {
                    current_remote = Some(rest[1..rest.len() - 1].to_string());
                }
            }
            continue;
        }
        let Some(ref rname) = current_remote else { continue };
        let Some((k, v)) = line.split_once('=') else { continue };
        if !k.trim().eq_ignore_ascii_case("url") {
            continue;
        }
        let url = v
            .split(['#', ';'])
            .next()
            .unwrap_or("")
            .trim()
            .trim_matches('"');
        let (Some(gkey), Some(gname)) = (
            crate::rules::repo_key_in_dir(url, Some(base_dir)),
            crate::rules::repo_name(url),
        ) else {
            continue;
        };
        if rname.eq_ignore_ascii_case("origin") {
            origin = Some((gkey, gname));
            break;
        }
        if fallback.as_ref().is_none_or(|(prev, _, _)| rname < prev) {
            fallback = Some((rname.clone(), gkey, gname));
        }
    }
    origin.or_else(|| fallback.map(|(_, k, n)| (k, n)))
}

fn read_git_remote_cached(
    info: &GitRootInfo,
    cache: &mut HashMap<PathBuf, Option<(String, String)>>,
) -> Option<(String, String)> {
    if let Some(hit) = cache
        .entry(info.git_dir.clone())
        .or_insert_with(|| read_git_remote_from_config(&info.git_dir.join("config"), &info.base_dir))
        .clone()
    {
        return Some(hit);
    }
    if info.common_dir != info.git_dir {
        return cache
            .entry(info.common_dir.clone())
            .or_insert_with(|| read_git_remote_from_config(&info.common_dir.join("config"), &info.base_dir))
            .clone();
    }
    None
}

fn resolve_git_root_on_disk(
    raw_path: &str,
    require_dir_exists: bool,
    home_norm: Option<&str>,
    cache: &mut HashMap<PathBuf, Option<GitRootInfo>>,
) -> Option<GitRootInfo> {
    let mut d = Path::new(raw_path).to_path_buf();
    if !d.is_absolute() {
        return None;
    }
    if require_dir_exists {
        if !d.is_dir() {
            return None;
        }
    } else {
        while !d.is_dir() {
            if !d.pop() || d.as_os_str().is_empty() {
                return None;
            }
        }
    }
    let mut chain = Vec::new();
    let mut res = None;
    loop {
        if d.parent().is_none() {
            break;
        }
        if home_norm.is_some_and(|h| folder_key(&d.to_string_lossy()) == h) {
            break;
        }
        if let Some(cached) = cache.get(&d) {
            res = cached.clone();
            break;
        }
        chain.push(d.clone());
        let g = d.join(".git");
        if g.is_dir() {
            let this_root = folder_key(&d.to_string_lossy()).into_owned();
            let main_root = canonical_root_dir(&this_root);
            res = Some(GitRootInfo {
                main_root,
                this_root,
                git_dir: g.clone(),
                common_dir: g,
                base_dir: d.clone(),
            });
            break;
        }
        if g.is_file() {
            let this_root = folder_key(&d.to_string_lossy()).into_owned();
            let git_dir_opt = std::fs::read_to_string(&g).ok().and_then(|txt| {
                let gd = txt.split_once("gitdir:")?.1.lines().next()?.trim();
                if gd.is_empty() {
                    return None;
                }
                let p = Path::new(gd);
                Some(if p.is_absolute() { clean_lexical(p) } else { clean_lexical(&d.join(p)) })
            });
            if let Some(git_dir) = git_dir_opt {
                let gd_slash = git_dir.to_string_lossy().replace('\\', "/");
                let is_submodule = is_submodule_gitdir(&gd_slash);
                let common_dir = std::fs::read_to_string(git_dir.join("commondir"))
                    .ok()
                    .and_then(|txt| {
                        let cd = txt.lines().next()?.trim();
                        if cd.is_empty() {
                            return None;
                        }
                        let p = Path::new(cd);
                        Some(if p.is_absolute() {
                            clean_lexical(p)
                        } else {
                            clean_lexical(&git_dir.join(p))
                        })
                    })
                    .unwrap_or_else(|| {
                        if !is_submodule {
                            if let Some((main, _)) = gd_slash.split_once("/.git/worktrees/") {
                                return PathBuf::from(format!("{main}/.git"));
                            }
                        }
                        git_dir.clone()
                    });
                let (main_root, base_dir) = if is_submodule {
                    (canonical_root_dir(&this_root), d.clone())
                } else {
                    let cd_slash = common_dir.to_string_lossy().replace('\\', "/");
                    if let Some(main) = cd_slash.strip_suffix("/.git") {
                        (canonical_root_dir(main), PathBuf::from(main))
                    } else if let Some((main, _)) = gd_slash.split_once("/.git/worktrees/") {
                        (canonical_root_dir(main), PathBuf::from(main))
                    } else if common_dir != git_dir {
                        (canonical_root_dir(&folder_key(&cd_slash)), common_dir.clone())
                    } else {
                        (canonical_root_dir(&this_root), d.clone())
                    }
                };
                res = Some(GitRootInfo {
                    main_root,
                    this_root,
                    git_dir,
                    common_dir,
                    base_dir,
                });
            } else {
                let main_root = canonical_root_dir(&this_root);
                res = Some(GitRootInfo {
                    main_root,
                    this_root,
                    git_dir: g.clone(),
                    common_dir: g,
                    base_dir: d.clone(),
                });
            }
            break;
        }
        if !d.pop() {
            break;
        }
    }
    for c in chain {
        cache.insert(c, res.clone());
    }
    res
}

pub fn labels_for<'a>(
    sessions: &'a [SessionSummary],
    decisions: &[Decision],
    home: &str,
    worktree_roots: &'a HashMap<String, String>,
) -> Vec<Option<ProjectRef>> {
    let home = folder_key(home);
    let home_opt = (!home.is_empty() && home.as_ref() != "/").then_some(home.as_ref());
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
    let base_labels = folder_labels(sessions, &effective_cwds, &home);
    let mut git_root_cache: HashMap<PathBuf, Option<GitRootInfo>> = HashMap::new();
    let mut remote_cache: HashMap<PathBuf, Option<(String, String)>> = HashMap::new();
    let disk_git: Vec<Option<(String, String, String)>> = sessions
        .iter()
        .zip(&effective_cwds)
        .zip(&base_labels)
        .map(|((s, cwd), label)| {
            if s.repo.is_some() {
                return None;
            }
            if !matches!(label, Some(Label::Folder(_) | Label::Worktree { .. })) {
                return None;
            }
            let cwd = (*cwd)?;
            let info = resolve_git_root_on_disk(cwd, true, home_opt, &mut git_root_cache)
                .or_else(|| {
                    if let Some(Label::Worktree { root, .. }) = label {
                        if *root != cwd {
                            return resolve_git_root_on_disk(root, true, home_opt, &mut git_root_cache);
                        }
                    }
                    None
                })?;
            let (git_key, git_name) = read_git_remote_cached(&info, &mut remote_cache)?;
            Some((git_key, git_name, info.main_root))
        })
        .collect();
    let labels: Vec<Option<Label<'_>>> = base_labels
        .into_iter()
        .zip(&disk_git)
        .map(|(label, dg)| {
            if let Some((key, name, main_root)) = dg.as_ref() {
                Some(Label::Git {
                    name: name.as_str(),
                    key: key.as_str(),
                    root: Some(main_root.as_str()),
                })
            } else {
                label
            }
        })
        .collect();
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
                (Label::Fixed(name), _) => ProjectRef::new(format!("bucket:{name}"), name.to_string(), None, true),
                (Label::Isolated { name, group, .. }, Some(path)) => ProjectRef::new(
                    format!("runtime:{}", portable_dir_key(path, home_opt)),
                    name.to_string(),
                    group.map(str::to_string),
                    false,
                ),
                (Label::Isolated { name, root, group }, None) => ProjectRef::new(
                    format!("runtime:{}", portable_dir_key(&folder_key(root), home_opt)),
                    name.to_string(),
                    group.map(str::to_string),
                    false,
                ),
                (Label::Git { name, key, .. }, _) => ProjectRef::new(format!("git:{key}"), name.to_string(), None, false),
                (Label::Folder(name) | Label::Worktree { name, .. }, Some(path)) => {
                    if let Some(&(project, git, display)) = resolved.get(path) {
                        let key = match git {
                            Some(g) => format!("git:{g}"),
                            None => format!("dir:{}", portable_dir_key(project, home_opt)),
                        };
                        ProjectRef::new(key, display.to_string(), None, false)
                    } else if candidates.contains(path) {
                        ProjectRef::new("bucket:other".to_string(), "other".to_string(), None, true)
                    } else if let Some((project, git, display)) = containing_project(path, &resolved) {
                        let key = match git {
                            Some(g) => format!("git:{g}"),
                            None => format!("dir:{}", portable_dir_key(project, home_opt)),
                        };
                        ProjectRef::new(key, display.to_string(), None, false)
                    } else {
                        ProjectRef::new(format!("dir:{}", portable_dir_key(path, home_opt)), name.to_string(), None, false)
                    }
                }
                (Label::Folder(name) | Label::Worktree { name, .. }, None) => ProjectRef::new(
                    format!("label:{}", name.to_ascii_lowercase()),
                    name.to_string(),
                    None,
                    false,
                ),
            };
            Some(pref)
        })
        .collect()
}

/// Returns `(resolved_refs, raw_refs)` using one shared filesystem pass:
/// `resolved_refs` is identical to `labels_for` (for `FileIdentity` and orphan history labels),
/// while `raw_refs` keeps each session's uncollapsed `dir:` key + full `dir:` ancestors
/// (and `git:` key + self/ancestor `dir:` chain) so `reconcile_dir_projects` reproduces
/// `labels_for` on the combined multi-machine session set.
pub fn labels_and_raw_for<'a>(
    sessions: &'a [SessionSummary],
    decisions: &[Decision],
    home: &str,
    worktree_roots: &'a HashMap<String, String>,
) -> (Vec<Option<ProjectRef>>, Vec<Option<ProjectRef>>) {
    let home = folder_key(home);
    let home_opt = (!home.is_empty() && home.as_ref() != "/").then_some(home.as_ref());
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
    let base_labels = folder_labels(sessions, &effective_cwds, &home);
    let mut git_root_cache: HashMap<PathBuf, Option<GitRootInfo>> = HashMap::new();
    let mut remote_cache: HashMap<PathBuf, Option<(String, String)>> = HashMap::new();
    let disk_git: Vec<Option<(String, String, String)>> = sessions
        .iter()
        .zip(&effective_cwds)
        .zip(&base_labels)
        .map(|((s, cwd), label)| {
            if s.repo.is_some() {
                return None;
            }
            if !matches!(label, Some(Label::Folder(_) | Label::Worktree { .. })) {
                return None;
            }
            let cwd = (*cwd)?;
            let info = resolve_git_root_on_disk(cwd, true, home_opt, &mut git_root_cache)
                .or_else(|| {
                    if let Some(Label::Worktree { root, .. }) = label {
                        if *root != cwd {
                            return resolve_git_root_on_disk(root, true, home_opt, &mut git_root_cache);
                        }
                    }
                    None
                })?;
            let (git_key, git_name) = read_git_remote_cached(&info, &mut remote_cache)?;
            Some((git_key, git_name, info.main_root))
        })
        .collect();
    let labels: Vec<Option<Label<'_>>> = base_labels
        .into_iter()
        .zip(&disk_git)
        .map(|(label, dg)| {
            if let Some((key, name, main_root)) = dg.as_ref() {
                Some(Label::Git {
                    name: name.as_str(),
                    key: key.as_str(),
                    root: Some(main_root.as_str()),
                })
            } else {
                label
            }
        })
        .collect();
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

    let raw_refs: Vec<Option<ProjectRef>> = labels
        .iter()
        .zip(&paths)
        .map(|(&label, path)| {
            let label = label?;
            let pref = match (label, path.as_deref()) {
                (Label::Fixed(name), _) => {
                    ProjectRef::new(format!("bucket:{name}"), name.to_string(), None, true)
                }
                (Label::Isolated { name, group, .. }, Some(p)) => ProjectRef::new(
                    format!("runtime:{}", portable_dir_key(p, home_opt)),
                    name.to_string(),
                    group.map(str::to_string),
                    false,
                ),
                (Label::Isolated { name, root, group }, None) => ProjectRef::new(
                    format!("runtime:{}", portable_dir_key(&folder_key(root), home_opt)),
                    name.to_string(),
                    group.map(str::to_string),
                    false,
                ),
                (Label::Git { name, key, .. }, path_opt) => {
                    let mut pr = ProjectRef::new(format!("git:{key}"), name.to_string(), None, false);
                    if let Some(p) = path_opt {
                        let dkey = format!("dir:{}", portable_dir_key(p, home_opt));
                        let mut ancs = dir_ancestors(&dkey);
                        if dkey != "dir:~" && dkey != "dir:/" && dkey != "dir:" {
                            ancs.push(dkey);
                        }
                        pr.ancestors = ancs;
                    }
                    pr
                }
                (Label::Folder(name) | Label::Worktree { name, .. }, Some(p)) => {
                    let dkey = format!("dir:{}", portable_dir_key(p, home_opt));
                    let ancs = dir_ancestors(&dkey);
                    let als = dir_aliases(&dkey);
                    let mut pr = ProjectRef::new(dkey, name.to_string(), None, false);
                    pr.ancestors = ancs;
                    pr.aliases = als;
                    pr
                }
                (Label::Folder(name) | Label::Worktree { name, .. }, None) => ProjectRef::new(
                    format!("label:{}", name.to_ascii_lowercase()),
                    name.to_string(),
                    None,
                    false,
                ),
            };
            Some(pref)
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

    let resolved_refs = sessions
        .iter()
        .zip(labels.into_iter().zip(&paths))
        .map(|(_session, (label, path))| {
            let label = label?;
            let pref = match (label, path.as_deref()) {
                (Label::Fixed(name), _) => ProjectRef::new(format!("bucket:{name}"), name.to_string(), None, true),
                (Label::Isolated { name, group, .. }, Some(path)) => ProjectRef::new(
                    format!("runtime:{}", portable_dir_key(path, home_opt)),
                    name.to_string(),
                    group.map(str::to_string),
                    false,
                ),
                (Label::Isolated { name, root, group }, None) => ProjectRef::new(
                    format!("runtime:{}", portable_dir_key(&folder_key(root), home_opt)),
                    name.to_string(),
                    group.map(str::to_string),
                    false,
                ),
                (Label::Git { name, key, .. }, _) => ProjectRef::new(format!("git:{key}"), name.to_string(), None, false),
                (Label::Folder(name) | Label::Worktree { name, .. }, Some(path)) => {
                    if let Some(&(project, git, display)) = resolved.get(path) {
                        let key = match git {
                            Some(g) => format!("git:{g}"),
                            None => format!("dir:{}", portable_dir_key(project, home_opt)),
                        };
                        ProjectRef::new(key, display.to_string(), None, false)
                    } else if candidates.contains(path) {
                        ProjectRef::new("bucket:other".to_string(), "other".to_string(), None, true)
                    } else if let Some((project, git, display)) = containing_project(path, &resolved) {
                        let key = match git {
                            Some(g) => format!("git:{g}"),
                            None => format!("dir:{}", portable_dir_key(project, home_opt)),
                        };
                        ProjectRef::new(key, display.to_string(), None, false)
                    } else {
                        ProjectRef::new(format!("dir:{}", portable_dir_key(path, home_opt)), name.to_string(), None, false)
                    }
                }
                (Label::Folder(name) | Label::Worktree { name, .. }, None) => ProjectRef::new(
                    format!("label:{}", name.to_ascii_lowercase()),
                    name.to_string(),
                    None,
                    false,
                ),
            };
            Some(pref)
        })
        .collect();
    (resolved_refs, raw_refs)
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
    if windows && path.chars().any(char::is_uppercase) {
        Cow::Owned(path.to_lowercase())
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
    inline: bool,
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
                return Some(WorktreeMatch { root, name: rname, rel_start: i + 2, inline: true });
            }
            let suffix_len = name.len() - repo.len();
            return Some(WorktreeMatch {
                root: &path[..path.len() - suffix_len],
                name: &name[..repo.len()],
                rel_start: i + 2,
                inline: true,
            });
        }
        if !matches!(lower.as_str(), "worktrees" | ".worktrees") || i == 0 {
            continue;
        }
        let (parent, directory) = parts[i - 1];
        if directory.eq_ignore_ascii_case(".claude") {
            let (root, rname) = i.checked_sub(2).map(|repo| parts[repo])?;
            return Some(WorktreeMatch { root, name: rname, rel_start: i + 2, inline: true });
        }
        if directory.starts_with('.') {
            if let Some(&(root, rname)) = parts.get(i + 2).filter(|&&(_, repo)| Some(repo) == managed) {
                return Some(WorktreeMatch { root, name: rname, rel_start: i + 4, inline: false });
            }
            let &(root, rname) = parts.get(i + 1)?;
            return Some(WorktreeMatch { root, name: rname, rel_start: i + 3, inline: false });
        }
        return Some(WorktreeMatch { root: parent, name: directory, rel_start: i + 2, inline: true });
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

struct WorktreeFile<'a> {
    repo_name: String,
    wt_root: String,
    inline_parent: Option<&'a str>,
    rel: String,
}

fn worktree_layout(norm: &str) -> Option<WorktreeFile<'_>> {
    let parts = split_path_parts(norm);
    let m = parse_worktree(&parts, None)?;
    if m.rel_start >= parts.len() {
        return None;
    }
    let repo_name = strip_tool_suffix(&m.name.to_ascii_lowercase()).to_string();
    let wt_root = parts[m.rel_start - 1].0.to_string();
    let inline_parent = m.inline.then_some(m.root);
    let rel = parts[m.rel_start..].iter().map(|(_, s)| *s).collect::<Vec<_>>().join("/");
    Some(WorktreeFile { repo_name, wt_root, inline_parent, rel })
}

fn register_in(map: &mut HashMap<String, Option<String>>, name: &str, root_id: &str) {
    if name.is_empty() {
        return;
    }
    match map.get_mut(name) {
        None => {
            map.insert(name.to_string(), Some(root_id.to_string()));
        }
        Some(slot) if slot.as_deref() != Some(root_id) => {
            *slot = None;
        }
        _ => {}
    }
}

/// Resolves edited file paths to stable file identities: drops temp scratch folders, keeps home
/// dot-folders, keys git-backed files by `git:<repo_key>\0<rel>` when a remote is known, and keys
/// non-git files relative to the machine's home folder (`dir:~/...\0<rel>`).
pub struct FileIdentity {
    tmpdir: Option<String>,
    home: Option<String>,
    worktree_roots: HashMap<String, String>,
    git_cache: HashMap<PathBuf, Option<GitRootInfo>>,
    remote_cache: HashMap<PathBuf, Option<(String, String)>>,
    by_name_disk: HashMap<String, Option<String>>,
    by_name_fallback: HashMap<String, Option<String>>,
}

impl Default for FileIdentity {
    fn default() -> Self {
        let tmpdir = std::env::var_os("TMPDIR")
            .map(|v| folder_key(&v.to_string_lossy()).to_ascii_lowercase())
            .filter(|t| !t.is_empty() && t != "/")
            .map(|t| format!("{t}/"));
        Self {
            tmpdir,
            home: None,
            worktree_roots: HashMap::new(),
            git_cache: HashMap::new(),
            remote_cache: HashMap::new(),
            by_name_disk: HashMap::new(),
            by_name_fallback: HashMap::new(),
        }
    }
}

impl FileIdentity {
    pub fn new(
        sessions: &[SessionSummary],
        refs: &[Option<ProjectRef>],
        home: &str,
        worktree_roots: &HashMap<String, String>,
    ) -> Self {
        let mut id = Self::default();
        let norm_home = folder_key(home);
        if !norm_home.is_empty() && norm_home.as_ref() != "/" {
            id.home = Some(norm_home.into_owned());
        }
        id.worktree_roots = worktree_roots.clone();
        for (s, pref) in sessions.iter().zip(refs) {
            if let Some(cwd) = s.cwd.as_deref() {
                if let Some(info) = id.git_root(cwd) {
                    let root_id = id.root_id_for_git(&info);
                    id.register_disk_root(&info.main_root, &root_id);
                }
                let cwd_norm = folder_key(cwd);
                if let Some(mapped) = id.worktree_roots.get(cwd_norm.as_ref()).cloned() {
                    if let Some(info) = id.git_root(&mapped) {
                        let root_id = id.root_id_for_git(&info);
                        id.register_disk_root(&info.main_root, &root_id);
                    }
                }
                if let Some(wt) = worktree_layout(&format!("{cwd_norm}/__probe__")) {
                    if let Some(parent) = wt.inline_parent {
                        if let Some(info) = id.git_root(parent) {
                            let root_id = id.root_id_for_git(&info);
                            id.register_disk_root(&info.main_root, &root_id);
                        }
                    }
                }
            }
            if let Some(p) = pref.as_ref().filter(|p| !p.bucket) {
                if let Some(dir_root) = p.key.strip_prefix("dir:") {
                    let low = dir_root.to_ascii_lowercase();
                    if !low.contains("/worktrees/") && !low.contains("/.worktrees/") {
                        let canon = canonical_root_dir(dir_root);
                        let port = portable_dir_key(&canon, id.home.as_deref());
                        let name = strip_tool_suffix(&path_basename_lower(&canon).to_ascii_lowercase()).to_string();
                        register_in(&mut id.by_name_fallback, &name, &format!("dir:{port}"));
                    }
                } else if p.key.starts_with("git:") {
                    let name = strip_tool_suffix(&p.label.to_ascii_lowercase()).to_string();
                    register_in(&mut id.by_name_fallback, &name, &p.key);
                }
            }
            // Pre-register git roots discovered from edited file paths so `by_name_disk` is
            // frozen before any `key()` call and file identities never depend on call order.
            for p in &s.files {
                let norm = folder_key(p);
                if is_temp_path(&norm, id.tmpdir.as_deref()) {
                    continue;
                }
                if let Some(wt) = worktree_layout(&norm) {
                    if Path::new(&wt.wt_root).join(".git").exists() {
                        if let Some(info) = id.git_root(&wt.wt_root) {
                            let root_id = id.root_id_for_git(&info);
                            id.register_disk_root(&info.main_root, &root_id);
                        }
                    } else if let Some(parent) = wt.inline_parent {
                        if Path::new(parent).join(".git").exists() {
                            if let Some(info) = id.git_root(parent) {
                                let root_id = id.root_id_for_git(&info);
                                id.register_disk_root(&info.main_root, &root_id);
                            }
                        }
                    } else if let Some(mapped) = id.worktree_roots.get(&wt.wt_root).cloned() {
                        if let Some(info) = id.git_root(&mapped) {
                            let root_id = id.root_id_for_git(&info);
                            id.register_disk_root(&info.main_root, &root_id);
                        }
                    }
                    if let Some(info) = id.git_root(p) {
                        if info
                            .this_root
                            .strip_prefix(&wt.wt_root)
                            .is_some_and(|r| r.starts_with('/'))
                        {
                            let root_id = id.root_id_for_git(&info);
                            id.register_disk_root(&info.main_root, &root_id);
                        }
                    }
                } else if let Some(info) = id.git_root(p) {
                    let root_id = id.root_id_for_git(&info);
                    id.register_disk_root(&info.main_root, &root_id);
                }
            }
        }
        id
    }

    fn root_id_for_git(&mut self, info: &GitRootInfo) -> String {
        match read_git_remote_cached(info, &mut self.remote_cache) {
            Some((git_key, _)) => format!("git:{git_key}"),
            None => format!("dir:{}", portable_dir_key(&info.main_root, self.home.as_deref())),
        }
    }

    fn register_disk_root(&mut self, main_root: &str, root_id: &str) {
        let name = strip_tool_suffix(&path_basename_lower(main_root).to_ascii_lowercase()).to_string();
        register_in(&mut self.by_name_disk, &name, root_id);
        if let Some(git_key) = root_id.strip_prefix("git:") {
            let repo_leaf = git_key.rsplit('/').next().unwrap_or(git_key);
            let repo_name = strip_tool_suffix(&repo_leaf.to_ascii_lowercase()).to_string();
            if repo_name != name {
                register_in(&mut self.by_name_disk, &repo_name, root_id);
            }
        }
    }

    fn lookup_by_name(&self, repo_name: &str) -> Option<String> {
        self.by_name_disk
            .get(repo_name)
            .and_then(|v| v.as_deref())
            .or_else(|| self.by_name_fallback.get(repo_name).and_then(|v| v.as_deref()))
            .map(str::to_string)
    }

    fn git_root(&mut self, raw_path: &str) -> Option<GitRootInfo> {
        let res = resolve_git_root_on_disk(raw_path, false, self.home.as_deref(), &mut self.git_cache);
        if let Some(ref info) = res {
            let root_id = self.root_id_for_git(info);
            self.register_disk_root(&info.main_root, &root_id);
        }
        res
    }

    fn portable_project_root(&self, p: &ProjectRef) -> String {
        if let Some(d) = p.key.strip_prefix("dir:") {
            format!("dir:{}", portable_dir_key(&canonical_root_dir(d), self.home.as_deref()))
        } else {
            p.key.clone()
        }
    }

    fn resolve_mapped_root(&mut self, root_path: &str) -> Option<String> {
        if let Some(info) = self.git_root(root_path) {
            return Some(self.root_id_for_git(&info));
        }
        let canon = canonical_root_dir(root_path);
        Some(format!("dir:{}", portable_dir_key(&canon, self.home.as_deref())))
    }

    fn format_root_rel(root: &str, rel: &str) -> String {
        if root.starts_with("dir:") {
            format!("{root}/{rel}")
        } else {
            format!("{root}\0{rel}")
        }
    }

    fn fold_key_string(s: &str) -> Cow<'_, str> {
        crate::project::fold_key_string(s)
    }

    pub fn key(&mut self, path: &str, cwd: Option<&str>, project: Option<&ProjectRef>) -> Option<u64> {
        self.key_pair(path, cwd, project).map(|(exact, _)| exact)
    }

    /// Returns `(exact_key, folded_key)` for `path`: `folded_key` is NFC-normalized and
    /// full-Unicode lowercased for cross-OS merges across case-folding and NFD/NFC hosts.
    pub fn key_pair(&mut self, path: &str, cwd: Option<&str>, project: Option<&ProjectRef>) -> Option<(u64, u64)> {
        let norm = folder_key(path);
        let cwd_norm = cwd.map(folder_key);
        let s = self.key_string_from_norm(&norm, path, cwd_norm.as_deref(), cwd, project)?;
        let exact = hash(s.as_bytes());
        let folded = match Self::fold_key_string(&s) {
            Cow::Borrowed(_) => exact,
            Cow::Owned(low) => hash(low.as_bytes()),
        };
        Some((exact, folded))
    }

    #[cfg(test)]
    fn key_from_norm(
        &mut self,
        norm: &str,
        raw_path: &str,
        cwd_norm: Option<&str>,
        raw_cwd: Option<&str>,
        project: Option<&ProjectRef>,
    ) -> Option<u64> {
        self.key_string_from_norm(norm, raw_path, cwd_norm, raw_cwd, project)
            .map(|s| hash(s.as_bytes()))
    }

    fn key_string_from_norm(
        &mut self,
        norm: &str,
        raw_path: &str,
        cwd_norm: Option<&str>,
        raw_cwd: Option<&str>,
        project: Option<&ProjectRef>,
    ) -> Option<String> {
        if is_temp_path(norm, self.tmpdir.as_deref()) {
            return None;
        }
        let portable_norm = portable_dir_key(norm, self.home.as_deref());
        if let Some(wt) = worktree_layout(norm) {
            // A live nested git repo or submodule strictly inside the worktree keeps its own identity.
            if let Some(info) = self.git_root(raw_path) {
                if info
                    .this_root
                    .strip_prefix(&wt.wt_root)
                    .is_some_and(|r| r.starts_with('/'))
                {
                    if let Some(nested_rel) = norm
                        .strip_prefix(&info.this_root)
                        .and_then(|r| r.strip_prefix('/'))
                    {
                        let root = self.root_id_for_git(&info);
                        return Some(Self::format_root_rel(&root, nested_rel));
                    }
                }
            }
            let live_main = Path::new(&wt.wt_root)
                .join(".git")
                .exists()
                .then(|| self.git_root(&wt.wt_root))
                .flatten()
                .map(|info| self.root_id_for_git(&info));
            let mapped_main = if live_main.is_none() {
                self.worktree_roots
                    .get(&wt.wt_root)
                    .cloned()
                    .and_then(|r| self.resolve_mapped_root(&r))
            } else {
                None
            };
            let inline_main = if live_main.is_none() && mapped_main.is_none() {
                wt.inline_parent
                    .filter(|p| Path::new(p).join(".git").exists())
                    .and_then(|p| self.git_root(p))
                    .map(|info| self.root_id_for_git(&info))
            } else {
                None
            };
            let root = live_main
                .or(mapped_main)
                .or(inline_main)
                .or_else(|| {
                    self.by_name_disk
                        .get(&wt.repo_name)
                        .and_then(|v| v.as_deref())
                        .map(str::to_string)
                })
                .or_else(|| {
                    self.by_name_fallback
                        .get(&wt.repo_name)
                        .and_then(|v| v.as_deref())
                        .map(str::to_string)
                })
                .or_else(|| {
                    project
                        .filter(|p| !p.bucket && strip_tool_suffix(&p.label.to_ascii_lowercase()) == wt.repo_name)
                        .map(|p| self.portable_project_root(p))
                })
                .unwrap_or_else(|| format!("repo:{}", wt.repo_name));
            return Some(Self::format_root_rel(&root, &wt.rel));
        }
        if let Some(info) = self.git_root(raw_path) {
            if let Some(rel) = norm.strip_prefix(&info.this_root).and_then(|r| r.strip_prefix('/')) {
                let root = self.root_id_for_git(&info);
                return Some(Self::format_root_rel(&root, rel));
            }
        }
        if let Some(proj) = project.filter(|p| !p.bucket) {
            if let Some(dir_root) = proj.key.strip_prefix("dir:") {
                let norm_dir = folder_key(dir_root);
                let port_dir = portable_dir_key(&norm_dir, self.home.as_deref());
                let canon_root = canonical_root_dir(&port_dir);
                if let Some(rel) = portable_norm.strip_prefix(port_dir.as_str()).and_then(|r| r.strip_prefix('/')) {
                    return Some(format!("dir:{canon_root}/{rel}"));
                }
                if let Some(after) = portable_norm.strip_prefix(&canon_root) {
                    if let Some((suf, rel)) = after.split_once('/') {
                        if suf.starts_with('.') {
                            return Some(format!("dir:{canon_root}/{rel}"));
                        }
                    }
                }
            }
        }
        if let (Some(cwd_norm), Some(raw_cwd)) = (cwd_norm, raw_cwd) {
            if let Some(rel) = norm.strip_prefix(cwd_norm).and_then(|r| r.strip_prefix('/')) {
                if let Some(info) = self.git_root(raw_cwd) {
                    if let Some(git_rel) = norm.strip_prefix(&info.this_root).and_then(|r| r.strip_prefix('/')) {
                        let root = self.root_id_for_git(&info);
                        return Some(Self::format_root_rel(&root, git_rel));
                    }
                }
                if let Some(wt) = worktree_layout(&format!("{cwd_norm}/__probe__")) {
                    let root = self
                        .lookup_by_name(&wt.repo_name)
                        .unwrap_or_else(|| format!("repo:{}", wt.repo_name));
                    return Some(Self::format_root_rel(&root, rel));
                }
                let root = project
                    .filter(|p| !p.bucket)
                    .map(|p| self.portable_project_root(p))
                    .unwrap_or_else(|| {
                        let canon = canonical_root_dir(cwd_norm);
                        format!("dir:{}", portable_dir_key(&canon, self.home.as_deref()))
                    });
                return Some(Self::format_root_rel(&root, rel));
            }
        }
        Some(format!("dir:{portable_norm}"))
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
    pub fn tag_for_path(path: &str) -> Option<&'static str> {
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
                _ => return None,
            },
        };
        Some(tag)
    }

    pub fn touch(&mut self, path: &str) -> Option<&'static str> {
        let tag = Self::tag_for_path(path)?;
        let entry = self.0.entry(tag).or_default();
        *entry = entry.saturating_add(1);
        Some(tag)
    }

    pub fn merge(&mut self, other: &Self) {
        for (&tag, &count) in &other.0 {
            let entry = self.0.entry(tag).or_default();
            *entry = entry.saturating_add(count);
        }
    }

    pub fn entries(&self) -> impl Iterator<Item = (&'static str, u64)> + '_ {
        self.0.iter().map(|(&k, &v)| (k, v))
    }

    pub fn insert_tag(&mut self, tag: &'static str, count: u64) {
        let entry = self.0.entry(tag).or_default();
        *entry = entry.saturating_add(count);
    }

    fn top(self) -> Vec<&'static str> {
        let mut tags: Vec<_> = self.0.into_iter().collect();
        tags.sort_unstable_by(|(a, n), (b, m)| m.cmp(n).then(a.cmp(b)));
        tags.into_iter().take(6).map(|(tag, _)| tag).collect()
    }
}

pub fn intern_stack_tag(s: &str) -> Option<&'static str> {
    match s {
        "rust" => Some("rust"),
        "javascript" => Some("javascript"),
        "typescript" => Some("typescript"),
        "python" => Some("python"),
        "swift" => Some("swift"),
        "go" => Some("go"),
        "docker" => Some("docker"),
        "ruby" => Some("ruby"),
        "php" => Some("php"),
        "elixir" => Some("elixir"),
        "c" => Some("c"),
        "cpp" => Some("cpp"),
        "csharp" => Some("csharp"),
        "java" => Some("java"),
        "kotlin" => Some("kotlin"),
        "sql" => Some("sql"),
        "shell" => Some("shell"),
        "html" => Some("html"),
        "css" => Some("css"),
        "vue" => Some("vue"),
        "svelte" => Some("svelte"),
        _ => None,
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

#[cfg(test)]
pub fn fill(
    projects: &mut [(String, ProjectUsage)],
    refs: &[Option<ProjectRef>],
    sessions: &[SessionSummary],
    file_id: &mut FileIdentity,
) {
    fill_with_raw(projects, refs, refs, sessions, file_id);
}

pub fn fill_with_raw(
    projects: &mut [(String, ProjectUsage)],
    refs: &[Option<ProjectRef>],
    raw_refs: &[Option<ProjectRef>],
    sessions: &[SessionSummary],
    file_id: &mut FileIdentity,
) {
    let mut by_key: HashMap<String, ProjectFacts> = projects.iter().map(|(k, _)| (k.clone(), ProjectFacts::default())).collect();
    for ((pref, raw_pref), session) in refs.iter().zip(raw_refs).zip(sessions) {
        let Some(pref) = pref.as_ref() else { continue };
        let Some(facts) = by_key.get_mut(pref.key.as_str()) else { continue };
        if session.sample_route {
            facts.sources.insert(session.source.id());
        }
        facts.stack.merge(&session.stack);
        for kind in session.acts.iter().filter_map(|(_, act)| act.tool_kind()) {
            facts.tools[kind as usize] = facts.tools[kind as usize].saturating_add(1);
        }
        facts.shipping.commits_by_agents = facts.shipping.commits_by_agents.saturating_add(session.commits as u64);
        facts.shipping.pull_requests_opened = facts.shipping.pull_requests_opened.saturating_add(session.pull_requests as u64);
        facts.shipping.test_runs = facts.shipping.test_runs.saturating_add(session.test_runs as u64);
        if let Some(keys) = &session.precomputed_file_keys {
            facts.files.extend(keys.iter().copied());
        } else {
            facts.files.extend(session.files.iter().filter_map(|p| file_id.key(p, session.cwd.as_deref(), raw_pref.as_ref())));
        }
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
    fn fold_key_string_fixed_hashes_and_windows_unicode_folding() {
        // Non-forge git remote preserves its case before \0, while the relative file path NFC-normalizes and folds case.
        let git_nfd = fold_key_string("git:git.corp.example/Team/App\0Cafe\u{0301}.md");
        let git_nfc = fold_key_string("git:git.corp.example/Team/App\0CAF\u{00c9}.md");
        assert_eq!(git_nfd.as_ref(), "git:git.corp.example/Team/App\0caf\u{00e9}.md");
        assert_eq!(git_nfc.as_ref(), git_nfd.as_ref());
        assert_eq!(hash(git_nfd.as_bytes()), 0x651b_dc99_49fa_a4b8);

        let dir_nfd = fold_key_string("dir:~/Work/Cafe\u{0301}");
        let dir_nfc = fold_key_string("dir:~/WORK/CAF\u{00c9}");
        assert_eq!(dir_nfd.as_ref(), "dir:~/work/caf\u{00e9}");
        assert_eq!(dir_nfc.as_ref(), dir_nfd.as_ref());
        assert_eq!(hash(dir_nfd.as_bytes()), 0x7866_d3c5_3e89_01d5);

        let rt_nfd = fold_key_string("runtime:~/Work/Cafe\u{0301}/runs/Trial-1");
        let rt_nfc = fold_key_string("runtime:~/work/Caf\u{00e9}/runs/trial-1");
        assert_eq!(rt_nfd.as_ref(), "runtime:~/work/caf\u{00e9}/runs/trial-1");
        assert_eq!(rt_nfc.as_ref(), rt_nfd.as_ref());
        assert_eq!(hash(rt_nfd.as_bytes()), 0x3ba9_03c3_1ba8_1166);

        // Windows folder_key uses full Unicode lowercase, not ASCII-only.
        assert_eq!(
            folder_key("C:\\Users\\test\\CAF\u{00c9}\\Readme.md").as_ref(),
            "c:/users/test/caf\u{00e9}/readme.md"
        );
    }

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

        let aurora_dir = ProjectRef::new(format!("dir:{}", folder_key("/Users/x/code/aurora")), "aurora".into(), None, false);
        let aurora_git = ProjectRef::new("git:aurora".into(), "aurora".into(), None, false);
        let api_a = ProjectRef::new("dir:/work/team-a/api".into(), "api".into(), None, false);
        let api_b = ProjectRef::new("dir:/work/team-b/api".into(), "api".into(), None, false);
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
        let mut linux_id = FileIdentity::new(&linux_sessions, &linux_refs, "/home/x", &HashMap::new());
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
        let mut file_id = FileIdentity::new(&sessions, &refs, "/Users/x", &HashMap::new());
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
            ..FileIdentity::default()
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
        let mut file_id = FileIdentity::new(&sessions, &refs, "/Users/x", &HashMap::new());
        fill(&mut rows, &refs, &sessions, &mut file_id);
        assert_eq!(rows[0].1.sources, vec!["claude-code"]);
        assert_eq!(rows[0].1.stack, vec!["typescript"]);
        assert_eq!(rows[1].1.sources, vec!["codex"]);
        assert_eq!(rows[1].1.stack, vec!["python"]);
        let groups: HashSet<&str> = rows.iter().map(|(k, p)| p.group.as_deref().unwrap_or(k.as_str())).collect();
        assert_eq!(groups.len(), 1, "sibling agent-<uuid> workspaces count as one display group in totals.projects");
    }

    #[test]
    fn linux_case_sensitive_file_keys_stay_distinct() {
        let mut id = FileIdentity {
            home: Some("/home/test".into()),
            ..FileIdentity::default()
        };
        let proj = ProjectRef::new("git:github.com/org/app".into(), "app".into(), None, false);
        let k_upper = id.key_from_norm(
            "/home/test/code/app/src/Foo.ts",
            "/home/test/code/app/src/Foo.ts",
            Some("/home/test/code/app"),
            Some("/home/test/code/app"),
            Some(&proj),
        );
        let k_lower = id.key_from_norm(
            "/home/test/code/app/src/foo.ts",
            "/home/test/code/app/src/foo.ts",
            Some("/home/test/code/app"),
            Some("/home/test/code/app"),
            Some(&proj),
        );
        assert!(k_upper.is_some());
        assert_ne!(k_upper, k_lower, "case-sensitive paths Foo.ts and foo.ts must keep distinct file keys");

        let k_wt_upper = id.key_from_norm(
            "/home/test/.t3/worktrees/app/t1/src/Foo.ts",
            "/home/test/.t3/worktrees/app/t1/src/Foo.ts",
            Some("/home/test/.t3/worktrees/app/t1"),
            Some("/home/test/.t3/worktrees/app/t1"),
            Some(&proj),
        );
        let k_wt_lower = id.key_from_norm(
            "/home/test/.t3/worktrees/app/t1/src/foo.ts",
            "/home/test/.t3/worktrees/app/t1/src/foo.ts",
            Some("/home/test/.t3/worktrees/app/t1"),
            Some("/home/test/.t3/worktrees/app/t1"),
            Some(&proj),
        );
        assert_eq!(k_wt_upper, k_upper);
        assert_eq!(k_wt_lower, k_lower);
        assert_ne!(k_wt_upper, k_wt_lower);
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
                Label::Fixed(name) => Some(ProjectRef::new(format!("bucket:{name}"), name.to_string(), None, true)),
                Label::Isolated { name, root, group } => {
                    Some(ProjectRef::new(format!("runtime:{}", folder_key(root)), name.to_string(), group.map(str::to_string), false))
                }
                _ => {
                    let name = key.rsplit('/').next().filter(|n| !n.is_empty())?;
                    Some(ProjectRef::new(format!("dir:{key}"), name.to_string(), None, false))
                }
            }
        })
        .collect()
}
