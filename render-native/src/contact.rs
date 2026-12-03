//! The design review's contact sheet: for each beat of the clip, this
//! renderer's frames of both clips, the vertical (9:16) above the feed (4:5),
//! above the story's frame of the same beat.
//! The story's frames are `<beat>.png` in one folder (any size, any aspect);
//! a missing one leaves its cell empty and says so. With no folder the sheet
//! has no story row.

use crate::clip::{Clip, CUES};
use crate::draw::col;
use crate::look::Look;
use crate::recap::Recap;
use crate::shape::Shape;
use crate::text::{Align, Fonts, Style};
use tiny_skia::Pixmap;

/// The moment of each beat that the sheet shows: the beat's settled hold.
pub const BEATS: [(&str, f32); 4] = [("sky", 3_000.0), ("fleet", 6_900.0), ("constellation", 10_000.0), ("end", 13_000.0)];

const CELL_W: usize = 432;
/// Cell heights: the vertical clip's and the story's 9:16, the feed clip's 4:5, all 432 wide.
const CELL_H: usize = 768;
const FEED_H: usize = 540;
const GAP: usize = 36;
const HEAD: usize = 90;
const SIDE: usize = 150;

fn decode_png(path: &std::path::Path) -> Option<(usize, usize, Vec<u8>)> {
    let f = std::fs::File::open(path).ok()?;
    let mut dec = png::Decoder::new(std::io::BufReader::new(f));
    dec.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = dec.read_info().ok()?;
    let mut buf = vec![0; reader.output_buffer_size()?];
    let info = reader.next_frame(&mut buf).ok()?;
    let (w, h) = (info.width as usize, info.height as usize);
    let ch = match info.color_type {
        png::ColorType::Rgba => 4,
        png::ColorType::Rgb => 3,
        png::ColorType::GrayscaleAlpha => 2,
        _ => 1,
    };
    let mut rgba = Vec::with_capacity(w * h * 4);
    for px in buf[..w * h * ch].chunks_exact(ch) {
        match ch {
            4 => rgba.extend_from_slice(px),
            3 => rgba.extend_from_slice(&[px[0], px[1], px[2], 255]),
            2 => rgba.extend_from_slice(&[px[0], px[0], px[0], px[1]]),
            _ => rgba.extend_from_slice(&[px[0], px[0], px[0], 255]),
        }
    }
    Some((w, h, rgba))
}

/// Area-averaged resize of RGBA into a cell `cell_h` tall, letterboxed, at (x0, y0) of the sheet.
fn blit(sheet: &mut Pixmap, x0: usize, y0: usize, cell_h: usize, src: (usize, usize, &[u8])) {
    let (sw, sh, s) = src;
    let k = (CELL_W as f32 / sw as f32).min(cell_h as f32 / sh as f32);
    let (dw, dh) = (((sw as f32 * k) as usize).max(1), ((sh as f32 * k) as usize).max(1));
    let (ox, oy) = (x0 + (CELL_W - dw) / 2, y0 + (cell_h - dh) / 2);
    let sheet_w = sheet.width() as usize;
    let data = sheet.data_mut();
    for y in 0..dh {
        let ya = y * sh / dh;
        let yb = (((y + 1) * sh).div_ceil(dh)).clamp(ya + 1, sh);
        for x in 0..dw {
            let xa = x * sw / dw;
            let xb = (((x + 1) * sw).div_ceil(dw)).clamp(xa + 1, sw);
            let mut acc = [0u32; 3];
            for yy in ya..yb {
                for xx in xa..xb {
                    let o = (yy * sw + xx) * 4;
                    let a = s[o + 3] as u32;
                    for c in 0..3 {
                        acc[c] += s[o + c] as u32 * a / 255;
                    }
                }
            }
            let n = ((yb - ya) * (xb - xa)) as u32;
            let o = ((oy + y) * sheet_w + ox + x) * 4;
            for c in 0..3 {
                data[o + c] = (acc[c] / n) as u8;
            }
            data[o + 3] = 255;
        }
    }
}

pub fn sheet(r: &Recap, look: &Look, story_dir: Option<&str>) -> Pixmap {
    let n = BEATS.len();
    // Each row: its label, the line under the label, and its cell height. The story's row comes last.
    let mut rows = vec![("render-native", "vertical 9:16", CELL_H), ("render-native", "feed 4:5", FEED_H)];
    if story_dir.is_some() {
        rows.push(("story", "", CELL_H));
    }
    let (w, h) = (SIDE + n * CELL_W + (n + 1) * GAP, HEAD + rows.iter().map(|r| r.2 + GAP).sum::<usize>() + GAP + 40);
    let mut sheet = Pixmap::new(w as u32, h as u32).unwrap();
    sheet.fill(tiny_skia::Color::from_rgba8(24, 24, 28, 255));
    let mut clips = [Shape::Vertical, Shape::Feed].map(|shape| {
        let (fw, fh) = shape.size();
        (Clip::new(r, look, shape), Pixmap::new(fw, fh).unwrap())
    });
    let mut fonts = Fonts::new(1.0);
    let label = Style::new(400.0, 26.0);
    let ink = col(look.ink, 1.0);
    let dim = col(look.dim, 1.0);
    let mut tops = Vec::with_capacity(rows.len());
    let mut y = HEAD + GAP;
    for (head, sub, rh) in &rows {
        fonts.draw(&mut sheet, &label, head, GAP as f32, (y + rh / 2) as f32, Align::Left, ink);
        fonts.draw(&mut sheet, &Style::new(400.0, 22.0), sub, GAP as f32, (y + rh / 2 + 32) as f32, Align::Left, dim);
        tops.push(y);
        y += rh + GAP;
    }
    for (k, (beat, at)) in BEATS.iter().enumerate() {
        let x = SIDE + GAP + k * (CELL_W + GAP);
        let cue = CUES.iter().find(|c| c.0.strip_prefix("clip-") == Some(*beat)).map(|c| format!("{} to {} s", c.1 / 1000.0, c.2 / 1000.0)).unwrap_or_default();
        fonts.draw(&mut sheet, &label, &format!("{beat}  ·  {cue}"), x as f32, (HEAD - 34) as f32, Align::Left, ink);
        fonts.draw(&mut sheet, &Style::new(400.0, 22.0), &format!("frame at {:.1} s", at / 1000.0), x as f32, (HEAD - 6) as f32, Align::Left, dim);
        for (row, (clip, frame)) in clips.iter_mut().enumerate() {
            clip.frame(*at, frame);
            blit(&mut sheet, x, tops[row], rows[row].2, (frame.width() as usize, frame.height() as usize, frame.data()));
        }
        if let Some(dir) = story_dir {
            let p = std::path::Path::new(dir).join(format!("{beat}.png"));
            match decode_png(&p) {
                Some((sw, sh, data)) => blit(&mut sheet, x, tops[clips.len()], CELL_H, (sw, sh, &data)),
                None => {
                    fonts.draw(&mut sheet, &label, &format!("no {beat}.png"), (x + CELL_W / 2) as f32, (tops[clips.len()] + CELL_H / 2) as f32, Align::Center, dim);
                }
            }
        }
    }
    fonts.draw(&mut sheet, &Style::new(400.0, 22.0), &format!("look/constellation.json v1  ·  archetype {}", r.archetype.id), (SIDE + GAP) as f32, (h - 24) as f32, Align::Left, dim);
    sheet
}
