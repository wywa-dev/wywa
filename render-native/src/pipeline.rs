//! Renders frames on several threads and hands them to one sink in order.
//! A fixed pool of frame buffers bounds memory: a worker waits for a free
//! buffer before it takes the next frame, and the sink returns each buffer
//! after it has used it, so a slow sink slows the renderers down.

use crate::clip::{Clip, DURATION_MS};
use crate::look::Look;
use crate::recap::Recap;
use crate::shape::Shape;
use std::collections::BTreeMap;
use std::io;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{sync_channel, Receiver};
use std::sync::{Arc, Mutex};
use tiny_skia::{IntSize, Pixmap};

#[derive(Clone, Copy, PartialEq)]
pub enum Out {
    Rgba,
    /// Planar 4:2:0, BT.709 limited range, for the H.264 encoder.
    I420,
}

pub fn frame_count(shape: Shape) -> usize {
    (DURATION_MS as f64 / 1000.0 * shape.fps() as f64).round() as usize
}

pub fn frame_time(i: usize, shape: Shape) -> f32 {
    let fps = shape.fps() as f64;
    ((i as f64 * 1000.0 / fps).min(DURATION_MS as f64 - 0.001)) as f32
}

/// RGBA (opaque) to I420 with BT.709 limited-range coefficients, chroma averaged over each 2 × 2 block.
pub fn to_i420(rgba: &[u8], w: usize, h: usize, out: &mut Vec<u8>) {
    let (cw, ch) = (w.div_ceil(2), h.div_ceil(2));
    out.clear();
    out.resize(w * h + 2 * cw * ch, 0);
    let (y_plane, uv) = out.split_at_mut(w * h);
    let (u_plane, v_plane) = uv.split_at_mut(cw * ch);
    for y in 0..h {
        let row = &rgba[y * w * 4..(y + 1) * w * 4];
        let yo = &mut y_plane[y * w..(y + 1) * w];
        for (x, px) in row.chunks_exact(4).enumerate() {
            let (r, g, b) = (px[0] as f32, px[1] as f32, px[2] as f32);
            yo[x] = (16.0 + (0.182_586 * r + 0.614_231 * g + 0.062_007 * b) + 0.5) as u8;
        }
    }
    for cy in 0..ch {
        for cx in 0..cw {
            let (mut r, mut g, mut b, mut n) = (0.0f32, 0.0f32, 0.0f32, 0.0f32);
            for dy in 0..2 {
                for dx in 0..2 {
                    let (x, y) = (cx * 2 + dx, cy * 2 + dy);
                    if x < w && y < h {
                        let o = (y * w + x) * 4;
                        r += rgba[o] as f32;
                        g += rgba[o + 1] as f32;
                        b += rgba[o + 2] as f32;
                        n += 1.0;
                    }
                }
            }
            let (r, g, b) = (r / n, g / n, b / n);
            u_plane[cy * cw + cx] = (128.0 + (-0.100_644 * r - 0.338_572 * g + 0.439_216 * b) + 0.5).clamp(0.0, 255.0) as u8;
            v_plane[cy * cw + cx] = (128.0 + (0.439_216 * r - 0.398_942 * g - 0.040_274 * b) + 0.5).clamp(0.0, 255.0) as u8;
        }
    }
}

pub fn render_stream<F>(r: &Recap, look: &Look, shape: Shape, frames: usize, threads: usize, out: Out, mut sink: F) -> io::Result<()>
where
    F: FnMut(usize, &[u8]) -> io::Result<()>,
{
    let (w, h) = shape.size();
    let threads = threads.max(1);
    let pool = threads * 2;
    let (free_tx, free_rx) = sync_channel::<Vec<u8>>(pool);
    for _ in 0..pool {
        free_tx.send(Vec::new()).unwrap();
    }
    let free_rx: Arc<Mutex<Receiver<Vec<u8>>>> = Arc::new(Mutex::new(free_rx));
    let (done_tx, done_rx) = sync_channel::<(usize, Vec<u8>)>(pool);
    let next = AtomicUsize::new(0);
    let stop = AtomicBool::new(false);

    std::thread::scope(|s| {
        for _ in 0..threads {
            let free_rx = free_rx.clone();
            let done_tx = done_tx.clone();
            let (next, stop) = (&next, &stop);
            s.spawn(move || {
                let mut clip = Clip::new(r, look, shape);
                let mut pix = Pixmap::new(w, h).unwrap();
                loop {
                    let mut buf = match free_rx.lock().unwrap().recv() {
                        Ok(b) => b,
                        Err(_) => return,
                    };
                    let i = next.fetch_add(1, Ordering::SeqCst);
                    if i >= frames || stop.load(Ordering::SeqCst) {
                        return;
                    }
                    clip.frame(frame_time(i, shape), &mut pix);
                    match out {
                        Out::Rgba => {
                            buf.clear();
                            buf.extend_from_slice(pix.data());
                        }
                        Out::I420 => to_i420(pix.data(), w as usize, h as usize, &mut buf),
                    }
                    if done_tx.send((i, buf)).is_err() {
                        return;
                    }
                }
            });
        }
        drop(done_tx);

        let mut waiting = BTreeMap::new();
        let mut want = 0usize;
        let mut result = Ok(());
        while want < frames {
            let Ok((i, buf)) = done_rx.recv() else { break };
            waiting.insert(i, buf);
            while let Some(buf) = waiting.remove(&want) {
                if result.is_ok() {
                    result = sink(want, &buf);
                }
                let _ = free_tx.send(buf);
                want += 1;
            }
            if result.is_err() {
                break;
            }
        }
        stop.store(true, Ordering::SeqCst);
        drop(free_tx);
        drop(done_rx);
        result
    })
}

/// 64-bit FNV-1a over 8-byte words. Only used to compare frames for equality.
pub fn hash(buf: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for c in buf.chunks_exact(8) {
        h ^= u64::from_le_bytes(c.try_into().unwrap());
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

pub fn pixmap(w: u32, h: u32, data: Vec<u8>) -> Pixmap {
    Pixmap::from_vec(data, IntSize::from_wh(w, h).unwrap()).unwrap()
}
