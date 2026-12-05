//! The share clip, 14 s in four beats (SPEC, "The share files"):
//!
//!   clip-sky            0.0 to  4.2 s  your prompts (warm) and your agents' work (cool) round the year; the alone hours
//!   clip-fleet          4.2 to  7.8 s  the same points gather into the peak's sessions: N at once
//!   clip-constellation  7.8 to 11.0 s  the bodies freeze and join into your mark, which gets its name
//!   clip-end           11.0 to 14.0 s  "while you were away" and `npx wywa`
//!
//! `frame` is a pure function of the recap and a time in milliseconds. Every
//! random choice is seeded from the recap's SAFE numbers, and nothing PERSONAL is drawn.

use crate::card::{mark_tones, MarkTones};
use crate::draw::*;
use crate::field::{Field, Rng};
use crate::look::{mix, Look, Rgb};
use crate::mark::Mark;
use crate::recap::*;
use crate::shape::Shape;
use crate::text::{Align, Fonts, Style};
use std::f32::consts::{PI, TAU};
use tiny_skia::Pixmap;

pub const DURATION_MS: f32 = 14_000.0;
/// Cue ids are the score's: it has clip versions of these beats, sparser than the story's.
pub const CUES: [(&str, f32, f32); 4] =
    [("clip-sky", 0.0, 4_200.0), ("clip-fleet", 4_200.0, 7_800.0), ("clip-constellation", 7_800.0, 11_000.0), ("clip-end", 11_000.0, 14_000.0)];

const WARM_CAP: usize = 3_000;
const COOL_MINUTES_PER_POINT: f64 = 4.0;

#[derive(Clone, Copy)]
pub struct Layout {
    stage: (u32, u32),
    center_x: f32,
    ring: (f32, f32),
    r_warm: f32,
    warm_band: (f32, f32),
    r_cool: f32,
    cool_reach: (f32, f32),
    /// The gap the sky number's corners keep inside the warm ring's busiest inner edge (`sky_num_fit`), on both stages
    /// the gap three digits have at 150 on the 4:5 stage, which the owner signed off on 30 November.
    sky_num_gap: f32,
    /// The largest the sky's number is drawn, below the look's hero size, before it is fitted to the ring.
    sky_num_max: f32,
    fleet: (f32, f32),
    fleet_single_offset: f32,
    fleet_ring_radius: f32,
    fleet_spiral_radius: f32,
    fleet_body_radii: [f32; 3],
    fleet_spiral_body_range: (f32, f32),
    moon_min_radius: f32,
    moon_gap: f32,
    fleet_warm_radius: f32,
    fleet_loose_orbit: (f32, f32),
    fleet_spoke_inset: f32,
    /// How far from the fleet's centre its sessions and their moons may reach, on any side, before the fleet is
    /// shrunk to fit (`fit_fleet`).
    fleet_room: f32,
    fleet_spoke_width: f32,
    fleet_glow_radius: f32,
    mark_c: (f32, f32),
    mark_r: f32,
    mark_line_width: f32,
    end_c: (f32, f32),
    end_s: f32,
    brand_size: f32,
    brand_y: f32,
    cmd_size: f32,
    cmd_y: f32,
    sky_num_offset: f32,
    sky_unit_offset: f32,
    sky_line_y: f32,
    sky_sub_y: f32,
    sky_coverage_y: f32,
    fleet_num_y: f32,
    fleet_line_y: f32,
    fleet_when_y: f32,
    fleet_you_offset: f32,
    fleet_sub_y: f32,
    fleet_hero_size: f32,
    fleet_text_width: f32,
    title_width: f32,
    body_width: f32,
    name_size: f32,
    name_y: f32,
    tag_y: f32,
    end_name_y: f32,
    end_tag_y: f32,
    end_brand_size: f32,
    end_brand_y: f32,
    end_cmd_size: f32,
    end_cmd_y: f32,
    end_cmd_lift: f32,
    end_chip_pad: f32,
    end_chip_y: f32,
    end_chip_height: f32,
}

impl Layout {
    pub const VERTICAL: Self = Self {
        stage: (1080, 1920),
        center_x: 540.0,
        ring: (540.0, 800.0),
        r_warm: 290.0,
        warm_band: (6.0, 50.0),
        r_cool: 335.0,
        cool_reach: (10.0, 150.0),
        sky_num_gap: 56.0,
        sky_num_max: f32::INFINITY,
        fleet: (540.0, 1_130.0),
        fleet_single_offset: 230.0,
        fleet_ring_radius: 300.0,
        fleet_spiral_radius: 400.0,
        fleet_body_radii: [54.0, 42.0, 34.0],
        fleet_spiral_body_range: (7.0, 30.0),
        moon_min_radius: 5.0,
        moon_gap: 8.0,
        fleet_warm_radius: 34.0,
        fleet_loose_orbit: (70.0, 160.0),
        fleet_spoke_inset: 40.0,
        // Unbounded: the vertical stage keeps the fleet as it always drew it.
        fleet_room: f32::INFINITY,
        fleet_spoke_width: 1.6,
        fleet_glow_radius: 42.0,
        mark_c: (540.0, 840.0),
        mark_r: 320.0,
        mark_line_width: 2.0,
        end_c: (540.0, 640.0),
        end_s: 0.62,
        brand_size: 52.0,
        brand_y: 158.0,
        cmd_size: 56.0,
        cmd_y: 1_800.0,
        sky_num_offset: -22.0,
        sky_unit_offset: 48.0,
        sky_line_y: 1_390.0,
        sky_sub_y: 1_452.0,
        sky_coverage_y: 1_510.0,
        fleet_num_y: 430.0,
        fleet_line_y: 505.0,
        fleet_when_y: 560.0,
        fleet_you_offset: 66.0,
        fleet_sub_y: 1_640.0,
        fleet_hero_size: 150.0,
        fleet_text_width: 900.0,
        title_width: 940.0,
        body_width: 960.0,
        name_size: 112.0,
        name_y: 1_330.0,
        tag_y: 1_405.0,
        end_name_y: 1_000.0,
        end_tag_y: 1_062.0,
        end_brand_size: 100.0,
        end_brand_y: 1_290.0,
        end_cmd_size: 76.0,
        end_cmd_y: 1_466.0,
        end_cmd_lift: 18.0,
        end_chip_pad: 48.0,
        end_chip_y: 1_380.0,
        end_chip_height: 122.0,
    };

    /// The default clip, 4:5 (SPEC, "The share files"), laid out like the 1080 × 1350 card: each beat's radial figure
    /// in the middle, its type above and below. The sky and the fleet are the vertical figures shrunk about their
    /// centres, so points keep their size. A peak of more than 24 lays its sessions out in a spiral, shrunk further
    /// so its outer sessions clear the date line and the subagent line.
    pub const FEED: Self = {
        const V: Layout = Layout::VERTICAL;
        const SKY: f32 = 0.78;
        const FL: f32 = 0.82;
        const SPIRAL: f32 = 0.75;
        Self {
            stage: (1080, 1350),
            ring: (540.0, 590.0),
            r_warm: V.r_warm * SKY,
            warm_band: (V.warm_band.0 * SKY, V.warm_band.1 * SKY),
            r_cool: V.r_cool * SKY,
            cool_reach: (V.cool_reach.0 * SKY, V.cool_reach.1 * SKY),
            // At the look's 220 three digits' top corners reach the warm ring's busiest inner edge; the owner chose 150 (30 November).
            sky_num_max: 150.0,
            fleet: (540.0, 810.0),
            fleet_single_offset: V.fleet_single_offset * FL,
            fleet_ring_radius: V.fleet_ring_radius * FL,
            fleet_spiral_radius: V.fleet_spiral_radius * SPIRAL,
            fleet_body_radii: [V.fleet_body_radii[0] * FL, V.fleet_body_radii[1] * FL, V.fleet_body_radii[2] * FL],
            fleet_spiral_body_range: (V.fleet_spiral_body_range.0 * SPIRAL, V.fleet_spiral_body_range.1 * SPIRAL),
            moon_min_radius: V.moon_min_radius * FL,
            moon_gap: V.moon_gap * FL,
            fleet_warm_radius: V.fleet_warm_radius * FL,
            fleet_loose_orbit: (V.fleet_loose_orbit.0 * FL, V.fleet_loose_orbit.1 * FL),
            fleet_spoke_inset: V.fleet_spoke_inset * FL,
            // The room between the date line above and the subagent line below, less a clear 10 on each side.
            fleet_room: 325.0,
            fleet_glow_radius: V.fleet_glow_radius * FL,
            fleet_you_offset: V.fleet_you_offset * FL,
            mark_c: (540.0, 560.0),
            mark_r: 290.0,
            end_c: (540.0, 400.0),
            end_s: 0.66,
            brand_y: 96.0,
            cmd_y: 1_268.0,
            sky_line_y: 1_062.0,
            sky_sub_y: 1_110.0,
            sky_coverage_y: 1_150.0,
            fleet_num_y: 340.0,
            fleet_line_y: 410.0,
            fleet_when_y: 462.0,
            fleet_sub_y: 1_170.0,
            name_y: 1_010.0,
            tag_y: 1_078.0,
            end_name_y: 700.0,
            end_tag_y: 762.0,
            end_brand_y: 950.0,
            end_cmd_y: 1_030.0 + (V.end_cmd_y - V.end_chip_y),
            end_chip_y: 1_030.0,
            ..V
        }
    };

