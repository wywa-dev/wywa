//! Finds session files and reads them in parallel, one file per task,
//! streaming lines through a reused buffer.

use crate::event::{Event, Sink, SourceId};
use crate::json::Text;
use crate::sample::Sample;
use crate::session::{SessionAcc, SessionSummary};
use crate::t3::{AppRecord, Who};
use crate::time::{parse_ts, Ms};
use crate::{claude, codex, pi};
use rayon::prelude::*;
use serde::Deserialize;
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::ffi::OsStr;
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

pub struct Job {
    /// The path under the agent home, for matching paths recorded by the agent.
    pub path: PathBuf,
    pub source: SourceId,
    pub size: u64,
    canonical_path: PathBuf,
    parent: Option<String>,
}

struct Directory {
    logical: PathBuf,
    canonical: PathBuf,
    claude_link: Option<ClaudeLink>,
}

#[derive(Clone, Copy)]
enum ClaudeLink {
    Projects,
    Project,
    Session,
    Subagents,
}

impl ClaudeLink {
    fn child(self, name: &OsStr) -> Option<Self> {
        let name = name.to_str()?;
        match self {
            Self::Projects if claude_project_name(name) => Some(Self::Project),
            Self::Project if claude_session_id(name) => Some(Self::Session),
            Self::Session if name == "subagents" => Some(Self::Subagents),
            _ => None,
        }
    }

    fn transcript(self, name: &str) -> bool {
        match self {
            Self::Project => name
                .strip_suffix(".jsonl")
                .is_some_and(|stem| claude_session_id(stem) || stem.starts_with("agent-")),
            Self::Subagents => name.ends_with(".jsonl"),
            _ => false,
        }
    }
}

fn claude_project_name(name: &str) -> bool {
    !name.starts_with('.') && name != "node_modules"
}

fn claude_session_id(name: &str) -> bool {
    name.len() == 36 && name.bytes().enumerate().all(|(i, c)| match i {
        8 | 13 | 18 | 23 => c == b'-',
        _ => c.is_ascii_hexdigit(),
    })
}

fn session_dir_link(source: SourceId, logical: &Path, depth: usize, name: &OsStr) -> bool {
    match source {
        SourceId::Pi | SourceId::OhMyPi => pi::session_child(logical, depth, name),
        SourceId::ClaudeCode => depth == 0 && name.to_str().is_some_and(claude_project_name),
        SourceId::Codex => [4, 2, 2].get(depth).is_some_and(|len| {
            let name = name.as_encoded_bytes();
            name.len() == *len && name.iter().all(u8::is_ascii_digit)
        }),
        _ => false,
    }
}

fn list_sessions(dir: &Directory, source: SourceId, depth: usize, not_before: Ms) -> (Vec<Job>, Vec<Directory>) {
    let Ok(entries) = fs::read_dir(&dir.canonical) else { return (Vec::new(), Vec::new()) };
    let parent = match (source, dir.claude_link) {
        (SourceId::ClaudeCode, None | Some(ClaudeLink::Subagents)) => claude_parent(&dir.logical),
        _ => None,
    };
    let mut jobs = Vec::new();
    let mut dirs = Vec::new();
    let mut links = Vec::new();
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else { continue };
        let name = entry.file_name();
        if kind.is_file() {
            let file_name = name.to_string_lossy();
            let wanted = match (source, dir.claude_link) {
                (SourceId::ClaudeCode, Some(layout)) => layout.transcript(&file_name),
                (SourceId::ClaudeCode, None) => file_name.ends_with(".jsonl"),
                // Disposable workers live in `sa-*` folders; a file beside them is not one, nor the person's.
                (SourceId::Pi | SourceId::OhMyPi, _) => {
                    let nested = pi::is_omp_store(&dir.logical) || pi::nested_subagent_parent_dir(&dir.logical).is_some();
                    (pi::session_filename(&file_name) || (nested && file_name.ends_with(".jsonl")))
                        && !pi::extension_subagents(&dir.logical, &["sessions"])
                }
                (SourceId::Codex, _) => file_name.starts_with("rollout-") && (file_name.ends_with(".jsonl") || file_name.ends_with(".jsonl.zst")),
                _ => false,
            };
            if !wanted {
                continue;
            }
            let Ok(md) = entry.metadata() else { continue };
            let mtime = md.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(i64::MAX, |d| d.as_millis() as i64);
            if mtime >= not_before {
                jobs.push(Job { path: dir.logical.join(name), canonical_path: entry.path(), source, size: md.len(), parent: parent.clone() });
            }
        } else if name != "tool-results" {
            let on_session_path = session_dir_link(source, &dir.logical, depth, &name);
            if source.is_pi_family() && !on_session_path { continue; }
            let claude_link = match dir.claude_link {
                None => None,
                Some(layout) => {
                    let Some(child) = layout.child(&name) else { continue };
                    Some(child)
                }
            };
            let path = entry.path();
            if kind.is_dir() {
                dirs.push(Directory { logical: dir.logical.join(name), canonical: path, claude_link });
            } else if kind.is_symlink() && on_session_path {
                if let Some(canonical) = path.canonicalize().ok().filter(|path| path.is_dir()) {
                    let claude_link = (source == SourceId::ClaudeCode).then_some(ClaudeLink::Project);
                    links.push(Directory { logical: dir.logical.join(name), canonical, claude_link });
                }
            }
        }
    }
    dirs.extend(links);
    (jobs, dirs)
}

