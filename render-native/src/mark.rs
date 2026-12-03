//! The constellation: a mark drawn from the person's own fleet. This is the
//! story's `story/src/mark.ts`, step for step, and gives the same stars and
//! lines for the same recap; the test below and the story's hold both to
//! `tests/marks/golden.json`.
//!
//! Stars are up to 14 of the peak day's sessions: the deepest chain of sessions
//! starting sessions, then the sessions working at the peak, the ones with the
//! most descendants and the longest runs, each with its parent. A session
//! started by another sits off its parent; the rest stand round a ring by start
//! order and time of day, further out the longer they ran. Lines are the parent
//! links, then a minimum spanning tree, then two short loops. With fewer than 6
//! sessions the stars are the busiest days, and with fewer than 3 busy days the
//! busiest hours of the week. A hash of the fleet and the year turns the mark and
//! nudges every star, so different recaps never share one.
//!
//! Only integer arithmetic and IEEE +, -, *, / and sqrt are used, with
//! trigonometry done by polynomial, so this and JavaScript agree to the bit; the
//! result is rounded to a grid of `GRID` units per unit.

use crate::recap::Recap;

pub const GRID: i64 = 10_000;
const MAX_STARS: usize = 14;
const MIN_SESSIONS: usize = 6;
const MAX_SESSIONS: usize = 500;
const CAP: f64 = 1e12;
const SEP: i64 = 1000;
const DIRS: [(i64, i64); 8] = [(1, 0), (1, 1), (0, 1), (-1, 1), (-1, 0), (-1, -1), (0, -1), (1, -1)];
const TAU: f64 = 6.283185307179586;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum From {
    Fleet,
    Days,
    Week,
}

impl From {
    pub fn name(self) -> &'static str {
        match self {
            From::Fleet => "fleet",
            From::Days => "days",
            From::Week => "week",
        }
    }
}

pub struct Star {
    /// In the unit box, x right and y down, the larger side spanning -1 to 1.
    pub p: (f32, f32),
    /// 0 to 1: the session's length, or the day's or hour's volume.
    pub weight: f32,
    /// Index in `fleet.peakDay.sessions`, when built from sessions.
    pub session: Option<usize>,
    grid: (i64, i64, i64),
}

pub struct Mark {
    pub stars: Vec<Star>,
    /// (lower, higher) star indices, in drawing order.
    pub edges: Vec<(usize, usize)>,
    /// The person's own star: their earliest session, or the busiest day or hour.
    pub root: usize,
    pub from: From,
}

fn count(v: f64) -> i64 {
    if v.is_finite() && v > 0.0 {
        v.floor().min(CAP) as i64
    } else {
        0
    }
}

fn count_u(v: u64) -> i64 {
    v.min(CAP as u64) as i64
}

fn sin_t(turns: f64) -> f64 {
    let mut t = turns - turns.floor();
    if t > 0.5 {
        t -= 1.0;
    }
    if t > 0.25 {
        t = 0.5 - t;
    } else if t < -0.25 {
        t = -0.5 - t;
    }
    let x = t * TAU;
    let x2 = x * x;
    x * (1.0
        + x2 * (-1.0 / 6.0
            + x2 * (1.0 / 120.0
                + x2 * (-1.0 / 5040.0
                    + x2 * (1.0 / 362880.0 + x2 * (-1.0 / 39916800.0 + x2 * (1.0 / 6227020800.0 + x2 * (-1.0 / 1307674368000.0))))))))
}

fn cos_t(turns: f64) -> f64 {
    sin_t(turns + 0.25)
}

fn fnv(s: &str) -> u32 {
    let mut h: u32 = 0x811c9dc5;
    for b in s.bytes() {
        h = (h ^ b as u32).wrapping_mul(0x01000193);
    }
    h
}

fn unit(h: u32, k: usize) -> f64 {
    let mut x = h ^ (k as u32).wrapping_mul(0x9e3779b1);
    x = (x ^ (x >> 16)).wrapping_mul(0x85ebca6b);
    x = (x ^ (x >> 13)).wrapping_mul(0xc2b2ae35);
    x ^= x >> 16;
    (x >> 8) as f64 / 16777216.0
}

fn civil(y: i64, m: i64, d: i64) -> i64 {
    let yy = if m <= 2 { y - 1 } else { y };
    let era = yy.div_euclid(400);
    let yoe = yy - era * 400;
    let doy = (153 * ((m + 9) % 12) + 2) / 5 + d - 1;
    era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468
}

