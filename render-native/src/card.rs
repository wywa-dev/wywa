//! The three cards: the constellation inside a faint ring of the year, its name,
//! the two biggest numbers, "while you were away" and `npx wywa`. Coordinates
//! are the card's own pixels.

use crate::clip::{coverage_line, time_unit};
use crate::draw::*;
use crate::field::{Field, Rng};
use crate::look::{mix, Kind, Look, Rgb};
use crate::mark::Mark;
use crate::recap::{day_mon, days_from_civil, thousands, ymd, Recap};
use crate::text::{Align, Fonts, Style};
use serde::Serialize;
use std::f32::consts::{PI, TAU};
use tiny_skia::Pixmap;

#[derive(Clone, Debug, Serialize)]
pub struct CardText {
    pub text: String,
    pub x0: f32,
    pub x1: f32,
    pub baseline: f32,
    pub size: f32,
    pub align: &'static str,
}

#[derive(Clone, Copy)]
pub enum Shape {
    Story,
    Wide,
    Feed,
}

impl Shape {
    pub const ALL: [Shape; 3] = [Shape::Story, Shape::Feed, Shape::Wide];
    pub fn size(&self) -> (u32, u32) {
        match self {
            Shape::Story => (1080, 1920),
            Shape::Wide => (1200, 675),
            Shape::Feed => (1080, 1350),
        }
    }
    pub fn key(&self) -> &'static str {
        match self {
            Shape::Story => "story",
            Shape::Feed => "feed",
            Shape::Wide => "wide",
        }
    }
    pub fn file_name(&self) -> String {
        let (w, h) = self.size();
        format!("card-{w}x{h}.png")
    }
}

/// Fewer active days than this, and each day's points gather softly round its middle, fewer of them, instead of
/// filling a hard-edged block of the ring. The story's Copy card (story.ts `yearRing`) keeps the same number.
pub const RING_SPARSE: usize = 60;
/// A sparse day's points: a round cloud of this many pixels (at radius 300) plus this many for the busiest day, as wide
/// along the ring as across it, so busy days a few apart blur into one soft arc instead of a ladder of dashes.
const SPARSE_CLOUD: (f32, f32) = (5.0, 7.0);

/// Year ring behind the mark: warm prompts inside, cool agent work outside, both faint.
fn ring(field: &mut Field, r: &Recap, look: &Look, c: (f32, f32), radius: f32, rng: &mut Rng) {
    let nd = r.rhythm.prompts_by_day.len().max(r.agent_work.by_day.len()).max(1);
    let pw: Vec<f32> = (0..nd).map(|d| r.rhythm.prompts_by_day.get(d).map(|x| x.prompts as f32).unwrap_or(0.0)).collect();
    let cw: Vec<f32> = (0..nd).map(|d| r.agent_work.by_day.get(d).map(|x| x.minutes as f32).unwrap_or(0.0)).collect();
    let (pmax, cmax) = (pw.iter().cloned().fold(1.0, f32::max), cw.iter().cloned().fold(1.0, f32::max));
    let s = radius / 300.0;
    let day_px = TAU * radius / nd as f32;
    for (weights, max, warm, n0) in [(&pw, pmax, true, 900usize), (&cw, cmax, false, 2200usize)] {
        let sum: f32 = weights.iter().sum();
        if sum <= 0.0 {
            continue;
        }
        let active = weights.iter().filter(|w| **w > 0.0).count();
        let sparse = active < RING_SPARSE;
        let n = if sparse { (n0 as f32 * active as f32 / RING_SPARSE as f32).round() as usize } else { n0 };
        let mut acc = 0.0;
        let mut drawn = 0usize;
        for (d, w) in weights.iter().enumerate() {
            acc += w;
            let upto = ((acc / sum) * n as f32).round() as usize;
            let tick = (w / max).sqrt();
            let cloud = (SPARSE_CLOUD.0 + SPARSE_CLOUD.1 * tick) * s;
            while drawn < upto {
                drawn += 1;
                let day = if sparse { (d as f32 + 0.5 + rng.n() * (0.22 * day_px).max(cloud) / day_px) / nd as f32 } else { (d as f32 + rng.f()) / nd as f32 };
                let a = -PI / 2.0 + TAU * day;
                let u = rng.f();
                let rr = if !warm {
                    radius + (26.0 + u.powf(1.5) * (8.0 + 60.0 * tick)) * s
                } else if sparse {
                    radius + rng.n() * cloud
                } else {
                    radius + (u - 0.5) * (6.0 + 34.0 * tick) * s
                };
                let k = if warm { &look.warm } else { &look.cool };
                let col = k.colour(rng.f());
                let dia = k.diameter(rng.f()) * s.max(0.75);
                field.point(c.0 + rr * a.cos(), c.1 + rr * a.sin(), dia, col, if warm { 0.8 } else { 0.4 } * (0.5 + 0.5 * rng.f()));
            }
        }
    }
}

