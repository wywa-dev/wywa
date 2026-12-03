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
    first_by_source: [Option<Ms>; 3],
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
                first_by_source: [None; 3],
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
    first_is_dated: bool,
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
                            s.source == SourceId::Pi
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
        sessions_from: &[Option<NaiveDate>; 3],
        clock: &mut Clock,
    ) -> Vec<ModelGeneration> {
        let mut generations: HashMap<(&str, String), GenerationUsage> = HashMap::new();
        for (name, usage) in &self.by_name {
            let Some(key) = generation(name) else {
                continue;
            };
            let generation = generations.entry(key).or_default();
            generation.sessions.extend(usage.sessions.iter().copied());
            for (first, from) in usage.first_by_source.into_iter().zip(sessions_from) {
                let Some(day) = first.map(|ts| clock.day(ts)) else {
                    continue;
                };
                if generation.first.is_some_and(|earliest| day > earliest) {
                    continue;
                }
                let dated = from.is_some_and(|date| (day - date).num_days() >= 14);
                generation.first_is_dated =
                    dated || (generation.first == Some(day) && generation.first_is_dated);
                generation.first = Some(day);
            }
        }
        let mut dated = generations
            .into_iter()
            .filter_map(|((family, version), usage)| {
                let first = usage.first.filter(|_| usage.first_is_dated)?;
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
}
