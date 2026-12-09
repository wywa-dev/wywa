use crate::authorship::PromptSource;
use crate::recap::{SourceSummary, TimelineMonth, TimelineRow};
use crate::time::{first_local_minute, Clock, Minutes, Ms, MINUTE};
use chrono::{Datelike, NaiveDate};
use std::cmp::Reverse;

fn session_minutes(intervals: &[(Ms, Ms)]) -> impl Iterator<Item = (Ms, Ms)> + '_ {
    let mut next = Ms::MIN;
    intervals.iter().filter_map(move |&(a, b)| {
        let start = a.div_euclid(MINUTE).max(next);
        let end = b.div_euclid(MINUTE) + 1;
        next = next.max(end);
        (start < end).then_some((start, end))
    })
}

#[derive(Default)]
struct Row {
    agent_minutes: u64,
    present_minutes: u64,
    longest: Option<(Ms, Reverse<Ms>)>,
    max_parallel: u64,
    active_days: u64,
    alone_minutes: Option<u64>,
    prompts: Option<u64>,
}

impl Row {
    fn run(&mut self, duration: Ms, start: Ms) {
        if duration >= MINUTE {
            self.longest = self.longest.max(Some((duration, Reverse(start))));
        }
    }

    fn peak(&mut self, live: i32) {
        self.max_parallel = self.max_parallel.max(live.max(0) as u64);
    }

    fn finish(self, clock: &mut Clock) -> TimelineRow {
        TimelineRow {
            agent_minutes: self.agent_minutes,
            present_minutes: self.present_minutes,
            longest_run_minutes: self.longest.map_or(0, |(ms, _)| (ms / MINUTE) as u64),
            longest_run_started_at: self.longest.map(|(_, Reverse(start))| clock.iso(start)),
            max_parallel: self.max_parallel,
            active_days: self.active_days,
            alone_minutes: self.alone_minutes,
            prompts: self.prompts,
        }
    }
}

const N_SOURCES: usize = PromptSource::ALL.len();

#[derive(Default)]
struct Month {
    label: String,
    all: Row,
    sources: [Row; N_SOURCES],
}

pub struct MonthlyTimeline {
    to_date: NaiveDate,
    from_ms: Ms,
    to_ms: Ms,
    months: Vec<Month>,
    month_by_day: Vec<usize>,
    boundaries: Vec<Ms>,
    prompt_days: Vec<[bool; N_SOURCES]>,
    work: [Minutes; N_SOURCES],
    live: [i32; N_SOURCES],
    parallel_month: usize,
    edges: Vec<(usize, u16, i8)>,
}

impl MonthlyTimeline {
    pub fn new(from: NaiveDate, to: NaiveDate, from_ms: Ms, to_ms: Ms) -> Self {
        let mut months = Vec::new();
        let mut month_by_day = Vec::new();
        let mut boundaries = Vec::new();
        for date in from.iter_days().take_while(|&date| date <= to) {
            if date == from || date.day() == 1 {
                months.push(Month {
                    label: date.format("%Y-%m").to_string(),
                    ..Month::default()
                });
                boundaries.push(if date == from {
                    from_ms
                } else {
                    first_local_minute(date)
                });
            }
            month_by_day.push(months.len() - 1);
        }
        boundaries.push(to_ms + 1);
        Self {
            to_date: to,
            from_ms,
            to_ms,
            months,
            prompt_days: vec![[false; N_SOURCES]; month_by_day.len()],
            month_by_day,
            boundaries,
            work: std::array::from_fn(|_| Minutes::new(from_ms, to_ms)),
            live: [0; N_SOURCES],
            parallel_month: 0,
            edges: Vec::new(),
        }
    }

    pub fn prompt(&mut self, day: usize, source: PromptSource) {
        self.prompt_days[day][source as usize] = true;
    }

    pub fn session(&mut self, intervals: &[(Ms, Ms)], sources: [Option<PromptSource>; 2]) -> u64 {
        let mut total = 0;
        for &(a, b) in intervals {
            for source in sources.into_iter().flatten() {
                self.work[source as usize].set(a, b);
            }
        }

        for (mut start, end) in session_minutes(intervals) {
            start = start.max(self.boundaries[0].div_euclid(MINUTE));
            let mut month = self
                .boundaries
                .partition_point(|&t| t <= start * MINUTE)
                .saturating_sub(1);
            while start < end {
                let Some(&limit) = self.boundaries.get(month + 1) else {
                    break;
                };
                let next =
                    (limit.div_euclid(MINUTE) + (limit.rem_euclid(MINUTE) != 0) as Ms).min(end);
                let minutes = (next - start) as u64;
                total += minutes;
                let row = &mut self.months[month];
                row.all.agent_minutes += minutes;
                for source in sources.into_iter().flatten() {
                    row.sources[source as usize].agent_minutes += minutes;
                }
                start = next;
                month += 1;
            }
        }
        total
    }

