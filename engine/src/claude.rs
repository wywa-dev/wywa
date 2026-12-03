//! Adapter for Claude Code session files (`projects/<dir>/<session>.jsonl`,
//! subagents under `<session>/subagents/`).
//!
//! Claude Code writes one line per content block and repeats the message's
//! usage on each, so a response is keyed by message id and request id. Lines
//! that carry nothing the recap needs (tool results, attachments, request
//! logs) are recognised from their first few keys and never decoded.

use crate::event::{hash, Event, Origin, Sink, Tokens};
use crate::json::{unescape, Cursor, List, Obj, StrOrList, Text, Val};
use crate::rules::{classify_user_text, is_message_tool, Typed};
use crate::time::{parse_ts, Ms};
use serde::Deserialize;

const EDIT_TOOLS: &[&str] = &["Edit", "Write", "MultiEdit", "NotebookEdit"];

#[derive(Default)]
pub struct State {
    last_ts: Ms,
    has_cwd: bool,
    has_client: bool,
    /// Read the agent's reply text, for the sample's context.
    pub replies: bool,
    reply: Option<u64>,
}

#[derive(Deserialize)]
struct AssistantLine<'a> {
    #[serde(rename = "type", borrow, default)]
    ty: Text<'a>,
    #[serde(borrow, default)]
    timestamp: Text<'a>,
    #[serde(rename = "requestId", borrow, default)]
    request_id: Text<'a>,
    #[serde(borrow, default)]
    entrypoint: Text<'a>,
    #[serde(borrow, default)]
    cwd: Text<'a>,
    #[serde(borrow, default)]
    message: Obj<AssistantMessage<'a>>,
}

#[derive(Deserialize)]
struct AssistantMessage<'a> {
    #[serde(borrow, default)]
    model: Text<'a>,
    #[serde(borrow, default)]
    id: Text<'a>,
    #[serde(borrow, default)]
    usage: Obj<Usage<'a>>,
    #[serde(borrow, default)]
    content: List<AssistantBlock<'a>>,
}

#[derive(Deserialize)]
struct Usage<'a> {
    #[serde(default)]
    input_tokens: Option<u64>,
    #[serde(default)]
    output_tokens: Option<u64>,
    #[serde(default)]
    cache_read_input_tokens: Option<u64>,
    #[serde(default)]
    cache_creation_input_tokens: Option<u64>,
    #[serde(default)]
    output_tokens_details: Obj<OutputDetails>,
    #[serde(borrow, default)]
    iterations: List<Iteration<'a>>,
}

/// One model call inside a response. Calls to another model (the advisor)
/// are logged only here, not in the response's own usage.
#[derive(Deserialize)]
struct Iteration<'a> {
    #[serde(rename = "type", borrow, default)]
    ty: Text<'a>,
    #[serde(borrow, default)]
    model: Text<'a>,
    #[serde(default)]
    input_tokens: Option<u64>,
    #[serde(default)]
    output_tokens: Option<u64>,
    #[serde(default)]
    cache_read_input_tokens: Option<u64>,
    #[serde(default)]
    cache_creation_input_tokens: Option<u64>,
}

#[derive(Deserialize)]
struct OutputDetails {
    #[serde(default)]
    thinking_tokens: Option<u64>,
}

#[derive(Deserialize)]
struct AssistantBlock<'a> {
    #[serde(rename = "type", borrow, default)]
    ty: Text<'a>,
    #[serde(borrow, default)]
    name: Text<'a>,
    #[serde(borrow, default)]
    input: Option<&'a serde_json::value::RawValue>,
    #[serde(borrow, default)]
    text: Option<&'a serde_json::value::RawValue>,
}

#[derive(Deserialize)]
struct ToolInput<'a> {
    #[serde(borrow, default)]
    command: Text<'a>,
    #[serde(borrow, default)]
    file_path: Text<'a>,
    #[serde(borrow, default)]
    notebook_path: Text<'a>,
}

