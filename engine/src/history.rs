//! Prompt history: Claude Code's `history.jsonl` (`display`, `project`,
//! `sessionId`, `timestamp`) and Codex's (`session_id`, `text`, `ts`). It
//! outlives the session transcripts. Each line is classified as it is read
//! and only the verdict is kept; `pastedContents` is never decoded.

use crate::event::{hash, SourceId};
use crate::json::Text;
use crate::rules::{self, Typed};
use crate::scan::{for_each_line, open_input};
use crate::session::{Msg, WYWO_MARKER};
use crate::time::Ms;
use serde::Deserialize;
use std::collections::HashMap;
use std::path::Path;

pub struct Entry {
    pub source: SourceId,
    /// Machine index assigned during cross-machine merges (0 = local scan).
    pub machine: u32,
    pub session: String,
    pub msg: Msg,
    /// The folder Claude Code recorded the prompt in. Only a project label is ever made from it.
    pub project: Option<String>,
    /// Precomputed non-bucket project label from an imported export (no path).
    pub precomputed_label: Option<String>,
}

#[derive(Deserialize)]
struct ClaudeLine<'a> {
    #[serde(borrow, default)]
    display: Text<'a>,
    #[serde(rename = "sessionId", borrow, default)]
    session_id: Text<'a>,
    #[serde(borrow, default)]
    project: Text<'a>,
    #[serde(default)]
    timestamp: Option<i64>,
}

#[derive(Deserialize)]
struct CodexLine<'a> {
    #[serde(borrow, default)]
    session_id: Text<'a>,
    #[serde(borrow, default)]
    text: Text<'a>,
    #[serde(default)]
    ts: Option<i64>,
}

fn entry(source: SourceId, session: &str, ts: Ms, typed: Typed, project: Option<&str>) -> Option<Entry> {
    let Typed::Prompt { text, quoted } = typed else { return None };
    let machine = if quoted { None } else { rules::machine_reason(&text) };
    let short = rules::word_count(&text) <= crate::ruleset::get().common.long_brief_words;
    Some(Entry {
        source,
        machine: 0,
        session: session.to_ascii_lowercase(),
        project: project.filter(|p| !p.is_empty()).map(str::to_owned),
        precomputed_label: None,
        msg: Msg {
            ts,
            key: hash(session.as_bytes()) ^ (ts as u64).rotate_left(29),
            sidechain: false,
            quoted,
            chat_relay: false,
            machine,
            fp: rules::fingerprint(&text),
            rest_fp: rules::rest_fingerprint(&text),
            short: rules::short_key(&text),
            loop_key: rules::loop_key(&text),
            template: rules::template_form(&text),
            correction: machine.is_none() && short && rules::is_correction(&text),
            first: None,
        },
    })
}

#[derive(Default)]
pub struct HistoryFile {
    pub entries: Vec<Entry>,
    pub lines: u64,
    pub bad: u64,
    pub local: u64,
    pub bytes: u64,
    pub unreadable: bool,
}

