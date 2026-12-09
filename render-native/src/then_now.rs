//! The then-and-now card: the first month "How your year changed" shows against the last, as three pairs (agent hours
//! for every hour you were there, the longest run, most agents at once), over the year's months as columns of points.
//! The same three sizes as the cards, written only when the story shows the scene (docs/SPEC.md).

use crate::card::{brand_and_period, command, Shape, TALL_LABEL, WIDE_LABEL};
use crate::draw::*;
use crate::field::{Field, Rng};
use crate::look::Look;
use crate::recap::{thousands, Recap, MONTHS};
use crate::text::{Align, Fonts, Style};
use tiny_skia::{Paint, PathBuilder, Pixmap, Stroke, Transform};

/// docs/SPEC.md, How your year changed: the months that qualify, and when the current month may be one.
const MIN_ACTIVE_DAYS: u64 = 5;
const MIN_PRESENT_MINUTES: f64 = 20.0 * 60.0;
const STEADY_ACTIVE_DAYS: u64 = 20;
const STEADY_PRESENT_MINUTES: f64 = 8.0 * 60.0;
const CURRENT_FROM_DAY: u32 = 21;
const MIN_MONTHS: usize = 3;

pub struct Month {
    pub y: i32,
    /// 1 to 12.
    pub m: u32,
    /// Agent minutes over present minutes, unrounded; None for a month too thin to measure.
    pub ratio: Option<f64>,
    pub run_minutes: f64,
    pub parallel: u64,
}

pub struct Year {
    /// From the first qualifying month to the last, every calendar month between.
    pub months: Vec<Month>,
    /// True when one or more sources had expired early records and were excluded from the comparison.
    pub comparable: bool,
}

/// Safe footnote drawn on the then-and-now PNG when tools with expired early records are excluded.
pub const COMPARABLE_NOTE: &str = "tools with complete records only";

impl Year {
    pub fn first(&self) -> &Month {
        &self.months[0]
    }
    pub fn last(&self) -> &Month {
        &self.months[self.months.len() - 1]
    }
    /// A month's name, with its year when the months run past twelve and a name could repeat.
    pub fn name(&self, m: &Month, short: bool) -> String {
        let full = MONTHS[m.m as usize - 1];
        let name = if short { &full[..3] } else { full };
        if self.months.len() > 12 {
            format!("{name} {}", m.y)
        } else {
            name.to_string()
        }
    }
}

fn key(y: i32, m: u32) -> i32 {
    y * 12 + m as i32 - 1
}

fn digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

/// A YYYY-MM month key, as share-link/shared/year.mjs accepts one.
fn month_key(s: &str) -> Option<i32> {
    let (y, m) = (s.get(0..4)?, s.get(5..7)?);
    let m: u32 = m.parse().ok()?;
    (s.len() == 7 && &s[4..5] == "-" && digits(y) && digits(&s[5..7]) && (1..=12).contains(&m)).then(|| key(y.parse().unwrap(), m))
}

/// A YYYY-MM-DD at the start of a string, with a real calendar month and day, as year.mjs's `dayOf` reads one.
fn day_of(s: &str) -> Option<(i32, u32, u32)> {
    crate::recap::ymd(s)
}

