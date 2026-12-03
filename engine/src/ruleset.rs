//! Rules kept as data in `rules/*.rules`, built into the binary and
//! replaceable at run time with `--rules DIR`.
//!
//! A file is a list of `[section]` headers, each followed by one value per
//! line. `#` starts a comment line; a value that starts with `#` or `[` is
//! written with a `\` before it. In `[numbers]` each line is `name = value`.

use std::collections::HashMap;
use std::path::Path;
use std::sync::OnceLock;

const FILES: &[(&str, &str)] = &[
    ("common.rules", include_str!("../rules/common.rules")),
    ("claude-code.rules", include_str!("../rules/claude-code.rules")),
    ("codex.rules", include_str!("../rules/codex.rules")),
    ("corrections.en.rules", include_str!("../rules/corrections.en.rules")),
    ("tool-kinds.rules", include_str!("../rules/tool-kinds.rules")),
];

#[derive(Default)]
pub struct Sections(HashMap<String, Vec<String>>);

impl Sections {
    pub fn parse(text: &str) -> Self {
        let mut out: HashMap<String, Vec<String>> = HashMap::new();
        let mut cur = String::new();
        for raw in text.lines() {
            let line = raw.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            if let Some(name) = line.strip_prefix('[').and_then(|l| l.strip_suffix(']')) {
                cur = name.trim().to_string();
                out.entry(cur.clone()).or_default();
                continue;
            }
            let value = line.strip_prefix('\\').unwrap_or(line);
            out.entry(cur.clone()).or_default().push(value.to_string());
        }
        Sections(out)
    }

    pub fn list(&self, section: &str) -> Vec<String> {
        self.0.get(section).cloned().unwrap_or_default()
    }

    pub fn number(&self, name: &str) -> Option<usize> {
        self.0.get("numbers")?.iter().find_map(|l| {
            let (k, v) = l.split_once('=')?;
            (k.trim() == name).then(|| v.trim().parse().ok())?
        })
    }
}

/// How one client program's user-role messages are sorted.
pub struct ClientRules {
    pub interruption: Vec<String>,
    pub injected: Vec<String>,
    pub skip_block: Vec<String>,
    pub request_marker: Vec<String>,
    pub command_tags: Vec<String>,
    pub shell_tags: Vec<String>,
    pub local_commands: Vec<String>,
    pub delegation_markers: Vec<String>,
    pub script_clients: Vec<String>,
    pub script_sources: Vec<String>,
}

impl ClientRules {
    fn from(s: &Sections) -> Self {
        ClientRules {
            interruption: s.list("interruption"),
            injected: s.list("injected"),
            skip_block: s.list("skip-block"),
            request_marker: s.list("request-marker"),
            command_tags: s.list("command-tags"),
            shell_tags: s.list("shell-tags"),
            local_commands: s.list("local-commands"),
            delegation_markers: s.list("delegation-markers"),
            script_clients: s.list("script-clients"),
            script_sources: s.list("script-sources"),
        }
    }

    pub fn is_local_command(&self, name: &str) -> bool {
        let n = name.trim().trim_start_matches('/');
        self.local_commands.iter().any(|c| c == n)
    }
}

/// A fixed opening with `*` for any text in between, matched at the start.
pub struct Template(Vec<String>);

impl Template {
    fn parse(s: &str) -> Self {
        Template(s.split('*').map(|p| p.trim().to_string()).collect())
    }

    pub fn matches(&self, text: &str) -> bool {
        let mut parts = self.0.iter();
        let Some(first) = parts.next() else { return false };
        let Some(mut rest) = text.strip_prefix(first.as_str()) else { return false };
        for p in parts {
            match rest.find(p.as_str()) {
                Some(i) => rest = &rest[i + p.len()..],
                None => return false,
            }
        }
        true
    }
}

pub struct Common {
    pub assistant_quote: Vec<String>,
    pub harness: Vec<Template>,
    pub brief_prefix: Vec<String>,
    pub brief_first_line: Vec<String>,
    pub message_tools: Vec<String>,
    pub message_tool_words: Vec<String>,
    pub message_keys: Vec<String>,
    pub start_tools: Vec<String>,
    pub spawn_tools: Vec<String>,
    pub long_brief_words: usize,
    pub loop_min_words: usize,
    pub loop_repeats: usize,
    pub template_min_words: usize,
    pub template_sessions: usize,
    pub status_report_chars: usize,
    pub agent_format_chars: usize,
    pub agent_format_bold: usize,
    pub agent_format_backticks: usize,
    pub agent_format_hashes: usize,
    pub sent_skew_seconds: usize,
    pub sent_short_window_seconds: usize,
    pub start_window_seconds: usize,
}

pub const TOOL_KINDS: [&str; 7] = ["read", "edit", "shell", "search", "web", "agent", "other"];
pub const OTHER_KIND: u8 = 6;

/// Tool names to kinds: exact names first, then substrings in section order.
pub struct ToolKinds {
    exact: HashMap<String, u8>,
    words: Vec<(String, u8)>,
}