/// Reads one history file, keeping the prompts between `from` and `to`.
pub fn read(path: &Path, source: SourceId, from: Ms, to: Ms) -> HistoryFile {
    let unreadable = || HistoryFile { unreadable: true, ..HistoryFile::default() };
    let Ok(f) = open_input(path) else { return unreadable() };
    let mut out = HistoryFile::default();
    let mut buf = vec![0u8; 1 << 20];
    let mut first = HashMap::<String, (Ms, bool)>::new();
    let mut probe_sids = std::collections::HashSet::<String>::new();
    let mut ordinary_sids = std::collections::HashSet::<String>::new();
    let mut ambiguous_codex: Vec<(usize, String)> = Vec::new();
    let r = for_each_line(f, &mut buf, |l| {
        out.lines += 1;
        let mut take = |ts: Ms, sid: &str, typed: Typed, project: Option<&str>| -> Option<usize> {
            let sid_low = sid.to_ascii_lowercase();
            if let Typed::Prompt { text, .. } = &typed {
                let earliest = first.entry(sid_low).or_insert((ts, text.starts_with(WYWO_MARKER)));
                if ts < earliest.0 {
                    *earliest = (ts, text.starts_with(WYWO_MARKER));
                }
            }
            if ts < from || ts > to {
                return None;
            }
            match typed {
                Typed::Local => {
                    out.local += 1;
                    None
                }
                t => {
                    if let Some(e) = entry(source, sid, ts, t, project) {
                        let idx = out.entries.len();
                        out.entries.push(e);
                        Some(idx)
                    } else {
                        None
                    }
                }
            }
        };
        let ok = match source {
            SourceId::ClaudeCode => serde_json::from_slice::<ClaudeLine>(l).ok().and_then(|h| {
                let (ts, sid, d) = (h.timestamp?, h.session_id.as_deref()?, h.display.as_deref()?);
                take(ts, sid, rules::classify_history_display(d, &crate::ruleset::get().claude), h.project.as_deref());
                Some(())
            }),
            SourceId::Codex => serde_json::from_slice::<CodexLine>(l).ok().and_then(|h| {
                let (secs, sid, t) = (h.ts?, h.session_id.as_deref()?, h.text.as_deref()?);
                let ts = secs.checked_mul(1000)?;
                let rules = &crate::ruleset::get().codex;
                let trimmed = t.trim();
                let is_slash_status = trimmed.eq_ignore_ascii_case("/status");
                let is_pty_frag = rules::is_codex_probe_fragment(t);
                if is_pty_frag || is_slash_status {
                    probe_sids.insert(sid.to_ascii_lowercase());
                }
                let typed = if rules::is_codex_local_command(t, rules) || is_pty_frag {
                    Typed::Local
                } else {
                    rules::classify_user_text(&[t], false, rules)
                };
                if let Some(idx) = take(ts, sid, typed, None) {
                    if rules::is_codex_ambiguous_probe(t) {
                        ambiguous_codex.push((idx, sid.to_ascii_lowercase()));
                    } else {
                        ordinary_sids.insert(sid.to_ascii_lowercase());
                    }
                }
                Some(())
            }),
            _ => None,
        };
        if ok.is_none() {
            out.bad += 1;
        }
    });
    let Ok(bytes) = r else { return unreadable() };
    out.bytes = bytes;
    // Drop ambiguous probe words ONLY when the session has probe evidence and no ordinary prompts.
    if !ambiguous_codex.is_empty() && !probe_sids.is_empty() {
        let mut drop_idx = std::collections::HashSet::<usize>::new();
        for (idx, sid_low) in ambiguous_codex {
            if probe_sids.contains(&sid_low) && !ordinary_sids.contains(&sid_low) {
                drop_idx.insert(idx);
                out.local += 1;
            }
        }
        if !drop_idx.is_empty() {
            let mut k = 0usize;
            out.entries.retain(|_| {
                let keep = !drop_idx.contains(&k);
                k += 1;
                keep
            });
        }
    }
    out.entries.retain(|e| !first.get(&e.session).is_some_and(|(_, marker)| *marker));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_both_formats_and_drops_local_commands() {
        let dir = std::env::temp_dir().join(format!("wrapped-history-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let claude = dir.join("claude.jsonl");
        std::fs::write(
            &claude,
            concat!(
                r#"{"display":"fix the parser","pastedContents":{},"project":"/x/y","sessionId":"S1","timestamp":1000}"#, "\n",
                r#"{"display":"/usage","pastedContents":{},"project":"/x/y","sessionId":"S2","timestamp":2000}"#, "\n",
                r#"{"display":"no, that's wrong","pastedContents":{"1":{"id":1,"type":"text","content":"PASTED"}},"project":"/x/y","sessionId":"S1","timestamp":3000}"#, "\n",
                r#"{"display":"later","pastedContents":{},"project":"/x/y","sessionId":"S1","timestamp":9000}"#, "\n",
                "not json\n",
            ),
        )
        .unwrap();
        let r = read(&claude, SourceId::ClaudeCode, 0, 5000);
        assert_eq!((r.entries.len(), r.local, r.bad, r.lines), (2, 1, 1, 5));
        assert_eq!(r.entries[0].session, "s1");
        assert!(r.entries[1].msg.correction);
        let codex = dir.join("codex.jsonl");
        std::fs::write(
            &codex,
            concat!(
                "{\"session_id\":\"c1\",\"text\":\"ship it\",\"ts\":2}\n",
                "{\"session_id\":\"c1\",\"text\":\"auth\",\"ts\":100}\n",
                "{\"session_id\":\"c1\",\"text\":\"/status\",\"ts\":110}\n",
                "{\"session_id\":\"c2\",\"text\":\"/status\",\"ts\":120}\n",
                "{\"session_id\":\"c3\",\"text\":\"atus\",\"ts\":200}\n",
                "{\"session_id\":\"c3\",\"text\":\"auth\",\"ts\":201}\n",
                "{\"session_id\":\"c3\",\"text\":\"s\",\"ts\":202}\n",
            ),
        )
        .unwrap();
        let r = read(&codex, SourceId::Codex, 0, 500_000);
        // c1's "ship it" and "auth" both survive even after same-session "/status";
        // c2's "/status" and c3's probe-only sequence ("atus", "auth", "s") are dropped.
        assert_eq!((r.entries.len(), r.local, r.entries[0].msg.ts), (2, 5, 2000));
        assert_eq!(r.entries[1].session, "c1");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