/// The months "How your year changed" shows, by the rule in share-link/shared/year.mjs (scripts/then-now-agree.ts holds
/// the two together), or None when fewer than three qualify.
pub fn year_of(r: &Recap) -> Option<Year> {
    if r.agent_work.minutes == 0 {
        return None;
    }
    let (ty, tm, td) = day_of(&r.period.to).or_else(|| day_of(&r.generated_at))?;
    let now = key(ty, tm);
    let rows: std::collections::BTreeMap<i32, &crate::recap::TimelineMonth> = r.timeline.months.iter().filter_map(|x| Some((month_key(&x.month)?, x))).collect();
    let clamp = |v: f64| if v.is_finite() && v > 0.0 { v } else { 0.0 };
    let qualifies_row = |k: i32, row: &crate::recap::TimelineRow| {
        let present = clamp(row.present_minutes);
        (k < now || (k == now && td >= CURRENT_FROM_DAY))
            && ((row.active_days >= MIN_ACTIVE_DAYS && present >= MIN_PRESENT_MINUTES)
                || (row.active_days >= STEADY_ACTIVE_DAYS && present >= STEADY_PRESENT_MINUTES))
    };
    let raw_good: Vec<i32> = rows.iter().filter(|(k, m)| qualifies_row(**k, &m.all)).map(|(k, _)| *k).collect();
    if raw_good.len() < MIN_MONTHS {
        return None;
    }
    let (raw_a, raw_b) = (raw_good[0], raw_good[raw_good.len() - 1]);
    let fmt_ym = |k: i32| format!("{:04}-{:02}", k.div_euclid(12), k.rem_euclid(12) + 1);
    let raw_first = fmt_ym(raw_a);
    let raw_last = fmt_ym(raw_b);
    let non_t3: Vec<&crate::recap::Source> = r.sources.iter().filter(|s| !s.id.is_empty() && s.id != "t3").collect();
    let expired: std::collections::HashSet<&str> = non_t3
        .iter()
        .filter(|s| {
            let (Some(pf), Some(sf)) = (s.prompts_from.as_deref(), s.sessions_from.as_deref()) else {
                return false;
            };
            let sf_ym = sf.get(0..7).unwrap_or("");
            pf < sf && sf_ym > raw_first.as_str() && sf_ym <= raw_last.as_str()
        })
        .map(|s| s.id.as_str())
        .collect();
    let comparable: Option<Vec<&str>> = if expired.is_empty() {
        None
    } else {
        let c: Vec<&str> = non_t3
            .iter()
            .filter(|s| {
                !expired.contains(s.id.as_str())
                    && s.sessions > 0
                    && s.sessions_from.as_deref().is_some_and(|sf| !sf.is_empty())
            })
            .map(|s| s.id.as_str())
            .collect();
        if c.is_empty() {
            return None;
        }
        Some(c)
    };
    let row_for = |m: &crate::recap::TimelineMonth| -> crate::recap::TimelineRow {
        match &comparable {
            None => m.all.clone(),
            Some(ids) => {
                if let Some(comp) = &m.comparable {
                    return comp.clone();
                }
                let mut agent = 0.0;
                let mut present = 0.0;
                let mut days = 0u64;
                let mut run = 0.0f64;
                let mut parallel = 0u64;
                for id in ids {
                    if let Some(s) = m.sources.get(*id) {
                        agent += clamp(s.agent_minutes);
                        present += clamp(s.present_minutes);
                        days = days.saturating_add(s.active_days);
                        run = run.max(clamp(s.longest_run_minutes));
                        parallel = parallel.saturating_add(s.max_parallel);
                    }
                }
                crate::recap::TimelineRow {
                    agent_minutes: agent,
                    present_minutes: clamp(m.all.present_minutes).min(present),
                    active_days: m.all.active_days.min(days),
                    longest_run_minutes: clamp(m.all.longest_run_minutes).min(run),
                    max_parallel: m.all.max_parallel.min(parallel),
                }
            }
        }
    };
    let good: Vec<i32> = if comparable.is_some() {
        rows.iter().filter(|(k, m)| qualifies_row(**k, &row_for(m))).map(|(k, _)| *k).collect()
    } else {
        raw_good
    };
    if good.len() < MIN_MONTHS {
        return None;
    }
    if comparable.is_some() {
        let total_agent: f64 = good.iter().filter_map(|k| rows.get(k)).map(|m| clamp(row_for(m).agent_minutes)).sum();
        if !(total_agent > 0.0) {
            return None;
        }
    }
    let (a, b) = (good[0], good[good.len() - 1]);
    let months = (a..=b)
        .map(|k| {
            let row = rows.get(&k).map(|m| row_for(m)).filter(|row| qualifies_row(k, row));
            let ratio = row.as_ref().map(|x| {
                let present = clamp(x.present_minutes);
                if present > 0.0 { clamp(x.agent_minutes) / present } else { 0.0 }
            });
            Month {
                y: k.div_euclid(12),
                m: (k.rem_euclid(12) + 1) as u32,
                ratio,
                run_minutes: row.as_ref().map(|x| clamp(x.longest_run_minutes)).unwrap_or(0.0),
                parallel: row.as_ref().map(|x| x.max_parallel).unwrap_or(0),
            }
        })
        .collect();
    Some(Year { months, comparable: comparable.is_some() })
}

/// As the scene draws it: one decimal under 100, whole above.
pub fn ratio_text(r: f64) -> String {
    let v = if r.is_finite() && r > 0.0 { r } else { 0.0 };
    let tenth = (v * 10.0).round() / 10.0;
    let tenth = if tenth == 0.0 { 0.0 } else { tenth };
    if tenth < 100.0 {
        format!("{tenth:.1}")
    } else {
        format!("{}", v.round())
    }
}

/// "14.6 h", as the scene labels a run.
pub fn run_text(minutes: f64) -> String {
    let m = if minutes.is_finite() && minutes > 0.0 { minutes } else { 0.0 };
    let h = (m / 60.0 * 10.0).round() / 10.0;
    let h = if h == 0.0 { 0.0 } else { h };
    format!("{h:.1} h")
}

