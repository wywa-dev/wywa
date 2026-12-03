//! The clip on Linux: H.264 from Cisco's own OpenH264 binary, which Cisco licenses only when the person downloads
//! it from Cisco. This renderer never bundles or builds one: it loads the file given with `--openh264 PATH`,
//! after checking its SHA-256 against Cisco's. The sound is MP3, whose patents have expired.

use crate::audio::{self, Pcm};
use crate::look::Look;
use crate::mp4::{self, Sample, Video};
use crate::recap::Recap;
use crate::share::{fit, key_interval, Done, Options, Stop};
use openh264::encoder::{BitRate, Complexity, Encoder, EncoderConfig, FrameRate, IntraFramePeriod, Profile, RateControlMode, UsageType, VuiConfig};
use openh264::formats::YUVSlices;
use openh264::OpenH264API;
use sha2::{Digest, Sha256};

/// Cisco's OpenH264 2.7.0 release binaries, decompressed, as listed at
/// https://github.com/cisco/openh264/releases/tag/v2.7.0 with each file's `.signed.sha256.txt`,
/// and the size of the `.bz2` Cisco serves each one as.
const CISCO: [(&str, &str, &str, u32); 2] = [
    ("x86_64", "libopenh264-2.7.0-linux64.8.so", "1522f873a482923c5ec018a4415e1866898197528828c50f90fd300c94620df3", 628_667),
    ("aarch64", "libopenh264-2.7.0-linux-arm64.8.so", "9ac664b0154fd0868491c2a904397b8a05779874c0603b8b1f16ad15de1ffd82", 629_040),
];