/// The colours of the mark's dust, lines and stars other than the person's. With agent work they are the agents', cool. With
/// none on record the mark is drawn from the person's own days, so the dust and lines are warm and the stars ink (story.ts).
pub struct MarkTones {
    pub dust: Kind,
    pub line: Rgb,
    pub star: Rgb,
}

pub fn mark_tones(r: &Recap, look: &Look) -> MarkTones {
    if r.agent_work.minutes > 0 {
        let cool = mix(look.cool.from, look.cool.to, 0.6);
        MarkTones { dust: look.cool, line: cool, star: cool }
    } else {
        MarkTones { dust: look.warm, line: look.warm.colour(0.6), star: look.ink.map(|v| v as f32 / 255.0) }
    }
}

/// The mark: lines of points between the stars, the stars on top, the person's star warm.
fn constellation(field: &mut Field, mark: &Mark, look: &Look, tones: &MarkTones, c: (f32, f32), radius: f32, rng: &mut Rng) {
    let k = radius / 320.0;
    let warm = look.you;
    let at = |p: (f32, f32)| (c.0 + p.0 * radius, c.1 + p.1 * radius);
    let n = (mark.edge_length() * radius * 1.6) as usize;
    for _ in 0..n {
        let p = mark.along(rng.f());
        let q = at((p.0 + rng.n() * 0.007, p.1 + rng.n() * 0.007));
        field.point(q.0, q.1, look.cool.diameter(rng.f()) * k.max(0.7), tones.dust.colour(rng.f()), 0.55);
    }
    for &(a, b) in &mark.edges {
        field.line(at(mark.stars[a].p), at(mark.stars[b].p), 2.0 * k.max(0.7), tones.line, 0.22);
    }
    for (i, s) in mark.stars.iter().enumerate() {
        let p = at(s.p);
        let root = i == mark.root;
        let d = look.hero * (0.65 + 0.35 * s.weight) * k.max(0.75) * if root { 1.25 } else { 1.0 };
        let c = if root { warm } else { tones.star };
        field.point(p.0, p.1, d, c, if root { 2.6 } else { 2.0 });
        field.point(p.0, p.1, d * 3.2, c, 0.32);
    }
}

/// The archetype's tagline when `copy/archetypes.json` names it; for an unknown id, a fallback line built solely from
/// allowed numeric measurements so free-text fields in a recap can never leak into a card or clip. Active days are
/// omitted when they exceed the recap's valid period span so inconsistent inputs never print a contradiction.
pub fn name_and_tag(r: &Recap, look: &Look, shown: &[&str]) -> (String, String) {
    let (name, tag) = look.archetype(&r.archetype.id);
    if !tag.is_empty() {
        return (name, tag);
    }
    let period_days = ymd(&r.period.from).zip(ymd(&r.period.to)).map(|((fy, fm, fd), (ty, tm, td))| {
        days_from_civil(ty, tm, td) - days_from_civil(fy, fm, fd) + 1
    });
    let mut parts = Vec::new();
    if r.totals.active_days > 0 && period_days.map_or(true, |span| span > 0 && r.totals.active_days <= span as u64) {
        let n = r.totals.active_days;
        parts.push(format!("{} active {}", thousands(n), if n == 1 { "day" } else { "days" }));
    }
    if r.totals.sessions > 0 {
        let n = r.totals.sessions;
        parts.push(format!("{} {}", thousands(n), if n == 1 { "session" } else { "sessions" }));
    } else if r.totals.prompts > 0 {
        let p = thousands(r.totals.prompts);
        if !shown.contains(&p.as_str()) {
            parts.push(format!("{p} {}", if r.totals.prompts == 1 { "prompt" } else { "prompts" }));
        }
    }
    (name, parts.join(" · "))
}