fn walk(root: &Path, source: SourceId, not_before: Ms) -> Vec<Job> {
    let Ok(canonical) = root.canonicalize() else { return Vec::new() };
    let claude_link = (source == SourceId::ClaudeCode
        && root.file_name().is_some_and(|name| name == "projects")
        && root.symlink_metadata().is_ok_and(|metadata| metadata.is_symlink()))
        .then_some(ClaudeLink::Projects);
    let mut out = Vec::new();
    let mut seen = HashSet::from([canonical.clone()]);
    let mut dirs = vec![Directory { logical: root.to_path_buf(), canonical, claude_link }];
    let mut depth = 0;
    while !dirs.is_empty() {
        let level: Vec<_> = dirs.par_iter().map(|dir| list_sessions(dir, source, depth, not_before)).collect();
        dirs.clear();
        for (jobs, children) in level {
            out.extend(jobs);
            dirs.extend(children.into_iter().filter(|dir| seen.insert(dir.canonical.clone())));
        }
        depth += 1;
    }
    out
}

/// Every session file under the homes, each physical file once. When several paths reach one file, the one kept is
/// the one that says best what it is (for Pi, `pi::alias_rank`), then the first path.
pub fn discover(homes: &[crate::homes::Home], not_before: Ms) -> Vec<Job> {
    let roots: Vec<(&PathBuf, SourceId)> = homes.iter().flat_map(|h| h.transcripts.iter().map(move |t| (t, h.source))).collect();
    let stores: HashSet<&Path> = homes.iter().filter(|h| h.source.is_pi_family()).flat_map(|h| h.stores.iter().map(PathBuf::as_path)).collect();
    let ordinary = |path: &Path| {
        path.parent().is_some_and(|dir| stores.contains(dir) || pi::project_folder(dir) && dir.parent().is_some_and(|store| stores.contains(store)))
    };
    let rank = |j: &Job| match j.source {
        SourceId::Pi | SourceId::OhMyPi => pi::alias_rank(&j.path, ordinary(&j.path)),
        _ => 0,
    };
    let mut jobs: Vec<(u8, Job)> = roots.par_iter().flat_map_iter(|(d, s)| walk(d, *s, not_before))
        .map(|j| (rank(&j), j))
        .collect();
    jobs.sort_by(|(ra, a), (rb, b)| b.size.cmp(&a.size)
        .then_with(|| a.canonical_path.cmp(&b.canonical_path))
        .then_with(|| a.source.cmp(&b.source))
        .then_with(|| b.parent.cmp(&a.parent))
        .then_with(|| ra.cmp(rb))
        .then_with(|| a.path.cmp(&b.path)));
    jobs.dedup_by(|(_, a), (_, b)| a.canonical_path == b.canonical_path && a.source == b.source);
    jobs.into_iter().map(|(_, j)| j).collect()
}

thread_local! {
    static BUF: RefCell<Vec<u8>> = RefCell::new(vec![0u8; 4 << 20]);
}

