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
use std::collections::{HashMap, HashSet};

/// Tool calls that run a shell command: `shell` and its old name `container.exec` take `command` as a list of
/// arguments, `shell_command` as a script, `exec_command` takes `cmd`, and the first `unified_exec` took `input`.
const COMMAND_TOOLS: &[&str] = &["shell", "container.exec", "shell_command", "exec_command", "unified_exec"];
const LEGACY_MODERN_SLACK: Ms = 5_000;
const IMAGE_ONLY_PROMPT_DIGEST: u64 = 2;

fn prompt_digest(text: &str, has_image: bool) -> u64 {
    let d = crate::rules::digest(text);
    if d == 0 && has_image { IMAGE_ONLY_PROMPT_DIGEST } else { d }
}

struct LegacyPrompt {
    ts: Ms,
    key: u64,
    digest: u64,
    epoch: u32,
    text: String,
    quoted: bool,
    context: String,
}

#[derive(Default)]
pub struct State {
    last_ts: Ms,
    model: String,
    prev_total: Option<Tokens>,
    prev_last: Option<Tokens>,
    skip_before: Option<u64>,
    seen_meta: bool,
    modern_prompts: Vec<(Ms, u64, u32)>,
    legacy: Vec<LegacyPrompt>,
    reply_epoch: u32,
    turn_id: String,
    /// Read the agent's reply text, for the sample's context.
    pub replies: bool,
    context: Context,
    cwd: String,
    polled_rate_limits: bool,
    mcp_calls: HashSet<u64>,
    open_tools: HashSet<u64>,
    command_items: HashSet<u64>,
    ce_cmds: HashMap<u64, u32>,
    edit_items: HashSet<u64>,
    pr_items: HashSet<u64>,
    command_calls: HashSet<u64>,
    patch_calls: HashSet<u64>,
    failed: HashSet<u64>,
    never_ran: HashSet<u64>,
    /// What a call ran or edited, and the tool of an MCP item, until the file shows whether it was recorded twice.
    pending: Vec<(Option<u64>, Ms, Pending)>,
}

enum Pending {
    Command(String),
    ExecCommand(String),
    Edits(Vec<String>),
    PullRequest,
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
    turn_id: Text<'a>,
    #[serde(borrow, default)]
    model: Text<'a>,
    #[serde(borrow, default)]
    cwd: Text<'a>,
    #[serde(borrow, default)]
    sandbox_policy: Obj<SandboxPolicy<'a>>,
}

#[derive(Deserialize)]
struct SandboxPolicy<'a> {
    #[serde(borrow, default, rename = "type")]
    ty: Text<'a>,
}

#[derive(Deserialize)]
struct TokenLine {
    payload: TokenPayload,
}

#[derive(Deserialize)]
struct TokenPayload {
    #[serde(default)]
    info: Obj<TokenInfo>,
    #[serde(default)]
    rate_limits: Option<IgnoredAny>,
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
    status: Text<'a>,
    #[serde(borrow, default)]
    cwd: Text<'a>,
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
    #[serde(borrow, default)]
    working_directory: Text<'a>,
    #[serde(borrow, default)]
    workdir: Text<'a>,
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
    #[serde(borrow, default)]
    workdir: Text<'a>,
    #[serde(borrow, default)]
    working_directory: Text<'a>,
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
    #[serde(default)]
    success: Option<bool>,
    #[serde(borrow, default)]
    changes: Obj<Keys<'a>>,
}

#[derive(Deserialize)]
struct OutputLine<'a> {
    #[serde(borrow)]
    payload: OutputPayload<'a>,
}

#[derive(Deserialize)]
struct OutputPayload<'a> {
    #[serde(borrow, default)]
    call_id: Text<'a>,
    #[serde(borrow, default)]
    id: Text<'a>,
    #[serde(default)]
    output: Option<serde_json::Value>,
    #[serde(default, alias = "isError")]
    is_error: Option<bool>,
    #[serde(default)]
    success: Option<bool>,
    #[serde(borrow, default)]
    status: Text<'a>,
}

impl OutputPayload<'_> {
    fn failed(&self) -> bool {
        self.is_error == Some(true)
            || self.success == Some(false)
            || matches!(self.status.as_deref(), Some("failed" | "declined" | "error"))
    }
}

fn output_failed(v: &serde_json::Value) -> bool {
    use serde_json::Value;
    match v {
        Value::String(text) => match serde_json::from_str::<Value>(text) {
            Ok(inner @ Value::Object(_)) => output_failed(&inner),
            _ => {
                const ERRORS: [&str; 6] = [
                    "apply_patch verification failed", "Failed to find expected lines",
                    "Failed to read file", "Failed to write file", "Failed to delete file", "Invalid patch",
                ];
                text.lines().find_map(|l| l.trim().strip_prefix("Exit code:")).and_then(|n| n.trim().parse::<i64>().ok()).is_some_and(|n| n != 0)
                    || ERRORS.iter().any(|e| text.contains(e))
                    || crate::rules::never_ran(text)
            }
        },
        Value::Object(o) => {
            let nz = |v: Option<&Value>| v.and_then(Value::as_i64).is_some_and(|n| n != 0);
            o.get("is_error") == Some(&Value::Bool(true)) || o.get("isError") == Some(&Value::Bool(true))
                || o.get("success") == Some(&Value::Bool(false))
                || matches!(o.get("status").and_then(Value::as_str), Some("failed" | "declined" | "error"))
                || nz(o.get("exit_code")) || nz(o.get("metadata").and_then(|m| m.get("exit_code")))
                || ["output", "content"].iter().filter_map(|k| o.get(*k)).any(output_failed)
        }
        Value::Array(items) => items.iter().any(|i| i.get("text").is_some_and(output_failed)),
        _ => false,
    }
}

