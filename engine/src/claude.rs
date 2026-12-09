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
use std::collections::HashSet;

const EDIT_TOOLS: &[&str] = &["Edit", "Write", "MultiEdit", "NotebookEdit"];

#[derive(Default)]
pub struct State {
    last_ts: Ms,
    has_cwd: bool,
    has_client: bool,
    client_name: Option<String>,
    saw_dont_ask: bool,
    origin_human: bool,
    is_scripted: bool,
    is_subagent: bool,
    has_parent: bool,
    has_body_id: bool,
    dir_parent: Option<String>,
    file_id: String,
    /// Read the agent's reply text, for the sample's context.
    pub replies: bool,
    reply: Option<u64>,
    open_tools: HashSet<u64>,
    edits: Vec<(u64, Ms, String)>,
    shells: Vec<(u64, Ms, String)>,
    prs: Vec<(u64, Ms)>,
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
    #[serde(rename = "permissionMode", borrow, default)]
    permission_mode: Text<'a>,
    #[serde(rename = "sessionId", borrow, default)]
    session_id: Text<'a>,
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
    stop_reason: Text<'a>,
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
    id: Text<'a>,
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
    #[serde(rename = "permissionMode", borrow, default)]
    permission_mode: Text<'a>,
    #[serde(rename = "sessionId", borrow, default)]
    session_id: Text<'a>,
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
    #[serde(borrow, default)]
    tool_use_id: Text<'a>,
    #[serde(rename = "type", borrow, default)]
    ty: Text<'a>,
    #[serde(borrow, default)]
    text: Text<'a>,
    #[serde(default)]
    is_error: Option<bool>,
    #[serde(borrow, default)]
    content: Option<&'a serde_json::value::RawValue>,
}

