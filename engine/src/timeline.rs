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
        }
    }
}

#[derive(Default)]
struct Month {
    label: String,
    all: Row,
    sources: [Row; 4],
}

pub struct MonthlyTimeline {
    months: Vec<Month>,
    month_by_day: Vec<usize>,
    boundaries: Vec<Ms>,
    prompt_days: Vec<[bool; 4]>,
    work: [Minutes; 4],
    live: [i32; 4],
    parallel_month: usize,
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
            months,
            prompt_days: vec![[false; 4]; month_by_day.len()],
            month_by_day,
            boundaries,
            work: std::array::from_fn(|_| Minutes::new(from_ms, to_ms)),
            live: [0; 4],
            parallel_month: 0,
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
        for source in sources.into_iter().flatten() {
            let index = source as usize;
            self.live[index] += delta;
            self.months[month].sources[index].peak(self.live[index]);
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
            row.all.max_parallel = row.all.max_parallel.max(max_by_day[day]);
            for (source, prompted) in row.sources.iter_mut().zip(self.prompt_days[day]) {
                source.active_days += prompted as u64;
            }
        }
        let active = PromptSource::ALL.map(|source| sources.iter().any(|s| s.id == source.id()));
        self.months
            .into_iter()
            .enumerate()
            .map(|(i, mut month)| {
                let from = self.boundaries[i];
                let to = self.boundaries[i + 1];
                month.all.present_minutes = work.overlap_in(present, from, to);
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
}
