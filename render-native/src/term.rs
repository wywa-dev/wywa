//! Plays the clip in the terminal as pixels, over the Kitty graphics protocol or
//! iTerm2 inline images, chosen by asking the terminal. Frames are rendered at
//! the size the terminal will show them, from the recap, on worker threads.
//! There is no text-art fallback: when the terminal cannot draw, `play` exits
//! with `EXIT_NO_IMAGES` and draws nothing.

use crate::clip::{Clip, Layout, DURATION_MS};
use crate::look::Look;
use crate::recap::Recap;
use crate::shape::Shape;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use std::collections::BTreeMap;
use std::io::{IsTerminal, Read, Write};
use std::ops::Range;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{channel, sync_channel, Receiver};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tiny_skia::Pixmap;

pub const EXIT_NO_IMAGES: i32 = 3;
const EXIT_INTERRUPTED: usize = 130;
static EXIT_REQUESTED: AtomicUsize = AtomicUsize::new(0);
static RESIZE_REQUESTED: AtomicBool = AtomicBool::new(false);
static SCREEN_OWNED: AtomicBool = AtomicBool::new(false);
const DELETE_IMAGE: &[u8] = b"\x1b_Ga=d,d=I,i=1,q=2\x1b\\";
const SYNC_BEGIN: &[u8] = b"\x1b[?2026h";
/// iTerm2 inline images travel as base64 PNG through the pty and are scaled to the cell box by the terminal; above this height the stand-in terminal fell under 5 fps.
pub const ITERM_MAX_HEIGHT: u32 = 960;

#[cfg(unix)]
extern "C" fn request_exit(signal: libc::c_int) {
    EXIT_REQUESTED.store(128 + signal as usize, Ordering::Relaxed);
}

#[cfg(unix)]
extern "C" fn request_resize(_: libc::c_int) {
    RESIZE_REQUESTED.store(true, Ordering::Relaxed);
}

#[cfg(unix)]
fn watch_signals() -> std::io::Result<()> {
    let signals: [(libc::c_int, extern "C" fn(libc::c_int)); 4] = [
        (libc::SIGINT, request_exit),
        (libc::SIGTERM, request_exit),
        (libc::SIGHUP, request_exit),
        (libc::SIGWINCH, request_resize),
    ];
    for (signal, handler) in signals {
        unsafe {
            let mut action: libc::sigaction = std::mem::zeroed();
            action.sa_sigaction = handler as libc::sighandler_t;
            action.sa_flags = libc::SA_RESTART;
            libc::sigemptyset(&mut action.sa_mask);
            if libc::sigaction(signal, &action, std::ptr::null_mut()) != 0 {
                return Err(std::io::Error::last_os_error());
            }
        }
    }
    Ok(())
}

