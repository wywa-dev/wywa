//! Jost, the look's variable face, shaped with rustybuzz and filled with tiny-skia.
//! Sizes and positions are in stage units; `scale` maps them to pixels.

use rustybuzz::ttf_parser::{GlyphId, OutlineBuilder, Tag};
use rustybuzz::{Face, Feature, UnicodeBuffer, Variation};
use std::collections::HashMap;
use tiny_skia::{Color, FillRule, Paint, Path, PathBuilder, Pixmap, Transform};

static FONT: &[u8] = include_bytes!("../assets/fonts/Jost.ttf");

#[derive(Clone, Copy)]
pub enum Align {
    Left,
    Center,
    Right,
}

#[derive(Clone, Copy)]
pub struct Style {
    pub weight: f32,
    pub size: f32,
    pub tracking: f32,
    pub tabular: bool,
    /// Every character its own glyph: ligatures and contextual alternates off, for a command a person types.
    pub literal: bool,
}

impl Style {
    pub fn new(weight: f32, size: f32) -> Style {
        Style { weight, size, tracking: 0.0, tabular: false, literal: false }
    }
    pub fn track(mut self, em: f32) -> Style {
        self.tracking = em;
        self
    }
    pub fn tabular(mut self) -> Style {
        self.tabular = true;
        self
    }
    pub fn literal(mut self) -> Style {
        self.literal = true;
        self
    }
}

pub struct Fonts {
    faces: HashMap<u16, Face<'static>>,
    paths: HashMap<(u16, u16), Option<Path>>,
    upem: f32,
    cap: f32,
    pub scale: f32,
}

impl Fonts {
    pub fn new(scale: f32) -> Fonts {
        let f = Face::from_slice(FONT, 0).expect("bundled font parses");
        let upem = f.units_per_em() as f32;
        let cap = f.capital_height().unwrap_or(700) as f32;
        Fonts { faces: HashMap::new(), paths: HashMap::new(), upem, cap, scale }
    }

    fn face(&mut self, weight: f32) -> &Face<'static> {
        let key = weight.round().clamp(100.0, 900.0) as u16;
        self.faces.entry(key).or_insert_with(|| {
            let mut f = Face::from_slice(FONT, 0).expect("bundled font parses");
            f.set_variations(&[Variation { tag: Tag::from_bytes(b"wght"), value: key as f32 }]);
            f
        })
    }

    /// Height of a capital or a lining figure, in stage units.
    pub fn cap_height(&self, size: f32) -> f32 {
        self.cap / self.upem * size
    }

    fn shape(&mut self, st: &Style, text: &str) -> (Vec<(u16, f32)>, f32) {
        let upem = self.upem;
        let face = self.face(st.weight);
        let mut buf = UnicodeBuffer::new();
        buf.push_str(text);
        let mut feats: Vec<Feature> = if st.tabular { vec![Feature::new(Tag::from_bytes(b"tnum"), 1, ..)] } else { vec![] };
        if st.literal {
            feats.extend([b"liga", b"clig", b"calt", b"dlig"].map(|t| Feature::new(Tag::from_bytes(t), 0, ..)));
        }
        let out = rustybuzz::shape(face, &feats, buf);
        let track = st.tracking * upem;
        let mut glyphs = Vec::with_capacity(out.len());
        let mut pen = 0.0;
        for (i, (info, pos)) in out.glyph_infos().iter().zip(out.glyph_positions()).enumerate() {
            glyphs.push((info.glyph_id as u16, pen + pos.x_offset as f32));
            pen += pos.x_advance as f32;
            if i + 1 < out.len() {
                pen += track;
            }
        }
        (glyphs, pen)
    }

    #[cfg(test)]
    pub fn glyph_count(&mut self, st: &Style, text: &str) -> usize {
        self.shape(st, text).0.len()
    }

    pub fn width(&mut self, st: &Style, text: &str) -> f32 {
        self.shape(st, text).1 / self.upem * st.size
    }

    /// The size at which `text` is `width` wide, but never above `st.size`.
    pub fn fit(&mut self, st: &Style, text: &str, width: f32) -> f32 {
        let w = self.width(&Style { size: 1.0, ..*st }, text);
        (width / w.max(1e-3)).min(st.size)
    }

    pub fn wrap(&mut self, st: &Style, text: &str, max: f32) -> Vec<String> {
        let mut lines = Vec::new();
        let mut cur = String::new();
        for word in text.split_whitespace() {
            let cand = if cur.is_empty() { word.to_string() } else { format!("{cur} {word}") };
            if !cur.is_empty() && self.width(st, &cand) > max {
                lines.push(std::mem::take(&mut cur));
                cur = word.to_string();
            } else {
                cur = cand;
            }
        }
        if !cur.is_empty() {
            lines.push(cur);
        }
        lines
    }

    /// Wrap, then narrow the measure until the lines are as even as they can be, so no word is left alone (story type.ts `wrapBalanced`).
    pub fn wrap_balanced(&mut self, st: &Style, text: &str, max: f32) -> Vec<String> {
        let lines = self.wrap(st, text, max);
        let n = lines.len();
        if n < 2 {
            return lines;
        }
        let (mut lo, mut hi) = (max * 0.4, max);
        for _ in 0..14 {
            let mid = (lo + hi) / 2.0;
            if self.wrap(st, text, mid).len() > n {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        self.wrap(st, text, hi)
    }

    fn glyph_path(&mut self, weight: f32, gid: u16) -> Option<Path> {
        let key = (weight.round().clamp(100.0, 900.0) as u16, gid);
        if let Some(p) = self.paths.get(&key) {
            return p.clone();
        }
        let mut b = Outline(PathBuilder::new());
        let p = self.face(weight).outline_glyph(GlyphId(gid), &mut b).and_then(|_| b.0.finish());
        self.paths.insert(key, p.clone());
        p
    }

    /// Draws one line; returns its width in stage units.
    pub fn draw(&mut self, pix: &mut Pixmap, st: &Style, text: &str, x: f32, baseline: f32, align: Align, color: Color) -> f32 {
        if color.alpha() <= 0.0 || text.is_empty() {
            return 0.0;
        }
        let (glyphs, width) = self.shape(st, text);
        let k = st.size / self.upem;
        let w = width * k;
        let x0 = match align {
            Align::Left => x,
            Align::Center => x - w / 2.0,
            Align::Right => x - w,
        };
        let mut paint = Paint::default();
        paint.set_color(color);
        paint.anti_alias = true;
        let s = self.scale;
        for (gid, gx) in glyphs {
            if let Some(path) = self.glyph_path(st.weight, gid) {
                let t = Transform::from_row(k * s, 0.0, 0.0, -k * s, (x0 + gx * k) * s, baseline * s);
                pix.fill_path(&path, &paint, FillRule::Winding, t, None);
            }
        }
        w
    }
}

struct Outline(PathBuilder);

impl OutlineBuilder for Outline {
    fn move_to(&mut self, x: f32, y: f32) {
        self.0.move_to(x, y);
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.0.line_to(x, y);
    }
    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        self.0.quad_to(x1, y1, x, y);
    }
    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        self.0.cubic_to(x1, y1, x2, y2, x, y);
    }
    fn close(&mut self) {
        self.0.close();
    }
}
