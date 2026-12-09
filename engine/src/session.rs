//! Folds one session's event stream into a compact summary. Each user-role
//! message becomes a verdict and fingerprints. An opt-in scan also keeps
//! a bounded sample of snippets to return beside the recap on a private pipe.

use crate::event::{Event, Origin, Sink, SourceId, Tokens};
use crate::project::Stack;
use crate::sample::{Context, Sample};
use crate::rules;
use crate::shell;
use crate::time::{Ms, MINUTE};
use std::collections::{HashMap, HashSet};

/// Gap after which a session counts as idle, unless a tool call is running.
pub const IDLE_GAP: Ms = 5 * MINUTE;
/// Longest gap a running tool call keeps a session busy.
pub const TOOL_GAP: Ms = 60 * MINUTE;
pub const WYWO_MARKER: &str = "[wywo-facts-pack v1]";

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Act {
    /// A user-role message, by its index in `msgs`.
    Msg(u32),
    Start,
    End,
    Stop,
    /// A tool call starting, by its kind (an index into `ruleset::TOOL_KINDS`).
    Tool(u8),
    /// A tool call recorded only when it finished.
    Done(u8),
    Other,
}

impl Act {
    pub fn allowed_gap(self) -> Ms {
        if matches!(self, Act::Tool(_)) {
            TOOL_GAP
        } else {
            IDLE_GAP
        }
    }

    pub fn joins(self, gap: Ms) -> bool {
        !matches!(self, Act::End | Act::Stop) && gap <= self.allowed_gap()
    }

    pub fn tool_kind(self) -> Option<u8> {
        match self {
            Act::Tool(k) | Act::Done(k) => Some(k),
            _ => None,
        }
    }
}

/// One user-role message, as the rules saw it.
pub struct Msg {
    pub ts: Ms,
    pub key: u64,
    /// In a subagent's own record: its parent agent wrote it.
    pub sidechain: bool,
    pub quoted: bool,
    /// Complete chat-relay metadata envelope at the start of this message.
    pub chat_relay: bool,
    /// The rule that says a harness or an agent wrote it, from its text alone.
    pub machine: Option<&'static str>,
    pub fp: Option<u64>,
    pub rest_fp: Option<u64>,
    /// The whole text, normalised, when it is too short to fingerprint.
    pub short: Option<u64>,
    pub loop_key: Option<u64>,
    pub template: Option<u64>,
    pub correction: bool,
    pub first: Option<FirstMessage>,
}

#[derive(Clone)]
pub struct ResponseRec {
    pub ts: Ms,
    pub key: Option<u64>,
    pub model: u16,
    pub tokens: Tokens,
}

#[derive(Default)]
pub struct Counts {
    pub lines: u64,
    pub bad: u64,
    pub decoded_bytes: u64,
}

/// Counts about a session's first message, for checking the rules.
#[derive(Default, Clone)]
pub struct FirstMessage {
    pub words: u32,
    pub lines: u32,
    pub structured_lines: u32,
    /// Fingerprints of the opening and of each line's opening.
    pub alt: Vec<u64>,
}

impl SessionSummary {
    /// Every machine this session's record came from: its own, plus any whose identical copy the merge dropped.
    pub fn machines(&self) -> Vec<u32> {
        let mut v = Vec::with_capacity(1 + self.also_on.len());
        v.push(self.machine);
        v.extend(self.also_on.iter().copied());
        v
    }
}

