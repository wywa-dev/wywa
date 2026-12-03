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
    pub retention_days: Option<u64>,
    pub last_activity: String,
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
}

#[derive(Serialize)]
pub struct TimelineMonth {
    pub month: String,
    pub all: TimelineRow,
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