    pub const fn for_shape(shape: Shape) -> Self {
        match shape {
            Shape::Feed => Self::FEED,
            Shape::Vertical => Self::VERTICAL,
        }
    }

    pub const fn stage_size(self) -> (u32, u32) {
        self.stage
    }

    /// The inner edge of the warm ring: its radius less the widest a busy day spreads its points.
    fn warm_inner(&self) -> f32 {
        self.r_warm - 0.5 * (self.warm_band.0 + self.warm_band.1)
    }

    /// The farthest a sky point reaches: an alone point on the busiest day, at full reach.
    fn sky_outer(&self) -> f32 {
        self.r_cool + 1.25 * (self.cool_reach.0 + self.cool_reach.1)
    }

    /// How far from the ring's centre the sky number's top corners reach, `half` its width to each side and its `cap`
    /// height above a baseline `sky_num_offset` below the middle.
    fn sky_num_corner(&self, half: f32, cap: f32) -> f32 {
        half.hypot(cap / 2.0 - self.sky_num_offset)
    }

    /// The largest size at which a number `w1` wide and `c1` tall per unit of size keeps `sky_num_gap` inside the warm
    /// ring at its corners: the root of (w1 s / 2)^2 + (c1 s / 2 - offset)^2 = (inner edge - gap)^2.
    fn sky_num_fit(&self, w1: f32, c1: f32) -> f32 {
        let (r, d) = (self.warm_inner() - self.sky_num_gap, -self.sky_num_offset);
        let (a, b, c) = ((w1 * w1 + c1 * c1) / 4.0, c1 * d, d * d - r * r);
        ((b * b - 4.0 * a * c).max(0.0).sqrt() - b) / (2.0 * a)
    }

    /// Widens the warm and cool rings until the warm ring's inner edge is `inner` from the centre, and shortens the
    /// cool reach so the sky's outer edge stays where it was. For a sky number too wide to keep its gap even at the
    /// headline minimum: a large count of prompts, or of hours. The rings stop when the cool ring reaches that edge,
    /// with no reach left, and the number keeps what gap is left.
    fn widen_sky(mut self, inner: f32) -> Self {
        let grow = (inner - self.warm_inner()).min(self.sky_outer() - self.r_cool);
        if grow > 0.0 {
            let outer = self.sky_outer();
            self.r_warm += grow;
            self.r_cool += grow;
            let k = ((outer - self.r_cool) / (outer - (self.r_cool - grow))).max(0.0);
            self.cool_reach = (self.cool_reach.0 * k, self.cool_reach.1 * k);
        }
        self
    }

    pub fn scale(self, w: u32, h: u32) -> f32 {
        (w as f32 / self.stage.0 as f32).min(h as f32 / self.stage.1 as f32)
    }
}

const TO_FLEET: f32 = 4_000.0;
/// How lit the year is on frame 0, which feeds show before play: a poster, not a dim ring. The sweep brightens the rest.
const OPEN_LIT: f32 = 0.7;
const FREEZE: f32 = 7_600.0;
const END_MOVE: f32 = 10_300.0;
const BRAND_IN: f32 = 10_550.0;

pub fn cues_json() -> String {
    let items: Vec<String> = CUES.iter().map(|(s, a, b)| format!("{{\"scene\":\"{s}\",\"startMs\":{a},\"endMs\":{b}}}")).collect();
    format!("[{}]", items.join(","))
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Warm,
    Cool,
    Alone,
}

struct Pt {
    kind: Kind,
    c: Rgb,
    d: f32,
    a: f32,
    tw: (f32, f32),
    day: f32,
    sky: (f32, f32),
    body: Option<usize>,
    orb: (f32, f32, f32),
    mark: (f32, f32),
    w: f32,
    bend: f32,
}

struct Body {
    session: usize,
    c: (f32, f32),
    r: f32,
    parent: Option<usize>,
    orbit: (f32, f32, f32),
}

struct Words {
    /// The share key of what the sky's number counts, for its colour (look `roles.numbers`).
    sky_key: &'static str,
    sky_num: String,
    sky_unit: String,
    sky_line: String,
    sky_sub: String,
    coverage: Option<String>,
    fleet_num: Option<String>,
    /// Drawn when there is no parallel work to show.
    fleet_hero: String,
    fleet_line: String,
    fleet_when: String,
    fleet_sub: Option<String>,
    name: String,
    tag: String,
    /// The end card's "while you were away · 2026".
    end_brand: String,
}

pub struct Clip {
    layout: Layout,
    pub look: Look,
    pub fonts: Fonts,
    pub field: Field,
    pts: Vec<Pt>,
    bodies: Vec<Body>,
    mark: Mark,
    words: Words,
    sky_size: f32,
    fleet_size: f32,
    name_size: f32,
    warm_crowd: f32,
    line_alpha: f32,
    /// Undoes the sparse boost (size, alpha) as points settle into the mark, which is drawn at the cards' size whatever the recap's.
    unboost: (f32, f32),
    tones: MarkTones,
}

/// Spreads `n` items over days in proportion to `weights` (uniformly when they are all zero).
fn spread(weights: &[f64], n: usize) -> Vec<usize> {
    let nd = weights.len().max(1);
    let sum: f64 = weights.iter().sum();
    let mut out = Vec::with_capacity(n);
    if sum <= 0.0 {
        for i in 0..n {
            out.push(i * nd / n.max(1));
        }
        return out;
    }
    let mut acc = 0.0;
    for (d, w) in weights.iter().enumerate() {
        acc += w;
        let upto = ((acc / sum) * n as f64).round() as usize;
        while out.len() < upto.min(n) {
            out.push(d);
        }
    }
    while out.len() < n {
        out.push(nd - 1);
    }
    out
}

pub fn plural(n: u64, one: &str, many: &str) -> String {
    format!("{} {}", thousands(n), if n == 1 { one } else { many })
}

/// Agent time as every surface writes it: minutes under an hour, whole hours above, with the unit.
pub fn time_unit(m: u64) -> (String, String) {
    if m >= 60 {
        let h = ((m as f64) / 60.0).round() as u64;
        (thousands(h), if h == 1 { "hour".into() } else { "hours".into() })
    } else {
        (thousands(m), if m == 1 { "minute".into() } else { "minutes".into() })
    }
}

/// "agent work since 8 Oct" when agent records cover only part of the period: the clip's sky and the cards carry it.
pub fn coverage_line(r: &Recap) -> Option<String> {
    if !r.coverage.partial || r.agent_work.minutes == 0 {
        return None;
    }
    let d = day_mon(&r.coverage.agent_work_from);
    (!d.is_empty()).then(|| format!("agent work since {d}"))
}

/// The headline of the sky: hours alone, or the nearest true thing when there are none.
pub fn alone_headline(r: &Recap) -> (String, String, String) {
    let aw = &r.agent_work;
    let unit = time_unit;
    if aw.minutes_alone > 0 {
        let (n, u) = unit(aw.minutes_alone);
        (n, u, "your agents worked without you.".into())
    } else if aw.minutes > 0 {
        let (n, u) = unit(aw.minutes);
        (n, u, "your agents worked, always with you there.".into())
    } else {
        (thousands(r.totals.prompts), if r.totals.prompts == 1 { "prompt".into() } else { "prompts".into() }, "you sent your agents.".into())
    }
}

/// The subagents the year's records hold, `totals.subagentSessions`, in the words and number of the story's moons beat
/// (story/src/beats.ts). Not `fleet.subagentsSpawned`, which also counts T3 Code's delegations: whole sessions,
/// already among `agentStartedSessions`. None when there were none.
pub fn started_line(r: &Recap) -> Option<String> {
    let n = r.totals.subagent_sessions;
    (n > 0).then(|| format!("Your agents started {} {} in all.", thousands(n), if n == 1 { "subagent" } else { "subagents" }))
}

