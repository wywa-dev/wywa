//! The clip as an MP4: H.264 from the platform's encoder (VideoToolbox, or Cisco's OpenH264 binary), AAC or MP3,
//! muxed by the pure-Rust `mp4` crate.

use crate::audio::{Codec, Track};
use crate::clip::DURATION_MS;
use crate::look::Look;
use crate::pipeline::{frame_count, hash, render_stream, Out};
use crate::recap::Recap;
use crate::share::Report;
use crate::shape::Shape;
use mp4::{AacConfig, AudioObjectType, AvcConfig, Bytes, ChannelConfig, FourCC, MediaConfig, Mp4Config, Mp4Sample, Mp4Writer, SampleFreqIndex, TrackConfig, TrackType};
use std::fs::File;
use crate::faststart::{box_size, u32_at};
use std::io::{self, BufWriter, Write};

const TIMESCALE: u32 = 60_000;

/// One frame's NAL units, each with a 4-byte length, as an MP4 sample holds them.
pub struct Sample {
    pub index: u64,
    pub sync: bool,
    pub data: Vec<u8>,
}

pub trait Video {
    /// Queues frame `index`: planar 4:2:0, BT.709 limited range.
    fn encode(&mut self, i420: &[u8], index: u64) -> Result<(), String>;
    /// The samples finished so far, in decode order, which is presentation order.
    fn take(&mut self) -> Result<Vec<Sample>, String>;
    /// Waits for every queued frame.
    fn finish(&mut self) -> Result<Vec<Sample>, String>;
    /// The SPS and PPS, once the first frame is out.
    fn params(&self) -> Option<(Vec<u8>, Vec<u8>)>;
}

fn brand(s: &str) -> FourCC {
    s.parse().unwrap()
}

fn freq_index(rate: u32) -> Result<SampleFreqIndex, String> {
    Ok(match rate {
        48000 => SampleFreqIndex::Freq48000,
        44100 => SampleFreqIndex::Freq44100,
        32000 => SampleFreqIndex::Freq32000,
        _ => return Err(format!("sample rate {rate} is not one the clip takes (48000 or 44100)")),
    })
}

struct Mux<'a> {
    w: Mp4Writer<BufWriter<File>>,
    audio: Option<&'a Track>,
    audio_next: usize,
    shape: Shape,
    video_written: u64,
    started: bool,
}

impl Mux<'_> {
    fn start(&mut self, sps: Vec<u8>, pps: Vec<u8>) -> Result<(), String> {
        let (w, h) = self.shape.size();
        self.w
            .add_track(&TrackConfig {
                track_type: TrackType::Video,
                timescale: TIMESCALE,
                language: "und".into(),
                media_conf: MediaConfig::AvcConfig(AvcConfig { width: w as u16, height: h as u16, seq_param_set: sps, pic_param_set: pps }),
            })
            .map_err(|e| e.to_string())?;
        if let Some(a) = self.audio {
            self.w
                .add_track(&TrackConfig {
                    track_type: TrackType::Audio,
                    timescale: a.rate,
                    language: "und".into(),
                    media_conf: MediaConfig::AacConfig(AacConfig {
                        bitrate: a.kbps * 1000,
                        profile: AudioObjectType::AacLowComplexity,
                        freq_index: freq_index(a.rate)?,
                        chan_conf: if a.channels == 1 { ChannelConfig::Mono } else { ChannelConfig::Stereo },
                    }),
                })
                .map_err(|e| e.to_string())?;
        }
        self.started = true;
        Ok(())
    }

    /// Audio packets that start before sample `until`, so the two tracks interleave.
    fn audio_until(&mut self, until: u64) -> Result<(), String> {
        let Some(a) = self.audio else { return Ok(()) };
        let n = a.codec.frame_len() as u64;
        while self.audio_next < a.packets.len() && (self.audio_next as u64) * n < until {
            let p = &a.packets[self.audio_next];
            self.w
                .write_sample(2, &Mp4Sample { start_time: self.audio_next as u64 * n, duration: a.codec.frame_len(), rendering_offset: 0, is_sync: true, bytes: Bytes::copy_from_slice(p) })
                .map_err(|e| e.to_string())?;
            self.audio_next += 1;
        }
        Ok(())
    }

    fn video(&mut self, video: &dyn Video, samples: Vec<Sample>) -> Result<(), String> {
        let fps = self.shape.fps();
        let frame_ticks = TIMESCALE / fps;
        for s in samples {
            if !self.started {
                let (sps, pps) = video.params().ok_or("the encoder gave no SPS and PPS")?;
                self.start(sps, pps)?;
            }
            if s.index != self.video_written {
                return Err(format!("the encoder returned frame {} where {} was due", s.index, self.video_written));
            }
            self.w
                .write_sample(1, &Mp4Sample { start_time: s.index * frame_ticks as u64, duration: frame_ticks, rendering_offset: 0, is_sync: s.sync, bytes: Bytes::from(s.data) })
                .map_err(|e| e.to_string())?;
            self.video_written += 1;
            if let Some(a) = self.audio {
                self.audio_until((s.index + 1) * a.rate as u64 / fps as u64)?;
            }
        }
        Ok(())
    }
}

