//! Adapter for Codex CLI rollout files (`sessions/YYYY/MM/DD/rollout-*.jsonl`,
//! optionally zstd-compressed).
//!
//! Token usage comes from `token_count` events: each carries the last call's
//! usage and a running total, and the same event is sometimes logged twice,
//! so an event that repeats both the total and the last call is skipped. Subagent
//! rollouts that start with a copy of the parent's history mark where their
//! own records begin; the copy is skipped.
//!
//! Commands and edits are tool calls (`function_call`, `custom_tool_call`, `local_shell_call`) in every rollout, and
//! also `CommandExecution`, `FileChange` and `McpToolCall` items, or `patch_apply_end` events, where Codex recorded
//! them, each keyed by the call's id. Paginated history (Codex 0.144 and later) writes both; legacy history, and a
//! legacy rollout Codex migrated to paginated history, has only the call for a command. A call counts unless an item
//! with its id does, so each counts once.

use crate::event::{hash, Event, Origin, Sink, Tokens};
use crate::json::{parse_u64, Cursor, Keys, List, Obj, StrOrList, Text, Val};
use crate::rules::{classify_user_text, is_message_tool, Typed};
use crate::sample::Context;
use crate::shell;
use crate::time::{parse_ts, Ms};
use serde::de::IgnoredAny;
use serde::Deserialize;
use std::borrow::Cow;
use std::collections::HashSet;

/// Tool calls that run a shell command: `shell` and its old name `container.exec` take `command` as a list of
/// arguments, `shell_command` as a script, `exec_command` takes `cmd`, and the first `unified_exec` took `input`.
const COMMAND_TOOLS: &[&str] = &["shell", "container.exec", "shell_command", "exec_command", "unified_exec"];

#[derive(Default)]
pub struct State {
    last_ts: Ms,
    model: String,
    prev_total: Option<Tokens>,
    prev_last: Option<Tokens>,
    skip_before: Option<u64>,
    seen_meta: bool,
    has_items: bool,
    /// Legacy prompts, each with the agent's message before it, until the file shows it has no items.
    legacy: Vec<(Ms, u64, String, bool, String)>,
    /// Read the agent's reply text, for the sample's context.
    pub replies: bool,
    context: Context,
    cwd: String,
    mcp_calls: HashSet<u64>,
    /// Ids of the calls Codex also recorded as an item or a patch result.
    items: HashSet<u64>,
    /// What a call ran or edited, and the tool of an MCP item, until the file shows whether it was recorded twice.
    pending: Vec<(Option<u64>, Ms, Pending)>,
}

enum Pending {
    Command(String),
    Edits(Vec<String>),
    McpTool(String),
}

#[derive(Deserialize)]
struct MetaLine<'a> {
    #[serde(borrow)]
    payload: MetaPayload<'a>,
}

#[derive(Deserialize)]
struct MetaPayload<'a> {
    #[serde(borrow, default)]
    id: Text<'a>,
    #[serde(borrow, default)]
    cwd: Text<'a>,
    #[serde(borrow, default)]
    originator: Text<'a>,
    #[serde(borrow, default)]
    model_provider: Text<'a>,
    #[serde(borrow, default)]
    model: Text<'a>,
    #[serde(borrow, default)]
    parent_thread_id: Text<'a>,
    #[serde(default)]
    source: Option<serde_json::Value>,
    #[serde(default)]
    subagent_history_start_ordinal: Option<u64>,
    #[serde(borrow, default)]
    git: Obj<GitInfo<'a>>,
}

#[derive(Deserialize)]
struct GitInfo<'a> {
    #[serde(borrow, default)]
    repository_url: Text<'a>,
}

#[derive(Deserialize)]
struct ContextLine<'a> {
    #[serde(borrow)]
    payload: ContextPayload<'a>,
}

#[derive(Deserialize)]
struct ContextPayload<'a> {
    #[serde(borrow, default)]
    model: Text<'a>,
    #[serde(borrow, default)]
    cwd: Text<'a>,
}

