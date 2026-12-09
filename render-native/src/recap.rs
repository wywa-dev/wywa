//! The fields of `schema/recap.ts` v1 that the share files draw. Unknown fields
//! are ignored and missing ones default, so a light recap still renders.
//! Only SAFE fields are read; the two PERSONAL ones are kept so `hide_personal` can blank them.

use serde::Deserialize;

#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Recap {
    pub schema: u32,
    pub generated_at: String,
    pub engine: Engine,
    pub period: Period,
    pub coverage: Coverage,
    pub sources: Vec<Source>,
    pub totals: Totals,
    pub rhythm: Rhythm,
    pub agent_work: AgentWork,
    pub trust: Trust,
    pub fleet: Fleet,
    pub projects: Vec<Project>,
    pub archetype: Archetype,
    pub timeline: Timeline,
}

#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Timeline {
    pub months: Vec<TimelineMonth>,
}

#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Source {
    pub id: String,
    pub sessions: u64,
    pub prompts_from: Option<String>,
    pub sessions_from: Option<String>,
}

#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct TimelineMonth {
    /// Local YYYY-MM.
    pub month: String,
    pub all: TimelineRow,
    pub comparable: Option<TimelineRow>,
    pub sources: std::collections::BTreeMap<String, TimelineRow>,
}

#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct TimelineRow {
    pub agent_minutes: f64,
    pub present_minutes: f64,
    pub longest_run_minutes: f64,
    pub max_parallel: u64,
    pub active_days: u64,
}

#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Engine {
    pub scan_ms: u64,
    pub machines: Option<u64>,
}

#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Period {
    pub from: String,
    pub to: String,
}

#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Coverage {
    pub prompts_from: String,
    pub agent_work_from: String,
    pub partial: bool,
    pub prompts_without_session: u64,
    pub skipped_records: u64,
    pub truncated_records: u64,
}

#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Totals {
    pub prompts: u64,
    pub sessions: u64,
    pub subagent_sessions: u64,
    pub agent_started_sessions: u64,
    pub active_days: u64,
}

#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Rhythm {
    pub prompts_by_weekday_hour: Vec<Vec<f64>>,
    pub prompts_by_day: Vec<DayPrompts>,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct DayPrompts {
    pub date: String,
    pub prompts: u64,
}

#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentWork {
    pub minutes: u64,
    pub minutes_alone: u64,
    pub minutes_alone_overnight: u64,
    pub by_day: Vec<DayWork>,
    pub alone_by_weekday_hour: Vec<Vec<f64>>,
    pub longest_run: LongestRun,
}

#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DayWork {
    pub minutes: u64,
    pub minutes_alone: u64,
}

#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct LongestRun {
    pub minutes: u64,
    /// PERSONAL.
    pub project_label: String,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct Trust {
    pub interruptions: Steps,
}

#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Steps {
    pub count: u64,
    pub by_day: Vec<u64>,
}