fn digits(b: &[u8]) -> Option<i64> {
    b.iter().try_fold(0i64, |acc, &c| c.is_ascii_digit().then(|| acc * 10 + (c - b'0') as i64))
}

fn day_of(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let (y, m, d) = (digits(&b[0..4])?, digits(&b[5..7])?, digits(&b[8..10])?);
    ((1..=12).contains(&m) && (1..=31).contains(&d)).then(|| civil(y, m, d))
}

fn minute_of(s: &str, base: i64) -> Option<i64> {
    let day = day_of(s)?;
    let b = s.as_bytes();
    if b.len() < 16 || b[10] != b'T' || b[13] != b':' {
        return None;
    }
    Some((day - base) * 1440 + digits(&b[11..13])? * 60 + digits(&b[14..16])?)
}

struct Session {
    s: i64,
    e: i64,
    parent: i64,
    depth: i64,
    agent: bool,
    sub: bool,
    person: bool,
}

fn sessions_of(r: &Recap, base: i64) -> Vec<Session> {
    let raw = &r.fleet.peak_day.sessions[..r.fleet.peak_day.sessions.len().min(MAX_SESSIONS)];
    let n = raw.len() as i64;
    let mut list: Vec<Session> = raw
        .iter()
        .enumerate()
        .map(|(k, x)| {
            let s = minute_of(&x.start, base).unwrap_or(0);
            let mut e = minute_of(&x.end, base).unwrap_or(s + 1);
            if e <= s {
                e = s + 1;
            }
            let parent = x.parent.filter(|&p| p >= 0 && p < n && p != k as i64).unwrap_or(-1);
            Session { s, e, parent, depth: 1, agent: x.started_by == "agent" || x.kind == "subagent", sub: x.kind == "subagent", person: x.started_by == "person" }
        })
        .collect();
    let cyclic: Vec<bool> = list
        .iter()
        .map(|x| {
            let mut p = x.parent;
            let mut g = 0;
            while p >= 0 && g <= n {
                p = list[p as usize].parent;
                g += 1;
            }
            p >= 0
        })
        .collect();
    for (k, x) in list.iter_mut().enumerate() {
        if cyclic[k] {
            x.parent = -1;
        }
    }
    for k in 0..list.len() {
        let mut p = list[k].parent;
        while p >= 0 {
            list[k].depth += 1;
            p = list[p as usize].parent;
        }
    }
    list
}

fn peak_set(r: &Recap, list: &[Session], base: i64) -> Vec<bool> {
    let mut peak = vec![false; list.len()];
    match &r.fleet.peak_parallel.session_ids {
        Some(ids) => {
            for v in ids.iter().filter_map(|v| v.as_f64()) {
                if v.fract() == 0.0 && v >= 0.0 && v < list.len() as f64 {
                    peak[v as usize] = true;
                }
            }
        }
        None => {
            if let Some(at) = minute_of(&r.fleet.peak_parallel.at, base) {
                for (k, x) in list.iter().enumerate() {
                    if x.s <= at && at < x.e {
                        peak[k] = true;
                    }
                }
            }
        }
    }
    peak
}

struct Raw {
    from: From,
    pts: Vec<(f64, f64)>,
    weight: Vec<f64>,
    body: Vec<i64>,
    links: Vec<(usize, usize)>,
    root: usize,
}

struct Fleet<'a> {
    s: &'a [Session],
    v_of: Vec<i64>,
    rank: Vec<usize>,
    roots: usize,
    max_dur: i64,
    h: u32,
    pos: Vec<Option<(f64, f64)>>,
}

impl Fleet<'_> {
    fn in_mark(&self, k: usize) -> bool {
        let p = self.s[k].parent;
        p >= 0 && self.v_of[p as usize] >= 0
    }

    fn place(&mut self, k: usize) -> (f64, f64) {
        if let Some(p) = self.pos[k] {
            return p;
        }
        let all = self.s;
        let x = &all[k];
        let dur = (x.e - x.s) as f64 / self.max_dur as f64;
        let p = if self.in_mark(k) {
            let parent = x.parent as usize;
            let (px, py) = self.place(parent);
            let a = (x.s - all[parent].s) as f64 / 240.0 + unit(self.h, k) * 0.22;
            let dist = 0.3 + 0.05 * x.depth.min(4) as f64 + 0.1 * dur;
            (px + cos_t(a) * dist, py + sin_t(a) * dist)
        } else {
            let day = x.s.rem_euclid(1440) as f64 / 1440.0;
            let a = (self.rank[k] as f64 + 0.5) / self.roots as f64 * 0.8 + day * 0.35 - 0.25;
            let rad = 0.3 + 0.7 * dur.sqrt();
            (cos_t(a) * rad, sin_t(a) * rad)
        };
        self.pos[k] = Some(p);
        p
    }
}

