//! Fixed rules over user-role text: what counts as a typed prompt, an
//! interruption or a local command, which messages an agent or a harness
//! wrote, and which prompts push back on the agent. English only. No model
//! calls. The markers and thresholds are data, in `rules/`.

use crate::event::hash;
use crate::ruleset::{self, ClientRules};
use std::borrow::Cow;

pub enum Typed<'a> {
    /// Text that reached the model. `quoted` when it opens by quoting an
    /// assistant message, which only a person does.
    Prompt { text: Cow<'a, str>, quoted: bool },
    /// A built-in command or shell line that ran locally.
    Local,
    Interruption,
    Injected,
}

fn leading_tag(s: &str) -> Option<&str> {
    let rest = s.strip_prefix('<')?;
    let end = rest.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-'))?;
    if end == 0 || !matches!(rest.as_bytes()[end], b'>' | b' ') {
        return None;
    }
    Some(&rest[..end])
}

fn between<'a>(s: &'a str, open: &str, close: &str) -> Option<&'a str> {
    let a = s.find(open)? + open.len();
    let b = s[a..].find(close)? + a;
    Some(&s[a..b])
}

/// Sorts the text blocks of a user-role message into what reached the
/// model, a local command, an interruption marker, or text a tool or
/// harness injected.
pub fn classify_user_text<'a>(blocks: &[&'a str], has_image: bool, c: &ClientRules) -> Typed<'a> {
    let starts = |b: &str, list: &[String]| list.iter().any(|m| b.starts_with(m.as_str()));
    let quote = &ruleset::get().common.assistant_quote;
    let mut kept: Vec<&'a str> = Vec::new();
    let mut quoted = false;
    for raw in blocks {
        let b = raw.trim_start();
        if starts(b, &c.interruption) {
            return Typed::Interruption;
        }
        if starts(b, &c.injected) {
            return Typed::Injected;
        }
        if let Some(tag) = leading_tag(b) {
            if c.command_tags.iter().any(|t| t == tag) {
                if between(b, "<command-name>", "</command-name>").is_some_and(|n| c.is_local_command(n)) {
                    return Typed::Local;
                }
                let args = between(b, "<command-args>", "</command-args>").unwrap_or("").trim();
                return Typed::Prompt { text: Cow::Borrowed(args), quoted: false };
            }
            if c.shell_tags.iter().any(|t| t == tag) {
                return Typed::Local;
            }
            continue;
        }
        if let Some((i, m)) = c.request_marker.iter().find_map(|m| b.find(m.as_str()).map(|i| (i, m))) {
            kept.push(b[i + m.len()..].trim());
            continue;
        }
        if starts(b, &c.skip_block) {
            continue;
        }
        if kept.is_empty() && starts(b, quote) {
            quoted = true;
        }
        kept.push(b);
    }
    prompt_blocks(kept, has_image, quoted)
}

pub fn prompt_blocks(mut kept: Vec<&str>, has_image: bool, quoted: bool) -> Typed<'_> {
    kept.retain(|t| !t.trim().is_empty());
    match kept.len() {
        0 if has_image => Typed::Prompt { text: Cow::Borrowed(""), quoted: false },
        0 => Typed::Injected,
        1 => Typed::Prompt { text: Cow::Borrowed(kept[0].trim_end()), quoted },
        _ => Typed::Prompt { text: Cow::Owned(kept.join("\n")), quoted },
    }
}

/// Strips Pi `<skill name="...">...</skill>` expansions so skill docs do not trip word-limit brief rules.
pub fn strip_pi_skills(text: &str) -> Option<String> {
    let (before, mut rest) = text.split_once("<skill name=\"")?;
    let mut typed = before.to_owned();
    loop {
        let Some((_, after)) = rest.split_once("</skill>") else {
            return None;
        };
        match after.split_once("<skill name=\"") {
            Some((between, next)) => {
                typed.push_str(between);
                rest = next;
            }
            None => {
                typed.push_str(after);
                return Some(typed);
            }
        }
    }
}