fn result_text(raw: Option<&serde_json::value::RawValue>) -> String {
    match raw.map(|r| serde_json::from_str::<serde_json::Value>(r.get())) {
        Some(Ok(serde_json::Value::String(s))) => s,
        Some(Ok(serde_json::Value::Array(blocks))) => blocks
            .iter()
            .filter_map(|b| b.get("text").and_then(|t| t.as_str()))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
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
            (b"sessionId", Val::Str(s)) if !st.has_body_id || (st.is_subagent && !st.has_parent) => {
                if let Some(sid) = unescape(s) {
                    record_session_id(&sid, st, sink);
                }
            }
            (b"entrypoint", Val::Str(e)) => record_client(std::str::from_utf8(e).unwrap_or("unknown"), st, sink),
            (b"permissionMode", Val::Str(m)) if m == b"dontAsk" => st.saw_dont_ask = true,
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

fn is_programmatic_client(name: &str) -> bool {
    matches!(name, "sdk-cli" | "sdk-ts" | "sdk-py" | "t3-code" | "claude-code-sdk")
}

fn maybe_mark_dont_ask_scripted(st: &mut State, sink: &mut impl Sink) {
    if !st.is_scripted
        && st.saw_dont_ask
        && !st.origin_human
        && st.client_name.as_deref().is_some_and(is_programmatic_client)
    {
        st.is_scripted = true;
        sink.emit(Event::Session { id: None, parent: None, cwd: None, origin: Some((Origin::Scripted, "dontAsk")) });
    }
}

fn record_client(name: &str, st: &mut State, sink: &mut impl Sink) {
    if st.has_client {
        return;
    }
    st.has_client = true;
    st.client_name = Some(name.to_owned());
    sink.emit(Event::Client { name });
    if crate::ruleset::get().claude.script_clients.iter().any(|c| c == name) {
        st.is_scripted = true;
        sink.emit(Event::Session { id: None, parent: None, cwd: None, origin: Some((Origin::Scripted, "script client")) });
    }
}

fn client(name: &str, st: &mut State, sink: &mut impl Sink) {
    record_client(name, st, sink);
    maybe_mark_dont_ask_scripted(st, sink);
}

fn permission_mode(mode: &str, st: &mut State, sink: &mut impl Sink) {
    if mode == "dontAsk" {
        st.saw_dont_ask = true;
        maybe_mark_dont_ask_scripted(st, sink);
    }
}

pub fn start(path_is_subagent: bool, parent: Option<&str>, file_id: &str, st: &mut State, sink: &mut impl Sink) {
    st.is_subagent = path_is_subagent;
    st.has_parent = false;
    st.has_body_id = false;
    st.dir_parent = parent.map(str::to_owned);
    st.file_id = file_id.to_owned();
    if path_is_subagent {
        sink.emit(Event::Session { id: None, parent: None, cwd: None, origin: Some((Origin::Subagent, "subagent file")) });
    }
}

fn record_session_id(sid: &str, st: &mut State, sink: &mut impl Sink) {
    if sid.is_empty() {
        return;
    }
    if st.is_subagent {
        if !st.has_parent && !sid.eq_ignore_ascii_case(&st.file_id) {
            st.has_parent = true;
            sink.emit(Event::Session { id: None, parent: Some(sid), cwd: None, origin: None });
        }
    } else if !st.has_body_id {
        st.has_body_id = true;
        sink.emit(Event::Session { id: Some(sid), parent: None, cwd: None, origin: None });
    }
}

pub fn finish(st: &State, acc: &mut crate::session::SessionAcc) {
    if st.is_subagent {
        let fallback_parent = (!st.has_parent).then_some(st.dir_parent.as_deref()).flatten();
        acc.emit(Event::Session { id: Some(&st.file_id), parent: fallback_parent, cwd: None, origin: None });
        if !crate::session::is_canonical_id(&st.file_id) {
            acc.mark_id_from_filename();
        }
        if let Some(p) = fallback_parent {
            if !crate::session::is_canonical_id(p) {
                acc.mark_parent_from_filename();
            }
        }
    } else if !st.has_body_id {
        acc.emit(Event::Session { id: Some(&st.file_id), parent: None, cwd: None, origin: None });
        if !crate::session::is_canonical_id(&st.file_id) {
            acc.mark_id_from_filename();
        }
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
        Peeked::ToolResult if !(st.open_tools.is_empty() && st.edits.is_empty() && st.shells.is_empty()) => user(line, st, sink),
        Peeked::Skip | Peeked::ToolResult => {
            maybe_mark_dont_ask_scripted(st, sink);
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
    if let Some(m) = a.permission_mode.as_deref() {
        permission_mode(m, st, sink);
    }
    if let Some(sid) = a.session_id.as_deref() {
        record_session_id(sid, st, sink);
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
        if b.ty.as_deref() == Some("tool_use") {
            st.open_tools.extend(b.id.as_deref().map(|id| hash(id.as_bytes())));
        }
        sink.emit(Event::ToolCall { ts, name, done: false });
        if crate::rules::is_pr_tool(name) {
            if let Some(id) = b.id.as_deref() {
                st.prs.push((hash(id.as_bytes()), ts));
            }
        }
        let Some(raw) = b.input else { continue };
        if matches!(name, "Bash" | "Read" | "NotebookRead") || EDIT_TOOLS.contains(&name) {
            let Ok(Obj(Some(input))) = serde_json::from_str::<Obj<ToolInput>>(raw.get()) else { continue };
            if name == "Bash" {
                if let (Some(cmd), Some(id)) = (input.command.as_deref(), b.id.as_deref()) {
                    st.shells.push((hash(id.as_bytes()), ts, cmd.to_string()));
                }
            } else if let Some(path) = input.file_path.as_deref().or(input.notebook_path.as_deref()) {
                match b.id.as_deref() {
                    Some(id) if EDIT_TOOLS.contains(&name) => st.edits.push((hash(id.as_bytes()), ts, path.to_string())),
                    None if EDIT_TOOLS.contains(&name) => {}
                    _ => sink.emit(Event::FileRead { ts, path }),
                }
            }
        } else if is_message_tool(name) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(raw.get()) {
                sent_strings(&v, ts, sink);
            }
        }
    }
    if m.stop_reason.as_deref() == Some("end_turn")
        && st.open_tools.is_empty()
        && !m.content.0.iter().any(|b| matches!(b.ty.as_deref(), Some("tool_use" | "server_tool_use")))
    {
        sink.emit(Event::TurnEnd { ts });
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
    if u.origin.0.as_ref().and_then(|o| o.kind.as_deref()) == Some("human") {
        st.origin_human = true;
    }
    if let Some(e) = u.entrypoint.as_deref() {
        client(e, st, sink);
    }
    if let Some(m) = u.permission_mode.as_deref() {
        permission_mode(m, st, sink);
    }
    if let Some(sid) = u.session_id.as_deref() {
        record_session_id(sid, st, sink);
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
                    Some("tool_result") => {
                        tool_result = true;
                        if let Some(id) = b.tool_use_id.as_deref() {
                            let key = hash(id.as_bytes());
                            st.open_tools.remove(&key);
                            if let Some(k) = st.edits.iter().position(|e| e.0 == key) {
                                let (_, edit_ts, path) = st.edits.remove(k);
                                if b.is_error != Some(true) {
                                    sink.emit(Event::FileEdit { ts: edit_ts, path: &path });
                                }
                            }
                            if let Some(k) = st.shells.iter().position(|e| e.0 == key) {
                                let (_, shell_ts, cmd) = st.shells.remove(k);
                                let blocked = b.is_error == Some(true) && crate::rules::never_ran(&result_text(b.content));
                                if !blocked {
                                    sink.emit(Event::Shell { ts: shell_ts, command: &cmd });
                                }
                            }
                            if let Some(k) = st.prs.iter().position(|e| e.0 == key) {
                                let (_, pr_ts) = st.prs.remove(k);
                                if b.is_error != Some(true) {
                                    sink.emit(Event::PullRequest { ts: pr_ts });
                                }
                            }
                        }
                    }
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
            st.open_tools.clear();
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
        Typed::Interruption => {
            st.open_tools.clear();
            sink.emit(Event::Interruption { ts });
        }
        Typed::Local | Typed::Injected => sink.emit(Event::Activity { ts }),
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::event::SourceId;
    use crate::session::SessionAcc;

    #[test]
    fn shells_and_edits_require_executed_or_confirmed_tool_results() {
        let mut st = State::default();
        let mut acc = SessionAcc::new(SourceId::ClaudeCode, "s1".into(), 0, i64::MAX);
        for l in [
            br#"{"type":"user","timestamp":"2026-05-10T10:00:00.000Z","cwd":"/Users/x/app","message":{"content":"run tests and edit"}}"#.as_slice(),
            br#"{"type":"assistant","timestamp":"2026-05-10T10:00:01.000Z","message":{"model":"claude-sonnet-4-6","content":[{"type":"tool_use","id":"b1","name":"Bash","input":{"command":"cargo test"}},{"type":"tool_use","id":"b2","name":"Bash","input":{"command":"cargo test"}},{"type":"tool_use","id":"b3","name":"Bash","input":{"command":"cargo test"}},{"type":"tool_use","id":"e1","name":"Edit","input":{"file_path":"/Users/x/app/ok.rs"}},{"type":"tool_use","id":"e2","name":"Edit","input":{"file_path":"/Users/x/app/err.rs"}},{"type":"tool_use","id":"e3","name":"Edit","input":{"file_path":"/Users/x/app/pending.rs"}},{"type":"tool_use","id":"pr1","name":"mcp__t3-code__pull_request_create","input":{}},{"type":"tool_use","id":"pr2","name":"mcp__t3-code__pull_request_create","input":{}}]}}"#.as_slice(),
            br#"{"type":"user","timestamp":"2026-05-10T10:00:02.000Z","message":{"content":[{"type":"tool_result","tool_use_id":"b1","is_error":true,"content":"Exit code 1\ntest failed"},{"type":"tool_result","tool_use_id":"b2","is_error":true,"content":"The user doesn't want to proceed with this tool use."},{"type":"tool_result","tool_use_id":"e1","is_error":false,"content":"ok"},{"type":"tool_result","tool_use_id":"e2","is_error":true,"content":"old_string not found"},{"type":"tool_result","tool_use_id":"pr1","is_error":false,"content":"created"},{"type":"tool_result","tool_use_id":"pr2","is_error":true,"content":"failed"}]}}"#.as_slice(),
        ] {
            assert!(line(l, &mut st, &mut acc));
        }
        let s = acc.finish(0).expect("session must be retained");
        assert_eq!(s.test_runs, 1, "failing command that ran counts; rejected and unconfirmed commands do not");
        assert_eq!(s.pull_requests, 1, "only non-error pull_request_create counts");
        assert!(s.files.contains("/Users/x/app/ok.rs"));
        assert!(!s.files.contains("/Users/x/app/err.rs") && !s.files.contains("/Users/x/app/pending.rs"));
    }
}
