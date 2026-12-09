//! The internal event stream. Each source adapter turns its raw records into
//! these events; the analysis never sees a source's own format.

use crate::time::Ms;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Hash, PartialOrd, Ord)]
pub enum SourceId {
    ClaudeCode,
    Codex,
    Pi,
    OhMyPi,
    OpenCode,
    Antigravity,
    Cursor,
    GeminiCli,
}

impl SourceId {
    pub const ALL: [Self; 8] = [Self::ClaudeCode, Self::Codex, Self::Pi, Self::OhMyPi, Self::OpenCode, Self::Antigravity, Self::Cursor, Self::GeminiCli];

    pub fn id(self) -> &'static str {
        match self {
            SourceId::ClaudeCode => "claude-code",
            SourceId::Codex => "codex",
            SourceId::Pi => "pi",
            SourceId::OhMyPi => "oh-my-pi",
            SourceId::OpenCode => "opencode",
            SourceId::Antigravity => "antigravity",
            SourceId::Cursor => "cursor",
            SourceId::GeminiCli => "gemini-cli",
        }
    }

    pub fn from_id(id: &str) -> Option<Self> {
        match id {
            "claude-code" => Some(Self::ClaudeCode),
            "codex" => Some(Self::Codex),
            "pi" => Some(Self::Pi),
            "oh-my-pi" => Some(Self::OhMyPi),
            "opencode" => Some(Self::OpenCode),
            "antigravity" => Some(Self::Antigravity),
            "cursor" => Some(Self::Cursor),
            "gemini-cli" => Some(Self::GeminiCli),
            _ => None,
        }
    }

    pub fn is_pi_family(self) -> bool {
        matches!(self, Self::Pi | Self::OhMyPi)
    }
}

/// What a session's own file says about how it started.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Origin {
    /// Nothing in the file: other tiers decide.
    Open,
    Fork,
    /// Another agent started it inside its own session.
    Subagent,
    /// A script or harness drove it (`claude -p`, `codex exec`, a delegation block).
    Scripted,
}

impl Origin {
    pub fn id(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Fork => "fork",
            Self::Subagent => "subagent",
            Self::Scripted => "scripted",
        }
    }

    pub fn from_id(id: &str) -> Option<Self> {
        match id {
            "open" => Some(Self::Open),
            "fork" => Some(Self::Fork),
            "subagent" => Some(Self::Subagent),
            "scripted" => Some(Self::Scripted),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct Tokens {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    /// Part of `output`, reported separately.
    pub reasoning: u64,
}

impl Tokens {
    pub fn add(&mut self, o: &Tokens) {
        self.input = self.input.saturating_add(o.input);
        self.output = self.output.saturating_add(o.output);
        self.cache_read = self.cache_read.saturating_add(o.cache_read);
        self.cache_write = self.cache_write.saturating_add(o.cache_write);
        self.reasoning = self.reasoning.saturating_add(o.reasoning);
    }

    pub fn max(&mut self, o: &Tokens) {
        self.input = self.input.max(o.input);
        self.output = self.output.max(o.output);
        self.cache_read = self.cache_read.max(o.cache_read);
        self.cache_write = self.cache_write.max(o.cache_write);
        self.reasoning = self.reasoning.max(o.reasoning);
    }

    pub fn total(&self) -> u64 {
        self.input
            .saturating_add(self.output)
            .saturating_add(self.cache_read)
            .saturating_add(self.cache_write)
    }

    pub fn is_zero(&self) -> bool {
        self.total() == 0 && self.reasoning == 0
    }
}

pub enum Event<'a> {
    /// Facts about the session; any field may arrive more than once.
    Session {
        id: Option<&'a str>,
        parent: Option<&'a str>,
        cwd: Option<&'a str>,
        /// Who started the session, and the rule that says so.
        origin: Option<(Origin, &'static str)>,
    },
    /// The program that drove the session (an entrypoint or originator).
    Client {
        name: &'a str,
    },
    ModelProvider {
        name: &'a str,
    },
    Model {
        name: &'a str,
    },
    /// A user-role message that reached the model. Who wrote it is decided
    /// later; `quoted` when it opens by quoting an assistant message.
    Prompt {
        ts: Ms,
        key: u64,
        text: &'a str,
        quoted: bool,
    },
    AbortBeforePrompt { ts: Ms, prompt_key: u64 },
    Interruption {
        ts: Ms,
    },
    /// A user-role message in a subagent's own record (a sidechain).
    /// Borrowed text is used only for the wywo marker and the optional sample.
    Relayed {
        ts: Ms,
        key: u64,
        text: &'a str,
    },
    /// One model response. `key` identifies it across files when the same
    /// response is logged more than once.
    Response {
        ts: Ms,
        key: Option<u64>,
        model: &'a str,
        tokens: Tokens,
    },
    /// A tool call. `done` when the record is the call's completion, so
    /// the tool is no longer running.
    ToolCall {
        ts: Ms,
        name: &'a str,
        done: bool,
    },
    Shell {
        ts: Ms,
        command: &'a str,
    },
    /// A tool call that directly opened a pull request (e.g. T3 Code's `pull_request_create`).
    PullRequest {
        ts: Ms,
    },
    FileEdit {
        ts: Ms,
        path: &'a str,
    },
    FileRead {
        ts: Ms,
        path: &'a str,
    },
    /// The remote the session's repository was cloned from.
    Repo {
        url: &'a str,
    },
    /// The agent's own text in its reply, read only for the optional sample.
    /// `fresh` starts a new message; otherwise it is another block of the current one.
    Reply {
        text: &'a str,
        fresh: bool,
    },
    /// Text an agent sent to another session through a tool call.
    AgentMessage {
        ts: Ms,
        text: &'a str,
    },
    /// Explicit start and end of an agent turn, so post-turn idle waits never bridge into a later wake-up.
    TurnStart {
        ts: Ms,
    },
    TurnEnd {
        ts: Ms,
    },
    /// A local command that reached no model.
    Local,
    /// An unmistakable CodexBar PTY probe marker (`tus`, `atus`, `tatus`, `status/status`, `/status`).
    CodexProbe,
    /// Any other timestamped record: the agent or the person was there.
    Activity {
        ts: Ms,
    },
}

pub trait Sink {
    fn emit(&mut self, ev: Event);
}

pub fn hash(s: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in s {
        h ^= b as u64;
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}
