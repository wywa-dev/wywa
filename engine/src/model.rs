use crate::event::{SourceId, Tokens};
use crate::recap::{ModelGeneration, ModelUsage, TokenCounts};
use crate::session::{model_on_route, SessionSummary};
use crate::time::{ymd, Clock, Ms};
use chrono::NaiveDate;
use std::collections::{BTreeSet, HashMap, HashSet};

pub fn family(model: &str) -> &'static str {
    let m = model.to_ascii_lowercase();
    if m.starts_with("claude") || m.contains("opus") || m.contains("sonnet") || m.contains("haiku")
    {
        "claude"
    } else if m.starts_with("gpt")
        || m.starts_with("codex")
        || m.starts_with("o1")
        || m.starts_with("o3")
        || m.starts_with("o4")
    {
        "gpt"
    } else if m.starts_with("gemini") {
        "gemini"
    } else {
        "other"
    }
}

struct Usage {
    tokens: Tokens,
    sessions: HashSet<usize>,
    first_by_source: [Option<Ms>; SourceId::ALL.len()],
    last: Ms,
}

pub struct Models<'a> {
    sessions: &'a [SessionSummary],
    tokens: Tokens,
    by_name: HashMap<&'a str, Usage>,
}

pub fn collect(sessions: &[SessionSummary]) -> Models<'_> {
    let mut seen = HashSet::new();
    let mut models = Models {
        sessions,
        tokens: Tokens::default(),
        by_name: HashMap::new(),
    };
    for (i, session) in sessions.iter().enumerate() {
        for response in &session.responses {
            if response.key.is_some_and(|k| !seen.insert(k)) {
                continue;
            }
            let name = session.models[response.model as usize].as_str();
            models.tokens.add(&response.tokens);
            let usage = models.by_name.entry(name).or_insert_with(|| Usage {
                tokens: Tokens::default(),
                sessions: HashSet::new(),
                first_by_source: [None; SourceId::ALL.len()],
                last: response.ts,
            });
            usage.tokens.add(&response.tokens);
            usage.sessions.insert(i);
            let first = &mut usage.first_by_source[session.source as usize];
            *first = Some(first.map_or(response.ts, |ts| ts.min(response.ts)));
            usage.last = usage.last.max(response.ts);
        }
    }
    models
}

fn counts(t: &Tokens) -> TokenCounts {
    TokenCounts {
        input: t.input,
        output: t.output,
        cache_read: t.cache_read,
        cache_write: t.cache_write,
        reasoning: t.reasoning,
    }
}

#[derive(Default)]
struct GenerationUsage {
    sessions: HashSet<usize>,
    first: Option<NaiveDate>,
    first_sources: [bool; SourceId::ALL.len()],
    used_sources: [bool; SourceId::ALL.len()],
}

