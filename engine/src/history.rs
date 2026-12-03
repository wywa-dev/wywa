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
    pub session: String,
    pub msg: Msg,
}

#[derive(Deserialize)]
struct ClaudeLine<'a> {
    #[serde(borrow, default)]
    display: Text<'a>,
    #[serde(rename = "sessionId", borrow, default)]
    session_id: Text<'a>,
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

fn entry(source: SourceId, session: &str, ts: Ms, typed: Typed) -> Option<Entry> {
    let Typed::Prompt { text, quoted } = typed else { return None };
    let machine = if quoted { None } else { rules::machine_reason(&text) };
    let short = rules::word_count(&text) <= crate::ruleset::get().common.long_brief_words;
    Some(Entry {
        source,
        session: session.to_ascii_lowercase(),
        msg: Msg {
            ts,
            key: hash(session.as_bytes()) ^ (ts as u64).rotate_left(29),
            sidechain: false,
            quoted,
            machine,
            fp: rules::fingerprint(&text),
            rest_fp: rules::rest_fingerprint(&text),
            short: rules::short_key(&text),
            loop_key: rules::loop_key(&text),
            template: rules::template_form(&text),
            correction: machine.is_none() && short && rules::is_correction(&text),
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
    let r = for_each_line(f, &mut buf, |l| {
        out.lines += 1;
        let mut take = |ts: Ms, sid: &str, typed: Typed| {
            if let Typed::Prompt { text, .. } = &typed {
                let earliest = first.entry(sid.to_ascii_lowercase()).or_insert((ts, text.starts_with(WYWO_MARKER)));
                if ts < earliest.0 {
                    *earliest = (ts, text.starts_with(WYWO_MARKER));
                }
            }
            if ts < from || ts > to {
                return;
            }
            match typed {
                Typed::Local => out.local += 1,
                t => out.entries.extend(entry(source, sid, ts, t)),
            }
        };
        let ok = match source {
            SourceId::Pi => None,
            SourceId::ClaudeCode => serde_json::from_slice::<ClaudeLine>(l).ok().and_then(|h| {
                let (ts, sid, d) = (h.timestamp?, h.session_id.as_deref()?, h.display.as_deref()?);
                take(ts, sid, rules::classify_history_display(d, &crate::ruleset::get().claude));
                Some(())
            }),
            SourceId::Codex => serde_json::from_slice::<CodexLine>(l).ok().and_then(|h| {
                let (secs, sid, t) = (h.ts?, h.session_id.as_deref()?, h.text.as_deref()?);
                take(secs.checked_mul(1000)?, sid, rules::classify_user_text(&[t], false, &crate::ruleset::get().codex));
                Some(())
            }),
        };
        if ok.is_none() {
            out.bad += 1;
        }
    });
    let Ok(bytes) = r else { return unreadable() };
    out.bytes = bytes;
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
        std::fs::write(&codex, "{\"session_id\":\"c1\",\"text\":\"ship it\",\"ts\":2}\n").unwrap();
        let r = read(&codex, SourceId::Codex, 0, 5000);
        assert_eq!((r.entries.len(), r.entries[0].msg.ts), (1, 2000));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
