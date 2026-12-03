//! The clip on Windows: Media Foundation's H.264 and AAC encoders and its MP4 sink, which Microsoft licenses.
//! Media Foundation is loaded at run time from System32, so the binary still starts, and makes the cards, on an
//! N edition without the Media Feature Pack.

use crate::audio::Pcm;
use crate::look::Look;
use crate::pipeline::{frame_count, hash, render_stream, Out};
use crate::recap::Recap;
use crate::shape::Shape;
use crate::share::{fit, key_interval, Done, Options, Report, Stop};
use std::ffi::c_void;
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::ptr::null_mut;
use windows::core::{w, Interface, GUID, HRESULT, PCSTR, PCWSTR};
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::System::Com::{CoInitializeEx, CoTaskMemFree, COINIT_MULTITHREADED};
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32};

const TICKS_PER_SECOND: i64 = 10_000_000;
const MISSING: &str = "Media Foundation's H.264 and AAC encoders are missing on this Windows; an N edition needs the Media Feature Pack";

/// What `GetProcAddress` returns, before it is cast to the entry point's real type.
type Proc = unsafe extern "system" fn() -> isize;
type Startup = unsafe extern "system" fn(u32, u32) -> HRESULT;
type Shutdown = unsafe extern "system" fn() -> HRESULT;
type CreateAttributes = unsafe extern "system" fn(*mut *mut c_void, u32) -> HRESULT;
type CreateObject = unsafe extern "system" fn(*mut *mut c_void) -> HRESULT;
type CreateMemoryBuffer = unsafe extern "system" fn(u32, *mut *mut c_void) -> HRESULT;
type EnumEx = unsafe extern "system" fn(GUID, u32, *const MFT_REGISTER_TYPE_INFO, *const MFT_REGISTER_TYPE_INFO, *mut *mut *mut c_void, *mut u32) -> HRESULT;
type CreateSinkWriter = unsafe extern "system" fn(PCWSTR, *mut c_void, *mut c_void, *mut *mut c_void) -> HRESULT;

/// The Media Foundation entry points this module calls, looked up by name rather than imported.
struct Mf {
    shutdown: Shutdown,
    attributes: CreateAttributes,
    media_type: CreateObject,
    sample: CreateObject,
    buffer: CreateMemoryBuffer,
    enum_ex: EnumEx,
    sink_writer: CreateSinkWriter,
}

fn check(r: HRESULT, what: &str) -> Result<(), String> {
    if r.is_ok() {
        Ok(())
    } else {
        Err(format!("Media Foundation: {what} failed ({:#010x})", r.0 as u32))
    }
}

fn failed(what: &'static str) -> impl Fn(windows::core::Error) -> String {
    move |e| format!("Media Foundation: {what} failed ({:#010x}, {})", e.code().0 as u32, e.message())
}

