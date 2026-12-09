//! Versioned, privacy-safe session-level export and cross-machine merge.
//!
//! Matches `schema/export.ts` v1. Carries no prompt text, replies, file paths,
//! tool arguments or hostnames. Every path- or text-derived 64-bit hash is keyed
//! with a per-run 128-bit random salt (SipHash-2-4) so exported hashes cannot be
//! reversed by guessing paths or short prompts.

use crate::authorship;
use crate::event::{Origin, SourceId, Tokens};
use crate::history;
use crate::project::{self, canonical_project_key_with, FileIdentity, ProjectRef, Stack};
use crate::ruleset::TOOL_KINDS;
use crate::session::{export_model_id, is_export_safe_model, Act, Counts, FirstMessage, Msg, ResponseRec, SessionSummary};
use crate::t3::{AppRecord, T3Msg, T3Session, Who};
use crate::time::{ymd, Ms};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

pub const EXPORT_SCHEMA_VERSION: u32 = 1;

const MAX_LABEL_LEN: usize = 128;
const MAX_KEY_LEN: usize = 128;
const MAX_ID_LEN: usize = 256;
const MAX_MODEL_LEN: usize = 128;
const MAX_TOKENS_PER_RESPONSE: u64 = 100_000_000_000;
const MAX_COUNT_PER_SESSION: u32 = 10_000_000;
const MAX_STACK_COUNT: u64 = 10_000_000;
const MAX_HOMES_PER_SOURCE: u64 = 10_000;
const MAX_RETENTION_DAYS: u64 = 36_500;
const MAX_BYTES: u64 = 100_000_000_000;
const MAX_FIRST_FIELD: u32 = 1_000_000;
const MAX_SKIPPED_OR_TRUNCATED: u64 = 100_000_000;
const MIN_TS: Ms = -8_640_000_000_000_000;
const MAX_TS: Ms = 8_640_000_000_000_000;

/// Per-run 128-bit random key for keying exported hashes (SipHash-2-4).
#[derive(Clone, Copy)]
pub struct ExportSalt {
    k0: u64,
    k1: u64,
}

impl ExportSalt {
    pub fn from_bytes(b: [u8; 16]) -> Self {
        let k0 = u64::from_le_bytes(b[0..8].try_into().unwrap());
        let k1 = u64::from_le_bytes(b[8..16].try_into().unwrap());
        Self { k0, k1 }
    }

    pub fn from_hex(s: &str) -> Result<Self, String> {
        if s.len() != 32 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("--salt needs exactly 32 hex characters (128 bits)".into());
        }
        let mut out = [0u8; 16];
        for i in 0..16 {
            out[i] = u8::from_str_radix(&s[i * 2..i * 2 + 2], 16)
                .map_err(|_| "--salt needs exactly 32 hex characters (128 bits)".to_string())?;
        }
        Ok(Self::from_bytes(out))
    }

    pub fn random() -> Self {
        Self::from_bytes(random_bytes_16())
    }

    pub fn hash_bytes(&self, domain: &[u8], data: &[u8]) -> u64 {
        let mut s = SipHash24::new(self.k0, self.k1);
        s.write(domain);
        s.write(&[0xff]);
        s.write(data);
        s.finish()
    }

    pub fn hash_u64(&self, domain: &[u8], val: u64) -> u64 {
        self.hash_bytes(domain, &val.to_le_bytes())
    }

    /// Non-secret one-way check value so imports created with a different salt are refused.
    pub fn check_value(&self) -> String {
        hex_u64(self.hash_bytes(b"wywa-salt-check-v1", b"salt-check"))
    }
}

/// Minimal, zero-dependency SipHash-2-4 implementation (128-bit key -> 64-bit PRF output).
pub(crate) struct SipHash24 {
    v0: u64,
    v1: u64,
    v2: u64,
    v3: u64,
    buf: [u8; 8],
    buf_len: usize,
    total_len: usize,
}

impl SipHash24 {
    pub(crate) fn new(k0: u64, k1: u64) -> Self {
        Self {
            v0: k0 ^ 0x736f6d6570736575,
            v1: k1 ^ 0x646f72616e646f6d,
            v2: k0 ^ 0x6c7967656e657261,
            v3: k1 ^ 0x7465646279746573,
            buf: [0; 8],
            buf_len: 0,
            total_len: 0,
        }
    }

    #[inline]
    fn sipround(&mut self) {
        self.v0 = self.v0.wrapping_add(self.v1);
        self.v1 = self.v1.rotate_left(13);
        self.v1 ^= self.v0;
        self.v0 = self.v0.rotate_left(32);
        self.v2 = self.v2.wrapping_add(self.v3);
        self.v3 = self.v3.rotate_left(16);
        self.v3 ^= self.v2;
        self.v0 = self.v0.wrapping_add(self.v3);
        self.v3 = self.v3.rotate_left(21);
        self.v3 ^= self.v0;
        self.v2 = self.v2.wrapping_add(self.v1);
        self.v1 = self.v1.rotate_left(17);
        self.v1 ^= self.v2;
        self.v2 = self.v2.rotate_left(32);
    }

    #[inline]
    fn compress(&mut self, m: u64) {
        self.v3 ^= m;
        self.sipround();
        self.sipround();
        self.v0 ^= m;
    }

    pub(crate) fn write(&mut self, mut bytes: &[u8]) {
        self.total_len = self.total_len.wrapping_add(bytes.len());
        if self.buf_len > 0 {
            let take = (8 - self.buf_len).min(bytes.len());
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&bytes[..take]);
            self.buf_len += take;
            bytes = &bytes[take..];
            if self.buf_len == 8 {
                let m = u64::from_le_bytes(self.buf);
                self.compress(m);
                self.buf_len = 0;
            }
        }
        while bytes.len() >= 8 {
            let m = u64::from_le_bytes(bytes[..8].try_into().unwrap());
            self.compress(m);
            bytes = &bytes[8..];
        }
        if !bytes.is_empty() {
            self.buf[..bytes.len()].copy_from_slice(bytes);
            self.buf_len = bytes.len();
        }
    }

    fn write_u64(&mut self, v: u64) {
        self.write(&v.to_le_bytes());
    }

    fn write_i64(&mut self, v: i64) {
        self.write(&v.to_le_bytes());
    }

    fn write_u32(&mut self, v: u32) {
        self.write(&v.to_le_bytes());
    }

    fn write_str(&mut self, s: &str) {
        self.write_u64(s.len() as u64);
        self.write(s.as_bytes());
    }

    pub(crate) fn finish(mut self) -> u64 {
        let mut b: u64 = ((self.total_len & 0xff) as u64) << 56;
        for i in 0..self.buf_len {
            b |= (self.buf[i] as u64) << (8 * i);
        }
        self.compress(b);
        self.v2 ^= 0xff;
        self.sipround();
        self.sipround();
        self.sipround();
        self.sipround();
        self.v0 ^ self.v1 ^ self.v2 ^ self.v3
    }
}

fn random_bytes_16() -> [u8; 16] {
    #[cfg(unix)]
    if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
        let mut buf = [0u8; 16];
        if f.read_exact(&mut buf).is_ok() {
            return buf;
        }
    }
    static COUNTER: AtomicU64 = AtomicU64::new(1);
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    let c = COUNTER.fetch_add(1, Ordering::Relaxed);
    let t = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos() as u64);
    let pid = std::process::id() as u64;
    let mut h0 = RandomState::new().build_hasher();
    h0.write_u64(t);
    h0.write_u64(pid);
    h0.write_u64(c);
    let mut h1 = RandomState::new().build_hasher();
    h1.write_u64(c.wrapping_mul(0x9e3779b97f4a7c15));
    h1.write_u64(t ^ pid);
    let mut out = [0u8; 16];
    out[0..8].copy_from_slice(&h0.finish().to_le_bytes());
    out[8..16].copy_from_slice(&h1.finish().to_le_bytes());
    out
}

fn hex_16(b: [u8; 16]) -> String {
    let mut out = String::with_capacity(32);
    for byte in b {
        use std::fmt::Write;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

/// Returns a random per-machine hex identifier stored next to wywa's own config
/// (`$XDG_CONFIG_HOME/wywo/machine-id` or `~/.config/wywo/machine-id`, mode 0600).
/// Never uses a hostname or user-identifying string.
pub fn local_machine_id(home: &Path, xdg_config_home: Option<&Path>) -> String {
    let base: PathBuf = match xdg_config_home {
        Some(p) if !p.as_os_str().is_empty() => p.to_path_buf(),
        _ => home.join(".config"),
    };
    let path = base.join("wywo").join("machine-id");
    if let Ok(raw) = std::fs::read_to_string(&path) {
        let trimmed = raw.trim();
        if trimmed.len() == 32 && trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
            return trimmed.to_ascii_lowercase();
        }
    }
    let id = hex_16(random_bytes_16());
    if let Some(dir) = path.parent() {
        if std::fs::create_dir_all(dir).is_ok() {
            let _ = write_private_file(&path, format!("{id}\n").as_bytes());
        }
    }
    id
}

/// Writes a file with owner-only permissions (0600 on Unix).
pub fn write_private_file(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(path)?;
        let _ = f.set_permissions(std::fs::Permissions::from_mode(0o600));
        f.write_all(bytes)?;
        Ok(())
    }
    #[cfg(not(unix))]
    {
        std::fs::write(path, bytes)
    }
}

fn hex_u64(v: u64) -> String {
    format!("{v:016x}")
}

fn parse_hex_u64(s: &str, field: &str) -> Result<u64, String> {
    if s.len() != 16 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(format!("invalid 64-bit hex hash in {field}"));
    }
    u64::from_str_radix(s, 16).map_err(|_| format!("invalid 64-bit hex hash in {field}"))
}

fn check_clean_text(s: &str, field: &str, max_len: usize, allow_slash: bool) -> Result<(), String> {
    if s.len() > max_len {
        return Err(format!("{field} exceeds maximum length of {max_len} bytes"));
    }
    if s.chars().any(char::is_control) {
        return Err(format!("{field} must not contain control characters"));
    }
    if !allow_slash && (s.contains('/') || s.contains('\\')) {
        return Err(format!("{field} must not contain a file path"));
    }
    Ok(())
}

fn check_ts(ts: Ms, field: &str) -> Result<Ms, String> {
    if !(MIN_TS..=MAX_TS).contains(&ts) {
        return Err(format!("timestamp out of range in {field}"));
    }
    Ok(ts)
}

fn is_false(b: &bool) -> bool {
    !*b
}

fn intern_origin_rule(s: &str) -> Option<&'static str> {
    match s {
        "subagent file" => Some("subagent file"),
        "subagent source" => Some("subagent source"),
        "script client" => Some("script client"),
        "dontAsk" => Some("dontAsk"),
        "Pi fork" => Some("Pi fork"),
        "Pi extension subagent" => Some("Pi extension subagent"),
        "Pi nested subagent" => Some("Pi nested subagent"),
        "Oh My Pi subagent" => Some("Oh My Pi subagent"),
        "opencode subagent" => Some("opencode subagent"),
        "opencode fork" => Some("opencode fork"),
        "OpenCode subagent" => Some("OpenCode subagent"),
        _ => None,
    }
}

