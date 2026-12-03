//! Pi session JSONL. Pi's session-manager.js:1157–1289 copies fork ancestors with their original timestamps.

use crate::event::{hash, Event, Origin, Sink, Tokens};
use crate::json::{Obj, StrOrList, Text};
use crate::rules::{prompt_blocks, is_message_tool, Typed};
use crate::time::{parse_ts, Ms};
use serde::Deserialize;
use std::collections::HashMap;
use std::ffi::OsStr;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

#[derive(Default)]
pub struct State {
    cwd: String,
    model: String,
    file_timestamp: Option<Ms>,
    forked_at: Option<Ms>,
    pub future_records: u64,
    pending_abort: Option<Ms>,
    header: bool,
    worker: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry<'a> {
    #[serde(rename = "type", borrow)]
    kind: Text<'a>,
    #[serde(borrow, default)]
    timestamp: Text<'a>,
    #[serde(borrow, default)]
    id: Text<'a>,
    #[serde(borrow, default)]
    cwd: Text<'a>,
    #[serde(borrow, default)]
    parent_session: Text<'a>,
    #[serde(borrow, default)]
    model_id: Text<'a>,
    #[serde(borrow, default)]
    model: Text<'a>,
    #[serde(default)]
    usage: Obj<Usage>,
    #[serde(borrow, default)]
    message: Obj<MessageBody<'a>>,
}
#[derive(Deserialize, Default)]
struct Usage {
    #[serde(default)]
    input: Option<u64>,
    #[serde(default)]
    output: Option<u64>,
    #[serde(rename = "cacheRead", default)]
    cache_read: Option<u64>,
    #[serde(rename = "cacheWrite", default)]
    cache_write: Option<u64>,
    #[serde(default)]
    reasoning: Option<u64>,
}

impl Usage {
    fn tokens(&self) -> Tokens {
        let output = self.output.unwrap_or(0);
        Tokens {
            input: self.input.unwrap_or(0),
            output,
            cache_read: self.cache_read.unwrap_or(0),
            cache_write: self.cache_write.unwrap_or(0),
            reasoning: self.reasoning.unwrap_or(0).min(output),
        }
    }
}

#[derive(Deserialize)]
struct MessageBody<'a> {
    #[serde(borrow, default)]
    role: Text<'a>,
    #[serde(borrow, default)]
    model: Text<'a>,
    #[serde(rename = "responseModel", borrow, default)]
    response_model: Text<'a>,
    #[serde(rename = "stopReason", borrow, default)]
    stop_reason: Text<'a>,
    #[serde(rename = "errorMessage", default)]
    error: Option<serde::de::IgnoredAny>,
    #[serde(default)]
    usage: Obj<Usage>,
    #[serde(borrow, default)]
    content: Option<&'a serde_json::value::RawValue>,
}

#[derive(Deserialize)]
struct ContentBlock<'a> {
    #[serde(rename = "type", borrow, default)]
    ty: Text<'a>,
    #[serde(borrow, default)]
    text: Text<'a>,
    #[serde(borrow, default)]
    name: Text<'a>,
    #[serde(borrow, default)]
    arguments: Option<&'a serde_json::value::RawValue>,
}

#[derive(Deserialize)]
struct ToolArgs<'a> {
    #[serde(borrow, default)]
    command: Text<'a>,
    #[serde(borrow, default)]
    path: Text<'a>,
}