#[derive(Deserialize)]
struct TokenLine {
    payload: TokenPayload,
}

#[derive(Deserialize)]
struct TokenPayload {
    #[serde(default)]
    info: Obj<TokenInfo>,
}

#[derive(Deserialize)]
struct TokenInfo {
    #[serde(default)]
    last_token_usage: Obj<Usage>,
    #[serde(default)]
    total_token_usage: Obj<Usage>,
}

#[derive(Deserialize, Default)]
struct Usage {
    #[serde(default)]
    input_tokens: Option<u64>,
    #[serde(default)]
    cached_input_tokens: Option<u64>,
    #[serde(default)]
    cache_write_input_tokens: Option<u64>,
    #[serde(default)]
    output_tokens: Option<u64>,
    #[serde(default)]
    reasoning_output_tokens: Option<u64>,
}

impl Usage {
    fn tokens(&self) -> Tokens {
        let input = self.input_tokens.unwrap_or(0);
        let cached = self.cached_input_tokens.unwrap_or(0);
        Tokens {
            input: input.saturating_sub(cached),
            output: self.output_tokens.unwrap_or(0),
            cache_read: cached,
            cache_write: self.cache_write_input_tokens.unwrap_or(0),
            reasoning: self.reasoning_output_tokens.unwrap_or(0),
        }
    }
}

#[derive(Deserialize)]
struct ItemLine<'a> {
    #[serde(borrow)]
    payload: ItemPayload<'a>,
}

#[derive(Deserialize)]
struct ItemPayload<'a> {
    #[serde(borrow)]
    item: ItemBody<'a>,
}

#[derive(Deserialize)]
struct ItemBody<'a> {
    #[serde(rename = "type", borrow, default)]
    ty: Text<'a>,
    #[serde(borrow, default)]
    id: Text<'a>,
    #[serde(borrow, default)]
    command: List<Text<'a>>,
    #[serde(borrow, default)]
    source: Text<'a>,
    #[serde(borrow, default)]
    changes: Obj<Keys<'a>>,
    #[serde(borrow, default)]
    content: List<ContentBlock<'a>>,
    #[serde(borrow, default)]
    server: Text<'a>,
    #[serde(borrow, default)]
    tool: Text<'a>,
    #[serde(default)]
    arguments: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct ContentBlock<'a> {
    #[serde(rename = "type", borrow, default)]
    ty: Text<'a>,
    #[serde(borrow, default)]
    text: Text<'a>,
}

#[derive(Deserialize)]
struct CallLine<'a> {
    #[serde(borrow)]
    payload: CallPayload<'a>,
}

#[derive(Deserialize)]
struct CallPayload<'a> {
    #[serde(borrow, default)]
    arguments: Text<'a>,
    #[serde(borrow, default)]
    input: Text<'a>,
    #[serde(borrow, default)]
    call_id: Text<'a>,
    #[serde(borrow, default)]
    id: Text<'a>,
    #[serde(borrow, default)]
    action: Obj<LocalShellAction<'a>>,
}

#[derive(Deserialize)]
struct LocalShellAction<'a> {
    #[serde(borrow, default)]
    command: List<Text<'a>>,
}

/// The arguments of a call to one of `COMMAND_TOOLS` or `apply_patch`.
#[derive(Deserialize)]
struct CommandArgs<'a> {
    #[serde(borrow, default)]
    command: StrOrList<'a, Text<'a>>,
    #[serde(borrow, default)]
    cmd: Text<'a>,
    #[serde(borrow, default)]
    input: StrOrList<'a, Text<'a>>,
    #[serde(default)]
    session_id: Option<IgnoredAny>,
}

#[derive(Deserialize)]
struct PatchEndLine<'a> {
    #[serde(borrow)]
    payload: PatchEnd<'a>,
}

#[derive(Deserialize)]
struct PatchEnd<'a> {
    #[serde(borrow, default)]
    call_id: Text<'a>,
    #[serde(borrow, default)]
    changes: Obj<Keys<'a>>,
}

