//! The score's WAV in; AAC-LC from AudioToolbox on macOS, MP3 on Linux.

pub struct Pcm {
    pub rate: u32,
    pub channels: u16,
    /// Interleaved, in [-1, 1].
    pub samples: Vec<f32>,
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[derive(Clone, Copy, PartialEq)]
pub enum Codec {
    #[cfg_attr(target_os = "linux", allow(dead_code))]
    Aac,
    Mp3,
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
impl Codec {
    /// Samples in one packet.
    pub fn frame_len(self) -> u32 {
        match self {
            Codec::Aac => 1024,
            Codec::Mp3 => 1152,
        }
    }
}

/// Encoded audio, one packet per codec frame, with the encoder's priming taken off so packet 0 starts at clip time 0.
#[cfg(any(target_os = "macos", target_os = "linux"))]
pub struct Track {
    pub codec: Codec,
    pub rate: u32,
    pub channels: u16,
    pub packets: Vec<Vec<u8>>,
    pub kbps: u32,
}

fn u16le(b: &[u8], i: usize) -> u16 {
    u16::from_le_bytes([b[i], b[i + 1]])
}
fn u32le(b: &[u8], i: usize) -> u32 {
    u32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]])
}

/// RIFF WAVE with 16, 24 or 32-bit integer or 32-bit float samples, one or two channels.
pub fn read_wav(path: &str) -> Result<Pcm, String> {
    let b = std::fs::read(path).map_err(|e| format!("{path}: {e}"))?;
    if b.len() < 12 || &b[0..4] != b"RIFF" || &b[8..12] != b"WAVE" {
        return Err(format!("{path}: not a WAV file"));
    }
    let (mut fmt, mut data) = (None, None);
    let mut i = 12;
    while i + 8 <= b.len() {
        let id = &b[i..i + 4];
        let len = u32le(&b, i + 4) as usize;
        let body = i + 8;
        let end = (body + len).min(b.len());
        match id {
            b"fmt " if len >= 16 => fmt = Some((u16le(&b, body), u16le(&b, body + 2), u32le(&b, body + 4), u16le(&b, body + 14), if len >= 26 { u16le(&b, body + 24) } else { 0 })),
            b"data" => data = Some(&b[body..end]),
            _ => {}
        }
        i = body + len + (len & 1);
    }
    let (mut format, channels, rate, bits, sub) = fmt.ok_or(format!("{path}: no fmt chunk"))?;
    let data = data.ok_or(format!("{path}: no data chunk"))?;
    if format == 0xFFFE {
        format = sub;
    }
    if !(1..=2).contains(&channels) {
        return Err(format!("{path}: {channels} channels (1 or 2 supported)"));
    }
    let samples: Vec<f32> = match (format, bits) {
        (1, 16) => data.chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32768.0).collect(),
        (1, 24) => data.chunks_exact(3).map(|c| (((c[2] as i32) << 24 | (c[1] as i32) << 16 | (c[0] as i32) << 8) >> 8) as f32 / 8_388_608.0).collect(),
        (1, 32) => data.chunks_exact(4).map(|c| i32::from_le_bytes([c[0], c[1], c[2], c[3]]) as f32 / 2_147_483_648.0).collect(),
        (3, 32) => data.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect(),
        _ => return Err(format!("{path}: WAV format {format} with {bits}-bit samples is not supported")),
    };
    Ok(Pcm { rate, channels, samples })
}

impl Pcm {
    /// Exactly `ms` long: cut with a short fade, or padded with silence.
    pub fn fit(&mut self, ms: f32) {
        let ch = self.channels as usize;
        let frames = (self.rate as f64 * ms as f64 / 1000.0).round() as usize;
        let have = self.samples.len() / ch;
        if have > frames {
            self.samples.truncate(frames * ch);
            let fade = (self.rate as usize / 40).min(frames);
            for k in 0..fade {
                let g = k as f32 / fade as f32;
                for c in 0..ch {
                    self.samples[(frames - 1 - k) * ch + c] *= g;
                }
            }
        } else {
            self.samples.resize(frames * ch, 0.0);
        }
    }

    /// Drops the encoder's priming so decoded sample t lands at clip time t (an MP4 with no edit list).
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub fn skip(&self, frames: usize) -> Vec<f32> {
        let ch = self.channels as usize;
        let mut v = self.samples[(frames * ch).min(self.samples.len())..].to_vec();
        v.resize(self.samples.len(), 0.0);
        v
    }