impl ToolKinds {
    fn from(s: &Sections) -> Self {
        let mut exact = HashMap::new();
        let mut words = Vec::new();
        for kind in ["agent", "web", "search", "edit", "read", "shell"] {
            let k = TOOL_KINDS.iter().position(|x| *x == kind).unwrap() as u8;
            for v in s.list(kind) {
                match v.strip_prefix('~') {
                    Some(w) => words.push((w.to_ascii_lowercase(), k)),
                    None => {
                        exact.entry(v).or_insert(k);
                    }
                }
            }
        }
        for v in s.list("other") {
            exact.entry(v).or_insert(OTHER_KIND);
        }
        ToolKinds { exact, words }
    }

    pub fn kind(&self, name: &str) -> u8 {
        let last = name.rsplit("__").next().unwrap_or(name);
        if let Some(&k) = self.exact.get(last) {
            return k;
        }
        let lower = last.to_ascii_lowercase();
        self.words.iter().find(|(w, _)| lower.contains(w.as_str())).map_or(OTHER_KIND, |(_, k)| *k)
    }
}

/// One word of a phrase pattern: a word, `*` for any word, `pre*` or
/// `*suf` for a word with that start or end, and `$` for the end of a clause.
#[derive(Debug, Clone, PartialEq)]
enum P {
    Word(String),
    Any,
    Prefix(String),
    Suffix(String),
    End,
}

#[derive(Debug, Clone)]
pub struct Pattern(Vec<P>);

impl Pattern {
    fn parse(s: &str) -> Self {
        Pattern(
            s.split_whitespace()
                .map(|w| match w {
                    "*" => P::Any,
                    "$" => P::End,
                    w if w.len() > 1 && w.ends_with('*') => P::Prefix(w[..w.len() - 1].to_string()),
                    w if w.len() > 1 && w.starts_with('*') => P::Suffix(w[1..].to_string()),
                    w => P::Word(w.to_string()),
                })
                .collect(),
        )
    }

    fn matches_at(&self, toks: &[Tok], i: usize) -> bool {
        let mut j = i;
        for p in &self.0 {
            if *p == P::End {
                if !(j == toks.len() || (j > 0 && toks[j - 1].end)) {
                    return false;
                }
                continue;
            }
            let Some(t) = toks.get(j) else { return false };
            let ok = match p {
                P::Word(w) => t.word == *w,
                P::Any => true,
                P::Prefix(s) => t.word.starts_with(s.as_str()),
                P::Suffix(s) => t.word.ends_with(s.as_str()) && t.word.len() > s.len(),
                P::End => unreachable!(),
            };
            if !ok {
                return false;
            }
            j += 1;
        }
        true
    }
}

/// A word of a prompt, lowercased with its edge punctuation trimmed, and
/// whether a clause ends after it.
pub struct Tok {
    pub word: String,
    pub end: bool,
}

pub fn toks(normalized: &str) -> Vec<Tok> {
    let raw: Vec<&str> = normalized.split_whitespace().collect();
    let n = raw.len();
    raw.iter()
        .enumerate()
        .map(|(i, r)| Tok {
            word: r.trim_matches(|c: char| !(c.is_alphanumeric() || c == '\'')).to_string(),
            end: i + 1 == n || r.ends_with(['.', ',', '!', '?', ';', ':', ')']),
        })
        .filter(|t| !t.word.is_empty() || t.end)
        .collect()
}

pub struct Corrections {
    lead: Vec<Pattern>,
    not_lead: Vec<Pattern>,
    anywhere: Vec<Pattern>,
    not_anywhere: Vec<Pattern>,
    skip_lead: Vec<String>,
}

impl Corrections {
    fn from(s: &Sections) -> Self {
        let pats = |k: &str| s.list(k).iter().map(|l| Pattern::parse(l)).collect();
        Corrections {
            lead: pats("lead"),
            not_lead: pats("not-lead"),
            anywhere: pats("anywhere"),
            not_anywhere: pats("not-anywhere"),
            skip_lead: s.list("skip-lead"),
        }
    }

    /// Whether words that open a prompt, or appear anywhere in it, push back
    /// on what the agent did.
    pub fn matches(&self, toks: &[Tok]) -> bool {
        let mut lead = 0;
        while lead < toks.len() && self.skip_lead.iter().any(|w| *w == toks[lead].word) {
            lead += 1;
        }
        if lead < toks.len() && self.lead.iter().any(|p| p.matches_at(toks, lead)) && !self.not_lead.iter().any(|p| p.matches_at(toks, lead)) {
            return true;
        }
        (0..toks.len()).any(|i| self.anywhere.iter().any(|p| p.matches_at(toks, i)) && !self.not_anywhere.iter().any(|p| p.matches_at(toks, i)))
    }
}

pub struct Rules {
    pub common: Common,
    pub claude: ClientRules,
    pub codex: ClientRules,
    pub corrections: Corrections,
    pub tool_kinds: ToolKinds,
}