struct Stat {
    key: &'static str,
    num: String,
    label: String,
}

/// What a share file leads with, one or two numbers. The same rule as share-link/shared/lead.mjs, which the story's
/// card, both posts, the link page and its unfurl use; fixtures/lead.json holds both to it (`lead_matches_the_table`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Lead {
    AloneMinutes,
    PeakParallel,
    AgentMinutes,
    Prompts,
}

impl Lead {
    /// share-link's name for the number, as fixtures/lead.json and look/constellation.json's `roles.numbers` write it.
    pub fn key(self) -> &'static str {
        match self {
            Lead::AloneMinutes => "aloneMinutes",
            Lead::PeakParallel => "peakParallel",
            Lead::AgentMinutes => "agentMinutes",
            Lead::Prompts => "prompts",
        }
    }
}

/// Time alone, then agents at once; with no time alone, agents at once; with neither, prompts; the second number is the
/// next true one. With no agent records, prompts alone: a card never states a number the recap doesn't have.
pub fn lead(r: &Recap) -> Vec<Lead> {
    use Lead::*;
    let minutes = r.agent_work.minutes;
    let alone = r.agent_work.minutes_alone.min(minutes);
    let peak = r.fleet.peak_parallel.sessions;
    match (alone > 0, peak >= 2, minutes > 0) {
        (true, true, _) => vec![AloneMinutes, PeakParallel],
        (true, false, _) => vec![AloneMinutes, Prompts],
        (false, true, true) => vec![PeakParallel, AgentMinutes],
        (false, true, false) => vec![PeakParallel, Prompts],
        (false, false, true) => vec![Prompts, AgentMinutes],
        (false, false, false) => vec![Prompts],
    }
}

/// The numbers the cards draw, each with its label, as `wywo-render check` prints them.
pub fn numbers(r: &Recap) -> Vec<String> {
    stats(r).into_iter().map(|s| format!("{} {}", s.num, s.label)).collect()
}

fn stats(r: &Recap) -> Vec<Stat> {
    let minutes = r.agent_work.minutes;
    lead(r)
        .into_iter()
        .map(|k| match k {
            Lead::AloneMinutes => {
                let (num, unit) = time_unit(r.agent_work.minutes_alone.min(minutes));
                Stat { key: k.key(), num, label: format!("{unit} without you") }
            }
            Lead::AgentMinutes => {
                let (num, unit) = time_unit(minutes);
                Stat { key: k.key(), num, label: format!("{unit} your agents worked") }
            }
            Lead::PeakParallel => Stat { key: k.key(), num: thousands(r.fleet.peak_parallel.sessions), label: "agents at once".into() },
            Lead::Prompts => Stat {
                key: k.key(),
                num: thousands(r.totals.prompts),
                label: if r.totals.prompts == 1 { "prompt you sent" } else { "prompts you sent" }.into(),
            },
        })
        .collect()
}

pub fn brand_and_period(r: &Recap, look: &Look) -> String {
    let to = r.period.to.as_bytes();
    let year = to.get(..4).filter(|y| y.iter().all(u8::is_ascii_digit) && *y != b"0000" && matches!(to.get(4), None | Some(b'-')));
    let base = match year {
        Some(_) => {
            let year = &r.period.to[..4];
            let day = (r.period.from == r.period.to).then(|| day_mon(&r.period.to)).unwrap_or_default();
            if day.is_empty() {
                format!("{} · {year}", look.brand)
            } else {
                format!("{} · {day} {year}", look.brand)
            }
        }
        None => look.brand.clone(),
    };
    match r.engine.machines {
        Some(m) if m > 1 => format!("{base} · {m} machines"),
        _ => base,
    }
}