impl Models<'_> {
    pub fn finish(self, clock: &mut Clock) -> (Vec<ModelUsage>, TokenCounts) {
        let mut models: Vec<ModelUsage> = self
            .by_name
            .into_iter()
            .map(|(name, usage)| {
                let first = usage.first_by_source.into_iter().flatten().min().unwrap();
                ModelUsage {
                    id: name.to_string(),
                    family: family(name).into(),
                    sessions: usage.sessions.len() as u64,
                    sources: usage
                        .sessions
                        .iter()
                        .map(|&i| &self.sessions[i])
                        .filter(|s| {
                            !matches!(s.source, SourceId::ClaudeCode | SourceId::Codex)
                                || (s.sample_route && model_on_route(s.source, name))
                        })
                        .map(|s| s.source.id())
                        .collect::<BTreeSet<_>>()
                        .into_iter()
                        .collect(),
                    tokens: counts(&usage.tokens),
                    first_used: ymd(clock.day(first)),
                    last_used: ymd(clock.day(usage.last)),
                }
            })
            .collect();
        let total = |t: &TokenCounts| t.input + t.output + t.cache_read + t.cache_write;
        models.sort_by(|a, b| {
            total(&b.tokens)
                .cmp(&total(&a.tokens))
                .then(a.id.cmp(&b.id))
        });
        (models, counts(&self.tokens))
    }

    pub fn generations(
        &self,
        sessions_from: &[Option<NaiveDate>; SourceId::ALL.len()],
        expired: &[bool; SourceId::ALL.len()],
        clock: &mut Clock,
    ) -> Vec<ModelGeneration> {
        let mut generations: HashMap<(&str, String), GenerationUsage> = HashMap::new();
        for (name, usage) in &self.by_name {
            let Some(key) = generation(name) else {
                continue;
            };
            let generation = generations.entry(key).or_default();
            generation.sessions.extend(usage.sessions.iter().copied());
            for (i, first) in usage.first_by_source.into_iter().enumerate() {
                let Some(day) = first.map(|ts| clock.day(ts)) else {
                    continue;
                };
                generation.used_sources[i] = true;
                match generation.first {
                    Some(earliest) if day > earliest => {}
                    Some(earliest) if day == earliest => generation.first_sources[i] = true,
                    _ => {
                        generation.first = Some(day);
                        generation.first_sources = [false; SourceId::ALL.len()];
                        generation.first_sources[i] = true;
                    }
                }
            }
        }
        let mut dated = generations
            .into_iter()
            .filter_map(|((family, version), usage)| {
                let first = usage.first?;
                let has_14d = |i: usize| sessions_from[i].is_some_and(|date| (first - date).num_days() >= 14);
                let first_dated = (0..SourceId::ALL.len()).any(|i| usage.first_sources[i] && has_14d(i));
                let first_expired = (0..SourceId::ALL.len()).any(|i| usage.first_sources[i] && expired[i] && !has_14d(i));
                let co_used_dated = !first_expired
                    && (0..SourceId::ALL.len()).any(|i| usage.used_sources[i] && has_14d(i));
                if !(first_dated || co_used_dated) {
                    return None;
                }
                let display = match family {
                    "claude" => "Claude",
                    "gpt" => "GPT",
                    "gemini" => "Gemini",
                    _ => unreachable!(),
                };
                Some((
                    first,
                    ModelGeneration {
                        family,
                        label: format!("{display} {version}"),
                        version,
                        first_used: ymd(first),
                        sessions: usage.sessions.len() as u64,
                    },
                ))
            })
            .collect::<Vec<_>>();
        dated.sort_by(|(a, x), (b, y)| a.cmp(b).then(x.label.cmp(&y.label)));
        dated.into_iter().map(|(_, g)| g).collect()
    }
}

fn generation(name: &str) -> Option<(&'static str, String)> {
    let name = name.rsplit('/').next()?.to_ascii_lowercase();
    let (family, rest) = std::iter::once(name.as_str())
        .chain(name.match_indices('.').map(|(i, _)| &name[i + 1..]))
        .filter_map(|part| part.split_once('-'))
        .find_map(|(family, rest)| {
            let family = match family {
                "claude" => "claude",
                "gpt" => "gpt",
                "gemini" => "gemini",
                _ => return None,
            };
            Some((family, rest))
        })?;
    let rest = if family == "claude" {
        rest.split_once('-')
            .filter(|(tier, _)| matches!(*tier, "opus" | "sonnet" | "haiku" | "fable"))
            .map_or(rest, |(_, version)| version)
    } else {
        rest
    };
    if family == "gpt" && rest.strip_prefix("4o").is_some_and(version_ends) {
        return Some((family, "4o".into()));
    }
    let (major, tail) = version_number(rest)?;
    let minor = tail
        .strip_prefix(|ch| ch == '.' || (family == "claude" && ch == '-'))
        .and_then(version_number)
        .map(|(n, _)| n);
    if tail.starts_with('.') && minor.is_none() {
        return None;
    }

    let minor = minor.filter(|&n| n != "0");
    Some((
        family,
        minor.map_or_else(|| major.into(), |n| format!("{major}.{n}")),
    ))
}

fn version_number(text: &str) -> Option<(&str, &str)> {
    let (number, tail) = text.split_at(text.bytes().take_while(u8::is_ascii_digit).count());
    let valid = match number.len() {
        1 => true,
        2 => !number.starts_with('0'),
        _ => false,
    };
    (valid && version_ends(tail)).then_some((number, tail))
}