/// Chat-relay wrapper metadata (e.g. OpenClaw) carrying a person's relayed messages.
/// Requires the heading on line 0 (no leading blank lines) immediately followed by a fenced
/// JSON block whose body parses as a JSON object.
pub fn chat_relay(text: &str) -> bool {
    let rest = text.trim_start_matches([' ', '\t']);
    let Some(after_head) = rest
        .strip_prefix("Conversation info (untrusted metadata):")
        .or_else(|| rest.strip_prefix("Sender (untrusted metadata):"))
    else {
        return false;
    };
    let Some(after_nl) = after_head
        .strip_prefix('\n')
        .or_else(|| after_head.strip_prefix("\r\n"))
    else {
        return false;
    };
    let after_ws = after_nl.trim_start_matches([' ', '\t']);
    let Some(body) = after_ws
        .strip_prefix("```json\n")
        .or_else(|| after_ws.strip_prefix("```json\r\n"))
    else {
        return false;
    };
    let mut json_buf = String::new();
    let mut closed = false;
    for line in body.lines() {
        if line.trim() == "```" {
            closed = true;
            break;
        }
        json_buf.push_str(line);
        json_buf.push('\n');
    }
    if !closed {
        return false;
    }
    serde_json::from_str::<serde_json::Value>(&json_buf)
        .ok()
        .is_some_and(|v| v.is_object())
}

/// Built-in Codex local slash command that never calls the model.
pub fn is_codex_local_command(text: &str, c: &ClientRules) -> bool {
    let t = text.trim();
    if let Some(rest) = t.strip_prefix('/') {
        let name = rest.split_whitespace().next().unwrap_or("");
        if !name.contains('/') && c.is_local_command(name) {
            return true;
        }
    }
    false
}

/// Unmistakable truncated CodexBar PTY status-probe fragment (`tus`, `atus`, `tatus`, `status/status`).
pub fn is_codex_probe_fragment(text: &str) -> bool {
    matches!(
        text.trim().to_ascii_lowercase().as_str(),
        "tus" | "atus" | "tatus" | "status/status"
    )
}

/// Short words that CodexBar PTY probes can also emit, but which are valid ordinary prompts
/// when part of a real conversation with responses or tool calls.
pub fn is_codex_ambiguous_probe(text: &str) -> bool {
    matches!(
        text.trim().to_ascii_lowercase().as_str(),
        "s" | "us" | "status" | "auth"
    )
}

/// A Claude Code `history.jsonl` entry's `display`: a slash command shows
/// as `/name args`, a shell line as `!command`.
pub fn classify_history_display<'a>(display: &'a str, c: &ClientRules) -> Typed<'a> {
    let t = display.trim();
    if t.is_empty() {
        return Typed::Injected;
    }
    if t.starts_with('!') {
        return Typed::Local;
    }
    if let Some(rest) = t.strip_prefix('/') {
        let (name, args) = rest.split_once(char::is_whitespace).unwrap_or((rest, ""));
        if !name.contains('/') {
            if c.is_local_command(name) {
                return Typed::Local;
            }
            return Typed::Prompt { text: Cow::Borrowed(args.trim()), quoted: false };
        }
    }
    classify_user_text(&[t], false, c)
}

/// Why a message is not something a person typed, judged from the message
/// alone: a harness template, a brief, a status report, or agent formatting.
pub fn machine_reason(text: &str) -> Option<&'static str> {
    let c = &ruleset::get().common;
    let t = text.trim_start();
    if c.harness.iter().any(|h| h.matches(t)) || is_openclaw_dispatch(t) {
        return Some("harness template");
    }
    if is_delegation_brief(t) {
        return Some("orchestrator brief");
    }
    if word_count(t) > c.long_brief_words {
        return Some("over the word limit");
    }
    let chars = t.chars().count();
    let hashes = hash_like_tokens(t);
    if opens_with_issue_number(t) && (hashes > 0 || chars > c.status_report_chars) {
        return Some("status report");
    }
    if chars > c.agent_format_chars
        && (t.matches("**").count() >= c.agent_format_bold || t.matches('`').count() >= c.agent_format_backticks || hashes >= c.agent_format_hashes)
    {
        return Some("agent formatting");
    }
    None
}