pub struct SessionSummary {
    pub sample_route: bool,
    pub source: SourceId,
    /// Machine index assigned during cross-machine merges (0 = local scan).
    pub machine: u32,
    /// Other machines that held an identical copy of this session, folded in by the merge's dedup.
    pub also_on: Vec<u32>,
    pub id: String,
    /// True when `id` fell back to a non-canonical transcript filename or folder name and must be salted on export.
    pub id_from_filename: bool,
    /// True when `parent` fell back to a non-canonical parent folder name and must be salted on export.
    pub parent_from_filename: bool,
    /// Original session UUID for Pi/Oh My Pi sessions, used for cross-machine deduplication.
    pub dedup_id: Option<String>,
    /// Content digest of the underlying transcript lines so same-ID files with different text stay distinct.
    pub content_digest: Option<u64>,
    /// The session that started this one, by the file's own record.
    pub parent: Option<String>,
    pub origin: Origin,
    pub origin_rule: Option<&'static str>,
    pub cwd: Option<String>,
    pub repo: Option<String>,
    pub repo_key: Option<String>,
    /// Precomputed project reference from an imported session export (no paths).
    pub precomputed_project: Option<Option<crate::project::ProjectRef>>,
    /// Precomputed hashed file identities from an imported session export (no paths).
    pub precomputed_file_keys: Option<Vec<u64>>,
    /// Precomputed case-folded hashed file identities for cross-OS merging.
    pub precomputed_file_keys_folded: Option<Vec<u64>>,
    /// Precomputed timestamped hashed file edits from an imported session export.
    pub precomputed_file_edits: Option<Vec<(u64, Ms)>>,
    /// Precomputed case-folded timestamped hashed file edits for cross-OS merging.
    pub precomputed_file_edits_folded: Option<Vec<(u64, Ms)>>,
    pub client: Option<String>,
    pub msgs: Vec<Msg>,
    pub first: FirstMessage,
    /// Openings of messages this session's agent sent to other sessions
    /// (`fingerprint` and the first of `alt_fingerprints`), with when.
    pub sent: Vec<(u64, Ms)>,
    pub sent_heads: Vec<(u64, Ms)>,
    pub sent_short: Vec<(u64, Ms)>,
    /// When this session's agent called a tool that opens or messages another session.
    pub sent_calls: Vec<Ms>,
    pub interruptions: Vec<Ms>,
    pub abort_before: HashMap<u64, Ms>,
    pub models: Vec<String>,
    pub responses: Vec<ResponseRec>,
    /// Timestamped usage updates for responses that streamed across multiple timestamps (export only).
    pub response_updates: Vec<ResponseRec>,
    pub tool_calls: u32,
    pub spawns: u32,
    pub commits: u32,
    pub pull_requests: u32,
    pub test_runs: u32,
    /// Timestamps of spawn tool calls, commits, PRs, test runs, file edits and stack hits for exact clipping.
    pub spawn_ts: Vec<Ms>,
    pub commit_ts: Vec<(Ms, u32)>,
    pub pr_ts: Vec<(Ms, u32)>,
    pub test_ts: Vec<(Ms, u32)>,
    pub file_edit_ts: Vec<(Ms, String)>,
    pub stack_ts: Vec<(Ms, &'static str, u64)>,
    pub files: HashSet<String>,
    pub stack: Stack,
    /// Stretches of work: records at most `IDLE_GAP` apart, or `TOOL_GAP`
    /// while a tool call runs.
    pub intervals: Vec<(Ms, Ms)>,
    /// Every record in time order, for runs once authorship is decided.
    pub acts: Vec<(Ms, Act)>,
    /// Present only on an opt-in scan: what this session's agent may read of it in its dossier.
    pub turns: Option<Box<crate::dossier::Turns>>,
    pub bytes: u64,
    pub counts: Counts,
}

pub fn edit_path(p: &str, cwd: &str) -> String {
    let windows = cwd.as_bytes().get(1) == Some(&b':') || cwd.starts_with("\\\\");
    let p = p.trim();
    let p = p.strip_prefix("./").or_else(|| p.strip_prefix(".\\")).unwrap_or(p);
    let absolute = p.starts_with(['/', '\\']) || p.as_bytes().get(1) == Some(&b':');
    match (absolute || cwd.is_empty(), windows) {
        (true, false) => p.to_string(),
        (true, true) => p.replace('/', "\\"),
        (false, false) => format!("{}/{p}", cwd.trim_end_matches('/')),
        (false, true) => format!("{}\\{}", cwd.trim_end_matches('\\'), p.replace('/', "\\")),
    }
}

pub struct SessionAcc {
    s: SessionSummary,
    from: Ms,
    to: Ms,
    record_export_meta: bool,
    response_index: HashMap<u64, usize>,
    response_last_update: HashMap<u64, usize>,
    model_index: HashMap<String, u16>,
    first_msg: Option<(Ms, FirstMessage)>,
    first_user: Option<(Ms, bool)>,
    sample: Option<Sample>,
    turns: Option<crate::dossier::Turns>,
    context: Context,
    openai_provider: Option<bool>,
    saw_model: bool,
    models_allowed: bool,
    saw_local: bool,
    saw_codex_probe: bool,
    saw_work_event: bool,
    ambiguous_probes: usize,
}

pub fn model_on_route(source: SourceId, name: &str) -> bool {
    if let Some((fam, _, _)) = crate::model::parse_unlisted_model(name) {
        return match source {
            SourceId::ClaudeCode => fam == "claude",
            SourceId::Codex => fam == "gpt",
            _ => false,
        };
    }
    match source {
        SourceId::ClaudeCode => name.starts_with("claude-") && !name.contains('@'),
        SourceId::Codex => (name.starts_with("gpt-") && !name.starts_with("gpt-oss"))
            || name.starts_with("codex-")
            || name.strip_prefix('o').is_some_and(|rest| rest.starts_with(|ch: char| ch.is_ascii_digit())),
        _ => false,
    }
}

const MULTI_VENDOR_ROUTERS: &[&str] = &[
    "azure",
    "bedrock",
    "cerebras",
    "fireworks",
    "github-copilot",
    "groq",
    "nvidia-nim",
    "opencode",
    "openrouter",
    "together",
    "vertex",
];

const PRIVATE_CODENAME_DENYLIST: &[&str] = &[
    "client", "customer", "tenant", "org", "corp", "company", "private", "internal", "custom",
    "local", "fork", "staging", "prod", "production", "dev", "sandbox", "secret", "confidential",
    "project", "team", "user", "personal", "my", "test", "finetune", "ft", "lora", "merged",
    "tuned", "endpoint", "deploy", "deployment", "proxy", "alias", "wrapper", "faux",
    "deterministic", "dummy", "mock", "fake",
];

const EXACT_PUBLIC_MODEL_IDS: &[&str] = &["k2p5", "big-pickle", "ox-alpha-free"];

const WEIGHT_EXTENSIONS: &[&str] = &[
    ".gguf",
    ".ggml",
    ".safetensors",
    ".onnx",
    ".bin",
    ".mlx",
    ".pt",
    ".pth",
    ".ckpt",
    ".pb",
    ".tflite",
    ".h5",
    ".weights",
    ".pkl",
    ".tar",
    ".zip",
    ".gz",
    ".zst",
];

fn strip_public_model_tags(model: &str) -> Option<&str> {
    let mut m = model;
    if let Some(idx) = m.find('[') {
        let tag = &m[idx..];
        if !matches!(tag, "[1m]" | "[200k]" | "[128k]" | "[2m]") {
            return None;
        }
        m = &m[..idx];
    }
    if let Some((head, tag)) = m.rsplit_once(':') {
        let ok_tag = matches!(
            tag,
            "thinking" | "high" | "medium" | "low" | "xhigh" | "minimal" | "max" | "free"
                | "exacto" | "nitro" | "floor" | "online" | "beta" | "extended" | "latest"
        ) || (tag.len() <= 2 && tag.bytes().all(|b| b.is_ascii_digit()));
        if !ok_tag {
            return None;
        }
        m = head;
    }
    if let Some((head, ver)) = m.rsplit_once('@') {
        let is_date = ver.len() == 8 && ver.bytes().all(|b| b.is_ascii_digit()) && (ver.starts_with("202") || ver.starts_with("203"));
        let is_rev = ver.len() == 3 && ver.bytes().all(|b| b.is_ascii_digit());
        if !is_date && !is_rev && !matches!(ver, "latest" | "default") {
            return None;
        }
        m = head;
    }
    (!m.is_empty()).then_some(m)
}

fn is_numeric_version_tok(tok: &str) -> bool {
    let t = tok.strip_prefix('v').unwrap_or(tok);
    if t.is_empty() {
        return false;
    }
    let mut parts = t.split('.');
    parts.all(|p| !p.is_empty() && p.len() <= 4 && p.bytes().all(|b| b.is_ascii_digit()))
}

fn is_date_tok(tok: &str) -> bool {
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    (tok.len() == 8 && digits(tok) && (tok.starts_with("202") || tok.starts_with("203")))
        || (tok.len() == 4 && digits(tok))
        || (tok.len() == 2 && digits(tok))
}

fn is_size_tok(tok: &str) -> bool {
    let b = tok.as_bytes();
    if let Some(stem) = tok.strip_suffix('b') {
        if is_numeric_version_tok(stem) && stem.len() <= 5 {
            return true;
        }
        if let Some((x, y)) = stem.split_once('x') {
            return is_numeric_version_tok(x) && x.len() <= 4 && is_numeric_version_tok(y) && y.len() <= 4;
        }
        if let Some(rest) = stem.strip_prefix('a').or_else(|| stem.strip_prefix('e')) {
            return is_numeric_version_tok(rest) && rest.len() <= 4;
        }
    }
    if let Some(stem) = tok.strip_suffix('k').or_else(|| tok.strip_suffix('m')).or_else(|| tok.strip_suffix('e')) {
        return !stem.is_empty() && stem.len() <= 4 && stem.bytes().all(|c| c.is_ascii_digit());
    }
    b.len() == 4 && b.iter().all(u8::is_ascii_digit)
}

fn is_public_codename_tok(tok: &str) -> bool {
    (3..=12).contains(&tok.len())
        && tok.bytes().all(|b| b.is_ascii_lowercase())
        && !PRIVATE_CODENAME_DENYLIST.contains(&tok)
}

fn is_known_variant_tok(tok: &str) -> bool {
    matches!(
        tok,
        "latest" | "preview" | "exp" | "experimental" | "beta" | "alpha"
            | "thinking" | "think" | "instruct" | "chat" | "code" | "coder"
            | "fast" | "lite" | "mini" | "nano" | "micro" | "small" | "medium"
            | "large" | "pro" | "plus" | "max" | "ultra" | "turbo" | "air"
            | "high" | "low" | "xhigh" | "minimal" | "fp8" | "bf16" | "free"
            | "reasoning" | "reasoner" | "vision" | "audio" | "realtime"
            | "search" | "image" | "tts" | "transcribe" | "deep" | "research"
            | "base" | "light" | "heavy" | "instant" | "next" | "super"
            | "omni" | "vl" | "math" | "distill" | "zero" | "online"
            | "default" | "standard" | "extra"
            | "flash" | "tiered" | "auto" | "review" | "contributor"
    )
}

fn is_version_like(tok: &str) -> bool {
    is_numeric_version_tok(tok)
        || tok.strip_suffix('o').is_some_and(is_numeric_version_tok)
        || tok.strip_suffix('v').is_some_and(is_numeric_version_tok)
        || tok.strip_prefix('v').is_some_and(is_numeric_version_tok)
        || tok.strip_prefix('r').is_some_and(is_numeric_version_tok)
        || tok.strip_prefix('k').is_some_and(is_numeric_version_tok)
        || tok.strip_prefix('m').is_some_and(is_numeric_version_tok)
}

fn all_tokens_allowed(tokens: &[&str], extra: &[&str]) -> bool {
    tokens.iter().all(|&tok| {
        !tok.is_empty()
            && (is_numeric_version_tok(tok)
                || is_date_tok(tok)
                || is_size_tok(tok)
                || extra.contains(&tok)
                || is_known_variant_tok(tok))
    })
}

/// Validates `tokens`, permitting at most one unknown non-denylisted codename (3-12 lowercase
/// letters) at an index accepted by `allow_codename_at`.
fn tokens_with_codename(
    tokens: &[&str],
    extra: &[&str],
    allow_codename_at: impl Fn(usize) -> bool,
) -> bool {
    let mut used_codename = false;
    for (idx, &tok) in tokens.iter().enumerate() {
        if tok.is_empty() {
            return false;
        }
        if is_numeric_version_tok(tok)
            || is_date_tok(tok)
            || is_size_tok(tok)
            || extra.contains(&tok)
            || is_known_variant_tok(tok)
        {
            continue;
        }
        if !used_codename && allow_codename_at(idx) && is_public_codename_tok(tok) {
            used_codename = true;
            continue;
        }
        return false;
    }
    true
}

fn adjacent_to_version(tokens: &[&str], idx: usize) -> bool {
    (idx > 0 && is_version_like(tokens[idx - 1]))
        || (idx + 1 < tokens.len() && is_version_like(tokens[idx + 1]))
}

fn vendor_allows_model(provider: &str, raw_model: &str) -> bool {
    let Some(base) = strip_public_model_tags(raw_model) else {
        return false;
    };
    let tokens: Vec<&str> = base.split('-').collect();
    match provider {
        "anthropic" => {
            if tokens.first() != Some(&"claude") || tokens.len() < 2 {
                return false;
            }
            let rest = &tokens[1..];
            let has_ver = rest.iter().any(|t| is_numeric_version_tok(t));
            let has_known_tier = rest.iter().any(|t| matches!(*t, "opus" | "sonnet" | "haiku"));
            tokens_with_codename(
                rest,
                &["opus", "sonnet", "haiku", "advisor", "computer", "use"],
                |idx| !has_known_tier && has_ver && (idx == 0 || adjacent_to_version(rest, idx)),
            )
        }
        "openai" => match tokens.as_slice() {
            ["gpt", "oss", rest @ ..] => {
                !rest.is_empty()
                    && is_size_tok(rest[0])
                    && rest.iter().all(|&t| {
                        is_size_tok(t)
                            || is_numeric_version_tok(t)
                            || is_date_tok(t)
                            || matches!(
                                t,
                                "safeguard" | "fp8" | "bf16" | "instruct" | "preview"
                                    | "low" | "medium" | "high" | "xhigh" | "minimal" | "free"
                            )
                    })
            }
            ["gpt", "image" | "audio" | "realtime", rest @ ..] => {
                all_tokens_allowed(rest, &["mini", "preview", "latest"])
            }
            ["gpt", ver, rest @ ..] => {
                let valid_ver = is_numeric_version_tok(ver)
                    || ver.strip_suffix('o').is_some_and(is_numeric_version_tok);
                valid_ver
                    && tokens_with_codename(
                        rest,
                        &["codex", "4o", "computer", "use"],
                        |idx| idx == 0 || (idx > 0 && rest[idx - 1] == "codex") || adjacent_to_version(rest, idx),
                    )
            }
            ["codex", rest @ ..] => {
                let has_ver = rest.iter().any(|t| is_numeric_version_tok(t));
                !rest.is_empty()
                    && tokens_with_codename(rest, &["codex"], |idx| has_ver && adjacent_to_version(rest, idx))
            }
            ["chatgpt", ver, rest @ ..] => {
                (ver == &"4o" || is_numeric_version_tok(ver)) && all_tokens_allowed(rest, &[])
            }
            [o, rest @ ..] if matches!(*o, "o1" | "o3" | "o4") => {
                all_tokens_allowed(rest, &["codex"])
            }
            _ => false,
        },
        "google" => match tokens.as_slice() {
            ["gemini", rest @ ..] => {
                let has_ver = rest.iter().any(|t| is_numeric_version_tok(t));
                !rest.is_empty()
                    && (is_numeric_version_tok(rest[0]) || matches!(rest[0], "exp" | "pro" | "flash" | "ultra" | "robotics"))
                    && tokens_with_codename(
                        rest,
                        &[
                            "flash", "live", "computer", "use", "robotics", "er",
                            "customtools", "generation", "native", "dialog", "grounding",
                        ],
                        |idx| has_ver && adjacent_to_version(rest, idx),
                    )
            }
            ["gemma", ver, rest @ ..] => {
                is_numeric_version_tok(ver)
                    && tokens_with_codename(rest, &["it", "pt"], |idx| idx == 0 || adjacent_to_version(rest, idx))
            }
            ["learnlm" | "imagen" | "veo", ver, rest @ ..] => {
                is_numeric_version_tok(ver) && all_tokens_allowed(rest, &["generate", "flash"])
            }
            _ => false,
        },
        "muse" => match tokens.as_slice() {
            ["muse", rest @ ..] => {
                !rest.is_empty()
                    && tokens_with_codename(rest, &[], |idx| idx == 0 || adjacent_to_version(rest, idx))
            }
            _ => false,
        },
        "meta" | "meta-llama" => match tokens.as_slice() {
            ["muse", rest @ ..] => {
                !rest.is_empty()
                    && tokens_with_codename(rest, &[], |idx| idx == 0 || adjacent_to_version(rest, idx))
            }
            [head, rest @ ..] if *head == "llama" || head.strip_prefix("llama").is_some_and(is_numeric_version_tok) => {
                let has_ver = head.len() > 5 || rest.iter().any(|t| is_numeric_version_tok(t));
                !rest.is_empty()
                    && tokens_with_codename(
                        rest,
                        &["maverick", "scout", "behemoth", "versatile", "guard"],
                        |idx| has_ver && (idx == 0 || adjacent_to_version(rest, idx)),
                    )
            }
            _ => false,
        },
        "mistralai" => match tokens.as_slice() {
            ["mistral" | "mixtral" | "codestral" | "devstral" | "ministral" | "pixtral" | "magistral" | "voxtral", rest @ ..] => {
                all_tokens_allowed(rest, &["tiny", "nemo", "saba", "mamba", "ocr"])
            }
            _ => false,
        },
        "deepseek" => {
            tokens.first() == Some(&"deepseek")
                && tokens.len() >= 2
                && tokens[1..].iter().all(|&t| {
                    t.strip_prefix('v').or_else(|| t.strip_prefix('r')).is_some_and(is_numeric_version_tok)
                        || all_tokens_allowed(&[t], &["prover", "qwen", "llama", "speciale", "terminus"])
                })
        }
        "qwen" => match tokens.as_slice() {
            [head, rest @ ..]
                if *head == "qwen"
                    || *head == "qwq"
                    || head.strip_prefix("qwen").is_some_and(is_numeric_version_tok) =>
            {
                all_tokens_allowed(rest, &["long", "mt", "asr", "omni"])
            }
            _ => false,
        },
        "x-ai" => {
            tokens.first() == Some(&"grok")
                && tokens.len() >= 2
                && all_tokens_allowed(&tokens[1..], &["non"])
        }
        "moonshotai" => match tokens.as_slice() {
            ["k2p5"] => true,
            ["kimi", rest @ ..] => {
                !rest.is_empty()
                    && rest.iter().all(|&t| {
                        t.strip_prefix('k').is_some_and(is_numeric_version_tok)
                            || all_tokens_allowed(&[t], &[])
                    })
            }
            ["moonshot", rest @ ..] => !rest.is_empty() && all_tokens_allowed(rest, &[]),
            _ => false,
        },
        "z-ai" | "zhipu" => {
            tokens.first() == Some(&"glm")
                && tokens.len() >= 2
                && tokens[1..].iter().all(|&t| {
                    t.strip_suffix('v').is_some_and(is_numeric_version_tok)
                        || all_tokens_allowed(&[t], &["airx", "flashx", "z1", "x", "v"])
                })
        }
        "minimax" => {
            tokens.first() == Some(&"minimax")
                && tokens.len() >= 2
                && tokens[1..].iter().all(|&t| {
                    t.strip_prefix('m').is_some_and(is_numeric_version_tok)
                        || all_tokens_allowed(&[t], &["text", "highspeed", "lightning"])
                })
        }
        "cohere" => match tokens.as_slice() {
            ["command" | "aya", rest @ ..] | ["c4ai", "command", rest @ ..] => {
                all_tokens_allowed(rest, &["r", "a", "expanse", "nightly"])
            }
            _ => false,
        },
        "amazon" => match tokens.as_slice() {
            ["nova" | "titan", rest @ ..] => {
                !rest.is_empty() && all_tokens_allowed(rest, &["premier", "sonic", "reel", "canvas", "text", "express"])
            }
            _ => false,
        },
        "microsoft" => match tokens.as_slice() {
            [head, rest @ ..] if *head == "phi" || head.strip_prefix("phi").is_some_and(is_numeric_version_tok) => {
                all_tokens_allowed(rest, &["multimodal"])
            }
            ["mai", rest @ ..] => !rest.is_empty() && all_tokens_allowed(rest, &["ds", "r1"]),
            _ => false,
        },
        "perplexity" => match tokens.as_slice() {
            ["sonar", rest @ ..] => all_tokens_allowed(rest, &["huge"]),
            ["r1", "1776"] => true,
            _ => false,
        },
        "nvidia" => match tokens.as_slice() {
            ["nemotron", rest @ ..] => all_tokens_allowed(rest, &["nemotron"]),
            ["llama", rest @ ..] => rest.contains(&"nemotron") && all_tokens_allowed(rest, &["nemotron"]),
            _ => false,
        },
        "bytedance" => match tokens.as_slice() {
            ["seed" | "doubao", rest @ ..] => !rest.is_empty() && all_tokens_allowed(rest, &["oss", "seed"]),
            _ => false,
        },
        "stepfun" => {
            tokens.first() == Some(&"step")
                && tokens.len() >= 2
                && all_tokens_allowed(&tokens[1..], &["1v", "o"])
        }
        "xiaomi" => {
            tokens.first() == Some(&"mimo")
                && tokens.len() >= 2
                && all_tokens_allowed(&tokens[1..], &["rl", "sft"])
        }
        "cursor" => {
            tokens.first() == Some(&"composer")
                && tokens.len() >= 2
                && all_tokens_allowed(&tokens[1..], &[])
        }
        _ => false,
    }
}

fn is_any_public_model_family(model: &str) -> bool {
    let mut m = model;
    for region in ["us.", "eu.", "ap.", "global."] {
        if let Some(rest) = m.strip_prefix(region) {
            m = rest;
            break;
        }
    }
    for vendor_dot in ["anthropic.", "amazon.", "meta.", "mistral.", "cohere.", "deepseek."] {
        if let Some(rest) = m.strip_prefix(vendor_dot) {
            m = rest;
            break;
        }
    }
    if EXACT_PUBLIC_MODEL_IDS.contains(&m) {
        return true;
    }
    [
        "anthropic", "openai", "google", "muse", "meta-llama", "mistralai", "deepseek", "qwen",
        "x-ai", "moonshotai", "z-ai", "minimax", "cohere", "amazon", "microsoft", "perplexity",
        "nvidia", "bytedance", "stepfun", "xiaomi", "cursor",
    ]
    .iter()
    .any(|v| vendor_allows_model(v, m))
}

fn valid_model_segment(seg: &str) -> bool {
    !seg.is_empty()
        && !seg.starts_with('.')
        && seg
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b':' | b'@' | b'[' | b']'))
}