fn version_ends(tail: &str) -> bool {
    tail.is_empty() || tail.starts_with(['-', '[', '@', ':', '.'])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generations_read_provider_model_ids() {
        let cases: Vec<(String, Option<String>, Option<String>)> =
            serde_json::from_str(include_str!("../../fixtures/model-generations.json")).unwrap();
        for (id, family, version) in cases {
            let expected = family.as_deref().zip(version);
            assert_eq!(generation(&id), expected, "{id}");
        }
    }

    #[test]
    fn non_expired_new_source_keeps_generation_dated_when_co_used_source_has_14d_coverage() {
        use crate::event::{Event, Sink, Tokens};
        use crate::session::SessionAcc;
        use crate::time::parse_ts;
        let t_pi = parse_ts(b"2026-04-27T10:00:00Z").unwrap();
        let t_codex = parse_ts(b"2026-04-28T10:00:00Z").unwrap();
        let mut s_pi = SessionAcc::new(SourceId::Pi, "pi-1".into(), 0, i64::MAX);
        s_pi.emit(Event::Response { ts: t_pi, key: None, model: "gpt-5.5", tokens: Tokens::default() });
        let mut s_codex = SessionAcc::new(SourceId::Codex, "codex-1".into(), 0, i64::MAX);
        s_codex.emit(Event::Response { ts: t_codex, key: None, model: "gpt-5.5", tokens: Tokens::default() });
        let sessions = [s_pi.finish(0).unwrap(), s_codex.finish(0).unwrap()];
        let mut clock = Clock::default();
        let summary = collect(&sessions);
        let mut sessions_from = [None; SourceId::ALL.len()];
        sessions_from[SourceId::Codex as usize] = NaiveDate::from_ymd_opt(2026, 3, 3);
        sessions_from[SourceId::Pi as usize] = NaiveDate::from_ymd_opt(2026, 4, 17);
        let expired = [false; SourceId::ALL.len()];
        let gens = summary.generations(&sessions_from, &expired, &mut clock);
        assert_eq!(gens.len(), 1);
        assert_eq!(gens[0].label, "GPT 5.5");
        assert_eq!(gens[0].first_used, "2026-04-27");
        let mut expired_pi = [false; SourceId::ALL.len()];
        expired_pi[SourceId::Pi as usize] = true;
        assert!(summary.generations(&sessions_from, &expired_pi, &mut clock).is_empty());
        // A co-using source with >= 14d coverage backs a non-expired new source's earliest use.
        let mut s_ag = SessionAcc::new(SourceId::Antigravity, "ag-1".into(), 0, i64::MAX);
        s_ag.emit(Event::Response { ts: parse_ts(b"2026-11-22T10:00:00Z").unwrap(), key: None, model: "gemini-4-neon", tokens: Tokens::default() });
        let mut s_cx = SessionAcc::new(SourceId::Codex, "cx-1".into(), 0, i64::MAX);
        s_cx.emit(Event::Response { ts: parse_ts(b"2026-11-23T10:00:00Z").unwrap(), key: None, model: "gemini-4-neon", tokens: Tokens::default() });
        let ag_sessions = [s_ag.finish(0).unwrap(), s_cx.finish(0).unwrap()];
        sessions_from[SourceId::Antigravity as usize] = NaiveDate::from_ymd_opt(2026, 11, 22);
        let ag_gens = collect(&ag_sessions).generations(&sessions_from, &expired, &mut clock);
        assert_eq!(ag_gens.len(), 1);
        assert_eq!(ag_gens[0].label, "Gemini 4");
        assert_eq!(ag_gens[0].first_used, "2026-11-22");
    }

    #[test]
    fn day_zero_generation_on_expired_source_stays_undated() {
        use crate::event::{Event, Sink, Tokens};
        use crate::session::SessionAcc;
        use crate::time::parse_ts;
        let t_claude = parse_ts(b"2026-07-02T10:00:00Z").unwrap();
        let t_pi = parse_ts(b"2026-07-22T10:00:00Z").unwrap();
        let mut s_claude = SessionAcc::new(SourceId::ClaudeCode, "c-1".into(), 0, i64::MAX);
        s_claude.emit(Event::Response { ts: t_claude, key: None, model: "claude-opus-5", tokens: Tokens::default() });
        let mut s_pi = SessionAcc::new(SourceId::Pi, "p-1".into(), 0, i64::MAX);
        s_pi.emit(Event::Response { ts: t_pi, key: None, model: "claude-opus-5", tokens: Tokens::default() });
        let sessions = [s_claude.finish(0).unwrap(), s_pi.finish(0).unwrap()];
        let mut clock = Clock::default();
        let summary = collect(&sessions);
        // Neither Claude Code (from 07-02) nor Pi (from 07-06) had 14d coverage before 2026-07-02.
        let mut sessions_from = [None; SourceId::ALL.len()];
        sessions_from[SourceId::ClaudeCode as usize] = NaiveDate::from_ymd_opt(2026, 7, 2);
        sessions_from[SourceId::Pi as usize] = NaiveDate::from_ymd_opt(2026, 7, 6);
        let mut expired = [false; SourceId::ALL.len()];
        expired[SourceId::ClaudeCode as usize] = true;
        let gens = summary.generations(&sessions_from, &expired, &mut clock);
        assert!(gens.is_empty());
    }
}