#[derive(Deserialize)]
struct MessageLine<'a> {
    #[serde(borrow)]
    payload: MessagePayload<'a>,
}

#[derive(Deserialize)]
struct MessagePayload<'a> {
    #[serde(borrow, default)]
    role: Text<'a>,
    #[serde(borrow, default)]
    content: List<MessagePart<'a>>,
}

#[derive(Deserialize)]
struct MessagePart<'a> {
    #[serde(rename = "type", borrow, default)]
    ty: Text<'a>,
    #[serde(borrow, default)]
    text: Text<'a>,
}

fn reply(text: &str, st: &mut State, sink: &mut impl Sink) {
    if text.trim().is_empty() {
        return;
    }
    st.context.push(text, true);
    sink.emit(Event::Reply { text, fresh: true });
}

#[derive(Deserialize)]
struct EventLine<'a> {
    #[serde(borrow)]
    payload: EventPayload<'a>,
}

#[derive(Deserialize)]
struct EventPayload<'a> {
    #[serde(borrow, default)]
    reason: Text<'a>,
    #[serde(borrow, default)]
    message: Text<'a>,
}

fn origin_of(source: &Option<serde_json::Value>, originator: Option<&str>) -> Option<(Origin, &'static str)> {
    let r = &crate::ruleset::get().codex;
    match source {
        Some(serde_json::Value::Object(m)) if m.contains_key("subagent") => Some((Origin::Subagent, "subagent source")),
        Some(serde_json::Value::String(s)) if r.script_sources.contains(s) => Some((Origin::Scripted, "script client")),
        _ if originator.is_some_and(|o| r.script_clients.iter().any(|c| c == o)) => Some((Origin::Scripted, "script client")),
        _ => None,
    }
}

fn spawn_parent(source: &Option<serde_json::Value>) -> Option<&str> {
    source.as_ref()?.get("subagent")?.get("thread_spawn")?.get("parent_thread_id")?.as_str()
}

fn str_of(v: Val<'_>) -> Option<&[u8]> {
    match v {
        Val::Str(s) => Some(s),
        _ => None,
    }
}