pub fn peak_headline(r: &Recap) -> Option<String> {
    let p = r.fleet.peak_parallel.sessions;
    (p >= 2).then(|| thousands(p))
}

impl Clip {
    pub fn new(r: &Recap, look: &Look, shape: Shape) -> Clip {
        Self::with_size(r, look, shape, shape.size())
    }

    pub fn with_size(r: &Recap, look: &Look, shape: Shape, (w, h): (u32, u32)) -> Clip {
        let layout = Layout::for_shape(shape);
        let field = Field::with_scale(w as usize, h as usize, layout.scale(w, h), look);
        let mut fonts = Fonts::new(field.scale);
        let mut rng = Rng(r.seed());
        let mark = Mark::build(r);

        let nd = r.rhythm.prompts_by_day.len().max(r.agent_work.by_day.len()).max(1);
        let warm_w: Vec<f64> = (0..nd).map(|d| r.rhythm.prompts_by_day.get(d).map(|x| x.prompts as f64).unwrap_or(0.0)).collect();
        let cool_w: Vec<f64> = (0..nd).map(|d| r.agent_work.by_day.get(d).map(|x| x.minutes as f64).unwrap_or(0.0)).collect();
        let alone_w: Vec<f64> = (0..nd).map(|d| r.agent_work.by_day.get(d).map(|x| x.minutes_alone as f64).unwrap_or(0.0)).collect();
        let n_warm = (r.totals.prompts as usize).min(WARM_CAP);
        let room = look.max_points.saturating_sub(n_warm).max(1);
        let n_cool = if r.agent_work.minutes == 0 { 0 } else { ((r.agent_work.minutes as f64 / COOL_MINUTES_PER_POINT).ceil() as usize).clamp(1, room) };
        let total = (n_warm + n_cool).max(1) as f32;
        let boost = (look.sparse_reference / total).sqrt().clamp(1.0, look.sparse_max);
        let (size_k, alpha_k) = (boost.powf(look.sparse_size_pow), boost.powf(look.sparse_alpha_pow));
        let max_w = warm_w.iter().cloned().fold(1.0, f64::max);
        let max_c = cool_w.iter().cloned().fold(1.0, f64::max);
        let overall_alone = if r.agent_work.minutes > 0 { r.agent_work.minutes_alone as f64 / r.agent_work.minutes as f64 } else { 0.0 };

        // The sky number, at the size it is drawn, decides how wide the sky's ring must be before any point is placed.
        let (sky_num, sky_unit, sky_line) = alone_headline(r);
        let min_size = look.headline_min / fonts.cap_height(1.0);
        let hero = Style::new(look.w_number, look.s_hero).tabular();
        let top = look.s_hero.min(layout.sky_num_max);
        let (w1, c1) = (fonts.width(&Style::new(look.w_number, top).tabular(), &sky_num) / top, fonts.cap_height(top) / top);
        let sky_size = layout.sky_num_fit(w1, c1).min(top).max(min_size);
        let layout = layout.widen_sky(layout.sky_num_corner(w1 * sky_size / 2.0, c1 * sky_size) + layout.sky_num_gap);

        let bodies = Self::fleet_bodies(r, &mut rng, &layout);
        let weights: Vec<f32> = bodies.iter().map(|b| b.r * b.r).collect();
        let wsum: f32 = weights.iter().sum::<f32>().max(1e-6);
        let mut cum = Vec::with_capacity(weights.len());
        let mut acc = 0.0;
        for wv in &weights {
            acc += wv / wsum;
            cum.push(acc);
        }
        let star_of = |b: usize| -> usize { mark.star_of_session(bodies[b].session).unwrap_or(b % mark.stars.len()) };

        let mut pts = Vec::with_capacity(n_warm + n_cool);
        let days_w = spread(&warm_w, n_warm);
        let days_c = spread(&cool_w, n_cool);
        let (tw0, tw1) = look.twinkle_rate;
        for (i, &d) in days_w.iter().chain(days_c.iter()).enumerate() {
            let warm = i < n_warm;
            let kind = if warm {
                Kind::Warm
            } else {
                let share = if cool_w[d] > 0.0 { alone_w[d] / cool_w[d] } else { overall_alone };
                if (rng.f() as f64) < share {
                    Kind::Alone
                } else {
                    Kind::Cool
                }
            };
            let k = if warm { &look.warm } else { &look.cool };
            let (u1, u2, u3) = (rng.f(), rng.f(), rng.f());
            let (sg, ag) = if kind == Kind::Alone { (look.alone_size, look.alone_alpha) } else { (1.0, 1.0) };
            let day = (d as f32 + rng.f()) / nd as f32;
            let ang = -PI / 2.0 + TAU * day;
            let u = rng.f();
            let rr = if warm {
                let tick = ((warm_w[d] / max_w) as f32).sqrt();
                layout.r_warm + (u - 0.5) * (layout.warm_band.0 + layout.warm_band.1 * tick)
            } else {
                let tick = ((cool_w[d] / max_c) as f32).sqrt();
                let reach = layout.cool_reach.0 + layout.cool_reach.1 * tick;
                layout.r_cool + u.powf(1.5) * reach + if kind == Kind::Alone { 0.25 * reach * rng.f() } else { 0.0 }
            };
            let sky = (layout.ring.0 + rr * ang.cos(), layout.ring.1 + rr * ang.sin());
            let pick = rng.f();
            let body = if warm || bodies.is_empty() { None } else { Some(cum.iter().position(|c| pick <= *c).unwrap_or(bodies.len() - 1)) };
            let orb = (if warm { rng.f().sqrt() } else { 0.22 + 0.78 * rng.f().powf(0.7) }, rng.f() * TAU, (0.4 + 0.6 * rng.f()) * 0.0011);
            let (nx, ny) = (rng.n(), rng.n());
            let mk = if warm {
                let s = mark.stars[mark.root].p;
                (s.0 + nx * 0.05, s.1 + ny * 0.05)
            } else if rng.f() < 0.12 || mark.edges.is_empty() {
                let s = mark.stars[body.map(star_of).unwrap_or(i % mark.stars.len())].p;
                (s.0 + nx * 0.02, s.1 + ny * 0.02)
            } else {
                let p = mark.along(rng.f());
                (p.0 + nx * 0.007, p.1 + ny * 0.007)
            };
            pts.push(Pt {
                kind,
                c: k.colour(u3),
                d: k.diameter(u1) * size_k * sg,
                a: (look.alpha.0 + (look.alpha.1 - look.alpha.0) * u2) * alpha_k * ag,
                tw: ((tw0 + (tw1 - tw0) * rng.f()) / 1000.0, rng.f() * TAU),
                day,
                sky,
                body,
                orb,
                mark: mk,
                w: rng.f(),
                bend: 0.3 * (rng.f() - 0.5),
            });
        }

        let has_work = r.agent_work.minutes > 0;
        let no_records = !has_work
            && r.totals.sessions == 0
            && r.coverage.partial
            && r.totals.prompts > 0
            && r.coverage.prompts_without_session == r.totals.prompts;
        let sky_key = if r.agent_work.minutes_alone > 0 {
            "aloneMinutes"
        } else if has_work {
            "agentMinutes"
        } else {
            "prompts"
        };
        let sky_sub = if has_work {
            let (number, unit) = time_unit(r.agent_work.minutes);
            format!("You sent {}. They worked {number} {unit} in all.", plural(r.totals.prompts, "prompt", "prompts"))
        } else {
            "No agent work was measured.".into()
        };
        let coverage = coverage_line(r);
        let fleet_num = peak_headline(r);
        let at = &r.fleet.peak_parallel.at;
        let fleet_hero = if has_work {
            "One at a time"
        } else if no_records {
            "Their records are gone."
        } else {
            "No measured agent work."
        }.to_string();
        let (fleet_line, fleet_when) = if fleet_num.is_some() {
            let t = clock_hhmm(at).unwrap_or_default();
            let d = day_month(at);
            ("agents at once".to_string(), if d.is_empty() { String::new() } else if t.is_empty() { d } else { format!("{d}, at {t}") })
        } else if !has_work {
            let prompts = match r.totals.prompts {
                0 => "",
                1 => "Your prompt is on record.",
                _ => "Your prompts are on record.",
            };
            (prompts.to_string(), String::new())
        } else {
            ("your agents never overlapped.".to_string(), String::new())
        };
        let fleet_sub = started_line(r).filter(|_| fleet_num.is_some());
        let peak_text = fleet_num.clone().unwrap_or_default();
        let (name, tag) = crate::card::name_and_tag(r, look, &[&sky_num, &peak_text]);
        let end_brand = crate::card::brand_and_period(r, look);
        let words = Words { sky_key, sky_num, sky_unit, sky_line, sky_sub, coverage, fleet_num, fleet_hero, fleet_line, fleet_when, fleet_sub, name, tag, end_brand };

        let fleet_size = match &words.fleet_num {
            Some(n) => fonts.fit(&hero, n, layout.fleet_text_width),
            None => fonts.fit(&Style::new(look.w_number, layout.fleet_hero_size), &words.fleet_hero, layout.fleet_text_width),
        };
        let name_size = fonts.fit(&Style::new(look.w_hero, layout.name_size), &words.name, layout.title_width);
        let warm_crowd = (400.0 / n_warm.max(1) as f32).sqrt().min(1.0);
        let line_alpha = 0.22 + 0.5 * (1.0 - (n_cool as f32 / 2_000.0).min(1.0));
        let (unboost, tones) = ((1.0 / size_k, 1.0 / alpha_k), mark_tones(r, look));
        Clip { layout, look: look.clone(), fonts, field, pts, bodies, mark, words, sky_size, fleet_size, name_size, warm_crowd, line_alpha, unboost, tones }
    }

