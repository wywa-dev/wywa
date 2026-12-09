//! The recap document, field for field as `schema/recap.ts` v1 defines it.

use serde::Serialize;
use std::collections::BTreeMap;

pub const SCHEMA_VERSION: u32 = 1;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recap {
    pub schema: u32,
    pub generated_at: String,
    pub engine: Engine,
    pub period: Period,
    pub coverage: Coverage,
    pub sources: Vec<SourceSummary>,
    pub totals: Totals,
    pub models: Vec<ModelUsage>,
    pub rhythm: Rhythm,
    pub agent_work: AgentWork,
    pub trust: Trust,
    pub fleet: Fleet,
    pub voices: Voices,
    pub projects: Vec<ProjectUsage>,
    pub shipping: Shipping,
    pub archetype: Archetype,
    pub timeline: Timeline,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Engine {
    pub version: String,
    pub scan_ms: u64,
    pub bytes_read: u64,
    pub files_read: u64,
    pub homes_found: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub machines: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Period {
    pub from: String,
    pub to: String,
    pub first_activity: String,
    pub last_activity: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Coverage {
    pub prompts_from: String,
    pub agent_work_from: String,
    pub partial: bool,
    pub prompts_without_session: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skipped_records: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub truncated_records: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceSummary {
    pub id: String,
    pub homes: u64,
    pub sessions: u64,
    pub prompts_from: String,
    pub sessions_from: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_work_from: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retention_days: Option<u64>,
    pub last_activity: String,
    /// Merged recaps only: how many machines have this tool's sessions in the period.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub machines_with_records: Option<u64>,
    /// Merged recaps only: how many machines have this tool's prompts in the period but none of its sessions.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub machines_without_records: Option<u64>,
}

#[derive(Serialize, Default, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub struct TokenCounts {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub reasoning: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Totals {
    pub prompts: u64,
    pub sessions: u64,
    pub subagent_sessions: u64,
    pub agent_started_sessions: u64,
    pub scripted_sessions: u64,
    pub tool_calls: u64,
    pub tokens: TokenCounts,
    pub active_days: u64,
    pub projects: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelUsage {
    pub id: String,
    pub family: String,
    pub sessions: u64,
    pub sources: Vec<&'static str>,
    pub tokens: TokenCounts,
    pub first_used: String,
    pub last_used: String,
}

#[derive(Serialize)]
pub struct Timeline {
    pub months: Vec<TimelineMonth>,
    pub generations: Vec<ModelGeneration>,
    pub chapters: Vec<PromptChapter>,
}

/// One month of prompts, from session records and prompt history alike, and the projects most of them went to.
#[derive(Serialize)]
pub struct PromptChapter {
    pub month: String,
    pub prompts: u64,
    /// PERSONAL. At most three, most prompts first.
    pub projects: Vec<ChapterProject>,
}

#[derive(Serialize)]
pub struct ChapterProject {
    pub label: String,
    pub prompts: u64,
}

#[derive(Serialize)]
pub struct TimelineMonth {
    pub month: String,
    pub all: TimelineRow,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comparable: Option<TimelineRow>,
    pub sources: BTreeMap<&'static str, TimelineRow>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineRow {
    pub agent_minutes: u64,
    pub present_minutes: u64,
    pub longest_run_minutes: u64,
    pub longest_run_started_at: Option<String>,
    pub max_parallel: u64,
    pub active_days: u64,
    /// The `all` row only: agent-work minutes outside the presence window, and prompts sent.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alone_minutes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompts: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelGeneration {
    pub family: &'static str,
    pub version: String,
    pub label: String,
    pub first_used: String,
    pub sessions: u64,
}

#[derive(Serialize)]
pub struct DayCount {
    pub date: String,
    pub prompts: u64,
}

#[derive(Serialize)]
pub struct At {
    pub at: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rhythm {
    pub prompts_by_weekday_hour: Vec<Vec<u64>>,
    pub prompts_by_day: Vec<DayCount>,
    pub busiest_day: DayCount,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latest_night: Option<At>,
    pub first_prompt: At,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkDay {
    pub minutes: u64,
    pub minutes_alone: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LongestRun {
    pub minutes: u64,
    pub minutes_alone: u64,
    pub tool_calls: u64,
    pub source: String,
    pub started_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<String>,
    pub tool_kinds: Vec<&'static str>,
    pub project_label: String,
    pub tool_mix: Vec<ToolUse>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ended_by: Option<&'static str>,
    pub minutes_alone_overnight: u64,
    pub max_parallel: u64,
    /// The agent whose own sessions made up the run, when they passed its route's allowlist.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub route: Option<&'static str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunBin {
    /// Runs shorter than this many minutes and at least the bin before's; absent for the last bin.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub under_minutes: Option<u64>,
    pub runs: u64,
    pub minutes: u64,
    pub minutes_alone: u64,
}

#[derive(Default, Serialize)]
pub struct RunEnds {
    pub prompt: u64,
    pub stop: u64,
    pub quiet: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunStats {
    pub count: u64,
    pub median_minutes: f64,
    pub p90_minutes: f64,
    pub bins: Vec<RunBin>,
    pub ended_by: RunEnds,
    pub median_stopped_minutes: f64,
    /// Runs of a minute or more with the person away for more than half of them.
    pub mostly_alone: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnattendedStretch {
    pub started_at: String,
    pub ended_at: String,
    pub minutes: u64,
    pub minutes_overnight: u64,
    /// Sessions and subagents that worked in it.
    pub sessions: u64,
    pub max_parallel: u64,
    pub tool_calls: u64,
    pub tool_mix: Vec<ToolUse>,
    /// PERSONAL. The project its sessions worked in longest, or empty.
    pub project_label: String,
    /// The agent whose own sessions made up all of it, when every one passed that route's allowlist.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub route: Option<&'static str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Unattended {
    pub stretches: u64,
    pub minutes: u64,
    pub minutes_overnight: u64,
    pub median_minutes: f64,
    /// The longest, at most 12.
    pub longest: Vec<UnattendedStretch>,
}

#[derive(Serialize)]
pub struct StandoutRuns {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unattended: Option<LongestRun>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub overnight: Option<LongestRun>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentWork {
    pub presence_window_minutes: u64,
    pub minutes: u64,
    pub minutes_alone: u64,
    pub minutes_alone_overnight: u64,
    pub minutes_summed: u64,
    pub by_day: Vec<WorkDay>,
    pub alone_by_weekday_hour: Vec<Vec<u64>>,
    pub longest_run: LongestRun,
    pub median_run_minutes: f64,
    pub runs: RunStats,
    pub standout_runs: StandoutRuns,
    pub tool_mix: Vec<ToolUse>,
    pub unattended: Unattended,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Steps {
    pub count: u64,
    pub rate: f64,
    pub by_day: Vec<u64>,
}

#[derive(Serialize)]
pub struct Trust {
    pub corrections: Steps,
    pub interruptions: Steps,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PeakParallel {
    pub sessions: u64,
    pub at: String,
    pub session_ids: Vec<u64>,
    pub scripted: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FleetSession {
    pub id: u64,
    pub start: String,
    pub end: String,
    pub source: String,
    pub kind: &'static str,
    pub started_by: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent: Option<u64>,
    pub decided_by: &'static str,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PeakDay {
    pub date: String,
    pub total: u64,
    pub started_by_person: u64,
    pub started_by_agents: u64,
    pub started_by_script: u64,
    pub started_by_unknown: u64,
    pub sessions: Vec<FleetSession>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Fleet {
    pub peak_parallel: PeakParallel,
    pub max_parallel_by_day: Vec<u64>,
    pub subagents_spawned: u64,
    pub deepest_delegation: u64,
    pub peak_day: PeakDay,
    pub sessions_by_day: Vec<u64>,
    pub agent_started_by_day: Vec<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Voices {
    pub person: u64,
    pub agent: u64,
    pub uncertain: u64,
    pub app_record_share: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectUsage {
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    pub sessions: u64,
    pub prompts: u64,
    pub minutes: u64,
    pub minutes_alone: u64,
    pub first_activity: String,
    pub last_activity: String,
    pub sources: Vec<&'static str>,
    pub stack: Vec<&'static str>,
    pub tool_mix: Vec<ToolUse>,
    pub shipping: Shipping,
}

#[derive(Serialize)]
pub struct ToolUse {
    pub kind: &'static str,
    pub calls: u64,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shipping {
    pub commits_by_agents: u64,
    pub pull_requests_opened: u64,
    pub test_runs: u64,
    pub files_edited: u64,
}

#[derive(Serialize)]
pub struct Evidence {
    pub label: String,
    pub value: String,
}

#[derive(Serialize)]
pub struct Score {
    pub id: &'static str,
    pub score: f64,
}

#[derive(Serialize)]
pub struct Archetype {
    pub id: &'static str,
    pub evidence: Vec<Evidence>,
    pub scores: Vec<Score>,
}