pub fn line(line: &[u8], st: &mut State, sink: &mut impl Sink) -> bool {
    let mut c = Cursor::new(line);
    if !c.open_obj() {
        return false;
    }
    let (mut ts, mut ordinal, mut ty) = (None, None, None);
    let mut at_payload = false;
    while let Some((k, v)) = c.member() {
        match (k, v) {
            (b"timestamp", Val::Str(s)) => ts = parse_ts(s),
            (b"ordinal", Val::Num(n)) => ordinal = parse_u64(n),
            (b"type", Val::Str(t)) => ty = Some(t),
            (b"payload", Val::Obj) => {
                at_payload = true;
                break;
            }
            (_, Val::Obj | Val::Arr) => break,
            _ => {}
        }
    }
    if let (Some(min), Some(o)) = (st.skip_before, ordinal) {
        if o < min {
            return true;
        }
    }
    let ts = ts.unwrap_or(st.last_ts);
    st.last_ts = ts;
    let Some(ty) = ty else { return false };
    match ty {
        b"session_meta" => meta(line, st, sink),
        b"turn_context" => {
            let Ok(l) = serde_json::from_slice::<ContextLine>(line) else { return false };
            if let Some(m) = l.payload.model.as_deref() {
                st.model = m.to_string();
                sink.emit(Event::Model { name: m });
            }
            if let Some(cwd) = l.payload.cwd.as_deref() {
                st.cwd = cwd.to_string();
                sink.emit(Event::Session { id: None, parent: None, cwd: Some(cwd), origin: None });
            }
            sink.emit(Event::Activity { ts });
            true
        }
        b"event_msg" if at_payload => {
            if !c.open_obj() {
                return false;
            }
            let Some((b"type", Val::Str(pt))) = c.member() else {
                sink.emit(Event::Activity { ts });
                return true;
            };
            match pt {
                b"token_count" => tokens(line, ts, st, sink),
                b"item_completed" => {
                    let mut wanted = false;
                    while let Some((k, v)) = c.member() {
                        if let (b"item", Val::Obj) = (k, v) {
                            if c.open_obj() {
                                if let Some((b"type", Val::Str(it))) = c.member() {
                                    wanted = matches!(it, b"CommandExecution" | b"FileChange" | b"UserMessage" | b"McpToolCall");
                                }
                            }
                            break;
                        }
                        if matches!(v, Val::Obj | Val::Arr) {
                            break;
                        }
                    }
                    if wanted {
                        item(line, ts, st, sink)
                    } else {
                        sink.emit(Event::Activity { ts });
                        true
                    }
                }
                b"patch_apply_end" => {
                    let Ok(l) = serde_json::from_slice::<PatchEndLine>(line) else { return false };
                    if let Some(id) = l.payload.call_id.as_deref() {
                        st.items.insert(hash(id.as_bytes()));
                    }
                    for p in l.payload.changes.0.iter().flat_map(|k| k.0.iter()) {
                        sink.emit(Event::FileEdit { ts, path: p });
                    }
                    sink.emit(Event::Activity { ts });
                    true
                }
                b"turn_aborted" => {
                    let Ok(e) = serde_json::from_slice::<EventLine>(line) else { return false };
                    if e.payload.reason.as_deref() == Some("interrupted") {
                        sink.emit(Event::Interruption { ts });
                    } else {
                        sink.emit(Event::Activity { ts });
                    }
                    true
                }
                b"user_message" => {
                    let Ok(e) = serde_json::from_slice::<EventLine>(line) else { return false };
                    if let Some(msg) = e.payload.message.as_deref() {
                        if let Typed::Prompt { text, quoted } = classify_user_text(&[msg], false, &crate::ruleset::get().codex) {
                            let context = if st.replies { st.context.render() } else { String::new() };
                            st.legacy.push((ts, hash(msg.as_bytes()) ^ ts as u64, text.into_owned(), quoted, context));
                        }
                    }
                    true
                }
                b"agent_message" if st.replies => {
                    let Ok(e) = serde_json::from_slice::<EventLine>(line) else { return false };
                    if let Some(msg) = e.payload.message.as_deref() {
                        reply(msg, st, sink);
                    }
                    sink.emit(Event::Activity { ts });
                    true
                }
                _ => {
                    sink.emit(Event::Activity { ts });
                    true
                }
            }
        }
        b"response_item" if at_payload => {
            if !c.open_obj() {
                return false;
            }
            let Some((b"type", Val::Str(pt))) = c.member() else {
                sink.emit(Event::Activity { ts });
                return true;
            };
            if matches!(pt, b"function_call" | b"custom_tool_call" | b"local_shell_call" | b"web_search_call") {
                let (mut name, mut ns) = (None, None);
                while let Some((k, v)) = c.member() {
                    match k {
                        b"name" => name = str_of(v),
                        b"namespace" => ns = str_of(v),
                        _ if matches!(v, Val::Obj | Val::Arr) => break,
                        _ => {}
                    }
                }
                let name = match (pt, name) {
                    (b"web_search_call", _) => Cow::Borrowed("web_search"),
                    (b"local_shell_call", _) => Cow::Borrowed("local_shell"),
                    (_, Some(n)) => String::from_utf8_lossy(n),
                    _ => Cow::Borrowed("unknown"),
                };
                let full = match ns.map(String::from_utf8_lossy) {
                    Some(ns) if ns.starts_with("mcp__") => Cow::Owned(format!("{ns}__{name}")),
                    _ => name,
                };
                sink.emit(Event::ToolCall { ts, name: &full, done: false });
                let plain = ns.is_none_or(|n| n.is_empty());
                let message = pt == b"function_call" && is_message_tool(&full);
                let mcp = pt == b"function_call" && full.starts_with("mcp__");
                let runs = match pt {
                    b"local_shell_call" => true,
                    b"function_call" => plain && (COMMAND_TOOLS.contains(&&*full) || full == "apply_patch"),
                    b"custom_tool_call" => plain && full == "apply_patch",
                    _ => false,
                };
                if let Some(p) = (message || mcp || runs).then(|| serde_json::from_slice::<CallLine>(line).ok()).flatten().map(|l| l.payload) {
                    let id = p.call_id.as_deref().or(p.id.as_deref()).map(|i| hash(i.as_bytes()));
                    if message {
                        if let Some(v) = p.arguments.as_deref().and_then(|a| serde_json::from_str::<serde_json::Value>(a).ok()) {
                            crate::claude::sent_strings(&v, ts, sink);
                        }
                    }
                    if mcp {
                        st.mcp_calls.extend(id);
                    }
                    if runs {
                        call(pt, &full, &p, id, ts, st);
                    }
                }
            } else {
                if pt == b"message" && st.replies {
                    let Ok(m) = serde_json::from_slice::<MessageLine>(line) else { return false };
                    if m.payload.role.as_deref() == Some("assistant") {
                        let text: String = m.payload.content.0.iter()
                            .filter(|p| p.ty.as_deref() == Some("output_text"))
                            .filter_map(|p| p.text.as_deref())
                            .collect();
                        reply(&text, st, sink);
                    }
                }
                sink.emit(Event::Activity { ts });
            }
            true
        }
        _ => {
            sink.emit(Event::Activity { ts });
            true
        }
    }
}