/// Automated OpenClaw task dispatch:
/// - `[Wed 2026-03-18 18:25 GMT]` followed by `# Task:`, `## Task:`, `PRIORITY TASK`, or a
///   structured markdown heading (`# ...` / `## ...` with another `\n## ` section); or
/// - `# Task:` / `## Task:` (optionally opening-quoted) paired with a structured `\n## ` section.
/// Plain timestamped chat messages (`[Mon 2026-03-09 10:00 GMT] fix the parser`) stay human.
fn is_openclaw_dispatch(t: &str) -> bool {
    let mut after_ts = None;
    if let Some(rest) = t.strip_prefix('[') {
        if let Some((header, tail)) = rest.split_once(']') {
            let mut parts = header.split_whitespace();
            let day = parts.next().unwrap_or("");
            let date = parts.next().unwrap_or("").as_bytes();
            let time = parts.next().unwrap_or("").as_bytes();
            let valid_day = matches!(day, "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat" | "Sun");
            let valid_date = date.len() == 10
                && date[4] == b'-'
                && date[7] == b'-'
                && date[0..4].iter().all(u8::is_ascii_digit)
                && date[5..7].iter().all(u8::is_ascii_digit)
                && date[8..10].iter().all(u8::is_ascii_digit);
            let valid_time = time.len() >= 5
                && time[2] == b':'
                && time[0..2].iter().all(u8::is_ascii_digit)
                && time[3..5].iter().all(u8::is_ascii_digit);
            if valid_day && valid_date && valid_time {
                after_ts = Some(tail.trim_start());
            }
        }
    }
    if let Some(after) = after_ts {
        let task = after
            .strip_prefix("##")
            .or_else(|| after.strip_prefix('#'))
            .map(str::trim_start)
            .is_some_and(|s| s.starts_with("Task:"));
        if task || after.starts_with("PRIORITY TASK") || (after.starts_with('#') && after.contains("\n## ")) {
            return true;
        }
        return false;
    }
    let body = t.strip_prefix('"').map_or(t, str::trim_start);
    let after_hash = body
        .strip_prefix("##")
        .or_else(|| body.strip_prefix('#'))
        .map(str::trim_start);
    after_hash.is_some_and(|s| s.starts_with("Task:")) && body.contains("\n## ")
}

/// `#12`, `PR #12` or `PR#12` at the start, followed by a word break.
fn opens_with_issue_number(t: &str) -> bool {
    let rest = t.strip_prefix("PR ").or_else(|| t.strip_prefix("PR")).unwrap_or(t);
    let Some(rest) = rest.strip_prefix('#') else { return false };
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    digits > 0 && !rest[digits..].chars().next().is_some_and(|c| c.is_alphanumeric() || c == '_')
}

/// Words of 7 to 40 lowercase hex characters with a digit and a letter:
/// commit hashes, as an agent's status report carries them.
pub fn hash_like_tokens(t: &str) -> usize {
    t.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
        .filter(|w| {
            (7..=40).contains(&w.len())
                && w.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                && w.bytes().any(|b| b.is_ascii_digit())
                && w.bytes().any(|b| b.is_ascii_lowercase())
        })
        .count()
}

/// The brief an orchestrating agent writes when it hands a task to a new
/// thread.
pub fn is_delegation_brief(text: &str) -> bool {
    let c = &ruleset::get().common;
    let t = text.trim_start();
    let first_line = t.lines().next().unwrap_or("");
    c.brief_prefix.iter().any(|p| t.strip_prefix(p.as_str()).is_some_and(|rest| rest.starts_with(' ')))
        && c.brief_first_line.iter().any(|w| first_line.contains(w.as_str()))
}

/// The repository name in a git remote URL (display label).
pub fn repo_name(url: &str) -> Option<String> {
    let last = url.trim_end_matches('/').rsplit(['/', ':']).next()?;
    let name = last.strip_suffix(".git").unwrap_or(last);
    let ok = !name.is_empty() && name.len() <= 64 && name.bytes().all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c));
    ok.then(|| name.to_string())
}

fn strip_default_port<'a>(hostport: &'a str, scheme: &str) -> &'a str {
    let default_port = match scheme {
        "ssh" => "22",
        "https" => "443",
        "http" => "80",
        "git" => "9418",
        _ => return hostport,
    };
    if let Some(bracket_end) = hostport.strip_prefix('[').and_then(|s| s.find("]:")) {
        let port = &hostport[bracket_end + 3..];
        if port == default_port {
            return &hostport[..bracket_end + 2];
        }
        return hostport;
    }
    if let Some((host, port)) = hostport.rsplit_once(':') {
        if port == default_port && !host.contains(':') {
            return host;
        }
    }
    hostport
}

fn is_known_forge(host_only: &str) -> bool {
    matches!(
        host_only,
        "github.com" | "gitlab.com" | "bitbucket.org" | "dev.azure.com" | "ssh.dev.azure.com"
    )
}