fn output_never_ran(v: &serde_json::Value) -> bool {
    use serde_json::Value;
    match v {
        Value::String(text) => match serde_json::from_str::<Value>(text) {
            Ok(inner @ Value::Object(_)) => output_never_ran(&inner),
            _ => crate::rules::never_ran(text),
        },
        Value::Object(o) => {
            let exit = o.get("exit_code").or_else(|| o.get("metadata").and_then(|m| m.get("exit_code")));
            exit.is_none() && ["output", "content"].iter().filter_map(|k| o.get(*k)).any(output_never_ran)
        }
        Value::Array(items) => items.iter().any(|i| i.get("text").is_some_and(output_never_ran)),
        _ => false,
    }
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
    st.reply_epoch = st.reply_epoch.saturating_add(1);
    if st.replies {
        st.context.push(text, true);
        sink.emit(Event::Reply { text, fresh: true });
    }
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
    #[serde(default)]
    images: List<IgnoredAny>,
    #[serde(default)]
    local_images: List<IgnoredAny>,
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
            if let Some(tid) = l.payload.turn_id.as_deref().filter(|t| !t.is_empty()) {
                if st.turn_id != tid {
                    st.turn_id = tid.to_string();
                    st.reply_epoch = st.reply_epoch.saturating_add(1);
                }
            }
            if let Some(m) = l.payload.model.as_deref() {
                st.model = m.to_string();
                sink.emit(Event::Model { name: m });
            }
            if let Some(cwd) = l.payload.cwd.as_deref() {
                st.cwd = cwd.to_string();
                sink.emit(Event::Session { id: None, parent: None, cwd: Some(cwd), origin: None });
            }
            if st.cwd == "/"
                && l.payload
                    .sandbox_policy
                    .0
                    .as_ref()
                    .and_then(|s| s.ty.as_deref())
                    == Some("read-only")
            {
                sink.emit(Event::CodexProbe);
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
                        st.edit_items.insert(hash(id.as_bytes()));
                    }
                    if l.payload.success != Some(false) {
                        for p in l.payload.changes.0.iter().flat_map(|k| k.0.iter()) {
                            sink.emit(Event::FileEdit { ts, path: p });
                        }
                    }
                    sink.emit(Event::Activity { ts });
                    true
                }
                b"task_started" | b"turn_started" => {
                    st.open_tools.clear();
                    st.reply_epoch = st.reply_epoch.saturating_add(1);
                    sink.emit(Event::TurnStart { ts });
                    true
                }
                b"task_complete" | b"turn_completed" | b"turn_complete" => {
                    st.reply_epoch = st.reply_epoch.saturating_add(1);
                    if st.open_tools.is_empty() {
                        sink.emit(Event::TurnEnd { ts });
                    }
                    true
                }
                b"turn_aborted" => {
                    st.open_tools.clear();
                    st.reply_epoch = st.reply_epoch.saturating_add(1);
                    if st.polled_rate_limits {
                        sink.emit(Event::CodexProbe);
                    }
                    let Ok(e) = serde_json::from_slice::<EventLine>(line) else { return false };
                    if e.payload.reason.as_deref() == Some("interrupted") {
                        sink.emit(Event::Interruption { ts });
                    } else {
                        sink.emit(Event::TurnEnd { ts });
                    }
                    true
                }
                b"user_message" => {
                    let Ok(e) = serde_json::from_slice::<EventLine>(line) else { return false };
                    let msg = e.payload.message.as_deref().unwrap_or("");
                    let has_image = !e.payload.images.0.is_empty() || !e.payload.local_images.0.is_empty();
                    if !msg.is_empty() || has_image {
                        let rules = &crate::ruleset::get().codex;
                        if !has_image && (crate::rules::is_codex_probe_fragment(msg) || msg.trim().eq_ignore_ascii_case("/status")) {
                            sink.emit(Event::CodexProbe);
                        } else if !has_image && crate::rules::is_codex_local_command(msg, rules) {
                            sink.emit(Event::Local);
                        } else if let Typed::Prompt { text, quoted } = classify_user_text(&[msg], has_image, rules) {
                            let context = if st.replies { st.context.render() } else { String::new() };
                            let digest = prompt_digest(&text, has_image);
                            st.legacy.push(LegacyPrompt {
                                ts,
                                key: hash(msg.as_bytes()) ^ ts as u64,
                                digest,
                                epoch: st.reply_epoch,
                                text: text.into_owned(),
                                quoted,
                                context,
                            });
                        }
                    }
                    true
                }
                b"agent_message" => {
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
                let (mut name, mut ns, mut id) = (None, None, None);
                while let Some((k, v)) = c.member() {
                    match k {
                        b"name" => name = str_of(v),
                        b"namespace" => ns = str_of(v),
                        b"call_id" | b"id" => id = str_of(v),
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
                if pt != b"web_search_call" {
                    st.open_tools.extend(id.map(hash));
                }
                let plain = ns.is_none_or(|n| n.is_empty());
                let message = pt == b"function_call" && is_message_tool(&full);
                let mcp = pt == b"function_call" && full.starts_with("mcp__");
                let pr_tool = pt == b"function_call" && crate::rules::is_pr_tool(&full);
                let runs = match pt {
                    b"local_shell_call" => true,
                    b"function_call" => plain && (COMMAND_TOOLS.contains(&&*full) || full == "apply_patch"),
                    b"custom_tool_call" => plain && matches!(&*full, "apply_patch" | "exec"),
                    _ => false,
                };
                if let Some(p) = (message || mcp || pr_tool || runs || (id.is_none() && pt != b"web_search_call")).then(|| serde_json::from_slice::<CallLine>(line).ok()).flatten().map(|l| l.payload) {
                    let id = p.call_id.as_deref().or(p.id.as_deref()).map(|i| hash(i.as_bytes()));
                    if pt != b"web_search_call" {
                        st.open_tools.extend(id);
                    }
                    if message {
                        if let Some(v) = p.arguments.as_deref().and_then(|a| serde_json::from_str::<serde_json::Value>(a).ok()) {
                            crate::claude::sent_strings(&v, ts, sink);
                        }
                    }
                    if mcp {
                        st.mcp_calls.extend(id);
                    }
                    if pr_tool {
                        st.patch_calls.extend(id);
                        st.pending.push((id, ts, Pending::PullRequest));
                    }
                    if runs {
                        call(pt, &full, &p, id, ts, st);
                    }
                }
            } else {
                if matches!(pt, b"function_call_output" | b"custom_tool_call_output" | b"local_shell_call_output") {
                    if let Ok(o) = serde_json::from_slice::<OutputLine>(line) {
                        if let Some(id) = o.payload.call_id.as_deref().or(o.payload.id.as_deref()).map(|i| hash(i.as_bytes())) {
                            st.open_tools.remove(&id);
                            if st.patch_calls.remove(&id)
                                && (o.payload.failed() || o.payload.output.as_ref().is_some_and(output_failed))
                            {
                                st.failed.insert(id);
                            }
                            if st.command_calls.remove(&id)
                                && (o.payload.status.as_deref() == Some("declined")
                                    || o.payload.output.as_ref().is_some_and(output_never_ran))
                            {
                                st.never_ran.insert(id);
                            }
                        }
                    }
                }
                if pt == b"message" {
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
    let Some(info) = l.payload.info.0 else {
        if l.payload.rate_limits.is_some() {
            st.polled_rate_limits = true;
        }
        return true;
    };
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
            let id = it.id.as_deref().map(|i| hash(i.as_bytes()));
            st.command_items.extend(id);
            let user_shell = it.source.as_deref() == Some("user_shell");
            let declined = it.status.as_deref() == Some("declined");
            let argv: Vec<&str> = it.command.0.iter().filter_map(Text::as_deref).collect();
            if !user_shell && !argv.is_empty() && id.is_none_or(|i| !st.command_calls.contains(&i)) {
                let cmd = shell::argv_line(&argv);
                *st.ce_cmds.entry(hash(cmd.trim().as_bytes())).or_insert(0) += 1;
            }
            if user_shell || declined {
                st.never_ran.extend(id);
            } else {
                if it.status.as_deref() == Some("failed") {
                    st.failed.extend(id);
                }
                if !argv.is_empty() {
                    let cmd = shell::argv_line(&argv);
                    sink.emit(Event::Shell { ts, command: &cmd });
                    if (cmd.contains("apply_patch") || cmd.contains("applypatch")) && it.status.as_deref() != Some("failed") {
                        let cleaned = it.cwd.as_deref().map(clean_cwd);
                        let dir = effective_cwd(cleaned.as_deref(), &st.cwd);
                        let files = patch_files(&cmd, &dir);
                        if !files.is_empty() {
                            if let Some(i) = id { st.patch_calls.remove(&i); }
                            st.pending.push((id, ts, Pending::Edits(files)));
                        }
                    }
                }
            }
            sink.emit(Event::Activity { ts });
        }
        Some("FileChange") => {
            st.edit_items.extend(it.id.as_deref().map(|i| hash(i.as_bytes())));
            if !matches!(it.status.as_deref(), Some("failed" | "declined")) {
                for p in it.changes.0.iter().flat_map(|k| k.0.iter()) {
                    sink.emit(Event::FileEdit { ts, path: p });
                }
            }
            sink.emit(Event::Activity { ts });
        }
        Some("UserMessage") => {
            let mut blocks: Vec<&str> = Vec::new();
            let mut has_image = false;
            for b in &it.content.0 {
                match b.ty.as_deref() {
                    Some("text") => {
                        if let Some(t) = b.text.as_deref() {
                            blocks.push(t);
                        }
                    }
                    Some("image") | Some("local_image") => has_image = true,
                    _ => {}
                }
            }
            let rules = &crate::ruleset::get().codex;
            match classify_user_text(&blocks, has_image, rules) {
                Typed::Prompt { text, .. } if !has_image && (crate::rules::is_codex_probe_fragment(&text) || text.trim().eq_ignore_ascii_case("/status")) => {
                    sink.emit(Event::CodexProbe);
                }
                Typed::Prompt { text, .. } if !has_image && crate::rules::is_codex_local_command(&text, rules) => {
                    sink.emit(Event::Local);
                }
                Typed::Prompt { text, quoted } => {
                    let digest = prompt_digest(&text, has_image);
                    st.modern_prompts.push((ts, digest, st.reply_epoch));
                    let key = it.id.as_deref().map_or(0, |i| hash(i.as_bytes())) ^ (ts as u64).rotate_left(21);
                    sink.emit(Event::Prompt { ts, key, text: &text, quoted });
                }
                Typed::Interruption => sink.emit(Event::Interruption { ts }),
                Typed::Local | Typed::Injected => sink.emit(Event::Activity { ts }),
            }
        }
        Some("McpToolCall") => {
            let name = format!("mcp__{}__{}", it.server.as_deref().unwrap_or("unknown"), it.tool.as_deref().unwrap_or("unknown"));
            let id = it.id.as_deref().map(|i| hash(i.as_bytes()));
            if is_message_tool(&name) {
                if let Some(args) = &it.arguments {
                    crate::claude::sent_strings(args, ts, sink);
                }
            }
            if crate::rules::is_pr_tool(&name) {
                st.pr_items.extend(id);
                if it.status.as_deref() == Some("completed") {
                    sink.emit(Event::PullRequest { ts });
                }
            }
            st.pending.push((id, ts, Pending::McpTool(name)));
        }
        _ => sink.emit(Event::Activity { ts }),
    }
    true
}

/// Emits what could only be settled once the whole file was read: the prompts of a legacy rollout, and each call's
/// command and edits unless an item or patch result with its id recorded them, and each MCP item's tool call unless
/// the call was recorded.
pub fn finish(st: &mut State, sink: &mut impl Sink) {
    if !st.legacy.is_empty() {
        let mut legacy_matched = vec![false; st.legacy.len()];
        if !st.modern_prompts.is_empty() {
            let mut pairs: Vec<(Ms, usize, usize)> = Vec::new();
            for (m_idx, &(m_ts, m_digest, m_epoch)) in st.modern_prompts.iter().enumerate() {
                if m_digest == 0 {
                    continue;
                }
                for (l_idx, entry) in st.legacy.iter().enumerate() {
                    let diff = (entry.ts - m_ts).abs();
                    if entry.digest == m_digest && entry.epoch == m_epoch && diff <= LEGACY_MODERN_SLACK {
                        pairs.push((diff, m_idx, l_idx));
                    }
                }
            }
            pairs.sort_unstable();
            let mut modern_used = vec![false; st.modern_prompts.len()];
            for (_, m_idx, l_idx) in pairs {
                if !modern_used[m_idx] && !legacy_matched[l_idx] {
                    modern_used[m_idx] = true;
                    legacy_matched[l_idx] = true;
                }
            }
        }
        for (i, entry) in st.legacy.drain(..).enumerate() {
            if legacy_matched[i] {
                continue;
            }
            if st.replies {
                sink.emit(Event::Reply { text: &entry.context, fresh: true });
            }
            sink.emit(Event::Prompt { ts: entry.ts, key: entry.key, text: &entry.text, quoted: entry.quoted });
        }
    }
    for (id, ts, p) in std::mem::take(&mut st.pending) {
        let has = |set: &HashSet<u64>| id.is_some_and(|i| set.contains(&i));
        match p {
            Pending::Command(c)
                if !has(&st.never_ran) && !has(&st.command_items) && id.is_some_and(|i| !st.command_calls.contains(&i)) =>
            {
                sink.emit(Event::Shell { ts, command: &c });
            }
            Pending::ExecCommand(c)
                if !has(&st.never_ran) && !has(&st.command_items) && id.is_some_and(|i| !st.command_calls.contains(&i)) =>
            {
                let key = hash(c.trim().as_bytes());
                if let Some(n) = st.ce_cmds.get_mut(&key).filter(|n| **n > 0) {
                    *n -= 1;
                } else {
                    sink.emit(Event::Shell { ts, command: &c });
                }
            }
            Pending::Edits(files)
                if !has(&st.edit_items)
                    && !has(&st.failed)
                    && !has(&st.never_ran)
                    && (has(&st.command_items) || id.is_some_and(|i| !st.patch_calls.contains(&i))) =>
            {
                st.edit_items.extend(id);
                for f in &files {
                    sink.emit(Event::FileEdit { ts, path: f });
                }
            }
            Pending::PullRequest
                if !has(&st.pr_items)
                    && !has(&st.failed)
                    && !has(&st.never_ran)
                    && id.is_some_and(|i| !st.patch_calls.contains(&i)) =>
            {
                st.pr_items.extend(id);
                sink.emit(Event::PullRequest { ts });
            }
            Pending::McpTool(name) if !has(&st.mcp_calls) => sink.emit(Event::ToolCall { ts, name: &name, done: true }),
            Pending::McpTool(_) => sink.emit(Event::Activity { ts }),
            _ => {}
        }
    }
}

fn clean_cwd(raw: &str) -> Cow<'_, str> {
    let raw = raw.trim();
    let Some(rest) = raw.get(..7).filter(|p| p.eq_ignore_ascii_case("file://")).map(|_| &raw[7..]) else {
        return Cow::Borrowed(raw);
    };
    let rest = rest
        .get(..10)
        .filter(|p| p.eq_ignore_ascii_case("localhost/"))
        .map_or(rest, |_| &rest[9..]);
    let bytes = rest.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    let hex = |b: u8| match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    };
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    let decoded = String::from_utf8(out).map(Cow::Owned).unwrap_or(Cow::Borrowed(rest));
    if let Some(after) = decoded.strip_prefix('/') {
        let b = after.as_bytes();
        if b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' {
            return Cow::Owned(after.to_string());
        }
    }
    decoded
}