fn meta(line: &[u8], st: &mut State, sink: &mut impl Sink) -> bool {
    let Ok(m) = serde_json::from_slice::<MetaLine>(line) else { return false };
    if st.seen_meta {
        return true;
    }
    st.seen_meta = true;
    let p = m.payload;
    st.skip_before = p.subagent_history_start_ordinal;
    let origin = origin_of(&p.source, p.originator.as_deref());
    let parent = spawn_parent(&p.source).or(p.parent_thread_id.as_deref());
    if let Some(cwd) = p.cwd.as_deref() {
        st.cwd = cwd.to_string();
    }
    sink.emit(Event::Session { id: p.id.as_deref(), parent, cwd: p.cwd.as_deref(), origin });
    if let Some(o) = p.originator.as_deref() {
        sink.emit(Event::Client { name: o });
    }
    if let Some(name) = p.model_provider.as_deref() {
        sink.emit(Event::ModelProvider { name });
    }
    if let Some(name) = p.model.as_deref() {
        sink.emit(Event::Model { name });
    }
    if let Some(url) = p.git.0.as_ref().and_then(|g| g.repository_url.as_deref()) {
        sink.emit(Event::Repo { url });
    }
    true
}

fn tokens(line: &[u8], ts: Ms, st: &mut State, sink: &mut impl Sink) -> bool {
    let Ok(l) = serde_json::from_slice::<TokenLine>(line) else { return false };
    let Some(info) = l.payload.info.0 else { return true };
    let total = info.total_token_usage.0.as_ref().map(Usage::tokens);
    let last = info.last_token_usage.0.as_ref().map(Usage::tokens);
    if total.is_some() && total == st.prev_total && last == st.prev_last {
        return true;
    }
    st.prev_last = last;
    let call = match (&info.last_token_usage.0, total, st.prev_total) {
        (Some(last), _, _) => last.tokens(),
        (None, Some(t), Some(p)) => Tokens {
            input: t.input.saturating_sub(p.input),
            output: t.output.saturating_sub(p.output),
            cache_read: t.cache_read.saturating_sub(p.cache_read),
            cache_write: t.cache_write.saturating_sub(p.cache_write),
            reasoning: t.reasoning.saturating_sub(p.reasoning),
        },
        (None, Some(t), None) => t,
        (None, None, _) => return true,
    };
    if total.is_some() {
        st.prev_total = total;
    }
    if call.is_zero() {
        return true;
    }
    let model = if st.model.is_empty() { "unknown" } else { st.model.as_str() };
    sink.emit(Event::Response { ts, key: None, model, tokens: call });
    true
}