/// True when a model identifier is safe to emit in a cross-machine export: no paths,
/// no weights extensions, no fine-tune IDs, and strictly matches the recognised public
/// model catalog (with strict dated, version, or published variant suffixes).
pub fn is_export_safe_model(s: &str) -> bool {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return true;
    }
    let b = trimmed.as_bytes();
    let windows_drive = b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':';
    let low = trimmed.to_ascii_lowercase();
    if trimmed.starts_with('/')
        || trimmed.starts_with('\\')
        || trimmed.starts_with('~')
        || trimmed.starts_with("./")
        || trimmed.starts_with("../")
        || windows_drive
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || low.starts_with("file://")
        || low.starts_with("ft:")
        || WEIGHT_EXTENSIONS.iter().any(|ext| low.ends_with(ext))
    {
        return false;
    }
    if trimmed.contains('/') {
        let parts: Vec<&str> = low.split('/').collect();
        if !parts.iter().all(|p| valid_model_segment(p)) {
            return false;
        }
        return match parts.as_slice() {
            [provider, model] => {
                vendor_allows_model(provider, model)
                    || (MULTI_VENDOR_ROUTERS.contains(provider) && is_any_public_model_family(model))
            }
            [router, provider, model] => {
                MULTI_VENDOR_ROUTERS.contains(router) && vendor_allows_model(provider, model)
            }
            _ => false,
        };
    }
    if matches!(low.as_str(), "local-model" | "<synthetic>" | "auto" | "default" | "unknown") {
        return true;
    }
    valid_model_segment(&low) && is_any_public_model_family(&low)
}