fn from_fleet(s: &[Session], peak: &[bool], h: u32) -> Raw {
    let n = s.len();
    let mut kids = vec![0i64; n];
    for x in s {
        let mut p = x.parent;
        while p >= 0 {
            kids[p as usize] += 1;
            p = s[p as usize].parent;
        }
    }
    let mut leaf: Option<usize> = None;
    for (k, x) in s.iter().enumerate() {
        if x.parent >= 0 && leaf.map(|l| x.depth > s[l].depth).unwrap_or(true) {
            leaf = Some(k);
        }
    }
    let mut chain = vec![0i64; n];
    if let Some(l) = leaf {
        let mut k = l as i64;
        while k >= 0 {
            chain[k as usize] = 1;
            k = s[k as usize].parent;
        }
    }
    let max_dur = s.iter().map(|x| x.e - x.s).max().unwrap_or(1).max(1);
    let score: Vec<i64> = s
        .iter()
        .enumerate()
        .map(|(k, x)| chain[k] * 3000 + peak[k] as i64 * 600 + kids[k] * 120 + (x.e - x.s) + if x.parent < 0 { 60 } else { 0 })
        .collect();
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|&a, &b| score[b].cmp(&score[a]).then(a.cmp(&b)));
    let mut chosen = vec![false; n];
    let mut size = 0;
    for k in order {
        if size >= MAX_STARS {
            break;
        }
        if !chosen[k] {
            chosen[k] = true;
            size += 1;
        }
        let p = s[k].parent;
        if p >= 0 && !chosen[p as usize] && size < MAX_STARS {
            chosen[p as usize] = true;
            size += 1;
        }
    }
    let body: Vec<usize> = (0..n).filter(|&k| chosen[k]).collect();
    let mut v_of = vec![-1i64; n];
    for (v, &k) in body.iter().enumerate() {
        v_of[k] = v as i64;
    }
    let mut f = Fleet { s, v_of, rank: vec![0; n], roots: 0, max_dur, h, pos: vec![None; n] };
    let mut roots: Vec<usize> = body.iter().copied().filter(|&k| !f.in_mark(k)).collect();
    roots.sort_by(|&a, &b| s[a].s.cmp(&s[b].s).then(a.cmp(&b)));
    for (r, &k) in roots.iter().enumerate() {
        f.rank[k] = r;
    }
    f.roots = roots.len();
    let pts: Vec<(f64, f64)> = body.iter().map(|&k| f.place(k)).collect();
    let links: Vec<(usize, usize)> = body.iter().enumerate().filter(|&(_, &k)| f.in_mark(k)).map(|(v, &k)| (f.v_of[s[k].parent as usize] as usize, v)).collect();
    let first = |list: &[usize]| list.iter().copied().fold(None, |a: Option<usize>, k| if a.map(|a| s[k].s < s[a].s).unwrap_or(true) { Some(k) } else { a });
    let people: Vec<usize> = body.iter().copied().filter(|&k| s[k].person && !s[k].sub).collect();
    let root_session = if people.is_empty() { first(&roots) } else { first(&people) };
    Raw {
        from: From::Fleet,
        weight: body.iter().map(|&k| ((s[k].e - s[k].s) as f64 / max_dur as f64).sqrt()).collect(),
        body: body.iter().map(|&k| k as i64).collect(),
        root: root_session.map(|k| f.v_of[k] as usize).unwrap_or(0),
        pts,
        links,
    }
}