    /// What the fleet beat says: its headline and the line under it.
    pub fn fleet_words(&self) -> String {
        format!("{} {}", self.words.fleet_num.as_deref().unwrap_or(&self.words.fleet_hero), self.words.fleet_line)
    }

    /// The sessions working at the peak: top-level ones on a ring around the person, the ones they started as moons.
    fn fleet_bodies(r: &Recap, rng: &mut Rng, layout: &Layout) -> Vec<Body> {
        let sess = &r.fleet.peak_day.sessions;
        let spans: Vec<Option<(f64, f64)>> = sess
            .iter()
            .map(|s| {
                let a = wall_minutes(&s.start)?;
                Some((a, wall_minutes(&s.end).unwrap_or(a).max(a)))
            })
            .collect();
        let covering = |at: f64| -> Vec<usize> { (0..sess.len()).filter(|&i| spans[i].map(|(a, b)| a <= at && at <= b).unwrap_or(false)).collect() };
        let peak = r.fleet.peak_parallel.sessions as usize;
        let listed: Vec<usize> = match &r.fleet.peak_parallel.session_ids {
            Some(ids) => {
                let mut v: Vec<usize> = ids.iter().filter_map(|v| v.as_f64()).filter(|v| v.fract() == 0.0 && *v >= 0.0 && *v < sess.len() as f64).map(|v| v as usize).collect();
                v.sort();
                v.dedup();
                v
            }
            None => Vec::new(),
        };
        let mut active = if listed.is_empty() { wall_minutes(&r.fleet.peak_parallel.at).map(covering).unwrap_or_default() } else { listed };
        if active.len() < peak.min(sess.len()) {
            let best = spans.iter().flatten().map(|(a, _)| covering(*a)).max_by_key(|v| v.len()).unwrap_or_default();
            if best.len() > active.len() {
                active = best;
            }
        }
        if active.is_empty() && !sess.is_empty() && peak >= 1 {
            active.push(0);
        }
        if peak < 2 {
            active.truncate(1);
        }
        active.truncate(peak.max(1).min(200));
        let in_active = |id: i64| active.iter().position(|&i| sess[i].id == id);
        let parent_of: Vec<Option<usize>> = active.iter().map(|&i| sess[i].parent.and_then(in_active).filter(|&p| active[p] != i)).collect();
        let ring: Vec<usize> = (0..active.len()).filter(|&k| parent_of[k].is_none()).collect();
        let n = ring.len();
        let mut bodies: Vec<Body> = Vec::new();
        let mut slot = vec![usize::MAX; active.len()];
        let longest = active.iter().filter_map(|&i| spans[i].map(|(a, b)| b - a)).fold(1.0, f64::max);
        let len_of = |k: usize| spans[active[k]].map(|(a, b)| ((b - a) / longest) as f32).unwrap_or(0.5);
        let base = if n <= 1 {
            layout.fleet_body_radii[0]
        } else if n <= 12 {
            layout.fleet_body_radii[1]
        } else if n <= 24 {
            layout.fleet_body_radii[2]
        } else {
            (0.42 * layout.fleet_spiral_radius * (PI / n as f32).sqrt()).min(layout.fleet_spiral_body_range.1).max(layout.fleet_spiral_body_range.0)
        };
        for (j, &k) in ring.iter().enumerate() {
            let c = if n == 1 {
                (layout.fleet.0, layout.fleet.1 - layout.fleet_single_offset)
            } else if n <= 24 {
                let a = -PI / 2.0 + TAU * j as f32 / n as f32;
                (layout.fleet.0 + layout.fleet_ring_radius * a.cos(), layout.fleet.1 + layout.fleet_ring_radius * a.sin())
            } else {
                let rr = layout.fleet_spiral_radius * ((j as f32 + 0.5) / n as f32).sqrt();
                let a = j as f32 * 2.399_963;
                (layout.fleet.0 + rr * a.cos(), layout.fleet.1 + rr * a.sin())
            };
            slot[k] = bodies.len();
            bodies.push(Body { session: active[k], c, r: base * (0.6 + 0.4 * len_of(k).sqrt()), parent: None, orbit: (0.0, 0.0, 0.0) });
        }
        let mut placed = true;
        while placed {
            placed = false;
            for k in 0..active.len() {
                if slot[k] != usize::MAX {
                    continue;
                }
                if let Some(p) = parent_of[k] {
                    if slot[p] != usize::MAX {
                        let pr = bodies[slot[p]].r;
                        let rm = (pr * 0.42).max(layout.moon_min_radius);
                        slot[k] = bodies.len();
                        bodies.push(Body { session: active[k], c: (0.0, 0.0), r: rm, parent: Some(slot[p]), orbit: (pr + rm + layout.moon_gap, rng.f() * TAU, (0.5 + rng.f()) * 0.0009) });
                        placed = true;
                    }
                }
            }
        }
        Self::fit_fleet(&mut bodies, layout);
        bodies
    }

    /// How far the fleet's bodies can reach from its centre at any moment: each top-level session's distance out plus
    /// its radius, or its moons' orbits stacked down the chain, whichever reaches farther. Moons can swing to any side.
    fn fleet_reach(bodies: &[Body], centre: (f32, f32)) -> f32 {
        let mut reach: Vec<f32> = bodies.iter().map(|b| b.r).collect();
        // A moon always comes after its parent, so walking back finishes each moon before its parent reads it.
        for m in (0..bodies.len()).rev() {
            if let Some(p) = bodies[m].parent {
                reach[p] = reach[p].max(bodies[m].orbit.0 + reach[m]);
            }
        }
        bodies.iter().zip(&reach).filter(|(b, _)| b.parent.is_none()).map(|(b, r)| (b.c.0 - centre.0).hypot(b.c.1 - centre.1) + r).fold(0.0, f32::max)
    }

    /// Shrinks the fleet about its centre, places, sizes and orbits alike, when it would reach past `fleet_room`.
    fn fit_fleet(bodies: &mut [Body], layout: &Layout) {
        let reach = Self::fleet_reach(bodies, layout.fleet);
        if reach <= layout.fleet_room {
            return;
        }
        let k = layout.fleet_room / reach;
        for b in bodies.iter_mut() {
            if b.parent.is_none() {
                b.c = (layout.fleet.0 + (b.c.0 - layout.fleet.0) * k, layout.fleet.1 + (b.c.1 - layout.fleet.1) * k);
            }
            b.r *= k;
            b.orbit.0 *= k;
        }
    }

    fn body_centre(&self, b: usize, t: f32) -> (f32, f32) {
        let layout = &self.layout;
        let tf = t.min(FREEZE);
        let body = &self.bodies[b];
        match body.parent {
            None => {
                let spin = 0.000_06 * tf;
                let (dx, dy) = (body.c.0 - layout.fleet.0, body.c.1 - layout.fleet.1);
                (layout.fleet.0 + dx * spin.cos() - dy * spin.sin(), layout.fleet.1 + dx * spin.sin() + dy * spin.cos())
            }
            Some(p) => {
                let c = self.body_centre(p, t);
                let a = body.orbit.1 + body.orbit.2 * tf;
                (c.0 + body.orbit.0 * a.cos(), c.1 + body.orbit.0 * a.sin())
            }
        }
    }