#[derive(Deserialize)]
struct UserLine<'a> {
    #[serde(borrow, default)]
    timestamp: Text<'a>,
    #[serde(rename = "isSidechain", default)]
    sidechain: Option<bool>,
    #[serde(rename = "isMeta", default)]
    meta: Option<bool>,
    #[serde(rename = "isCompactSummary", default)]
    compact: Option<bool>,
    #[serde(rename = "promptSource", borrow, default)]
    prompt_source: Text<'a>,
    #[serde(borrow, default)]
    origin: Obj<OriginField<'a>>,
    #[serde(borrow, default)]
    uuid: Text<'a>,
    #[serde(borrow, default)]
    entrypoint: Text<'a>,
    #[serde(borrow, default)]
    cwd: Text<'a>,
    #[serde(borrow, default)]
    message: Obj<UserMessage<'a>>,
}

#[derive(Deserialize)]
struct OriginField<'a> {
    #[serde(borrow, default)]
    kind: Text<'a>,
}

#[derive(Deserialize)]
struct UserMessage<'a> {
    #[serde(borrow, default)]
    content: StrOrList<'a, UserBlock<'a>>,
}

#[derive(Deserialize)]
struct UserBlock<'a> {
    #[serde(rename = "type", borrow, default)]
    ty: Text<'a>,
    #[serde(borrow, default)]
    text: Text<'a>,
}

enum Peeked {
    Skip,
    /// A user line that only carries tool results.
    ToolResult,
    Assistant,
    User,
}

/// Classifies a line from its leading simple members, and records the
/// session facts that appear there.
fn peek(line: &[u8], st: &mut State, sink: &mut impl Sink, ts_out: &mut Option<Ms>) -> Peeked {
    let mut c = Cursor::new(line);
    if !c.open_obj() {
        return Peeked::Skip;
    }
    let mut ty: Option<&[u8]> = None;
    while let Some((k, v)) = c.member() {
        match (k, v) {
            (b"type", Val::Str(t)) => {
                ty = Some(t);
                if t != b"user" && t != b"assistant" {
                    while let Some((k, v)) = c.member() {
                        match (k, v) {
                            (b"timestamp", Val::Str(s)) => *ts_out = parse_ts(s),
                            (_, Val::Obj | Val::Arr) => break,
                            _ => {}
                        }
                    }
                    return Peeked::Skip;
                }
            }
            (b"timestamp", Val::Str(s)) => *ts_out = parse_ts(s),
            (b"cwd", Val::Str(s)) if !st.has_cwd => {
                if let Some(c) = unescape(s) {
                    cwd(&c, st, sink);
                }
            }
            (b"entrypoint", Val::Str(e)) => client(std::str::from_utf8(e).unwrap_or("unknown"), st, sink),
            (b"message", Val::Obj) => {
                return match ty {
                    Some(b"user") => {
                        if user_is_tool_result(&mut c) {
                            Peeked::ToolResult
                        } else {
                            Peeked::User
                        }
                    }
                    _ => Peeked::Assistant,
                };
            }
            (_, Val::Obj | Val::Arr) => break,
            _ => {}
        }
    }
    match ty {
        Some(b"assistant") => Peeked::Assistant,
        Some(b"user") => Peeked::User,
        _ => Peeked::Skip,
    }
}

fn user_is_tool_result(c: &mut Cursor) -> bool {
    if !c.open_obj() {
        return false;
    }
    while let Some((k, v)) = c.member() {
        match (k, v) {
            (b"content", Val::Arr) => {
                if !(c.open_arr() && c.open_obj()) {
                    return false;
                }
                while let Some((k, v)) = c.member() {
                    match (k, v) {
                        (b"tool_use_id", _) => return true,
                        (b"type", Val::Str(t)) => return t == b"tool_result",
                        (_, Val::Obj | Val::Arr) => return false,
                        _ => {}
                    }
                }
                return false;
            }
            (_, Val::Obj | Val::Arr) | (b"content", _) => return false,
            _ => {}
        }
    }
    false
}

fn cwd(path: &str, st: &mut State, sink: &mut impl Sink) {
    if !st.has_cwd {
        st.has_cwd = true;
        sink.emit(Event::Session { id: None, parent: None, cwd: Some(path), origin: None });
    }
}

fn client(name: &str, st: &mut State, sink: &mut impl Sink) {
    if st.has_client {
        return;
    }
    st.has_client = true;
    sink.emit(Event::Client { name });
    if crate::ruleset::get().claude.script_clients.iter().any(|c| c == name) {
        sink.emit(Event::Session { id: None, parent: None, cwd: None, origin: Some((Origin::Scripted, "script client")) });
    }
}

