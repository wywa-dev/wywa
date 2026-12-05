mod audio;
mod card;
mod clip;
#[cfg(target_os = "linux")]
mod clip_linux;
#[cfg(target_os = "macos")]
mod clip_mac;
#[cfg(windows)]
mod clip_windows;
mod contact;
mod draw;
mod faststart;
mod field;
mod look;
mod mark;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod mp4;
mod pipeline;
mod recap;
mod share;
mod shape;
mod term;
mod text;
mod then_now;
#[cfg(target_os = "macos")]
mod vt;

#[cfg(target_os = "linux")]
use clip_linux as platform;
#[cfg(target_os = "macos")]
use clip_mac as platform;
#[cfg(windows)]
use clip_windows as platform;

use clip::{Clip, Layout, DURATION_MS};
use look::Look;
use recap::Recap;
use shape::Shape;
use std::io::Write;
use std::time::Instant;
use tiny_skia::Pixmap;

const USAGE: &str = "wywo-render <command> [options]

  clip  RECAP --out FILE.mp4 [--shape feed|vertical] [--audio SCORE.wav] [--cues FILE.json] [--kbps N] [--audio-kbps 160] [--threads N]
        macOS:  [--profile high|main|baseline] [--encoder auto|software]
        Linux:  --openh264 PATH (Cisco's libopenh264 2.7.0, checked against its SHA-256)
        14 s of H.264 video, about 10 Mbit/s and at most 19 MB. feed (default): 1080 x 1350 at 60 fps.
        vertical: 1008 x 1792 at 30 fps. VideoToolbox and AudioToolbox on macOS, Media Foundation on Windows,
        Cisco's OpenH264 with MP3 sound on Linux. Exit 4 with a reason when this machine has no clip encoder.
  cues  [--out FILE.json]
        the clip's storyboard as [{scene, startMs, endMs}], for the score
  cards RECAP --out-dir DIR
        card-1080x1920.png, card-1080x1350.png and card-1200x675.png, and then-and-now-<size>.png
        at the same sizes when three months qualify for the story's How your year changed
  play  RECAP [--stats FILE.json] [--fps 30] [--proto auto|kitty|iterm] [--medium auto|file|direct]
        [--max-height PX] [--threads N] [--audio SCORE.wav] [--exit-at-end]
        the clip in this terminal as pixels; exit 3 when the terminal cannot draw images
  probe [--out FILE.json]
        what this terminal answered, as JSON; exit 3 when it cannot draw images
  openh264
        Linux: Cisco's library for this architecture, as JSON {file, sha256, url, bytes}, for cli/ to download

  frame   RECAP --at MS [--out FILE.png] [--height PX]   one clip frame
  shots   RECAP --dir DIR                                 a frame of every beat and the three cards
  hashes  RECAP [--threads N]                             a hash of every clip frame
  bench   RECAP [--frames N] [--threads N]                render speed without encoding
  contact RECAP [--story DIR] --out FILE.png              both clips' frames beside the story's <beat>.png
  check   RECAP...                                        headline heights, the mark, what the fleet beat says, the cards' numbers and the then-and-now card's, per recap
  marks   RECAP... [--out FILE]                           each recap's constellation as JSON, as the story writes it

frame, shots, hashes, bench and check also take --shape feed|vertical (default: vertical).
Every command takes --look FILE (default: the look/constellation.json this binary was built with).
Share files are always made with personal text hidden. Exit codes: 0 done, 2 error, 3 no image protocol,
4 no clip on this system.";

struct Args {
    pos: Vec<String>,
    opts: Vec<(String, Option<String>)>,
}

const FLAGS: [&str; 1] = ["exit-at-end"];

impl Args {
    fn parse(raw: &[String]) -> Args {
        let (mut pos, mut opts) = (Vec::new(), Vec::new());
        let mut i = 0;
        while i < raw.len() {
            if let Some(k) = raw[i].strip_prefix("--") {
                if FLAGS.contains(&k) {
                    opts.push((k.to_string(), None));
                    i += 1;
                } else {
                    opts.push((k.to_string(), raw.get(i + 1).cloned()));
                    i += 2;
                }
            } else {
                pos.push(raw[i].clone());
                i += 1;
            }
        }
        Args { pos, opts }
    }
    fn get(&self, k: &str) -> Option<&str> {
        self.opts.iter().find(|(n, _)| n == k).and_then(|(_, v)| v.as_deref())
    }
    fn flag(&self, k: &str) -> bool {
        self.opts.iter().any(|(n, _)| n == k)
    }
    fn shape(&self, default: Shape) -> Result<Shape, String> {
        if self.flag("shape") {
            self.need("shape")?.parse()
        } else {
            Ok(default)
        }
    }
    fn opt_num(&self, k: &str) -> Result<Option<f64>, String> {
        self.get(k).map(|v| v.parse().map_err(|_| format!("--{k}: not a number: {v}"))).transpose()
    }
    fn num(&self, k: &str, default: f64) -> Result<f64, String> {
        match self.get(k) {
            Some(v) => v.parse().map_err(|_| format!("--{k}: not a number: {v}")),
            None => Ok(default),
        }
    }
    fn recap(&self) -> Result<Recap, String> {
        let p = self.pos.first().ok_or(format!("a recap file is required\n\n{USAGE}"))?;
        let mut r = Recap::load(p)?;
        r.hide_personal();
        Ok(r)
    }
    fn need(&self, k: &str) -> Result<&str, String> {
        self.get(k).ok_or(format!("--{k} is required"))
    }
}

fn main() {
    let started = Instant::now();
    let raw: Vec<String> = std::env::args().skip(1).collect();
    let hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        term::restore_after_panic();
        hook(info);
    }));
    let code = match raw.first() {
        None => {
            eprintln!("{USAGE}");
            2
        }
        Some(cmd) if cmd == "--help" || cmd == "-h" => {
            println!("{USAGE}");
            0
        }
        Some(cmd) => match run(cmd, &Args::parse(&raw[1..]), started) {
            Ok(c) => c,
            Err(e) => {
                eprintln!("wywo-render {cmd}: {e}");
                2
            }
        },
    };
    std::process::exit(code);
}