fn item(line: &[u8], ts: Ms, st: &mut State, sink: &mut impl Sink) -> bool {
    let Ok(l) = serde_json::from_slice::<ItemLine>(line) else { return false };
    let it = l.payload.item;
    match it.ty.as_deref() {
        Some("CommandExecution") => {
            st.items.extend(it.id.as_deref().map(|i| hash(i.as_bytes())));
            let argv: Vec<&str> = it.command.0.iter().filter_map(Text::as_deref).collect();
            if !argv.is_empty() && it.source.as_deref() != Some("user_shell") {
                sink.emit(Event::Shell { ts, command: &shell::argv_line(&argv) });
            }
            sink.emit(Event::Activity { ts });
        }
        Some("FileChange") => {
            st.items.extend(it.id.as_deref().map(|i| hash(i.as_bytes())));
            for p in it.changes.0.iter().flat_map(|k| k.0.iter()) {
                sink.emit(Event::FileEdit { ts, path: p });
            }
            sink.emit(Event::Activity { ts });
        }
        Some("UserMessage") => {
            st.has_items = true;
            let mut blocks: Vec<&str> = Vec::new();
            let mut has_image = false;
            for b in &it.content.0 {
                match b.ty.as_deref() {
                    Some("text") => {
                        if let Some(t) = b.text.as_deref() {
                            if crate::ruleset::get().codex.delegation_markers.iter().any(|m| t.trim_start().starts_with(m.as_str())) {
                                sink.emit(Event::Session { id: None, parent: None, cwd: None, origin: Some((Origin::Scripted, "delegation marker")) });
                            }
                            blocks.push(t);
                        }
                    }
                    Some("image") | Some("local_image") => has_image = true,
                    _ => {}
                }
            }
            match classify_user_text(&blocks, has_image, &crate::ruleset::get().codex) {
                Typed::Prompt { text, quoted } => {
                    let key = it.id.as_deref().map_or(0, |i| hash(i.as_bytes())) ^ (ts as u64).rotate_left(21);
                    sink.emit(Event::Prompt { ts, key, text: &text, quoted });
                }
                Typed::Interruption => sink.emit(Event::Interruption { ts }),
                Typed::Local | Typed::Injected => sink.emit(Event::Activity { ts }),
            }
        }
        Some("McpToolCall") => {
            let name = format!("mcp__{}__{}", it.server.as_deref().unwrap_or("unknown"), it.tool.as_deref().unwrap_or("unknown"));
            if is_message_tool(&name) {
                if let Some(args) = &it.arguments {
                    crate::claude::sent_strings(args, ts, sink);
                }
            }
            st.pending.push((it.id.as_deref().map(|i| hash(i.as_bytes())), ts, Pending::McpTool(name)));
        }
        _ => sink.emit(Event::Activity { ts }),
    }
    true
}

/// Emits what could only be settled once the whole file was read: the prompts of a legacy rollout, and each call's
/// command and edits unless an item or patch result with its id recorded them, and each MCP item's tool call unless
/// the call was recorded.
pub fn finish(st: &mut State, sink: &mut impl Sink) {
    if !st.has_items {
        for (ts, key, text, quoted, context) in st.legacy.drain(..) {
            sink.emit(Event::Reply { text: &context, fresh: true });
            sink.emit(Event::Prompt { ts, key, text: &text, quoted });
        }
    }
    for (id, ts, p) in std::mem::take(&mut st.pending) {
        let recorded = |set: &HashSet<u64>| id.is_some_and(|i| set.contains(&i));
        match p {
            Pending::Command(c) if !recorded(&st.items) => sink.emit(Event::Shell { ts, command: &c }),
            Pending::Edits(files) if !recorded(&st.items) => {
                for f in &files {
                    sink.emit(Event::FileEdit { ts, path: f });
                }
            }
            Pending::McpTool(name) if !recorded(&st.mcp_calls) => sink.emit(Event::ToolCall { ts, name: &name, done: true }),
            Pending::McpTool(_) => sink.emit(Event::Activity { ts }),
            _ => {}
        }
    }
}