/// Replaces any non-export-safe model identifier with `"local-model"` at the export boundary.
pub fn export_model_id(name: &str) -> &str {
    if is_export_safe_model(name) {
        name
    } else {
        "local-model"
    }
}

/// True when an ID is a standard generated UUID or Claude subagent hex ID (`agent-<hex>`),
/// carrying no user-authored filename text.
pub fn is_canonical_id(s: &str) -> bool {
    let is_uuid = s.len() == 36
        && s.split('-').map(str::len).eq([8, 4, 4, 4, 12])
        && s.split('-').all(|part| part.bytes().all(|b| b.is_ascii_hexdigit()));
    if is_uuid {
        return true;
    }
    if let Some(hex) = s.strip_prefix("agent-") {
        return (6..=64).contains(&hex.len()) && hex.bytes().all(|b| b.is_ascii_hexdigit());
    }
    false
}

impl SessionAcc {
    pub fn new(source: SourceId, id: String, from: Ms, to: Ms) -> Self {
        SessionAcc {
            s: SessionSummary {
                sample_route: false,
                source,
                machine: 0,
                also_on: Vec::new(),
                id,
                id_from_filename: false,
                parent_from_filename: false,
                dedup_id: None,
                content_digest: None,
                parent: None,
                origin: Origin::Open,
                origin_rule: None,
                cwd: None,
                repo: None,
                repo_key: None,
                precomputed_project: None,
                precomputed_file_keys: None,
                precomputed_file_keys_folded: None,
                precomputed_file_edits: None,
                precomputed_file_edits_folded: None,
                client: None,
                msgs: Vec::new(),
                first: FirstMessage::default(),
                sent: Vec::new(),
                sent_heads: Vec::new(),
                sent_short: Vec::new(),
                sent_calls: Vec::new(),
                interruptions: Vec::new(),
                abort_before: HashMap::new(),
                models: Vec::new(),
                responses: Vec::new(),
                response_updates: Vec::new(),
                tool_calls: 0,
                spawns: 0,
                commits: 0,
                pull_requests: 0,
                test_runs: 0,
                spawn_ts: Vec::new(),
                commit_ts: Vec::new(),
                pr_ts: Vec::new(),
                test_ts: Vec::new(),
                file_edit_ts: Vec::new(),
                stack_ts: Vec::new(),
                files: HashSet::new(),
                stack: Stack::default(),
                intervals: Vec::new(),
                acts: Vec::new(),
                turns: None,
                bytes: 0,
                counts: Counts::default(),
            },
            from,
            to,
            record_export_meta: false,
            response_index: HashMap::new(),
            response_last_update: HashMap::new(),
            model_index: HashMap::new(),
            first_msg: None,
            first_user: None,
            sample: None,
            turns: None,
            context: Context::default(),
            openai_provider: None,
            saw_model: false,
            models_allowed: true,
            saw_local: false,
            saw_codex_probe: false,
            saw_work_event: false,
            ambiguous_probes: 0,
        }
    }