fn intern_machine_rule(s: &str) -> Option<&'static str> {
    match s {
        "harness template" => Some("harness template"),
        "orchestrator brief" => Some("orchestrator brief"),
        "over the word limit" => Some("over the word limit"),
        "status report" => Some("status report"),
        "agent formatting" => Some("agent formatting"),
        "loop" => Some("loop"),
        _ => None,
    }
}

fn who_id(w: Who) -> &'static str {
    match w {
        Who::Person => "person",
        Who::Agent => "agent",
        Who::System => "system",
    }
}

fn parse_who(s: &str) -> Result<Who, String> {
    match s {
        "person" => Ok(Who::Person),
        "agent" => Ok(Who::Agent),
        "system" => Ok(Who::System),
        _ => Err(format!("unknown T3 author {s:?}")),
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPeriod {
    pub from: String,
    pub to: String,
    #[serde(default)]
    pub from_ms: Option<Ms>,
    #[serde(default)]
    pub to_ms: Option<Ms>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExportExactWindow {
    pub from_ms: Ms,
    pub to_ms: Ms,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportExcluded {
    pub source: String,
    pub session_id: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportProject {
    pub key: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    pub bucket: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ancestors: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub aliases: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folded_key: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub folded_ancestors: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub folded_aliases: Vec<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportMsg {
    pub ts: Ms,
    pub key: String,
    #[serde(default, skip_serializing_if = "is_false")]
    pub sidechain: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub quoted: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub chat_relay: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub machine: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fp: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rest_fp: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub short: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loop_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub correction: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first: Option<ExportFirstMessage>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportFirstMessage {
    pub words: u32,
    pub lines: u32,
    pub structured_lines: u32,
    pub alt: Vec<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportTokens {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub reasoning: u64,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResponse {
    pub ts: Ms,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    pub model: u16,
    pub tokens: ExportTokens,
}

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
pub enum ExportAct {
    Plain(Ms, String),
    Indexed(Ms, String, u32),
}

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
pub enum ExportModel {
    Public(String),
    Redacted {
        family: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        version: Option<String>,
        id: String,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSession {
    pub source: String,
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dedup_id: Option<String>,
    pub content_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content_digest: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    pub origin: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin_rule: Option<String>,
    pub sample_route: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<ExportProject>,
    pub msgs: Vec<ExportMsg>,
    pub first: ExportFirstMessage,
    pub sent: Vec<(String, Ms)>,
    pub sent_heads: Vec<(String, Ms)>,
    pub sent_short: Vec<(String, Ms)>,
    pub sent_calls: Vec<Ms>,
    pub interruptions: Vec<Ms>,
    pub abort_before: Vec<(String, Ms)>,
    pub models: Vec<ExportModel>,
    pub responses: Vec<ExportResponse>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub response_updates: Vec<ExportResponse>,
    pub tool_calls: u32,
    pub spawns: u32,
    pub commits: u32,
    pub pull_requests: u32,
    pub test_runs: u32,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub spawn_ts: Vec<Ms>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub commit_ts: Vec<(Ms, u32)>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pr_ts: Vec<(Ms, u32)>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub test_ts: Vec<(Ms, u32)>,
    pub file_keys: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub file_keys_folded: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub file_edits: Vec<(String, Ms)>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub file_edits_folded: Vec<(String, Ms)>,
    pub stack: BTreeMap<String, u64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub stack_ts: Vec<(Ms, String, u64)>,
    pub intervals: Vec<[Ms; 2]>,
    pub acts: Vec<ExportAct>,
    pub bytes: u64,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportHistoryEntry {
    pub source: String,
    pub session: String,
    pub msg: ExportMsg,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_label: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportT3Msg {
    pub key: String,
    pub ts: Ms,
    pub who: String,
    #[serde(default, skip_serializing_if = "is_false")]
    pub correction: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportT3Session {
    pub started_by: String,
    #[serde(default, skip_serializing_if = "is_false")]
    pub subagent: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    pub messages: Vec<ExportT3Msg>,
    pub stops: Vec<Ms>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportT3Record {
    pub sessions: BTreeMap<String, ExportT3Session>,
    pub unplaced: Vec<ExportT3Msg>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportDoc {
    pub schema: u32,
    pub engine_version: String,
    pub machine_id: String,
    #[serde(default)]
    pub case_folding: bool,
    pub salt_check: String,
    pub period: ExportPeriod,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exact_window: Option<ExportExactWindow>,
    pub homes: BTreeMap<String, u64>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub retention_days: BTreeMap<String, u64>,
    pub app_record: bool,
    pub skipped_records: u64,
    pub truncated_records: u64,
    pub excluded: Vec<ExportExcluded>,
    pub sessions: Vec<ExportSession>,
    pub history: Vec<ExportHistoryEntry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub t3: Option<ExportT3Record>,
}

// Consistent hash domains so every cross-session comparison pair matches under a per-run salt:
// - b"mkey": Msg.key, SessionSummary.abort_before keys, history Entry.msg.key
// - b"fp": Msg.fp, Msg.rest_fp, FirstMessage.alt, SessionSummary.sent, SessionSummary.sent_heads
// - b"short": Msg.short, SessionSummary.sent_short
// - b"loop": Msg.loop_key
// - b"tpl": Msg.template
// - b"resp": ResponseRec.key
// - b"file": file_keys and file_edits
// - b"pi-file": Pi/OhMyPi `pi-file-*` session/parent/excluded/T3 IDs
// - b"content": SessionSummary.content_digest
// - b"t3msg": T3Msg.key
fn rekey_pi_id(id: &str, salt: &ExportSalt) -> String {
    if let Some(rest) = id.strip_prefix("pi-file-") {
        format!("pi-file-{:016x}", salt.hash_bytes(b"pi-file", rest.as_bytes()))
    } else {
        id.to_string()
    }
}

fn collect_file_derived_ids(sessions: &[SessionSummary], excluded_file_ids: &HashSet<String>) -> HashSet<String> {
    let mut ids = excluded_file_ids.clone();
    for s in sessions {
        if s.id_from_filename {
            ids.insert(s.id.to_ascii_lowercase());
        }
        if s.parent_from_filename {
            if let Some(p) = &s.parent {
                ids.insert(p.to_ascii_lowercase());
            }
        }
    }
    ids
}

fn rekey_file_id_if_needed(id: String, file_ids: &HashSet<String>, salt: &ExportSalt) -> String {
    if !file_ids.is_empty() && !id.starts_with("pi-file-") && file_ids.contains(&id.to_ascii_lowercase()) {
        format!("file-id-{:016x}", salt.hash_bytes(b"file-id", id.to_ascii_lowercase().as_bytes()))
    } else {
        id
    }
}

fn export_first(f: &FirstMessage, salt: &ExportSalt) -> ExportFirstMessage {
    ExportFirstMessage {
        words: f.words,
        lines: f.lines,
        structured_lines: f.structured_lines,
        alt: f.alt.iter().map(|&h| hex_u64(salt.hash_u64(b"fp", h))).collect(),
    }
}

fn import_first(f: &ExportFirstMessage) -> Result<FirstMessage, String> {
    if f.words > MAX_FIRST_FIELD || f.lines > MAX_FIRST_FIELD || f.structured_lines > MAX_FIRST_FIELD {
        return Err("first message counts exceed cap".into());
    }
    let mut alt = Vec::with_capacity(f.alt.len());
    for h in &f.alt {
        alt.push(parse_hex_u64(h, "first.alt")?);
    }
    Ok(FirstMessage {
        words: f.words,
        lines: f.lines,
        structured_lines: f.structured_lines,
        alt,
    })
}

fn export_msg(m: &Msg, salt: &ExportSalt) -> ExportMsg {
    ExportMsg {
        ts: m.ts,
        key: hex_u64(salt.hash_u64(b"mkey", m.key)),
        sidechain: m.sidechain,
        quoted: m.quoted,
        chat_relay: m.chat_relay,
        machine: m.machine.map(str::to_string),
        fp: m.fp.map(|h| hex_u64(salt.hash_u64(b"fp", h))),
        rest_fp: m.rest_fp.map(|h| hex_u64(salt.hash_u64(b"fp", h))),
        short: m.short.map(|h| hex_u64(salt.hash_u64(b"short", h))),
        loop_key: m.loop_key.map(|h| hex_u64(salt.hash_u64(b"loop", h))),
        template: m.template.map(|h| hex_u64(salt.hash_u64(b"tpl", h))),
        correction: m.correction,
        first: m.first.as_ref().map(|f| export_first(f, salt)),
    }
}

fn salt_msg_in_place(m: &mut Msg, salt: &ExportSalt) {
    m.key = salt.hash_u64(b"mkey", m.key);
    m.fp = m.fp.map(|h| salt.hash_u64(b"fp", h));
    m.rest_fp = m.rest_fp.map(|h| salt.hash_u64(b"fp", h));
    m.short = m.short.map(|h| salt.hash_u64(b"short", h));
    m.loop_key = m.loop_key.map(|h| salt.hash_u64(b"loop", h));
    m.template = m.template.map(|h| salt.hash_u64(b"tpl", h));
    if let Some(f) = &mut m.first {
        for h in &mut f.alt {
            *h = salt.hash_u64(b"fp", *h);
        }
    }
}

fn import_msg(m: &ExportMsg) -> Result<Msg, String> {
    check_ts(m.ts, "msg.ts")?;
    let machine = match m.machine.as_deref() {
        Some(r) => Some(intern_machine_rule(r).ok_or_else(|| format!("unknown machine rule {r:?}"))?),
        None => None,
    };
    let first = m.first.as_ref().map(import_first).transpose()?;
    Ok(Msg {
        ts: m.ts,
        key: parse_hex_u64(&m.key, "msg.key")?,
        sidechain: m.sidechain,
        quoted: m.quoted,
        chat_relay: m.chat_relay,
        machine,
        fp: m.fp.as_deref().map(|s| parse_hex_u64(s, "msg.fp")).transpose()?,
        rest_fp: m.rest_fp.as_deref().map(|s| parse_hex_u64(s, "msg.restFp")).transpose()?,
        short: m.short.as_deref().map(|s| parse_hex_u64(s, "msg.short")).transpose()?,
        loop_key: m.loop_key.as_deref().map(|s| parse_hex_u64(s, "msg.loopKey")).transpose()?,
        template: m.template.as_deref().map(|s| parse_hex_u64(s, "msg.template")).transpose()?,
        correction: m.correction,
        first,
    })
}

fn export_act(ts: Ms, a: Act) -> ExportAct {
    match a {
        Act::Msg(i) => ExportAct::Indexed(ts, "msg".into(), i),
        Act::Start => ExportAct::Plain(ts, "start".into()),
        Act::End => ExportAct::Plain(ts, "end".into()),
        Act::Stop => ExportAct::Plain(ts, "stop".into()),
        Act::Tool(k) => ExportAct::Indexed(ts, "tool".into(), k as u32),
        Act::Done(k) => ExportAct::Indexed(ts, "done".into(), k as u32),
        Act::Other => ExportAct::Plain(ts, "other".into()),
    }
}

fn import_act(a: &ExportAct, msg_len: usize) -> Result<(Ms, Act), String> {
    match a {
        ExportAct::Plain(ts, tag) => {
            check_ts(*ts, "acts.ts")?;
            match tag.as_str() {
                "start" => Ok((*ts, Act::Start)),
                "end" => Ok((*ts, Act::End)),
                "stop" => Ok((*ts, Act::Stop)),
                "other" => Ok((*ts, Act::Other)),
                _ => Err(format!("unknown activity kind {tag:?}")),
            }
        }
        ExportAct::Indexed(ts, tag, arg) => {
            check_ts(*ts, "acts.ts")?;
            match tag.as_str() {
                "msg" => {
                    if (*arg as usize) >= msg_len {
                        return Err(format!("activity msg index {arg} out of bounds (len {msg_len})"));
                    }
                    Ok((*ts, Act::Msg(*arg)))
                }
                "tool" => {
                    if (*arg as usize) >= TOOL_KINDS.len() {
                        return Err(format!("activity tool kind {arg} out of bounds"));
                    }
                    Ok((*ts, Act::Tool(*arg as u8)))
                }
                "done" => {
                    if (*arg as usize) >= TOOL_KINDS.len() {
                        return Err(format!("activity done kind {arg} out of bounds"));
                    }
                    Ok((*ts, Act::Done(*arg as u8)))
                }
                _ => Err(format!("unknown indexed activity kind {tag:?}")),
            }
        }
    }
}

fn normalized_session_id(s: &SessionSummary) -> String {
    let raw = s.dedup_id.as_deref().unwrap_or(&s.id);
    if s.source == SourceId::OpenCode {
        raw.to_string()
    } else {
        raw.to_ascii_lowercase()
    }
}

fn export_model_salted(raw: &str, salt: &ExportSalt) -> (ExportModel, String) {
    if let Some((fam, ver, hex)) = crate::model::parse_unlisted_model(raw) {
        return (
            ExportModel::Redacted {
                family: fam.to_string(),
                version: ver.map(str::to_string),
                id: hex.to_string(),
            },
            raw.to_string(),
        );
    }
    let clean = export_model_id(raw);
    if clean != "local-model" || raw.eq_ignore_ascii_case("local-model") {
        (ExportModel::Public(clean.to_string()), clean.to_string())
    } else {
        let fam = crate::model::family(raw).to_string();
        let ver = crate::model::generation(raw).map(|(_, v)| v);
        let hex = hex_u64(salt.hash_bytes(b"model", raw.as_bytes()));
        let internal = crate::model::format_unlisted_model(&fam, ver.as_deref(), &hex);
        (
            ExportModel::Redacted {
                family: fam,
                version: ver,
                id: hex,
            },
            internal,
        )
    }
}

/// Deterministic content hash of a session's measurements + keyed transcript/prompt identity
/// so identical copies of a session file on two machines pair up, while same-ID files that
/// differ in prompt text or any content stay distinct.
fn session_content_hash_with(s: &SessionSummary, id_override: Option<&str>, salt: Option<&ExportSalt>) -> u64 {
    let mut h = SipHash24::new(0x243f6a8885a308d3, 0x13198a2e03707344);
    h.write_str(s.source.id());
    if let Some(id) = id_override {
        let raw = s.dedup_id.as_deref().unwrap_or(id);
        if s.source == SourceId::OpenCode {
            h.write_str(raw);
        } else {
            h.write_str(&raw.to_ascii_lowercase());
        }
    } else {
        h.write_str(&normalized_session_id(s));
    }
    h.write_str(s.origin.id());
    match s.content_digest {
        Some(d) => {
            h.write(&[1]);
            let keyed = salt.map_or(d, |st| st.hash_u64(b"content", d));
            h.write_u64(keyed);
        }
        None => {
            h.write(&[0]);
            h.write_u64(s.bytes);
        }
    }
    h.write_u32(s.tool_calls);
    h.write_u32(s.spawns);
    h.write_u32(s.commits);
    h.write_u32(s.pull_requests);
    h.write_u32(s.test_runs);
    h.write_u64(s.msgs.len() as u64);
    for m in &s.msgs {
        h.write_i64(m.ts);
        let mk = salt.map_or(m.key, |st| st.hash_u64(b"mkey", m.key));
        h.write_u64(mk);
        h.write(&[m.sidechain as u8, m.quoted as u8, m.chat_relay as u8, m.correction as u8]);
        h.write_str(m.machine.unwrap_or(""));
        for (dom, opt) in [
            (b"fp".as_slice(), m.fp),
            (b"fp".as_slice(), m.rest_fp),
            (b"short".as_slice(), m.short),
            (b"loop".as_slice(), m.loop_key),
            (b"tpl".as_slice(), m.template),
        ] {
            match opt {
                Some(v) => {
                    h.write(&[1]);
                    h.write_u64(salt.map_or(v, |st| st.hash_u64(dom, v)));
                }
                None => h.write(&[0]),
            }
        }
    }
    h.write_u64(s.responses.len() as u64);
    for r in &s.responses {
        h.write_i64(r.ts);
        let model_name = s.models.get(r.model as usize).map_or("", String::as_str);
        if let Some(st) = salt {
            let (_, internal) = export_model_salted(model_name, st);
            h.write_str(&internal);
        } else {
            h.write_str(model_name);
        }
        h.write_u64(r.tokens.input);
        h.write_u64(r.tokens.output);
        h.write_u64(r.tokens.cache_read);
        h.write_u64(r.tokens.cache_write);
        h.write_u64(r.tokens.reasoning);
    }
    h.write_u64(s.acts.len() as u64);
    for &(ts, act) in &s.acts {
        h.write_i64(ts);
        match act {
            Act::Msg(i) => {
                h.write(&[1]);
                h.write_u32(i);
            }
            Act::Start => h.write(&[2]),
            Act::End => h.write(&[3]),
            Act::Stop => h.write(&[4]),
            Act::Tool(k) => h.write(&[5, k]),
            Act::Done(k) => h.write(&[6, k]),
            Act::Other => h.write(&[7]),
        }
    }
    h.write_u64(s.interruptions.len() as u64);
    for &ts in &s.interruptions {
        h.write_i64(ts);
    }
    h.finish()
}

fn session_content_hash(s: &SessionSummary) -> u64 {
    session_content_hash_with(s, None, None)
}

pub struct ExportInput<'a> {
    pub sessions: &'a [SessionSummary],
    pub history: &'a [history::Entry],
    pub app: Option<&'a AppRecord>,
    pub excluded: &'a HashSet<(SourceId, String)>,
    pub excluded_file_ids: &'a HashSet<String>,
    pub from: NaiveDate,
    pub to: NaiveDate,
    pub from_ms: Ms,
    pub to_ms: Ms,
    pub exact_window: Option<ExportExactWindow>,
    pub home: &'a str,
    pub machine_id: String,
    pub salt: ExportSalt,
    pub homes: [u64; SourceId::ALL.len()],
    pub retention_days: [Option<u64>; SourceId::ALL.len()],
    pub skipped_records: u64,
    pub truncated_records: u64,
}

/// Converts a local scan into a versioned `ExportDoc` with all paths and text stripped
/// and every path/text-derived hash keyed with the per-run salt.
pub fn build(input: ExportInput<'_>) -> ExportDoc {
    let salt = input.salt;
    let empty_worktrees = HashMap::new();
    let worktree_roots = input.app.map_or(&empty_worktrees, |a| &a.worktree_roots);
    let local_decisions = authorship::decide(authorship::Input {
        sessions: input.sessions,
        history: Vec::new(),
        app: input.app,
    })
    .decisions;
    let (resolved_refs, raw_refs) =
        project::labels_and_raw_for(input.sessions, &local_decisions, input.home, worktree_roots);
    let mut file_id = FileIdentity::new(input.sessions, &resolved_refs, input.home, worktree_roots);
    let file_derived_ids = collect_file_derived_ids(input.sessions, input.excluded_file_ids);

    let mut homes = BTreeMap::new();
    let mut retention_days = BTreeMap::new();
    for s in SourceId::ALL {
        let n = input.homes[s as usize];
        if n > 0 {
            homes.insert(s.id().to_string(), n);
        }
        if let Some(d) = input.retention_days[s as usize] {
            retention_days.insert(s.id().to_string(), d);
        }
    }

    let mut excluded: Vec<ExportExcluded> = input
        .excluded
        .iter()
        .map(|(s, id)| ExportExcluded {
            source: s.id().to_string(),
            session_id: rekey_file_id_if_needed(rekey_pi_id(id, &salt), &file_derived_ids, &salt),
        })
        .collect();
    excluded.sort_by(|a, b| a.source.cmp(&b.source).then(a.session_id.cmp(&b.session_id)));

    let salt_project = |p: &ProjectRef| -> ExportProject {
        let key = canonical_project_key_with(&p.key, |dom, bytes| salt.hash_bytes(dom, bytes));
        let (ancestors, aliases, folded_key, folded_ancestors, folded_aliases) = if !p.bucket {
            let salted_anc: Vec<String> = p
                .ancestors
                .iter()
                .map(|a| canonical_project_key_with(a, |dom, bytes| salt.hash_bytes(dom, bytes)))
                .collect();
            let salted_als: Vec<String> = p
                .aliases
                .iter()
                .map(|a| canonical_project_key_with(a, |dom, bytes| salt.hash_bytes(dom, bytes)))
                .collect();
            let fkey = if p.key.starts_with("dir:") || p.key.starts_with("runtime:") {
                let folded = project::fold_key_string(&p.key);
                (folded.as_ref() != p.key.as_str()).then(|| {
                    canonical_project_key_with(folded.as_ref(), |dom, bytes| {
                        salt.hash_bytes(dom, bytes)
                    })
                })
            } else {
                None
            };
            let fanc = if !p.ancestors.is_empty()
                && p.ancestors
                    .iter()
                    .any(|a| project::fold_key_string(a).as_ref() != a.as_str())
            {
                p.ancestors
                    .iter()
                    .map(|a| {
                        let fa = project::fold_key_string(a);
                        canonical_project_key_with(fa.as_ref(), |dom, bytes| {
                            salt.hash_bytes(dom, bytes)
                        })
                    })
                    .collect()
            } else {
                Vec::new()
            };
            let fals = if !p.aliases.is_empty()
                && p.aliases
                    .iter()
                    .any(|a| project::fold_key_string(a).as_ref() != a.as_str())
            {
                p.aliases
                    .iter()
                    .map(|a| {
                        let fa = project::fold_key_string(a);
                        canonical_project_key_with(fa.as_ref(), |dom, bytes| {
                            salt.hash_bytes(dom, bytes)
                        })
                    })
                    .collect()
            } else {
                Vec::new()
            };
            (salted_anc, salted_als, fkey, fanc, fals)
        } else {
            (Vec::new(), Vec::new(), None, Vec::new(), Vec::new())
        };
        ExportProject {
            key,
            label: p.label.clone(),
            group: p.group.clone(),
            bucket: p.bucket,
            ancestors,
            aliases,
            folded_key,
            folded_ancestors,
            folded_aliases,
        }
    };

    let sessions: Vec<ExportSession> = input
        .sessions
        .iter()
        .zip(raw_refs.iter().zip(&resolved_refs))
        .map(|(s, (pref, file_pref))| {
            let project = pref.as_ref().map(&salt_project);
            let (mut file_keys, mut file_keys_folded): (Vec<u64>, Vec<u64>) = if let Some(pre) = &s.precomputed_file_keys {
                let exact = pre.iter().map(|&k| salt.hash_u64(b"file", k)).collect();
                let folded = s
                    .precomputed_file_keys_folded
                    .as_ref()
                    .map(|pf| pf.iter().map(|&k| salt.hash_u64(b"file", k)).collect())
                    .unwrap_or_default();
                (exact, folded)
            } else {
                let pairs: Vec<(u64, u64)> = s
                    .files
                    .iter()
                    .filter_map(|p| file_id.key_pair(p, s.cwd.as_deref(), file_pref.as_ref()))
                    .collect();
                let exact = pairs.iter().map(|&(k, _)| salt.hash_u64(b"file", k)).collect();
                let folded = if pairs.iter().any(|&(e, f)| e != f) {
                    pairs.iter().map(|&(_, f)| salt.hash_u64(b"file", f)).collect()
                } else {
                    Vec::new()
                };
                (exact, folded)
            };
            file_keys.sort_unstable();
            file_keys.dedup();
            file_keys_folded.sort_unstable();
            file_keys_folded.dedup();

            let (mut file_edits, mut file_edits_folded): (Vec<(u64, Ms)>, Vec<(u64, Ms)>) =
                if let Some(pre) = &s.precomputed_file_edits {
                    let exact = pre.iter().map(|&(k, ts)| (salt.hash_u64(b"file", k), ts)).collect();
                    let folded = s
                        .precomputed_file_edits_folded
                        .as_ref()
                        .map(|pf| pf.iter().map(|&(k, ts)| (salt.hash_u64(b"file", k), ts)).collect())
                        .unwrap_or_default();
                    (exact, folded)
                } else {
                    let pairs: Vec<(u64, u64, Ms)> = s
                        .file_edit_ts
                        .iter()
                        .filter_map(|(ts, p)| {
                            file_id
                                .key_pair(p, s.cwd.as_deref(), file_pref.as_ref())
                                .map(|(e, f)| (e, f, *ts))
                        })
                        .collect();
                    let exact = pairs.iter().map(|&(e, _, ts)| (salt.hash_u64(b"file", e), ts)).collect();
                    let folded = if pairs.iter().any(|&(e, f, _)| e != f) {
                        pairs.iter().map(|&(_, f, ts)| (salt.hash_u64(b"file", f), ts)).collect()
                    } else {
                        Vec::new()
                    };
                    (exact, folded)
                };
            file_edits.sort_unstable();
            file_edits.dedup();
            file_edits_folded.sort_unstable();
            file_edits_folded.dedup();

            let mut abort_before: Vec<(String, Ms)> = s
                .abort_before
                .iter()
                .map(|(&k, &ts)| (hex_u64(salt.hash_u64(b"mkey", k)), ts))
                .collect();
            abort_before.sort();

            let mut stack = BTreeMap::new();
            for (tag, count) in s.stack.entries() {
                stack.insert(tag.to_string(), count);
            }

            // Coalesce same-(ts, tag) stack touches so exported stackTs stays compact.
            let mut stack_map: BTreeMap<(Ms, &'static str), u64> = BTreeMap::new();
            for &(ts, tag, count) in &s.stack_ts {
                let entry = stack_map.entry((ts, tag)).or_default();
                *entry = entry.saturating_add(count);
            }
            let stack_ts: Vec<(Ms, String, u64)> = stack_map
                .into_iter()
                .map(|((ts, tag), count)| (ts, tag.to_string(), count))
                .collect();

            let rekeyed_id = rekey_file_id_if_needed(rekey_pi_id(&s.id, &salt), &file_derived_ids, &salt);
            let rekeyed_parent = s
                .parent
                .as_deref()
                .map(|p| rekey_file_id_if_needed(rekey_pi_id(p, &salt), &file_derived_ids, &salt));
            let content_digest = s.content_digest.map(|d| hex_u64(salt.hash_u64(b"content", d)));
            let raw_content_hash = session_content_hash_with(s, Some(&rekeyed_id), Some(&salt));
            let content_hash = hex_u64(salt.hash_u64(b"session-hash", raw_content_hash));
            let mut models: Vec<ExportModel> = Vec::with_capacity(s.models.len());
            let mut model_remap: Vec<u16> = Vec::with_capacity(s.models.len());
            let mut model_pos: HashMap<String, u16> = HashMap::new();
            for m in &s.models {
                let (wire, key_str) = export_model_salted(m, &salt);
                let idx = if let Some(&existing) = model_pos.get(&key_str) {
                    existing
                } else {
                    let next = models.len() as u16;
                    models.push(wire);
                    model_pos.insert(key_str, next);
                    next
                };
                model_remap.push(idx);
            }

            let export_resp = |r: &ResponseRec| ExportResponse {
                ts: r.ts,
                key: r.key.map(|k| hex_u64(salt.hash_u64(b"resp", k))),
                model: model_remap.get(r.model as usize).copied().unwrap_or(r.model),
                tokens: ExportTokens {
                    input: r.tokens.input,
                    output: r.tokens.output,
                    cache_read: r.tokens.cache_read,
                    cache_write: r.tokens.cache_write,
                    reasoning: r.tokens.reasoning,
                },
            };

            ExportSession {
                source: s.source.id().to_string(),
                id: rekeyed_id,
                dedup_id: s.dedup_id.clone(),
                content_hash,
                content_digest,
                parent: rekeyed_parent,
                origin: s.origin.id().to_string(),
                origin_rule: s.origin_rule.map(str::to_string),
                sample_route: s.sample_route,
                project,
                msgs: s.msgs.iter().map(|m| export_msg(m, &salt)).collect(),
                first: export_first(&s.first, &salt),
                sent: s.sent.iter().map(|&(h, ts)| (hex_u64(salt.hash_u64(b"fp", h)), ts)).collect(),
                sent_heads: s.sent_heads.iter().map(|&(h, ts)| (hex_u64(salt.hash_u64(b"fp", h)), ts)).collect(),
                sent_short: s.sent_short.iter().map(|&(h, ts)| (hex_u64(salt.hash_u64(b"short", h)), ts)).collect(),
                sent_calls: s.sent_calls.clone(),
                interruptions: s.interruptions.clone(),
                abort_before,
                models,
                responses: s.responses.iter().map(export_resp).collect(),
                response_updates: s.response_updates.iter().map(export_resp).collect(),
                tool_calls: s.tool_calls,
                spawns: s.spawns,
                commits: s.commits,
                pull_requests: s.pull_requests,
                test_runs: s.test_runs,
                spawn_ts: s.spawn_ts.clone(),
                commit_ts: s.commit_ts.clone(),
                pr_ts: s.pr_ts.clone(),
                test_ts: s.test_ts.clone(),
                file_keys: file_keys.into_iter().map(hex_u64).collect(),
                file_keys_folded: file_keys_folded.into_iter().map(hex_u64).collect(),
                file_edits: file_edits.into_iter().map(|(k, ts)| (hex_u64(k), ts)).collect(),
                file_edits_folded: file_edits_folded.into_iter().map(|(k, ts)| (hex_u64(k), ts)).collect(),
                stack,
                stack_ts,
                intervals: s.intervals.iter().map(|&(a, b)| [a, b]).collect(),
                acts: s.acts.iter().map(|&(ts, a)| export_act(ts, a)).collect(),
                bytes: s.bytes,
            }
        })
        .collect();

    let folder_indices: Vec<(usize, &str)> = input
        .history
        .iter()
        .enumerate()
        .filter_map(|(i, e)| e.project.as_deref().map(|f| (i, f)))
        .collect();
    let resolved_folders = project::folder_refs(
        folder_indices.iter().map(|&(_, f)| f),
        input.sessions,
        &resolved_refs,
        input.home,
    );
    let mut history_labels: Vec<Option<String>> = input.history.iter().map(|e| e.precomputed_label.clone()).collect();
    for ((idx, _), pref) in folder_indices.into_iter().zip(resolved_folders) {
        if let Some(p) = pref.filter(|p| !p.bucket) {
            history_labels[idx] = Some(p.label);
        }
    }
    let history: Vec<ExportHistoryEntry> = input
        .history
        .iter()
        .zip(history_labels)
        .map(|(e, project_label)| ExportHistoryEntry {
            source: e.source.id().to_string(),
            session: rekey_file_id_if_needed(rekey_pi_id(&e.session, &salt), &file_derived_ids, &salt),
            msg: export_msg(&e.msg, &salt),
            project_label,
        })
        .collect();

    let t3 = input.app.map(|a| {
        let mut sessions = BTreeMap::new();
        for (sid, s) in &a.sessions {
            sessions.insert(
                rekey_file_id_if_needed(rekey_pi_id(sid, &salt), &file_derived_ids, &salt),
                ExportT3Session {
                    started_by: who_id(s.started_by).to_string(),
                    subagent: s.subagent,
                    parent: s
                        .parent
                        .as_deref()
                        .map(|p| rekey_file_id_if_needed(rekey_pi_id(p, &salt), &file_derived_ids, &salt)),
                    messages: s
                        .messages
                        .iter()
                        .map(|m| ExportT3Msg {
                            key: hex_u64(salt.hash_u64(b"t3msg", m.key)),
                            ts: m.ts,
                            who: who_id(m.who).to_string(),
                            correction: m.correction,
                        })
                        .collect(),
                    stops: s.stops.clone(),
                },
            );
        }
        let unplaced = a
            .unplaced
            .iter()
            .map(|m| ExportT3Msg {
                key: hex_u64(salt.hash_u64(b"t3msg", m.key)),
                ts: m.ts,
                who: who_id(m.who).to_string(),
                correction: m.correction,
            })
            .collect();
        ExportT3Record { sessions, unplaced }
    });

    ExportDoc {
        schema: EXPORT_SCHEMA_VERSION,
        engine_version: env!("CARGO_PKG_VERSION").to_string(),
        machine_id: input.machine_id,
        case_folding: cfg!(any(target_os = "macos", target_os = "windows")),
        salt_check: salt.check_value(),
        period: ExportPeriod {
            from: ymd(input.from),
            to: ymd(input.to),
            from_ms: Some(input.from_ms),
            to_ms: Some(input.to_ms),
        },
        exact_window: input.exact_window,
        homes,
        retention_days,
        app_record: input.app.is_some(),
        skipped_records: input.skipped_records,
        truncated_records: input.truncated_records,
        excluded,
        sessions,
        history,
        t3,
    }
}

/// Applies the per-run salt to local sessions, history, excluded IDs, and T3 records in-place
/// before merging with salted remote imports so local and remote hashes match across all
/// authorship, file deduplication, Pi ID, T3 message, and project grouping checks.
pub fn salt_local_state(
    sessions: &mut [SessionSummary],
    history: &mut [history::Entry],
    excluded: &mut HashSet<(SourceId, String)>,
    excluded_file_ids: &HashSet<String>,
    mut app: Option<&mut AppRecord>,
    home: &str,
    salt: &ExportSalt,
) {
    let file_derived_ids = collect_file_derived_ids(sessions, excluded_file_ids);
    let empty_worktrees = HashMap::new();
    let (resolved_refs, raw_refs) = {
        let app_ref = app.as_deref();
        let worktree_roots = app_ref.map_or(&empty_worktrees, |a| &a.worktree_roots);
        let local_decisions = authorship::decide(authorship::Input {
            sessions,
            history: Vec::new(),
            app: app_ref,
        })
        .decisions;
        project::labels_and_raw_for(sessions, &local_decisions, home, worktree_roots)
    };
    let mut file_id = FileIdentity::new(
        sessions,
        &resolved_refs,
        home,
        app.as_deref().map_or(&empty_worktrees, |a| &a.worktree_roots),
    );

    for (s, (pref, file_pref)) in sessions.iter_mut().zip(raw_refs.iter().zip(&resolved_refs)) {
        s.id = rekey_pi_id(&s.id, salt);
        s.id = rekey_file_id_if_needed(std::mem::take(&mut s.id), &file_derived_ids, salt);
        s.parent = s.parent.as_deref().map(|p| rekey_pi_id(p, salt));
        s.parent = s.parent.take().map(|p| rekey_file_id_if_needed(p, &file_derived_ids, salt));
        s.content_digest = s.content_digest.map(|d| salt.hash_u64(b"content", d));
        for m in &mut s.models {
            let (_, internal) = export_model_salted(m, salt);
            *m = internal;
        }
        if s.precomputed_project.is_none() {
            let proj = pref.as_ref().map(|p| {
                let (ancestors, aliases, folded_key, folded_ancestors, folded_aliases) = if !p.bucket {
                    let salted_anc: Vec<String> = p
                        .ancestors
                        .iter()
                        .map(|a| canonical_project_key_with(a, |dom, bytes| salt.hash_bytes(dom, bytes)))
                        .collect();
                    let salted_als: Vec<String> = p
                        .aliases
                        .iter()
                        .map(|a| canonical_project_key_with(a, |dom, bytes| salt.hash_bytes(dom, bytes)))
                        .collect();
                    let fkey = if p.key.starts_with("dir:") || p.key.starts_with("runtime:") {
                        let folded = project::fold_key_string(&p.key);
                        (folded.as_ref() != p.key.as_str()).then(|| {
                            canonical_project_key_with(folded.as_ref(), |dom, bytes| {
                                salt.hash_bytes(dom, bytes)
                            })
                        })
                    } else {
                        None
                    };
                    let fanc = if !p.ancestors.is_empty()
                        && p.ancestors
                            .iter()
                            .any(|a| project::fold_key_string(a).as_ref() != a.as_str())
                    {
                        p.ancestors
                            .iter()
                            .map(|a| {
                                let fa = project::fold_key_string(a);
                                canonical_project_key_with(fa.as_ref(), |dom, bytes| {
                                    salt.hash_bytes(dom, bytes)
                                })
                            })
                            .collect()
                    } else {
                        Vec::new()
                    };
                    let fals = if !p.aliases.is_empty()
                        && p.aliases
                            .iter()
                            .any(|a| project::fold_key_string(a).as_ref() != a.as_str())
                    {
                        p.aliases
                            .iter()
                            .map(|a| {
                                let fa = project::fold_key_string(a);
                                canonical_project_key_with(fa.as_ref(), |dom, bytes| {
                                    salt.hash_bytes(dom, bytes)
                                })
                            })
                            .collect()
                    } else {
                        Vec::new()
                    };
                    (salted_anc, salted_als, fkey, fanc, fals)
                } else {
                    (Vec::new(), Vec::new(), None, Vec::new(), Vec::new())
                };
                ProjectRef {
                    key: canonical_project_key_with(&p.key, |dom, bytes| salt.hash_bytes(dom, bytes)),
                    label: p.label.clone(),
                    group: p.group.clone(),
                    bucket: p.bucket,
                    ancestors,
                    aliases,
                    folded_key,
                    folded_ancestors,
                    folded_aliases,
                }
            });
            s.precomputed_project = Some(proj);
        }
        if s.precomputed_file_keys.is_none() {
            let pairs: Vec<(u64, u64)> = s
                .files
                .iter()
                .filter_map(|p| file_id.key_pair(p, s.cwd.as_deref(), file_pref.as_ref()))
                .collect();
            let mut fks: Vec<u64> = pairs
                .iter()
                .map(|&(k, _)| k)
                .map(|k| salt.hash_u64(b"file", k))
                .collect();
            fks.sort_unstable();
            fks.dedup();
            s.precomputed_file_keys = Some(fks);
            if pairs.iter().any(|&(e, f)| e != f) {
                let mut fks_f: Vec<u64> = pairs
                    .iter()
                    .map(|&(_, f)| salt.hash_u64(b"file", f))
                    .collect();
                fks_f.sort_unstable();
                fks_f.dedup();
                s.precomputed_file_keys_folded = Some(fks_f);
            }
        }
        for m in &mut s.msgs {
            salt_msg_in_place(m, salt);
        }
        for h in &mut s.first.alt {
            *h = salt.hash_u64(b"fp", *h);
        }
        for (h, _) in &mut s.sent {
            *h = salt.hash_u64(b"fp", *h);
        }
        for (h, _) in &mut s.sent_heads {
            *h = salt.hash_u64(b"fp", *h);
        }
        for (h, _) in &mut s.sent_short {
            *h = salt.hash_u64(b"short", *h);
        }
        let old_abort = std::mem::take(&mut s.abort_before);
        for (k, ts) in old_abort {
            s.abort_before.insert(salt.hash_u64(b"mkey", k), ts);
        }
        for r in &mut s.responses {
            r.key = r.key.map(|k| salt.hash_u64(b"resp", k));
        }
        for r in &mut s.response_updates {
            r.key = r.key.map(|k| salt.hash_u64(b"resp", k));
        }
    }

    for e in history.iter_mut() {
        e.session = rekey_pi_id(&e.session, salt);
        e.session = rekey_file_id_if_needed(std::mem::take(&mut e.session), &file_derived_ids, salt);
        salt_msg_in_place(&mut e.msg, salt);
    }

    if !excluded.is_empty() {
        let old = std::mem::take(excluded);
        for (src, id) in old {
            let id = rekey_file_id_if_needed(id, &file_derived_ids, salt);
            excluded.insert((src, rekey_pi_id(&id, salt)));
        }
    }

    if let Some(a) = app.as_deref_mut() {
        let old_sessions = std::mem::take(&mut a.sessions);
        for (sid, mut rec) in old_sessions {
            let new_sid = rekey_pi_id(&sid, salt);
            let new_sid = rekey_file_id_if_needed(new_sid, &file_derived_ids, salt);
            rec.parent = rec
                .parent
                .as_deref()
                .map(|p| rekey_file_id_if_needed(rekey_pi_id(p, salt), &file_derived_ids, salt));
            for m in &mut rec.messages {
                m.key = salt.hash_u64(b"t3msg", m.key);
            }
            a.sessions.insert(new_sid, rec);
        }
        for m in &mut a.unplaced {
            m.key = salt.hash_u64(b"t3msg", m.key);
        }
    }
}

pub struct ValidatedImport {
    pub machine_id: String,
    pub case_folding: bool,
    pub salt_check: String,
    pub from: NaiveDate,
    pub to: NaiveDate,
    pub from_ms: Option<Ms>,
    pub to_ms: Option<Ms>,
    pub exact_window: Option<ExportExactWindow>,
    pub homes: [u64; SourceId::ALL.len()],
    pub retention_days: [Option<u64>; SourceId::ALL.len()],
    pub app_record: bool,
    pub skipped_records: u64,
    pub truncated_records: u64,
    pub excluded: Vec<(SourceId, String)>,
    pub sessions: Vec<SessionSummary>,
    pub history: Vec<history::Entry>,
    pub t3: Option<AppRecord>,
}

/// Returns an error reason when an `--exact-window` export is imported into a scan whose `[from_ms, to_ms]` differs.
pub fn exact_window_mismatch_reason(imp: &ValidatedImport, from_ms: Ms, to_ms: Ms) -> Option<String> {
    let ew = imp.exact_window?;
    if ew.from_ms != from_ms || ew.to_ms != to_ms {
        Some(format!(
            "export was built with --exact-window for {}..{} (ms {}..{}) and cannot be imported into a different scan window (ms {}..{}); re-export without --exact-window or match the scan period",
            imp.from, imp.to, ew.from_ms, ew.to_ms, from_ms, to_ms
        ))
    } else {
        None
    }
}

/// Reads and strictly validates an exported session file. Refuses any incompatible schema version plainly.
pub fn read_file(path: &Path) -> Result<ValidatedImport, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("could not read export {}: {e}", path.display()))?;
    parse_bytes(&bytes).map_err(|e| format!("{}: {e}", path.display()))
}

#[derive(Deserialize)]
struct SchemaProbe {
    #[serde(default)]
    schema: Option<serde_json::Value>,
}

pub fn parse_bytes(bytes: &[u8]) -> Result<ValidatedImport, String> {
    match serde_json::from_slice::<ExportDoc>(bytes) {
        Ok(doc) => {
            if doc.schema != EXPORT_SCHEMA_VERSION {
                return Err(format!(
                    "export schema version {} is not supported (expected {EXPORT_SCHEMA_VERSION})",
                    doc.schema
                ));
            }
            validate(doc)
        }
        Err(doc_err) => {
            let trimmed = bytes
                .iter()
                .position(|b| !b.is_ascii_whitespace())
                .map_or(&[][..], |i| &bytes[i..]);
            if !trimmed.starts_with(b"{") {
                if serde_json::from_slice::<serde::de::IgnoredAny>(bytes).is_ok() {
                    return Err("export must be a JSON object".into());
                }
                return Err(format!("invalid export JSON: {doc_err}"));
            }
            if let Ok(probe) = serde_json::from_slice::<SchemaProbe>(bytes) {
                match probe.schema.and_then(|v| v.as_u64()) {
                    Some(schema) if schema != EXPORT_SCHEMA_VERSION as u64 => {
                        return Err(format!(
                            "export schema version {schema} is not supported (expected {EXPORT_SCHEMA_VERSION})"
                        ));
                    }
                    None => {
                        return Err(format!(
                            "missing or invalid export schema version (expected {EXPORT_SCHEMA_VERSION})"
                        ));
                    }
                    Some(_) => {}
                }
                return Err(format!("invalid export format: {doc_err}"));
            }
            Err(format!("invalid export JSON: {doc_err}"))
        }
    }
}

fn validate(doc: ExportDoc) -> Result<ValidatedImport, String> {
    if doc.machine_id.len() < 16
        || doc.machine_id.len() > 64
        || !doc.machine_id.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err("machineId must be 16 to 64 hex characters".into());
    }
    let _ = parse_hex_u64(&doc.salt_check, "saltCheck")?;
    let from = NaiveDate::parse_from_str(&doc.period.from, "%Y-%m-%d").map_err(|_| "invalid period.from date")?;
    let to = NaiveDate::parse_from_str(&doc.period.to, "%Y-%m-%d").map_err(|_| "invalid period.to date")?;
    if from > to {
        return Err("export period.from is after period.to".into());
    }
    if let Some(ms) = doc.period.from_ms {
        check_ts(ms, "period.fromMs")?;
    }
    if let Some(ms) = doc.period.to_ms {
        check_ts(ms, "period.toMs")?;
    }
    if let (Some(a), Some(b)) = (doc.period.from_ms, doc.period.to_ms) {
        if a > b {
            return Err("export period.fromMs is after period.toMs".into());
        }
    }
    if let Some(ew) = doc.exact_window {
        check_ts(ew.from_ms, "exactWindow.fromMs")?;
        check_ts(ew.to_ms, "exactWindow.toMs")?;
        if ew.from_ms > ew.to_ms {
            return Err("export exactWindow.fromMs is after exactWindow.toMs".into());
        }
    }
    if doc.skipped_records > MAX_SKIPPED_OR_TRUNCATED || doc.truncated_records > MAX_SKIPPED_OR_TRUNCATED {
        return Err("skippedRecords or truncatedRecords exceeds cap".into());
    }
    let mut homes = [0u64; SourceId::ALL.len()];
    for (k, v) in doc.homes {
        let s = SourceId::from_id(&k).ok_or_else(|| format!("unknown source {k:?} in homes"))?;
        if v > MAX_HOMES_PER_SOURCE {
            return Err(format!("homes count for {k} exceeds cap"));
        }
        homes[s as usize] = v;
    }
    let mut retention_days = [None; SourceId::ALL.len()];
    for (k, v) in doc.retention_days {
        let s = SourceId::from_id(&k).ok_or_else(|| format!("unknown source {k:?} in retentionDays"))?;
        if v > MAX_RETENTION_DAYS {
            return Err(format!("retentionDays for {k} exceeds cap"));
        }
        retention_days[s as usize] = Some(v);
    }
    let mut excluded = Vec::with_capacity(doc.excluded.len());
    for e in doc.excluded {
        let s = SourceId::from_id(&e.source).ok_or_else(|| format!("unknown source {:?} in excluded", e.source))?;
        check_clean_text(&e.session_id, "excluded.sessionId", MAX_ID_LEN, true)?;
        excluded.push((s, e.session_id));
    }
    let mut sessions = Vec::with_capacity(doc.sessions.len());
    for es in doc.sessions {
        let source = SourceId::from_id(&es.source).ok_or_else(|| format!("unknown source {:?} in session", es.source))?;
        check_clean_text(&es.id, "session.id", MAX_ID_LEN, true)?;
        if let Some(d) = es.dedup_id.as_deref() {
            check_clean_text(d, "session.dedupId", MAX_ID_LEN, true)?;
        }
        if let Some(p) = es.parent.as_deref() {
            check_clean_text(p, "session.parent", MAX_ID_LEN, true)?;
        }
        let _ = parse_hex_u64(&es.content_hash, "session.contentHash")?;
        let content_digest = es
            .content_digest
            .as_deref()
            .map(|h| parse_hex_u64(h, "session.contentDigest"))
            .transpose()?;
        let origin = Origin::from_id(&es.origin).ok_or_else(|| format!("unknown origin {:?} in session", es.origin))?;
        let origin_rule = match es.origin_rule.as_deref() {
            Some(r) => Some(intern_origin_rule(r).ok_or_else(|| format!("unknown originRule {r:?}"))?),
            None => None,
        };
        let project = match es.project {
            Some(p) => {
                if p.key.is_empty() || p.label.is_empty() {
                    return Err("project key and label must not be empty".into());
                }
                check_clean_text(&p.key, "project.key", MAX_KEY_LEN, false)?;
                check_clean_text(&p.label, "project.label", MAX_LABEL_LEN, false)?;
                if let Some(g) = p.group.as_deref() {
                    if g.is_empty() {
                        return Err("project.group must not be empty".into());
                    }
                    check_clean_text(g, "project.group", MAX_LABEL_LEN, false)?;
                }
                if p.ancestors.len() > 64 || p.folded_ancestors.len() > 64 {
                    return Err("project.ancestors exceeds depth cap".into());
                }
                if p.aliases.len() > 32 || p.folded_aliases.len() > 32 {
                    return Err("project.aliases exceeds cap".into());
                }
                for a in &p.ancestors {
                    let Some(hex) = a.strip_prefix("dir:") else {
                        return Err("project.ancestors must contain salted dir: keys".into());
                    };
                    let _ = parse_hex_u64(hex, "project.ancestors")?;
                }
                for a in &p.aliases {
                    let Some(hex) = a.strip_prefix("dir:") else {
                        return Err("project.aliases must contain salted dir: keys".into());
                    };
                    let _ = parse_hex_u64(hex, "project.aliases")?;
                }
                if let Some(fk) = p.folded_key.as_deref() {
                    let Some(hex) = fk.strip_prefix("dir:").or_else(|| fk.strip_prefix("runtime:")) else {
                        return Err("project.foldedKey must be a salted dir: or runtime: key".into());
                    };
                    let _ = parse_hex_u64(hex, "project.foldedKey")?;
                }
                for a in &p.folded_ancestors {
                    let Some(hex) = a.strip_prefix("dir:") else {
                        return Err("project.foldedAncestors must contain salted dir: keys".into());
                    };
                    let _ = parse_hex_u64(hex, "project.foldedAncestors")?;
                }
                for a in &p.folded_aliases {
                    let Some(hex) = a.strip_prefix("dir:") else {
                        return Err("project.foldedAliases must contain salted dir: keys".into());
                    };
                    let _ = parse_hex_u64(hex, "project.foldedAliases")?;
                }
                Some(ProjectRef {
                    key: p.key,
                    label: p.label,
                    group: p.group,
                    bucket: p.bucket,
                    ancestors: p.ancestors,
                    aliases: p.aliases,
                    folded_key: p.folded_key,
                    folded_ancestors: p.folded_ancestors,
                    folded_aliases: p.folded_aliases,
                })
            }
            None => None,
        };
        if es.first.words > MAX_FIRST_FIELD
            || es.first.lines > MAX_FIRST_FIELD
            || es.first.structured_lines > MAX_FIRST_FIELD
        {
            return Err("session.first counts exceed cap".into());
        }
        if es.tool_calls > MAX_COUNT_PER_SESSION
            || es.spawns > MAX_COUNT_PER_SESSION
            || es.commits > MAX_COUNT_PER_SESSION
            || es.pull_requests > MAX_COUNT_PER_SESSION
            || es.test_runs > MAX_COUNT_PER_SESSION
            || es.bytes > MAX_BYTES
        {
            return Err("session counter exceeds cap".into());
        }
        let mut models = Vec::with_capacity(es.models.len());
        for model in es.models {
            match model {
                ExportModel::Public(s) => {
                    check_clean_text(&s, "session.models", MAX_MODEL_LEN, true)?;
                    if !is_export_safe_model(&s) {
                        return Err("session.models must not contain a local model path, weight filename, or non-public provider/model ID".into());
                    }
                    models.push(s);
                }
                ExportModel::Redacted { family, version, id } => {
                    if !matches!(family.as_str(), "claude" | "gpt" | "gemini" | "other") {
                        return Err(format!("invalid redacted model family {family:?}"));
                    }
                    if let Some(v) = version.as_deref() {
                        if !crate::model::is_valid_unlisted_version(v) {
                            return Err(format!("invalid redacted model version {v:?}"));
                        }
                    }
                    let _ = parse_hex_u64(&id, "session.models.id")?;
                    models.push(crate::model::format_unlisted_model(&family, version.as_deref(), &id));
                }
            }
        }
        let mut msgs = Vec::with_capacity(es.msgs.len());
        for m in &es.msgs {
            msgs.push(import_msg(m)?);
        }
        let mut alt = Vec::with_capacity(es.first.alt.len());
        for h in &es.first.alt {
            alt.push(parse_hex_u64(h, "first.alt")?);
        }
        let mut sent = Vec::with_capacity(es.sent.len());
        for (h, ts) in &es.sent {
            sent.push((parse_hex_u64(h, "sent")?, check_ts(*ts, "sent.ts")?));
        }
        let mut sent_heads = Vec::with_capacity(es.sent_heads.len());
        for (h, ts) in &es.sent_heads {
            sent_heads.push((parse_hex_u64(h, "sentHeads")?, check_ts(*ts, "sentHeads.ts")?));
        }
        let mut sent_short = Vec::with_capacity(es.sent_short.len());
        for (h, ts) in &es.sent_short {
            sent_short.push((parse_hex_u64(h, "sentShort")?, check_ts(*ts, "sentShort.ts")?));
        }
        for &ts in &es.sent_calls {
            check_ts(ts, "sentCalls")?;
        }
        for &ts in &es.interruptions {
            check_ts(ts, "interruptions")?;
        }
        let mut abort_before = HashMap::with_capacity(es.abort_before.len());
        for (h, ts) in &es.abort_before {
            abort_before.insert(parse_hex_u64(h, "abortBefore")?, check_ts(*ts, "abortBefore.ts")?);
        }
        let import_resp = |r: &ExportResponse| -> Result<ResponseRec, String> {
            check_ts(r.ts, "response.ts")?;
            if (r.model as usize) >= models.len() {
                return Err(format!("response model index {} out of bounds", r.model));
            }
            if r.tokens.input > MAX_TOKENS_PER_RESPONSE
                || r.tokens.output > MAX_TOKENS_PER_RESPONSE
                || r.tokens.cache_read > MAX_TOKENS_PER_RESPONSE
                || r.tokens.cache_write > MAX_TOKENS_PER_RESPONSE
                || r.tokens.reasoning > MAX_TOKENS_PER_RESPONSE
            {
                return Err("response token count exceeds cap".into());
            }
            Ok(ResponseRec {
                ts: r.ts,
                key: r.key.as_deref().map(|s| parse_hex_u64(s, "response.key")).transpose()?,
                model: r.model,
                tokens: Tokens {
                    input: r.tokens.input,
                    output: r.tokens.output,
                    cache_read: r.tokens.cache_read,
                    cache_write: r.tokens.cache_write,
                    reasoning: r.tokens.reasoning,
                },
            })
        };
        let mut responses = Vec::with_capacity(es.responses.len());
        for r in &es.responses {
            responses.push(import_resp(r)?);
        }
        let mut response_updates = Vec::with_capacity(es.response_updates.len());
        for r in &es.response_updates {
            response_updates.push(import_resp(r)?);
        }
        for &ts in &es.spawn_ts {
            check_ts(ts, "spawnTs")?;
        }
        for &(ts, n) in &es.commit_ts {
            check_ts(ts, "commitTs")?;
            if n > MAX_COUNT_PER_SESSION {
                return Err("commitTs count exceeds cap".into());
            }
        }
        for &(ts, n) in &es.pr_ts {
            check_ts(ts, "prTs")?;
            if n > MAX_COUNT_PER_SESSION {
                return Err("prTs count exceeds cap".into());
            }
        }
        for &(ts, n) in &es.test_ts {
            check_ts(ts, "testTs")?;
            if n > MAX_COUNT_PER_SESSION {
                return Err("testTs count exceeds cap".into());
            }
        }
        let mut file_keys = Vec::with_capacity(es.file_keys.len());
        for h in &es.file_keys {
            file_keys.push(parse_hex_u64(h, "fileKeys")?);
        }
        let mut file_keys_folded = Vec::with_capacity(es.file_keys_folded.len());
        for h in &es.file_keys_folded {
            file_keys_folded.push(parse_hex_u64(h, "fileKeysFolded")?);
        }
        let mut file_edits = Vec::with_capacity(es.file_edits.len());
        for (h, ts) in &es.file_edits {
            file_edits.push((parse_hex_u64(h, "fileEdits")?, check_ts(*ts, "fileEdits.ts")?));
        }
        let mut file_edits_folded = Vec::with_capacity(es.file_edits_folded.len());
        for (h, ts) in &es.file_edits_folded {
            file_edits_folded.push((parse_hex_u64(h, "fileEditsFolded")?, check_ts(*ts, "fileEditsFolded.ts")?));
        }
        let mut stack = Stack::default();
        for (tag, count) in &es.stack {
            if *count > MAX_STACK_COUNT {
                return Err("stack count exceeds cap".into());
            }
            let interned = project::intern_stack_tag(tag).ok_or_else(|| format!("unknown stack tag {tag:?}"))?;
            stack.insert_tag(interned, *count);
        }
        let mut stack_ts = Vec::with_capacity(es.stack_ts.len());
        for (ts, tag, count) in &es.stack_ts {
            check_ts(*ts, "stackTs.ts")?;
            if *count > MAX_STACK_COUNT {
                return Err("stackTs count exceeds cap".into());
            }
            let interned = project::intern_stack_tag(tag).ok_or_else(|| format!("unknown stack tag {tag:?}"))?;
            stack_ts.push((*ts, interned, *count));
        }
        let mut acts = Vec::with_capacity(es.acts.len());
        for a in &es.acts {
            acts.push(import_act(a, msgs.len())?);
        }
        let mut intervals = Vec::with_capacity(es.intervals.len());
        for [a, b] in es.intervals {
            check_ts(a, "intervals.start")?;
            check_ts(b, "intervals.end")?;
            if a > b {
                return Err("interval start is after end".into());
            }
            intervals.push((a, b));
        }
        sessions.push(SessionSummary {
            sample_route: es.sample_route,
            source,
            machine: 0,
            also_on: Vec::new(),
            id: es.id,
            id_from_filename: false,
            parent_from_filename: false,
            dedup_id: es.dedup_id,
            content_digest,
            parent: es.parent,
            origin,
            origin_rule,
            cwd: None,
            repo: None,
            repo_key: None,
            precomputed_project: Some(project),
            precomputed_file_keys: Some(file_keys),
            precomputed_file_keys_folded: (!file_keys_folded.is_empty()).then_some(file_keys_folded),
            precomputed_file_edits: (!file_edits.is_empty()).then_some(file_edits),
            precomputed_file_edits_folded: (!file_edits_folded.is_empty()).then_some(file_edits_folded),
            client: None,
            msgs,
            first: FirstMessage {
                words: es.first.words,
                lines: es.first.lines,
                structured_lines: es.first.structured_lines,
                alt,
            },
            sent,
            sent_heads,
            sent_short,
            sent_calls: es.sent_calls,
            interruptions: es.interruptions,
            abort_before,
            models,
            responses,
            response_updates,
            tool_calls: es.tool_calls,
            spawns: es.spawns,
            commits: es.commits,
            pull_requests: es.pull_requests,
            test_runs: es.test_runs,
            spawn_ts: es.spawn_ts,
            commit_ts: es.commit_ts,
            pr_ts: es.pr_ts,
            test_ts: es.test_ts,
            file_edit_ts: Vec::new(),
            stack_ts,
            files: HashSet::new(),
            stack,
            intervals,
            acts,
            turns: None,
            bytes: es.bytes,
            counts: Counts::default(),
        });
    }

    let mut history = Vec::with_capacity(doc.history.len());
    for he in doc.history {
        let source = SourceId::from_id(&he.source).ok_or_else(|| format!("unknown source {:?} in history", he.source))?;
        check_clean_text(&he.session, "history.session", MAX_ID_LEN, true)?;
        if let Some(lbl) = he.project_label.as_deref() {
            if lbl.is_empty() {
                return Err("history.projectLabel must not be empty".into());
            }
            check_clean_text(lbl, "history.projectLabel", MAX_LABEL_LEN, false)?;
        }
        history.push(history::Entry {
            source,
            machine: 0,
            session: he.session,
            msg: import_msg(&he.msg)?,
            project: None,
            precomputed_label: he.project_label,
        });
    }

    let t3 = match doc.t3 {
        Some(t) => {
            let mut app = AppRecord::default();
            for (sid, ts) in t.sessions {
                check_clean_text(&sid, "t3.sessionId", MAX_ID_LEN, true)?;
                if let Some(p) = ts.parent.as_deref() {
                    check_clean_text(p, "t3.parent", MAX_ID_LEN, true)?;
                }
                let started_by = parse_who(&ts.started_by)?;
                let mut messages = Vec::with_capacity(ts.messages.len());
                for m in ts.messages {
                    check_ts(m.ts, "t3.message.ts")?;
                    let key = parse_hex_u64(&m.key, "t3.message.key")?;
                    messages.push(T3Msg { rowid: 0, key, ts: m.ts, who: parse_who(&m.who)?, correction: m.correction, machine: 0 });
                }
                for &st in &ts.stops {
                    check_ts(st, "t3.stop")?;
                }
                app.sessions.insert(
                    sid,
                    T3Session { started_by, subagent: ts.subagent, parent: ts.parent, messages, stops: ts.stops },
                );
            }
            for m in t.unplaced {
                check_ts(m.ts, "t3.unplaced.ts")?;
                let key = parse_hex_u64(&m.key, "t3.unplaced.key")?;
                app.unplaced.push(T3Msg { rowid: 0, key, ts: m.ts, who: parse_who(&m.who)?, correction: m.correction, machine: 0 });
            }
            Some(app)
        }
        None => None,
    };

    Ok(ValidatedImport {
        machine_id: doc.machine_id.to_ascii_lowercase(),
        case_folding: doc.case_folding,
        salt_check: doc.salt_check.to_ascii_lowercase(),
        from,
        to,
        from_ms: doc.period.from_ms,
        to_ms: doc.period.to_ms,
        exact_window: doc.exact_window,
        homes,
        retention_days,
        app_record: doc.app_record,
        skipped_records: doc.skipped_records,
        truncated_records: doc.truncated_records,
        excluded,
        sessions,
        history,
        t3,
    })
}

fn clip_session_to_range(s: &mut SessionSummary, from: Ms, to: Ms) -> bool {
    let in_range = |ts: Ms| ts >= from && ts <= to;
    let all_in_range = s.acts.iter().all(|(ts, _)| in_range(*ts))
        && s.msgs.iter().all(|m| in_range(m.ts))
        && s.responses.iter().all(|r| in_range(r.ts))
        && s.response_updates.iter().all(|r| in_range(r.ts))
        && s.intervals.iter().all(|&(a, b)| in_range(a) && in_range(b))
        && s.spawn_ts.iter().all(|&ts| in_range(ts))
        && s.commit_ts.iter().all(|&(ts, _)| in_range(ts))
        && s.pr_ts.iter().all(|&(ts, _)| in_range(ts))
        && s.test_ts.iter().all(|&(ts, _)| in_range(ts))
        && s.precomputed_file_edits
            .as_ref()
            .is_none_or(|edits| edits.iter().all(|&(_, ts)| in_range(ts)))
        && s.stack_ts.iter().all(|&(ts, _, _)| in_range(ts))
        && s.interruptions.iter().all(|&ts| in_range(ts))
        && s.sent_calls.iter().all(|&ts| in_range(ts))
        && s.abort_before.values().all(|&ts| in_range(ts));
    if all_in_range {
        return !s.acts.is_empty() || !s.responses.is_empty();
    }

    let earliest_surviving_prompt_ts = s
        .msgs
        .iter()
        .filter(|m| !m.sidechain && in_range(m.ts))
        .map(|m| m.ts)
        .min();
    let dropped_earlier_prompt = match earliest_surviving_prompt_ts {
        None => s.msgs.iter().any(|m| !m.sidechain && !in_range(m.ts)),
        Some(t) => s.msgs.iter().any(|m| !m.sidechain && !in_range(m.ts) && m.ts < t),
    };

    let mut keep_msg = vec![false; s.msgs.len()];
    let mut remap = vec![0u32; s.msgs.len()];
    let mut next_idx = 0u32;
    let mut dropped_any_msg = false;
    for (i, m) in s.msgs.iter().enumerate() {
        if in_range(m.ts) {
            keep_msg[i] = true;
            remap[i] = next_idx;
            next_idx += 1;
        } else {
            dropped_any_msg = true;
        }
    }
    let mut idx = 0usize;
    s.msgs.retain(|_| {
        let keep = keep_msg[idx];
        idx += 1;
        keep
    });
    if dropped_any_msg {
        // Only reset `first` when a non-sidechain prompt before the earliest surviving prompt was
        // dropped (or all prompts were dropped), so end-only clips preserve `first` even if `msgs[].first` was omitted.
        if dropped_earlier_prompt {
            s.first = s
                .msgs
                .iter()
                .filter(|m| !m.sidechain)
                .filter_map(|m| m.first.as_ref())
                .next()
                .cloned()
                .unwrap_or_default();
        }
        for m in s.msgs.iter_mut() {
            if m.machine == Some("loop") {
                m.machine = None;
            }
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
    }

    // Recompute responses before acts so a response whose first update fell before `from`
    // contributes its first in-range timestamp to `acts`.
    let mut added_response_acts: Vec<Ms> = Vec::new();
    if s.response_updates.is_empty() {
        s.responses.retain(|r| in_range(r.ts));
    } else {
        let updated_keys: HashSet<u64> = s.response_updates.iter().filter_map(|r| r.key).collect();
        let mut collapsed: HashMap<u64, ResponseRec> = HashMap::new();
        for u in &s.response_updates {
            if !in_range(u.ts) {
                continue;
            }
            let Some(k) = u.key else { continue };
            collapsed
                .entry(k)
                .and_modify(|cur| cur.tokens.max(&u.tokens))
                .or_insert_with(|| u.clone());
        }
        let old_responses = std::mem::take(&mut s.responses);
        for r in old_responses {
            if let Some(k) = r.key.filter(|k| updated_keys.contains(k)) {
                if let Some(rep) = collapsed.remove(&k) {
                    if !in_range(r.ts) {
                        added_response_acts.push(rep.ts);
                    }
                    s.responses.push(rep);
                }
            } else if in_range(r.ts) {
                s.responses.push(r);
            }
        }
        let mut leftovers: Vec<ResponseRec> = collapsed.into_values().collect();
        leftovers.sort_by_key(|r| r.ts);
        for rep in leftovers {
            added_response_acts.push(rep.ts);
            s.responses.push(rep);
        }
        s.response_updates.retain(|r| in_range(r.ts));
    }

    let mut new_acts = Vec::with_capacity(s.acts.len() + added_response_acts.len());
    for &(ts, act) in &s.acts {
        if !in_range(ts) {
            continue;
        }
        match act {
            Act::Msg(i) if (i as usize) < keep_msg.len() && keep_msg[i as usize] => {
                new_acts.push((ts, Act::Msg(remap[i as usize])));
            }
            Act::Msg(_) => {}
            other => new_acts.push((ts, other)),
        }
    }
    if !added_response_acts.is_empty() {
        for ts in added_response_acts {
            new_acts.push((ts, Act::Other));
        }
        new_acts.sort_by_key(|a| a.0);
    }
    // Strip trailing Other/End after End/Stop to match SessionAcc::finish.
    let mut ended = false;
    new_acts.retain(|&(_, kind)| {
        if ended && matches!(kind, Act::Other | Act::End) {
            return false;
        }
        ended = matches!(kind, Act::End | Act::Stop);
        true
    });
    s.acts = new_acts;

    s.tool_calls = s.acts.iter().filter(|(_, a)| a.tool_kind().is_some()).count() as u32;

    s.spawn_ts.retain(|&ts| in_range(ts));
    s.spawns = s.spawn_ts.len() as u32;

    s.commit_ts.retain(|&(ts, _)| in_range(ts));
    s.commits = s.commit_ts.iter().fold(0u32, |acc, &(_, n)| acc.saturating_add(n));

    s.pr_ts.retain(|&(ts, _)| in_range(ts));
    s.pull_requests = s.pr_ts.iter().fold(0u32, |acc, &(_, n)| acc.saturating_add(n));

    s.test_ts.retain(|&(ts, _)| in_range(ts));
    s.test_runs = s.test_ts.iter().fold(0u32, |acc, &(_, n)| acc.saturating_add(n));

    if let Some(edits) = &mut s.precomputed_file_edits {
        edits.retain(|&(_, ts)| in_range(ts));
        let mut keys: Vec<u64> = edits.iter().map(|&(k, _)| k).collect();
        keys.sort_unstable();
        keys.dedup();
        s.precomputed_file_keys = Some(keys);
    }

    s.stack_ts.retain(|&(ts, _, _)| in_range(ts));
    let mut new_stack = Stack::default();
    for &(_, tag, count) in &s.stack_ts {
        new_stack.insert_tag(tag, count);
    }
    s.stack = new_stack;

    // Compact models to only those still referenced by remaining responses.
    let mut new_models: Vec<String> = Vec::new();
    let mut model_remap: HashMap<u16, u16> = HashMap::new();
    for r in &mut s.responses {
        let new_id = *model_remap.entry(r.model).or_insert_with(|| {
            let idx = new_models.len() as u16;
            if let Some(name) = s.models.get(r.model as usize) {
                new_models.push(name.clone());
            }
            idx
        });
        r.model = new_id;
    }
    s.models = new_models;

    s.interruptions.retain(|&ts| in_range(ts));
    s.sent_calls.retain(|&ts| in_range(ts));
    s.abort_before.retain(|_, &mut ts| in_range(ts));

    s.intervals.clear();
    let mut prev: Option<(Ms, Act)> = None;
    for &(ts, kind) in &s.acts {
        match (prev, s.intervals.last_mut()) {
            (Some((pts, pk)), Some(last)) if pk.joins(ts - pts) => last.1 = ts,
            _ => s.intervals.push((ts, ts)),
        }
        prev = Some((ts, kind));
    }
    s.intervals.retain(|(a, b)| b > a);
    !s.acts.is_empty() || !s.responses.is_empty()
}

pub struct MergeState {
    pub sessions: Vec<SessionSummary>,
    pub history: Vec<history::Entry>,
    pub app: Option<AppRecord>,
    pub excluded: HashSet<(SourceId, String)>,
    pub seen_machines: HashSet<String>,
    pub case_folding: bool,
    pub home_counts: [u64; SourceId::ALL.len()],
    pub t3_homes: u64,
    pub retentions: [Option<u64>; SourceId::ALL.len()],
    pub skipped_records: u64,
    pub truncated_records: u64,
}

fn apply_case_folding(s: &mut SessionSummary) {
    if let Some(fk) = s.precomputed_file_keys_folded.take() {
        s.precomputed_file_keys = Some(fk);
    }
    if let Some(fe) = s.precomputed_file_edits_folded.take() {
        s.precomputed_file_edits = Some(fe);
    }
    if let Some(Some(p)) = s.precomputed_project.as_mut() {
        if let Some(fk) = p.folded_key.take() {
            p.key = fk;
        }
        if !p.folded_ancestors.is_empty() {
            p.ancestors = std::mem::take(&mut p.folded_ancestors);
        }
        if !p.folded_aliases.is_empty() {
            p.aliases = std::mem::take(&mut p.folded_aliases);
        }
    }
}

/// Merges one or more validated imports into the local scan state at session level.
/// Never deduplicates within a single machine's local scan or within one import;
/// across machines, pairs copies by `(source, normalized id, content hash)` so
/// identical copies count once while same-ID sessions with different content remain separate.
pub fn merge(state: &mut MergeState, imports: Vec<ValidatedImport>, from_ms: Ms, to_ms: Ms) {
    let use_folded = state.case_folding || imports.iter().any(|i| i.case_folding);
    if use_folded {
        for s in &mut state.sessions {
            apply_case_folding(s);
        }
    }
    // Kept copy's id and its index in `state.sessions`, so a dropped copy's machine can join the kept one.
    let mut seen_across_machines: HashMap<(SourceId, String, u64), (String, usize)> = HashMap::new();
    for (i, s) in state.sessions.iter().enumerate() {
        let key = (s.source, normalized_session_id(s), session_content_hash(s));
        seen_across_machines.entry(key).or_insert_with(|| (s.id.clone(), i));
    }
    let mut id_remap: HashMap<String, String> = HashMap::new();
    let mut hist_seen: HashSet<(SourceId, String, Ms)> = state
        .history
        .iter()
        .map(|e| (e.source, e.session.to_ascii_lowercase(), e.msg.ts))
        .collect();

    let mut machine_index: HashMap<String, u32> = HashMap::new();
    let mut next_machine: u32 = if state.seen_machines.is_empty() { 0 } else { 1 };
    for mid in &state.seen_machines {
        machine_index.insert(mid.clone(), 0);
    }

    for imp in imports {
        let machine_idx = *machine_index.entry(imp.machine_id.clone()).or_insert_with(|| {
            let idx = next_machine;
            next_machine += 1;
            idx
        });
        let is_new_machine = state.seen_machines.insert(imp.machine_id.clone());
        if is_new_machine {
            for s in SourceId::ALL {
                state.home_counts[s as usize] = state.home_counts[s as usize].saturating_add(imp.homes[s as usize]);
            }
            if imp.app_record || imp.t3.is_some() {
                state.t3_homes = state.t3_homes.saturating_add(1);
            }
            state.skipped_records = state.skipped_records.saturating_add(imp.skipped_records);
            state.truncated_records = state.truncated_records.saturating_add(imp.truncated_records);
        }
        for s in SourceId::ALL {
            if let Some(d) = imp.retention_days[s as usize] {
                state.retentions[s as usize] = Some(state.retentions[s as usize].map_or(d, |cur| cur.min(d)));
            }
        }
        for ex in imp.excluded {
            state.excluded.insert(ex);
        }

        // Only compare against machines seen *before* this import so same-machine sessions are never collapsed.
        let mut batch_added: Vec<((SourceId, String, u64), (String, usize))> = Vec::new();
        for mut s in imp.sessions {
            s.machine = machine_idx;
            if use_folded {
                apply_case_folding(&mut s);
            }
            if !clip_session_to_range(&mut s, from_ms, to_ms) {
                continue;
            }
            let key = (s.source, normalized_session_id(&s), session_content_hash(&s));
            if let Some((existing_id, kept)) = seen_across_machines.get(&key) {
                if s.id != *existing_id {
                    id_remap.insert(s.id.clone(), existing_id.clone());
                }
                let k = &mut state.sessions[*kept];
                if k.machine != machine_idx && !k.also_on.contains(&machine_idx) {
                    k.also_on.push(machine_idx);
                }
            } else {
                batch_added.push((key, (s.id.clone(), state.sessions.len())));
                state.sessions.push(s);
            }
        }
        for (key, sid) in batch_added {
            seen_across_machines.entry(key).or_insert(sid);
        }

        let mut batch_hist: Vec<(SourceId, String, Ms)> = Vec::new();
        for mut e in imp.history {
            if e.msg.ts < from_ms || e.msg.ts > to_ms {
                continue;
            }
            e.machine = machine_idx;
            let hkey = (e.source, e.session.to_ascii_lowercase(), e.msg.ts);
            if !hist_seen.contains(&hkey) {
                batch_hist.push(hkey);
                state.history.push(e);
            }
        }
        hist_seen.extend(batch_hist);

        if let Some(imp_t3) = imp.t3 {
            let target = state.app.get_or_insert_with(AppRecord::default);
            merge_app_record(target, imp_t3, machine_idx, from_ms, to_ms);
        } else if imp.app_record {
            state.app.get_or_insert_with(AppRecord::default);
        }
    }

    // Apply any Pi/OhMyPi session ID remaps from cross-machine deduplication to parent links and T3 sessions.
    if !id_remap.is_empty() {
        let resolve = |id: &str| -> String {
            let mut cur = id;
            for _ in 0..8 {
                match id_remap.get(cur) {
                    Some(next) if next != cur => cur = next,
                    _ => break,
                }
            }
            cur.to_string()
        };
        for s in &mut state.sessions {
            if let Some(p) = s.parent.as_deref() {
                let mapped = resolve(p);
                if mapped != p {
                    s.parent = Some(mapped);
                }
            }
        }
        if let Some(app) = &mut state.app {
            let old_sessions = std::mem::take(&mut app.sessions);
            for (sid, mut rec) in old_sessions {
                let mapped_sid = resolve(&sid);
                if let Some(p) = rec.parent.as_deref() {
                    let mapped_p = resolve(p);
                    if mapped_p != p {
                        rec.parent = Some(mapped_p);
                    }
                }
                insert_t3_session(&mut app.sessions, mapped_sid, rec);
            }
        }
    }

    if !state.excluded.is_empty() {
        state.history.retain(|h| !state.excluded.contains(&(h.source, h.session.clone())));
        if let Some(app) = &mut state.app {
            for (_, id) in &state.excluded {
                app.sessions.remove(&id.to_ascii_lowercase());
            }
        }
    }
}

fn insert_t3_session(map: &mut HashMap<String, T3Session>, sid: String, mut incoming: T3Session) {
    if let Some(existing) = map.get_mut(&sid) {
        if existing.started_by == Who::System && incoming.started_by != Who::System {
            let sub = existing.subagent;
            *existing = incoming;
            existing.subagent |= sub;
            return;
        }
        existing.subagent |= incoming.subagent;
        if existing.parent.is_none() {
            existing.parent = incoming.parent.take();
        }
        let mut msg_seen: HashSet<(u64, Ms, &'static str, bool)> = existing
            .messages
            .iter()
            .map(|m| (m.key, m.ts, who_id(m.who), m.correction))
            .collect();
        for m in incoming.messages {
            if msg_seen.insert((m.key, m.ts, who_id(m.who), m.correction)) {
                existing.messages.push(m);
            }
        }
        existing.messages.sort_by_key(|m| m.ts);
        existing.stops.extend(incoming.stops);
        existing.stops.sort_unstable();
        existing.stops.dedup();
    } else {
        map.insert(sid, incoming);
    }
}

fn merge_app_record(target: &mut AppRecord, incoming: AppRecord, machine: u32, from_ms: Ms, to_ms: Ms) {
    for (sid, mut rec) in incoming.sessions {
        rec.messages.retain(|m| m.ts >= from_ms && m.ts <= to_ms);
        for m in &mut rec.messages {
            m.machine = machine;
        }
        rec.stops.retain(|&ts| ts >= from_ms && ts <= to_ms);
        insert_t3_session(&mut target.sessions, sid, rec);
    }
    let mut unplaced_seen: HashSet<(u64, Ms, &'static str, bool)> = target
        .unplaced
        .iter()
        .map(|m| (m.key, m.ts, who_id(m.who), m.correction))
        .collect();
    for mut m in incoming.unplaced {
        m.machine = machine;
        if m.ts >= from_ms && m.ts <= to_ms && unplaced_seen.insert((m.key, m.ts, who_id(m.who), m.correction)) {
            target.unplaced.push(m);
        }
    }
    target.unplaced.sort_by_key(|m| m.ts);
}