/// The size of the numbers' labels and the width they wrap at, on the tall cards and in the wide card's columns.
pub const TALL_LABEL: (f32, f32) = (30.0, 400.0);
pub const WIDE_LABEL: (f32, f32) = (21.0, 260.0);

/// The baseline of "agent work since …", between the numbers' labels and the rule under them: story, feed and wide.
/// The story's Copy card (story.ts `wideCard`) sets it at the wide card's.
pub const COVER_Y: (f32, f32, f32) = (1_508.0, 1_062.0, 404.0);

/// X crops large images to 2:1, which takes this much off the top and bottom of the wide card. No text goes there.
pub const WIDE_SAFE_Y: f32 = 38.0;

fn draw_logged(f: &mut Fonts, pix: &mut Pixmap, log: &mut Vec<CardText>, style: &Style, text: &str, x: f32, y: f32, align: Align, color: tiny_skia::Color) {
    let w = f.width(style, text);
    let (x0, align_name) = match align {
        Align::Left => (x, "left"),
        Align::Center => (x - w / 2.0, "center"),
        Align::Right => (x - w, "right"),
    };
    log.push(CardText { text: text.to_string(), x0, x1: x0 + w, baseline: y, size: style.size, align: align_name });
    f.draw(pix, style, text, x, y, align, color);
}

pub fn render(r: &Recap, look: &Look, shape: Shape) -> Pixmap {
    render_with_layout(r, look, shape).0
}