impl Mf {
    /// Loads Media Foundation and starts it, or says why this Windows cannot.
    fn start() -> Result<Mf, String> {
        unsafe {
            let plat = LoadLibraryExW(w!("mfplat.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32).map_err(|_| MISSING.to_string())?;
            let rw = LoadLibraryExW(w!("mfreadwrite.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32).map_err(|_| MISSING.to_string())?;
            let find = |m, name: &[u8]| GetProcAddress(m, PCSTR(name.as_ptr())).ok_or(MISSING.to_string());
            let startup = std::mem::transmute::<Proc, Startup>(find(plat, b"MFStartup\0")?);
            let mf = Mf {
                shutdown: std::mem::transmute::<Proc, Shutdown>(find(plat, b"MFShutdown\0")?),
                attributes: std::mem::transmute::<Proc, CreateAttributes>(find(plat, b"MFCreateAttributes\0")?),
                media_type: std::mem::transmute::<Proc, CreateObject>(find(plat, b"MFCreateMediaType\0")?),
                sample: std::mem::transmute::<Proc, CreateObject>(find(plat, b"MFCreateSample\0")?),
                buffer: std::mem::transmute::<Proc, CreateMemoryBuffer>(find(plat, b"MFCreateMemoryBuffer\0")?),
                enum_ex: std::mem::transmute::<Proc, EnumEx>(find(plat, b"MFTEnumEx\0")?),
                sink_writer: std::mem::transmute::<Proc, CreateSinkWriter>(find(rw, b"MFCreateSinkWriterFromURL\0")?),
            };
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            check(startup(MF_VERSION, MFSTARTUP_FULL), "MFStartup").map_err(|_| MISSING.to_string())?;
            Ok(mf)
        }
    }

    /// Whether an encoder of `category` makes `subtype`, hardware or software.
    fn has_encoder(&self, category: GUID, major: GUID, subtype: GUID) -> bool {
        let output = MFT_REGISTER_TYPE_INFO { guidMajorType: major, guidSubtype: subtype };
        let (mut list, mut count) = (null_mut(), 0u32);
        let flags = (MFT_ENUM_FLAG_SYNCMFT.0 | MFT_ENUM_FLAG_ASYNCMFT.0 | MFT_ENUM_FLAG_HARDWARE.0 | MFT_ENUM_FLAG_SORTANDFILTER.0) as u32;
        let r = unsafe { (self.enum_ex)(category, flags, std::ptr::null(), &output, &mut list, &mut count) };
        if !list.is_null() {
            unsafe {
                for i in 0..count as usize {
                    drop(windows::core::IUnknown::from_raw(*list.add(i)));
                }
                CoTaskMemFree(Some(list as *const c_void));
            }
        }
        r.is_ok() && count > 0
    }

    fn attributes(&self, n: u32) -> Result<IMFAttributes, String> {
        let mut p = null_mut();
        check(unsafe { (self.attributes)(&mut p, n) }, "MFCreateAttributes")?;
        Ok(unsafe { IMFAttributes::from_raw(p) })
    }

    fn media_type(&self) -> Result<IMFMediaType, String> {
        let mut p = null_mut();
        check(unsafe { (self.media_type)(&mut p) }, "MFCreateMediaType")?;
        Ok(unsafe { IMFMediaType::from_raw(p) })
    }

    fn sample(&self, data: &[u8], time: i64, duration: i64) -> Result<IMFSample, String> {
        let (mut b, mut s) = (null_mut(), null_mut());
        check(unsafe { (self.buffer)(data.len() as u32, &mut b) }, "MFCreateMemoryBuffer")?;
        check(unsafe { (self.sample)(&mut s) }, "MFCreateSample")?;
        unsafe {
            let (buffer, sample) = (IMFMediaBuffer::from_raw(b), IMFSample::from_raw(s));
            let mut at = null_mut();
            buffer.Lock(&mut at, None, None).map_err(failed("locking a buffer"))?;
            std::ptr::copy_nonoverlapping(data.as_ptr(), at, data.len());
            buffer.Unlock().map_err(failed("unlocking a buffer"))?;
            buffer.SetCurrentLength(data.len() as u32).map_err(failed("a buffer's length"))?;
            sample.AddBuffer(&buffer).map_err(failed("adding a buffer"))?;
            sample.SetSampleTime(time).map_err(failed("a sample's time"))?;
            sample.SetSampleDuration(duration).map_err(failed("a sample's duration"))?;
            Ok(sample)
        }
    }
}

impl Drop for Mf {
    fn drop(&mut self) {
        unsafe {
            let _ = (self.shutdown)();
        }
    }
}

pub fn available(_: &Options) -> Result<(), String> {
    let mf = Mf::start()?;
    let video = mf.has_encoder(MFT_CATEGORY_VIDEO_ENCODER, MFMediaType_Video, MFVideoFormat_H264);
    let audio = mf.has_encoder(MFT_CATEGORY_AUDIO_ENCODER, MFMediaType_Audio, MFAudioFormat_AAC);
    if video && audio {
        Ok(())
    } else {
        Err(MISSING.into())
    }
}

/// BT.709 limited range, as the renderer's I420 is.
fn bt709(t: &IMFMediaType) -> windows::core::Result<()> {
    unsafe {
        t.SetUINT32(&MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709.0 as u32)?;
        t.SetUINT32(&MF_MT_VIDEO_PRIMARIES, MFVideoPrimaries_BT709.0 as u32)?;
        t.SetUINT32(&MF_MT_TRANSFER_FUNCTION, MFVideoTransFunc_709.0 as u32)?;
        t.SetUINT32(&MF_MT_VIDEO_NOMINAL_RANGE, MFNominalRange_16_235.0 as u32)
    }
}

fn video_type(mf: &Mf, subtype: GUID, shape: Shape) -> Result<IMFMediaType, String> {
    let (w, h) = shape.size();
    let t = mf.media_type()?;
    unsafe {
        t.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video).map_err(failed("a video type"))?;
        t.SetGUID(&MF_MT_SUBTYPE, &subtype).map_err(failed("a video type"))?;
        t.SetUINT64(&MF_MT_FRAME_SIZE, (w as u64) << 32 | h as u64).map_err(failed("the frame size"))?;
        t.SetUINT64(&MF_MT_FRAME_RATE, (shape.fps() as u64) << 32 | 1).map_err(failed("the frame rate"))?;
        t.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, 1 << 32 | 1).map_err(failed("the pixel aspect ratio"))?;
        t.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32).map_err(failed("progressive frames"))?;
    }
    bt709(&t).map_err(failed("BT.709"))?;
    Ok(t)
}

fn audio_type(mf: &Mf, subtype: GUID, pcm: &Pcm, bytes_per_second: u32) -> Result<IMFMediaType, String> {
    let t = mf.media_type()?;
    unsafe {
        t.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Audio).map_err(failed("an audio type"))?;
        t.SetGUID(&MF_MT_SUBTYPE, &subtype).map_err(failed("an audio type"))?;
        t.SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE, 16).map_err(failed("16-bit audio"))?;
        t.SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND, pcm.rate).map_err(failed("the sample rate"))?;
        t.SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS, pcm.channels as u32).map_err(failed("the channels"))?;
        t.SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND, bytes_per_second).map_err(failed("the audio rate"))?;
        if subtype == MFAudioFormat_PCM {
            t.SetUINT32(&MF_MT_AUDIO_BLOCK_ALIGNMENT, 2 * pcm.channels as u32).map_err(failed("the block alignment"))?;
        }
    }
    Ok(t)
}