    /// 16-bit samples, rounded, for encoders that take no floats.
    #[cfg(not(target_os = "macos"))]
    pub fn to_i16(samples: &[f32]) -> Vec<i16> {
        samples.iter().map(|&x| (x * 32767.0).round().clamp(-32768.0, 32767.0) as i16).collect()
    }
}

#[cfg(target_os = "linux")]
pub fn mp3(pcm: &Pcm, kbps: u32) -> Result<Track, String> {
    use audio2mp3_core::{Bitrate, EncoderConfig, Mp3Encoder};
    let bitrate = Bitrate::from_kbps(kbps as u16).map_err(|_| format!("MP3 at {kbps} kbit/s (64, 96, 128, 160, 192, 224, 256 or 320)"))?;
    let mut enc = Mp3Encoder::new(EncoderConfig { sample_rate: pcm.rate, channels: pcm.channels as u8, bitrate }).map_err(|e| format!("MP3 encoder: {e:?}"))?;
    let input = Pcm::to_i16(&pcm.skip(enc.delay_samples() as usize));
    let mut stream = Vec::new();
    enc.encode(&input, &mut stream).map_err(|e| format!("MP3 encoder: {e:?}"))?;
    enc.flush(&mut stream).map_err(|e| format!("MP3 encoder: {e:?}"))?;
    Ok(Track { codec: Codec::Mp3, rate: pcm.rate, channels: pcm.channels, packets: mp3_frames(&stream)?, kbps })
}

/// MPEG-1 Layer III frames, split on their headers: 144 x bit rate / sample rate bytes, plus padding.
#[cfg(target_os = "linux")]
fn mp3_frames(stream: &[u8]) -> Result<Vec<Vec<u8>>, String> {
    const KBPS: [u32; 15] = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
    const RATES: [u32; 3] = [44_100, 48_000, 32_000];
    let mut frames = Vec::new();
    let mut i = 0;
    while i + 4 <= stream.len() {
        let h = &stream[i..i + 4];
        let (bitrate, rate) = (KBPS.get((h[2] >> 4) as usize).copied().unwrap_or(0), RATES.get(((h[2] >> 2) & 3) as usize).copied().unwrap_or(0));
        if h[0] != 0xff || h[1] & 0xfe != 0xfa || bitrate == 0 || rate == 0 {
            return Err(format!("MP3 stream has no frame header at byte {i}"));
        }
        let len = (144 * bitrate * 1000 / rate + ((h[2] >> 1) & 1) as u32) as usize;
        frames.push(stream[i..(i + len).min(stream.len())].to_vec());
        i += len;
    }
    Ok(frames)
}

#[cfg(target_os = "macos")]
pub use mac::encode as aac;

#[cfg(target_os = "macos")]
mod mac {
    use super::{Codec, Pcm, Track};
    use std::ffi::c_void;

    #[repr(C)]
    #[derive(Default)]
    struct Asbd {
        sample_rate: f64,
        format_id: u32,
        format_flags: u32,
        bytes_per_packet: u32,
        frames_per_packet: u32,
        bytes_per_frame: u32,
        channels_per_frame: u32,
        bits_per_channel: u32,
        reserved: u32,
    }

    #[repr(C)]
    struct AudioBuffer {
        channels: u32,
        size: u32,
        data: *mut c_void,
    }

