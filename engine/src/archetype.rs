//! Fixed scoring of the eight archetypes from fleet, interruption and
//! agent-work measurements, never from words. The rules' correction count is
//! not one of them: it finds a small share of real corrections (docs/SPEC.md,
//! Corrections). Each score is a product or weighted mean
//! of measurements clamped to 0..1 against a fixed scale. A name is earned at
//! `FLOOR` or above; below it, with no agent work on record, or on a tie that
//! nothing in the year breaks, the year is the Open Sky (docs/SPEC.md,
//! "When nothing earns a name").

use crate::recap::{Archetype, Evidence, Score};

/// A model family or source is in steady use when it shows up in this share
/// of the weeks with agent work, or this share of sessions.
pub const STEADY_WEEKS: f64 = 0.25;
pub const STEADY_SHARE: f64 = 0.10;

/// The least score that earns a name (the owner, 25 November).
pub const FLOOR: f64 = 0.15;
/// The Long Haul promises hours-deep runs, so its longest run must reach this many minutes.
pub const HOURS_DEEP: u64 = 120;
pub const OPEN_SKY: &str = "open-sky";

pub struct Features {
    /// Wall-clock minutes of agent work on record.
    pub minutes: u64,
    /// Every prompt in the period, with a session record or without.
    pub prompts: u64,
    /// Prompts whose session record is gone.
    pub prompts_without_session: u64,
    /// Days with a prompt or with agent work.
    pub active_days: u64,
    pub peak_parallel: u64,
    /// Median of the day's most sessions at once, over days with agent work.
    pub median_parallel: f64,
    pub minutes_alone: u64,
    pub minutes_alone_overnight: u64,
    pub longest_run_minutes: u64,
    pub median_run_minutes: f64,
    /// Runs longer than zero.
    pub runs: u64,
    pub active_work_days: u64,
    pub prompts_with_session: u64,
    pub interruptions: u64,
    /// Top-level sessions.
    pub sessions: u64,
    /// Top-level sessions started by agents (`Decision::started_by_agents`). Subagents never count: Claude Code
    /// starts them on its own, so only an orchestrator starts whole sessions.
    pub agent_started: u64,
    pub deepest: u64,
    /// Model families in steady use, sorted.
    pub families: Vec<&'static str>,
    pub sources_in_use: u64,
}

/// How a measurement counts against its scale: `c` caps it at the scale for the score, `past` lets it run on, to
/// tell apart two archetypes that both reached the top.
type Scale = fn(f64) -> f64;

fn c(x: f64) -> f64 {
    if x.is_nan() {
        0.0
    } else {
        x.clamp(0.0, 1.0)
    }
}

fn past(x: f64) -> f64 {
    if x.is_nan() {
        0.0
    } else {
        x.max(0.0)
    }
}

fn r(a: u64, b: u64) -> f64 {
    if b == 0 {
        0.0
    } else {
        a as f64 / b as f64
    }
}

/// "under a minute" for less than one, never "0 min"; "none" for no time at all.
pub fn duration(minutes: f64) -> String {
    if !(minutes > 0.0) {
        return "none".into();
    }
    if minutes < 1.0 {
        return "under a minute".into();
    }
    let m = minutes.round() as u64;
    match (m / 60, m % 60) {
        (0, m) => format!("{m} min"),
        (h, 0) => format!("{h} h"),
        (h, m) => format!("{h} h {m} min"),
    }
}