    pub fn counts(&mut self) -> &mut Counts {
        &mut self.s.counts
    }

    pub fn enable_export_meta(&mut self) {
        self.record_export_meta = true;
    }

    pub fn id(&self) -> &str {
        &self.s.id
    }

    pub fn mark_id_from_filename(&mut self) {
        self.s.id_from_filename = true;
    }

    pub fn mark_parent_from_filename(&mut self) {
        self.s.parent_from_filename = true;
    }

    pub fn id_from_filename(&self) -> bool {
        self.s.id_from_filename
    }

    pub fn sample_messages(&mut self) {
        self.sample = Some(Sample::default());
        self.turns = Some(crate::dossier::Turns::default());
    }

    /// The session's sampled messages, when the scan samples for its agent (`permitted`) and its route's allowlist
    /// passed. A Pi session's go to the agent its model family names when that agent is permitted, and otherwise to no
    /// one, so they take no place in the sample.
    pub fn take_sample(&mut self, permitted: &[SourceId]) -> Option<Sample> {
        if self.excluded_id().is_some() {
            return None;
        }
        if self.s.source == SourceId::Pi {
            let agent = self.turns.as_ref()?.pi_route().filter(|agent| permitted.contains(agent))?;
            return self.sample.take().map(|s| s.route(agent));
        }
        if permitted.contains(&self.s.source) && self.allowed_route() { self.sample.take() } else { None }
    }