fn effective_cwd<'a>(wd: Option<&str>, base: &'a str) -> Cow<'a, str> {
    match wd.map(str::trim).filter(|w| !w.is_empty() && *w != ".") {
        Some(w) => Cow::Owned(crate::session::edit_path(w, base)),
        None => Cow::Borrowed(base),
    }
}

/// Keeps what a call to a command tool or to `apply_patch` ran and edited: the command line, and the files of a
/// patch it carries, relative ones resolved against the call's working directory or the session's folder.
fn call(pt: &[u8], name: &str, p: &CallPayload, id: Option<u64>, ts: Ms, st: &mut State) {
    if pt == b"custom_tool_call" && name == "exec" {
        let Some(code) = p.input.as_deref() else { return };
        let cmds = exec_commands(code);
        if !cmds.is_empty() {
            st.command_calls.extend(id);
            for c in cmds {
                st.pending.push((id, ts, Pending::ExecCommand(c)));
            }
        }
        return;
    }
    let argv = |l: &[Text]| shell::argv_line(&l.iter().filter_map(Text::as_deref).collect::<Vec<_>>()).into_owned();
    let (command, patch, dir) = match pt {
        b"local_shell_call" => {
            let raw = p.action.0.as_ref().and_then(|a| a.working_directory.as_deref().or(a.workdir.as_deref()));
            let cleaned = raw.map(clean_cwd);
            let dir = effective_cwd(cleaned.as_deref(), &st.cwd);
            (p.action.0.as_ref().map(|a| argv(&a.command.0)), None, dir)
        }
        b"custom_tool_call" => (None, p.input.as_deref().map(str::to_string), Cow::Borrowed(st.cwd.as_str())),
        _ => {
            let Some(a) = p.arguments.as_deref().and_then(|a| serde_json::from_str::<CommandArgs>(a).ok()) else { return };
            let raw = a.workdir.as_deref().or(a.working_directory.as_deref());
            let cleaned = raw.map(clean_cwd);
            let dir = effective_cwd(cleaned.as_deref(), &st.cwd);
            let (command, patch) = match (name, &a.command, &a.input) {
                ("apply_patch", _, StrOrList::Str(patch)) => (None, Some(patch.to_string())),
                ("shell" | "container.exec" | "shell_command", StrOrList::Str(s), _) => (Some(s.to_string()), None),
                ("shell" | "container.exec" | "shell_command", StrOrList::List(l), _) => (Some(argv(l)), None),
                ("exec_command", _, _) => (a.cmd.as_deref().map(str::to_string), None),
                ("unified_exec", _, StrOrList::List(l)) if a.session_id.is_none() => (Some(argv(l)), None),
                _ => (None, None),
            };
            (command, patch, dir)
        }
    };
    let text = patch.as_deref().or(command.as_deref().filter(|c| c.contains("apply_patch") || c.contains("applypatch")));
    let files = text.map(|t| patch_files(t, &dir)).unwrap_or_default();
    if !files.is_empty() {
        st.patch_calls.extend(id);
        st.pending.push((id, ts, Pending::Edits(files)));
    }
    if let Some(c) = command {
        st.command_calls.extend(id);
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

fn skip_js_ws(b: &[u8], i: &mut usize) {
    while *i < b.len() {
        if b[*i].is_ascii_whitespace() {
            *i += 1;
        } else if b.get(*i..*i + 2) == Some(b"//") {
            *i += 2;
            while *i < b.len() && b[*i] != b'\n' { *i += 1; }
        } else if b.get(*i..*i + 2) == Some(b"/*") {
            *i += 2;
            while *i + 1 < b.len() && &b[*i..*i + 2] != b"*/" { *i += 1; }
            *i = (*i + 2).min(b.len());
        } else {
            break;
        }
    }
}

fn read_js_string(code: &str, i: &mut usize) -> String {
    let b = code.as_bytes();
    let quote = b[*i];
    *i += 1;
    let mut out = String::new();
    let mut seg = *i;
    while *i < b.len() {
        let c = b[*i];
        if c == quote || (c == b'\n' && quote != b'`') {
            out.push_str(&code[seg..*i]);
            if c == quote { *i += 1; }
            return out;
        }
        if c == b'\\' {
            out.push_str(&code[seg..*i]);
            *i += 1;
            if *i >= b.len() { return out; }
            let esc = b[*i];
            match esc {
                b'n' => { out.push('\n'); *i += 1; }
                b'r' => { out.push('\r'); *i += 1; }
                b't' => { out.push('\t'); *i += 1; }
                b'\n' => { *i += 1; }
                b'\r' => { *i += 1 + usize::from(b.get(*i + 1) == Some(&b'\n')); }
                b'x' => {
                    *i += 1;
                    if let Some(v) = code.get(*i..*i + 2).and_then(|h| u8::from_str_radix(h, 16).ok()) {
                        out.push(v as char);
                        *i += 2;
                    }
                }
                b'u' => {
                    *i += 1;
                    let decoded = if b.get(*i) == Some(&b'{') {
                        code[*i + 1..].find('}').and_then(|e| {
                            let ch = u32::from_str_radix(&code[*i + 1..*i + 1 + e], 16).ok().and_then(char::from_u32)?;
                            Some((ch, e + 2))
                        })
                    } else {
                        code.get(*i..*i + 4).and_then(|h| u32::from_str_radix(h, 16).ok().and_then(char::from_u32)).map(|ch| (ch, 4))
                    };
                    if let Some((ch, adv)) = decoded {
                        out.push(ch);
                        *i += adv;
                    }
                }
                _ => {
                    seg = *i;
                    *i += 1;
                    continue;
                }
            }
            seg = *i;
            continue;
        }
        if quote == b'`' && b.get(*i..*i + 2) == Some(b"${") {
            out.push_str(&code[seg..*i]);
            *i += 2;
            let mut depth = 1usize;
            while *i < b.len() && depth > 0 {
                skip_js_ws(b, i);
                match b.get(*i) {
                    None => break,
                    Some(b'"' | b'\'' | b'`') => { let _ = read_js_string(code, i); }
                    Some(b'{') => { depth += 1; *i += 1; }
                    Some(b'}') => { depth -= 1; *i += 1; }
                    Some(_) => *i += 1,
                }
            }
            if !out.ends_with(char::is_whitespace) { out.push(' '); }
            seg = *i;
            continue;
        }
        *i += 1;
    }
    out.push_str(&code[seg..*i]);
    out
}

fn parse_exec_cmd_obj(code: &str, i: &mut usize) -> Option<String> {
    let b = code.as_bytes();
    *i += 1;
    let mut found = None;
    while *i < b.len() {
        skip_js_ws(b, i);
        if b.get(*i).is_none_or(|&c| c == b'}') {
            *i = (*i + 1).min(b.len());
            break;
        }
        let is_cmd = match b[*i] {
            b'"' | b'\'' => read_js_string(code, i) == "cmd",
            c if c.is_ascii_alphabetic() || matches!(c, b'_' | b'$') => {
                let s = *i;
                while *i < b.len() && (b[*i].is_ascii_alphanumeric() || matches!(b[*i], b'_' | b'$')) { *i += 1; }
                &code[s..*i] == "cmd"
            }
            _ => false,
        };
        skip_js_ws(b, i);
        if is_cmd && b.get(*i) == Some(&b':') {
            *i += 1;
            skip_js_ws(b, i);
            if matches!(b.get(*i), Some(b'"' | b'\'' | b'`')) {
                let mut cmd = read_js_string(code, i);
                loop {
                    let saved = *i;
                    skip_js_ws(b, i);
                    if b.get(*i) == Some(&b'+') {
                        *i += 1;
                        skip_js_ws(b, i);
                        if matches!(b.get(*i), Some(b'"' | b'\'' | b'`')) {
                            cmd.push_str(&read_js_string(code, i));
                            continue;
                        }
                    }
                    *i = saved;
                    break;
                }
                found = Some(cmd);
            }
        }
        let mut depth = 0usize;
        while *i < b.len() {
            skip_js_ws(b, i);
            match b.get(*i) {
                None => break,
                Some(b'"' | b'\'' | b'`') => { let _ = read_js_string(code, i); }
                Some(b'{' | b'(' | b'[') => { depth += 1; *i += 1; }
                Some(b')' | b']') => { depth = depth.saturating_sub(1); *i += 1; }
                Some(b'}') if depth == 0 => { *i += 1; return found; }
                Some(b'}') => { depth -= 1; *i += 1; }
                Some(b',') if depth == 0 => { *i += 1; break; }
                Some(_) => *i += 1,
            }
        }
    }
    found
}

/// Extracts `cmd` string literals from `exec_command({ cmd: ... })` calls in Codex code-mode `exec` JS.
fn exec_commands(code: &str) -> Vec<String> {
    if !code.contains("exec_command") {
        return Vec::new();
    }
    let b = code.as_bytes();
    let (mut i, mut out) = (0, Vec::new());
    while i < b.len() {
        skip_js_ws(b, &mut i);
        match b.get(i) {
            None => break,
            Some(b'"' | b'\'' | b'`') => { let _ = read_js_string(code, &mut i); }
            Some(&c) if c.is_ascii_alphabetic() || matches!(c, b'_' | b'$') => {
                let s = i;
                while i < b.len() && (b[i].is_ascii_alphanumeric() || matches!(b[i], b'_' | b'$')) { i += 1; }
                if &code[s..i] == "exec_command" {
                    skip_js_ws(b, &mut i);
                    if b.get(i) == Some(&b'(') {
                        i += 1;
                        skip_js_ws(b, &mut i);
                        if b.get(i) == Some(&b'{') {
                            if let Some(cmd) = parse_exec_cmd_obj(code, &mut i) {
                                out.push(cmd);
                            }
                        }
                    }
                }
            }
            Some(_) => i += 1,
        }
    }
    out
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

    fn output(ty: &str, id: &str, out: &str) -> String {
        rec("response_item", typed(ty, serde_json::json!({"call_id": id, "output": out})))
    }

    /// A command recorded both as a call and as a `CommandExecution` item with the call's id counts once, whichever
    /// is written first; a call with an output counts from the call; the person's own `!` command never counts.
    #[test]
    fn a_command_counts_once() {
        let calls = [call("exec_command", "c1", serde_json::json!({"cmd": "git commit -m a"})), call("exec_command", "c2", serde_json::json!({"cmd": "npm test"}))];
        let out_c2 = output("function_call_output", "c2", "ok");
        let items = [command("c1", "git commit -m a", "unified_exec_startup"), command("u1", "gh pr create", "user_shell")];
        let ordered = [calls[0].clone(), items[0].clone(), calls[1].clone(), out_c2.clone(), items[1].clone()];
        let reversed = [items[0].clone(), calls[0].clone(), items[1].clone(), calls[1].clone(), out_c2];
        for lines in [&ordered, &reversed] {
            let mut shells = read(lines).shells;
            shells.sort();
            assert_eq!(shells, ["git commit -m a", "npm test"]);
        }
    }

    /// A patch's files count once: from the `FileChange` item or `patch_apply_end` with the call's id when there is
    /// one, otherwise from the confirmed patch output, its relative paths resolved against the session's folder.
    #[test]
    fn an_edit_counts_once() {
        let patch = "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-x\n+y\n*** Add File: ./b.ts\n+z\n*** End Patch";
        let turn = |cwd: &str| rec("turn_context", serde_json::json!({"cwd": cwd}).to_string());
        let custom = |id: &str| rec("response_item", typed("custom_tool_call", serde_json::json!({"call_id": id, "name": "apply_patch", "input": patch})));
        let seen = read(&[
            turn("/Users/test/p"),
            call("apply_patch", "p1", serde_json::json!({"input": patch})),
            output("function_call_output", "p1", "Success. Updated the following files:\nM src/a.ts\nA b.ts"),
            custom("p2"),
            item(typed("FileChange", serde_json::json!({"id": "p2", "changes": {"/Users/test/p/src/a.ts": {"type": "update"}}}))),
            custom("p3"),
            rec("event_msg", typed("patch_apply_end", serde_json::json!({"call_id": "p3", "changes": {"/Users/test/p/c.ts": {"type": "add"}}}))),
        ]);
        assert_eq!(seen.files, ["/Users/test/p/src/a.ts", "/Users/test/p/c.ts", "/Users/test/p/src/a.ts", "/Users/test/p/b.ts"]);
        let windows = read(&[turn("C:\\Users\\test\\p"), custom("w1"), output("custom_tool_call_output", "w1", "Done!")]);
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

    #[test]
    fn ordinary_codex_prompts_survive_while_zero_response_probes_drop() {
        use crate::event::SourceId;
        use crate::session::SessionAcc;
        // CLI rollout with status, auth, show status, /review retains all 4.
        let mut st = State::default();
        let mut acc = SessionAcc::new(SourceId::Codex, "cli-real".into(), 0, i64::MAX);
        for line in [
            br#"{"timestamp":"2026-05-10T10:00:00.000Z","type":"event_msg","payload":{"type":"user_message","message":"status"}}"#.as_slice(),
            br#"{"timestamp":"2026-05-10T10:00:05.000Z","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":10,"output_tokens":5}}}}"#.as_slice(),
            br#"{"timestamp":"2026-05-10T10:01:00.000Z","type":"event_msg","payload":{"type":"user_message","message":"auth"}}"#.as_slice(),
            br#"{"timestamp":"2026-05-10T10:02:00.000Z","type":"event_msg","payload":{"type":"user_message","message":"show status of the server"}}"#.as_slice(),
            br#"{"timestamp":"2026-05-10T10:03:00.000Z","type":"event_msg","payload":{"type":"user_message","message":"/review review the current changes"}}"#.as_slice(),
        ] {
            assert!(super::line(line, &mut st, &mut acc));
        }
        finish(&mut st, &mut acc);
        let s = acc.finish(0).expect("real rollout must be retained");
        assert_eq!(s.msgs.len(), 4, "all 4 ordinary Codex prompts must be kept");

        // Zero-response probe-only rollout drops cleanly and exports excluded_id.
        let mut pst = State::default();
        let mut pacc = SessionAcc::new(SourceId::Codex, "probe-only".into(), 0, i64::MAX);
        for line in [
            br#"{"timestamp":"2026-05-10T04:57:00.000Z","type":"event_msg","payload":{"type":"user_message","message":"auth"}}"#.as_slice(),
            br#"{"timestamp":"2026-05-10T04:57:01.000Z","type":"event_msg","payload":{"type":"user_message","message":"atus"}}"#.as_slice(),
        ] {
            assert!(super::line(line, &mut pst, &mut pacc));
        }
        finish(&mut pst, &mut pacc);
        assert_eq!(pacc.excluded_id(), Some("probe-only"));
        assert!(pacc.finish(0).is_none());

        // standalone response-less "status" or "auth" without probe evidence
        // must NOT be dropped, nor a "status" session that ran work (task_complete).
        for (sid, lines) in [
            (
                "solo-status",
                vec![br#"{"timestamp":"2026-05-10T11:00:00.000Z","type":"event_msg","payload":{"type":"user_message","message":"status"}}"#.as_slice()],
            ),
            (
                "solo-auth",
                vec![br#"{"timestamp":"2026-05-10T11:01:00.000Z","type":"event_msg","payload":{"type":"user_message","message":"auth"}}"#.as_slice()],
            ),
            (
                "status-with-turn-end",
                vec![
                    br#"{"timestamp":"2026-05-10T11:02:00.000Z","type":"event_msg","payload":{"type":"user_message","message":"status"}}"#.as_slice(),
                    br#"{"timestamp":"2026-05-10T11:02:05.000Z","type":"event_msg","payload":{"type":"task_complete"}}"#.as_slice(),
                ],
            ),
        ] {
            let mut st = State::default();
            let mut acc = SessionAcc::new(SourceId::Codex, sid.into(), 0, i64::MAX);
            for l in lines {
                assert!(super::line(l, &mut st, &mut acc));
            }
            finish(&mut st, &mut acc);
            assert_eq!(acc.excluded_id(), None, "{sid} must not be excluded as a probe");
            let s = acc.finish(0).expect("standalone ordinary rollout must be kept");
            assert_eq!(s.msgs.len(), 1, "{sid} must keep its prompt");
        }

        // Corroborated CodexBar probes: cwd="/" read-only sandbox + "s", or rate_limits poll + turn_aborted + "auth".
        for (sid, lines) in [
            (
                "probe-ro-root",
                vec![
                    br#"{"timestamp":"2026-05-11T03:12:13.000Z","type":"turn_context","payload":{"cwd":"/","sandbox_policy":{"type":"read-only"}}}"#.as_slice(),
                    br#"{"timestamp":"2026-05-11T03:12:15.000Z","type":"event_msg","payload":{"type":"user_message","message":"s"}}"#.as_slice(),
                ],
            ),
            (
                "probe-rl-abort",
                vec![
                    br#"{"timestamp":"2026-01-20T01:40:25.000Z","type":"event_msg","payload":{"type":"token_count","info":null,"rate_limits":{"primary":{"used_percent":0}}}}"#.as_slice(),
                    br#"{"timestamp":"2026-01-20T01:40:26.000Z","type":"event_msg","payload":{"type":"user_message","message":"auth"}}"#.as_slice(),
                    br#"{"timestamp":"2026-01-20T01:40:27.000Z","type":"event_msg","payload":{"type":"turn_aborted","reason":"interrupted"}}"#.as_slice(),
                ],
            ),
        ] {
            let mut st = State::default();
            let mut acc = SessionAcc::new(SourceId::Codex, sid.into(), 0, i64::MAX);
            for l in lines {
                assert!(super::line(l, &mut st, &mut acc));
            }
            finish(&mut st, &mut acc);
            assert_eq!(acc.excluded_id(), Some(sid), "{sid} must be excluded as a CodexBar probe");
            assert!(acc.finish(0).is_none());
        }
    }

    #[test]
    fn pairs_modern_and_legacy_turns_by_reply_epoch_and_resolves_tool_workdirs() {
        use crate::event::SourceId;
        use crate::session::SessionAcc;
        let mut st = State::default();
        let mut acc = SessionAcc::new(SourceId::Codex, "mixed-rollout".into(), 0, i64::MAX);
        for l in [
            // Turn 1: legacy-only prompt, then reply advances reply_epoch.
            br#"{"timestamp":"2026-05-10T10:00:00.000Z","type":"session_meta","payload":{"id":"mixed-rollout","cwd":"/Users/x/code/app"}}"#.as_slice(),
            br#"{"timestamp":"2026-05-10T10:00:01.000Z","type":"event_msg","payload":{"type":"user_message","message":"ship it"}}"#.as_slice(),
            br#"{"timestamp":"2026-05-10T10:00:05.000Z","type":"event_msg","payload":{"type":"agent_message","message":"on it"}}"#.as_slice(),
            // Turn 2: both modern UserMessage and legacy user_message for the same prompt (must dedupe to 1).
            br#"{"timestamp":"2026-05-10T10:01:00.000Z","type":"event_msg","payload":{"type":"item_completed","item":{"type":"UserMessage","id":"u2","content":[{"type":"text","text":"ship it"}]}}}"#.as_slice(),
            br#"{"timestamp":"2026-05-10T10:01:01.000Z","type":"event_msg","payload":{"type":"user_message","message":"ship it"}}"#.as_slice(),
            // Abort advances reply_epoch, then Turn 3 repeats the same text in a new epoch (must NOT dedupe with Turn 2).
            br#"{"timestamp":"2026-05-10T10:01:02.000Z","type":"event_msg","payload":{"type":"turn_aborted","reason":"interrupted"}}"#.as_slice(),
            br#"{"timestamp":"2026-05-10T10:01:03.000Z","type":"event_msg","payload":{"type":"user_message","message":"ship it"}}"#.as_slice(),
            // Command with explicit file:// workdir applying a relative patch, plus confirmed output.
            br#"{"timestamp":"2026-05-10T10:01:10.000Z","type":"response_item","payload":{"type":"function_call","name":"exec_command","call_id":"c1","arguments":"{\"cmd\":\"apply_patch <<'EOF'\\n*** Begin Patch\\n*** Update File: src/lib.rs\\n*** End Patch\\nEOF\",\"workdir\":\"file:///Users/x/code/app/sub\"}"}}"#.as_slice(),
            br#"{"timestamp":"2026-05-10T10:01:11.000Z","type":"response_item","payload":{"type":"function_call_output","call_id":"c1","output":"Success. Updated the following files:\nM src/lib.rs"}}"#.as_slice(),
            // Rejected command and failed patch must not count.
            br#"{"timestamp":"2026-05-10T10:01:12.000Z","type":"response_item","payload":{"type":"function_call","name":"exec_command","call_id":"c2","arguments":"{\"cmd\":\"cargo test\"}"}}"#.as_slice(),
            br#"{"timestamp":"2026-05-10T10:01:13.000Z","type":"response_item","payload":{"type":"function_call_output","call_id":"c2","output":"Command was declined by user"}}"#.as_slice(),
            br#"{"timestamp":"2026-05-10T10:01:14.000Z","type":"response_item","payload":{"type":"custom_tool_call","name":"apply_patch","call_id":"c3","input":"*** Begin Patch\n*** Update File: src/bad.rs\n*** End Patch"}}"#.as_slice(),
            br#"{"timestamp":"2026-05-10T10:01:15.000Z","type":"response_item","payload":{"type":"custom_tool_call_output","call_id":"c3","output":"apply_patch verification failed"}}"#.as_slice(),
            br#"{"timestamp":"2026-05-10T10:01:16.000Z","type":"response_item","payload":{"type":"function_call","name":"exec_command","call_id":"c4","arguments":"{\"cmd\":\"cargo test\"}"}}"#.as_slice(),
        ] {
            assert!(super::line(l, &mut st, &mut acc));
        }
        finish(&mut st, &mut acc);
        let s = acc.finish(0).expect("mixed rollout must be retained");
        assert_eq!(s.msgs.len(), 3, "legacy turn 1, deduped turn 2, and post-abort turn 3 must count as 3 prompts");
        assert!(s.files.contains("/Users/x/code/app/sub/src/lib.rs"), "patch path must resolve against tool workdir");
        assert!(!s.files.contains("/Users/x/code/app/src/bad.rs"), "failed patch must not count");
        assert_eq!(s.test_runs, 0, "declined and unconfirmed commands must not count");
    }

    #[test]
    fn parses_codex_code_mode_exec_commands_when_executed() {
        use crate::event::SourceId;
        use crate::session::SessionAcc;
        let script = r#"
// tools.exec_command({ cmd: "git commit -m commented" });
await tools.exec_command({ cmd: "git commit -m \"fix $(date)\"" });
await tools.exec_command({ workdir: "/Users/x/code/app", cmd: `cargo test` });
await tools.exec_command({ cmd: "cargo test" });
await tools.exec_command({ "cmd": "gh pr " + "create --fill" });
"#;
        let input_json = serde_json::to_string(script).unwrap();
        let line_call = |id: &str, ts: &str| {
            format!(
                r#"{{"timestamp":"{ts}","type":"response_item","payload":{{"type":"custom_tool_call","name":"exec","call_id":"{id}","input":{input_json}}}}}"#
            )
        };
        let mut st = State::default();
        let mut acc = SessionAcc::new(SourceId::Codex, "code-mode".into(), 0, i64::MAX);
        for l in [
            r#"{"timestamp":"2026-06-01T10:00:00.000Z","type":"session_meta","payload":{"id":"code-mode","cwd":"/Users/x/code/app"}}"#.to_string(),
            r#"{"timestamp":"2026-06-01T10:00:01.000Z","type":"event_msg","payload":{"type":"user_message","message":"ship it"}}"#.to_string(),
            // Executed exec call: commit + one cargo test also emit CommandExecution (must count once each),
            // second cargo test + gh pr create are exec-only (must count once each).
            line_call("e1", "2026-06-01T10:00:02.000Z"),
            r#"{"timestamp":"2026-06-01T10:00:02.200Z","type":"event_msg","payload":{"type":"item_completed","item":{"type":"CommandExecution","id":"ce-1","source":"unified_exec_startup","status":"completed","command":["/bin/zsh","-lc","git commit -m \"fix $(date)\""]}}}"#.to_string(),
            r#"{"timestamp":"2026-06-01T10:00:02.400Z","type":"event_msg","payload":{"type":"item_completed","item":{"type":"CommandExecution","id":"ce-2","source":"unified_exec_startup","status":"completed","command":["/bin/zsh","-lc","cargo test"]}}}"#.to_string(),
            r#"{"timestamp":"2026-06-01T10:00:03.000Z","type":"response_item","payload":{"type":"custom_tool_call_output","call_id":"e1","output":"Wall time: 1.0 seconds\nOutput:\nok"}}"#.to_string(),
            // CommandExecution-only command must also count once.
            r#"{"timestamp":"2026-06-01T10:00:03.500Z","type":"event_msg","payload":{"type":"item_completed","item":{"type":"CommandExecution","id":"ce-3","source":"unified_exec_startup","status":"completed","command":["/bin/zsh","-lc","git commit -m ce-only"]}}}"#.to_string(),
            // Unconfirmed exec call (no output): must not count.
            line_call("e2", "2026-06-01T10:00:04.000Z"),
            // Declined exec call: must not count.
            line_call("e3", "2026-06-01T10:00:05.000Z"),
            r#"{"timestamp":"2026-06-01T10:00:06.000Z","type":"response_item","payload":{"type":"custom_tool_call_output","call_id":"e3","status":"declined","output":"declined"}}"#.to_string(),
        ] {
            assert!(super::line(l.as_bytes(), &mut st, &mut acc));
        }
        finish(&mut st, &mut acc);
        let s = acc.finish(0).expect("code-mode session must be retained");
        assert_eq!(s.commits, 2, "deduped exec+CE commit + CE-only commit = 2");
        assert_eq!(s.pull_requests, 1, "exec-only PR counts once");
        assert_eq!(s.test_runs, 2, "one deduped exec+CE test + one exec-only test = 2");
    }
}