fn from_days(day_w: &[i64], r: &Recap, h: u32) -> Raw {
    let mut top: Vec<(usize, i64)> = day_w.iter().copied().enumerate().filter(|&(_, w)| w > 0).collect();
    top.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    top.truncate(9);
    if top.len() >= 3 {
        let nd = day_w.len() as f64;
        let w0 = top[0].1 as f64;
        return Raw {
            from: From::Days,
            pts: top
                .iter()
                .map(|&(k, w)| {
                    let a = (k as f64 + 0.5) / nd - 0.25;
                    let rad = 0.35 + 0.65 * (w as f64 / w0).sqrt();
                    (cos_t(a) * rad, sin_t(a) * rad)
                })
                .collect(),
            weight: top.iter().map(|&(_, w)| (w as f64 / w0).sqrt()).collect(),
            body: vec![-1; top.len()],
            links: Vec::new(),
            root: 0,
        };
    }
    let grid = &r.rhythm.prompts_by_weekday_hour;
    let mut cells: Vec<(usize, usize, i64)> = Vec::new();
    for (w, row) in grid.iter().enumerate().take(7) {
        for (hr, &v) in row.iter().enumerate().take(24) {
            if count(v) > 0 {
                cells.push((w, hr, count(v)));
            }
        }
    }
    cells.sort_by(|a, b| b.2.cmp(&a.2).then(a.0.cmp(&b.0)).then(a.1.cmp(&b.1)));
    cells.truncate(6);
    let mut pts: Vec<(f64, f64)> = cells
        .iter()
        .map(|&(w, hr, _)| {
            let a = hr as f64 / 24.0 - 0.25;
            let rad = 0.35 + (w as f64 / 6.0) * 0.65;
            (cos_t(a) * rad, sin_t(a) * rad)
        })
        .collect();
    let mut weight: Vec<f64> = cells.iter().map(|c| (c.2 as f64 / cells[0].2 as f64).sqrt()).collect();
    for k in pts.len()..3 {
        let a = unit(h, k + 11);
        pts.push((cos_t(a) * (0.4 + 0.6 * unit(h, k + 31)), sin_t(a) * (0.4 + 0.6 * unit(h, k + 41))));
        weight.push(0.3);
    }
    Raw { from: From::Week, body: vec![-1; pts.len()], pts, weight, links: Vec::new(), root: 0 }
}

fn grid_round(v: f64) -> i64 {
    (v * GRID as f64 + 0.5).floor() as i64
}