fn thousands(n: u64) -> String {
    let s = n.to_string();
    let mut out = String::new();
    for (i, ch) in s.chars().enumerate() {
        if i > 0 && (s.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

fn pct(x: f64) -> String {
    format!("{}%", (x * 100.0).round() as u64)
}

fn ev(label: &str, value: String) -> Evidence {
    Evidence { label: label.into(), value }
}

pub const IDS: [&str; 8] = ["foreman", "night-shift", "free-rein", "hawk", "delegator", "marathoner", "sprinter", "polyglot"];

pub struct Scored {
    pub id: &'static str,
    pub score: f64,
    /// The same measures with nothing capped at its scale: how far past it the year went.
    pub strength: f64,
    pub evidence: Vec<Evidence>,
}

/// Every archetype's score with the evidence that earned it, in `IDS` order. An archetype whose tagline the year
/// would contradict scores 0: the Long Leash with no time alone, the Long Haul with no run of `HOURS_DEEP` minutes.
pub fn scores(f: &Features) -> Vec<Scored> {
    let interruption_rate = r(f.interruptions, f.prompts_with_session);
    let night_share = r(f.minutes_alone_overnight, f.minutes_alone);
    let started_share = r(f.agent_started, f.sessions);
    let runs_a_day = r(f.runs, f.active_work_days);
    let volume = c(f.prompts_with_session as f64 / 50.0);
    let (longest, typical) = (f.longest_run_minutes as f64, f.median_run_minutes);
    let holds = |claim: bool| if claim { 1.0 } else { 0.0 };
    let value = |id: &str, k: Scale| match id {
        "foreman" => 0.5 * k((f.peak_parallel as f64 - 1.0) / 9.0) + 0.5 * k((f.median_parallel - 1.0) / 4.0),
        "night-shift" => k(night_share / 0.35) * k(f.minutes_alone_overnight as f64 / 300.0),
        "free-rein" => holds(f.minutes_alone > 0) * (0.5 * k(longest / 180.0) + 0.5 * k(typical / 20.0)) * (1.0 - c(interruption_rate / 0.2)) * volume.max(c(f.runs as f64 / 50.0)),
        "hawk" => k(interruption_rate / 0.2) * volume,
        "delegator" => 0.6 * k(started_share / 0.5) + 0.4 * k((f.deepest as f64 - 1.0) / 3.0),
        "marathoner" => holds(f.longest_run_minutes >= HOURS_DEEP) * (0.6 * k(longest / 240.0) + 0.4 * k(typical / 30.0)),
        "sprinter" => k(runs_a_day / 40.0) * (1.0 - c(typical / 15.0)),
        "polyglot" => 0.5 * k((f.families.len() as f64 - 1.0) / 2.0) + 0.5 * k(f.sources_in_use as f64 - 1.0),
        _ => 0.0,
    };
    let evidence = |id: &str| match id {
        "foreman" => vec![ev("Most at once", f.peak_parallel.to_string()), ev("At once on a typical day", format!("{}", f.median_parallel.round() as u64))],
        "night-shift" => vec![ev("Alone time overnight", pct(night_share)), ev("Overnight hours alone", duration(f.minutes_alone_overnight as f64))],
        "free-rein" => vec![ev("Longest run", duration(longest)), ev("Prompts stopped mid-turn", pct(interruption_rate))],
        "hawk" => vec![ev("Prompts stopped mid-turn", pct(interruption_rate)), ev("Interruptions", f.interruptions.to_string())],
        "delegator" => vec![ev("Whole sessions agents started", pct(started_share)), ev("Deepest chain", f.deepest.to_string())],
        "marathoner" => vec![ev("Longest run", duration(longest)), ev("Typical run", duration(typical))],
        "sprinter" => vec![ev("Runs a day", format!("{}", runs_a_day.round() as u64)), ev("Typical run", duration(typical))],
        "polyglot" => vec![ev("Model families", f.families.join(", ")), ev("Sources in steady use", f.sources_in_use.to_string())],
        _ => Vec::new(),
    };
    IDS.iter().map(|&id| Scored { id, score: value(id, c), strength: value(id, past), evidence: evidence(id) }).collect()
}

/// The name the year earns, and every archetype's score, highest first. A tie at the top goes to the archetype
/// that went furthest past its scale, never to the first in `IDS`.
pub fn pick(f: &Features) -> Archetype {
    let mut all = scores(f);
    for a in all.iter_mut() {
        a.score = (a.score * 1000.0).round() / 1000.0;
    }
    all.sort_by(|a, b| b.score.total_cmp(&a.score).then(b.strength.total_cmp(&a.strength)));
    let scores = all.iter().map(|a| Score { id: a.id, score: a.score }).collect();
    let tied = all.len() > 1 && all[1].score == all[0].score && all[1].strength == all[0].strength;
    if f.minutes == 0 || all[0].score < FLOOR || tied {
        return Archetype { id: OPEN_SKY, evidence: open_sky(f), scores };
    }
    let top = all.swap_remove(0);
    Archetype { id: top.id, evidence: top.evidence, scores }
}

/// The Open Sky claims no agent work: the prompts, the active days and, when the records are gone, that.
fn open_sky(f: &Features) -> Vec<Evidence> {
    let mut e = vec![ev("Prompts", thousands(f.prompts)), ev("Active days", thousands(f.active_days))];
    if f.minutes == 0 && f.prompts_without_session > 0 {
        e.push(ev("Agent records", "gone".into()));
    }
    e
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> Features {
        Features {
            minutes: 500,
            prompts: 100,
            prompts_without_session: 0,
            active_days: 10,
            peak_parallel: 1,
            median_parallel: 1.0,
            minutes_alone: 100,
            minutes_alone_overnight: 0,
            longest_run_minutes: 10,
            median_run_minutes: 3.0,
            runs: 30,
            active_work_days: 10,
            prompts_with_session: 100,
            interruptions: 1,
            sessions: 20,
            agent_started: 0,
            deepest: 1,
            families: vec!["claude"],
            sources_in_use: 1,
        }
    }

    #[test]
    fn each_archetype_wins_on_its_own_measurements() {
        let cases: Vec<(&str, Box<dyn Fn(&mut Features)>)> = vec![
            ("foreman", Box::new(|f| (f.peak_parallel, f.median_parallel) = (14, 6.0))),
            ("night-shift", Box::new(|f| (f.minutes_alone, f.minutes_alone_overnight) = (2000, 900))),
            ("free-rein", Box::new(|f| (f.longest_run_minutes, f.median_run_minutes, f.interruptions) = (200, 25.0, 0))),
            ("hawk", Box::new(|f| f.interruptions = 20)),
            ("delegator", Box::new(|f| (f.agent_started, f.deepest) = (15, 4))),
            ("sprinter", Box::new(|f| (f.runs, f.median_run_minutes) = (500, 1.0))),
            ("polyglot", Box::new(|f| (f.families, f.sources_in_use) = (vec!["claude", "gemini", "gpt"], 2))),
        ];
        for (want, change) in cases {
            let mut f = base();
            change(&mut f);
            let a = pick(&f);
            assert_eq!(a.id, want, "{:?}", a.scores.iter().map(|s| (s.id, s.score)).collect::<Vec<_>>());
            assert_eq!(a.scores.len(), 8);
            assert!(a.scores.windows(2).all(|w| w[0].score >= w[1].score));
            assert!(a.scores.iter().all(|s| (0.0..=1.0).contains(&s.score)));
            assert!(!a.evidence.is_empty());
        }
        let mut f = base();
        (f.longest_run_minutes, f.median_run_minutes, f.interruptions) = (400, 40.0, 10);
        assert_eq!(pick(&f).id, "marathoner");
    }

    /// Only an orchestrator starts whole sessions; Claude Code starts subagents on its own, so they earn no
    /// Dispatcher. The story's lanes and moons count both.
    #[test]
    fn the_dispatcher_counts_whole_sessions_agents_started() {
        let mut f = base();
        (f.sessions, f.agent_started, f.deepest) = (20, 5, 2);
        let a = scores(&f).into_iter().find(|a| a.id == "delegator").unwrap();
        assert_eq!((a.evidence[0].label.as_str(), a.evidence[0].value.as_str()), ("Whole sessions agents started", "25%"));
        assert!((a.score - (0.6 * 0.25 / 0.5 + 0.4 / 3.0)).abs() < 1e-9, "{}", a.score);
    }

    fn empty() -> Features {
        Features {
            minutes: 0,
            prompts: 0,
            prompts_without_session: 0,
            active_days: 0,
            peak_parallel: 0,
            median_parallel: 0.0,
            minutes_alone: 0,
            minutes_alone_overnight: 0,
            longest_run_minutes: 0,
            median_run_minutes: 0.0,
            runs: 0,
            active_work_days: 0,
            prompts_with_session: 0,
            interruptions: 0,
            sessions: 0,
            agent_started: 0,
            deepest: 1,
            families: vec![],
            sources_in_use: 0,
        }
    }

    fn evidence(a: &Archetype) -> Vec<(&str, &str)> {
        a.evidence.iter().map(|e| (e.label.as_str(), e.value.as_str())).collect()
    }

    fn ranked(a: &Archetype) -> Vec<(&str, f64)> {
        a.scores.iter().map(|s| (s.id, s.score)).collect()
    }

    #[test]
    fn an_empty_year_is_the_open_sky_and_claims_nothing() {
        let a = pick(&empty());
        assert!(a.scores.iter().all(|s| s.score == 0.0));
        assert_eq!(a.id, "open-sky");
        assert_eq!(evidence(&a), [("Prompts", "0"), ("Active days", "0")]);
    }

    /// Claude Code deletes transcripts after 30 days and keeps prompt history, so most people's older years read like this.
    #[test]
    fn with_its_records_gone_a_year_is_the_open_sky_and_says_so() {
        let f = Features { prompts: 6_064, prompts_without_session: 6_064, active_days: 212, ..empty() };
        let a = pick(&f);
        assert_eq!(a.id, "open-sky");
        assert_eq!(evidence(&a), [("Prompts", "6,064"), ("Active days", "212"), ("Agent records", "gone")]);
    }

    /// No agent work on record is the Open Sky whatever else scores, because every tagline but its own claims agent work.
    #[test]
    fn no_agent_minutes_is_the_open_sky_whatever_scores() {
        let f = Features { minutes: 0, prompts: 40, active_days: 3, families: vec!["claude", "gemini", "gpt"], sources_in_use: 2, ..base() };
        let a = pick(&f);
        assert!(a.scores[0].score >= FLOOR, "{:?}", ranked(&a));
        assert_eq!(a.id, "open-sky");
        assert_eq!(evidence(&a), [("Prompts", "40"), ("Active days", "3")]);
    }

    #[test]
    fn a_name_is_earned_at_the_floor_and_not_below_it() {
        let light = |peak| Features { minutes: 90, prompts: 12, active_days: 2, peak_parallel: peak, median_parallel: 1.0, minutes_alone: 20, longest_run_minutes: 9, median_run_minutes: 4.0, runs: 6, active_work_days: 2, prompts_with_session: 12, sessions: 4, families: vec!["claude"], sources_in_use: 1, ..empty() };
        let below = pick(&light(3));
        assert_eq!(ranked(&below)[0], ("foreman", 0.111));
        assert_eq!(below.id, "open-sky");
        assert_eq!(evidence(&below), [("Prompts", "12"), ("Active days", "2")]);
        let at = pick(&light(4));
        assert_eq!(ranked(&at)[0], ("foreman", 0.167));
        assert_eq!(at.id, "foreman");
    }

    /// Two archetypes at the top of their scales are told apart by how far past it each one went, never by `IDS` order.
    #[test]
    fn a_tie_at_the_top_goes_to_the_measurement_furthest_past_its_scale() {
        let mut f = base();
        (f.peak_parallel, f.median_parallel, f.sessions, f.agent_started, f.deepest) = (10, 5.0, 20, 20, 4);
        let a = pick(&f);
        assert_eq!(&ranked(&a)[..2], [("delegator", 1.0), ("foreman", 1.0)]);
        assert_eq!(a.id, "delegator");
        (f.peak_parallel, f.median_parallel) = (30, 8.0);
        let a = pick(&f);
        assert_eq!(&ranked(&a)[..2], [("foreman", 1.0), ("delegator", 1.0)]);
        assert_eq!(a.id, "foreman");
    }

    /// When even that ties, no name is earned over the other, and none is picked by list order.
    #[test]
    fn an_exact_tie_is_the_open_sky() {
        let mut f = base();
        (f.peak_parallel, f.median_parallel, f.families, f.sources_in_use) = (10, 5.0, vec!["claude", "gemini", "gpt"], 2);
        let a = pick(&f);
        assert_eq!(&ranked(&a)[..2], [("foreman", 1.0), ("polyglot", 1.0)]);
        assert_eq!(a.id, "open-sky");
    }

    /// The Long Haul promises hours-deep runs and the Long Leash runs without you, so neither is earned where that is false.
    #[test]
    fn a_tagline_the_year_would_contradict_scores_zero() {
        let mut f = base();
        (f.longest_run_minutes, f.median_run_minutes) = (HOURS_DEEP - 1, 60.0);
        assert_eq!(scored(&f, "marathoner"), 0.0);
        f.longest_run_minutes = HOURS_DEEP;
        assert!(scored(&f, "marathoner") > 0.5);
        (f.minutes_alone, f.interruptions) = (0, 0);
        assert_eq!(scored(&f, "free-rein"), 0.0);
        f.minutes_alone = 1;
        assert!(scored(&f, "free-rein") > 0.5);
    }

    /// The Hawk and the Long Leash read interruptions alone: the rules' correction count is not a feature, so a year
    /// whose only stepping in was found by phrase is no Hawk, and the Long Leash still holds.
    #[test]
    fn the_hawk_and_the_long_leash_read_interruptions_alone() {
        let mut f = base();
        (f.longest_run_minutes, f.median_run_minutes, f.interruptions) = (200, 25.0, 0);
        let a = pick(&f);
        assert_eq!(a.id, "free-rein");
        assert_eq!(evidence(&a), [("Longest run", "3 h 20 min"), ("Prompts stopped mid-turn", "0%")]);
        assert_eq!(scored(&f, "hawk"), 0.0);
        let mut f = base();
        f.interruptions = 15;
        assert!((scored(&f, "hawk") - 0.75).abs() < 1e-9);
        assert_eq!(evidence(&pick(&f)), [("Prompts stopped mid-turn", "15%"), ("Interruptions", "15")]);
    }

    fn scored(f: &Features, id: &str) -> f64 {
        scores(f).into_iter().find(|a| a.id == id).unwrap().score
    }

    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct CaseFeatures {
        minutes: u64,
        prompts: u64,
        prompts_without_session: u64,
        active_days: u64,
        peak_parallel: u64,
        median_parallel: f64,
        minutes_alone: u64,
        minutes_alone_overnight: u64,
        longest_run_minutes: u64,
        median_run_minutes: f64,
        runs: u64,
        active_work_days: u64,
        prompts_with_session: u64,
        interruptions: u64,
        sessions: u64,
        agent_started: u64,
        deepest: u64,
        families: Vec<String>,
        sources_in_use: u64,
    }

    /// fixtures/archetype.ts ports this module so the fixture generator names its recaps as the engine would; both
    /// give fixtures/archetype-cases.json's answers. WYWO_ARCHETYPE_CASES=write takes the answers from this module.
    #[test]
    fn gives_the_shared_answers_the_fixture_generator_is_held_to() {
        let path = std::path::PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("run through cargo test")).join("../fixtures/archetype-cases.json");
        let mut cases: Vec<serde_json::Value> = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let write = std::env::var("WYWO_ARCHETYPE_CASES").is_ok_and(|v| v == "write");
        for case in cases.iter_mut() {
            let c: CaseFeatures = serde_json::from_value(case["features"].clone()).unwrap();
            let f = Features {
                minutes: c.minutes,
                prompts: c.prompts,
                prompts_without_session: c.prompts_without_session,
                active_days: c.active_days,
                peak_parallel: c.peak_parallel,
                median_parallel: c.median_parallel,
                minutes_alone: c.minutes_alone,
                minutes_alone_overnight: c.minutes_alone_overnight,
                longest_run_minutes: c.longest_run_minutes,
                median_run_minutes: c.median_run_minutes,
                runs: c.runs,
                active_work_days: c.active_work_days,
                prompts_with_session: c.prompts_with_session,
                interruptions: c.interruptions,
                sessions: c.sessions,
                agent_started: c.agent_started,
                deepest: c.deepest,
                families: c.families.into_iter().map(|s| &*Box::leak(s.into_boxed_str())).collect(),
                sources_in_use: c.sources_in_use,
            };
            let got = serde_json::to_value(pick(&f)).unwrap();
            if write {
                case["archetype"] = got;
            } else {
                assert_eq!(case["archetype"], got, "{}", case["name"]);
            }
        }
        if write {
            std::fs::write(&path, serde_json::to_string_pretty(&cases).unwrap() + "\n").unwrap();
        }
    }

    #[test]
    fn durations_under_a_minute_say_so_and_never_zero_minutes() {
        assert_eq!(duration(0.0), "none");
        assert_eq!(duration(0.4), "under a minute");
        assert_eq!(duration(0.99), "under a minute");
        assert_eq!(duration(1.4), "1 min");
        assert_eq!(duration(59.6), "1 h");
        assert_eq!(duration(61.0), "1 h 1 min");
        let mut f = base();
        (f.runs, f.median_run_minutes) = (900, 0.3);
        let a = pick(&f);
        assert_eq!(a.id, "sprinter");
        assert_eq!(evidence(&a), [("Runs a day", "90"), ("Typical run", "under a minute")]);
    }
}