/// The rates Media Foundation's AAC encoder takes, in bytes a second: 96, 128, 160 or 192 kbit/s.
fn aac_bytes_per_second(kbps: u32) -> u32 {
    [12_000u32, 16_000, 20_000, 24_000].into_iter().min_by_key(|b| (*b as i64 - kbps as i64 * 125).abs()).unwrap()
}

fn frame_time(i: usize, shape: Shape) -> i64 {
    let fps = shape.fps() as i64;
    (i as i64 * TICKS_PER_SECOND + fps / 2) / fps
}

struct Settings {
    shape: Shape,
    kbps: u32,
    audio_kbps: u32,
    /// Lets the sink writer pick a hardware encoder. Some need a Direct3D device this module does not give them.
    hardware: bool,
}

fn write(r: &Recap, look: &Look, threads: usize, mf: &Mf, o: &Settings, pcm: Option<&Pcm>, out: &str) -> Result<Report, Stop> {
    let kbps = o.kbps;
    let (w, h) = o.shape.size();
    let path: Vec<u16> = std::path::absolute(out).map_err(|e| format!("{out}: {e}"))?.as_os_str().encode_wide().chain([0]).collect();
    let attrs = mf.attributes(3)?;
    let writer = unsafe {
        attrs.SetUINT32(&MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, o.hardware as u32).map_err(failed("hardware encoders"))?;
        attrs.SetUINT32(&MF_SINK_WRITER_DISABLE_THROTTLING, 1).map_err(failed("no throttling"))?;
        attrs.SetGUID(&MF_TRANSCODE_CONTAINERTYPE, &MFTranscodeContainerType_MPEG4).map_err(failed("an MP4 container"))?;
        let mut p = null_mut();
        check((mf.sink_writer)(PCWSTR(path.as_ptr()), null_mut(), attrs.as_raw(), &mut p), "MFCreateSinkWriterFromURL")?;
        IMFSinkWriter::from_raw(p)
    };
    let encoder_setup = |step| move |e: windows::core::Error| {
        let missing = e.code() == MF_E_TOPO_CODEC_NOT_FOUND;
        let reason = failed(step)(e);
        if missing { Stop::Unavailable(reason) } else { Stop::Failed(reason) }
    };

    let h264 = video_type(mf, MFVideoFormat_H264, o.shape)?;
    let nv12 = video_type(mf, MFVideoFormat_NV12, o.shape)?;
    let params = mf.attributes(4)?;
    unsafe {
        h264.SetUINT32(&MF_MT_AVG_BITRATE, kbps * 1000).map_err(failed("the bit rate"))?;
        h264.SetUINT32(&MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_High.0 as u32).map_err(failed("High profile"))?;
        nv12.SetUINT32(&MF_MT_DEFAULT_STRIDE, w).map_err(failed("the stride"))?;
        params.SetUINT32(&CODECAPI_AVEncCommonRateControlMode, eAVEncCommonRateControlMode_CBR.0 as u32).map_err(failed("constant bit rate"))?;
        params.SetUINT32(&CODECAPI_AVEncCommonMeanBitRate, kbps * 1000).map_err(failed("the bit rate"))?;
        params.SetUINT32(&CODECAPI_AVEncMPVGOPSize, key_interval(o.shape)).map_err(failed("the key frame interval"))?;
        params.SetUINT32(&CODECAPI_AVEncMPVDefaultBPictureCount, 0).map_err(failed("no B frames"))?;
    }
    let video = unsafe { writer.AddStream(&h264) }.map_err(encoder_setup("adding the H.264 output stream"))?;
    unsafe { writer.SetInputMediaType(video, &nv12, &params) }.map_err(encoder_setup("setting the H.264 encoder input"))?;

    let audio = match pcm {
        Some(p) => {
            let aac = audio_type(mf, MFAudioFormat_AAC, p, aac_bytes_per_second(o.audio_kbps))?;
            let raw = audio_type(mf, MFAudioFormat_PCM, p, p.rate * 2 * p.channels as u32)?;
            let a = unsafe { writer.AddStream(&aac) }.map_err(encoder_setup("adding the AAC output stream"))?;
            unsafe { writer.SetInputMediaType(a, &raw, None) }.map_err(encoder_setup("setting the AAC encoder input"))?;
            Some((a, p, Pcm::to_i16(&p.samples)))
        }
        None => None,
    };
    unsafe { writer.BeginWriting() }.map_err(failed("starting to write"))?;

    let frames = frame_count(o.shape);
    let mut frames_hash: u64 = 0xcbf29ce484222325;
    let mut audio_next = 0usize;
    let mut nv12_frame = vec![0u8; w as usize * h as usize * 3 / 2];
    let mut write_audio = |until: i64| -> Result<(), String> {
        let Some((stream, p, pcm16)) = &audio else { return Ok(()) };
        let stream = *stream;
        let ch = p.channels as usize;
        let total = pcm16.len() / ch;
        while audio_next < total && (audio_next as i64 * TICKS_PER_SECOND / p.rate as i64) < until {
            let n = 1024.min(total - audio_next);
            let bytes: Vec<u8> = pcm16[audio_next * ch..(audio_next + n) * ch].iter().flat_map(|s| s.to_le_bytes()).collect();
            let t = audio_next as i64 * TICKS_PER_SECOND / p.rate as i64;
            let d = (audio_next + n) as i64 * TICKS_PER_SECOND / p.rate as i64 - t;
            let s = mf.sample(&bytes, t, d)?;
            unsafe { writer.WriteSample(stream, &s) }.map_err(failed("writing audio"))?;
            audio_next += n;
        }
        Ok(())
    };
    render_stream(r, look, o.shape, frames, threads, Out::I420, |i, buf| {
        frames_hash = (frames_hash ^ hash(buf)).wrapping_mul(0x100000001b3);
        to_nv12(buf, &mut nv12_frame, w as usize, h as usize);
        let (t, next) = (frame_time(i, o.shape), frame_time(i + 1, o.shape));
        let s = mf.sample(&nv12_frame, t, next - t).map_err(io::Error::other)?;
        unsafe { writer.WriteSample(video, &s) }.map_err(|e| io::Error::other(failed("writing video")(e)))?;
        write_audio(next).map_err(io::Error::other)
    })
    .map_err(|e| e.to_string())?;
    write_audio(i64::MAX)?;
    unsafe { writer.Finalize() }.map_err(failed("finishing the MP4"))?;
    drop(writer);
    let bytes = std::fs::metadata(out).map(|m| m.len()).unwrap_or(0);
    Ok(Report { frames, bytes, frames_hash })
}