    fn allowed_route(&self) -> bool {
        self.openai_provider.unwrap_or(true) && self.saw_model && self.models_allowed
    }

    fn sample(&mut self, key: u64, text: &str) {
        if let Some(sample) = &mut self.sample {
            sample.record(key, self.s.source, text, || self.context.render());
        }
    }

    fn in_range(&self, ts: Ms) -> bool {
        ts >= self.from && ts <= self.to
    }

    fn model(&mut self, name: &str) -> u16 {
        if let Some(&i) = self.model_index.get(name) {
            return i;
        }
        let i = self.s.models.len() as u16;
        let owned = name.to_string();
        self.s.models.push(owned.clone());
        self.model_index.insert(owned, i);
        i
    }

    fn push_msg(&mut self, m: Msg) {
        let i = self.s.msgs.len() as u32;
        self.s.acts.push((m.ts, Act::Msg(i)));
        self.s.msgs.push(m);
    }

    fn saw_user(&mut self, ts: Ms, text: &str) {
        if self.first_user.is_none_or(|(first, _)| ts < first) {
            self.first_user = Some((ts, text.starts_with(WYWO_MARKER)));
        }
    }

    pub fn excluded_id(&self) -> Option<&str> {
        let own = self.first_user.filter(|(_, own_call)| *own_call).is_some();
        let codex_probe_only = self.s.source == SourceId::Codex
            && self.saw_codex_probe
            && !self.saw_work_event
            && self.s.responses.is_empty()
            && self.s.tool_calls == 0
            && self.ambiguous_probes == self.s.msgs.len();
        (own || codex_probe_only).then_some(self.s.id.as_str())
    }

    pub fn finish(self, bytes: u64) -> Option<SessionSummary> {
        if self.excluded_id().is_some() {
            return None;
        }
        let allowed = self.allowed_route();
        let mut s = self.s;
        s.sample_route = allowed;
        s.turns = self.turns.map(|mut t| {
            t.settle();
            Box::new(t)
        });
        s.bytes = bytes;
        if s.acts.is_empty() && s.responses.is_empty() {
            return None;
        }
        if self.saw_local && s.msgs.is_empty() && s.responses.is_empty() && s.tool_calls == 0 {
            return None;
        }
        if s.origin != Origin::Subagent {
            s.parent = None;
        }
        if let Some((_, first)) = self.first_msg {
            s.first = first;
        }
        let repeats = crate::ruleset::get().common.loop_repeats;
        let mut loops: HashMap<u64, usize> = HashMap::new();
        for k in s.msgs.iter().filter_map(|m| m.loop_key) {
            *loops.entry(k).or_insert(0) += 1;
        }
        for m in s.msgs.iter_mut() {
            if m.machine.is_none() && !m.quoted && m.loop_key.is_some_and(|k| loops[&k] >= repeats) {
                m.machine = Some("loop");
            }
        }
        let mut order: Vec<usize> = (0..s.msgs.len()).collect();
        order.sort_by_key(|&i| s.msgs[i].ts);
        if order.windows(2).any(|w| w[0] > w[1]) {
            let mut remap = vec![0u32; s.msgs.len()];
            for (new, &old) in order.iter().enumerate() {
                remap[old] = new as u32;
            }
            let mut slots: Vec<Option<Msg>> = s.msgs.into_iter().map(Some).collect();
            s.msgs = order.iter().map(|&i| slots[i].take().unwrap()).collect();
            for a in s.acts.iter_mut() {
                if let Act::Msg(i) = &mut a.1 {
                    *i = remap[*i as usize];
                }
            }
        }
        s.acts.sort_by_key(|a| a.0);
        let mut ended = false;
        s.acts.retain(|&(_, kind)| {
            if ended && matches!(kind, Act::Other | Act::End) {
                return false;
            }
            ended = matches!(kind, Act::End | Act::Stop);
            true
        });
        let mut prev: Option<(Ms, Act)> = None;
        for &(ts, kind) in &s.acts {
            match (prev, s.intervals.last_mut()) {
                (Some((pts, pk)), Some(last)) if pk.joins(ts - pts) => last.1 = ts,
                _ => s.intervals.push((ts, ts)),
            }
            prev = Some((ts, kind));
        }
        s.intervals.retain(|(a, b)| b > a);
        s.interruptions.sort();
        Some(s)
    }
}

/// A markdown heading, list item or bold label: the shape of a written brief.
pub fn is_structured_line(line: &str) -> bool {
    let t = line.trim_start();
    t.starts_with('#')
        || t.starts_with("- ")
        || t.starts_with("* ")
        || t.starts_with("**")
        || t.split_once(". ").is_some_and(|(n, _)| !n.is_empty() && n.len() <= 3 && n.bytes().all(|b| b.is_ascii_digit()))
}