/// Calls `f` with each line of `r`, without the newline.
pub fn for_each_line<R: Read>(mut r: R, buf: &mut Vec<u8>, mut f: impl FnMut(&[u8])) -> io::Result<u64> {
    let mut first = true;
    let mut line = |bytes: &[u8]| {
        let bytes = if std::mem::take(&mut first) {
            bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes)
        } else {
            bytes
        };
        if !bytes.is_empty() {
            f(bytes);
        }
    };
    let mut filled = 0usize;
    let mut total = 0u64;
    loop {
        if filled == buf.len() {
            buf.resize(buf.len() * 2, 0);
        }
        let n = match r.read(&mut buf[filled..]) {
            Ok(n) => n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        if n == 0 {
            if filled > 0 {
                line(&buf[..filled]);
            }
            return Ok(total);
        }
        let scan_from = filled;
        filled += n;
        total += n as u64;
        let mut start = 0;
        for nl in memchr::memchr_iter(b'\n', &buf[scan_from..filled]) {
            let end = scan_from + nl;
            line(&buf[start..end]);
            start = end + 1;
        }
        if start > 0 {
            buf.copy_within(start..filled, 0);
            filled -= start;
        }
    }
}

fn session_id(path: &Path) -> String {
    let stem = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let stem = stem.trim_end_matches(".zst").trim_end_matches(".jsonl");
    stem.to_string()
}

fn claude_parent(dir: &Path) -> Option<String> {
    if dir.file_name()? != "subagents" {
        return None;
    }
    Some(dir.parent()?.file_name()?.to_string_lossy().into_owned())
}

pub fn open_input(path: &Path) -> io::Result<File> {
    let file = File::open(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if file.metadata()?.permissions().mode() & 0o444 == 0 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
    }
    Ok(file)
}

#[derive(Deserialize)]
struct Stamp<'a> {
    #[serde(borrow, default)]
    timestamp: Text<'a>,
}

struct ScannedFile {
    session: Option<SessionSummary>,
    excluded: Option<String>,
    excluded_from_filename: bool,
    future: u64,
}