fn exit_requested() -> bool {
    EXIT_REQUESTED.load(Ordering::Relaxed) != 0
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Proto {
    Kitty,
    Iterm,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Medium {
    File,
    Direct,
}

pub struct Probe {
    pub proto: Option<Proto>,
    pub medium: Medium,
    pub cols: u16,
    pub rows: u16,
    pub cell_w: f64,
    pub cell_h: f64,
    pub px_source: &'static str,
    pub version: String,
    pub why: String,
    pub probe_ms: f64,
}

impl Probe {
    fn refit(&mut self) -> bool {
        let Ok(size) = crossterm::terminal::window_size() else { return false };
        if size.columns == 0 || size.rows == 0 {
            return false;
        }
        let before = (self.cols, self.rows, self.cell_w, self.cell_h);
        self.cols = size.columns;
        self.rows = size.rows;
        if size.width > 0 && size.height > 0 {
            self.cell_w = f64::from(size.width) / f64::from(self.cols);
            self.cell_h = f64::from(size.height) / f64::from(self.rows);
            self.px_source = "TIOCGWINSZ";
        }
        before != (self.cols, self.rows, self.cell_w, self.cell_h)
    }
}

#[derive(Default)]
struct Resize {
    due: Option<Instant>,
}

impl Resize {
    fn ready(&mut self, now: Instant) -> bool {
        if RESIZE_REQUESTED.swap(false, Ordering::Relaxed) {
            self.due = Some(now + Duration::from_millis(75));
        }
        if self.due.is_some_and(|due| now >= due) {
            self.due = None;
            return true;
        }
        false
    }
}

pub struct Opts {
    pub fps: f64,
    pub proto: Option<Proto>,
    pub medium: Option<Medium>,
    pub max_height: u32,
    pub threads: usize,
    pub stats: Option<String>,
    pub exit_at_end: bool,
    pub audio: Option<String>,
}

fn ms(t: Instant) -> f64 {
    t.elapsed().as_secs_f64() * 1000.0
}

struct Raw;

impl Raw {
    fn enter() -> Raw {
        let _ = crossterm::terminal::enable_raw_mode();
        Raw
    }
}

impl Drop for Raw {
    fn drop(&mut self) {
        let _ = crossterm::terminal::disable_raw_mode();
    }
}

pub fn stdin_bytes() -> Receiver<u8> {
    let (tx, rx) = channel();
    std::thread::spawn(move || {
        let mut stdin = std::io::stdin().lock();
        let mut b = [0u8; 512];
        while let Ok(n) = stdin.read(&mut b) {
            if n == 0 {
                break;
            }
            for &c in &b[..n] {
                if tx.send(c).is_err() {
                    return;
                }
            }
        }
    });
    rx
}

fn contains(hay: &[u8], needle: &[u8]) -> bool {
    hay.windows(needle.len()).any(|w| w == needle)
}

/// Reads replies until the primary device attributes answer, which every terminal sends, or the timeout.
fn read_until_da(rx: &Receiver<u8>, timeout: Duration) -> Vec<u8> {
    let deadline = Instant::now() + timeout;
    let mut buf = Vec::new();
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() || exit_requested() {
            return buf;
        }
        match rx.recv_timeout(left.min(Duration::from_millis(20))) {
            Ok(c) => {
                if c == 0x03 {
                    EXIT_REQUESTED.store(EXIT_INTERRUPTED, Ordering::Relaxed);
                    return buf;
                }
                buf.push(c);
                if c == b'c' {
                    if let Some(i) = buf.windows(3).rposition(|w| w == b"\x1b[?") {
                        if buf[i + 3..buf.len() - 1].iter().all(|b| b.is_ascii_digit() || *b == b';') {
                            return buf;
                        }
                    }
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            Err(_) => return buf,
        }
    }
}

/// `ESC [ code ; a ; b t`
fn csi_t(reply: &[u8], code: &str) -> Option<(u32, u32)> {
    let s = String::from_utf8_lossy(reply);
    let i = s.find(&format!("\x1b[{code};"))?;
    let rest = &s[i + 3 + code.len()..];
    let end = rest.find('t')?;
    let mut it = rest[..end].split(';');
    let a: u32 = it.next()?.parse().ok()?;
    let b: u32 = it.next()?.parse().ok()?;
    (a > 0 && b > 0).then_some((a, b))
}

/// XTVERSION: `ESC P > | name ESC \`
fn xtversion(reply: &[u8]) -> String {
    let s = String::from_utf8_lossy(reply);
    s.find("\x1bP>|").and_then(|i| s[i + 4..].find('\x1b').map(|e| s[i + 4..i + 4 + e].to_string())).unwrap_or_default()
}

fn temp_name(tag: &str) -> std::path::PathBuf {
    std::env::temp_dir().join(format!("tty-graphics-protocol-wywo-{}-{tag}.rgb", std::process::id()))
}

pub fn probe(rx: &Receiver<u8>, want: Option<Proto>, want_medium: Option<Medium>) -> Probe {
    let t = Instant::now();
    // Not crossterm::terminal::size(): when the ioctl fails it runs `tput`, a process this player has no use for.
    let ws = crossterm::terminal::window_size().ok();
    let (cols, rows) = ws.as_ref().map(|w| (w.columns, w.rows)).filter(|&(c, r)| c > 0 && r > 0).unwrap_or((80, 24));
    let ws = ws.filter(|w| w.width > 0 && w.height > 0);
    let mut p = Probe {
        proto: None,
        medium: Medium::Direct,
        cols,
        rows,
        cell_w: 0.0,
        cell_h: 0.0,
        px_source: "none",
        version: String::new(),
        why: String::new(),
        probe_ms: 0.0,
    };
    if let Some(w) = &ws {
        p.cell_w = w.width as f64 / cols.max(1) as f64;
        p.cell_h = w.height as f64 / rows.max(1) as f64;
        p.px_source = "TIOCGWINSZ";
    }
    let env = |k: &str| std::env::var(k).unwrap_or_default();
    if !std::io::stdout().is_terminal() || !std::io::stdin().is_terminal() {
        p.why = "not a terminal".into();
        p.probe_ms = ms(t);
        return p;
    }
    if !env("TMUX").is_empty() && want.is_none() {
        p.why = "inside tmux, which does not pass image sequences through by default".into();
        p.probe_ms = ms(t);
        return p;
    }
    if env("TERM") == "dumb" && want.is_none() {
        p.why = "TERM is dumb".into();
        p.probe_ms = ms(t);
        return p;
    }
    let mut out = std::io::stdout().lock();
    let _ = out.write_all(b"\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\\x1b[>0q\x1b[16t\x1b[14t\x1b[c");
    let _ = out.flush();
    let reply = read_until_da(rx, Duration::from_millis(500));
    if let Some((h, w)) = csi_t(&reply, "6") {
        p.cell_w = w as f64;
        p.cell_h = h as f64;
        p.px_source = "CSI 16 t";
    } else if let Some((h, w)) = csi_t(&reply, "4") {
        p.cell_w = w as f64 / cols.max(1) as f64;
        p.cell_h = h as f64 / rows.max(1) as f64;
        p.px_source = "CSI 14 t";
    }
    p.version = xtversion(&reply);
    let kitty = contains(&reply, b"_Gi=31;OK");
    let v = p.version.to_ascii_lowercase();
    let iterm = v.contains("iterm2") || v.contains("wezterm") || env("TERM_PROGRAM") == "iTerm.app" || env("LC_TERMINAL") == "iTerm2" || env("TERM_PROGRAM") == "WezTerm" || env("WYWO_IMAGES") == "iterm";
    p.proto = match want {
        Some(x) => Some(x),
        None if kitty => Some(Proto::Kitty),
        None if iterm => Some(Proto::Iterm),
        None => None,
    };
    if p.proto.is_none() {
        p.why = if reply.is_empty() {
            "the terminal answered no queries".into()
        } else {
            "no answer to the Kitty graphics query, and not a terminal known for iTerm2 inline images".into()
        };
    }
    if p.proto == Some(Proto::Kitty) && !exit_requested() {
        p.medium = match want_medium {
            Some(m) => m,
            None => {
                let f = temp_name("probe");
                let ok = std::fs::write(&f, [0u8, 0, 0]).is_ok() && {
                    let _ = write!(out, "\x1b_Gi=32,s=1,v=1,a=q,t=t,f=24;{}\x1b\\\x1b[c", B64.encode(f.to_string_lossy().as_bytes()));
                    let _ = out.flush();
                    contains(&read_until_da(rx, Duration::from_millis(500)), b"_Gi=32;OK")
                };
                let _ = std::fs::remove_file(&f);
                if ok {
                    Medium::File
                } else {
                    Medium::Direct
                }
            }
        };
    }
    p.probe_ms = ms(t);
    p
}

pub fn probe_json(p: &Probe) -> String {
    format!(
        "{{\"protocol\":{},\"medium\":\"{:?}\",\"cols\":{},\"rows\":{},\"cellW\":{:.2},\"cellH\":{:.2},\"pxSource\":\"{}\",\"terminal\":{:?},\"probeMs\":{:.1},\"why\":{:?}}}",
        p.proto.map(|x| format!("\"{x:?}\"")).unwrap_or("null".into()),
        p.medium,
        p.cols,
        p.rows,
        p.cell_w,
        p.cell_h,
        p.px_source,
        p.version,
        p.probe_ms,
        p.why
    )
}

/// Where the picture goes: a block of whole cells, and the 9:16 stage inside it at the terminal's own pixels.
#[derive(Clone, Copy)]
struct Place {
    proto: Proto,
    medium: Medium,
    cols: u32,
    rows: u32,
    at_col: u32,
    at_row: u32,
    box_w: u32,
    box_h: u32,
    stage_w: u32,
    stage_h: u32,
}

fn place(pr: &Probe, proto: Proto, medium: Medium, max_h: u32) -> Place {
    let cols = pr.cols.max(1) as u32;
    let rows = pr.rows.max(2) as u32;
    let (cw, ch) = if pr.cell_w >= 1.0 && pr.cell_h >= 1.0 { (pr.cell_w, pr.cell_h) } else { (9.0, 18.0) };
    let use_rows = rows - 1;
    let avail_w = cols as f64 * cw;
    let (stage_w, stage_h) = Layout::VERTICAL.stage_size();
    let aspect = stage_w as f64 / stage_h as f64;
    let mut sh = (use_rows as f64 * ch).min(max_h as f64);
    if sh * aspect > avail_w {
        sh = avail_w / aspect;
    }
    let sh = sh.floor().max(64.0);
    let sw = (sh * aspect).floor().max(36.0);
    let c = ((sw / cw).ceil() as u32).clamp(1, cols);
    let r = ((sh / ch).ceil() as u32).clamp(1, use_rows.max(1));
    let box_w = (c as f64 * cw).round() as u32;
    let box_h = (r as f64 * ch).round() as u32;
    Place {
        proto, medium, cols: c, rows: r,
        at_col: (cols - c) / 2, at_row: (use_rows - r) / 2,
        box_w: box_w.max(sw as u32), box_h: box_h.max(sh as u32),
        stage_w: sw as u32, stage_h: sh as u32,
    }
}

impl Place {
    fn limit_raster(&mut self, height: Option<u32>) {
        let Some(height) = height else { return };
        if self.proto == Proto::Kitty && self.box_h > height {
            let scale = f64::from(height) / f64::from(self.box_h);
            let pixels = |n| ((f64::from(n) * scale).round() as u32).max(1);
            self.box_w = pixels(self.box_w);
            self.box_h = height;
            self.stage_w = pixels(self.stage_w);
            self.stage_h = pixels(self.stage_h);
        }
    }
}

fn png_rgb(rgb: &[u8], w: u32, h: u32) -> Vec<u8> {
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut out, w, h);
        enc.set_color(png::ColorType::Rgb);
        enc.set_depth(png::BitDepth::Eight);
        enc.set_compression(png::Compression::High);
        enc.set_filter(png::Filter::Paeth);
        let mut wr = enc.write_header().expect("png header");
        wr.write_image_data(rgb).expect("png data");
    }
    out
}

/// The stage centred in the cell box, as RGB, with the background around it.
fn boxed(stage: &Pixmap, p: &Place, bg: [u8; 3], out: &mut Vec<u8>) {
    let (bw, bh) = (p.box_w as usize, p.box_h as usize);
    out.clear();
    out.reserve(bw * bh * 3);
    for _ in 0..bw * bh {
        out.extend_from_slice(&bg);
    }
    let (sw, sh) = (stage.width() as usize, stage.height() as usize);
    let (ox, oy) = ((bw.saturating_sub(sw)) / 2, (bh.saturating_sub(sh)) / 2);
    for y in 0..sh.min(bh) {
        let src = &stage.data()[y * sw * 4..(y + 1) * sw * 4];
        let dst = &mut out[((oy + y) * bw + ox) * 3..];
        for (x, px) in src.chunks_exact(4).enumerate().take(bw - ox) {
            dst[x * 3..x * 3 + 3].copy_from_slice(&px[..3]);
        }
    }
}

/// One frame as terminal bytes. Kitty frames reuse one image and placement id, which replaces the picture in place.
fn encode_frame(frame: &mut Frame, rgb: &[u8], p: &Place, generation: usize) -> std::io::Result<()> {
    let out = &mut frame.bytes;
    let ack = frame.i == 0;
    write!(out, "\x1b[{};{}H", p.at_row + 1, p.at_col + 1)?;
    match p.proto {
        Proto::Kitty => {
            let quiet = if ack { "" } else { ",q=2" };
            let head = format!("a=T,f=24,s={},v={},i=1,p=1,c={},r={},C=1{quiet}", p.box_w, p.box_h, p.cols, p.rows);
            match p.medium {
                Medium::File => {
                    let f = frame.file.insert(temp_name(&format!("{generation}-{}", frame.i)));
                    std::fs::write(&f, rgb)?;
                    write!(out, "\x1b_G{head},t=t;{}\x1b\\", B64.encode(f.to_string_lossy().as_bytes()))?;
                }
                Medium::Direct => {
                    let mut z = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
                    z.write_all(rgb)?;
                    let b64 = B64.encode(z.finish()?);
                    let chunks: Vec<&[u8]> = b64.as_bytes().chunks(4096).collect();
                    for (i, c) in chunks.iter().enumerate() {
                        let more = if i + 1 < chunks.len() { 1 } else { 0 };
                        if i == 0 {
                            write!(out, "\x1b_G{head},o=z,m={more};")?;
                        } else {
                            write!(out, "\x1b_Gm={more}{};", if ack { "" } else { ",q=2" })?;
                        }
                        out.extend_from_slice(c);
                        out.extend_from_slice(b"\x1b\\");
                    }
                }
            }
        }
        Proto::Iterm => {
            let png = png_rgb(rgb, p.box_w, p.box_h);
            write!(out, "\x1b]1337;File=inline=1;size={};width={};height={};preserveAspectRatio=1:", png.len(), p.cols, p.rows)?;
            out.extend_from_slice(B64.encode(&png).as_bytes());
            out.push(0x07);
        }
    }
    out.extend_from_slice(b"\x1b[?2026l");
    Ok(())
}

fn cleanup_temp() {
    let prefix = format!("tty-graphics-protocol-wywo-{}-", std::process::id());
    if let Ok(dir) = std::fs::read_dir(std::env::temp_dir()) {
        for e in dir.flatten() {
            if e.file_name().to_string_lossy().starts_with(&prefix) {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
}

struct Screen;

impl Screen {
    fn enter() -> std::io::Result<Self> {
        let screen = Self;
        SCREEN_OWNED.store(true, Ordering::Release);
        screen.send(b"\x1b[?1049h\x1b[?25l\x1b[2J")?;
        Ok(screen)
    }

    fn write(&self, draw: impl FnOnce(&mut std::io::StdoutLock<'_>) -> std::io::Result<()>) -> std::io::Result<()> {
        let mut out = std::io::stdout().lock();
        if SCREEN_OWNED.load(Ordering::Acquire) {
            draw(&mut out)?;
        }
        Ok(())
    }

    fn send(&self, bytes: &[u8]) -> std::io::Result<()> {
        self.write(|out| out.write_all(bytes).and_then(|_| out.flush()))
    }
}

impl Drop for Screen {
    fn drop(&mut self) {
        leave_screen();
        cleanup_temp();
    }
}

fn leave_screen() {
    let mut out = std::io::stdout().lock();
    if !SCREEN_OWNED.swap(false, Ordering::AcqRel) {
        return;
    }
    let _ = crossterm::terminal::disable_raw_mode();
    let _ = out.write_all(DELETE_IMAGE);
    let _ = out.write_all(b"\x1b[?2026l\x1b[?25h\x1b[?1049l");
    let _ = out.flush();
}

pub fn restore_after_panic() {
    if SCREEN_OWNED.load(Ordering::Acquire) {
        let _ = EXIT_REQUESTED.compare_exchange(0, 2, Ordering::Relaxed, Ordering::Relaxed);
        leave_screen();
    }
}

fn percentile(v: &mut [f64], q: f64) -> f64 {
    if v.is_empty() {
        return 0.0;
    }
    v.sort_by(|a, b| a.total_cmp(b));
    v[((v.len() - 1) as f64 * q).round() as usize]
}

struct Frame {
    i: usize,
    bytes: Vec<u8>,
    render_ms: f64,
    file: Option<PathBuf>,
}

impl Frame {
    fn show(mut self, out: &mut impl Write, proto: Proto, clear: bool) -> std::io::Result<()> {
        out.write_all(SYNC_BEGIN)?;
        if clear {
            if proto == Proto::Kitty {
                out.write_all(DELETE_IMAGE)?;
            }
            out.write_all(b"\x1b[2J")?;
        }
        out.write_all(&self.bytes)?;
        out.flush()?;
        self.file.take();
        Ok(())
    }
}

impl Drop for Frame {
    fn drop(&mut self) {
        if let Some(file) = self.file.take() {
            let _ = std::fs::remove_file(file);
        }
    }
}

struct Painter {
    clip: Clip,
    pix: Pixmap,
    rgb: Vec<u8>,
    bg: [u8; 3],
    place: Place,
}

impl Painter {
    fn new(r: &Recap, look: &Look, place: Place) -> Self {
        let mut clip = Clip::with_size(r, look, Shape::Vertical, (place.stage_w, place.stage_h));
        clip.field.no_dither();
        Self {
            clip,
            pix: Pixmap::new(place.stage_w, place.stage_h).unwrap(),
            rgb: Vec::new(),
            bg: [(look.bg[0] * 255.0) as u8, (look.bg[1] * 255.0) as u8, (look.bg[2] * 255.0) as u8],
            place,
        }
    }

    fn draw(&mut self, i: usize, fps: f64, generation: usize) -> std::io::Result<Frame> {
        let t = Instant::now();
        self.clip.frame((i as f64 * 1000.0 / fps) as f32, &mut self.pix);
        boxed(&self.pix, &self.place, self.bg, &mut self.rgb);
        let mut frame = Frame { i, bytes: Vec::with_capacity(256), render_ms: 0.0, file: None };
        encode_frame(&mut frame, &self.rgb, &self.place, generation)?;
        frame.render_ms = ms(t);
        Ok(frame)
    }
}

struct Frames {
    next: Arc<AtomicUsize>,
    stop: Arc<AtomicBool>,
    rx: Option<Receiver<Frame>>,
    workers: Vec<std::thread::JoinHandle<()>>,
    waiting: BTreeMap<usize, Frame>,
}

impl Frames {
    fn start(r: &Recap, look: &Look, pl: Place, range: Range<usize>, fps: f64, threads: usize, generation: usize) -> Self {
        let next = Arc::new(AtomicUsize::new(range.start));
        let stop = Arc::new(AtomicBool::new(false));
        let (tx, rx) = sync_channel(threads * 2);
        let mut workers = Vec::new();
        for _ in 0..threads {
            let (r, look, next, stop, tx) = (r.clone(), look.clone(), next.clone(), stop.clone(), tx.clone());
            let end = range.end;
            workers.push(std::thread::spawn(move || {
                let mut painter = Painter::new(&r, &look, pl);
                while !stop.load(Ordering::Relaxed) {
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    if i >= end {
                        break;
                    }
                    let Ok(frame) = painter.draw(i, fps, generation) else { break };
                    if tx.send(frame).is_err() {
                        break;
                    }
                }
            }));
        }
        Self { next, stop, rx: Some(rx), workers, waiting: BTreeMap::new() }
    }

    fn take(&mut self, i: usize) -> std::io::Result<Option<Frame>> {
        while !self.waiting.contains_key(&i) {
            match self.rx.as_ref().unwrap().try_recv() {
                Ok(f) if f.i >= i => { self.waiting.insert(f.i, f); }
                Ok(_) => {}
                Err(std::sync::mpsc::TryRecvError::Empty) => break,
                Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                    return Err(std::io::Error::other("terminal frame could not be rendered"));
                }
            }
        }
        Ok(self.waiting.remove(&i))
    }

    fn skip_to(&mut self, i: usize) {
        self.next.fetch_max(i, Ordering::Relaxed);
        self.waiting.retain(|&frame, _| frame >= i);
    }
}

impl Drop for Frames {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        drop(self.rx.take());
        for worker in self.workers.drain(..) {
            let _ = worker.join();
        }
    }
}

fn close_prompt(out: &mut impl Write, rows: u16, cols: u16) -> std::io::Result<()> {
    let prompt = "  any key to close";
    let prompt = &prompt[..prompt.len().min(cols.saturating_sub(1) as usize)];
    write!(out, "\x1b[{rows};1H\x1b[2K\x1b[38;2;176;172;164m{prompt}\x1b[0m")?;
    out.flush()
}

pub fn play(r: &Recap, look: &Look, o: &Opts, started: Instant) -> Result<i32, String> {
    #[cfg(unix)]
    watch_signals().map_err(|e| e.to_string())?;
    let raw = Raw::enter();
    let rx = stdin_bytes();
    let mut pr = probe(&rx, o.proto, o.medium);
    if exit_requested() {
        return Ok(EXIT_REQUESTED.load(Ordering::Relaxed) as i32);
    }
    let Some(proto) = pr.proto else {
        drop(raw);
        eprintln!("wywo-render play: {}", pr.why);
        if let Some(f) = &o.stats {
            let _ = std::fs::write(f, format!("{{\"drew\":false,\"probe\":{}}}\n", probe_json(&pr)));
        }
        return Ok(EXIT_NO_IMAGES);
    };
    let fps = o.fps.clamp(1.0, 120.0);
    let total = (DURATION_MS as f64 / 1000.0 * fps).floor() as usize;
    let max_height = if proto == Proto::Iterm { o.max_height.min(ITERM_MAX_HEIGHT) } else { o.max_height };
    let raster_height = std::env::var("WYWO_HERE_MAX_PX").ok()
        .and_then(|value| value.parse::<u32>().ok()).filter(|&height| height >= 64);
    let fit = |pr: &Probe| {
        let mut pl = place(pr, proto, pr.medium, max_height);
        pl.limit_raster(raster_height);
        pl
    };
    let mut pl = fit(&pr);
    let mut generation = 0;
    let screen = Screen::enter().map_err(|e| e.to_string())?;
    let mut frames = Some(Frames::start(r, look, pl, 0..total, fps, o.threads, generation));
    let mut player = o.audio.as_ref().and_then(|w| audio_player(w));

    let (mut render_ms, mut write_ms, mut sizes) = (Vec::new(), Vec::new(), Vec::new());
    let mut first_write = None::<f64>;
    let (mut shown, mut late, mut dropped) = (0usize, 0usize, 0usize);
    let mut input = Input::default();
    let mut want = 0usize;
    let mut last = None;
    let step = Duration::from_secs_f64(1.0 / fps);
    let mut t0: Option<Instant> = None;
    let mut held = Duration::ZERO;
    let mut pause_at: Option<Instant> = None;
    let mut close_at: Option<Instant> = None;
    let mut played = None;
    let mut key = None;
    let mut resize = Resize::default();
    let mut clear = false;

    let playback = (|| -> std::io::Result<()> {
        'play: while !exit_requested() {
            for c in key.take().into_iter().chain(rx.try_iter()) {
                if input.handle(c, started, close_at.is_some()) {
                    break 'play;
                }
            }
            let now = Instant::now();
            if input.take_escape(now) && close_at.is_some() {
                break;
            }
            if input.paused {
                pause_at.get_or_insert(now);
            } else if let Some(at) = pause_at.take() {
                held += now.duration_since(at);
            }

            let ended = want >= total;
            if ended && frames.is_some() {
                played = t0.map(|t| now.saturating_duration_since(t + held));
                drop(frames.take());
                if o.exit_at_end {
                    break;
                }
            }

            if resize.ready(now) && pr.refit() {
                generation += 1;
                pl = fit(&pr);
                drop(frames.take());
                if !ended {
                    frames = Some(Frames::start(r, look, pl, want..total, fps, o.threads, generation));
                }
                clear = true;
            }

            if (input.paused || ended) && clear {
                if let Some(i) = last {
                    let frame = Painter::new(r, look, pl).draw(i, fps, generation)?;
                    screen.write(|out| frame.show(out, proto, true))?;
                    clear = false;
                }
                if close_at.is_some() {
                    screen.write(|out| close_prompt(out, pr.rows, pr.cols))?;
                }
            }
            if ended && close_at.is_none() {
                screen.write(|out| close_prompt(out, pr.rows, pr.cols))?;
                close_at = Some(now + Duration::from_secs(600));
            }
            if close_at.is_some_and(|deadline| now >= deadline) {
                break;
            }

            let mut wait = Duration::from_millis(5);
            if !input.paused && !ended {
                let frames = frames.as_mut().unwrap();
                let due = t0.map(|t| t + held + step * want as u32).unwrap_or(now);
                if now < due {
                    wait = wait.min(due - now);
                } else {
                    if let Some(f) = frames.take(want)? {
                        let tw = Instant::now();
                        let base = *t0.get_or_insert(tw);
                        if tw > due + step && want > 0 {
                            late += 1;
                        }
                        render_ms.push(f.render_ms);
                        sizes.push((f.bytes.len() + SYNC_BEGIN.len()) as f64);
                        screen.write(|out| f.show(out, proto, clear))?;
                        clear = false;
                        write_ms.push(ms(tw));
                        shown += 1;
                        last = Some(want);

                        if first_write.is_none() {
                            first_write = Some(ms(started));
                            if let Some(p) = player.as_mut() {
                                p.start();
                            }
                            let _ = screen.send(b"\x1b[c");
                        }

                        let elapsed = Instant::now().saturating_duration_since(base + held);
                        let on_clock = ((elapsed.as_secs_f64() * fps) as usize).min(total);
                        want += 1;
                        if on_clock > want + 1 {
                            dropped += on_clock - want;
                            want = on_clock;
                            frames.skip_to(want);
                        }
                        continue;
                    }
                }
            }
            match rx.recv_timeout(wait) {
                Ok(c) => key = Some(c),
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
        Ok(())
    })();

    let played = played.or_else(|| t0.map(|t| t.elapsed().saturating_sub(held))).unwrap_or_default();
    drop(player);
    drop(frames);
    drop(screen);
    drop(raw);
    if !exit_requested() {
        playback.map_err(|e| e.to_string())?;
    }

    let Input { first_ack, first_da, quit, .. } = input;
    let secs = played.as_secs_f64().max(0.001);
    let stats = format!(
        "{{\"drew\":true,\"protocol\":\"{proto:?}\",\"medium\":\"{:?}\",\"terminal\":{:?},\"cols\":{},\"rows\":{},\"cellW\":{:.2},\"cellH\":{:.2},\"pxSource\":\"{}\",\"imageW\":{},\"imageH\":{},\"stageW\":{},\"stageH\":{},\"shownCols\":{},\"shownRows\":{},\"probeMs\":{:.1},\"firstFrameWrittenMs\":{:.1},\"firstFrameAckMs\":{},\"firstFrameParsedMs\":{},\"targetFps\":{fps},\"frames\":{shown},\"playedS\":{secs:.2},\"fps\":{:.1},\"lateFrames\":{late},\"droppedFrames\":{dropped},\"renderThreads\":{},\"renderMsP50\":{:.2},\"renderMsP99\":{:.2},\"writeMsP50\":{:.2},\"writeMsP99\":{:.2},\"bytesPerFrameMean\":{:.0},\"quit\":{quit}}}",
        pl.medium,
        pr.version,
        pr.cols,
        pr.rows,
        pr.cell_w,
        pr.cell_h,
        pr.px_source,
        pl.box_w,
        pl.box_h,
        pl.stage_w,
        pl.stage_h,
        pl.cols,
        pl.rows,
        pr.probe_ms,
        first_write.unwrap_or(0.0),
        first_ack.map(|v| format!("{v:.1}")).unwrap_or("null".into()),
        first_da.map(|v| format!("{v:.1}")).unwrap_or("null".into()),
        shown as f64 / secs,
        o.threads,
        percentile(&mut render_ms.clone(), 0.5),
        percentile(&mut render_ms, 0.99),
        percentile(&mut write_ms.clone(), 0.5),
        percentile(&mut write_ms, 0.99),
        sizes.iter().sum::<f64>() / sizes.len().max(1) as f64,
    );
    match &o.stats {
        Some(f) => std::fs::write(f, stats + "\n").map_err(|e| e.to_string())?,
        None => eprintln!("{stats}"),
    }
    Ok(EXIT_REQUESTED.load(Ordering::Relaxed) as i32)
}

#[derive(Default)]
struct Input {
    reply: Reply,
    text: Vec<u8>,
    first_ack: Option<f64>,
    first_da: Option<f64>,
    paused: bool,
    quit: bool,
}

#[derive(Default)]
enum Reply {
    #[default]
    Key,
    Escape(Instant),
    Csi(Instant),
    Attributes,
    Text { escaped: bool },
}

impl Input {
    fn handle(&mut self, c: u8, started: Instant, closing: bool) -> bool {
        if c == 0x03 {
            EXIT_REQUESTED.store(EXIT_INTERRUPTED, Ordering::Relaxed);
            self.quit = true;
            return true;
        }
        if self.reply_byte(c, started) {
            return false;
        }
        match c {
            _ if closing => true,
            b'q' => {
                self.quit = true;
                true
            }
            b' ' => {
                self.paused = !self.paused;
                false
            }
            _ => false,
        }
    }

    fn reply_byte(&mut self, c: u8, started: Instant) -> bool {
        match std::mem::take(&mut self.reply) {
            Reply::Escape(at) if c == b'[' => self.reply = Reply::Csi(at),
            Reply::Escape(_) if c == b'_' || c == b'P' => {
                self.text.clear();
                self.reply = Reply::Text { escaped: false };
            }
            Reply::Csi(_) if c == b'?' => self.reply = Reply::Attributes,
            Reply::Attributes => {
                if !(0x40..=0x7e).contains(&c) {
                    self.reply = Reply::Attributes;
                } else if c == b'c' && self.first_da.is_none() {
                    self.first_da = Some(ms(started));
                }
            }
            Reply::Text { escaped } => {
                if c == 0x07 || (escaped && c == b'\\') {
                    if self.first_ack.is_none() && (self.text.starts_with(b"Gi=1;OK") || self.text.starts_with(b"Gi=1,p=1;OK")) {
                        self.first_ack = Some(ms(started));
                    }
                } else {
                    if self.first_ack.is_none() && self.text.len() < 4096 {
                        self.text.push(c);
                    }
                    self.reply = Reply::Text { escaped: c == 0x1b };
                }
            }
            _ if c == 0x1b => self.reply = Reply::Escape(Instant::now()),
            _ => return false,
        }
        true
    }

    fn take_escape(&mut self, now: Instant) -> bool {
        if matches!(self.reply, Reply::Escape(at) | Reply::Csi(at) if now.duration_since(at) >= Duration::from_millis(30)) {
            self.reply = Reply::Key;
            return true;
        }
        false
    }
}

struct Audio {
    path: String,
    child: Option<std::process::Child>,
}

impl Audio {
    fn start(&mut self) {
        #[cfg(target_os = "macos")]
        {
            self.child = std::process::Command::new("afplay")
                .arg(&self.path)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .ok();
        }
    }
    fn stop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl Drop for Audio {
    fn drop(&mut self) {
        self.stop();
    }
}

fn audio_player(path: &str) -> Option<Audio> {
    std::path::Path::new(path).exists().then(|| Audio { path: path.to_string(), child: None })
}

#[cfg(all(test, unix))]
#[test]
fn audio_is_reaped_when_playback_unwinds() {
    let child = std::process::Command::new("sleep").arg("30").spawn().unwrap();
    let pid = child.id() as libc::pid_t;
    let result = std::panic::catch_unwind(|| {
        let _audio = Audio { path: String::new(), child: Some(child) };
        panic!("playback failed");
    });
    let remains = unsafe { libc::waitpid(pid, std::ptr::null_mut(), libc::WNOHANG) };
    if remains == 0 {
        unsafe {
            libc::kill(pid, libc::SIGKILL);
            libc::waitpid(pid, std::ptr::null_mut(), 0);
        }
    }
    assert!(result.is_err());
    assert_eq!(remains, -1, "the score process was not reaped");
}