pub fn render_with_layout(r: &Recap, look: &Look, shape: Shape) -> (Pixmap, Vec<CardText>) {
    let (w, h) = shape.size();
    let mut field = Field::with_scale(w as usize, h as usize, 1.0, look);
    let mut fonts = Fonts::new(1.0);
    let mut pix = Pixmap::new(w, h).unwrap();
    let mut log = Vec::new();
    let mut rng = Rng(r.seed() ^ 0xca4d);
    let mark = Mark::build(r);
    let (mc, mr) = match shape {
        Shape::Story => ((540.0, 560.0), 270.0),
        Shape::Feed => ((540.0, 350.0), 185.0),
        Shape::Wide => ((310.0, 337.0), 185.0),
    };
    ring(&mut field, r, look, mc, mr * 1.18, &mut rng);
    constellation(&mut field, &mark, look, &mark_tones(r, look), mc, mr, &mut rng);
    field.compose(pix.data_mut());
    let stats = stats(r);
    let shown: Vec<&str> = stats.iter().map(|s| s.num.as_str()).collect();
    let (name, tag) = name_and_tag(r, look, &shown);
    let brand = brand_and_period(r, look);
    let cover = coverage_line(r);
    let f = &mut fonts;
    let (ink, dim, warm) = (col(look.ink, 1.0), col(look.dim, 1.0), look.warm_ink);
    let num_style = |size: f32| Style::new(look.w_number, size).tabular();
    let rule = col(look.ink, 0.14);
    match shape {
        Shape::Story | Shape::Feed => {
            let story = matches!(shape, Shape::Story);
            let (name_y, nums_y) = if story { (1_065.0, 1_390.0) } else { (715.0, 960.0) };
            let ns = f.fit(&Style::new(look.w_hero, if story { 112.0 } else { 96.0 }), &name, 940.0);
            draw_logged(f, &mut pix, &mut log, &Style::new(look.w_hero, ns), &name, 540.0, name_y, Align::Center, col(look.name_ink, 1.0));
            if !tag.is_empty() {
                let ts = f.fit(&Style::new(look.w_body, if story { 36.0 } else { 32.0 }), &tag, 940.0);
                draw_logged(f, &mut pix, &mut log, &Style::new(look.w_body, ts), &tag, 540.0, name_y + if story { 64.0 } else { 54.0 }, Align::Center, dim);
            }
            rect(&mut pix, 1.0, 90.0, nums_y - if story { 220.0 } else { 148.0 }, 900.0, 1.0, rule);
            let max_w = if stats.len() == 1 { 900.0 } else { 420.0 };
            for (i, s) in stats.iter().enumerate() {
                let cx = if stats.len() == 1 { 540.0 } else if i == 0 { 300.0 } else { 780.0 };
                let size = f.fit(&num_style(if story { 170.0 } else { 150.0 }), &s.num, max_w);
                draw_logged(f, &mut pix, &mut log, &num_style(size), &s.num, cx, nums_y, Align::Center, col(look.number_ink(s.key), 1.0));
                let ls = Style::new(look.w_label, TALL_LABEL.0);
                for (j, line) in f.wrap(&ls, &s.label, TALL_LABEL.1).iter().take(2).enumerate() {
                    draw_logged(f, &mut pix, &mut log, &ls, line, cx, nums_y + 56.0 + j as f32 * 40.0, Align::Center, dim);
                }
            }
            if let Some(c) = &cover {
                draw_logged(f, &mut pix, &mut log, &Style::new(look.w_label, TALL_LABEL.0), c, 540.0, if story { COVER_Y.0 } else { COVER_Y.1 }, Align::Center, dim);
            }
            if story {
                rect(&mut pix, 1.0, 90.0, 1_570.0, 900.0, 1.0, rule);
                let bs = f.fit(&Style::new(300.0, 92.0).track(look.track_brand), &brand, 920.0);
                draw_logged(f, &mut pix, &mut log, &Style::new(300.0, bs).track(look.track_brand), &brand, 540.0, 1_690.0, Align::Center, ink);
                log.push(command_logged(f, &mut pix, look, 540.0, 1_826.0, 68.0, warm, Align::Center));
            } else {
                rect(&mut pix, 1.0, 90.0, 1_100.0, 900.0, 1.0, rule);
                let bs = f.fit(&Style::new(300.0, 76.0).track(look.track_brand), &brand, 900.0);
                draw_logged(f, &mut pix, &mut log, &Style::new(300.0, bs).track(look.track_brand), &brand, 540.0, 1_190.0, Align::Center, ink);
                log.push(command_logged(f, &mut pix, look, 540.0, 1_294.0, 56.0, warm, Align::Center));
            }
        }
        Shape::Wide => {
            let (x, right) = (600.0, 1_150.0);
            let width = right - x;
            let ns = f.fit(&Style::new(look.w_hero, 76.0), &name, width);
            draw_logged(f, &mut pix, &mut log, &Style::new(look.w_hero, ns), &name, x, 120.0, Align::Left, col(look.name_ink, 1.0));
            if !tag.is_empty() {
                let ts = Style::new(look.w_body, 24.0);
                for (j, line) in f.wrap_balanced(&ts, &tag, width).iter().take(2).enumerate() {
                    draw_logged(f, &mut pix, &mut log, &ts, line, x, 160.0 + j as f32 * 30.0, Align::Left, dim);
                }
            }
            for (i, s) in stats.iter().enumerate() {
                let cx = x + i as f32 * 285.0;
                let size = f.fit(&num_style(116.0), &s.num, 260.0);
                draw_logged(f, &mut pix, &mut log, &num_style(size), &s.num, cx, 330.0, Align::Left, col(look.number_ink(s.key), 1.0));
                let ls = Style::new(look.w_label, WIDE_LABEL.0);
                for (j, line) in f.wrap(&ls, &s.label, if stats.len() == 1 { width } else { WIDE_LABEL.1 }).iter().take(2).enumerate() {
                    draw_logged(f, &mut pix, &mut log, &ls, line, cx, 366.0 + j as f32 * 28.0, Align::Left, dim);
                }
            }
            if let Some(c) = &cover {
                draw_logged(f, &mut pix, &mut log, &Style::new(look.w_label, WIDE_LABEL.0), c, x, COVER_Y.2, Align::Left, dim);
            }
            rect(&mut pix, 1.0, x, 438.0, width, 1.0, rule);
            let bs = f.fit(&Style::new(300.0, 60.0).track(look.track_brand), &brand, width);
            draw_logged(f, &mut pix, &mut log, &Style::new(300.0, bs).track(look.track_brand), &brand, x, 516.0, Align::Left, ink);
            log.push(command_logged(f, &mut pix, look, x, 600.0, 46.0, warm, Align::Left));
        }
    }
    (pix, log)
}