    fn fleet_pos(&self, p: &Pt, t: f32) -> (f32, f32) {
        let layout = &self.layout;
        let tf = t.min(FREEZE);
        let a = p.orb.1 + p.orb.2 * tf / (p.orb.0 + 0.3);
        let (center, radius) = match p.body {
            Some(b) => (self.body_centre(b, t), self.bodies[b].r * p.orb.0),
            None if p.kind == Kind::Warm => (layout.fleet, layout.fleet_warm_radius * p.orb.0),
            None => (layout.fleet, layout.fleet_loose_orbit.0 + layout.fleet_loose_orbit.1 * p.orb.0),
        };
        (center.0 + radius * a.cos(), center.1 + radius * a.sin())
    }

    fn mark_frame(&self, t: f32) -> ((f32, f32), f32) {
        let layout = &self.layout;
        let e = ease_in_out(prog(t, END_MOVE, 700.0));
        (lerp(layout.mark_c, layout.end_c, e), layout.mark_r * (1.0 + (layout.end_s - 1.0) * e))
    }

    fn sky_pos(&self, p: &Pt, t: f32) -> (f32, f32) {
        let layout = &self.layout;
        let a = 0.000_035 * t.min(TO_FLEET + 1_500.0);
        let (dx, dy) = (p.sky.0 - layout.ring.0, p.sky.1 - layout.ring.1);
        (layout.ring.0 + dx * a.cos() - dy * a.sin(), layout.ring.1 + dx * a.sin() + dy * a.cos())
    }

    pub fn frame(&mut self, t: f32, pix: &mut Pixmap) {
        let l = &self.look;
        let peak = smooth(prog(t, 8_850.0, 300.0)) * (1.0 - smooth(prog(t, 9_250.0, 1_000.0)));
        self.field.exposure = l.exposure + (l.peak_exposure - l.exposure) * peak;
        self.field.strength = l.strength + (l.peak_strength - l.strength) * peak;
        self.field.clear();
        self.place_points(t);
        self.place_marks(t);
        self.field.compose(pix.data_mut());
        self.type_layer(t, pix);
    }

    fn place_points(&mut self, t: f32) {
        let sweep = ease_in_out(prog(t, 150.0, 1_700.0));
        let depth = self.look.twinkle_depth;
        let (mc, ms) = self.mark_frame(t);
        let shrink = 1.0 + (0.8 - 1.0) * ease_in_out(prog(t, END_MOVE, 700.0));
        for i in 0..self.pts.len() {
            let p = &self.pts[i];
            let tw = 1.0 - depth * 0.5 + depth * 0.5 * (t * p.tw.0 + p.tw.1).sin();
            let mut a = p.a * tw;
            let mut d = p.d;
            let sky = self.sky_pos(p, t);
            let pos = if t < TO_FLEET {
                let lit = smooth((sweep - p.day) / 0.03 + 1.0);
                let flash = if sweep >= p.day { 1.0 + 1.6 * (-(sweep - p.day) * 28.0).exp() } else { 1.0 };
                a *= (OPEN_LIT + (1.0 - OPEN_LIT) * lit) * flash * if p.kind == Kind::Warm { 1.7 } else { 1.0 };
                sky
            } else if t < FREEZE {
                let m = ease_in_out(prog(t, TO_FLEET + p.w * 350.0, 1_050.0));
                a *= 1.0 - 0.3 * (PI * m).sin();
                if p.kind == Kind::Warm {
                    a *= 1.7 + (self.warm_crowd * 1.5 - 1.7) * m;
                }
                travel(sky, self.fleet_pos(p, t), m, p.bend)
            } else {
                let m = ease_in_out(prog(t, FREEZE + p.w * 400.0, 1_100.0));
                let target = (mc.0 + p.mark.0 * ms, mc.1 + p.mark.1 * ms);
                a *= 1.0 - 0.25 * (PI * m).sin();
                if p.kind == Kind::Warm {
                    a *= self.warm_crowd * 1.5;
                }
                d *= shrink;
                d *= 1.0 + (self.unboost.0 - 1.0) * m;
                a *= 1.0 + (self.unboost.1 - 1.0) * m;
                travel(self.fleet_pos(p, FREEZE), target, m, p.bend * 0.6)
            };
            self.field.point(pos.0, pos.1, d, p.c, a);
        }
    }

    fn place_marks(&mut self, t: f32) {
        let layout = &self.layout;
        let l = self.look.clone();
        let cool = mix(l.cool.from, l.cool.to, 0.6);
        let warm = l.you;
        if t > TO_FLEET + 400.0 && t < FREEZE + 600.0 && self.bodies.len() <= 40 {
            let a = 0.1 * prog(t, TO_FLEET + 700.0, 800.0) * (1.0 - prog(t, FREEZE, 500.0));
            for b in 0..self.bodies.len() {
                if self.bodies[b].parent.is_none() {
                    let c = self.body_centre(b, t);
                    let dir = ((c.0 - layout.fleet.0), (c.1 - layout.fleet.1));
                    let len = (dir.0 * dir.0 + dir.1 * dir.1).sqrt().max(1.0);
                    let from = (layout.fleet.0 + dir.0 / len * layout.fleet_spoke_inset, layout.fleet.1 + dir.1 / len * layout.fleet_spoke_inset);
                    let to = (c.0 - dir.0 / len * self.bodies[b].r, c.1 - dir.1 / len * self.bodies[b].r);
                    self.field.line(from, to, layout.fleet_spoke_width, cool, a);
                }
            }
        }
        let core = prog(t, TO_FLEET + 600.0, 700.0) * (1.0 - prog(t, FREEZE, 700.0));
        if core > 0.0 {
            for b in 0..self.bodies.len() {
                let c = self.body_centre(b, t);
                let d = l.body * (self.bodies[b].r / layout.fleet_glow_radius).clamp(0.35, 1.3);
                self.field.point(c.0, c.1, d, cool, 0.55 * core);
                self.field.point(c.0, c.1, d * 4.0, cool, 0.18 * core);
            }
            self.field.point(layout.fleet.0, layout.fleet.1, l.hero, warm, 0.9 * core);
            self.field.point(layout.fleet.0, layout.fleet.1, l.hero * 4.0, warm, 0.3 * core);
        }
        let show = prog(t, 8_500.0, 600.0);
        if show > 0.0 {
            let (mc, ms) = self.mark_frame(t);
            let at = |p: (f32, f32)| (mc.0 + p.0 * ms, mc.1 + p.1 * ms);
            let k = ms / layout.mark_r;
            for &(a, b) in &self.mark.edges {
                let (pa, pb) = (at(self.mark.stars[a].p), at(self.mark.stars[b].p));
                self.field.line(pa, pb, layout.mark_line_width * k.max(0.7), self.tones.line, self.line_alpha * show);
            }
            let burst = smooth(prog(t, 8_850.0, 250.0)) * (1.0 - smooth(prog(t, 9_100.0, 900.0)));
            for (i, s) in self.mark.stars.iter().enumerate() {
                let p = at(s.p);
                let root = i == self.mark.root;
                let star = l.hero * (0.65 + 0.35 * s.weight) * if root { 1.25 } else { 1.0 };
                let d = (star + if root { (l.burst - l.hero) * burst } else { 0.0 }) * k.max(0.75);
                let c = if root { warm } else { self.tones.star };
                let tw = 0.92 + 0.08 * (t * 0.002 + i as f32).sin();
                self.field.point(p.0, p.1, d, c, show * tw * if root { 2.6 + 1.5 * burst } else { 2.0 });
                self.field.point(p.0, p.1, d * 3.2, c, show * tw * 0.32);
            }
        }
    }

