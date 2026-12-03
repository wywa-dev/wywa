//! Additive coloured points of light, bloom and tone curve, on the CPU, after
//! `look/constellation.json`: `glow`, `bloom` and `bloom.vignette`.
//!
//! The glow's sharp core is integrated over each pixel's area (a separable
//! Gaussian through erf), so a point carries the same light wherever it sits
//! between pixel centres: the story's average look, without its shimmer. The
//! halo is wide enough to sample at pixel centres.
//!
//! Coordinates and diameters are in stage units; `scale` maps them to pixels.

use crate::look::{Look, Rgb};

const TONE_PER_UNIT: f32 = 1024.0;
const TONE_LEN: usize = 8192;
const MIN_PX: f32 = 1.2;

struct Level {
    w: usize,
    h: usize,
    k: usize,
    weight: f32,
    kernel: Vec<f32>,
    buf: [Vec<f32>; 3],
    tmp: Vec<f32>,
}

/// The levels summed at the finest level's size, and which of its texels are dark.
struct Glow {
    w: usize,
    h: usize,
    k: usize,
    buf: [Vec<f32>; 3],
    lit: Vec<bool>,
    seen: Vec<bool>,
    xs: Vec<(usize, usize, f32)>,
    bx: Vec<usize>,
    row: [Vec<f32>; 3],
}

pub struct Field {
    pub w: usize,
    pub h: usize,
    pub scale: f32,
    light: [Vec<f32>; 3],
    pyramid: Vec<(usize, usize, [Vec<f32>; 3])>,
    levels: Vec<Level>,
    glow: Glow,
    vb: Vec<f32>,
    dith: Vec<f32>,
    bg_rgba: Vec<u8>,
    bg: Rgb,
    halo_lut: Vec<f32>,
    tone: Vec<f32>,
    tone_exposure: f32,
    pub exposure: f32,
    pub strength: f32,
    pub gain: f32,
}

/// The story's 9-tap Gaussian sampled between texels (as a GPU's linear filter does), as integer taps.
fn kernel(radius: f32) -> Vec<f32> {
    const O: [f32; 2] = [1.384_615_4, 3.230_769_2];
    const K: [f32; 3] = [0.227_027_03, 0.316_216_22, 0.070_270_27];
    let half = (O[1] * radius).floor() as usize + 1;
    let mut k = vec![0f32; 2 * half + 1];
    k[half] += K[0];
    for (o, w) in O.iter().zip(&K[1..]) {
        let d = o * radius;
        let (i, f) = (d.floor() as usize, d - d.floor());
        for side in [-1isize, 1] {
            k[(half as isize + side * i as isize) as usize] += w * (1.0 - f);
            k[(half as isize + side * (i as isize + 1)) as usize] += w * f;
        }
    }
    k
}