fn ms(t: Instant) -> f64 {
    t.elapsed().as_secs_f64() * 1000.0
}

fn default_threads() -> usize {
    std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(1, 8)
}

/// Writes next to `path` and renames, so a reader never sees half a file.
fn write_atomic(path: &str, bytes: &[u8]) -> Result<(), String> {
    let tmp = format!("{path}.part");
    std::fs::write(&tmp, bytes).map_err(|e| format!("{tmp}: {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("{path}: {e}"))
}

/// `clip` on a machine with no encoder the clip may use (`share`).
const EXIT_NO_CLIP: i32 = 4;

fn run(cmd: &str, a: &Args, started: Instant) -> Result<i32, String> {
    if cmd == "clip" {
        return make_clip(a);
    }
    let look = Look::load(a.get("look"))?;
    let threads = a.num("threads", default_threads() as f64)? as usize;
    match cmd {
        "cues" => match a.get("out") {
            Some(p) => write_atomic(p, clip::cues_json().as_bytes())?,
            None => println!("{}", clip::cues_json()),
        },
        "cards" => {
            let r = a.recap()?;
            let dir = a.need("out-dir")?;
            let layout_out = a.get("layout");
            std::fs::create_dir_all(dir).map_err(|e| format!("{dir}: {e}"))?;
            let t = Instant::now();
            let mut tasks: Vec<(card::Shape, bool)> = Vec::with_capacity(card::Shape::ALL.len() * 2);
            let has_then_now = then_now::year_of(&r).is_some();
            for shape in card::Shape::ALL {
                tasks.push((shape, false));
                if has_then_now {
                    tasks.push((shape, true));
                }
            }
            let workers = threads.max(1).min(tasks.len());
            let next = std::sync::atomic::AtomicUsize::new(0);
            type CardOut = Result<(Option<String>, Option<(&'static str, Vec<card::CardText>)>), String>;
            let results: Vec<std::sync::Mutex<Option<CardOut>>> = (0..tasks.len()).map(|_| std::sync::Mutex::new(None)).collect();
            std::thread::scope(|s| {
                for _ in 0..workers {
                    s.spawn(|| loop {
                        let idx = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        if idx >= tasks.len() {
                            break;
                        }
                        let (shape, is_then_now) = tasks[idx];
                        let out = if is_then_now {
                            match then_now::render(&r, &look, shape) {
                                Some(pix) => {
                                    let p = format!("{dir}/{}", then_now::file_name(shape));
                                    write_atomic(&p, &encode_png(&pix)).map(|()| (Some(p), None))
                                }
                                None => Ok((None, None)),
                            }
                        } else {
                            let (pix, texts) = card::render_with_layout(&r, &look, shape);
                            let p = format!("{dir}/{}", shape.file_name());
                            write_atomic(&p, &encode_png(&pix)).map(|()| (Some(p), Some((shape.key(), texts))))
                        };
                        *results[idx].lock().unwrap() = Some(out);
                    });
                }
            });
            let mut layouts = std::collections::BTreeMap::new();
            for slot in results {
                let (path, layout) = slot.into_inner().unwrap().unwrap()?;
                if let Some(p) = path {
                    eprintln!("{p}");
                }
                if let Some((key, texts)) = layout {
                    layouts.insert(key, texts);
                }
            }
            if let Some(p) = layout_out {
                let bytes = serde_json::to_vec_pretty(&layouts).map_err(|e| format!("{p}: {e}"))?;
                write_atomic(p, &bytes)?;
            }
            eprintln!("cards in {:.0} ms", ms(t));
        }
        "play" => {
            let r = a.recap()?;
            let o = term::Opts {
                fps: a.num("fps", Shape::Vertical.fps() as f64)?,
                proto: match a.get("proto") {
                    None | Some("auto") => None,
                    Some("kitty") => Some(term::Proto::Kitty),
                    Some("iterm") => Some(term::Proto::Iterm),
                    Some(o) => return Err(format!("--proto: {o}")),
                },
                medium: match a.get("medium") {
                    None | Some("auto") => None,
                    Some("file") => Some(term::Medium::File),
                    Some("direct") => Some(term::Medium::Direct),
                    Some(o) => return Err(format!("--medium: {o}")),
                },
                max_height: a.num("max-height", Layout::VERTICAL.stage_size().1 as f64)? as u32,
                threads: a.num("threads", 3.0)? as usize,
                stats: a.get("stats").map(String::from),
                exit_at_end: a.flag("exit-at-end"),
                audio: a.get("audio").map(String::from),
            };
            return term::play(&r, &look, &o, started);
        }
        #[cfg(target_os = "linux")]
        "openh264" => println!("{}", platform::download_json()?),
        "probe" => {
            let _raw = crossterm::terminal::enable_raw_mode();
            let rx = term::stdin_bytes();
            let p = term::probe(&rx, None, None);
            let _ = crossterm::terminal::disable_raw_mode();
            match a.get("out") {
                Some(f) => write_atomic(f, (term::probe_json(&p) + "\n").as_bytes())?,
                None => println!("{}", term::probe_json(&p)),
            }
            return Ok(if p.proto.is_some() { 0 } else { term::EXIT_NO_IMAGES });
        }
        "frame" => {
            let r = a.recap()?;
            let at = a.num("at", 0.0)? as f32;
            let shape = a.shape(Shape::Vertical)?;
            let (w, h) = shape.size();
            let h_out = a.num("height", h as f64)? as u32;
            let (w, h) = ((h_out as f64 * w as f64 / h as f64).round() as u32, h_out);
            let mut c = Clip::with_size(&r, &look, shape, (w, h));
            let mut pix = Pixmap::new(w, h).unwrap();
            c.frame(at, &mut pix);
            let bytes = encode_png_with(&pix, png::Compression::Fast);
            match a.get("out") {
                Some(p) => write_atomic(p, &bytes)?,
                None => std::io::stdout().write_all(&bytes).map_err(|e| e.to_string())?,
            }
        }
        "shots" => {
            let r = a.recap()?;
            let dir = a.need("dir")?;
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
            let shape = a.shape(Shape::Vertical)?;
            let (w, h) = shape.size();
            let mut c = Clip::new(&r, &look, shape);
            let mut pix = Pixmap::new(w, h).unwrap();
            for at in [0, 600, 1500, 3000, 4600, 5400, 6900, 8200, 8950, 10000, 10800, 13000, 13990] {
                c.frame(at as f32, &mut pix);
                write_atomic(&format!("{dir}/clip-{at:05}.png"), &encode_png(&pix))?;
            }
            for shape in card::Shape::ALL {
                write_atomic(&format!("{dir}/{}", shape.file_name()), &encode_png(&card::render(&r, &look, shape)))?;
                if let Some(pix) = then_now::render(&r, &look, shape) {
                    write_atomic(&format!("{dir}/{}", then_now::file_name(shape)), &encode_png(&pix))?;
                }
            }
            eprintln!("wrote shots to {dir}");
        }
        "hashes" => {
            let r = a.recap()?;
            let shape = a.shape(Shape::Vertical)?;
            let n = pipeline::frame_count(shape);
            let t = Instant::now();
            let mut all: u64 = 0xcbf29ce484222325;
            let stdout = std::io::stdout();
            let mut out = stdout.lock();
            pipeline::render_stream(&r, &look, shape, n, threads, pipeline::Out::Rgba, |i, buf| {
                let h = pipeline::hash(buf);
                all = (all ^ h).wrapping_mul(0x100000001b3);
                writeln!(out, "{i:05} {h:016x}")
            })
            .map_err(|e| e.to_string())?;
            writeln!(out, "all {all:016x}").map_err(|e| e.to_string())?;
            eprintln!("{n} frames hashed in {:.2} s on {threads} threads", ms(t) / 1000.0);
        }
        "bench" => {
            let r = a.recap()?;
            let shape = a.shape(Shape::Vertical)?;
            let frames = a.num("frames", pipeline::frame_count(shape) as f64)? as usize;
            let (w, h) = shape.size();
            let mut c = Clip::new(&r, &look, shape);
            let mut pix = Pixmap::new(w, h).unwrap();
            let one = (frames / 4).max(1);
            let mut times = Vec::with_capacity(one);
            for i in 0..one {
                let t = Instant::now();
                c.frame(pipeline::frame_time(i * 4, shape), &mut pix);
                times.push(ms(t));
            }
            times.sort_by(|a, b| a.total_cmp(b));
            eprintln!("one thread: {one} frames, p50 {:.1} ms, p99 {:.1} ms, max {:.1} ms", times[one / 2], times[(one * 99) / 100], times[one - 1]);
            let t = Instant::now();
            pipeline::render_stream(&r, &look, shape, frames, threads, pipeline::Out::I420, |_, _| Ok(())).map_err(|e| e.to_string())?;
            let s = ms(t) / 1000.0;
            eprintln!("{threads} threads: {frames} frames in {s:.2} s, {:.1} fps", frames as f64 / s);
        }
        "contact" => {
            let r = a.recap()?;
            let out = a.need("out")?;
            let sheet = contact::sheet(&r, &look, a.get("story"));
            write_atomic(out, &encode_png(&sheet))?;
            eprintln!("{out}");
        }
        "check" => {
            let shape = a.shape(Shape::Vertical)?;
            for p in &a.pos {
                let mut r = Recap::load(p)?;
                r.hide_personal();
                let c = Clip::new(&r, &look, shape);
                let (sky, fleet) = c.headline_sizes();
                let (sky_text, _, _) = clip::alone_headline(&r);
                let fleet_text = clip::peak_headline(&r);
                let scale = c.fonts.scale;
                let sky_px = measured_height(&sky_text, look.w_number, sky, scale);
                let fleet_px = fleet_text.as_ref().map(|t| measured_height(t, look.w_number, fleet, scale));
                let m = c.mark();
                let name = std::path::Path::new(p).file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
                println!(
                    "{name}\tsky {sky_text:>8} {sky_px:>4} px\tfleet {:>6} {:>4}\tmark {} stars {} lines{}\t{:016x}\tfleet says {}\tcards {}\tthen and now {}",
                    fleet_text.clone().unwrap_or("one".into()),
                    fleet_px.map(|v| format!("{v} px")).unwrap_or("-".into()),
                    m.stars.len(),
                    m.edges.len(),
                    if m.from == mark::From::Fleet { String::new() } else { format!(" ({})", m.from.name()) },
                    pipeline::hash(&{
                        let mut s = m.signature().into_bytes();
                        s.resize(s.len().div_ceil(8) * 8, 0);
                        s
                    }),
                    c.fleet_words(),
                    card::numbers(&r).join("; "),
                    then_now::summary(&r)
                );
            }
        }
        "marks" => {
            let mut all = Vec::new();
            for p in &a.pos {
                let mut r = Recap::load(p)?;
                r.hide_personal();
                let name = std::path::Path::new(p).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
                all.push(mark::Mark::build(&r).to_json(&name));
            }
            let text = format!("[\n{}\n]\n", all.join(",\n"));
            match a.get("out") {
                Some(p) => write_atomic(p, text.as_bytes())?,
                None => print!("{text}"),
            }
        }
        other => return Err(format!("unknown command {other}\n\n{USAGE}")),
    }
    Ok(0)
}

fn make_clip(a: &Args) -> Result<i32, String> {
    let o = share::Options {
        shape: a.shape(Shape::Feed)?,
        kbps: a.opt_num("kbps")?.map(|v| v as u32),
        audio_kbps: a.opt_num("audio-kbps")?.map(|v| v as u32),
        profile: a.get("profile").map(String::from),
        software: match a.get("encoder") {
            None | Some("auto") => false,
            Some("software") => true,
            Some(o) => return Err(format!("--encoder: {o} (auto or software)")),
        },
        openh264: a.get("openh264").map(String::from),
    };
    if let Err(reason) = platform::available(&o) {
        eprintln!("wywo-render clip: {reason}");
        return Ok(EXIT_NO_CLIP);
    }
    let look = Look::load(a.get("look"))?;
    let threads = a.num("threads", default_threads() as f64)? as usize;
    let r = a.recap()?;
    let out = a.need("out")?;
    let t = Instant::now();
    let pcm = match a.get("audio") {
        Some(w) => {
            let mut pcm = audio::read_wav(w)?;
            pcm.fit(DURATION_MS);
            Some(pcm)
        }
        None => None,
    };
    let tmp = format!("{out}.part");
    match platform::encode(&r, &look, threads, &o, pcm.as_ref(), &tmp) {
        Ok(done) => {
            if let Err(e) = faststart::moov_first_file(&tmp) {
                let _ = std::fs::remove_file(&tmp);
                return Err(e);
            }
            std::fs::rename(&tmp, out).map_err(|e| format!("{out}: {e}"))?;
            if let Some(c) = a.get("cues") {
                write_atomic(c, clip::cues_json().as_bytes())?;
            }
            eprintln!("{out}: {}, in {:.2} s", done.summary, ms(t) / 1000.0);
            Ok(0)
        }
        Err(stop) => {
            let _ = std::fs::remove_file(&tmp);
            match stop {
                share::Stop::Unavailable(reason) => {
                    eprintln!("wywo-render clip: {reason}");
                    Ok(EXIT_NO_CLIP)
                }
                share::Stop::Failed(e) => Err(e),
            }
        }
    }
}

/// Rows covered by the headline glyphs at the clip's raster scale.
fn measured_height(text: &str, weight: f32, size: f32, scale: f32) -> u32 {
    let mut f = text::Fonts::new(scale);
    let mut pix = Pixmap::new(1600, 600).unwrap();
    f.draw(&mut pix, &text::Style::new(weight, size).tabular(), text, 800.0, 450.0, text::Align::Center, tiny_skia::Color::WHITE);
    let w = pix.width() as usize;
    let rows: Vec<usize> = pix.data().chunks_exact(w * 4).enumerate().filter(|(_, row)| row.chunks_exact(4).any(|p| p[3] > 127)).map(|(y, _)| y).collect();
    match (rows.first(), rows.last()) {
        (Some(a), Some(b)) => (b - a + 1) as u32,
        _ => 0,
    }
}

/// PNG with fixed settings and no timestamps, so the same pixels give the same bytes.
pub fn encode_png(pix: &Pixmap) -> Vec<u8> {
    encode_png_with(pix, png::Compression::Balanced)
}

fn encode_png_with(pix: &Pixmap, compression: png::Compression) -> Vec<u8> {
    let mut rgb = Vec::with_capacity((pix.width() * pix.height() * 3) as usize);
    for px in pix.data().chunks_exact(4) {
        rgb.extend_from_slice(&px[..3]);
    }
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut out, pix.width(), pix.height());
        enc.set_color(png::ColorType::Rgb);
        enc.set_depth(png::BitDepth::Eight);
        enc.set_compression(compression);
        let mut w = enc.write_header().expect("png header");
        w.write_image_data(&rgb).expect("png data");
    }
    out
}