impl Mark {
    pub fn build(r: &Recap) -> Mark {
        let base = day_of(&r.fleet.peak_day.date).or_else(|| day_of(&r.period.to)).unwrap_or(0);
        let list = sessions_of(r, base);
        let (pbd, awd) = (&r.rhythm.prompts_by_day, &r.agent_work.by_day);
        let day_w: Vec<i64> = (0..pbd.len().max(awd.len()))
            .map(|k| awd.get(k).map(|d| count_u(d.minutes)).unwrap_or(0) + pbd.get(k).map(|d| count_u(d.prompts)).unwrap_or(0) * 5)
            .collect();
        let at = minute_of(&r.fleet.peak_parallel.at, base);
        let mut parts: Vec<String> = vec![
            base.to_string(),
            count_u(r.fleet.peak_parallel.sessions).to_string(),
            at.unwrap_or(-1).to_string(),
            count_u(r.totals.prompts).to_string(),
            count_u(r.totals.sessions).to_string(),
            count_u(r.agent_work.minutes).to_string(),
            count_u(r.agent_work.minutes_alone).to_string(),
        ];
        parts.extend(list.iter().map(|x| format!("{},{},{},{}{}{}", x.s, x.e, x.parent, x.agent as u8, x.sub as u8, x.person as u8)));
        parts.push(day_w.iter().map(|w| w.to_string()).collect::<Vec<_>>().join(","));
        let h = fnv(&parts.join(";"));
        let raw = if list.len() >= MIN_SESSIONS { from_fleet(&list, &peak_set(r, &list, base), h) } else { from_days(&day_w, r, h) };

        let (c, s) = (cos_t(unit(h, 1)), sin_t(unit(h, 1)));
        let mut q: Vec<(i64, i64)> = Vec::with_capacity(raw.pts.len());
        for (v, &(x, y)) in raw.pts.iter().enumerate() {
            let jx = (unit(h, 2 * v + 3) - 0.5) * 0.12;
            let jy = (unit(h, 2 * v + 4) - 0.5) * 0.12;
            let (mut qx, mut qy) = (grid_round(x * c - y * s + jx), grid_round(x * s + y * c + jy));
            let mut t = 0;
            while t < 64 && q.iter().any(|&(ux, uy)| (ux - qx) * (ux - qx) + (uy - qy) * (uy - qy) < SEP * SEP) {
                let (dx, dy) = DIRS[(v + t) % 8];
                qx += dx * SEP;
                qy += dy * SEP;
                t += 1;
            }
            q.push((qx, qy));
        }
        let (x0, x1) = (q.iter().map(|p| p.0).min().unwrap_or(0), q.iter().map(|p| p.0).max().unwrap_or(0));
        let (y0, y1) = (q.iter().map(|p| p.1).min().unwrap_or(0), q.iter().map(|p| p.1).max().unwrap_or(0));
        let span = (x1 - x0).max(y1 - y0).max(1) as f64;
        let fit = |v: i64, lo: i64, hi: i64| (((2 * v - lo - hi) * GRID) as f64 / span + 0.5).floor() as i64;
        let grid: Vec<(i64, i64)> = q.iter().map(|&(x, y)| (fit(x, x0, x1), fit(y, y0, y1))).collect();

        let nv = grid.len();
        let mut group: Vec<usize> = (0..nv).collect();
        fn find(g: &mut [usize], k: usize) -> usize {
            if g[k] != k {
                g[k] = find(g, g[k]);
            }
            g[k]
        }
        let mut edges: Vec<(usize, usize)> = Vec::new();
        let mut have = std::collections::HashSet::new();
        let mut add = |a: usize, b: usize, group: &mut Vec<usize>| {
            let (lo, hi) = (a.min(b), a.max(b));
            edges.push((lo, hi));
            have.insert(lo * nv + hi);
            let (ra, rb) = (find(group, lo), find(group, hi));
            group[ra] = rb;
        };
        for &(a, b) in &raw.links {
            add(a, b, &mut group);
        }
        let d2 = |a: usize, b: usize| {
            let (dx, dy) = (grid[a].0 - grid[b].0, grid[a].1 - grid[b].1);
            dx * dx + dy * dy
        };
        let mut pairs: Vec<(i64, usize, usize)> = Vec::new();
        for a in 0..nv {
            for b in a + 1..nv {
                pairs.push((d2(a, b), a, b));
            }
        }
        pairs.sort();
        for &(_, a, b) in &pairs {
            if find(&mut group, a) != find(&mut group, b) {
                add(a, b, &mut group);
            }
        }
        drop(add);
        if nv >= 5 {
            let mut loops = 0;
            for &(_, a, b) in &pairs {
                if loops >= 2 {
                    break;
                }
                if have.contains(&(a * nv + b)) {
                    continue;
                }
                have.insert(a * nv + b);
                edges.push((a, b));
                loops += 1;
            }
        }
        let stars = grid
            .iter()
            .enumerate()
            .map(|(v, &(x, y))| {
                let w = grid_round(raw.weight[v]);
                Star {
                    p: (x as f32 / GRID as f32, y as f32 / GRID as f32),
                    weight: w as f32 / GRID as f32,
                    session: (raw.body[v] >= 0).then_some(raw.body[v] as usize),
                    grid: (x, y, w),
                }
            })
            .collect();
        Mark { stars, edges, root: raw.root, from: raw.from }
    }

    pub fn edge_length(&self) -> f32 {
        self.edges
            .iter()
            .map(|&(a, b)| {
                let (p, q) = (self.stars[a].p, self.stars[b].p);
                ((p.0 - q.0).powi(2) + (p.1 - q.1).powi(2)).sqrt()
            })
            .sum()
    }

    /// The point a fraction `s` of the way along all the lines, in the unit box.
    pub fn along(&self, s: f32) -> (f32, f32) {
        let total = self.edge_length();
        if self.edges.is_empty() || total <= 0.0 {
            return self.stars.first().map(|s| s.p).unwrap_or((0.0, 0.0));
        }
        let mut d = s.clamp(0.0, 1.0) * total;
        for &(a, b) in &self.edges {
            let (p, q) = (self.stars[a].p, self.stars[b].p);
            let l = ((p.0 - q.0).powi(2) + (p.1 - q.1).powi(2)).sqrt();
            if d <= l {
                let k = d / l.max(1e-6);
                return (p.0 + (q.0 - p.0) * k, p.1 + (q.1 - p.1) * k);
            }
            d -= l;
        }
        let (_, b) = *self.edges.last().unwrap();
        self.stars[b].p
    }

    /// The star of a session, when it is one.
    pub fn star_of_session(&self, session: usize) -> Option<usize> {
        self.stars.iter().position(|s| s.session == Some(session))
    }