/// Keeps what a call to a command tool or to `apply_patch` ran and edited: the command line, and the files of a
/// patch it carries, relative ones resolved against the session's folder.
fn call(pt: &[u8], name: &str, p: &CallPayload, id: Option<u64>, ts: Ms, st: &mut State) {
    let argv = |l: &[Text]| shell::argv_line(&l.iter().filter_map(Text::as_deref).collect::<Vec<_>>()).into_owned();
    let (command, patch) = match pt {
        b"local_shell_call" => (p.action.0.as_ref().map(|a| argv(&a.command.0)), None),
        b"custom_tool_call" => (None, p.input.as_deref().map(str::to_string)),
        _ => {
            let Some(a) = p.arguments.as_deref().and_then(|a| serde_json::from_str::<CommandArgs>(a).ok()) else { return };
            match (name, &a.command, &a.input) {
                ("apply_patch", _, StrOrList::Str(patch)) => (None, Some(patch.to_string())),
                ("shell" | "container.exec" | "shell_command", StrOrList::Str(s), _) => (Some(s.to_string()), None),
                ("shell" | "container.exec" | "shell_command", StrOrList::List(l), _) => (Some(argv(l)), None),
                ("exec_command", _, _) => (a.cmd.as_deref().map(str::to_string), None),
                ("unified_exec", _, StrOrList::List(l)) if a.session_id.is_none() => (Some(argv(l)), None),
                _ => (None, None),
            }
        }
    };
    let text = patch.as_deref().or(command.as_deref().filter(|c| c.contains("apply_patch") || c.contains("applypatch")));
    let files = text.map(|t| patch_files(t, &st.cwd)).unwrap_or_default();
    if !files.is_empty() {
        st.pending.push((id, ts, Pending::Edits(files)));
    }
    if let Some(c) = command {
        st.pending.push((id, ts, Pending::Command(c)));
    }
}