    #[repr(C)]
    struct AudioBufferList {
        count: u32,
        buffers: [AudioBuffer; 1],
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct PacketDesc {
        start: i64,
        variable_frames: u32,
        size: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct PrimeInfo {
        leading: u32,
        trailing: u32,
    }

    type Converter = *mut c_void;
    type InputProc = extern "C" fn(Converter, *mut u32, *mut AudioBufferList, *mut *mut PacketDesc, *mut c_void) -> i32;

    #[link(name = "AudioToolbox", kind = "framework")]
    extern "C" {
        fn AudioConverterNew(src: *const Asbd, dst: *const Asbd, out: *mut Converter) -> i32;
        fn AudioConverterSetProperty(c: Converter, id: u32, size: u32, data: *const c_void) -> i32;
        fn AudioConverterGetProperty(c: Converter, id: u32, size: *mut u32, data: *mut c_void) -> i32;
        fn AudioConverterFillComplexBuffer(c: Converter, input: InputProc, user: *mut c_void, packets: *mut u32, out: *mut AudioBufferList, descs: *mut PacketDesc) -> i32;
        fn AudioConverterDispose(c: Converter) -> i32;
    }

    const fn fourcc(s: &[u8; 4]) -> u32 {
        (s[0] as u32) << 24 | (s[1] as u32) << 16 | (s[2] as u32) << 8 | s[3] as u32
    }

    struct Feed {
        data: Vec<f32>,
        channels: u32,
        at: usize,
    }

    extern "C" fn feed(_: Converter, packets: *mut u32, list: *mut AudioBufferList, _: *mut *mut PacketDesc, user: *mut c_void) -> i32 {
        unsafe {
            let f = &mut *(user as *mut Feed);
            let ch = f.channels as usize;
            let left = (f.data.len() - f.at) / ch;
            let n = (*packets as usize).min(left).min(4096);
            *packets = n as u32;
            let b = &mut (*list).buffers[0];
            b.channels = f.channels;
            b.size = (n * ch * 4) as u32;
            b.data = f.data.as_mut_ptr().add(f.at) as *mut c_void;
            f.at += n * ch;
        }
        0
    }

    pub fn encode(pcm: &Pcm, kbps: u32) -> Result<Track, String> {
        let ch = pcm.channels as u32;
        let src = Asbd {
            sample_rate: pcm.rate as f64,
            format_id: fourcc(b"lpcm"),
            format_flags: 1 | 8,
            bytes_per_packet: 4 * ch,
            frames_per_packet: 1,
            bytes_per_frame: 4 * ch,
            channels_per_frame: ch,
            bits_per_channel: 32,
            reserved: 0,
        };
        let dst = Asbd { sample_rate: pcm.rate as f64, format_id: fourcc(b"aac "), frames_per_packet: 1024, channels_per_frame: ch, ..Default::default() };
        let mut conv: Converter = std::ptr::null_mut();
        let st = unsafe { AudioConverterNew(&src, &dst, &mut conv) };
        if st != 0 || conv.is_null() {
            return Err(format!("AudioToolbox: AudioConverterNew failed ({st})"));
        }
        let result = (|| {
            let quality: u32 = 0x7F;
            let rate: u32 = kbps * 1000;
            unsafe {
                AudioConverterSetProperty(conv, fourcc(b"cdqu"), 4, &quality as *const u32 as *const c_void);
                let st = AudioConverterSetProperty(conv, fourcc(b"brat"), 4, &rate as *const u32 as *const c_void);
                if st != 0 {
                    return Err(format!("AudioToolbox: bit rate {kbps} kbps refused ({st})"));
                }
            }
            let mut prime = PrimeInfo::default();
            let mut size = std::mem::size_of::<PrimeInfo>() as u32;
            unsafe { AudioConverterGetProperty(conv, fourcc(b"prim"), &mut size, &mut prime as *mut PrimeInfo as *mut c_void) };
            let mut max_packet: u32 = 0;
            let mut size = 4u32;
            unsafe { AudioConverterGetProperty(conv, fourcc(b"xops"), &mut size, &mut max_packet as *mut u32 as *mut c_void) };
            let max_packet = max_packet.max(1536) as usize;
            let mut f = Feed { data: pcm.skip(prime.leading as usize), channels: ch, at: 0 };
            let want = 32usize;
            let mut out = vec![0u8; max_packet * want];
            let mut descs = vec![PacketDesc::default(); want];
            let mut packets = Vec::new();
            loop {
                let mut list = AudioBufferList { count: 1, buffers: [AudioBuffer { channels: ch, size: out.len() as u32, data: out.as_mut_ptr() as *mut c_void }] };
                let mut n = want as u32;
                let st = unsafe { AudioConverterFillComplexBuffer(conv, feed, &mut f as *mut Feed as *mut c_void, &mut n, &mut list, descs.as_mut_ptr()) };
                if st != 0 {
                    return Err(format!("AudioToolbox: encode failed ({st})"));
                }
                if n == 0 {
                    break;
                }
                for d in &descs[..n as usize] {
                    let s = d.start as usize;
                    packets.push(out[s..s + d.size as usize].to_vec());
                }
            }
            Ok(Track { codec: Codec::Aac, rate: pcm.rate, channels: pcm.channels, packets, kbps })
        })();
        unsafe { AudioConverterDispose(conv) };
        result
    }
}