fn clean_lexical_path(path: &std::path::Path) -> std::path::PathBuf {
    use std::path::Component;
    let mut out = std::path::PathBuf::new();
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

fn normalize_local_remote(raw_path: &str, base_dir: Option<&std::path::Path>) -> Option<String> {
    let trimmed = raw_path.trim().trim_end_matches(['/', '\\']);
    if trimmed.is_empty() {
        return None;
    }
    let b = trimmed.as_bytes();
    let is_windows_abs = b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':';
    let is_abs = trimmed.starts_with('/') || trimmed.starts_with('\\') || is_windows_abs;
    let resolved = if is_abs {
        clean_lexical_path(std::path::Path::new(trimmed))
    } else {
        let base = base_dir?;
        clean_lexical_path(&base.join(trimmed))
    };
    let s = crate::project::folder_key(&resolved.to_string_lossy()).into_owned();
    let s = s.trim_end_matches('/');
    let s = s.strip_suffix(".git").unwrap_or(s);
    (!s.is_empty()).then(|| format!("local:{s}"))
}

/// Canonical repository identity from a git remote URL (host + owner/path, lowercased for known
/// forges, without `.git`), resolving relative local remotes against `base_dir` when given and
/// preserving the SSH account for home-relative paths on non-forge hosts.
pub fn repo_key_in_dir(url: &str, base_dir: Option<&std::path::Path>) -> Option<String> {
    let raw = url.trim();
    if raw.is_empty() || repo_name(raw).is_none() {
        return None;
    }
    if let Some((scheme, rest)) = raw.split_once("://") {
        let scheme_low = scheme.to_ascii_lowercase();
        if scheme_low == "file" {
            let local_path = rest.strip_prefix("localhost").unwrap_or(rest);
            return normalize_local_remote(local_path, base_dir);
        }
        let (authority, path) = rest.split_once('/').unwrap_or((rest, ""));
        let (user_opt, hostport) = match authority.rsplit_once('@') {
            Some((u, hp)) => (Some(u), hp),
            None => (None, authority),
        };
        let host_clean = strip_default_port(hostport, &scheme_low);
        let host_low = host_clean.to_ascii_lowercase();
        let host_only = host_low.split(':').next().unwrap_or(&host_low);
        let trimmed_path = path.trim_end_matches('/');
        let stripped_path = trimmed_path.strip_suffix(".git").unwrap_or(trimmed_path);
        if stripped_path.is_empty() {
            return (!host_low.is_empty()).then_some(host_low);
        }
        let home_rel_ssh = scheme_low == "ssh"
            && !is_known_forge(host_only)
            && stripped_path.starts_with("~/");
        if home_rel_ssh {
            let rel = stripped_path.strip_prefix("~/").unwrap_or(stripped_path);
            let key = match user_opt.filter(|u| !u.is_empty()) {
                Some("git") => format!("{host_low}/{rel}"),
                Some(u) => format!("{u}@{host_low}:~{rel}"),
                None => format!("{host_low}:~{rel}"),
            };
            return (!key.is_empty()).then_some(key);
        }
        let key = if is_known_forge(host_only) {
            format!("{host_low}/{}", stripped_path.to_ascii_lowercase())
        } else {
            format!("{host_low}/{stripped_path}")
        };
        return (!key.is_empty()).then_some(key);
    }

    if let Some((host_part, path)) = raw.split_once(':').filter(|(h, p)| {
        !h.is_empty()
            && !h.contains('/')
            && !h.contains('\\')
            && !p.is_empty()
            && !(h.len() == 1 && h.as_bytes()[0].is_ascii_alphabetic())
    }) {
        // SCP-style `[user@]host:path` (including numeric orgs like `git@github.com:37signals/once.git`).
        let (user_opt, host) = match host_part.rsplit_once('@') {
            Some((u, h)) => (Some(u), h),
            None => (None, host_part),
        };
        let host_low = host.to_ascii_lowercase();
        let host_only = host_low.split(':').next().unwrap_or(&host_low);
        let home_rel = !path.starts_with('/') && !is_known_forge(host_only);
        let clean_path = if home_rel {
            path.strip_prefix("~/").unwrap_or(path)
        } else {
            path.trim_start_matches('/')
        };
        let clean_path = clean_path.trim_end_matches('/');
        let clean_path = clean_path.strip_suffix(".git").unwrap_or(clean_path);
        if clean_path.is_empty() {
            return None;
        }
        let key = if home_rel {
            match user_opt.filter(|u| !u.is_empty()) {
                Some("git") => format!("{host_low}/{clean_path}"),
                Some(u) => format!("{u}@{host_low}:~{clean_path}"),
                None => format!("{host_low}:~{clean_path}"),
            }
        } else if is_known_forge(host_only) {
            format!("{host_low}/{}", clean_path.to_ascii_lowercase())
        } else {
            format!("{host_low}/{clean_path}")
        };
        return (!key.is_empty()).then_some(key);
    }

    normalize_local_remote(raw, base_dir)
}

/// Canonical repository identity from a git remote URL without a checkout directory context.
pub fn repo_key(url: &str) -> Option<String> {
    repo_key_in_dir(url, None)
}

/// Identifies a message for the loop rule: the same text, word for word,
/// sent `loop-repeats` times in one session.
pub fn loop_key(text: &str) -> Option<u64> {
    (word_count(text) >= ruleset::get().common.loop_min_words).then(|| hash(text.trim().as_bytes()))
}

/// The form two messages share when one template produced both.
pub fn template_form(text: &str) -> Option<u64> {
    if word_count(text) < ruleset::get().common.template_min_words {
        return None;
    }
    let mut out = String::with_capacity(text.len());
    for c in normalize(text).chars() {
        if !c.is_ascii_digit() {
            out.push(c);
        } else if !out.ends_with('#') {
            out.push('#');
        }
    }
    Some(hash(out.as_bytes()))
}

/// Tools through which an agent writes a message another session receives
/// as if it were typed.
pub fn is_message_tool(name: &str) -> bool {
    let c = &ruleset::get().common;
    let last = name.rsplit("__").next().unwrap_or(name);
    let lower = last.to_ascii_lowercase();
    c.message_tools.iter().any(|t| t == last) || c.message_tool_words.iter().any(|w| lower.contains(w.as_str()))
}

/// Tools through which an agent opens or messages another top-level session.
pub fn is_start_tool(name: &str) -> bool {
    let last = name.rsplit("__").next().unwrap_or(name);
    ruleset::get().common.start_tools.iter().any(|t| t == last)
}

fn mcp_tool_tail(lower: &str) -> &str {
    if let Some((_, tail)) = lower.rsplit_once("__") {
        tail
    } else if let Some(rest) = lower.strip_prefix("mcp_") {
        rest.split_once('_').map_or(lower, |(_, tail)| tail)
    } else {
        lower
    }
}

pub fn is_spawn_tool(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let tool = mcp_tool_tail(&lower);
    ruleset::get().common.spawn_tools.iter().any(|t| tool.eq_ignore_ascii_case(t))
}

/// T3 Code's `pull_request_create` MCP tool under any client's MCP prefix.
pub fn is_pr_tool(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    mcp_tool_tail(&lower) == "pull_request_create"
}

/// Identifies a message by its opening, so text an agent sent can be
/// matched with the message it became.
pub fn fingerprint(text: &str) -> Option<u64> {
    let n = normalize(opening(text, 4000));
    if n.chars().count() < 40 {
        return None;
    }
    let head: String = n.chars().take(160).collect();
    Some(hash(head.as_bytes()))
}

/// The first `bytes` of a text, cut at a character boundary. Enough raw
/// text to give any fingerprint's normalised opening.
fn opening(text: &str, bytes: usize) -> &str {
    if text.len() <= bytes {
        return text;
    }
    let mut end = bytes;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// A short message, whole and normalised, for an exact match with text an
/// agent sent moments before.
pub fn short_key(text: &str) -> Option<u64> {
    if text.len() > 400 {
        return None;
    }
    let n = normalize(text);
    (!n.is_empty() && n.chars().count() < 40).then(|| hash(n.as_bytes()))
}

/// The fingerprint of a message without its first line, for a message a
/// harness sent on with a line of its own on top.
pub fn rest_fingerprint(text: &str) -> Option<u64> {
    let t = text.trim_start();
    let (_, rest) = t.split_once('\n')?;
    fingerprint(rest)
}

/// Fingerprints of a message's first 60 characters and of each later
/// line's first 60, so a message that gained or lost a preamble on the way
/// can still be matched. The first entry is the opening's, 0 when too short.
pub fn alt_fingerprints(text: &str) -> Vec<u64> {
    let head = |s: &str| -> Option<u64> {
        let cut = s.char_indices().nth(240).map_or(s.len(), |(i, _)| i);
        let n = normalize(&s[..cut]);
        (n.chars().count() >= 30).then(|| hash(n.chars().take(60).collect::<String>().as_bytes()))
    };
    let mut out: Vec<u64> = vec![head(text).unwrap_or(0)];
    for (i, _) in text.match_indices('\n') {
        let rest = &text[i + 1..];
        if rest.lines().next().is_some_and(|l| !l.trim().is_empty()) {
            if let Some(h) = head(rest) {
                out.push(h);
            }
        }
        if out.len() >= 64 {
            break;
        }
    }
    out
}

pub fn normalize(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut space = false;
    for c in text.chars() {
        let c = match c {
            '\u{2018}' | '\u{2019}' => '\'',
            '\u{201c}' | '\u{201d}' => '"',
            c => c,
        };
        if c.is_whitespace() {
            space = !out.is_empty();
            continue;
        }
        if space {
            out.push(' ');
            space = false;
        }
        out.extend(c.to_lowercase());
    }
    out
}

pub fn digest(text: &str) -> u64 {
    let n = normalize(text);
    if n.is_empty() {
        0
    } else {
        hash(n.as_bytes()) | 1
    }
}

pub fn never_ran(result: &str) -> bool {
    const RAN: [&str; 4] = ["exit code", "exited with code", "exit status", "wall time"];
    const NEVER: [&str; 18] = [
        "doesn't want to proceed", "does not want to proceed", "tool use was rejected",
        "rejected by user", "rejected by the user", "user rejected", "declined",
        "has been denied", "was denied", "denied this tool", "permission to use",
        "not allowed", "blocked", "interrupted by user", "aborted by user",
        "aborted", "cancelled", "canceled",
    ];
    let t = result.to_lowercase();
    !RAN.iter().any(|m| t.contains(m)) && NEVER.iter().any(|m| t.contains(m))
}

pub fn word_count(text: &str) -> usize {
    text.split_whitespace().count()
}

/// Whether a prompt pushes back on what the agent just did, by the patterns
/// in `rules/corrections.en.rules`.
pub fn is_correction(text: &str) -> bool {
    ruleset::get().corrections.matches(&ruleset::toks(&normalize(text)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kind(blocks: &[&str]) -> String {
        kind_for(blocks, &ruleset::get().claude)
    }

    fn show(t: Typed) -> String {
        match t {
            Typed::Prompt { text, quoted } => format!("prompt:{}:{}", quoted, text),
            Typed::Local => "local".into(),
            Typed::Interruption => "interruption".into(),
            Typed::Injected => "injected".into(),
        }
    }

    fn kind_for(blocks: &[&str], c: &ClientRules) -> String {
        show(classify_user_text(blocks, false, c))
    }

    #[test]
    fn sorts_user_messages() {
        let cases: &[(&[&str], &str)] = &[
            (&["fix the login bug"], "prompt:false:fix the login bug"),
            (&["[Request interrupted by user]"], "interruption"),
            (&["[Request interrupted by user for tool use]"], "interruption"),
            (&["<task-notification>\n<task-id>x</task-id>"], "injected"),
            (&["<system-reminder>be nice</system-reminder>"], "injected"),
            (&["<local-command-stdout>ok</local-command-stdout>"], "injected"),
            (&["This session is being continued from a previous conversation that ran out of context."], "injected"),
            (
                &["<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>the auth module</command-args>"],
                "prompt:false:the auth module",
            ),
            (&["<command-name>/clear</command-name>\n<command-args></command-args>"], "local"),
            (&["<command-name>/usage</command-name>"], "local"),
            (&["<bash-input>ls</bash-input>"], "local"),
            (&["<openbot_turn_style>terse</openbot_turn_style>", "ship it"], "prompt:false:ship it"),
            (&["[Assistant quote]\n> earlier words\n\nwhy this?"], "prompt:true:[Assistant quote]\n> earlier words\n\nwhy this?"),
            (&["   "], "injected"),
        ];
        for (blocks, want) in cases {
            assert_eq!(kind(blocks), *want, "{:?}", blocks);
        }
        let codex = &ruleset::get().codex;
        let ide = "# Context from my IDE setup:\n\n## Open tabs:\n- a.ts\n\n## My request for Codex:\nrename it";
        assert_eq!(kind_for(&[ide], codex), "prompt:false:rename it");
        assert_eq!(kind_for(&["# Files mentioned by the user:\n\n## a.png"], codex), "injected");
        assert!(matches!(classify_user_text(&[], true, &ruleset::get().codex), Typed::Prompt { .. }));
    }

    #[test]
    fn sorts_history_lines() {
        let c = &ruleset::get().claude;
        assert_eq!(show(classify_history_display("/usage", c)), "local");
        assert_eq!(show(classify_history_display("/status ", c)), "local");
        assert_eq!(show(classify_history_display("!git status", c)), "local");
        assert_eq!(show(classify_history_display("/review the parser", c)), "prompt:false:the parser");
        assert_eq!(show(classify_history_display("/tmp/x is full, clean it", c)), "prompt:false:/tmp/x is full, clean it");
        assert_eq!(show(classify_history_display("fix it [Pasted text #1 +40 lines]", c)), "prompt:false:fix it [Pasted text #1 +40 lines]");
    }

    #[test]
    fn machine_messages() {
        assert_eq!(machine_reason("[T3 Code: the agent in T3 thread \"x\" sent this message, not the user.]\n\nGo."), Some("harness template"));
        assert_eq!(machine_reason("Update on pull request #4 (https://x/4), which T3 Code is watching for you:\n- checks"), Some("harness template"));
        assert_eq!(machine_reason("Delegated task dt_9 reached a terminal state. Use task_status with taskId dt_9 to read the result."), Some("harness template"));
        assert_eq!(machine_reason("Act as the review sub-agent for this change.\nRead it."), Some("orchestrator brief"));
        assert_eq!(machine_reason(&"word ".repeat(401)), Some("over the word limit"));
        assert_eq!(machine_reason("#41 done on 3f9a2c1, tests pass"), Some("status report"));
        assert_eq!(machine_reason("PR #41: merged"), None);
        assert_eq!(machine_reason(&format!("#41 {}", "x ".repeat(160))), Some("status report"));
        assert_eq!(machine_reason(&format!("Summary **a** **b** {}", "y ".repeat(320))), Some("agent formatting"));
        assert_eq!(machine_reason(&format!("Summary **a** {}", "y ".repeat(320))), None);
        assert_eq!(machine_reason("#41abc is the branch"), None);
        assert_eq!(machine_reason("fix the login bug"), None);
        assert_eq!(hash_like_tokens("merged 3f9a2c1 and deadbeef00 but not cafebabe or 1234567"), 2);
    }

    #[test]
    fn spots_corrections() {
        let cases = [
            ("No, not that one", true),
            ("no worries, carry on", false),
            ("That's not what I asked for", true),
            ("I said use the other file", true),
            ("why did you delete the test?", true),
            ("still broken", true),
            ("now add a footer", false),
            ("please add tests", false),
        ];
        for (text, want) in cases {
            assert_eq!(is_correction(text), want, "{text}");
        }
    }

    /// Precision and recall of the correction rules on synthetic prompts
    /// labelled by hand. Run with `--nocapture` to see the numbers.
    #[test]
    fn correction_rules_on_the_labelled_fixture() {
        let (mut tp, mut fp, mut fneg, mut n) = (0u32, 0u32, 0u32, 0u32);
        let mut misses = Vec::new();
        for line in include_str!("../fixtures/voice/corrections.tsv").lines().filter(|l| !l.is_empty() && !l.starts_with('#')) {
            let mut cols = line.splitn(3, '\t');
            let (label, _kind, text) = (cols.next().unwrap(), cols.next().unwrap(), cols.next().unwrap());
            let (want, got) = (label == "y", is_correction(text));
            n += 1;
            match (want, got) {
                (true, true) => tp += 1,
                (false, true) => fp += 1,
                (true, false) => fneg += 1,
                _ => {}
            }
            if want != got {
                misses.push(text);
            }
        }
        let precision = tp as f64 / (tp + fp) as f64;
        let recall = tp as f64 / (tp + fneg) as f64;
        println!("corrections fixture: {n} prompts, precision {precision:.3}, recall {recall:.3}, misses {misses:?}");
        assert!(n >= 150);
        assert!(precision >= 0.95 && recall >= 0.95, "precision {precision:.3} recall {recall:.3} misses {misses:?}");
    }

    #[test]
    fn loops_and_templates() {
        let wake = "Check the pull request again and report what changed since last time";
        assert_eq!(loop_key(wake), loop_key(&format!("  {wake}\n")));
        assert_eq!(loop_key("continue"), None);
        let a = template_form("Run 12 checks on the branch and report each result in one line with its status and the time it took to run today");
        let b = template_form("run 7 checks on the branch and report each result in one line with its status and the time it took to run today");
        assert!(a.is_some() && a == b);
        assert_eq!(template_form("too short to be a template"), None);
    }

    #[test]
    fn message_tools_and_fingerprints() {
        assert!(is_message_tool("mcp__t3-code__t3_thread_send"));
        assert!(is_message_tool("delegate_task"));
        assert!(is_message_tool("mcp__t3-code__t3_worktree_handoff"));
        assert!(!is_message_tool("Read"));
        assert!(!is_message_tool("Bash"));
        assert!(
            is_spawn_tool("Agent")
                && is_spawn_tool("Task")
                && is_spawn_tool("task")
                && is_spawn_tool("mcp__t3-code__delegate_task")
                && is_spawn_tool("mcp_t3-code_delegate_task")
                && is_spawn_tool("subagent_spawn")
                && is_spawn_tool("subagent")
                && !is_spawn_tool("bg_task")
                && !is_spawn_tool("followup_task")
                && !is_spawn_tool("mcp__t3-code__followup_task")
                && !is_spawn_tool("mcp_t3-code_followup_task")
                && !is_spawn_tool("Read")
        );
        assert!(
            is_pr_tool("pull_request_create")
                && is_pr_tool("mcp__t3-code__pull_request_create")
                && is_pr_tool("mcp_t3-code_pull_request_create")
                && !is_pr_tool("mcp__t3-code__pull_request_list")
        );
        let sent = "Please rebase the branch onto main and push it, then tell me when checks pass.";
        assert_eq!(fingerprint(sent), fingerprint(&format!("  {}  ", sent.to_uppercase())));
        assert_eq!(fingerprint("continue"), None);
        assert_eq!(rest_fingerprint(&format!("[note from a harness]\n\n{sent}")), fingerprint(sent));
        let alt = alt_fingerprints(&format!("[note from a harness]\n{sent}"));
        assert!(alt.contains(&alt_fingerprints(sent)[0]));
    }

    #[test]
    fn repo_names_and_keys() {
        assert_eq!(repo_name("https://github.com/someone/moonbase.git").as_deref(), Some("moonbase"));
        assert_eq!(repo_name("git@github.com:someone/tide-pool").as_deref(), Some("tide-pool"));
        assert_eq!(repo_name(""), None);
        assert_eq!(
            repo_key("https://github.com/org-a/api.git"),
            repo_key("git@github.com:org-a/api.git"),
        );
        assert_ne!(
            repo_key("https://github.com/org-a/api.git"),
            repo_key("https://github.com/org-b/api.git"),
        );
        let tok_url = format!("https://user:ghp_secret{}{}/org/tokapp.git", "@", "github.com");
        assert_eq!(
            repo_key(&tok_url),
            repo_key("https://github.com/org/tokapp.git"),
        );
        assert_eq!(
            repo_key("ssh://git@github.com:22/org/portapp.git"),
            repo_key("https://github.com:443/org/portapp.git"),
        );
        assert_ne!(
            repo_key("ssh://git@github.com:2222/org/portapp.git"),
            repo_key("https://github.com/org/portapp.git"),
        );
        assert_eq!(
            repo_key("git@github.com:37signals/once.git"),
            repo_key("https://github.com/37signals/once.git"),
        );
        assert_ne!(
            repo_key("alice@gitbox.example:repo.git"),
            repo_key("bob@gitbox.example:repo.git"),
        );
        assert_eq!(
            repo_key("alice@gitbox.example:repo.git"),
            repo_key("ssh://alice@gitbox.example/~/repo.git"),
        );
        assert_eq!(
            repo_key("alice@gitbox.example:/srv/git/repo.git"),
            repo_key("bob@gitbox.example:/srv/git/repo.git"),
        );
        assert_eq!(repo_key("gitbox.example:repos/app.git").as_deref(), Some("gitbox.example:~repos/app"));
        assert_eq!(repo_key("gitbox.example:/repos/app.git").as_deref(), Some("gitbox.example/repos/app"));
        assert_ne!(repo_key("gitbox.example:repos/app.git"), repo_key("gitbox.example:/repos/app.git"));
        assert_eq!(repo_key("git@gitbox.example:team/app.git").as_deref(), Some("gitbox.example/team/app"));
        assert_eq!(
            repo_key("git@gitbox.example:team/app.git"),
            repo_key("https://gitbox.example/team/app.git"),
        );
        assert_eq!(
            repo_key("git@gitbox.example:team/app.git"),
            repo_key("ssh://git@gitbox.example/team/app.git"),
        );
        assert_eq!(repo_key("alice@gitbox.example:repo.git").as_deref(), Some("alice@gitbox.example:~repo"));
        assert_eq!(repo_key("../origin.git"), None);
        assert_ne!(
            repo_key_in_dir("../origin.git", Some(std::path::Path::new("/work/a/app"))),
            repo_key_in_dir("../origin.git", Some(std::path::Path::new("/work/b/app"))),
        );
        assert_eq!(
            repo_key_in_dir("../origin.git", Some(std::path::Path::new("/work/a/c1"))),
            repo_key_in_dir("../origin.git", Some(std::path::Path::new("/work/a/c2"))),
        );
    }

    #[test]
    fn chat_relay_requires_line_zero_and_valid_json_object() {
        assert!(chat_relay("Conversation info (untrusted metadata):\n```json\n{\"chat\":\"c1\"}\n```\nhello"));
        assert!(!chat_relay("\nConversation info (untrusted metadata):\n```json\n{\"chat\":\"c1\"}\n```\nhello"));
        assert!(!chat_relay("Sender (untrusted metadata):\n```json\n{not json}\n```\nhello"));
        assert!(!chat_relay("Sender (untrusted metadata):\n```json\n[1,2]\n```\nhello"));
    }

    #[test]
    fn delegation_briefs() {
        assert!(is_delegation_brief("Act as the implementation sub-agent for this task.\n\nBuild it."));
        assert!(!is_delegation_brief("Act as the reviewer and be harsh"));
        assert!(!is_delegation_brief("please act as the implementation sub-agent"));
    }
}