fn to_nv12(i420: &[u8], out: &mut [u8], w: usize, h: usize) {
    let (cw, ch) = (w / 2, h / 2);
    out[..w * h].copy_from_slice(&i420[..w * h]);
    let (u, v) = i420[w * h..].split_at(cw * ch);
    for (k, pair) in out[w * h..].chunks_exact_mut(2).enumerate() {
        pair[0] = u[k];
        pair[1] = v[k];
    }
}

pub fn encode(r: &Recap, look: &Look, threads: usize, o: &Options, pcm: Option<&Pcm>, out: &str) -> Result<Done, Stop> {
    let mf = Mf::start().map_err(Stop::Unavailable)?;
    let audio_kbps = o.audio_kbps.unwrap_or(160);
    let mut hardware = true;
    fit(o.kbps.unwrap_or(o.shape.kbps()), |kbps| {
        let w = match write(r, look, threads, &mf, &Settings { shape: o.shape, kbps, audio_kbps, hardware }, pcm, out) {
            Err(first) if hardware => {
                let first_reason = match &first {
                    Stop::Failed(e) | Stop::Unavailable(e) => e,
                };
                eprintln!("wywo-render clip: {first_reason}; encoding without hardware encoders");
                hardware = false;
                write(r, look, threads, &mf, &Settings { shape: o.shape, kbps, audio_kbps, hardware }, pcm, out)
                    .map_err(|second| match (first, second) {
                        (Stop::Unavailable(a), Stop::Unavailable(b)) => {
                            Stop::Unavailable(format!("hardware-enabled encode: {a}; software encode: {b}"))
                        }
                        (Stop::Failed(a) | Stop::Unavailable(a), Stop::Failed(b) | Stop::Unavailable(b)) => {
                            Stop::Failed(format!("hardware-enabled encode: {a}; software encode: {b}"))
                        }
                    })?
            }
            other => other?,
        };
        let sound = pcm.map(|p| format!("AAC {} Hz x{} at {} kbit/s", p.rate, p.channels, aac_bytes_per_second(audio_kbps) / 125)).unwrap_or("none".into());
        Ok(w.done(&format!("Media Foundation H.264 High at {kbps} kbit/s"), &sound))
    })
}