    fn type_layer(&mut self, t: f32, pix: &mut Pixmap) {
        let layout = &self.layout;
        let l = &self.look;
        let f = &mut self.fonts;
        let wd = &self.words;
        let fade = l.fade_ms;
        let (ink, dim, warm) = (l.ink, l.dim, l.warm_ink);

        let ba = window(t, -fade - 1.0, BRAND_IN + 200.0, fade);
        f.draw(pix, &Style::new(300.0, layout.brand_size).track(l.track_brand), &l.brand, layout.center_x, layout.brand_y, Align::Center, col(ink, 0.86 * ba));
        let ca = 1.0 - prog(t, BRAND_IN - 150.0, fade);
        if ca > 0.0 {
            let cs = Style::new(l.w_title, layout.cmd_size).track(l.track_brand).literal();
            let w = f.width(&cs, &l.command);
            let pad = layout.cmd_size * 0.62;
            chip(pix, f.scale, layout.center_x - w / 2.0 - pad, layout.cmd_y - layout.cmd_size * 1.12, w + 2.0 * pad, layout.cmd_size * 1.6, col(warm, 0.5 * ca));
            f.draw(pix, &cs, &l.command, layout.center_x, layout.cmd_y, Align::Center, col(warm, ca));
        }

        if t < TO_FLEET + 300.0 {
            let out = 1.0 - prog(t, TO_FLEET - 100.0, fade);
            let hero = Style::new(l.w_number, self.sky_size).tabular();
            let cap = f.cap_height(self.sky_size);
            rise(f, pix, &hero, &wd.sky_num, layout.ring.0, layout.ring.1 + cap / 2.0 + layout.sky_num_offset, Align::Center, l.number_ink(wd.sky_key), out, 1.0);
            rise(f, pix, &Style::new(l.w_title, l.s_subtitle), &wd.sky_unit, layout.ring.0, layout.ring.1 + cap / 2.0 + layout.sky_unit_offset, Align::Center, dim, out, 1.0);
            let line = Style::new(l.w_title, l.s_subtitle);
            let size = f.fit(&line, &wd.sky_line, layout.title_width);
            rise(f, pix, &Style::new(l.w_title, size), &wd.sky_line, layout.center_x, layout.sky_line_y, Align::Center, ink, out, 1.0);
            let sub = Style::new(l.w_body, l.s_body);
            let size = f.fit(&sub, &wd.sky_sub, layout.body_width);
            rise(f, pix, &Style::new(l.w_body, size), &wd.sky_sub, layout.center_x, layout.sky_sub_y, Align::Center, dim, out, prog(t, 250.0, 450.0));
            if let Some(c) = &wd.coverage {
                rise(f, pix, &Style::new(l.w_label, l.s_label).track(l.track_label), c, layout.center_x, layout.sky_coverage_y, Align::Center, dim, out * 0.8, prog(t, 450.0, 450.0));
            }
        }

        if t > TO_FLEET + 500.0 && t < FREEZE + 400.0 {
            let out = 1.0 - prog(t, FREEZE - 150.0, fade);
            let p0 = prog(t, 4_850.0, 500.0);
            match &wd.fleet_num {
                Some(n) => {
                    rise(f, pix, &Style::new(l.w_number, self.fleet_size).tabular(), n, layout.center_x, layout.fleet_num_y, Align::Center, l.number_ink("peakParallel"), out, p0);
                }
                None => {
                    rise(f, pix, &Style::new(l.w_number, self.fleet_size), &wd.fleet_hero, layout.center_x, layout.fleet_num_y, Align::Center, ink, out, p0);
                }
            }
            rise(f, pix, &Style::new(l.w_title, l.s_subtitle), &wd.fleet_line, layout.center_x, layout.fleet_line_y, Align::Center, ink, out, prog(t, 5_050.0, 500.0));
            if !wd.fleet_when.is_empty() {
                rise(f, pix, &Style::new(l.w_body, l.s_body), &wd.fleet_when, layout.center_x, layout.fleet_when_y, Align::Center, dim, out, prog(t, 5_250.0, 500.0));
            }
            let ya = out * 0.8 * prog(t, 5_350.0, 400.0);
            f.draw(pix, &Style::new(l.w_label, l.s_label).track(l.track_label), "you", layout.fleet.0, layout.fleet.1 + layout.fleet_you_offset, Align::Center, col(warm, ya));
            if let Some(s) = &wd.fleet_sub {
                let st = Style::new(l.w_body, l.s_body);
                let size = f.fit(&st, s, layout.body_width);
                rise(f, pix, &Style::new(l.w_body, size), s, layout.center_x, layout.fleet_sub_y, Align::Center, dim, out, prog(t, 5_700.0, 500.0));
            }
        }

        if t > 9_000.0 {
            let move_e = ease_in_out(prog(t, END_MOVE, 700.0));
            let size = self.name_size + (l.s_title - self.name_size).min(0.0) * move_e;
            let y = layout.name_y + (layout.end_name_y - layout.name_y) * move_e;
            rise(f, pix, &Style::new(l.w_hero + 40.0 * move_e, size), &wd.name, layout.center_x, y, Align::Center, l.name_ink, 1.0, prog(t, 9_250.0, 600.0));
            if !wd.tag.is_empty() {
                let st = Style::new(l.w_body, l.s_body);
                let ts = f.fit(&st, &wd.tag, layout.title_width);
                let ty = layout.tag_y + (layout.end_tag_y - layout.tag_y) * move_e;
                rise(f, pix, &Style::new(l.w_body, ts), &wd.tag, layout.center_x, ty, Align::Center, dim, 1.0, prog(t, 9_600.0, 500.0));
            }
        }

        if t > BRAND_IN {
            let p = prog(t, BRAND_IN, 420.0);
            let bs = Style::new(300.0, layout.end_brand_size).track(l.track_brand);
            let bsize = f.fit(&bs, &wd.end_brand, layout.body_width);
            rise(f, pix, &Style::new(300.0, bsize).track(l.track_brand), &wd.end_brand, layout.center_x, layout.end_brand_y, Align::Center, ink, 1.0, p);
            let cs = Style::new(l.w_title, layout.end_cmd_size).track(l.track_brand).literal();
            let wcmd = f.width(&cs, &l.command);
            let pc = prog(t, BRAND_IN + 120.0, 420.0);
            let lift = (1.0 - ease_out(pc)) * layout.end_cmd_lift;
            chip(pix, f.scale, layout.center_x - wcmd / 2.0 - layout.end_chip_pad, layout.end_chip_y + lift, wcmd + 2.0 * layout.end_chip_pad, layout.end_chip_height, col(warm, 0.6 * ease_out(pc)));
            f.draw(pix, &cs, &l.command, layout.center_x, layout.end_cmd_y + lift, Align::Center, col(warm, ease_out(pc)));
        }
    }

    /// The headline sizes this recap gets, in stage units: (sky number, fleet number or phrase).
    pub fn headline_sizes(&self) -> (f32, f32) {
        (self.sky_size, self.fleet_size)
    }

    pub fn mark(&self) -> &Mark {
        &self.mark
    }
}

#[cfg(test)]
mod tests {
    use super::{started_line, Clip, Layout};
    use crate::look::Look;
    use crate::recap::Recap;
    use crate::shape::Shape;
    use crate::text::{Fonts, Style};

