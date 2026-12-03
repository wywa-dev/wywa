use crate::text::{Align, Fonts, Style};
use tiny_skia::{Color, Paint, PathBuilder, Pixmap, Rect, Stroke, Transform};

pub fn col(c: [u8; 3], a: f32) -> Color {
    Color::from_rgba8(c[0], c[1], c[2], (a.clamp(0.0, 1.0) * 255.0).round() as u8)
}

/// 0 before `start`, 1 after `start + dur`.
pub fn prog(t: f32, start: f32, dur: f32) -> f32 {
    ((t - start) / dur.max(1e-3)).clamp(0.0, 1.0)
}

/// In over `fade` from `a`, out over `fade` ending at `b`.
pub fn window(t: f32, a: f32, b: f32, fade: f32) -> f32 {
    prog(t, a, fade) * (1.0 - prog(t, b - fade, fade))
}

pub fn ease_out(t: f32) -> f32 {
    1.0 - (1.0 - t).powi(3)
}

pub fn ease_in_out(t: f32) -> f32 {
    if t < 0.5 {
        4.0 * t * t * t
    } else {
        1.0 - (-2.0 * t + 2.0).powi(3) / 2.0
    }
}

pub fn smooth(t: f32) -> f32 {
    let t = t.clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

pub fn lerp(a: (f32, f32), b: (f32, f32), t: f32) -> (f32, f32) {
    (a.0 + (b.0 - a.0) * t, a.1 + (b.1 - a.1) * t)
}

/// Moves along a gentle arc rather than a straight line.
pub fn travel(a: (f32, f32), b: (f32, f32), t: f32, bend: f32) -> (f32, f32) {
    let (x, y) = lerp(a, b, t);
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let k = (std::f32::consts::PI * t).sin() * bend;
    (x - dy * k, y + dx * k)
}

pub fn rect(pix: &mut Pixmap, scale: f32, x: f32, y: f32, w: f32, h: f32, c: Color) {
    if w <= 0.0 || h <= 0.0 || c.alpha() <= 0.0 {
        return;
    }
    if let Some(r) = Rect::from_xywh(x * scale, y * scale, (w * scale).max(1.0), (h * scale).max(1.0)) {
        let mut p = Paint::default();
        p.set_color(c);
        p.anti_alias = true;
        pix.fill_rect(r, &p, Transform::identity(), None);
    }
}

/// A rounded outline, for the command chip.
pub fn chip(pix: &mut Pixmap, scale: f32, x: f32, y: f32, w: f32, h: f32, c: Color) {
    if c.alpha() <= 0.0 {
        return;
    }
    let r = h / 2.0;
    let mut pb = PathBuilder::new();
    pb.move_to(x + r, y);
    pb.line_to(x + w - r, y);
    pb.quad_to(x + w, y, x + w, y + r);
    pb.quad_to(x + w, y + h, x + w - r, y + h);
    pb.line_to(x + r, y + h);
    pb.quad_to(x, y + h, x, y + r);
    pb.quad_to(x, y, x + r, y);
    pb.close();
    if let Some(path) = pb.finish() {
        let mut p = Paint::default();
        p.set_color(c);
        p.anti_alias = true;
        let stroke = Stroke { width: 2.0, ..Stroke::default() };
        pix.stroke_path(&path, &p, &stroke, Transform::from_scale(scale, scale), None);
    }
}

/// A line of text that rises into place as it fades in.
#[allow(clippy::too_many_arguments)]
pub fn rise(f: &mut Fonts, pix: &mut Pixmap, st: &Style, text: &str, x: f32, baseline: f32, align: Align, c: [u8; 3], alpha: f32, p: f32) -> f32 {
    let e = ease_out(p);
    f.draw(pix, st, text, x, baseline + (1.0 - e) * st.size * 0.3, align, col(c, alpha * e))
}