    pub fn run(&mut self, day: usize, duration: Ms, start: Ms, sources: [Option<PromptSource>; 2]) {
        let month = &mut self.months[self.month_by_day[day]];
        month.all.run(duration, start);
        for source in sources.into_iter().flatten() {
            month.sources[source as usize].run(duration, start);
        }
    }

    pub fn edge(&mut self, day: usize, delta: i32, sources: [Option<PromptSource>; 2]) {
        let month = self.month_by_day[day];
        while self.parallel_month < month {
            self.parallel_month += 1;
            for (row, live) in self.months[self.parallel_month]
                .sources
                .iter_mut()
                .zip(self.live)
            {
                row.peak(live);
            }
        }
        let mut mask = 0u16;
        for source in sources.into_iter().flatten() {
            let index = source as usize;
            mask |= 1u16 << index;
            self.live[index] += delta;
            self.months[month].sources[index].peak(self.live[index]);
        }
        if mask != 0 {
            self.edges.push((month, mask, delta as i8));
        }
    }

    pub fn finish(
        mut self,
        sources: &[SourceSummary],
        prompts_by_day: &[u64],
        work: &Minutes,
        max_by_day: &[u64],
        present: &Minutes,
        clock: &mut Clock,
    ) -> Vec<TimelineMonth> {
        for (day, &month) in self.month_by_day.iter().enumerate() {
            let row = &mut self.months[month];
            row.all.active_days += (prompts_by_day[day] > 0) as u64;
            *row.all.prompts.get_or_insert(0) += prompts_by_day[day];
            row.all.max_parallel = row.all.max_parallel.max(max_by_day[day]);
            for (source, prompted) in row.sources.iter_mut().zip(self.prompt_days[day]) {
                source.active_days += prompted as u64;
            }
        }
        let active = PromptSource::ALL.map(|source| sources.iter().any(|s| s.id == source.id()));
        for (i, month) in self.months.iter_mut().enumerate() {
            month.all.present_minutes = work.overlap_in(present, self.boundaries[i], self.boundaries[i + 1]);
            month.all.alone_minutes = Some(work.count_in(self.boundaries[i], self.boundaries[i + 1]) - month.all.present_minutes);
        }

        // Mirror YEAR_RULE in share-link/shared/year.mjs: when any non-T3 source expired
        // inside the qualifying span, emit an exact bitmap-union `comparable` row over
        // the remaining active non-T3 sources so overlapping work minutes are counted once.
        let current = format!("{:04}-{:02}", self.to_date.year(), self.to_date.month());
        let end_day = self.to_date.day();
        let raw_good: Vec<&str> = self
            .months
            .iter()
            .filter(|m| {
                let ended = m.label.as_str() < current.as_str()
                    || (m.label.as_str() == current.as_str() && end_day >= 21);
                ended
                    && ((m.all.active_days >= 5 && m.all.present_minutes >= 20 * 60)
                        || (m.all.active_days >= 20 && m.all.present_minutes >= 8 * 60))
            })
            .map(|m| m.label.as_str())
            .collect();
        let comparable_indices: Vec<usize> = if raw_good.len() >= 3 {
            let raw_first = raw_good[0];
            let raw_last = *raw_good.last().unwrap();
            let expired: std::collections::HashSet<&str> = sources
                .iter()
                .filter(|s| s.id != "t3")
                .filter(|s| {
                    let pf = s.prompts_from.as_str();
                    let sf = s.sessions_from.as_str();
                    let sf_ym = sf.get(0..7).unwrap_or("");
                    !pf.is_empty() && !sf.is_empty() && pf < sf && sf_ym > raw_first && sf_ym <= raw_last
                })
                .map(|s| s.id.as_str())
                .collect();
            if expired.is_empty() {
                Vec::new()
            } else {
                PromptSource::ALL
                    .into_iter()
                    .filter(|ps| {
                        let id = ps.id();
                        id != "t3"
                            && !expired.contains(id)
                            && sources.iter().any(|s| {
                                s.id == id && s.sessions > 0 && !s.sessions_from.is_empty()
                            })
                    })
                    .map(|ps| ps as usize)
                    .collect()
            }
        } else {
            Vec::new()
        };

        let (comp_work, comp_days, comp_peak) = if !comparable_indices.is_empty() {
            let mut cw = Minutes::new(self.from_ms, self.to_ms);
            let mut comp_mask = 0u16;
            for &k in &comparable_indices {
                cw.union_with(&self.work[k]);
                comp_mask |= 1u16 << k;
            }
            let mut cd = vec![0u64; self.months.len()];
            for (day, &month) in self.month_by_day.iter().enumerate() {
                if comparable_indices.iter().any(|&k| self.prompt_days[day][k]) {
                    cd[month] += 1;
                }
            }
            let mut cp = vec![0u64; self.months.len()];
            let mut clive = 0i32;
            let mut cur_m = 0usize;
            for &(m, mask, delta) in &self.edges {
                if (mask & comp_mask) == 0 {
                    continue;
                }
                while cur_m < m {
                    cur_m += 1;
                    cp[cur_m] = cp[cur_m].max(clive.max(0) as u64);
                }
                clive += delta as i32;
                cp[m] = cp[m].max(clive.max(0) as u64);
            }
            (Some(cw), cd, cp)
        } else {
            (None, Vec::new(), Vec::new())
        };

        self.months
            .into_iter()
            .enumerate()
            .map(|(i, month)| {
                let from = self.boundaries[i];
                let to = self.boundaries[i + 1];
                let comparable = comp_work.as_ref().map(|cw| {
                    let mut row = Row {
                        present_minutes: cw.overlap_in(present, from, to),
                        active_days: comp_days[i],
                        max_parallel: comp_peak[i],
                        ..Row::default()
                    };
                    for &k in &comparable_indices {
                        let src = &month.sources[k];
                        row.agent_minutes += src.agent_minutes;
                        row.longest = row.longest.max(src.longest);
                    }
                    row.finish(clock)
                });
                let sources = PromptSource::ALL
                    .into_iter()
                    .zip(month.sources)
                    .filter_map(|(source, mut row)| {
                        let k = source as usize;
                        if !active[k] {
                            return None;
                        }
                        row.present_minutes = self.work[k].overlap_in(present, from, to);
                        Some((source.id(), row.finish(clock)))
                    })
                    .collect();
                TimelineMonth {
                    month: month.label,
                    all: month.all.finish(clock),
                    comparable,
                    sources,
                }
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_range_reaching_past_the_last_month_stops_at_the_period_end() {
        let date = NaiveDate::from_ymd_opt(2026, 3, 31).unwrap();
        let mut timeline = MonthlyTimeline::new(date, date, 0, MINUTE - 1);
        let source = [Some(PromptSource::Claude), None];
        assert_eq!(timeline.session(&[(0, 2 * MINUTE)], source), 1);
        assert_eq!(timeline.months[0].all.agent_minutes, 1);
    }

    #[test]
    fn two_stretches_in_the_same_minute_count_it_once() {
        let minutes: Ms = session_minutes(&[(0, 90_000), (90_000 + 10, 2 * MINUTE)])
            .map(|(a, b)| b - a)
            .sum();
        assert_eq!(minutes, 3);
    }

    #[test]
    fn comparable_row_uses_exact_bitmap_union_when_a_source_expired() {
        let from = NaiveDate::from_ymd_opt(2026, 1, 1).unwrap();
        let to = NaiveDate::from_ymd_opt(2026, 3, 31).unwrap();
        let mut clock = Clock::default();
        let from_ms = clock.start_of(from);
        let to_ms = clock.start_of(to.succ_opt().unwrap()) - 1;
        let mut timeline = MonthlyTimeline::new(from, to, from_ms, to_ms);
        let mut work = Minutes::new(from_ms, to_ms);
        let mut present = Minutes::new(from_ms, to_ms);
        let n_days = (to - from).num_days() as usize + 1;
        let mut prompts_by_day = vec![0u64; n_days];
        let max_by_day = vec![2u64; n_days];

        // 5 active days in each of Jan, Feb, Mar; on each active day, Codex and Antigravity
        // overlap on the exact same 240 present minutes (4h), while expired Claude works a
        // disjoint 120 minutes (2h) in March only.
        for (m_idx, month_start) in [
            NaiveDate::from_ymd_opt(2026, 1, 1).unwrap(),
            NaiveDate::from_ymd_opt(2026, 2, 1).unwrap(),
            NaiveDate::from_ymd_opt(2026, 3, 1).unwrap(),
        ]
        .into_iter()
        .enumerate()
        {
            for d in 0..5i64 {
                let date = month_start + chrono::Duration::days(d);
                let day_idx = (date - from).num_days() as usize;
                let base = clock.start_of(date) + 9 * 60 * MINUTE;
                let overlap_end = base + 240 * MINUTE - 1;
                prompts_by_day[day_idx] = 2;
                timeline.prompt(day_idx, PromptSource::Codex);
                timeline.prompt(day_idx, PromptSource::Antigravity);
                timeline.session(&[(base, overlap_end)], [Some(PromptSource::Codex), None]);
                timeline.session(&[(base, overlap_end)], [Some(PromptSource::Antigravity), None]);
                work.set(base, overlap_end);
                present.set(base, overlap_end);
                if m_idx == 2 {
                    let cl_start = base + 300 * MINUTE;
                    let cl_end = cl_start + 120 * MINUTE - 1;
                    timeline.prompt(day_idx, PromptSource::Claude);
                    timeline.session(&[(cl_start, cl_end)], [Some(PromptSource::Claude), None]);
                    work.set(cl_start, cl_end);
                    present.set(cl_start, cl_end);
                    if d == 0 {
                        // Disjoint comparable turns (Codex then Antigravity) while expired Claude runs 2 in parallel.
                        timeline.edge(day_idx, 1, [Some(PromptSource::Codex), None]);
                        timeline.edge(day_idx, -1, [Some(PromptSource::Codex), None]);
                        timeline.edge(day_idx, 1, [Some(PromptSource::Antigravity), None]);
                        timeline.edge(day_idx, -1, [Some(PromptSource::Antigravity), None]);
                        timeline.edge(day_idx, 1, [Some(PromptSource::Claude), None]);
                        timeline.edge(day_idx, 1, [Some(PromptSource::Claude), None]);
                        timeline.edge(day_idx, -1, [Some(PromptSource::Claude), None]);
                        timeline.edge(day_idx, -1, [Some(PromptSource::Claude), None]);
                    }
                }
            }
        }

        let sources = vec![
            SourceSummary {
                id: "claude-code".into(),
                homes: 1,
                sessions: 5,
                prompts_from: "2026-01-01".into(),
                sessions_from: "2026-03-01".into(),
                agent_work_from: Some("2026-03-01".into()),
                last_activity: "2026-03-05".into(),
                machines_with_records: None,
                machines_without_records: None,
                retention_days: Some(30),
            },
            SourceSummary {
                id: "codex".into(),
                homes: 1,
                sessions: 15,
                prompts_from: "2026-01-01".into(),
                sessions_from: "2026-01-01".into(),
                agent_work_from: Some("2026-01-01".into()),
                last_activity: "2026-03-05".into(),
                machines_with_records: None,
                machines_without_records: None,
                retention_days: None,
            },
            SourceSummary {
                id: "antigravity".into(),
                homes: 1,
                sessions: 15,
                prompts_from: "2026-01-01".into(),
                sessions_from: "2026-01-01".into(),
                agent_work_from: Some("2026-01-01".into()),
                last_activity: "2026-03-05".into(),
                machines_with_records: None,
                machines_without_records: None,
                retention_days: None,
            },
        ];

        let out = timeline.finish(&sources, &prompts_by_day, &work, &max_by_day, &present, &mut clock);
        let mar = &out[2];
        let comp = mar.comparable.as_ref().expect("expired Claude triggers comparable row");
        // All has 5 * (240 + 120) = 1800 present minutes; summing Codex (1200) + Antigravity (1200)
        // would double-count to 2400 (clamped to 1800), whereas the true union is 1200.
        assert_eq!(mar.all.present_minutes, 1800);
        assert_eq!(comp.present_minutes, 1200);
        assert_eq!(comp.agent_minutes, 2400);
        assert_eq!(comp.active_days, 5);
        assert_eq!(comp.max_parallel, 1, "disjoint comparable sources must peak at 1 even when expired Claude peaked at 2");
    }
}