fn smoothstep(a: f32, b: f32, x: f32) -> f32 {
    let t = ((x - a) / (b - a)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

fn fract(x: f32) -> f32 {
    x - x.floor()
}

/// The story's dither hash, on pixel centres.
fn hash(x: f32, y: f32) -> f32 {
    let (mut px, mut py) = (fract(x * 443.897), fract(y * 441.423));
    let d = px * (py + 19.19) + py * (px + 19.19);
    px += d;
    py += d;
    fract((px + py) * px)
}

/// Abramowitz and Stegun 7.1.26.
fn erf(x: f32) -> f32 {
    let s = x.signum();
    let x = x.abs();
    let t = 1.0 / (1.0 + 0.327_591_1 * x);
    let y = 1.0 - (((((1.061_405_4 * t - 1.453_152_1) * t) + 1.421_413_8) * t - 0.284_496_74) * t + 0.254_829_6) * t * (-x * x).exp();
    s * y
}

impl Field {
    pub fn with_scale(w: usize, h: usize, scale: f32, look: &Look) -> Field {
        let n = w * h;
        let mut pyramid = Vec::new();
        let max_k = look.levels.iter().map(|l| l.downscale).max().unwrap_or(1);
        let (mut pw, mut ph, mut k) = (w, h, 1);
        while k < max_k {
            pw = pw.div_ceil(2);
            ph = ph.div_ceil(2);
            k *= 2;
            pyramid.push((pw, ph, [vec![0.0; pw * ph], vec![0.0; pw * ph], vec![0.0; pw * ph]]));
        }
        let mut levels: Vec<Level> = look
            .levels
            .iter()
            .map(|l| {
                let k = l.downscale.next_power_of_two().max(2);
                let idx = (k.trailing_zeros() as usize).saturating_sub(1).min(pyramid.len().saturating_sub(1));
                let (lw, lh) = (pyramid[idx].0, pyramid[idx].1);
                Level { w: lw, h: lh, k: idx, weight: l.weight, kernel: kernel(l.radius), buf: [vec![0.0; lw * lh], vec![0.0; lw * lh], vec![0.0; lw * lh]], tmp: vec![0.0; lw * lh] }
            })
            .collect();
        levels.sort_by_key(|l| l.k);
        let (gw, gh, gk) = levels.first().map(|l| (l.w, l.h, l.k)).unwrap_or((w, h, 0));
        let kk = w as f32 / gw as f32;
        let glow = Glow {
            w: gw,
            h: gh,
            k: gk,
            buf: [vec![0.0; gw * gh], vec![0.0; gw * gh], vec![0.0; gw * gh]],
            lit: vec![false; gw * gh],
            seen: vec![false; gw * gh],
            xs: (0..w)
                .map(|x| {
                    let lx = ((x as f32 + 0.5) / kk - 0.5).clamp(0.0, (gw - 1) as f32);
                    let x0 = lx.floor() as usize;
                    (x0, (x0 + 1).min(gw - 1), lx - x0 as f32)
                })
                .collect(),
            bx: (0..w).map(|x| (((x as f32 + 0.5) / kk) as usize).min(gw - 1)).collect(),
            row: [vec![0.0; gw], vec![0.0; gw], vec![0.0; gw]],
        };
        let v = look.vignette;
        let mut vb = Vec::with_capacity(n);
        let mut dith = Vec::with_capacity(n);
        for y in 0..h {
            for x in 0..w {
                let (u, vv) = ((x as f32 + 0.5) / w as f32, (y as f32 + 0.5) / h as f32);
                let q = ((u - v.center.0) * v.scale.0, (vv - v.center.1) * v.scale.1);
                let vig = 1.0 - smoothstep(v.inner, v.outer, (q.0 * q.0 + q.1 * q.1).sqrt());
                vb.push(v.floor + (1.0 - v.floor) * vig);
                dith.push((hash(x as f32 + 0.5, (h - 1 - y) as f32 + 0.5) - 0.5) * look.dither);
            }
        }
        let mut bg_rgba = vec![255u8; n * 4];
        for i in 0..n {
            for ch in 0..3 {
                bg_rgba[i * 4 + ch] = ((look.bg[ch] * vb[i] + dith[i]) * 255.0 + 0.5).clamp(0.0, 255.0) as u8;
            }
        }
        let halo_lut = (0..=256)
            .map(|i| {
                let r2 = i as f32 / 256.0;
                look.glow_halo_gain * (-look.glow_halo * r2).exp() * (1.0 - r2)
            })
            .collect();
        Field {
            w,
            h,
            scale,
            light: [vec![0.0; n], vec![0.0; n], vec![0.0; n]],
            pyramid,
            levels,
            glow,
            vb,
            dith,
            bg_rgba,
            bg: look.bg,
            halo_lut,
            tone: vec![0.0; TONE_LEN],
            tone_exposure: f32::NAN,
            exposure: look.exposure,
            strength: look.strength,
            gain: 1.0,
        }
    }

    /// Drops the dither. The clip keeps it against banding in H.264; terminal frames are smaller without it.
    pub fn no_dither(&mut self) {
        self.dith.fill(0.0);
        for (i, v) in self.vb.iter().enumerate() {
            for ch in 0..3 {
                self.bg_rgba[i * 4 + ch] = (self.bg[ch] * v * 255.0 + 0.5).clamp(0.0, 255.0) as u8;
            }
        }
    }

    pub fn clear(&mut self) {
        for c in &mut self.light {
            c.fill(0.0);
        }
    }

    /// Adds a point of diameter `d` at (x, y), colour `c` times `a`.
    pub fn point(&mut self, x: f32, y: f32, d: f32, c: Rgb, a: f32) {
        let mut s = d * self.scale;
        let mut a = a * self.gain;
        if a <= 0.0 || s <= 0.0 {
            return;
        }
        if s < MIN_PX {
            a *= (s / MIN_PX) * (s / MIN_PX);
            s = MIN_PX;
        }
        let (cx, cy) = (x * self.scale, y * self.scale);
        let r = s * 0.5;
        if cx < -r || cy < -r || cx > self.w as f32 + r || cy > self.h as f32 + r {
            return;
        }
        let x0 = (cx - r).floor().max(0.0) as usize;
        let x1 = ((cx + r).ceil() as usize).min(self.w - 1);
        let y0 = (cy - r).floor().max(0.0) as usize;
        let y1 = ((cy + r).ceil() as usize).min(self.h - 1);
        if x1 < x0 || y1 < y0 {
            return;
        }
        let sig = s / 240f32.sqrt();
        let k = 1.0 / (sig * std::f32::consts::SQRT_2);
        let energy = 2.0 * std::f32::consts::PI * sig * sig;
        let mut wx = [0f32; 48];
        let mut wy = [0f32; 48];
        let nx = (x1 - x0 + 1).min(48);
        let ny = (y1 - y0 + 1).min(48);
        for (i, w) in wx.iter_mut().enumerate().take(nx) {
            let px = (x0 + i) as f32;
            *w = 0.5 * (erf((px + 1.0 - cx) * k) - erf((px - cx) * k));
        }
        for (j, w) in wy.iter_mut().enumerate().take(ny) {
            let py = (y0 + j) as f32;
            *w = 0.5 * (erf((py + 1.0 - cy) * k) - erf((py - cy) * k));
        }
        let inv = 4.0 / (s * s);
        let (cr, cg, cb) = (c[0] * a, c[1] * a, c[2] * a);
        for j in 0..ny {
            let py = (y0 + j) as f32 + 0.5 - cy;
            let row = (y0 + j) * self.w;
            for i in 0..nx {
                let px = (x0 + i) as f32 + 0.5 - cx;
                let r2 = (px * px + py * py) * inv;
                let mut v = energy * wx[i] * wy[j];
                if r2 < 1.0 {
                    v += self.halo_lut[(r2 * 256.0) as usize];
                }
                if v < 1e-5 {
                    continue;
                }
                let o = row + x0 + i;
                self.light[0][o] += cr * v;
                self.light[1][o] += cg * v;
                self.light[2][o] += cb * v;
            }
        }
    }

    /// A line of light, as points spaced under a pixel apart.
    pub fn line(&mut self, a: (f32, f32), b: (f32, f32), d: f32, c: Rgb, alpha: f32) {
        let len = ((b.0 - a.0).powi(2) + (b.1 - a.1).powi(2)).sqrt() * self.scale;
        let n = (len / 0.8).ceil().max(1.0) as usize;
        let per = alpha * (len / n as f32).min(1.0) * 0.5;
        for i in 0..=n {
            let t = i as f32 / n as f32;
            self.point(a.0 + (b.0 - a.0) * t, a.1 + (b.1 - a.1) * t, d, c, per);
        }
    }

    fn downsample(src: [&[f32]; 3], sw: usize, sh: usize, dst: &mut [Vec<f32>; 3], dw: usize, dh: usize) {
        for ch in 0..3 {
            let (s, d) = (src[ch], &mut dst[ch]);
            for y in 0..dh {
                let (ya, yb) = ((2 * y).min(sh - 1), (2 * y + 1).min(sh - 1));
                for x in 0..dw {
                    let (xa, xb) = ((2 * x).min(sw - 1), (2 * x + 1).min(sw - 1));
                    d[y * dw + x] = 0.25 * (s[ya * sw + xa] + s[ya * sw + xb] + s[yb * sw + xa] + s[yb * sw + xb]);
                }
            }
        }
    }

    fn blur(buf: &mut [f32], tmp: &mut [f32], w: usize, h: usize, k: &[f32]) {
        let r = k.len() / 2;
        for y in 0..h {
            let src = &buf[y * w..y * w + w];
            let dst = &mut tmp[y * w..y * w + w];
            for (x, d) in dst.iter_mut().enumerate() {
                let mut s = 0.0;
                if x >= r && x + r < w {
                    for (kv, v) in k.iter().zip(&src[x - r..=x + r]) {
                        s += kv * v;
                    }
                } else {
                    for (i, kv) in k.iter().enumerate() {
                        s += kv * src[(x + i).saturating_sub(r).min(w - 1)];
                    }
                }
                *d = s;
            }
        }
        buf.fill(0.0);
        for y in 0..h {
            let out = &mut buf[y * w..y * w + w];
            for (i, kv) in k.iter().enumerate() {
                let yy = (y + i).saturating_sub(r).min(h - 1);
                for (o, v) in out.iter_mut().zip(&tmp[yy * w..yy * w + w]) {
                    *o += kv * v;
                }
            }
        }
    }

    /// Writes the lit frame into `rgba`, opaque. Blocks with no light and no glow get the background as it is.
    pub fn compose(&mut self, rgba: &mut [u8]) {
        let (w, h) = (self.w, self.h);
        for i in 0..self.pyramid.len() {
            let (dw, dh) = (self.pyramid[i].0, self.pyramid[i].1);
            let (head, tail) = self.pyramid.split_at_mut(i);
            let dst = &mut tail[0].2;
            if i == 0 {
                Self::downsample([&self.light[0], &self.light[1], &self.light[2]], w, h, dst, dw, dh);
            } else {
                let (sw, sh, s) = (&head[i - 1].0, &head[i - 1].1, &head[i - 1].2);
                Self::downsample([&s[0], &s[1], &s[2]], *sw, *sh, dst, dw, dh);
            }
        }
        let g = &mut self.glow;
        for ch in 0..3 {
            g.buf[ch].fill(0.0);
        }
        for l in &mut self.levels {
            let gain = l.weight * self.strength;
            let src = &self.pyramid[l.k].2;
            for ch in 0..3 {
                l.buf[ch].copy_from_slice(&src[ch]);
                Self::blur(&mut l.buf[ch], &mut l.tmp, l.w, l.h, &l.kernel);
                if l.w == g.w && l.h == g.h {
                    for (o, v) in g.buf[ch].iter_mut().zip(&l.buf[ch]) {
                        *o += v * gain;
                    }
                } else {
                    let (sx, sy) = (g.w as f32 / l.w as f32, g.h as f32 / l.h as f32);
                    for y in 0..g.h {
                        let ly = ((y as f32 + 0.5) / sy - 0.5).clamp(0.0, (l.h - 1) as f32);
                        let (y0, ay) = (ly.floor() as usize, ly - ly.floor());
                        let y1 = (y0 + 1).min(l.h - 1);
                        for x in 0..g.w {
                            let lx = ((x as f32 + 0.5) / sx - 0.5).clamp(0.0, (l.w - 1) as f32);
                            let (x0, ax) = (lx.floor() as usize, lx - lx.floor());
                            let x1 = (x0 + 1).min(l.w - 1);
                            let b = &l.buf[ch];
                            let top = b[y0 * l.w + x0] + (b[y0 * l.w + x1] - b[y0 * l.w + x0]) * ax;
                            let bot = b[y1 * l.w + x0] + (b[y1 * l.w + x1] - b[y1 * l.w + x0]) * ax;
                            g.buf[ch][y * g.w + x] += (top + (bot - top) * ay) * gain;
                        }
                    }
                }
            }
        }
        let fine = &self.pyramid[g.k].2;
        for i in 0..g.w * g.h {
            g.seen[i] = g.buf[0][i] + g.buf[1][i] + g.buf[2][i] > 2e-4 || fine[0][i] + fine[1][i] + fine[2][i] > 0.0;
        }
        for y in 0..g.h {
            for x in 0..g.w {
                let mut any = false;
                for yy in y.saturating_sub(1)..=(y + 1).min(g.h - 1) {
                    for xx in x.saturating_sub(1)..=(x + 1).min(g.w - 1) {
                        any |= g.seen[yy * g.w + xx];
                    }
                }
                g.lit[y * g.w + x] = any;
            }
        }
        if self.tone_exposure != self.exposure {
            for (i, t) in self.tone.iter_mut().enumerate() {
                *t = 1.0 - (-(i as f32 / TONE_PER_UNIT) * self.exposure).exp();
            }
            self.tone_exposure = self.exposure;
        }
        let kk = h as f32 / g.h as f32;
        let bg = self.bg;
        for y in 0..h {
            let o = y * w;
            let out = &mut rgba[o * 4..(o + w) * 4];
            let by = (((y as f32 + 0.5) / kk) as usize).min(g.h - 1);
            let lit_row = &g.lit[by * g.w..by * g.w + g.w];
            if !lit_row.iter().any(|&v| v) {
                out.copy_from_slice(&self.bg_rgba[o * 4..(o + w) * 4]);
                continue;
            }
            let ly = ((y as f32 + 0.5) / kk - 0.5).clamp(0.0, (g.h - 1) as f32);
            let y0 = ly.floor() as usize;
            let y1 = (y0 + 1).min(g.h - 1);
            let ay = ly - y0 as f32;
            for ch in 0..3 {
                let (r0, r1) = (&g.buf[ch][y0 * g.w..y0 * g.w + g.w], &g.buf[ch][y1 * g.w..y1 * g.w + g.w]);
                for ((d, a), b) in g.row[ch].iter_mut().zip(r0).zip(r1) {
                    *d = a + (b - a) * ay;
                }
            }
            let (vb, dith) = (&self.vb[o..o + w], &self.dith[o..o + w]);
            for x in 0..w {
                let px = &mut out[x * 4..x * 4 + 4];
                if !lit_row[g.bx[x]] {
                    px.copy_from_slice(&self.bg_rgba[(o + x) * 4..(o + x) * 4 + 4]);
                    continue;
                }
                let (x0, x1, ax) = g.xs[x];
                for ch in 0..3 {
                    let row = &g.row[ch];
                    let c = self.light[ch][o + x] + row[x0] + (row[x1] - row[x0]) * ax;
                    let t = self.tone[((c * TONE_PER_UNIT) as usize).min(TONE_LEN - 1)];
                    let b = bg[ch] * vb[x];
                    px[ch] = ((b + t * (1.0 - b) + dith[x]) * 255.0 + 0.5).clamp(0.0, 255.0) as u8;
                }
                px[3] = 255;
            }
        }
    }
}

/// A small, fast, seeded generator: SplitMix64.
#[derive(Clone)]
pub struct Rng(pub u64);
impl Rng {
    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E3779B97F4A7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB);
        z ^ (z >> 31)
    }
    pub fn f(&mut self) -> f32 {
        (self.next() >> 40) as f32 / (1u64 << 24) as f32
    }
    /// Standard normal, Box-Muller.
    pub fn n(&mut self) -> f32 {
        let u = self.f().max(1e-7);
        let v = self.f();
        (-2.0 * u.ln()).sqrt() * (std::f32::consts::TAU * v).cos()
    }
}