impl Rules {
    fn from(files: &HashMap<&str, String>) -> Result<Self, String> {
        let get = |name: &str| Sections::parse(files.get(name).map_or("", |s| s.as_str()));
        let c = get("common.rules");
        let num = |k: &str| c.number(k).ok_or_else(|| format!("common.rules: [numbers] needs {k}"));
        Ok(Rules {
            common: Common {
                assistant_quote: c.list("assistant-quote"),
                harness: c.list("harness").iter().map(|t| Template::parse(t)).collect(),
                brief_prefix: c.list("brief-prefix"),
                brief_first_line: c.list("brief-first-line"),
                message_tools: c.list("message-tools"),
                message_tool_words: c.list("message-tool-words"),
                message_keys: c.list("message-keys"),
                start_tools: c.list("start-tools"),
                spawn_tools: c.list("spawn-tools"),
                long_brief_words: num("long-brief-words")?,
                loop_min_words: num("loop-min-words")?,
                loop_repeats: num("loop-repeats")?,
                template_min_words: num("template-min-words")?,
                template_sessions: num("template-sessions")?,
                status_report_chars: num("status-report-chars")?,
                agent_format_chars: num("agent-format-chars")?,
                agent_format_bold: num("agent-format-bold")?,
                agent_format_backticks: num("agent-format-backticks")?,
                agent_format_hashes: num("agent-format-hashes")?,
                sent_skew_seconds: num("sent-skew-seconds")?,
                sent_short_window_seconds: num("sent-short-window-seconds")?,
                start_window_seconds: num("start-window-seconds")?,
            },
            claude: ClientRules::from(&get("claude-code.rules")),
            codex: ClientRules::from(&get("codex.rules")),
            corrections: Corrections::from(&get("corrections.en.rules")),
            tool_kinds: ToolKinds::from(&get("tool-kinds.rules")),
        })
    }
}

static RULES: OnceLock<Rules> = OnceLock::new();

/// Loads the rules once: the built-in files, each replaced by a file of the
/// same name in `dir` when there is one.
pub fn init(dir: Option<&Path>) -> Result<(), String> {
    let mut files: HashMap<&str, String> = FILES.iter().map(|(n, t)| (*n, t.to_string())).collect();
    if let Some(d) = dir {
        for (name, _) in FILES {
            if let Ok(t) = std::fs::read_to_string(d.join(name)) {
                files.insert(name, t);
            }
        }
    }
    let r = Rules::from(&files)?;
    let _ = RULES.set(r);
    Ok(())
}

pub fn get() -> &'static Rules {
    RULES.get_or_init(|| {
        let files: HashMap<&str, String> = FILES.iter().map(|(n, t)| (*n, t.to_string())).collect();
        Rules::from(&files).expect("built-in rules parse")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_sections_escapes_and_numbers() {
        let s = Sections::parse("# note\n[a]\nx\n\\# kept\n\\[not a section]\n\n[numbers]\nn = 4\n");
        assert_eq!(s.list("a"), ["x", "# kept", "[not a section]"]);
        assert_eq!(s.number("n"), Some(4));
        assert_eq!(s.number("m"), None);
    }

    #[test]
    fn patterns_match_words_wildcards_and_clause_ends() {
        let t = toks("no, use the second option");
        assert!(Pattern::parse("no $").matches_at(&t, 0));
        assert!(!Pattern::parse("no $").matches_at(&toks("no results here"), 0));
        assert!(Pattern::parse("stop *ing").matches_at(&toks("stop adding comments"), 0));
        assert!(!Pattern::parse("stop *ing").matches_at(&toks("stop ing"), 0));
        assert!(Pattern::parse("overcomplicat*").matches_at(&toks("overcomplicating"), 0));
        assert!(Pattern::parse("wrong * $").matches_at(&toks("wrong branch, i wanted x"), 0));
        assert!(!Pattern::parse("wrong * $").matches_at(&toks("wrong answers should be red"), 0));
    }

    #[test]
    fn templates_match_fixed_openings_with_gaps() {
        let t = Template::parse("Delegated task * reached a terminal state");
        assert!(t.matches("Delegated task dt_1 reached a terminal state. Use task_status"));
        assert!(!t.matches("Delegated task dt_1 is running"));
        assert!(!t.matches("I Delegated task x reached a terminal state"));
        assert!(Template::parse("[T3 Code: scheduled task").matches("[T3 Code: scheduled task \"x\" sent this prompt"));
    }

    #[test]
    fn tool_kinds_from_names() {
        let k = &get().tool_kinds;
        let kind = |n: &str| TOOL_KINDS[k.kind(n) as usize];
        assert_eq!(kind("Bash"), "shell");
        assert_eq!(kind("exec_command"), "shell");
        assert_eq!(kind("Edit"), "edit");
        assert_eq!(kind("apply_patch"), "edit");
        assert_eq!(kind("Read"), "read");
        assert_eq!(kind("Grep"), "search");
        assert_eq!(kind("WebFetch"), "web");
        assert_eq!(kind("mcp__firecrawl__firecrawl_scrape"), "web");
        assert_eq!(kind("Agent"), "agent");
        assert_eq!(kind("mcp__t3-code__delegate_task"), "agent");
        assert_eq!(kind("TodoWrite"), "other");
        assert_eq!(kind("ExitPlanMode"), "other");
    }
}