pub fn line(line: &[u8], future_cutoff: Ms, st: &mut State, sink: &mut impl Sink, parent_in_scan: impl FnOnce(&Path) -> bool) -> bool {
    let Ok(entry) = serde_json::from_slice::<Entry>(line) else { return false };
    let ts = match entry.timestamp.as_deref().and_then(|s| parse_ts(s.as_bytes())) {
        Some(t) if t > future_cutoff => {
            st.future_records += 1;
            None
        }
        t => t,
    };
    let kind = entry.kind.as_deref();
    if kind == Some("session") {
        let Some(id) = entry.id.as_deref() else { return false };
        st.header = true;
        st.cwd = entry.cwd.as_deref().unwrap_or("").to_owned();
        let parent = entry.parent_session.as_deref().filter(|s| !s.is_empty()).map(Path::new);
        let created = ts.or(st.file_timestamp.filter(|t| *t <= future_cutoff));
        st.forked_at = parent.filter(|p| parent_in_scan(p)).and(created);
        let origin = parent.map(|_| (Origin::Fork, "Pi fork"));
        sink.emit(Event::Session { id: Some(id), cwd: Some(&st.cwd), parent: None, origin });
        return true;
    }
    let Some(ts) = ts else { return true };
    if !st.header {
        return false;
    }
    let copied = st.forked_at.is_some_and(|cut| ts < cut);
    if let Some(model) = entry.model_id.as_deref().filter(|_| kind == Some("model_change")) {
        st.model = model.to_owned();
    }
    let key = entry.id.as_deref().map(|id| hash(id.as_bytes()) ^ (ts as u64).rotate_left(21));
    match kind {
        Some("message") => {
            let Some(m) = entry.message.0 else { return false };
            if m.role.as_deref() == Some("assistant") {
                if let Some(model) = m.response_model.as_deref().filter(|id| !id.is_empty()).or(m.model.as_deref()) {
                    st.model = model.to_owned();
                }
            }
            if copied {
                return true;
            }
            match m.role.as_deref() {
                Some("assistant") => {
                    st.pending_abort = (m.stop_reason.as_deref() == Some("aborted") && m.error.is_none()).then_some(ts);
                    response(ts, key, &st.model, m.usage.0, sink);
                    if let StrOrList::List(blocks) = content(m.content) {
                        for block in blocks.iter().filter(|b| b.ty.as_deref() == Some("toolCall")) {
                            tool(block, ts, &st.cwd, sink);
                        }
                    }
                }
                Some("toolResult") => {
                    if m.usage.0.is_some() {
                        response(ts, key, &st.model, m.usage.0, sink);
                    } else {
                        sink.emit(Event::Activity { ts });
                    }
                }
                Some("user") => prompt(content(m.content), ts, key, st, sink),
                _ => {}
            }
        }
        Some("usage" | "compaction" | "branch_summary") if !copied && entry.usage.0.is_some() => {
            response(ts, key, entry.model.as_deref().unwrap_or(&st.model), entry.usage.0, sink);
        }
        _ => {}
    }
    true
}

fn content(raw: Option<&serde_json::value::RawValue>) -> StrOrList<'_, ContentBlock<'_>> {
    raw.and_then(|v| serde_json::from_str(v.get()).ok()).unwrap_or(StrOrList::Other)
}

fn response(ts: Ms, key: Option<u64>, model: &str, usage: Option<Usage>, sink: &mut impl Sink) {
    let model = if model.is_empty() { "unknown" } else { model };
    sink.emit(Event::Response { ts, key, model, tokens: usage.unwrap_or_default().tokens() });
}

fn tool(block: &ContentBlock, ts: Ms, cwd: &str, sink: &mut impl Sink) {
    let name = block.name.as_deref().unwrap_or("unknown");
    sink.emit(Event::ToolCall { ts, name, done: false });
    let Some(raw) = block.arguments else { return };
    match name {
        "bash" | "powershell" | "edit" | "write" => {
            let Ok(args) = serde_json::from_str::<ToolArgs>(raw.get()) else { return };
            match name {
                "bash" | "powershell" => {
                    if let Some(command) = args.command.as_deref() {
                        sink.emit(Event::Shell { ts, command });
                    }
                }
                _ => {
                    if let Some(path) = args.path.as_deref() {
                        let path = crate::session::edit_path(path.trim_start_matches('@'), cwd);
                        sink.emit(Event::FileEdit { ts, path: &path });
                    }
                }
            }
        }
        _ if is_message_tool(name) => {
            if let Ok(v) = serde_json::from_str(raw.get()) {
                crate::claude::sent_strings(&v, ts, sink);
            }
        }
        _ => {}
    }
}