/// `npx wywa` in the warm accent, inside a thin rounded outline. `baseline` is the text's.
#[allow(clippy::too_many_arguments)]
pub fn command(f: &mut Fonts, pix: &mut Pixmap, look: &Look, x: f32, baseline: f32, size: f32, c: [u8; 3], align: Align) {
    command_logged(f, pix, look, x, baseline, size, c, align);
}

#[allow(clippy::too_many_arguments)]
fn command_logged(f: &mut Fonts, pix: &mut Pixmap, look: &Look, x: f32, baseline: f32, size: f32, c: [u8; 3], align: Align) -> CardText {
    let st = Style::new(look.w_title, size).track(look.track_brand).literal();
    let w = f.width(&st, &look.command);
    let pad = size * 0.62;
    let left = match align {
        Align::Left => x,
        Align::Center => x - w / 2.0 - pad,
        Align::Right => x - w - 2.0 * pad,
    };
    let h = size * 1.6;
    chip(pix, 1.0, left, baseline - size * 1.12, w + 2.0 * pad, h, col(c, 0.55));
    f.draw(pix, &st, &look.command, left + pad, baseline, Align::Left, col(c, 1.0));
    CardText {
        text: look.command.clone(),
        x0: left + pad,
        x1: left + pad + w,
        baseline,
        size,
        align: "left",
    }
}

#[cfg(test)]
mod tests {
    use super::{lead, stats};
    use crate::recap::Recap;
    use crate::text::{Fonts, Style};
    use std::collections::BTreeMap;
    use std::path::PathBuf;