/// Renders the whole clip through `video` and writes it to `out`. Frame hashes are taken from the I420 frames
/// before encoding.
pub fn write(r: &Recap, look: &Look, shape: Shape, threads: usize, video: &mut dyn Video, audio: Option<&Track>, out: &str) -> Result<Report, String> {
    let frames = frame_count(shape);
    let file = File::create(out).map_err(|e| format!("{out}: {e}"))?;
    let cfg = Mp4Config {
        major_brand: brand("isom"),
        minor_version: 512,
        compatible_brands: vec![brand("isom"), brand("iso2"), brand("avc1"), brand("mp41")],
        timescale: 1000,
    };
    let w = Mp4Writer::write_start(BufWriter::new(file), &cfg).map_err(|e| e.to_string())?;
    let mut mux = Mux { w, audio, shape, audio_next: 0, video_written: 0, started: false };
    let mut frames_hash: u64 = 0xcbf29ce484222325;
    render_stream(r, look, shape, frames, threads, Out::I420, |i, buf| {
        frames_hash = (frames_hash ^ hash(buf)).wrapping_mul(0x100000001b3);
        video.encode(buf, i as u64).map_err(io::Error::other)?;
        let done = video.take().map_err(io::Error::other)?;
        mux.video(video, done).map_err(io::Error::other)
    })
    .map_err(|e| e.to_string())?;
    let rest = video.finish()?;
    mux.video(video, rest)?;
    if mux.video_written != frames as u64 {
        return Err(format!("the encoder returned {} of {frames} frames", mux.video_written));
    }
    if let Some(a) = audio {
        mux.audio_until((DURATION_MS as f64 / 1000.0 * a.rate as f64) as u64)?;
    }
    mux.w.write_end().map_err(|e| e.to_string())?;
    mux.w.into_writer().flush().map_err(|e| format!("{out}: {e}"))?;
    if let Some(a) = audio.filter(|a| a.codec == Codec::Mp3) {
        mp3_esds(out, a.kbps * 1000)?;
    }
    let bytes = std::fs::metadata(out).map(|m| m.len()).unwrap_or(0);
    Ok(Report { frames, bytes, frames_hash })
}


/// The `esds` box under `[start, end)`, and the offsets of the boxes that hold it.
fn find_esds(f: &[u8], start: usize, end: usize, path: &mut Vec<usize>) -> Option<usize> {
    let mut i = start;
    while i + 8 <= end {
        let size = box_size(f, i, end);
        if size < 8 || i + size > end {
            return None;
        }
        let skip = match &f[i + 4..i + 8] {
            b"esds" => return Some(i),
            b"moov" | b"trak" | b"mdia" | b"minf" | b"stbl" => Some(8),
            b"stsd" => Some(16),
            b"mp4a" => Some(36),
            _ => None,
        };
        if let Some(skip) = skip {
            path.push(i);
            if let Some(e) = find_esds(f, i + skip, i + size, path) {
                return Some(e);
            }
            path.pop();
        }
        i += size;
    }
    None
}

/// The `mp4` crate writes every audio track as AAC. For MP3 this rewrites the track's `esds` as MPEG-4 Systems
/// gives it for MPEG-1 audio (object type 0x6B, no decoder-specific info) and fixes the sizes of the boxes round
/// it. It runs before `moov` moves in front of `mdat`, so no sample moves.
fn mp3_esds(path: &str, bitrate: u32) -> Result<(), String> {
    let mut f = std::fs::read(path).map_err(|e| format!("{path}: {e}"))?;
    let mut ancestors = Vec::new();
    let at = find_esds(&f, 0, f.len(), &mut ancestors).ok_or("the clip has no esds box to make MP3")?;
    let rate = bitrate.to_be_bytes();
    let mut esds = vec![0, 0, 0, 0, b'e', b's', b'd', b's', 0, 0, 0, 0, 0x03, 21, 0, 0, 0, 0x04, 13, 0x6b, 0x15, 0, 0, 0];
    esds.extend_from_slice(&rate);
    esds.extend_from_slice(&rate);
    esds.extend_from_slice(&[0x06, 1, 0x02]);
    let new_len = esds.len();
    esds[..4].copy_from_slice(&(new_len as u32).to_be_bytes());
    let old_len = u32_at(&f, at);
    f.splice(at..at + old_len, esds);
    for &a in &ancestors {
        let size = (u32_at(&f, a) as i64 + new_len as i64 - old_len as i64) as u32;
        f[a..a + 4].copy_from_slice(&size.to_be_bytes());
    }
    std::fs::write(path, f).map_err(|e| format!("{path}: {e}"))
}