fn prompt(content: StrOrList<ContentBlock>, ts: Ms, key: Option<u64>, st: &mut State, sink: &mut impl Sink) {
    let mut texts = Vec::new();
    let mut image = false;
    match &content {
        StrOrList::Str(s) => texts.push(s.as_ref()),
        StrOrList::List(blocks) => {
            for b in blocks {
                match b.ty.as_deref() {
                    Some("text") => texts.extend(b.text.as_deref()),
                    Some("image") => image = true,
                    _ => {}
                }
            }
        }
        StrOrList::Other => {}
    }
    let pending = st.pending_abort.take();
    let quoted = texts.first().is_some_and(|t| crate::ruleset::get().common.assistant_quote.iter().any(|q| t.trim_start().starts_with(q)));
    if let Typed::Prompt { text, quoted } = prompt_blocks(texts, image, quoted) {
        let key = key.unwrap_or_else(|| hash(text.as_bytes()) ^ (ts as u64).rotate_left(21));
        if st.worker {
            sink.emit(Event::Relayed { ts, key, text: &text });
            return;
        }
        sink.emit(Event::Prompt { ts, key, text: &text, quoted });
        if let Some(aborted) = pending {
            sink.emit(Event::AbortBeforePrompt { ts: aborted, prompt_key: key });
        }
    }
}

/// Whether `path` is `state/<extension>/subagents/<tail…>` under a Pi agent home: a Pi extension's subagent folder,
/// whatever the extension is called.
pub fn extension_subagents(path: &Path, tail: &[&str]) -> bool {
    let mut parts = path.components().rev().map(|c| c.as_os_str());
    tail.iter().rev().all(|t| parts.next() == Some(OsStr::new(t)))
        && parts.next() == Some(OsStr::new("subagents"))
        && parts.next().is_some()
        && parts.next() == Some(OsStr::new("state"))
}

/// Which folders below a walked Pi store hold sessions: an extension's disposable workers in `sa-*` folders, and in an
/// ordinary store its `--<encoded cwd>--` project folders. A retained task's `session/` folder holds its files directly.
pub fn session_child(dir: &Path, depth: usize, name: &OsStr) -> bool {
    let retained_session = dir.file_name() == Some(OsStr::new("session"))
        && dir.parent().and_then(Path::parent).is_some_and(|p| extension_subagents(p, &["v2", "tasks"]));
    if depth != 0 || retained_session {
        return false;
    }
    let name = name.as_encoded_bytes();
    if extension_subagents(dir, &["sessions"]) {
        return name.starts_with(b"sa-");
    }
    name.starts_with(b"--") && name.ends_with(b"--")
}

fn filename_timestamp(name: &str) -> Option<Ms> {
    let (stamp, id) = name.strip_suffix(".jsonl")?.split_once('_')?;
    if stamp.len() != 24 || id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)) {
        return None;
    }
    Some(chrono::NaiveDateTime::parse_from_str(stamp, "%Y-%m-%dT%H-%M-%S-%3fZ").ok()?.and_utc().timestamp_millis())
}

pub fn session_filename(name: &str) -> bool {
    filename_timestamp(name).is_some()
}

pub fn file_key(path: &Path) -> String {
    let bytes = path.as_os_str().as_encoded_bytes();
    format!("pi-file-{:016x}", hash(bytes))
}

#[derive(Default)]
pub struct Files {
    by_path: HashMap<PathBuf, String>,
    by_name: HashMap<String, Option<String>>,
}

impl Files {
    pub fn insert(&mut self, path: &Path, id: &str) {
        self.by_path.insert(path.to_owned(), id.to_owned());
        if let Some(name) = path.file_name().and_then(OsStr::to_str) {
            let entry = self.by_name.entry(name.to_owned()).or_insert_with(|| Some(id.to_owned()));
            if entry.as_deref() != Some(id) {
                *entry = None;
            }
        }
    }