pub fn start(path_is_subagent: bool, parent: Option<&str>, sink: &mut impl Sink) {
    if path_is_subagent {
        sink.emit(Event::Session { id: None, parent, cwd: None, origin: Some((Origin::Subagent, "subagent file")) });
    }
}

/// Returns false when the line could not be read.
/// The time of a tool-result line. Claude Code writes `timestamp` after
/// `message`, and quotes inside the message's strings are escaped, so the
/// last match is the record's own.
fn trailing_ts(line: &[u8]) -> Option<Ms> {
    let key = b"\"timestamp\":\"";
    let i = memchr::memmem::rfind(line, key)? + key.len();
    parse_ts(&line[i..])
}

pub fn line(line: &[u8], st: &mut State, sink: &mut impl Sink) -> bool {
    let mut ts = None;
    let kind = peek(line, st, sink, &mut ts);
    if ts.is_none() && matches!(kind, Peeked::ToolResult) {
        ts = trailing_ts(line);
    }
    if let Some(t) = ts {
        st.last_ts = t;
    }
    match kind {
        Peeked::Skip | Peeked::ToolResult => {
            if let Some(t) = ts {
                sink.emit(Event::Activity { ts: t });
            }
            true
        }
        Peeked::Assistant => match serde_json::from_slice::<AssistantLine>(line) {
            Ok(a) if a.ty.as_deref() == Some("user") => user(line, st, sink),
            Ok(a) => {
                assistant(a, st, sink);
                true
            }
            Err(_) => false,
        },
        Peeked::User => user(line, st, sink),
    }
}

fn assistant(a: AssistantLine, st: &mut State, sink: &mut impl Sink) {
    if let Some(e) = a.entrypoint.as_deref() {
        client(e, st, sink);
    }
    if let Some(c) = a.cwd.as_deref() {
        cwd(c, st, sink);
    }
    let ts = a.timestamp.as_deref().and_then(|t| parse_ts(t.as_bytes())).unwrap_or(st.last_ts);
    st.last_ts = ts;
    let Some(m) = a.message.0 else {
        sink.emit(Event::Activity { ts });
        return;
    };
    let model = m.model.as_deref().unwrap_or("unknown");
    if let Some(name) = m.model.as_deref().filter(|name| *name != "<synthetic>") {
        sink.emit(Event::Model { name });
    }
    if let Some(u) = m.usage.0 {
        if model != "<synthetic>" {
            let tokens = Tokens {
                input: u.input_tokens.unwrap_or(0),
                output: u.output_tokens.unwrap_or(0),
                cache_read: u.cache_read_input_tokens.unwrap_or(0),
                cache_write: u.cache_creation_input_tokens.unwrap_or(0),
                reasoning: u.output_tokens_details.0.and_then(|d| d.thinking_tokens).unwrap_or(0),
            };
            let key = m.id.as_deref().map(|id| {
                let mut k = hash(id.as_bytes());
                if let Some(r) = a.request_id.as_deref() {
                    k ^= hash(r.as_bytes()).rotate_left(17);
                }
                k
            });
            sink.emit(Event::Response { ts, key, model, tokens });
            for (i, it) in u.iterations.0.iter().enumerate() {
                let Some(other) = it.model.as_deref() else { continue };
                if it.ty.as_deref() == Some("message") {
                    continue;
                }
                sink.emit(Event::Model { name: other });
                let tokens = Tokens {
                    input: it.input_tokens.unwrap_or(0),
                    output: it.output_tokens.unwrap_or(0),
                    cache_read: it.cache_read_input_tokens.unwrap_or(0),
                    cache_write: it.cache_creation_input_tokens.unwrap_or(0),
                    reasoning: 0,
                };
                let key = key.map(|k| k ^ hash(format!("iteration-{i}").as_bytes()));
                sink.emit(Event::Response { ts, key, model: other, tokens });
            }
        }
    }
    if st.replies {
        let id = m.id.as_deref().map(|id| hash(id.as_bytes()));
        let mut fresh = id.is_none() || st.reply != id;
        for raw in m.content.0.iter().filter(|b| b.ty.as_deref() == Some("text")).filter_map(|b| b.text) {
            let Ok(Text(Some(text))) = serde_json::from_str::<Text>(raw.get()) else { continue };
            if text.trim().is_empty() {
                continue;
            }
            st.reply = id;
            sink.emit(Event::Reply { text: &text, fresh });
            fresh = false;
        }
    }
    for b in &m.content.0 {
        if !matches!(b.ty.as_deref(), Some("tool_use") | Some("server_tool_use")) {
            continue;
        }
        let name = b.name.as_deref().unwrap_or("unknown");
        sink.emit(Event::ToolCall { ts, name, done: false });
        let Some(raw) = b.input else { continue };
        if matches!(name, "Bash" | "Read" | "NotebookRead") || EDIT_TOOLS.contains(&name) {
            let Ok(Obj(Some(input))) = serde_json::from_str::<Obj<ToolInput>>(raw.get()) else { continue };
            if name == "Bash" {
                if let Some(cmd) = input.command.as_deref() {
                    sink.emit(Event::Shell { ts, command: cmd });
                }
            } else if let Some(path) = input.file_path.as_deref().or(input.notebook_path.as_deref()) {
                sink.emit(if EDIT_TOOLS.contains(&name) { Event::FileEdit { ts, path } } else { Event::FileRead { ts, path } });
            }
        } else if is_message_tool(name) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(raw.get()) {
                sent_strings(&v, ts, sink);
            }
        }
    }
}