fn scan_file(
    job: &Job,
    order: usize,
    pi_files: &pi::Files,
    from: Ms,
    to: Ms,
    future_cutoff: Ms,
    sample: Option<(&Mutex<Sample>, &[SourceId])>,
    app: Option<&AppRecord>,
    content_digest: bool,
    export_meta: bool,
) -> io::Result<ScannedFile> {
    let file = open_input(&job.canonical_path)?;
    let mut acc = SessionAcc::new(job.source, String::new(), from, to);
    if export_meta {
        acc.enable_export_meta();
    }
    if sample.is_some() {
        acc.sample_messages();
    }
    let mut claude = claude::State::default();
    claude.replies = sample.is_some();
    let mut pi = if job.source.is_pi_family() { pi::start(&job.path, &mut acc) } else { pi::State::default() };
    let mut codex = codex::State::default();
    codex.replies = sample.is_some();
    let mut future = 0;
    let mut bad = 0;
    let mut lines = 0;
    let mut file_hasher = content_digest.then(|| crate::export::SipHash24::new(0x517cc1b727220a95, 0x9e3779b97f4a7c15));

    if job.source == SourceId::ClaudeCode {
        let sid = session_id(&job.path);
        let is_sub = job.parent.is_some() || sid.starts_with("agent-");
        claude::start(is_sub, job.parent.as_deref(), &sid, &mut claude, &mut acc);
    }

    let parent_in_scan = |parent: &Path| {
        let resolved = if parent.is_absolute()
            || parent
                .to_str()
                .is_some_and(|s| s.contains('/') || s.contains('\\') || s.ends_with(".jsonl"))
        {
            let path = job.canonical_path.with_file_name(parent);
            pi_files.resolve(&path).or_else(|| pi_files.resolve(parent))
        } else {
            pi_files.resolve(parent)
        };
        resolved.is_some_and(|id| id != pi::file_key(&job.canonical_path))
    };
    let mut parse = |line: &[u8]| {
        lines += 1;
        if let Some(h) = &mut file_hasher {
            h.write(line);
            h.write(b"\n");
        }
        if job.source.is_pi_family() {
            let read = pi::line(line, future_cutoff, &mut pi, &mut acc, parent_in_scan);
            bad += u64::from(!read);
            return;
        }
        let ts = match crate::stamp::timestamp(line) {
            Some(ts) => ts.and_then(parse_ts),
            None => {
                let Ok(stamp) = serde_json::from_slice::<Stamp>(line) else {
                    bad += 1;
                    return;
                };
                stamp.timestamp.as_deref().and_then(|s| parse_ts(s.as_bytes()))
            }
        };
        let Some(ts) = ts else { return };
        if ts > future_cutoff {
            future += 1;
            return;
        }
        let read = match job.source {
            SourceId::ClaudeCode => claude::line(line, &mut claude, &mut acc),
            SourceId::Codex => codex::line(line, &mut codex, &mut acc),
            _ => unreachable!(),
        };
        bad += u64::from(!read);
    };
    let decoded = BUF.with(|b| {
        let mut buf = b.borrow_mut();
        let read = if job.source == SourceId::Codex && job.path.extension().is_some_and(|e| e == "zst") {
            zstd::stream::read::Decoder::new(file).and_then(|d| for_each_line(d, &mut buf, &mut parse))
        } else {
            for_each_line(file, &mut buf, &mut parse)
        };
        if buf.len() > 64 << 20 {
            *buf = vec![0u8; 4 << 20];
        }
        read
    })?;
    if job.source == SourceId::ClaudeCode {
        claude::finish(&claude, &mut acc);
    } else if job.source == SourceId::Codex {
        codex::finish(&mut codex, &mut acc);
        if acc.id().is_empty() {
            let stem = session_id(&job.path);
            acc.emit(Event::Session { id: Some(&stem), parent: None, cwd: None, origin: None });
            if !crate::session::is_canonical_id(&stem) {
                acc.mark_id_from_filename();
            }
        }
    }
    let c = acc.counts();
    c.lines = lines;
    c.bad = bad;
    c.decoded_bytes = decoded;
    let excluded_from_filename = acc.id_from_filename();
    let excluded = acc.excluded_id().map(str::to_ascii_lowercase);
    let local = sample.and_then(|(_, permitted)| acc.take_sample(permitted));
    let mut session = acc.finish(job.size);
    if let (Some(s), Some(h)) = (&mut session, file_hasher) {
        s.content_digest = Some(h.finish());
    }
    if let (Some((pool, _)), Some(local), Some(session)) = (sample, local, &session) {
        let app_voices = app.and_then(|record| record.sessions.get(&session.id.to_ascii_lowercase()))
            .is_some_and(|record| record.started_by != Who::System);
        if !app_voices {
            pool.lock().unwrap().merge(local, order);
        }
    }
    Ok(ScannedFile { session, excluded, excluded_from_filename, future: future + pi.future_records })
}

fn same_bytes(a: &Path, b: &Path, size: u64) -> bool {
    fn compare(mut a: File, mut b: File, mut left: u64) -> io::Result<bool> {
        let (mut x, mut y) = ([0; 8192], [0; 8192]);
        while left > 0 {
            let n = left.min(x.len() as u64) as usize;
            a.read_exact(&mut x[..n])?;
            b.read_exact(&mut y[..n])?;
            if x[..n] != y[..n] {
                return Ok(false);
            }
            left -= n as u64;
        }
        Ok(a.read(&mut x[..1])? == 0 && b.read(&mut y[..1])? == 0)
    }
    open_input(a).and_then(|a| compare(a, open_input(b)?, size)).unwrap_or(false)
}

fn pi_parent_files(jobs: &[Job]) -> pi::Files {
    let mut files = pi::Files::default();
    let mut first_by_name = HashMap::new();
    for job in jobs.iter().filter(|j| j.source.is_pi_family()) {
        let path = job.canonical_path.as_path();
        let first = *first_by_name.entry((path.file_name(), job.size)).or_insert(path);
        let parent = if first != path && same_bytes(first, path, job.size) { first } else { path };
        files.insert(path, &pi::file_key(parent));
    }
    files
}