    /// Every beat's figure stays between the type above and below it, on both stages:
    /// - the sky's farthest point (an alone point at full reach) clears the brand and the sentence, and the largest sky
    ///   number is legible; on 4:5 three digits keep their gap at that size, 150, as the owner signed off;
    /// - the fleet's number clears the brand; its top-level sessions, on the ring or the spiral, clear the date line
    ///   and the subagent line, and so does the room the fleet is shrunk into (`fleet_room`);
    /// - the constellation clears the brand and its name, and on the end card the top and the name;
    /// - the lowest line of each beat clears the `npx wywa` chip, and both chips stay inside the frame.
    /// Stars are given a full `look.hero` of margin; type its cap height above the baseline and a quarter of its size
    /// below. A layout's widened sky and shrunk fleet are held to the same lines by the test after this one.
    #[test]
    fn every_figure_clears_the_type_above_and_below_it() {
        let look = Look::bundled();
        let mut f = Fonts::new(1.0);
        let below = |size: f32| 0.25 * size;
        for (name, l) in [("vertical", Layout::VERTICAL), ("feed", Layout::FEED)] {
            let stage_h = l.stage.1 as f32;
            let chip_top = l.cmd_y - 1.12 * l.cmd_size;

            assert!(l.ring.1 - l.sky_outer() > l.brand_y, "{name}: the sky reaches the brand");
            assert!(l.ring.1 + l.sky_outer() < l.sky_line_y - f.cap_height(look.s_subtitle), "{name}: the sky reaches its sentence");
            let sky_max = look.s_hero.min(l.sky_num_max);
            assert!(f.cap_height(sky_max) >= look.headline_min, "{name}: the largest sky size is under the headline minimum");
            if name == "feed" {
                let w1 = f.width(&Style::new(look.w_number, sky_max).tabular(), "888") / sky_max;
                assert!(l.sky_num_fit(w1, f.cap_height(sky_max) / sky_max) >= sky_max, "{name}: three digits lose their gap at {sky_max}");
            }

            let ring = l.fleet_ring_radius + l.fleet_body_radii[1];
            let spiral = l.fleet_spiral_radius + l.fleet_spiral_body_range.1;
            let single = l.fleet_single_offset + l.fleet_body_radii[0];
            let top = ring.max(spiral).max(single).max(if l.fleet_room.is_finite() { l.fleet_room } else { 0.0 });
            let bottom = ring.max(spiral).max(if l.fleet_room.is_finite() { l.fleet_room } else { 0.0 });
            assert!(ring.max(spiral).max(single) <= l.fleet_room, "{name}: the fleet is shrunk before it has moons");
            assert!(l.fleet.1 - top > l.fleet_when_y + below(look.s_body), "{name}: the fleet reaches its date line");
            assert!(l.fleet.1 + bottom < l.fleet_sub_y - f.cap_height(look.s_body), "{name}: the fleet reaches the subagent line");
            assert!(l.fleet_num_y - f.cap_height(look.s_hero) > l.brand_y + below(l.brand_size), "{name}: the fleet's number reaches the brand");

            let star = look.hero;
            assert!(l.mark_c.1 - l.mark_r - star > l.brand_y, "{name}: the constellation reaches the brand");
            assert!(l.mark_c.1 + l.mark_r + star < l.name_y - f.cap_height(l.name_size), "{name}: the constellation reaches its name");
            let end_r = l.mark_r * l.end_s;
            assert!(l.end_c.1 - end_r - star > l.brand_y, "{name}: the end card's mark reaches the brand, which is still fading");
            assert!(l.end_c.1 + end_r + star < l.end_name_y - f.cap_height(look.s_title), "{name}: the end card's mark reaches the name");

            let lowest = (l.sky_coverage_y + below(look.s_label)).max(l.fleet_sub_y + below(look.s_body)).max(l.tag_y + below(look.s_body));
            assert!(lowest < chip_top, "{name}: a beat's lowest line reaches the chip");
            assert!(l.cmd_y + 0.48 * l.cmd_size < stage_h - 48.0, "{name}: the chip is too near the bottom");
            assert!(l.end_chip_y + l.end_chip_height + l.end_cmd_lift < stage_h, "{name}: the end card's chip leaves the frame");
        }
    }