#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Fleet {
    pub peak_parallel: Peak,
    pub deepest_delegation: u64,
    pub peak_day: PeakDay,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct Peak {
    pub sessions: u64,
    pub scripted: u64,
    pub at: String,
    /// Indices in `peak_day.sessions` working at `at`; absent from recaps written before the field.
    #[serde(rename = "sessionIds")]
    pub session_ids: Option<Vec<serde_json::Value>>,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct PeakDay {
    pub date: String,
    pub sessions: Vec<FleetSession>,
}

#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FleetSession {
    pub id: i64,
    pub start: String,
    pub end: String,
    pub kind: String,
    pub started_by: String,
    pub parent: Option<i64>,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct Project {
    /// PERSONAL.
    pub label: String,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct Archetype {
    pub id: String,
    pub evidence: Vec<Evidence>,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct Evidence {
    pub label: String,
    pub value: String,
}

impl Recap {
    pub fn load(path: &str) -> Result<Recap, String> {
        let bytes = std::fs::read(path).map_err(|e| format!("{path}: {e}"))?;
        let r: Recap = serde_json::from_slice(&bytes).map_err(|e| format!("{path}: {e}"))?;
        if r.schema != 1 {
            return Err(format!("{path}: recap schema {} (this renderer reads schema 1)", r.schema));
        }
        Ok(r)
    }

    /// Share files are always made with this applied.
    pub fn hide_personal(&mut self) {
        self.agent_work.longest_run.project_label = "a project".into();
        for (i, p) in self.projects.iter_mut().enumerate() {
            p.label = format!("project {}", i + 1);
        }
    }

    /// Seeds every random choice. Built from SAFE numbers only, so hiding personal text changes nothing.
    pub fn seed(&self) -> u64 {
        let mut h: u64 = 0xcbf29ce484222325;
        let mut add = |s: &str| {
            for b in s.bytes().chain([0x1f]) {
                h = (h ^ b as u64).wrapping_mul(0x100000001b3);
            }
        };
        add(&self.period.from);
        add(&self.period.to);
        add(&self.totals.prompts.to_string());
        add(&self.totals.sessions.to_string());
        add(&self.agent_work.minutes.to_string());
        add(&self.agent_work.minutes_alone.to_string());
        add(&self.fleet.peak_parallel.sessions.to_string());
        add(&self.fleet.peak_parallel.at);
        add(&self.fleet.peak_day.date);
        for s in &self.fleet.peak_day.sessions {
            add(&s.start);
            add(&s.end);
        }
        add(&self.archetype.id);
        h
    }
}

pub fn thousands(n: u64) -> String {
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

pub const MONTHS: [&str; 12] = [
    "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December",
];

/// Days in a Gregorian calendar month (1..=12).
pub fn days_in_month(y: i32, m: u32) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

/// "2026-07-24" → (2026, 7, 24). Rejects impossible calendar dates such as 2026-02-31.
pub fn ymd(date: &str) -> Option<(i32, u32, u32)> {
    let b = date.as_bytes();
    if b.len() < 10 || b[4] != b'-' || b[7] != b'-' || (b.len() > 10 && b[10] != b'T') {
        return None;
    }
    if !(b[0..4].iter().all(u8::is_ascii_digit)
        && b[5..7].iter().all(u8::is_ascii_digit)
        && b[8..10].iter().all(u8::is_ascii_digit))
    {
        return None;
    }
    let y: i32 = date.get(0..4)?.parse().ok()?;
    let m: u32 = date.get(5..7)?.parse().ok()?;
    let d: u32 = date.get(8..10)?.parse().ok()?;
    ((1..=12).contains(&m) && (1..=days_in_month(y, m)).contains(&d)).then_some((y, m, d))
}

/// "2026-07-24" → "24 July".
pub fn day_month(date: &str) -> String {
    match ymd(date) {
        Some((_, m, d)) => format!("{d} {}", MONTHS[m as usize - 1]),
        None => String::new(),
    }
}

/// "2026-07-24" → "24 Jul".
pub fn day_mon(date: &str) -> String {
    match ymd(date) {
        Some((_, m, d)) => format!("{d} {}", &MONTHS[m as usize - 1][..3]),
        None => String::new(),
    }
}

/// Strict whole-timestamp validation: valid YYYY-MM-DD + 'T' + HH:MM (00:00..=23:59), optional :SS(.frac) (00..=59),
/// and optional timezone suffix (Z/z or ±HH:MM with 00..=23, 00..=59). Rejects malformed suffixes like :99+99:99.
pub fn hh_mm(at: &str) -> Option<(u32, u32)> {
    ymd(at)?;
    let b = at.as_bytes();
    if b.len() < 16 || b[10] != b'T' || b[13] != b':' {
        return None;
    }
    if !(b[11..13].iter().all(u8::is_ascii_digit) && b[14..16].iter().all(u8::is_ascii_digit)) {
        return None;
    }
    let h: u32 = at.get(11..13)?.parse().ok()?;
    let m: u32 = at.get(14..16)?.parse().ok()?;
    if h >= 24 || m >= 60 {
        return None;
    }
    let mut rest = &b[16..];
    if rest.first() == Some(&b':') {
        if rest.len() < 3 || !rest[1..3].iter().all(u8::is_ascii_digit) {
            return None;
        }
        let s: u32 = std::str::from_utf8(&rest[1..3]).ok()?.parse().ok()?;
        if s >= 60 {
            return None;
        }
        rest = &rest[3..];
        if rest.first() == Some(&b'.') {
            rest = &rest[1..];
            let frac_len = rest.iter().take_while(|c| c.is_ascii_digit()).count();
            if frac_len == 0 {
                return None;
            }
            rest = &rest[frac_len..];
        }
    }
    if !rest.is_empty() {
        if rest == b"Z" || rest == b"z" {
            // valid UTC suffix
        } else if rest.len() == 6
            && (rest[0] == b'+' || rest[0] == b'-')
            && rest[3] == b':'
            && rest[1..3].iter().all(u8::is_ascii_digit)
            && rest[4..6].iter().all(u8::is_ascii_digit)
        {
            let oh: u32 = std::str::from_utf8(&rest[1..3]).ok()?.parse().ok()?;
            let om: u32 = std::str::from_utf8(&rest[4..6]).ok()?.parse().ok()?;
            if oh >= 24 || om >= 60 {
                return None;
            }
        } else {
            return None;
        }
    }
    Some((h, m))
}

/// Validated "HH:MM" from an ISO local date-time, or None when the clock slot is missing or malformed.
pub fn clock_hhmm(at: &str) -> Option<String> {
    let (h, m) = hh_mm(at)?;
    Some(format!("{h:02}:{m:02}"))
}

/// Minutes after local midnight of an ISO local date-time, as written (the offset is the machine's own).
pub fn minute_of_day(at: &str) -> Option<f32> {
    let (h, m) = hh_mm(at)?;
    Some(h as f32 * 60.0 + m as f32)
}

/// Minutes since 1970-01-01 of the local wall-clock time, ignoring the offset; for ordering and durations within a recap.
pub fn wall_minutes(at: &str) -> Option<f64> {
    let (y, m, d) = ymd(at)?;
    Some(days_from_civil(y, m, d) as f64 * 1440.0 + minute_of_day(at)? as f64)
}

pub fn days_from_civil(y: i32, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y } as i64;
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m as i64 + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

/// Monday is 0.
pub fn weekday(date: &str) -> usize {
    ymd(date).map(|(y, m, d)| (days_from_civil(y, m, d) + 3).rem_euclid(7) as usize).unwrap_or(0)
}

/// "29 October, 15:13".
pub fn day_month_time(at: &str) -> String {
    let d = day_month(at);
    if d.is_empty() {
        return d;
    }
    match clock_hhmm(at) {
        Some(t) => format!("{d}, {t}"),
        None => d,
    }
}