#[derive(Default)]
pub struct Scans {
    pub sessions: Vec<SessionSummary>,
    pub pi_files: pi::Files,
    pub excluded: HashSet<(SourceId, String)>,
    pub excluded_file_ids: HashSet<String>,
    pub files: u64,
    pub bytes: u64,
    pub unreadable: u64,
    pub future: u64,
    pub sample: Option<Sample>,
}

fn is_pi_archive(path: &Path) -> bool {
    path.components().any(|c| c.as_os_str().to_str().is_some_and(|s| s.starts_with("sessions-archive-")))
}

#[cfg(test)]
pub fn scan_all(jobs: &[Job], from: Ms, to: Ms, future_cutoff: Ms, sample: &[SourceId], pi_family: bool, app: Option<&AppRecord>) -> Scans {
    scan_all_with_options(jobs, from, to, future_cutoff, sample, pi_family, app, false, false)
}

pub fn scan_all_with_options(
    jobs: &[Job],
    from: Ms,
    to: Ms,
    future_cutoff: Ms,
    sample: &[SourceId],
    pi_family: bool,
    app: Option<&AppRecord>,
    content_digest: bool,
    export_meta: bool,
) -> Scans {
    let pool = (!sample.is_empty()).then(Mutex::<Sample>::default);
    let pi_files = pi_parent_files(jobs);
    // Jobs come largest first. One file per task, so the largest files never share one thread's block.
    let results: Vec<_> = jobs
        .par_iter()
        .enumerate()
        .with_max_len(1)
        .map(|(order, job)| {
            scan_file(
                job,
                order,
                &pi_files,
                from,
                to,
                future_cutoff,
                pool.as_ref()
                    .filter(|_| sample.contains(&job.source) || (pi_family && job.source == SourceId::Pi))
                    .map(|p| (p, sample)),
                app,
                content_digest,
                export_meta,
            )
        })
        .collect();
    let mut out = Scans { sample: pool.map(|p| p.into_inner().unwrap()), ..Scans::default() };
    let mut seen: HashMap<_, Vec<&Path>> = HashMap::new();
    let mut pi_ids: HashMap<(SourceId, String), (String, usize, bool)> = HashMap::new();
    for (job, result) in jobs.iter().zip(results) {
        let Ok(ScannedFile { session, excluded, excluded_from_filename, future }) = result else {
            out.unreadable += 1;
            continue;
        };
        out.files += 1;
        out.bytes += job.size;
        out.future += future;
        if let Some(mut id) = excluded {
            if job.source.is_pi_family() {
                id = pi_files.resolve(&job.canonical_path)
                    .map_or_else(|| pi::file_key(&job.canonical_path), str::to_owned);
                out.pi_files.insert(&job.canonical_path, &id);
            } else if excluded_from_filename {
                out.excluded_file_ids.insert(id.to_ascii_lowercase());
            }
            out.excluded.insert((job.source, id));
        }
        if let Some(mut session) = session {
            let copies = seen.entry((job.source, session.id.clone(), job.size)).or_default();
            let copy = copies.iter().find(|path| same_bytes(path, &job.canonical_path, job.size));
            let duplicate = copy.is_some();
            if job.source.is_pi_family() {
                let archived = is_pi_archive(&job.path);
                let sid = session.id.clone();
                if !sid.is_empty() {
                    session.dedup_id = Some(sid.clone());
                    if let Some((prev_key, prev_idx, prev_arch)) = pi_ids.get(&(job.source, sid.clone())).cloned() {
                        if archived || prev_arch {
                            if !archived && prev_arch {
                                let primary = pi::file_key(&job.canonical_path);
                                out.pi_files.insert(&job.canonical_path, &primary);
                                session.id = primary.clone();
                                out.sessions[prev_idx] = session;
                                pi_ids.insert((job.source, sid), (primary, prev_idx, false));
                                copies.push(&job.canonical_path);
                            } else {
                                out.pi_files.insert(&job.canonical_path, &prev_key);
                            }
                            continue;
                        }
                    }
                }
                let primary = pi::file_key(copy.copied().unwrap_or(&job.canonical_path));
                if !sid.is_empty() && !duplicate {
                    pi_ids.entry((job.source, sid)).or_insert((primary.clone(), out.sessions.len(), archived));
                }
                out.pi_files.insert(&job.canonical_path, &primary);
                session.id = primary;
            }
            if !duplicate {
                copies.push(&job.canonical_path);
                out.sessions.push(session);
            }
        }
    }
    for s in out.sessions.iter_mut().filter(|s| s.source.is_pi_family()) {
        s.parent = s.parent.take().and_then(|id| pi_ids.get(&(s.source, id)).map(|(k, _, _)| k.clone()));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn discovery_keeps_the_session_path_as_written_under_projects() {
        let root = std::env::temp_dir().join(format!("wrapped-session-path-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let relocated = root.join("relocated");
        let projects = root.join("projects");
        let transcript = "fern/11111111-1111-4111-8111-111111111111.jsonl";
        fs::create_dir_all(relocated.join("fern")).unwrap();
        fs::write(relocated.join(transcript), []).unwrap();
        std::os::unix::fs::symlink(&relocated, &projects).unwrap();
        let jobs = discover(&[crate::homes::Home { source: SourceId::ClaudeCode, transcripts: vec![projects.clone()], history: None, retention_days: None , stores: Vec::new() }], i64::MIN);
        fs::remove_dir_all(root).unwrap();
        assert_eq!(jobs.len(), 1);
        assert_eq!(jobs[0].path, projects.join(transcript));
    }

    #[test]
    fn splits_lines_across_reads_and_grows_for_long_lines() {
        let mut data = Vec::new();
        data.extend_from_slice(b"a\n\nbb\n");
        data.extend(std::iter::repeat(b'x').take(100));
        data.extend_from_slice(b"\nlast");
        let mut buf = vec![0u8; 8];
        let mut got = Vec::new();
        let r = io::Cursor::new(data.clone());
        let n = for_each_line(r, &mut buf, |l| got.push(l.len())).unwrap();
        assert_eq!(n, data.len() as u64);
        assert_eq!(got, vec![1, 2, 100, 4]);
    }

    #[test]
    fn pi_archive_folders_are_read_and_deduplicated_by_session_id() {
        let root = std::env::temp_dir().join(format!("wrapped-pi-archive-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let active = root.join(".pi/agent/sessions/--Users-x-app--");
        let archive = root.join(".pi/agent/sessions-archive-20260906/--Users-x-app--");
        fs::create_dir_all(&active).unwrap();
        fs::create_dir_all(&archive).unwrap();
        let dup_base = concat!(
            "{\"type\":\"session\",\"version\":3,\"id\":\"dup-id\",\"timestamp\":\"2026-06-01T10:00:00Z\",\"cwd\":\"/Users/x/app\"}\n",
            "{\"type\":\"message\",\"id\":\"m1\",\"timestamp\":\"2026-06-01T10:00:01Z\",\"message\":{\"role\":\"user\",\"content\":\"first\"}}\n",
        );
        let dup_more = format!(
            "{dup_base}{{\"type\":\"message\",\"id\":\"m2\",\"timestamp\":\"2026-06-01T10:01:00Z\",\"message\":{{\"role\":\"user\",\"content\":\"second\"}}}}\n"
        );
        let arch_only = concat!(
            "{\"type\":\"session\",\"version\":3,\"id\":\"arch-only\",\"timestamp\":\"2026-05-01T10:00:00Z\",\"cwd\":\"/Users/x/app\"}\n",
            "{\"type\":\"message\",\"id\":\"m3\",\"timestamp\":\"2026-05-01T10:00:01Z\",\"message\":{\"role\":\"user\",\"content\":\"archived\"}}\n",
        );
        fs::write(active.join("2026-06-01T10-00-00-000Z_dup-id.jsonl"), &dup_more).unwrap();
        fs::write(archive.join("2026-06-01T10-00-00-000Z_dup-id.jsonl"), dup_base).unwrap();
        fs::write(archive.join("2026-05-01T10-00-00-000Z_arch-only.jsonl"), arch_only).unwrap();

        let found = crate::homes::find(&crate::homes::Search {
            home: &root,
            claude_config_dir: None,
            codex_home: None,
            claude_dirs: &[],
            codex_dirs: &[],
            pi_dirs: &[],
            pi_agent_dir: None,
            pi_session_dir: None,
            pi_session_env: None,
            t3_db: None,
            t3_home: None,
            xdg_data_home: None,
            appdata: None,
            only_dirs: false,
        });
        let jobs = discover(&found.homes, 0);
        let scanned = scan_all(&jobs, 0, i64::MAX, i64::MAX, &[], false, None);
        let _ = fs::remove_dir_all(&root);
        assert_eq!(scanned.sessions.len(), 2, "archive-only session must be kept and duplicate session ID must count once");
        let msgs: usize = scanned.sessions.iter().map(|s| s.msgs.len()).sum();
        assert_eq!(msgs, 3, "larger active copy of duplicate session must be kept (2 prompts + 1 archived prompt)");
    }

    #[test]
    fn oh_my_pi_sessions_and_subagents_report_as_their_own_source() {
        let root = std::env::temp_dir().join(format!("wrapped-omp-source-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let pi_dir = root.join(".pi/agent/sessions/--Users-x-app--");
        let omp_dir = root.join(".omp/agent/sessions/-Users-x-app");
        let omp_sub = omp_dir.join("2026-07-10T10-00-00-000Z_omp-main/task-1");
        fs::create_dir_all(&pi_dir).unwrap();
        fs::create_dir_all(&omp_sub).unwrap();
        fs::write(
            pi_dir.join("2026-07-10T09-00-00-000Z_pi-1.jsonl"),
            "{\"type\":\"session\",\"version\":3,\"id\":\"pi-1\",\"timestamp\":\"2026-07-10T09:00:00Z\",\"cwd\":\"/Users/x/app\"}\n{\"type\":\"message\",\"id\":\"m1\",\"timestamp\":\"2026-07-10T09:00:01Z\",\"message\":{\"role\":\"user\",\"content\":\"hello pi\"}}\n",
        ).unwrap();
        fs::write(
            omp_dir.join("2026-07-10T10-00-00-000Z_omp-main.jsonl"),
            "{\"type\":\"title\",\"title\":\"work\"}\n{\"type\":\"session\",\"version\":3,\"id\":\"omp-main\",\"timestamp\":\"2026-07-10T10:00:00Z\",\"cwd\":\"/Users/x/app\"}\n{\"type\":\"message\",\"id\":\"m2\",\"timestamp\":\"2026-07-10T10:00:01Z\",\"message\":{\"role\":\"user\",\"content\":\"hello omp\"}}\n",
        ).unwrap();
        fs::write(
            omp_sub.join("worker.jsonl"),
            "{\"type\":\"session\",\"version\":3,\"id\":\"omp-sub-1\",\"timestamp\":\"2026-07-10T10:01:00Z\",\"cwd\":\"/Users/x/app\"}\n{\"type\":\"message\",\"id\":\"m3\",\"timestamp\":\"2026-07-10T10:01:01Z\",\"message\":{\"role\":\"user\",\"content\":\"run sub\"}}\n",
        ).unwrap();

        let found = crate::homes::find(&crate::homes::Search {
            home: &root,
            claude_config_dir: None,
            codex_home: None,
            claude_dirs: &[],
            codex_dirs: &[],
            pi_dirs: &[],
            pi_agent_dir: None,
            pi_session_dir: None,
            pi_session_env: None,
            t3_db: None,
            t3_home: None,
            xdg_data_home: None,
            appdata: None,
            only_dirs: false,
        });
        let jobs = discover(&found.homes, 0);
        let scanned = scan_all(&jobs, 0, i64::MAX, i64::MAX, &[], false, None);
        let _ = fs::remove_dir_all(&root);
        let pi_n = scanned.sessions.iter().filter(|s| s.source == SourceId::Pi).count();
        let omp_top = scanned.sessions.iter().filter(|s| s.source == SourceId::OhMyPi && s.origin != crate::event::Origin::Subagent).count();
        let omp_sub_s = scanned.sessions.iter().find(|s| s.source == SourceId::OhMyPi && s.origin == crate::event::Origin::Subagent);
        assert_eq!(pi_n, 1);
        assert_eq!(omp_top, 1);
        assert!(omp_sub_s.and_then(|s| s.parent.as_deref()).is_some(), "OMP subagent must keep OhMyPi source and parent link");
    }

    #[test]
    fn nested_pi_subagent_runs_count_as_subagents_in_active_and_archive_stores() {
        let root = std::env::temp_dir().join(format!("wrapped-pi-nested-sub-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let active_proj = root.join(".pi/agent/sessions/--Users-x-app--");
        let active_run = active_proj.join("2026-07-10T09-00-00-000Z_parent-active/fc300de7/run-0");
        let arch_proj = root.join(".pi/agent/sessions-archive-20260906/--Users-x-app--");
        let arch_run = arch_proj.join("2026-06-10T09-00-00-000Z_parent-arch/1bf28232/run-1");
        fs::create_dir_all(&active_run).unwrap();
        fs::create_dir_all(&arch_run).unwrap();
        fs::write(
            active_proj.join("2026-07-10T09-00-00-000Z_parent-active.jsonl"),
            "{\"type\":\"session\",\"version\":3,\"id\":\"parent-active\",\"timestamp\":\"2026-07-10T09:00:00Z\",\"cwd\":\"/Users/x/app\"}\n{\"type\":\"message\",\"id\":\"m1\",\"timestamp\":\"2026-07-10T09:00:01Z\",\"message\":{\"role\":\"user\",\"content\":\"run subagent\"}}\n",
        ).unwrap();
        fs::write(
            active_run.join("session.jsonl"),
            "{\"type\":\"session\",\"version\":3,\"id\":\"sub-active\",\"timestamp\":\"2026-07-10T09:01:00Z\",\"cwd\":\"/Users/x/app\"}\n{\"type\":\"message\",\"id\":\"m2\",\"timestamp\":\"2026-07-10T09:01:01Z\",\"message\":{\"role\":\"user\",\"content\":\"check tests\"}}\n",
        ).unwrap();
        fs::write(
            arch_proj.join("2026-06-10T09-00-00-000Z_parent-arch.jsonl"),
            "{\"type\":\"session\",\"version\":3,\"id\":\"parent-arch\",\"timestamp\":\"2026-06-10T09:00:00Z\",\"cwd\":\"/Users/x/app\"}\n{\"type\":\"message\",\"id\":\"m3\",\"timestamp\":\"2026-06-10T09:00:01Z\",\"message\":{\"role\":\"user\",\"content\":\"archive parent\"}}\n",
        ).unwrap();
        fs::write(
            arch_run.join("session.jsonl"),
            "{\"type\":\"session\",\"version\":3,\"id\":\"sub-arch\",\"timestamp\":\"2026-06-10T09:01:00Z\",\"cwd\":\"/Users/x/app\"}\n{\"type\":\"message\",\"id\":\"m4\",\"timestamp\":\"2026-06-10T09:01:01Z\",\"message\":{\"role\":\"user\",\"content\":\"archive worker\"}}\n",
        ).unwrap();

        let found = crate::homes::find(&crate::homes::Search {
            home: &root,
            claude_config_dir: None,
            codex_home: None,
            claude_dirs: &[],
            codex_dirs: &[],
            pi_dirs: &[],
            pi_agent_dir: None,
            pi_session_dir: None,
            pi_session_env: None,
            t3_db: None,
            t3_home: None,
            xdg_data_home: None,
            appdata: None,
            only_dirs: false,
        });
        let jobs = discover(&found.homes, 0);
        let scanned = scan_all(&jobs, 0, i64::MAX, i64::MAX, &[], false, None);
        let _ = fs::remove_dir_all(&root);
        let top: Vec<_> = scanned.sessions.iter().filter(|s| s.source == SourceId::Pi && s.origin != crate::event::Origin::Subagent).collect();
        let subs: Vec<_> = scanned.sessions.iter().filter(|s| s.source == SourceId::Pi && s.origin == crate::event::Origin::Subagent).collect();
        assert_eq!(top.len(), 2, "only the two parent files are top-level Pi sessions");
        assert_eq!(subs.len(), 2, "both active and archive run-N/session.jsonl files must count as Pi subagents");
        let top_ids: HashSet<&str> = top.iter().map(|s| s.id.as_str()).collect();
        assert!(subs.iter().all(|s| s.parent.as_deref().is_some_and(|p| top_ids.contains(p))), "every nested Pi subagent must link to its parent session");
    }
}