/// The three pairs, first month then last, each with its label: what the card draws and `wywo-render check` prints.
pub fn pairs(y: &Year) -> [(String, String, &'static str); 3] {
    let (a, b) = (y.first(), y.last());
    [
        (ratio_text(a.ratio.unwrap_or(0.0)), ratio_text(b.ratio.unwrap_or(0.0)), "agent hours for every hour you were there"),
        (run_text(a.run_minutes), run_text(b.run_minutes), "longest run"),
        (thousands(a.parallel), thousands(b.parallel), "most agents at once"),
    ]
}

const TITLE: &str = "How your year changed";

/// The year as columns of points on a common scale: the warm foot of each is the hour you were there, the cool rest the
/// hours your agents worked for it, as the story's scene draws them.
fn columns(field: &mut Field, y: &Year, look: &Look, x0: f32, x1: f32, top: f32, base: f32, rng: &mut Rng) {
    let max = y.months.iter().filter_map(|m| m.ratio).fold(1e-6, f64::max);
    let slot = (x1 - x0) / y.months.len() as f32;
    let w = (slot * 0.56).min(84.0);
    let h = base - top;
    let k = (h / 580.0).max(0.55);
    for (i, m) in y.months.iter().enumerate() {
        let Some(ratio) = m.ratio else { continue };
        let cx = x0 + (i as f32 + 0.5) * slot;
        let col_h = (ratio / max) as f32 * h;
        let n = (col_h * w / 22.0 * k).round() as usize;
        for j in 0..n {
            let v = (j as f32 + rng.f()) / n as f32;
            let you = (v as f64) * ratio <= 1.0;
            let kind = if you { &look.warm } else { &look.cool };
            let d = kind.diameter(rng.f()) * k.max(0.8) * if you { 1.5 } else { 1.3 };
            field.point(cx + (rng.f() - 0.5) * w, base - v * col_h, d, kind.colour(rng.f()), if you { 2.2 } else { 1.5 + 0.6 * rng.f() });
        }
    }
}

/// The card at one of the three sizes, or None when the story skips "How your year changed".
pub fn render(r: &Recap, look: &Look, shape: Shape) -> Option<Pixmap> {
    let y = year_of(r)?;
    let (w, h) = shape.size();
    let mut field = Field::with_scale(w as usize, h as usize, 1.0, look);
    let mut fonts = Fonts::new(1.0);
    let mut pix = Pixmap::new(w, h).unwrap();
    let mut rng = Rng(r.seed() ^ 0x7ea2);
    let chart = match shape {
        Shape::Story => (110.0, 970.0, 330.0, 760.0),
        Shape::Feed => (110.0, 970.0, 170.0, 400.0),
        Shape::Wide => (60.0, 540.0, 150.0, 560.0),
    };
    columns(&mut field, &y, look, chart.0, chart.1, chart.2, chart.3, &mut rng);
    field.compose(pix.data_mut());

    let f = &mut fonts;
    let (ink, dim, warm) = (col(look.ink, 1.0), col(look.dim, 1.0), look.warm_ink);
    let cool = col(look.number_ink("peakParallel"), 1.0);
    let rule = col(look.ink, 0.14);
    let num = |size: f32| number(look, size);
    let brand = brand_and_period(r, look);
    let pairs = pairs(&y);
    let (first, last) = (y.name(y.first(), false), y.name(y.last(), false));
    let axis = Style::new(look.w_label, 24.0);
    rect(&mut pix, 1.0, chart.0 - 10.0, chart.3 + 10.0, chart.1 - chart.0 + 20.0, 1.0, rule);
    let slot = (chart.1 - chart.0) / y.months.len() as f32;
    f.draw(&mut pix, &axis, &y.name(y.first(), true), chart.0 + slot / 2.0, chart.3 + 46.0, Align::Center, dim);
    f.draw(&mut pix, &axis, &y.name(y.last(), true), chart.1 - slot / 2.0, chart.3 + 46.0, Align::Center, dim);

    // The scope note sits under the two month headings, across both columns, so it reads as a note on every pair;
    // where the headings and the first pair are close, the pairs move down to make room.
    let shift = match (y.comparable, shape) {
        (false, _) | (true, Shape::Feed) => 0.0,
        (true, Shape::Story) => 40.0,
        (true, Shape::Wide) => 26.0,
    };
    match shape {
        Shape::Story | Shape::Feed => {
            let story = matches!(shape, Shape::Story);
            let ts = f.fit(&Style::new(look.w_hero, if story { 84.0 } else { 72.0 }), TITLE, 940.0);
            f.draw(&mut pix, &Style::new(look.w_hero, ts), TITLE, 540.0, if story { 190.0 } else { 112.0 }, Align::Center, col(look.name_ink, 1.0));
            let head_y = if story { 920.0 } else { 520.0 };
            let (lx, rx) = (300.0, 780.0);
            let hs = Style::new(look.w_title, if story { 40.0 } else { 36.0 });
            f.draw(&mut pix, &hs, &first, lx, head_y, Align::Center, dim);
            f.draw(&mut pix, &hs, &last, rx, head_y, Align::Center, ink);
            if y.comparable {
                let ns = Style::new(look.w_label, if story { 26.0 } else { 24.0 });
                f.draw(&mut pix, &ns, COMPARABLE_NOTE, 540.0, head_y + if story { 46.0 } else { 40.0 }, Align::Center, col(look.dim, 0.85));
            }
            for (i, ((a, b, label), (by, _))) in pairs.iter().zip(rows(shape)).enumerate() {
                let by = by + shift;
                let size = pair_size(f, look, shape, i, a, b);
                f.draw(&mut pix, &num(size), a, lx, by, Align::Center, col(look.dim, 0.95));
                f.draw(&mut pix, &num(size), b, rx, by, Align::Center, cool);
                let mid = by - f.cap_height(size) / 2.0;
                arrow(&mut pix, lx + f.width(&num(size), a) / 2.0 + 36.0, rx - f.width(&num(size), b) / 2.0 - 36.0, mid, if story { 2.5 } else { 2.2 }, col(look.dim, 0.55));
                let ls = Style::new(look.w_label, TALL_LABEL.0);
                f.draw(&mut pix, &ls, label, 540.0, by + if story { 56.0 } else { 52.0 }, Align::Center, dim);
            }
            if story {
                rect(&mut pix, 1.0, 90.0, 1_570.0, 900.0, 1.0, rule);
                let bs = f.fit(&Style::new(300.0, 92.0).track(look.track_brand), &brand, 920.0);
                f.draw(&mut pix, &Style::new(300.0, bs).track(look.track_brand), &brand, 540.0, 1_690.0, Align::Center, ink);
                command(f, &mut pix, look, 540.0, 1_826.0, 68.0, warm, Align::Center);
            } else {
                rect(&mut pix, 1.0, 90.0, 1_100.0, 900.0, 1.0, rule);
                let bs = f.fit(&Style::new(300.0, 76.0).track(look.track_brand), &brand, 900.0);
                f.draw(&mut pix, &Style::new(300.0, bs).track(look.track_brand), &brand, 540.0, 1_190.0, Align::Center, ink);
                command(f, &mut pix, look, 540.0, 1_294.0, 56.0, warm, Align::Center);
            }
        }
        Shape::Wide => {
            let (x, right) = (600.0, 1_150.0);
            let width = right - x;
            let ts = f.fit(&Style::new(look.w_hero, 44.0), TITLE, width);
            f.draw(&mut pix, &Style::new(look.w_hero, ts), TITLE, x, 92.0, Align::Left, col(look.name_ink, 1.0));
            let rx = x + 290.0;
            let hs = Style::new(look.w_title, 26.0);
            f.draw(&mut pix, &hs, &first, x, 128.0, Align::Left, dim);
            f.draw(&mut pix, &hs, &last, rx, 128.0, Align::Left, ink);
            if y.comparable {
                let ns = Style::new(look.w_label, 18.0);
                let mid = (x + rx + f.width(&hs, &last)) / 2.0;
                f.draw(&mut pix, &ns, COMPARABLE_NOTE, mid, 154.0, Align::Center, col(look.dim, 0.85));
            }
            let ls = Style::new(look.w_label, WIDE_LABEL.0);
            for (i, ((a, b, label), (by, big))) in pairs.iter().zip(rows(shape)).enumerate() {
                let by = by + shift;
                let size = pair_size(f, look, shape, i, a, b);
                f.draw(&mut pix, &num(size), a, x, by, Align::Left, col(look.dim, 0.95));
                f.draw(&mut pix, &num(size), b, rx, by, Align::Left, cool);
                arrow(&mut pix, x + f.width(&num(size), a) + 22.0, rx - 22.0, by - f.cap_height(size) / 2.0, 1.8, col(look.dim, 0.55));
                f.draw(&mut pix, &ls, label, x, by + if big > 60.0 { 34.0 } else { 28.0 }, Align::Left, dim);
            }
            rect(&mut pix, 1.0, x, if y.comparable { 468.0 } else { 446.0 }, width, 1.0, rule);
            let bs = f.fit(&Style::new(300.0, 60.0).track(look.track_brand), &brand, width);
            f.draw(&mut pix, &Style::new(300.0, bs).track(look.track_brand), &brand, x, if y.comparable { 528.0 } else { 520.0 }, Align::Left, ink);
            command(f, &mut pix, look, x, if y.comparable { 608.0 } else { 604.0 }, 46.0, warm, Align::Left);
        }
    }
    Some(pix)
}

/// The pairs' numbers, in the title weight rather than the cards' lighter number weight: only this card has decimals, and
/// at 270 px wide the lighter weight's point all but disappears, so 12.2 reads as 122.
fn number(look: &Look, size: f32) -> Style {
    Style::new(look.w_title, size).tabular()
}

/// Then to now: a thin line with an open head, across the gap between a pair's numbers, when there is room for one.
fn arrow(pix: &mut Pixmap, x0: f32, x1: f32, y: f32, width: f32, c: tiny_skia::Color) {
    if x1 - x0 < 24.0 {
        return;
    }
    let head = (width * 4.5).min((x1 - x0) / 3.0);
    let mut pb = PathBuilder::new();
    pb.move_to(x0, y);
    pb.line_to(x1, y);
    pb.move_to(x1 - head, y - head);
    pb.line_to(x1, y);
    pb.line_to(x1 - head, y + head);
    if let Some(path) = pb.finish() {
        let mut p = Paint::default();
        p.set_color(c);
        p.anti_alias = true;
        let stroke = Stroke { width, line_cap: tiny_skia::LineCap::Round, line_join: tiny_skia::LineJoin::Round, ..Stroke::default() };
        pix.stroke_path(&path, &p, &stroke, Transform::identity(), None);
    }
}

/// Each pair's baseline and the size it is set at before it is fitted, the headline first.
fn rows(shape: Shape) -> [(f32, f32); 3] {
    match shape {
        Shape::Story => [(1_060.0, 140.0), (1_240.0, 108.0), (1_410.0, 108.0)],
        Shape::Feed => [(666.0, 120.0), (818.0, 90.0), (970.0, 90.0)],
        Shape::Wide => [(224.0, 116.0), (314.0, 46.0), (392.0, 46.0)],
    }
}

/// The size a pair is drawn at: fitted to its column so oversized ratios never spill past the edges or into each other.
fn pair_size(f: &mut Fonts, look: &Look, shape: Shape, i: usize, a: &str, b: &str) -> f32 {
    let st = number(look, rows(shape)[i].1);
    let wide = matches!(shape, Shape::Wide);
    let (wa, wb) = if wide { (270.0, 260.0) } else { (400.0, 400.0) };
    f.fit(&st, a, wa).min(f.fit(&st, b, wb))
}

/// "May 1.6 / November 12.2; 1.8 h / 14.6 h; 3 / 21", as `wywo-render check` prints it, or "none".
pub fn summary(r: &Recap) -> String {
    let Some(y) = year_of(r) else { return "none".into() };
    let [(a, b, _), rest @ ..] = pairs(&y);
    let rest: Vec<String> = rest.iter().map(|(a, b, _)| format!("{a} / {b}")).collect();
    format!("{} {a} / {} {b}; {}", y.name(y.first(), false), y.name(y.last(), false), rest.join("; "))
}

/// `then-and-now-1080x1920.png` and so on, beside the cards.
pub fn file_name(shape: Shape) -> String {
    let (w, h) = shape.size();
    format!("then-and-now-{w}x{h}.png")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::card::WIDE_SAFE_Y;
    use crate::recap::Recap;
    use serde_json::json;

    /// A made-up recap scanned on `today`, with months of (YYYY-MM, agent hours per hour present, longest run in hours,
    /// most at once, active days, hours present).
    fn recap(today: &str, months: &[(&str, f64, f64, u64, u64, f64)]) -> Recap {
        let months: Vec<_> = months
            .iter()
            .map(|&(month, ratio, run, parallel, days, present)| {
                let row = json!({ "agentMinutes": present * 60.0 * ratio, "presentMinutes": present * 60.0, "longestRunMinutes": run * 60.0, "longestRunStartedAt": null, "maxParallel": parallel, "activeDays": days });
                json!({ "month": month, "all": row, "sources": { "claude-code": row } })
            })
            .collect();
        serde_json::from_value(json!({ "schema": 1, "generatedAt": format!("{today}T10:00:00+00:00"), "period": { "from": "2026-01-01", "to": today }, "agentWork": { "minutes": 5000 }, "timeline": { "months": months, "generations": [] } })).unwrap()
    }

    /// The climbing year's numbers, in the shape of a heavy year; nothing here comes from a real history.
    const CLIMB: [(&str, f64, f64, u64, u64, f64); 7] = [
        ("2026-05", 1.6, 1.8, 3, 18, 70.0),
        ("2026-06", 4.2, 8.5, 5, 18, 70.0),
        ("2026-07", 2.9, 10.4, 6, 18, 70.0),
        ("2026-08", 4.6, 9.7, 8, 18, 70.0),
        ("2026-09", 8.5, 6.2, 12, 18, 70.0),
        ("2026-10", 10.0, 18.7, 15, 18, 70.0),
        ("2026-11", 12.2, 14.6, 21, 18, 70.0),
    ];

    fn shown(r: &Recap) -> Option<(String, String, [(String, String); 3])> {
        let y = year_of(r)?;
        let p = pairs(&y).map(|(a, b, _)| (a, b));
        Some((y.name(y.first(), false), y.name(y.last(), false), p))
    }
    fn s(a: &str, b: &str) -> (String, String) {
        (a.into(), b.into())
    }

    #[test]
    fn the_card_sets_the_first_month_shown_against_the_last_in_three_pairs() {
        let thin = [("2026-03", 3.0, 0.5, 2, 4, 30.0), ("2026-04", 2.0, 0.5, 2, 9, 12.0)];
        let r = recap("2026-11-30", &[&thin[..], &CLIMB[..]].concat());
        assert_eq!(shown(&r), Some(("May".into(), "November".into(), [s("1.6", "12.2"), s("1.8 h", "14.6 h"), s("3", "21")])));
        let y = year_of(&r).unwrap();
        assert_eq!(y.months.len(), 7);
        assert_eq!(pairs(&y).map(|p| p.2), ["agent hours for every hour you were there", "longest run", "most agents at once"]);
    }

    #[test]
    fn the_current_month_counts_only_from_day_21_and_a_thin_last_month_never_sets_the_comparison() {
        let dec = [&CLIMB[..], &[("2026-12", 30.0, 20.0, 30, 6, 24.0)]].concat();
        assert_eq!(shown(&recap("2026-12-08", &dec)).unwrap().1, "November");
        assert_eq!(shown(&recap("2026-12-20", &dec)).unwrap().1, "November");
        assert_eq!(shown(&recap("2026-12-21", &dec)).unwrap().1, "December");
        let thin_last = [&CLIMB[..6], &[("2026-11", 40.0, 20.0, 40, 3, 50.0)]].concat();
        assert_eq!(shown(&recap("2026-11-30", &thin_last)).unwrap().1, "October");
        let thin_middle = [&CLIMB[..3], &[("2026-08", 40.0, 20.0, 40, 18, 10.0)], &CLIMB[4..]].concat();
        let y = year_of(&recap("2026-11-30", &thin_middle)).unwrap();
        assert_eq!((y.months.len(), y.months[3].ratio), (7, None));
    }

    /// A month listed twice counts once, as its last row, as share-link/shared/year.mjs reads it.
    #[test]
    fn a_month_listed_twice_counts_as_its_last_row() {
        let thin = [("2026-07", 2.9, 10.4, 6, 2, 70.0)];
        let both = [&CLIMB[..2], &CLIMB[2..3], &thin[..]].concat();
        assert!(year_of(&recap("2026-11-30", &both)).is_none(), "July's thin second row stands, so two months qualify");
        let again = [&CLIMB[..2], &thin[..], &CLIMB[2..3]].concat();
        assert_eq!(shown(&recap("2026-11-30", &again)).unwrap().1, "July");
    }

    /// A period end that is not a date falls back to the scan's day; neither a date, no card.
    #[test]
    fn a_period_end_that_is_not_a_date_falls_back_to_the_scan() {
        let mut r = recap("2026-08-10", &CLIMB[..4]);
        r.period.to = "2026".into();
        assert_eq!(shown(&r).unwrap().1, "July");
        r.generated_at = "2026".into();
        assert!(year_of(&r).is_none());
        r.period.to = "2026-13-40".into();
        r.generated_at = "2026-08-24T10:00:00+00:00".into();
        assert_eq!(shown(&r).unwrap().1, "August");
    }

    /// X crops the wide card to 2:1, so nothing on it may be drawn in the top or bottom WIDE_SAFE_Y px.
    #[test]
    fn the_wide_card_draws_nothing_where_x_crops() {
        let look = Look::bundled();
        let long: Vec<_> = (0..14).map(|k| (["2025-10", "2025-11", "2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"][k], 2.0 + k as f64, 3.0, 4, 18, 70.0)).collect();
        for r in [recap("2026-11-30", &CLIMB), recap("2026-11-30", &long)] {
            let pix = render(&r, &look, Shape::Wide).unwrap();
            let (w, h) = (pix.width() as usize, pix.height() as usize);
            let band = WIDE_SAFE_Y as usize;
            for y in (0..band).chain(h - band..h) {
                for x in 0..w {
                    let p = &pix.data()[(y * w + x) * 4..(y * w + x) * 4 + 3];
                    assert!(p.iter().all(|&v| v < 40), "drawn at ({x}, {y}): {p:?}");
                }
            }
        }
    }

    /// A period that ends on 10 August, scanned in November, leaves August out: its records stop there.
    #[test]
    fn the_period_s_last_day_decides_whether_its_month_counts() {
        let mut r = recap("2026-11-30", &CLIMB[..4]);
        r.period.to = "2026-08-10".into();
        assert_eq!(shown(&r).unwrap().1, "July");
        r.period.to = "2026-08-24".into();
        assert_eq!(shown(&r).unwrap().1, "August");
    }

    #[test]
    fn fewer_than_three_months_or_no_agent_work_makes_no_card() {
        let r = recap("2026-11-30", &CLIMB[5..]);
        assert!(year_of(&r).is_none());
        for shape in Shape::ALL {
            assert!(render(&r, &Look::bundled(), shape).is_none());
        }
        let mut none = recap("2026-11-30", &CLIMB);
        none.agent_work.minutes = 0;
        assert!(year_of(&none).is_none());
        assert!(year_of(&recap("2026-11-30", &CLIMB)).is_some());
    }

    #[test]
    fn past_twelve_months_each_name_carries_its_year() {
        let long: Vec<_> = (0..14).map(|k| (["2025-10", "2025-11", "2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"][k], 2.0 + k as f64, 3.0, 4, 18, 70.0)).collect();
        let (first, last, _) = shown(&recap("2026-11-30", &long)).unwrap();
        assert_eq!((first.as_str(), last.as_str()), ("October 2025", "November 2026"));
    }

    #[test]
    fn numbers_read_as_the_scene_draws_them() {
        assert_eq!([ratio_text(1.649), ratio_text(12.25), ratio_text(99.96), ratio_text(140.4), ratio_text(-0.0001)], ["1.6", "12.3", "100", "140", "0.0"]);
        assert_eq!([run_text(108.0), run_text(876.0), run_text(20.0), run_text(-0.01)], ["1.8 h", "14.6 h", "0.3 h", "0.0 h"]);
    }

    #[test]
    fn comparable_year_uses_comparable_denominator_and_excludes_prompt_only_sources() {
        let disjoint: Recap = serde_json::from_value(json!({
            "schema": 1,
            "generatedAt": "2026-04-05T10:00:00+00:00",
            "period": { "from": "2026-01-01", "to": "2026-04-05" },
            "sources": [
                { "id": "claude-code", "sessions": 30, "promptsFrom": "2026-01-01", "sessionsFrom": "2026-03-01" },
                { "id": "codex", "sessions": 40, "promptsFrom": "2026-01-01", "sessionsFrom": "2026-01-01" }
            ],
            "agentWork": { "minutes": 4800 },
            "timeline": {
                "months": [
                    { "month": "2026-01", "all": { "agentMinutes": 1200.0, "presentMinutes": 1200.0, "longestRunMinutes": 60.0, "maxParallel": 1, "activeDays": 10 }, "sources": { "codex": { "agentMinutes": 1200.0, "presentMinutes": 1200.0, "longestRunMinutes": 60.0, "maxParallel": 1, "activeDays": 10 } } },
                    { "month": "2026-02", "all": { "agentMinutes": 1200.0, "presentMinutes": 1200.0, "longestRunMinutes": 60.0, "maxParallel": 1, "activeDays": 10 }, "sources": { "codex": { "agentMinutes": 1200.0, "presentMinutes": 1200.0, "longestRunMinutes": 60.0, "maxParallel": 1, "activeDays": 10 } } },
                    { "month": "2026-03", "all": { "agentMinutes": 2400.0, "presentMinutes": 3600.0, "longestRunMinutes": 120.0, "maxParallel": 3, "activeDays": 20 }, "sources": { "claude-code": { "agentMinutes": 1200.0, "presentMinutes": 2400.0, "longestRunMinutes": 120.0, "maxParallel": 2, "activeDays": 10 }, "codex": { "agentMinutes": 1200.0, "presentMinutes": 1200.0, "longestRunMinutes": 60.0, "maxParallel": 1, "activeDays": 10 } } }
                ]
            }
        })).unwrap();
        assert_eq!(shown(&disjoint), Some(("January".into(), "March".into(), [s("1.0", "1.0"), s("1.0 h", "1.0 h"), s("1", "1")])));

        let mut prompt_only = disjoint.clone();
        prompt_only.sources[1].sessions = 0;
        prompt_only.sources[1].sessions_from = None;
        assert!(year_of(&prompt_only).is_none());

        let mut with_union = disjoint.clone();
        with_union.timeline.months[2].comparable = Some(crate::recap::TimelineRow {
            agent_minutes: 4800.0,
            present_minutes: 1200.0,
            longest_run_minutes: 90.0,
            max_parallel: 2,
            active_days: 10,
        });
        assert_eq!(shown(&with_union), Some(("January".into(), "March".into(), [s("1.0", "4.0"), s("1.0 h", "1.5 h"), s("1", "2")])));
        assert!(year_of(&with_union).unwrap().comparable);
        assert!(!year_of(&recap("2026-11-30", &CLIMB)).unwrap().comparable);

        // The comparable PNG draws its scope note under the month headings, between the columns, and keeps inside
        // X's safe band on wide.
        let look = Look::bundled();
        let plain = recap("2026-04-05", &[("2026-01", 1.0, 1.0, 1, 10, 20.0), ("2026-02", 1.0, 1.0, 1, 10, 20.0), ("2026-03", 4.0, 1.5, 2, 10, 20.0)]);
        let bg = look.bg.map(|v| (v * 255.0).round() as u8);
        let band_ink = |pix: &Pixmap, xs: std::ops::Range<usize>, ys: std::ops::Range<usize>| {
            let w = pix.width() as usize;
            let mut count = 0usize;
            for y in ys {
                for x in xs.clone() {
                    let p = &pix.data()[(y * w + x) * 4..(y * w + x) * 4 + 3];
                    if p.iter().zip(bg).any(|(&a, b)| a.abs_diff(b) > 25) {
                        count += 1;
                    }
                }
            }
            count
        };
        for (shape, xs, ys) in [
            (Shape::Story, 400..680, 940..972),
            (Shape::Feed, 400..680, 540..566),
            (Shape::Wide, 770..880, 140..158),
        ] {
            let p_comp = render(&with_union, &look, shape).unwrap();
            let p_plain = render(&plain, &look, shape).unwrap();
            assert!(band_ink(&p_comp, xs.clone(), ys.clone()) > 20, "{}: comparable card must draw the scope note", shape.file_name());
            assert_eq!(band_ink(&p_plain, xs, ys), 0, "{}: non-comparable card must not draw a scope note", shape.file_name());
        }
        let wide = render(&with_union, &look, Shape::Wide).unwrap();
        let (w, h) = (wide.width() as usize, wide.height() as usize);
        let band = WIDE_SAFE_Y as usize;
        for y in (0..band).chain(h - band..h) {
            for x in 0..w {
                let p = &wide.data()[(y * w + x) * 4..(y * w + x) * 4 + 3];
                assert!(p.iter().all(|&v| v < 40), "comparable wide card drew in safe margin at ({x}, {y}): {p:?}");
            }
        }
    }

    /// The headline pair, scaled to a 270 px-wide thumbnail, keeps a cap height of at least 18 px on every size: what
    /// the wide card's numbers keep (116 px type), and a quarter of the 96 px headline minimum on the tall cards.
    #[test]
    fn the_headline_pair_stays_legible_at_270_px_wide() {
        let look = Look::bundled();
        let mut f = Fonts::new(1.0);
        for (a, b) in [("1.6", "12.2"), ("88.8", "99.9"), ("100", "140"), ("1.0", "1.1")] {
            for shape in Shape::ALL {
                let size = pair_size(&mut f, &look, shape, 0, a, b);
                let thumb = f.cap_height(size) * 270.0 / shape.size().0 as f32;
                assert!(thumb >= 18.0, "{a} / {b} on {}: {thumb:.1} px", shape.file_name());
            }
        }
    }

    #[test]
    fn oversized_headline_ratios_fit_inside_tall_card_columns() {
        let look = Look::bundled();
        let mut f = Fonts::new(1.0);
        let huge = [
            ("2026-05", 123_456_789.0, 1.8, 3, 18, 70.0),
            ("2026-06", 200_000_000.0, 8.5, 5, 18, 70.0),
            ("2026-07", 987_654_321.0, 14.6, 21, 18, 70.0),
        ];
        let r = recap("2026-07-31", &huge);
        let y = year_of(&r).unwrap();
        let (a, b, _) = &pairs(&y)[0];
        for shape in [Shape::Story, Shape::Feed] {
            let size = pair_size(&mut f, &look, shape, 0, a, b);
            let wa = f.width(&number(&look, size), a);
            let wb = f.width(&number(&look, size), b);
            assert!(wa <= 401.0 && wb <= 401.0, "{}: {a} ({wa}) / {b} ({wb}) overflowed 400 px", shape.file_name());
            let pix = render(&r, &look, shape).unwrap();
            let (y0, y1) = if matches!(shape, Shape::Story) { (920usize, 1064usize) } else { (540usize, 670usize) };
            let row_stride = pix.width() as usize * 4;
            let bg = look.bg.map(|v| (v * 255.0).round() as u8);
            let max_delta = |xs: std::ops::Range<usize>| {
                let mut m = 0u8;
                for y in y0..y1 {
                    for x in xs.clone() {
                        let p = &pix.data()[y * row_stride + x * 4..y * row_stride + x * 4 + 3];
                        for c in 0..3 {
                            m = m.max(p[c].abs_diff(bg[c]));
                        }
                    }
                }
                m
            };
            assert!(max_delta(0..85) < 25, "{}: left margin bleed", shape.file_name());
            assert!(max_delta(525..555) < 25, "{}: center gutter bleed", shape.file_name());
            assert!(max_delta(995..1080) < 25, "{}: right margin bleed", shape.file_name());
        }
    }

    #[test]
    fn impossible_calendar_dates_are_rejected_in_year_of() {
        let mut r = recap("2026-08-24", &CLIMB[..4]);
        r.period.to = "2026-02-31".into();
        r.generated_at = "2026-02-31T10:00:00+00:00".into();
        assert!(year_of(&r).is_none());
    }
}