/// This architecture's file as `cli/` downloads it from Cisco, after the person says yes.
pub fn download_json() -> Result<String, String> {
    let arch = std::env::consts::ARCH;
    let (_, name, sha, bz2) = CISCO.iter().find(|c| c.0 == arch).ok_or(format!("Cisco publishes no OpenH264 2.7.0 library for {arch}"))?;
    Ok(format!(r#"{{"file":"{name}","sha256":"{sha}","url":"https://ciscobinary.openh264.org/{name}.bz2","bytes":{bz2}}}"#))
}

fn verified(o: &Options) -> Result<&str, String> {
    let path = o.openh264.as_deref().ok_or("no H.264 encoder: the clip needs Cisco's OpenH264 2.7.0 library, given with --openh264 PATH")?;
    let arch = std::env::consts::ARCH;
    let (_, name, want, _) = CISCO.iter().find(|c| c.0 == arch).ok_or(format!("Cisco publishes no OpenH264 2.7.0 library for {arch}"))?;
    let bytes = std::fs::read(path).map_err(|e| format!("cannot read the OpenH264 library {path}: {e}"))?;
    let got: String = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
    if got != *want {
        return Err(format!("{path} is not Cisco's {name}: its SHA-256 is {got}"));
    }
    Ok(path)
}

pub fn available(o: &Options) -> Result<(), String> {
    verified(o).map(|_| ())
}

struct Cisco {
    size: (usize, usize),
    enc: Encoder,
    out: Vec<Sample>,
    params: Option<(Vec<u8>, Vec<u8>)>,
}

/// Splits an Annex B stream into NAL units without their start codes.
fn nal_units(data: &[u8]) -> Vec<&[u8]> {
    let mut starts = Vec::new();
    let mut i = 0;
    while i + 3 <= data.len() {
        if data[i] == 0 && data[i + 1] == 0 && data[i + 2] == 1 {
            starts.push(i + 3);
            i += 3;
        } else {
            i += 1;
        }
    }
    let mut out = Vec::new();
    for (k, &s) in starts.iter().enumerate() {
        let mut e = if k + 1 < starts.len() { starts[k + 1] - 3 } else { data.len() };
        while e > s && data[e - 1] == 0 {
            e -= 1;
        }
        if e > s {
            out.push(&data[s..e]);
        }
    }
    out
}

impl Video for Cisco {
    fn encode(&mut self, i420: &[u8], index: u64) -> Result<(), String> {
        let (w, h) = self.size;
        let (cw, ch) = (w.div_ceil(2), h.div_ceil(2));
        let (y, uv) = i420.split_at(w * h);
        let (u, v) = uv.split_at(cw * ch);
        let yuv = YUVSlices::new((y, u, v), (w, h), (w, cw, cw));
        let encode = |enc: &mut Encoder| enc.encode(&yuv).map(|b| b.to_vec()).map_err(|e| e.to_string());
        let bits = if index == 0 { quiet_stderr(|| encode(&mut self.enc)) } else { encode(&mut self.enc) }?;
        let (mut sps, mut pps, mut data, mut sync) = (None, None, Vec::new(), false);
        for nal in nal_units(&bits) {
            match nal[0] & 0x1f {
                7 => sps = Some(nal.to_vec()),
                8 => pps = Some(nal.to_vec()),
                t => {
                    sync |= t == 5;
                    data.extend_from_slice(&(nal.len() as u32).to_be_bytes());
                    data.extend_from_slice(nal);
                }
            }
        }
        if let (None, Some(s), Some(p)) = (&self.params, sps, pps) {
            self.params = Some((s, p));
        }
        self.out.push(Sample { index, sync, data });
        Ok(())
    }
    fn take(&mut self) -> Result<Vec<Sample>, String> {
        Ok(std::mem::take(&mut self.out))
    }
    fn finish(&mut self) -> Result<Vec<Sample>, String> {
        self.take()
    }
    fn params(&self) -> Option<(Vec<u8>, Vec<u8>)> {
        self.params.clone()
    }
}

pub fn encode(r: &Recap, look: &Look, threads: usize, o: &Options, pcm: Option<&Pcm>, out: &str) -> Result<Done, Stop> {
    let path = verified(o).map_err(Stop::Unavailable)?;
    let mp3 = pcm.map(|p| audio::mp3(p, o.audio_kbps.unwrap_or(160))).transpose()?;
    fit(o.kbps.unwrap_or(o.shape.kbps()), |kbps| {
        let config = EncoderConfig::new()
            .bitrate(BitRate::from_bps(kbps * 1000))
            .max_frame_rate(FrameRate::from_hz(o.shape.fps() as f32))
            .rate_control_mode(RateControlMode::Bitrate)
            .usage_type(UsageType::CameraVideoRealTime)
            .profile(Profile::Baseline)
            .complexity(Complexity::High)
            .intra_frame_period(IntraFramePeriod::from_num_frames(key_interval(o.shape)))
            .vui(VuiConfig::bt709())
            .skip_frames(false)
            .num_threads(1);
        let api = unsafe { OpenH264API::from_blob_path_unchecked(path) }.map_err(|e| Stop::Unavailable(format!("cannot load the OpenH264 library {path}: {e}")))?;
        let enc = Encoder::with_api_config(api, config).map_err(|e| e.to_string())?;
        let (w, h) = o.shape.size();
        let mut video = Cisco { enc, size: (w as usize, h as usize), out: Vec::new(), params: None };
        let rep = mp4::write(r, look, o.shape, threads, &mut video, mp3.as_ref(), out)?;
        let sound = mp3.as_ref().map(|a| format!("MP3 {} Hz x{} at {} kbit/s", a.rate, a.channels, a.kbps)).unwrap_or("none".into());
        Ok(rep.done(&format!("Cisco's OpenH264 2.7.0 H.264 Constrained Baseline at {kbps} kbit/s"), &sound))
    })
}

/// OpenH264 logs a rate-control warning while it initialises, before the crate sets its log level. Hides fd 2
/// for that call.
fn quiet_stderr<T>(f: impl FnOnce() -> T) -> T {
    extern "C" {
        fn dup(fd: i32) -> i32;
        fn dup2(from: i32, to: i32) -> i32;
        fn close(fd: i32) -> i32;
    }
    use std::os::fd::AsRawFd;
    let null = std::fs::OpenOptions::new().write(true).open("/dev/null");
    let saved = unsafe { dup(2) };
    if let (Ok(n), true) = (&null, saved >= 0) {
        unsafe { dup2(n.as_raw_fd(), 2) };
        let out = f();
        unsafe {
            dup2(saved, 2);
            close(saved);
        }
        out
    } else {
        f()
    }
}