/// The files an `apply_patch` patch adds, updates or deletes (`*** Add File: PATH` and the rest), as Codex's
/// `apply_patch` resolves them: a relative path against the folder it ran in.
fn patch_files(text: &str, cwd: &str) -> Vec<String> {
    if !text.contains("*** Begin Patch") {
        return Vec::new();
    }
    text.lines()
        .filter_map(|l| {
            let l = l.trim();
            ["*** Add File: ", "*** Update File: ", "*** Delete File: "].iter().find_map(|m| l.strip_prefix(m))
        })
        .map(|p| crate::session::edit_path(p, cwd))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct Seen {
        shells: Vec<String>,
        files: Vec<String>,
        tools: Vec<String>,
    }

    impl Sink for Seen {
        fn emit(&mut self, ev: Event) {
            match ev {
                Event::Shell { command, .. } => self.shells.push(command.to_string()),
                Event::FileEdit { path, .. } => self.files.push(path.to_string()),
                Event::ToolCall { name, .. } => self.tools.push(name.to_string()),
                _ => {}
            }
        }
    }

    fn read(lines: &[String]) -> Seen {
        let (mut st, mut seen) = (State::default(), Seen::default());
        for l in lines {
            assert!(line(l.as_bytes(), &mut st, &mut seen), "{l}");
        }
        finish(&mut st, &mut seen);
        seen
    }

    /// A record as Codex writes it: `timestamp`, `type`, then `payload`, whose own `type` comes first.
    fn rec(ty: &str, payload: String) -> String {
        format!(r#"{{"timestamp":"2026-05-26T09:00:00.000Z","type":"{ty}","payload":{payload}}}"#)
    }

    fn typed(ty: &str, rest: serde_json::Value) -> String {
        let rest = rest.to_string();
        format!(r#"{{"type":"{ty}",{}"#, &rest[1..])
    }

    fn call(name: &str, id: &str, args: serde_json::Value) -> String {
        rec("response_item", typed("function_call", serde_json::json!({"name": name, "arguments": args.to_string(), "call_id": id})))
    }

    fn item(item: String) -> String {
        rec("event_msg", format!(r#"{{"type":"item_completed","item":{item}}}"#))
    }

    fn command(id: &str, script: &str, source: &str) -> String {
        item(typed("CommandExecution", serde_json::json!({"id": id, "command": ["/bin/zsh", "-lc", script], "source": source})))
    }

    /// A command recorded both as a call and as a `CommandExecution` item with the call's id counts once, whichever
    /// is written first; a call with no item counts from the call; the person's own `!` command never counts.
    #[test]
    fn a_command_counts_once() {
        let calls = [call("exec_command", "c1", serde_json::json!({"cmd": "git commit -m a"})), call("exec_command", "c2", serde_json::json!({"cmd": "npm test"}))];
        let items = [command("c1", "git commit -m a", "unified_exec_startup"), command("u1", "gh pr create", "user_shell")];
        let ordered = [calls[0].clone(), items[0].clone(), calls[1].clone(), items[1].clone()];
        let reversed = [items[0].clone(), calls[0].clone(), items[1].clone(), calls[1].clone()];
        for lines in [&ordered, &reversed] {
            let mut shells = read(lines).shells;
            shells.sort();
            assert_eq!(shells, ["git commit -m a", "npm test"]);
        }
    }

    /// A patch's files count once: from the `FileChange` item or `patch_apply_end` with the call's id when there is
    /// one, otherwise from the patch, its relative paths resolved against the session's folder as Codex resolves them.
    #[test]
    fn an_edit_counts_once() {
        let patch = "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-x\n+y\n*** Add File: ./b.ts\n+z\n*** End Patch";
        let turn = |cwd: &str| rec("turn_context", serde_json::json!({"cwd": cwd}).to_string());
        let custom = |id: &str| rec("response_item", typed("custom_tool_call", serde_json::json!({"call_id": id, "name": "apply_patch", "input": patch})));
        let seen = read(&[
            turn("/Users/test/p"),
            call("apply_patch", "p1", serde_json::json!({"input": patch})),
            custom("p2"),
            item(typed("FileChange", serde_json::json!({"id": "p2", "changes": {"/Users/test/p/src/a.ts": {"type": "update"}}}))),
            custom("p3"),
            rec("event_msg", typed("patch_apply_end", serde_json::json!({"call_id": "p3", "changes": {"/Users/test/p/c.ts": {"type": "add"}}}))),
        ]);
        assert_eq!(seen.files, ["/Users/test/p/src/a.ts", "/Users/test/p/c.ts", "/Users/test/p/src/a.ts", "/Users/test/p/b.ts"]);
        let windows = read(&[turn("C:\\Users\\test\\p"), custom("w1")]);
        assert_eq!(windows.files, ["C:\\Users\\test\\p\\src\\a.ts", "C:\\Users\\test\\p\\b.ts"]);
    }

    /// An MCP tool call recorded as a namespaced call and as an `McpToolCall` item with its id is one tool call, and
    /// an MCP tool's `exec_command` runs no shell command.
    #[test]
    fn an_mcp_call_counts_once() {
        let mcp = |name: &str, id: &str| {
            let rest = serde_json::json!({"name": name, "namespace": "mcp__github", "arguments": "{\"cmd\":\"git commit\"}", "call_id": id});
            rec("response_item", typed("function_call", rest))
        };
        let tool = |id: &str| item(typed("McpToolCall", serde_json::json!({"id": id, "server": "github", "tool": "create_pull_request"})));
        let seen = read(&[tool("m1"), mcp("create_pull_request", "m1"), tool("m2"), mcp("exec_command", "m3")]);
        assert_eq!(seen.tools, ["mcp__github__create_pull_request", "mcp__github__exec_command", "mcp__github__create_pull_request"]);
        assert!(seen.shells.is_empty());
    }
}