    /// Read at run time, as mark.rs's tests do, so a test binary built in another checkout reads this one.
    fn repo() -> PathBuf {
        PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("run through cargo test")).join("..")
    }

    #[test]
    fn lead_matches_the_table_the_story_post_and_link_follow() {
        let table: BTreeMap<String, Vec<String>> = serde_json::from_slice(&std::fs::read(repo().join("fixtures/lead.json")).unwrap()).unwrap();
        assert!(table.len() > 50);
        for (file, want) in &table {
            let r = Recap::load(repo().join("fixtures").join(file).to_str().unwrap()).unwrap();
            let got: Vec<&str> = lead(&r).into_iter().map(|k| k.key()).collect();
            assert_eq!(got, *want, "{file}");
        }
    }

    #[test]
    fn with_no_agent_records_the_cards_carry_the_prompt_count_alone() {
        let r = Recap::load(repo().join("fixtures/edge/prompts-only.json").to_str().unwrap()).unwrap();
        let s = stats(&r);
        assert_eq!(s.iter().map(|x| (x.num.as_str(), x.label.as_str())).collect::<Vec<_>>(), [("6,064", "prompts you sent")]);
        let z = Recap::load(repo().join("fixtures/edge/zero-alone.json").to_str().unwrap()).unwrap();
        let labels: Vec<String> = stats(&z).into_iter().map(|x| format!("{} {}", x.num, x.label)).collect();
        assert_eq!(labels, ["17 agents at once", "417 hours your agents worked"]);
    }

    /// Every label a card can carry, in hours or minutes, one or many, sits on one line with room to spare: on the tall
    /// cards and in the wide card's columns, where "minutes your agents worked" once missed wrapping by under 1 px.
    #[test]
    fn every_card_label_sits_on_one_line() {
        let look = crate::look::Look::bundled();
        let load = |file: &str| Recap::load(repo().join("fixtures").join(file).to_str().unwrap()).unwrap();
        let mut sub_hour = load("edge/zero-alone.json");
        sub_hour.agent_work.minutes = 45;
        let years = [load("recap.sample.json"), load("edge/zero-alone.json"), load("edge/prompts-only.json"), load("edge/single-prompt.json"), sub_hour];
        let mut labels: Vec<String> = Vec::new();
        for r in &years {
            labels.extend(stats(r).into_iter().map(|x| x.label).filter(|l| !labels.contains(l)).collect::<Vec<_>>());
        }
        assert_eq!(
            labels,
            ["hours without you", "agents at once", "hours your agents worked", "prompts you sent", "minutes without you", "prompt you sent", "minutes your agents worked"]
        );
        let mut f = Fonts::new(1.0);
        for l in &labels {
            for (size, width) in [super::TALL_LABEL, super::WIDE_LABEL] {
                let w = f.width(&Style::new(look.w_label, size), l);
                assert!(w <= width - 10.0, "{l:?} at {size}: {w} of {width}");
            }
        }
    }

    /// The year is the recap's, the year its period ends, never the year the file is made; a recap without one says none.
    #[test]
    fn the_title_line_carries_the_recaps_own_year() {
        let look = crate::look::Look::bundled();
        let mut r = Recap::load(repo().join("fixtures/edge/multi-year.json").to_str().unwrap()).unwrap();
        assert_eq!(super::brand_and_period(&r, &look), "while you were away \u{b7} 2026");
        r.period.to = "2031-01-02".into();
        assert_eq!(super::brand_and_period(&r, &look), "while you were away \u{b7} 2031");
        r.period.to = "2026".into();
        assert_eq!(super::brand_and_period(&r, &look), "while you were away \u{b7} 2026");
        for missing in ["", "0000-01-01", "0000", "12345", "2026x", "26-01-01"] {
            r.period.to = missing.into();
            assert_eq!(super::brand_and_period(&r, &look), "while you were away", "{missing:?}");
        }
    }

    /// Before copy/archetypes.json named it, an Open Sky year's cards read "Your constellation" with no tagline.
    #[test]
    fn an_open_sky_year_is_named_with_its_tagline() {
        let mut r = Recap::load(repo().join("fixtures/edge/prompts-only.json").to_str().unwrap()).unwrap();
        r.archetype.id = "open-sky".into();
        let (name, tag) = super::name_and_tag(&r, &crate::look::Look::bundled(), &[]);
        assert_eq!((name.as_str(), tag.as_str()), ("The Open Sky", "Plenty of room left for your agents."));
    }

    /// A year whose agent records start late says so on every card, between the numbers' labels and the rule under them;
    /// the same year with whole records draws nothing new.
    #[test]
    fn the_cards_say_where_agent_work_starts_when_the_records_are_partial() {
        let look = crate::look::Look::bundled();
        let partial = Recap::load(repo().join("fixtures/edge/partial-30.json").to_str().unwrap()).unwrap();
        assert_eq!(crate::clip::coverage_line(&partial).as_deref(), Some("agent work since 17 Aug"));
        let mut whole = partial.clone();
        whole.coverage.partial = false;
        assert_eq!(crate::clip::coverage_line(&whole), None);
        for (shape, y) in [(super::Shape::Story, super::COVER_Y.0), (super::Shape::Feed, super::COVER_Y.1), (super::Shape::Wide, super::COVER_Y.2)] {
            let (a, b) = (super::render(&partial, &look, shape), super::render(&whole, &look, shape));
            let width = a.width() as usize * 4;
            let rows: Vec<usize> = (0..a.height() as usize).filter(|&r| a.data()[r * width..(r + 1) * width] != b.data()[r * width..(r + 1) * width]).collect();
            assert!(!rows.is_empty(), "{}", shape.file_name());
            let size = if matches!(shape, super::Shape::Wide) { super::WIDE_LABEL.0 } else { super::TALL_LABEL.0 };
            assert!(rows.iter().all(|&r| (r as f32) > y - size && (r as f32) < y + size * 0.35), "{}: rows {:?}..{:?}", shape.file_name(), rows.first(), rows.last());
        }
    }

    #[test]
    fn a_command_is_shaped_one_glyph_per_character() {
        let mut f = Fonts::new(1.0);
        for text in ["npx wywa", "npx wywa --link"] {
            let lit = f.width(&Style::new(400.0, 100.0).literal(), text);
            assert!(lit > 0.0);
            assert_eq!(f.glyph_count(&Style::new(400.0, 100.0).literal(), text), text.chars().count(), "{text}");
        }
    }

    #[test]
    fn unknown_archetype_never_prints_id_or_evidence_and_invalid_coverage_date_is_dropped() {
        let look = crate::look::Look::bundled();
        let mut r = Recap::load(repo().join("fixtures/recap.sample.json").to_str().unwrap()).unwrap();
        r.archetype.id = "moonlit-orchard".into();
        r.archetype.evidence = vec![crate::recap::Evidence { label: "MOONLIT ORCHARD".into(), value: "MOONLIT ORCHARD".into() }];
        r.coverage.agent_work_from = "2026-MOONLIT-ORCHARD".into();
        let (name, tag) = super::name_and_tag(&r, &look, &["188", "21"]);
        assert_eq!(name, "Your constellation");
        assert_eq!(tag, "258 active days · 412 sessions");
        assert!(!name.to_lowercase().contains("moonlit") && !tag.to_lowercase().contains("moonlit"));
        assert_eq!(crate::clip::coverage_line(&r), None);

        r.coverage.agent_work_from = "2026-02-31".into();
        assert_eq!(crate::clip::coverage_line(&r), None);

        r.period.from = "2026-10-08".into();
        r.period.to = "2026-10-08".into();
        let (name_one, tag_one) = super::name_and_tag(&r, &look, &["188", "21"]);
        assert_eq!(name_one, "Your constellation");
        assert_eq!(tag_one, "412 sessions");
    }

    #[test]
    fn large_counts_fit_inside_tall_card_columns() {
        let look = crate::look::Look::bundled();
        let mut f = Fonts::new(1.0);
        let base = Recap::load(repo().join("fixtures/recap.sample.json").to_str().unwrap()).unwrap();

        let mut million = base.clone();
        million.totals.prompts = 7_654_321;
        million.agent_work.minutes = 180_000;
        million.agent_work.minutes_alone = 0;
        million.fleet.peak_parallel.sessions = 1;

        let mut giant = base.clone();
        giant.agent_work.minutes = 999_999_999_999_999;
        giant.agent_work.minutes_alone = 882_345_678_901_234;
        giant.fleet.peak_parallel.sessions = 712_345_678_901_234;

        for r in [&million, &giant] {
            let ss = stats(r);
            assert_eq!(ss.len(), 2);
            for (shape, top) in [(super::Shape::Feed, 150.0), (super::Shape::Story, 170.0)] {
                for s in &ss {
                    let st = Style::new(look.w_number, top).tabular();
                    let size = f.fit(&st, &s.num, 420.0);
                    let w = f.width(&Style::new(look.w_number, size).tabular(), &s.num);
                    assert!(w <= 421.0, "{}: {:?} width {w}", shape.file_name(), s.num);
                }
                let pix = super::render(r, &look, shape);
                // Column 0 is centered at x=300 (max [90, 510]) and column 1 at x=780 (max [570, 990]).
                // Verify the band where the two numbers sit has no bright number ink in the outer margins or column gutter.
                let (y0, y1) = if matches!(shape, super::Shape::Story) { (1240usize, 1392usize) } else { (830usize, 962usize) };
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
                assert!(max_delta(0..75) < 25, "{}: left margin bleed", shape.file_name());
                assert!(max_delta(525..555) < 25, "{}: center gutter bleed", shape.file_name());
                assert!(max_delta(1005..1080) < 25, "{}: right margin bleed", shape.file_name());
            }
        }
    }

    #[test]
    fn brand_and_period_includes_machine_count_only_when_merged() {
        let look = crate::look::Look::bundled();
        let mut r = Recap::load(repo().join("fixtures/recap.sample.json").to_str().unwrap()).unwrap();
        r.engine.machines = None;
        assert_eq!(super::brand_and_period(&r, &look), "while you were away · 2026");
        r.engine.machines = Some(1);
        assert_eq!(super::brand_and_period(&r, &look), "while you were away · 2026");
        r.engine.machines = Some(3);
        assert_eq!(super::brand_and_period(&r, &look), "while you were away · 2026 · 3 machines");
    }
}