    /// The grid positions and the lines, for comparing marks.
    pub fn signature(&self) -> String {
        let mut s = String::new();
        for st in &self.stars {
            s.push_str(&format!("{},{};", st.grid.0, st.grid.1));
        }
        for e in &self.edges {
            s.push_str(&format!("{}-{};", e.0, e.1));
        }
        s
    }

    /// One line of the golden file; the story's `markJson` writes the same bytes.
    pub fn to_json(&self, name: &str) -> String {
        let stars: Vec<String> = self.stars.iter().map(|s| format!("[{},{},{},{}]", s.grid.0, s.grid.1, s.grid.2, s.session.map(|k| k as i64).unwrap_or(-1))).collect();
        let edges: Vec<String> = self.edges.iter().map(|e| format!("[{},{}]", e.0, e.1)).collect();
        format!(
            "{{\"name\":{},\"from\":\"{}\",\"root\":{},\"stars\":[{}],\"edges\":[{}]}}",
            serde_json::to_string(name).unwrap(),
            self.from.name(),
            self.root,
            stars.join(","),
            edges.join(",")
        )
    }
}

#[cfg(test)]
mod tests {
    use super::Mark;
    use crate::recap::Recap;
    use std::path::{Path, PathBuf};

    /// Read at run time: env!() would keep the checkout that compiled the test, and cargo
    /// reuses a test binary from another checkout that shares the target folder.
    fn repo() -> PathBuf {
        PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("run through cargo test")).join("..")
    }

    fn golden_set() -> Vec<PathBuf> {
        let dir = |d: &str| {
            let mut v: Vec<PathBuf> = std::fs::read_dir(repo().join(d)).unwrap().map(|e| e.unwrap().path()).filter(|p| p.extension().is_some_and(|x| x == "json")).collect();
            v.sort_by_key(|p| p.file_name().unwrap().to_string_lossy().to_string());
            v
        };
        let mut all = vec![repo().join("fixtures/recap.sample.json")];
        all.extend(dir("fixtures/edge"));
        all.extend(dir("render-native/tests/marks/recaps"));
        all
    }

    fn marks(files: &[PathBuf]) -> Vec<(String, String)> {
        files
            .iter()
            .map(|p| {
                let name = p.file_stem().unwrap().to_string_lossy().to_string();
                let json = Mark::build(&Recap::load(p.to_str().unwrap()).unwrap()).to_json(&name);
                (name, json)
            })
            .collect()
    }

    fn shape(json: &str) -> String {
        json.split_once(",\"stars\":").map(|(_, s)| s.to_string()).unwrap_or_default()
    }

    #[test]
    fn draws_every_golden_mark_byte_for_byte() {
        let all = marks(&golden_set());
        let text = format!("[\n{}\n]\n", all.iter().map(|(_, j)| j.as_str()).collect::<Vec<_>>().join(",\n"));
        if let Some(home) = std::env::var_os("HOME") {
            let out = Path::new(&home).join(".cache/agent-wrapped/marks");
            std::fs::create_dir_all(&out).unwrap();
            std::fs::write(out.join("render-native.json"), &text).unwrap();
        }
        let want = std::fs::read_to_string(repo().join("render-native/tests/marks/golden.json")).unwrap();
        let wanted: Vec<&str> = want.lines().collect();
        let differ: Vec<&str> = all.iter().filter(|(_, j)| !wanted.iter().any(|w| w.trim_end_matches(',') == j)).map(|(n, _)| n.as_str()).collect();
        assert!(differ.is_empty(), "marks that differ from the golden file: {differ:?}");
        assert_eq!(text, want);
    }

    #[test]
    fn no_two_fixtures_share_a_mark() {
        let fixtures: Vec<PathBuf> = golden_set().into_iter().filter(|p| p.to_string_lossy().contains("/fixtures/")).collect();
        let mut seen = std::collections::HashMap::new();
        for (name, json) in marks(&fixtures) {
            if let Some(other) = seen.insert(shape(&json), name.clone()) {
                panic!("{other} and {name} share a mark");
            }
        }
    }

    #[test]
    fn session_ids_that_list_the_peak_match_the_peak_time_and_others_change_the_mark() {
        let dir = repo().join("render-native/tests/marks/recaps");
        let get = |n: &str| shape(&marks(&[dir.join(format!("{n}.json"))])[0].1);
        assert_eq!(get("ids-match"), get("ids-absent"));
        assert_ne!(get("ids-differ"), get("ids-absent"));
        assert_ne!(get("ids-invalid"), get("ids-absent"));
    }
}