/// Emits every long string inside a message tool's input.
/// Emits the text inside a message tool's input: every long string, and
/// any string under a key that holds a message.
pub fn sent_strings(v: &serde_json::Value, ts: Ms, sink: &mut impl Sink) {
    fn walk(v: &serde_json::Value, message: bool, ts: Ms, sink: &mut impl Sink) {
        match v {
            serde_json::Value::String(s) if s.len() >= 40 || (message && !s.trim().is_empty()) => sink.emit(Event::AgentMessage { ts, text: s }),
            serde_json::Value::Array(a) => a.iter().for_each(|x| walk(x, message, ts, sink)),
            serde_json::Value::Object(m) => {
                let keys = &crate::ruleset::get().common.message_keys;
                m.iter().for_each(|(k, x)| walk(x, keys.iter().any(|w| w == k), ts, sink))
            }
            _ => {}
        }
    }
    walk(v, false, ts, sink)
}

fn user(line: &[u8], st: &mut State, sink: &mut impl Sink) -> bool {
    let Ok(u) = serde_json::from_slice::<UserLine>(line) else { return false };
    if let Some(e) = u.entrypoint.as_deref() {
        client(e, st, sink);
    }
    if let Some(c) = u.cwd.as_deref() {
        cwd(c, st, sink);
    }
    let ts = u.timestamp.as_deref().and_then(|t| parse_ts(t.as_bytes())).unwrap_or(st.last_ts);
    st.last_ts = ts;
    let injected = u.meta == Some(true)
        || u.compact == Some(true)
        || u.prompt_source.as_deref() == Some("system")
        || u.origin.0.as_ref().and_then(|o| o.kind.as_deref()).is_some_and(|k| k != "human");
    let Some(msg) = u.message.0 else {
        sink.emit(Event::Activity { ts });
        return true;
    };
    let mut blocks: Vec<&str> = Vec::new();
    let mut has_image = false;
    let mut tool_result = false;
    match &msg.content {
        StrOrList::Str(s) => blocks.push(s),
        StrOrList::List(bs) => {
            for b in bs {
                match b.ty.as_deref() {
                    Some("text") => blocks.extend(b.text.as_deref()),
                    Some("image") => has_image = true,
                    Some("tool_result") => tool_result = true,
                    _ => {}
                }
            }
        }
        StrOrList::Other => {}
    }
    if injected || tool_result {
        sink.emit(Event::Activity { ts });
        return true;
    }
    match classify_user_text(&blocks, has_image, &crate::ruleset::get().claude) {
        Typed::Prompt { text, quoted } => {
            let key = match u.uuid.as_deref() {
                Some(id) => hash(id.as_bytes()),
                None => hash(text.as_bytes()) ^ ts as u64,
            };
            if u.sidechain == Some(true) {
                sink.emit(Event::Relayed { ts, key, text: &text });
            } else {
                sink.emit(Event::Prompt { ts, key, text: &text, quoted });
            }
        }
        Typed::Interruption => sink.emit(Event::Interruption { ts }),
        Typed::Local | Typed::Injected => sink.emit(Event::Activity { ts }),
    }
    true
}