    pub fn resolve(&self, path: &Path) -> Option<&str> {
        if path.is_absolute() {
            match path.canonicalize() {
                Ok(p) => return self.by_path.get(&p).map(String::as_str),
                Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => {}
                Err(_) => return None,
            }
        }
        // Restored Pi homes and T3 databases can contain paths written on a different OS.
        let name = path.to_str()?.rsplit(['/', '\\']).next()?;
        self.by_name.get(name)?.as_deref()
    }
}

#[derive(Eq, Ord, PartialEq, PartialOrd)]
pub enum Worker<'a> {
    Disposable,
    Retained(&'a Path),
}

pub fn worker(path: &Path) -> Option<Worker<'_>> {
    let dir = path.parent()?;
    let task = dir.parent()?;
    if dir.ends_with("session") && extension_subagents(task.parent()?, &["v2", "tasks"]) {
        return Some(Worker::Retained(task));
    }
    extension_subagents(task, &["sessions"]).then_some(Worker::Disposable)
}

pub fn start(path: &Path, sink: &mut impl Sink) -> State {
    let worker = worker(path);
    if let Some(kind) = &worker {
        let parent = match kind {
            Worker::Retained(task) => retained_owner(task),
            Worker::Disposable => None,
        };
        sink.emit(Event::Session { id: None, parent: parent.as_deref(), cwd: None, origin: Some((Origin::Subagent, "Pi extension subagent")) });
    }
    let file_timestamp = path.file_name().and_then(OsStr::to_str).and_then(filename_timestamp);
    State { worker: worker.is_some(), file_timestamp, ..State::default() }
}

/// Whether `dir` is named as Pi names a project folder in a store, `--<encoded cwd>--`.
pub fn project_folder(dir: &Path) -> bool {
    dir.file_name().map(OsStr::as_encoded_bytes).is_some_and(|n| n.len() > 4 && n.starts_with(b"--") && n.ends_with(b"--"))
}

/// Which of several paths to one physical file says best what it is, lowest first. `ordinary` says whether the path
/// is in one of the person's own stores, directly or in one of its project folders (scan.rs knows the stores). Such a
/// path comes first, so the person's sessions stay theirs; then a retained worker whose registry records its owner;
/// then a retained worker without one; then a disposable worker; last any other path, such as a folder named
/// directly, which says nothing of what it holds. A worker's path ranks as a worker even inside a store.
pub fn alias_rank(path: &Path, ordinary: bool) -> u8 {
    match worker(path) {
        Some(Worker::Retained(task)) if retained_owner(task).is_some() => 1,
        Some(Worker::Retained(_)) => 2,
        Some(Worker::Disposable) => 3,
        None if ordinary => 0,
        None => 4,
    }
}

fn retained_owner(task: &Path) -> Option<String> {
    #[derive(Deserialize)]
    struct Record {
        #[serde(rename = "ownerSessionId")]
        owner: String,
    }
    let state = task.parent()?.parent()?;
    let record = state.join("registry").join(task.file_name()?).with_extension("json");
    if !record.symlink_metadata().ok()?.is_file() || !record.canonicalize().ok()?.starts_with(state.canonicalize().ok()?) {
        return None;
    }
    // A record that names no owner names no parent, and must not outrank one that does.
    Some(serde_json::from_reader::<_, Record>(std::fs::File::open(record).ok()?).ok()?.owner).filter(|o| !o.trim().is_empty())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::ffi::OsStrExt;

    #[test]
    fn file_keys_distinguish_non_utf8_paths() {
        let path = |bytes| Path::new(OsStr::from_bytes(bytes));
        assert_ne!(file_key(path(b"/test/\xfe")), file_key(path(b"/test/\xff")));
    }
}