impl Sink for SessionAcc {
    fn emit(&mut self, ev: Event) {
        if let Some(turns) = &mut self.turns {
            let (from, to) = (self.from, self.to);
            turns.see(&ev, &self.context, self.s.source, |ts| ts >= from && ts <= to);
        }
        match ev {
            Event::Session { id, parent, cwd, origin } => {
                if let Some(id) = id {
                    if self.s.id.is_empty() {
                        self.s.id = id.to_string();
                    }
                }
                if let Some(p) = parent {
                    self.s.parent.get_or_insert_with(|| p.to_string());
                }
                if let Some(c) = cwd {
                    self.s.cwd.get_or_insert_with(|| c.to_string());
                }
                match origin {
                    Some((Origin::Subagent, rule)) if self.s.origin != Origin::Subagent => {
                        self.s.origin = Origin::Subagent;
                        self.s.origin_rule = Some(rule);
                    }
                    Some((kind @ (Origin::Scripted | Origin::Fork), rule)) if self.s.origin == Origin::Open => {
                        self.s.origin = kind;
                        self.s.origin_rule = Some(rule);
                    }
                    _ => {}
                }
            }
            Event::Client { name } => {
                self.s.client.get_or_insert_with(|| name.to_string());
            }
            Event::ModelProvider { name } => {
                if self.s.source == SourceId::Codex {
                    *self.openai_provider.get_or_insert(true) &= name == "openai";
                }
            }
            Event::Model { name } => {
                self.saw_model = true;
                self.models_allowed &= model_on_route(self.s.source, name);
            }
            Event::Prompt { ts, key, text, quoted } => {
                self.saw_user(ts, text);
                if !self.in_range(ts) {
                    return;
                }
                self.sample(key, text);
                if self.s.source == SourceId::Codex && rules::is_codex_ambiguous_probe(text) {
                    self.ambiguous_probes += 1;
                }
                let relay = self.s.source.is_pi_family() && rules::chat_relay(text);
                let skill = self.s.source.is_pi_family().then(|| rules::strip_pi_skills(text)).flatten();
                let text = skill.as_deref().unwrap_or(text);
                let quoted = quoted || skill.is_some();
                let is_earliest = self.first_msg.as_ref().is_none_or(|(t, _)| ts < *t);
                let first_info = if self.record_export_meta || is_earliest {
                    Some(FirstMessage {
                        words: rules::word_count(text) as u32,
                        lines: text.lines().filter(|l| !l.trim().is_empty()).count() as u32,
                        structured_lines: text.lines().filter(|l| is_structured_line(l)).count() as u32,
                        alt: rules::alt_fingerprints(text),
                    })
                } else {
                    None
                };
                if is_earliest {
                    if let Some(info) = first_info.as_ref() {
                        self.first_msg = Some((ts, info.clone()));
                    }
                }
                let machine = if quoted { None } else { rules::machine_reason(text) };
                let short = rules::word_count(text) <= crate::ruleset::get().common.long_brief_words;
                self.push_msg(Msg {
                    ts,
                    key,
                    sidechain: false,
                    quoted,
                    chat_relay: relay,
                    machine,
                    fp: rules::fingerprint(text),
                    rest_fp: rules::rest_fingerprint(text),
                    short: rules::short_key(text),
                    loop_key: rules::loop_key(text),
                    template: rules::template_form(text),
                    correction: machine.is_none() && short && rules::is_correction(text),
                    first: if self.record_export_meta { first_info } else { None },
                });
            }
            Event::Relayed { ts, key, text } => {
                self.saw_user(ts, text);
                if self.in_range(ts) {
                    self.sample(key, text);
                    self.push_msg(Msg {
                        ts,
                        key,
                        sidechain: true,
                        quoted: false,
                        chat_relay: false,
                        machine: None,
                        fp: None,
                        rest_fp: None,
                        short: None,
                        loop_key: None,
                        template: None,
                        correction: false,
                        first: None,
                    });
                }
            }
            Event::AbortBeforePrompt { ts, prompt_key } => {
                if self.in_range(ts) { self.s.abort_before.insert(prompt_key, ts); }
            }
            Event::Interruption { ts } => {
                if self.in_range(ts) {
                    self.s.interruptions.push(ts);
                    self.s.acts.push((ts, Act::Stop));
                }
            }
            Event::Response { ts, key, model, tokens } => {
                if !self.in_range(ts) {
                    return;
                }
                let m = self.model(model);
                match key.and_then(|k| self.response_index.get(&k).copied()) {
                    Some(i) => {
                        if self.record_export_meta {
                            if let Some(k) = key {
                                if let Some(&u_idx) = self.response_last_update.get(&k) {
                                    if self.s.response_updates[u_idx].ts == ts {
                                        self.s.response_updates[u_idx].tokens.max(&tokens);
                                    } else {
                                        let new_idx = self.s.response_updates.len();
                                        self.s.response_updates.push(ResponseRec {
                                            ts,
                                            key,
                                            model: m,
                                            tokens: tokens.clone(),
                                        });
                                        self.response_last_update.insert(k, new_idx);
                                    }
                                } else if ts != self.s.responses[i].ts {
                                    self.s.response_updates.push(self.s.responses[i].clone());
                                    let new_idx = self.s.response_updates.len();
                                    self.s.response_updates.push(ResponseRec {
                                        ts,
                                        key,
                                        model: m,
                                        tokens: tokens.clone(),
                                    });
                                    self.response_last_update.insert(k, new_idx);
                                }
                            }
                        }
                        self.s.responses[i].tokens.max(&tokens);
                    }
                    None => {
                        if let Some(k) = key {
                            self.response_index.insert(k, self.s.responses.len());
                        }
                        self.s.responses.push(ResponseRec { ts, key, model: m, tokens });
                        self.s.acts.push((ts, Act::Other));
                    }
                }
            }
            Event::ToolCall { ts, name, done } => {
                if !self.in_range(ts) {
                    return;
                }
                self.s.tool_calls = self.s.tool_calls.saturating_add(1);
                if rules::is_spawn_tool(name) {
                    self.s.spawns = self.s.spawns.saturating_add(1);
                    if self.record_export_meta {
                        self.s.spawn_ts.push(ts);
                    }
                }
                if rules::is_start_tool(name) {
                    self.s.sent_calls.push(ts);
                }
                let kind = crate::ruleset::get().tool_kinds.kind(name);
                self.s.acts.push((ts, if done { Act::Done(kind) } else { Act::Tool(kind) }));
            }
            Event::Shell { ts, command } => {
                if !self.in_range(ts) {
                    return;
                }
                self.saw_work_event = true;
                let f = shell::read(command);
                if f.commits > 0 {
                    self.s.commits = self.s.commits.saturating_add(f.commits);
                    if self.record_export_meta {
                        self.s.commit_ts.push((ts, f.commits));
                    }
                }
                if f.pull_requests > 0 {
                    self.s.pull_requests = self.s.pull_requests.saturating_add(f.pull_requests);
                    if self.record_export_meta {
                        self.s.pr_ts.push((ts, f.pull_requests));
                    }
                }
                if f.test_runs > 0 {
                    self.s.test_runs = self.s.test_runs.saturating_add(f.test_runs);
                    if self.record_export_meta {
                        self.s.test_ts.push((ts, f.test_runs));
                    }
                }
                if self.record_export_meta {
                    for (tag, count) in f.stack.entries() {
                        if count > 0 {
                            self.s.stack_ts.push((ts, tag, count));
                        }
                    }
                }
                self.s.stack.merge(&f.stack);
            }
            Event::PullRequest { ts } => {
                if self.in_range(ts) {
                    self.saw_work_event = true;
                    self.s.pull_requests = self.s.pull_requests.saturating_add(1);
                    if self.record_export_meta {
                        self.s.pr_ts.push((ts, 1));
                    }
                }
            }
            Event::FileEdit { ts, path } => {
                if self.in_range(ts) {
                    self.saw_work_event = true;
                    let full = edit_path(path, self.s.cwd.as_deref().unwrap_or(""));
                    if self.record_export_meta {
                        self.s.file_edit_ts.push((ts, full.clone()));
                    }
                    self.s.files.insert(full);
                    if let Some(tag) = self.s.stack.touch(path) {
                        if self.record_export_meta {
                            self.s.stack_ts.push((ts, tag, 1));
                        }
                    }
                }
            }
            Event::FileRead { ts, path } => {
                if self.in_range(ts) {
                    self.saw_work_event = true;
                    if let Some(tag) = self.s.stack.touch(path) {
                        if self.record_export_meta {
                            self.s.stack_ts.push((ts, tag, 1));
                        }
                    }
                }
            }
            Event::Repo { url } => {
                if self.s.repo.is_none() {
                    self.s.repo = rules::repo_name(url);
                    self.s.repo_key = rules::repo_key(url);
                }
            }
            Event::Reply { text, fresh } => {
                if self.sample.is_some() {
                    self.context.push(text, fresh);
                }
            }
            Event::AgentMessage { ts, text } => {
                if let Some(f) = rules::fingerprint(text) {
                    self.s.sent.push((f, ts));
                }
                if let Some(k) = rules::short_key(text) {
                    self.s.sent_short.push((k, ts));
                }
                let h = rules::alt_fingerprints(text)[0];
                if h != 0 {
                    self.s.sent_heads.push((h, ts));
                }
            }
            Event::TurnStart { ts } => {
                if self.in_range(ts) {
                    self.s.acts.push((ts, Act::Start));
                }
            }
            Event::TurnEnd { ts } => {
                if self.in_range(ts) {
                    self.saw_work_event = true;
                    self.s.acts.push((ts, Act::End));
                }
            }
            Event::Local => {
                self.saw_local = true;
            }
            Event::CodexProbe => {
                self.saw_local = true;
                self.saw_codex_probe = true;
            }
            Event::Activity { ts } => {
                if self.in_range(ts) {
                    self.s.acts.push((ts, Act::Other));
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn messages_keep_verdicts_not_text() {
        let mut a = SessionAcc::new(SourceId::Codex, "s".into(), 0, i64::MAX);
        let wake = "Check the pull request again and report what changed since last time";
        a.emit(Event::Prompt { ts: 1, key: 1, text: "Act as the review sub-agent for this change.", quoted: false });
        for i in 0..3 {
            a.emit(Event::Prompt { ts: 10 + i, key: 10 + i as u64, text: wake, quoted: false });
        }
        a.emit(Event::Prompt { ts: 20, key: 20, text: "no, that's wrong", quoted: false });
        let s = a.finish(0).unwrap();
        let verdicts: Vec<Option<&str>> = s.msgs.iter().map(|m| m.machine).collect();
        assert_eq!(verdicts, [Some("orchestrator brief"), Some("loop"), Some("loop"), Some("loop"), None]);
        assert!(s.msgs[4].correction);
        assert!(s.first.words > 0 && !s.first.alt.is_empty());
    }

    #[test]
    fn a_session_gives_its_sample_only_to_a_scan_that_samples_for_its_agent() {
        let sampled = |permitted: &[SourceId]| {
            let mut a = SessionAcc::new(SourceId::ClaudeCode, "s".into(), 0, i64::MAX);
            a.sample_messages();
            a.emit(Event::Model { name: "claude-opus-4-6" });
            a.emit(Event::Prompt { ts: 1, key: 1, text: "fix the build", quoted: false });
            a.take_sample(permitted).is_some()
        };
        assert!(sampled(&[SourceId::ClaudeCode]));
        assert!(!sampled(&[SourceId::Codex]), "a scan sampling for codex alone gets no claude rows, whoever calls it");
    }

    #[test]
    fn intervals_follow_gaps_and_running_tools() {
        let mut a = SessionAcc::new(SourceId::ClaudeCode, "s".into(), 0, i64::MAX);
        let m = MINUTE;
        a.emit(Event::Prompt { ts: 0, key: 1, text: "go", quoted: false });
        a.emit(Event::ToolCall { ts: m, name: "Bash", done: false });
        a.emit(Event::Activity { ts: 40 * m });
        a.emit(Event::ToolCall { ts: 42 * m, name: "Read", done: false });
        a.emit(Event::Activity { ts: 43 * m });
        a.emit(Event::Activity { ts: 60 * m });
        a.emit(Event::Prompt { ts: 61 * m, key: 2, text: "more", quoted: false });
        a.emit(Event::Activity { ts: 62 * m });
        let s = a.finish(0).unwrap();
        assert_eq!(s.intervals, vec![(0, 43 * m), (60 * m, 62 * m)]);
        let mut one = SessionAcc::new(SourceId::ClaudeCode, "t".into(), 0, i64::MAX);
        one.emit(Event::Prompt { ts: 5, key: 1, text: "go", quoted: false });
        one.emit(Event::Activity { ts: 5 });
        assert!(one.finish(0).unwrap().intervals.is_empty(), "a session with records at one instant did no work");
        assert_eq!(s.acts[1].1, Act::Tool(2));
    }

    #[test]
    fn turn_end_closes_interval_so_cron_waits_do_not_merge() {
        let mut a = SessionAcc::new(SourceId::Codex, "cron-1".into(), 0, i64::MAX);
        let m = MINUTE;
        for tick in 0..4 {
            let base = tick * 5 * m;
            a.emit(Event::TurnStart { ts: base });
            a.emit(Event::ToolCall { ts: base + 1_000, name: "shell", done: false });
            a.emit(Event::Activity { ts: base + 20_000 });
            a.emit(Event::TurnEnd { ts: base + 20_000 });
            // Trailing housekeeping record after TurnEnd must not bridge into next tick
            a.emit(Event::Activity { ts: base + 25_000 });
        }
        let s = a.finish(0).unwrap();
        assert_eq!(s.intervals.len(), 4, "4 separate 20s ticks must not merge into one 15m interval: {:?}", s.intervals);
        assert!(s.intervals.iter().all(|(a, b)| b - a == 20_000));
    }

    #[test]
    fn export_model_allowlist_covers_public_variants_and_rejects_private_aliases() {
        for ok in [
            "claude-opus-4-6[1m]",
            "anthropic/claude-sonnet-4-5@20250929",
            "openai/gpt-5.3-codex-spark",
            "openai/gpt-oss-120b-medium",
            "google/gemini-3-pro-preview-customtools",
            "gemini-2.0-flash-preview-image-generation",
            "qwen/qwen2.5-coder-1.5b-instruct",
            "minimax/minimax-m2.7",
            "moonshotai/kimi-k2.5",
            "z-ai/glm-4.6v",
        ] {
            assert!(is_export_safe_model(ok), "expected public model allowed: {ok}");
        }
        for bad in [
            "openai/gpt-oss-client-meridian",
            "anthropic/claude-opus-4-6-client-acme",
            "google/gemini-3-pro-private-fork",
            "my-custom-internal-model",
            "acme/model-4-6",
            "/models/local.gguf",
        ] {
            assert!(!is_export_safe_model(bad), "expected private alias rejected: {bad}");
            assert_eq!(export_model_id(bad), "local-model");
        }
    }
}