    /// The recaps that push the sky and the fleet hardest: the widest sky numbers (prompts-only-50k and -200k, which
    /// have no agent records, so the sky leads with prompts) and the deepest and largest fleets, whose moons can swing
    /// to any side. On each stage the sky's outer edge stays where the layout puts it, and every session and moon,
    /// wherever its orbit takes it, stays inside `fleet_room`.
    #[test]
    fn wide_numbers_and_deep_fleets_stay_inside_their_room() {
        let look = Look::bundled();
        let repo = std::path::PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("run through cargo test")).join("../fixtures/edge");
        for file in ["prompts-only-50k", "prompts-only-200k", "deep-chain", "interruptions-only", "fleet-200-peak", "fleet-500", "200k-prompts"] {
            let r = Recap::load(repo.join(format!("{file}.json")).to_str().unwrap()).unwrap();
            for shape in Shape::ALL {
                let base = Layout::for_shape(shape);
                let c = Clip::new(&r, &look, shape);
                let l = c.layout;
                assert!(l.sky_outer() <= base.sky_outer() + 1e-3, "{file} {}: the widened sky reaches past its edge", shape.name());
                let reach = Clip::fleet_reach(&c.bodies, l.fleet);
                assert!(reach <= l.fleet_room + 1e-3, "{file} {}: the fleet reaches {reach} past its room {}", shape.name(), l.fleet_room);
            }
        }
    }

    /// Sky numbers of three, four and seven characters ("188", "1,268", "200,000"), and every edge-case recap's, keep
    /// `sky_num_gap` at their corners inside the warm ring's busiest inner edge on both stages, at 96 px or more: a
    /// number that cannot keep it at the headline minimum widens the ring instead of shrinking further.
    #[test]
    fn sky_numbers_keep_their_gap_inside_the_warm_ring() {
        let look = Look::bundled();
        let fixtures = std::path::PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("run through cargo test")).join("../fixtures");
        let sample = Recap::load(fixtures.join("recap.sample.json").to_str().unwrap()).unwrap();
        let mut four = sample.clone();
        (four.agent_work.minutes_alone, four.agent_work.minutes) = (1_268 * 60, 1_400 * 60);
        let mut recaps = vec![("sample".to_string(), sample), ("four digits".to_string(), four)];
        for e in std::fs::read_dir(fixtures.join("edge")).unwrap() {
            let p = e.unwrap().path();
            recaps.push((p.file_stem().unwrap().to_string_lossy().into_owned(), Recap::load(p.to_str().unwrap()).unwrap()));
        }
        let mut lengths = std::collections::BTreeSet::new();
        for (name, r) in &recaps {
            for shape in Shape::ALL {
                let mut c = Clip::new(r, &look, shape);
                let l = c.layout;
                let half = c.fonts.width(&Style::new(look.w_number, c.sky_size).tabular(), &c.words.sky_num) / 2.0;
                let corner = l.sky_num_corner(half, c.fonts.cap_height(c.sky_size));
                assert!(corner + l.sky_num_gap <= l.warm_inner() + 1e-2, "{name} {}: {} is {corner} from the centre, inside {}", shape.name(), c.words.sky_num, l.warm_inner());
                assert!(c.fonts.cap_height(c.sky_size) >= look.headline_min - 1e-3, "{name} {}: the sky number is under 96 px", shape.name());
                let top = look.s_hero.min(l.sky_num_max);
                assert!(c.sky_size <= top, "{name} {}: {} is drawn at {}, over {top}", shape.name(), c.words.sky_num, c.sky_size);
                if name == "single-prompt" || (name == "sample" && shape == Shape::Feed) {
                    assert_eq!(c.sky_size, top, "{name} {}: {} is not drawn at the largest size", shape.name(), c.words.sky_num);
                }
                assert!(l.sky_outer() <= Layout::for_shape(shape).sky_outer() + 1e-3, "{name} {}: the sky reaches past its edge", shape.name());
                lengths.insert(c.words.sky_num.chars().count());
            }
        }
        assert!([1, 3, 5, 7].iter().all(|n| lengths.contains(n)), "{lengths:?}");
    }

    /// A sky number too wide to keep its gap at the headline minimum widens the rings, but never past the sky's outer
    /// edge: with a million or ten million prompts (no agent records, so no cool points) the rings stop there and the
    /// number keeps the minimum with less gap, and no ring nor the warm band reaches the sentence below. Prompts lead
    /// only when there is no agent work, so a recap with agent work and 200,000 prompts leads with its hours and keeps
    /// its full cool reach; two years of hours alone ("17,520") keeps some of it.
    #[test]
    fn the_rings_never_widen_past_the_skys_edge() {
        let look = Look::bundled();
        let f = Fonts::new(1.0);
        let fixtures = std::path::PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("run through cargo test")).join("../fixtures");
        let load = |file: &str| Recap::load(fixtures.join(file).to_str().unwrap()).unwrap();
        let mut million = load("edge/prompts-only-200k.json");
        million.totals.prompts = 1_000_000;
        let mut ten_million = million.clone();
        ten_million.totals.prompts = 10_000_000;
        let mut two_years = load("recap.sample.json");
        (two_years.agent_work.minutes_alone, two_years.agent_work.minutes) = (17_520 * 60, 17_520 * 60);
        for (name, r) in [("1,000,000 prompts", million), ("10,000,000 prompts", ten_million), ("200k-prompts", load("edge/200k-prompts.json")), ("17,520 hours", two_years)] {
            for shape in Shape::ALL {
                let base = Layout::for_shape(shape);
                let c = Clip::new(&r, &look, shape);
                let l = c.layout;
                let edge = base.sky_outer() + 1e-3;
                let warm_outer = l.r_warm + 0.5 * (l.warm_band.0 + l.warm_band.1);
                let shape = shape.name();
                assert!(l.r_cool <= edge && warm_outer <= edge && l.sky_outer() <= edge, "{name} {shape}: a ring passes the sky's edge");
                assert!(l.ring.1 + l.r_cool.max(l.sky_outer()) < l.sky_line_y - f.cap_height(look.s_subtitle), "{name} {shape}: the sky reaches its sentence");
                assert!(f.cap_height(c.sky_size) >= look.headline_min - 1e-3, "{name} {shape}: the sky number is under 96 px");
                match name {
                    "200k-prompts" => assert_eq!(l.cool_reach, base.cool_reach, "{name} {shape}"),
                    "17,520 hours" => assert!(l.cool_reach.1 >= 0.25 * base.cool_reach.1, "{name} {shape}: cool reach {:?} of {:?}", l.cool_reach, base.cool_reach),
                    _ => {}
                }
            }
        }
    }

    /// The year is drawn where it is said to be: on every card and the end card of both clips, the brand line's band
    /// changes when the recap's year does. A recap's year is part of its seed, so the points move too; the band holds
    /// none of them. The two years have the same digits, so the line is fitted to the same size and only the drawn
    /// year can tell them apart: drawing the phrase alone would leave the band the same.
    #[test]
    fn the_cards_and_the_end_card_draw_the_recaps_year() {
        let look = Look::bundled();
        let fixtures = std::path::PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("run through cargo test")).join("../fixtures");
        let this_year = Recap::load(fixtures.join("recap.sample.json").to_str().unwrap()).unwrap();
        let mut other_year = this_year.clone();
        other_year.period.to = "2062-11-23".into();
        let (a, b) = (crate::card::brand_and_period(&this_year, &look), crate::card::brand_and_period(&other_year, &look));
        let mut f = Fonts::new(1.0);
        let brand = Style::new(300.0, 100.0).track(look.track_brand);
        assert_eq!(f.width(&brand, &a), f.width(&brand, &b));
        let band = |pix: &tiny_skia::Pixmap, baseline: f32, size: f32, from_x: u32| -> Vec<u8> {
            let w = pix.width() as usize;
            let rows = (baseline - 1.1 * size) as usize..(baseline + 0.4 * size) as usize;
            rows.flat_map(|y| pix.data()[(y * w + from_x as usize) * 4..(y + 1) * w * 4].to_vec()).collect()
        };
        for (card, baseline, size, from_x) in [(crate::card::Shape::Story, 1_690.0, 92.0, 0), (crate::card::Shape::Feed, 1_190.0, 76.0, 0), (crate::card::Shape::Wide, 516.0, 60.0, 590)] {
            let (x, y) = (crate::card::render(&this_year, &look, card), crate::card::render(&other_year, &look, card));
            assert_ne!(band(&x, baseline, size, from_x), band(&y, baseline, size, from_x), "the {:?} card does not draw the year", card.size());
        }
        for shape in Shape::ALL {
            let (w, h) = shape.size();
            let l = Layout::for_shape(shape);
            let k = l.scale(w, h);
            let frame = |r: &Recap| {
                let mut pix = tiny_skia::Pixmap::new(w, h).unwrap();
                Clip::new(r, &look, shape).frame(13_000.0, &mut pix);
                pix
            };
            let (x, y) = (frame(&this_year), frame(&other_year));
            assert_ne!(band(&x, l.end_brand_y * k, l.end_brand_size * k, 0), band(&y, l.end_brand_y * k, l.end_brand_size * k, 0), "the {} clip's end card does not draw the year", shape.name());
        }
    }

    /// The line once said agent-started sessions plus subagents "of your sessions": more sessions than the person
    /// had (3,440 of 3,100 here), and a number the story never says.
    #[test]
    fn the_fleet_line_gives_the_subagent_count_the_moons_beat_gives() {
        let mut r = Recap::default();
        (r.totals.sessions, r.totals.agent_started_sessions, r.totals.subagent_sessions) = (3_100, 2_480, 960);
        assert_eq!(started_line(&r).as_deref(), Some("Your agents started 960 subagents in all."));
        r.totals.subagent_sessions = 1;
        assert_eq!(started_line(&r).as_deref(), Some("Your agents started 1 subagent in all."));
        r.totals.subagent_sessions = 0;
        assert_eq!(started_line(&r), None);
    }

    #[test]
    fn the_sky_uses_minutes_for_both_labels_under_an_hour() {
        let look = Look::bundled();
        let mut r = Recap::default();
        r.totals.prompts = 1;
        r.agent_work.minutes = 45;
        let clip = Clip::new(&r, &look, Shape::Feed);
        assert_eq!(clip.words.sky_num, "45");
        assert_eq!(clip.words.sky_unit, "minutes");
        assert_eq!(clip.words.sky_sub, "You sent 1 prompt. They worked 45 minutes in all.");
    }

    #[test]
    fn a_retained_prompt_only_session_does_not_imply_lost_records() {
        let look = Look::bundled();
        let mut r = Recap::default();
        r.period.from = "2026-10-22".into();
        r.period.to = r.period.from.clone();
        r.totals.prompts = 1;
        r.totals.sessions = 1;
        r.coverage.partial = true;
        for shape in Shape::ALL {
            let clip = Clip::new(&r, &look, shape);
            assert_eq!(clip.words.sky_sub, "No agent work was measured.");
            assert_eq!(clip.words.fleet_hero, "No measured agent work.");
        }
    }

    #[test]
    fn prompts_without_any_retained_session_still_report_missing_records() {
        let look = Look::bundled();
        let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/edge/prompts-only.json");
        let r = Recap::load(fixture.to_str().unwrap()).unwrap();
        for shape in Shape::ALL {
            let clip = Clip::new(&r, &look, shape);
            assert_eq!(clip.words.fleet_hero, "Their records are gone.");
            assert_eq!(clip.words.fleet_line, "Your prompts are on record.");
        }
    }

    #[test]
    fn a_one_day_recap_uses_period_neutral_copy_on_the_clip_and_cards() {
        let look = Look::bundled();
        let mut r = Recap::default();
        r.period.from = "2026-10-22".into();
        r.period.to = r.period.from.clone();
        r.totals.prompts = 1;
        let clip = Clip::new(&r, &look, Shape::Feed);
        assert_eq!(clip.words.fleet_line, "Your prompt is on record.");
        assert_eq!(clip.words.end_brand, "while you were away · 22 Oct 2026");
        assert_eq!(crate::card::brand_and_period(&r, &look), clip.words.end_brand);
    }

    #[test]
    fn poisoned_peak_time_and_invalid_calendar_dates_never_leak_into_clip() {
        let look = Look::bundled();
        let mut r = Recap::default();
        r.agent_work.minutes = 120;
        r.fleet.peak_parallel.sessions = 5;
        r.fleet.peak_parallel.at = "2026-10-08TCEDAR:15".into();
        r.coverage.partial = true;
        r.coverage.agent_work_from = "2026-02-31".into();
        let clip = Clip::new(&r, &look, Shape::Feed);
        assert_eq!(clip.words.fleet_when, "8 October");
        assert!(!clip.words.fleet_when.contains("CEDAR"));
        assert_eq!(clip.words.coverage, None);
        assert_eq!(crate::recap::day_month_time("2026-10-08TCEDAR:15"), "8 October");

        r.fleet.peak_parallel.at = "2026-02-31T14:20".into();
        assert_eq!(Clip::new(&r, &look, Shape::Feed).words.fleet_when, "");

        r.fleet.peak_parallel.at = "2026-10-08T15:15:99+99:99".into();
        assert_eq!(Clip::new(&r, &look, Shape::Feed).words.fleet_when, "8 October");

        r.fleet.peak_parallel.at = "2026-10-08T15:15:00+25:00".into();
        assert_eq!(Clip::new(&r, &look, Shape::Feed).words.fleet_when, "8 October");

        r.fleet.peak_parallel.at = "2024-02-29T23:59:59.250-05:00".into();
        assert_eq!(Clip::new(&r, &look, Shape::Feed).words.fleet_when, "29 February, at 23:59");

        r.fleet.peak_parallel.at = "2026-10-08T14:20:00Z".into();
        assert_eq!(Clip::new(&r, &look, Shape::Feed).words.fleet_when, "8 October, at 14:20");
    }

    #[test]
    fn oversized_fleet_peak_fits_inside_fleet_text_width() {
        let look = Look::bundled();
        let mut r = Recap::default();
        r.agent_work.minutes = 600;
        r.fleet.peak_parallel.sessions = 712_345_678_901_234;
        for shape in Shape::ALL {
            let mut clip = Clip::new(&r, &look, shape);
            let num = clip.words.fleet_num.clone().unwrap();
            let w = clip.fonts.width(&Style::new(look.w_number, clip.fleet_size).tabular(), &num);
            assert!(w <= clip.layout.fleet_text_width + 1.0, "{}: {num} width {w} > {}", shape.name(), clip.layout.fleet_text_width);
        }
    }
}
