//! H.264 from VideoToolbox, the encoder macOS ships. Frames go in as I420 and
//! come out as MP4 samples (4-byte length-prefixed NAL units) with the SPS and
//! PPS kept aside for the avcC box. No frame reordering, so decode order is
//! presentation order and the samples need no composition offsets.

use crate::mp4::{Sample, Video};
use crate::shape::Shape;
use crate::share::key_interval;
use std::ffi::c_void;
use std::sync::Mutex;

type CFTypeRef = *const c_void;
type OSStatus = i32;

#[repr(C)]
#[derive(Clone, Copy)]
struct CMTime {
    value: i64,
    timescale: i32,
    flags: u32,
    epoch: i64,
}

const TIME_VALID: u32 = 1;
const INVALID_TIME: CMTime = CMTime { value: 0, timescale: 0, flags: 0, epoch: 0 };
const AVC1: u32 = u32::from_be_bytes(*b"avc1");
const NV12_VIDEO_RANGE: u32 = u32::from_be_bytes(*b"420v");
const CF_SINT32: isize = 3;
const CF_FLOAT64: isize = 6;
const FRAME_DROPPED: u32 = 1 << 1;
#[repr(C)]
struct Opaque {
    _p: [u8; 0],
}

type OutputCallback = extern "C" fn(*mut c_void, *mut c_void, OSStatus, u32, *mut c_void);

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    static kCFTypeDictionaryKeyCallBacks: Opaque;
    static kCFTypeDictionaryValueCallBacks: Opaque;
    static kCFTypeArrayCallBacks: Opaque;
    static kCFBooleanTrue: CFTypeRef;
    static kCFBooleanFalse: CFTypeRef;
    fn CFDictionaryCreate(a: CFTypeRef, keys: *const CFTypeRef, values: *const CFTypeRef, n: isize, kcb: *const Opaque, vcb: *const Opaque) -> CFTypeRef;
    fn CFDictionaryGetValue(d: CFTypeRef, key: CFTypeRef) -> CFTypeRef;
    fn CFNumberCreate(a: CFTypeRef, ty: isize, v: *const c_void) -> CFTypeRef;
    fn CFArrayCreate(a: CFTypeRef, values: *const CFTypeRef, n: isize, cb: *const Opaque) -> CFTypeRef;
    fn CFArrayGetCount(a: CFTypeRef) -> isize;
    fn CFArrayGetValueAtIndex(a: CFTypeRef, i: isize) -> CFTypeRef;
    fn CFBooleanGetValue(b: CFTypeRef) -> u8;
    fn CFRelease(o: CFTypeRef);
}

#[link(name = "CoreVideo", kind = "framework")]
extern "C" {
    static kCVPixelBufferPixelFormatTypeKey: CFTypeRef;
    static kCVPixelBufferWidthKey: CFTypeRef;
    static kCVPixelBufferHeightKey: CFTypeRef;
    static kCVPixelBufferIOSurfacePropertiesKey: CFTypeRef;
    static kCVImageBufferColorPrimaries_ITU_R_709_2: CFTypeRef;
    static kCVImageBufferTransferFunction_ITU_R_709_2: CFTypeRef;
    static kCVImageBufferYCbCrMatrix_ITU_R_709_2: CFTypeRef;
    fn CVPixelBufferPoolCreatePixelBuffer(a: CFTypeRef, pool: *mut c_void, out: *mut *mut c_void) -> i32;
    fn CVPixelBufferCreate(a: CFTypeRef, w: usize, h: usize, format: u32, attrs: CFTypeRef, out: *mut *mut c_void) -> i32;
    fn CVPixelBufferLockBaseAddress(pb: *mut c_void, flags: u64) -> i32;
    fn CVPixelBufferUnlockBaseAddress(pb: *mut c_void, flags: u64) -> i32;
    fn CVPixelBufferGetBaseAddressOfPlane(pb: *mut c_void, plane: usize) -> *mut u8;
    fn CVPixelBufferGetBytesPerRowOfPlane(pb: *mut c_void, plane: usize) -> usize;
}

#[link(name = "CoreMedia", kind = "framework")]
extern "C" {
    static kCMSampleAttachmentKey_NotSync: CFTypeRef;
    fn CMSampleBufferGetDataBuffer(s: *mut c_void) -> *mut c_void;
    fn CMBlockBufferGetDataLength(b: *mut c_void) -> usize;
    fn CMBlockBufferCopyDataBytes(b: *mut c_void, offset: usize, len: usize, dst: *mut c_void) -> OSStatus;
    fn CMSampleBufferGetFormatDescription(s: *mut c_void) -> *mut c_void;
    fn CMVideoFormatDescriptionGetH264ParameterSetAtIndex(d: *mut c_void, i: usize, ptr: *mut *const u8, size: *mut usize, count: *mut usize, nal_len: *mut i32) -> OSStatus;
    fn CMSampleBufferGetSampleAttachmentsArray(s: *mut c_void, create: u8) -> CFTypeRef;
    fn CMSampleBufferGetPresentationTimeStamp(s: *mut c_void) -> CMTime;
}

#[link(name = "VideoToolbox", kind = "framework")]
extern "C" {
    static kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder: CFTypeRef;
    static kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder: CFTypeRef;
    static kVTCompressionPropertyKey_ProfileLevel: CFTypeRef;
    static kVTProfileLevel_H264_High_AutoLevel: CFTypeRef;
    static kVTProfileLevel_H264_Main_AutoLevel: CFTypeRef;
    static kVTProfileLevel_H264_Baseline_AutoLevel: CFTypeRef;
    static kVTCompressionPropertyKey_H264EntropyMode: CFTypeRef;
    static kVTH264EntropyMode_CABAC: CFTypeRef;
    static kVTCompressionPropertyKey_RealTime: CFTypeRef;
    static kVTCompressionPropertyKey_AllowFrameReordering: CFTypeRef;
    static kVTCompressionPropertyKey_AverageBitRate: CFTypeRef;
    static kVTCompressionPropertyKey_DataRateLimits: CFTypeRef;
    static kVTCompressionPropertyKey_MaxKeyFrameInterval: CFTypeRef;
    static kVTCompressionPropertyKey_ExpectedFrameRate: CFTypeRef;
    static kVTCompressionPropertyKey_ColorPrimaries: CFTypeRef;
    static kVTCompressionPropertyKey_TransferFunction: CFTypeRef;
    static kVTCompressionPropertyKey_YCbCrMatrix: CFTypeRef;
    fn VTCompressionSessionCreate(a: CFTypeRef, w: i32, h: i32, codec: u32, spec: CFTypeRef, src: CFTypeRef, ca: CFTypeRef, cb: OutputCallback, refcon: *mut c_void, out: *mut *mut c_void) -> OSStatus;
    fn VTSessionSetProperty(s: *mut c_void, key: CFTypeRef, value: CFTypeRef) -> OSStatus;
    fn VTSessionCopyProperty(s: *mut c_void, key: CFTypeRef, a: CFTypeRef, out: *mut c_void) -> OSStatus;
    fn VTCompressionSessionPrepareToEncodeFrames(s: *mut c_void) -> OSStatus;
    fn VTCompressionSessionGetPixelBufferPool(s: *mut c_void) -> *mut c_void;
    fn VTCompressionSessionEncodeFrame(s: *mut c_void, img: *mut c_void, pts: CMTime, dur: CMTime, props: CFTypeRef, frame_refcon: *mut c_void, flags_out: *mut u32) -> OSStatus;
    fn VTCompressionSessionCompleteFrames(s: *mut c_void, until: CMTime) -> OSStatus;
    fn VTCompressionSessionInvalidate(s: *mut c_void);
}

/// A CoreFoundation object this module created, released on drop.
struct Owned(CFTypeRef);

impl Drop for Owned {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CFRelease(self.0) }
        }
    }
}

fn int(v: i32) -> Owned {
    Owned(unsafe { CFNumberCreate(std::ptr::null(), CF_SINT32, &v as *const i32 as *const c_void) })
}

fn float(v: f64) -> Owned {
    Owned(unsafe { CFNumberCreate(std::ptr::null(), CF_FLOAT64, &v as *const f64 as *const c_void) })
}

fn dict(pairs: &[(CFTypeRef, CFTypeRef)]) -> Owned {
    let keys: Vec<CFTypeRef> = pairs.iter().map(|p| p.0).collect();
    let values: Vec<CFTypeRef> = pairs.iter().map(|p| p.1).collect();
    Owned(unsafe {
        CFDictionaryCreate(std::ptr::null(), keys.as_ptr(), values.as_ptr(), pairs.len() as isize, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks)
    })
}

fn array(values: &[CFTypeRef]) -> Owned {
    Owned(unsafe { CFArrayCreate(std::ptr::null(), values.as_ptr(), values.len() as isize, &kCFTypeArrayCallBacks) })
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Profile {
    Baseline,
    Main,
    High,
}

impl Profile {
    pub fn parse(s: &str) -> Result<Profile, String> {
        match s {
            "baseline" => Ok(Profile::Baseline),
            "main" => Ok(Profile::Main),
            "high" => Ok(Profile::High),
            o => Err(format!("--profile: {o} (baseline, main or high)")),
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Profile::Baseline => "Baseline",
            Profile::Main => "Main",
            Profile::High => "High",
        }
    }
}

pub struct Settings {
    /// Average video bit rate on the hardware encoder; every one-second window is also held to 1.5 times it.
    /// With no window limit it overshoots the average, and with a tight one it undershoots by half.
    pub kbps: u32,
    pub profile: Profile,
    /// Never use the hardware encoder, as on a Mac that has none.
    pub software: bool,
}

#[derive(Default)]
struct Shared {
    fps: u32,
    samples: Vec<Sample>,
    params: Option<(Vec<u8>, Vec<u8>)>,
    error: Option<String>,
}

pub struct Session {
    shape: Shape,
    raw: *mut c_void,
    shared: Box<Mutex<Shared>>,
    pool: *mut c_void,
    pub hardware: bool,
}

/// The user-data SEI VideoToolbox puts on the first frame. It carries an encoder counter that differs between
/// runs and nothing a decoder reads.
const ENCODER_SEI: [u8; 19] = [0x06, 0x05, 0x2d, 0x47, 0x56, 0x4a, 0xdc, 0x5c, 0x4c, 0x43, 0x3f, 0x94, 0xef, 0xc5, 0x11, 0x3c, 0xd1, 0x43, 0xa8];

/// The sample with 4-byte NAL lengths, as the avcC box written by `mp4` says, and without the encoder's SEI.
fn mp4_sample(data: &[u8], nal_len: usize) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len());
    let mut i = 0;
    while i + nal_len <= data.len() {
        let n = data[i..i + nal_len].iter().fold(0usize, |a, &b| a << 8 | b as usize);
        i += nal_len;
        let nal = &data[i..(i + n).min(data.len())];
        i += nal.len();
        if !nal.starts_with(&ENCODER_SEI) {
            out.extend_from_slice(&(nal.len() as u32).to_be_bytes());
            out.extend_from_slice(nal);
        }
    }
    out
}

unsafe fn parameter_sets(sample: *mut c_void) -> Result<(Vec<u8>, Vec<u8>, usize), OSStatus> {
    let desc = CMSampleBufferGetFormatDescription(sample);
    let mut sets = Vec::new();
    let mut nal_len = 4i32;
    for i in 0..2 {
        let (mut ptr, mut size, mut count) = (std::ptr::null(), 0usize, 0usize);
        let st = CMVideoFormatDescriptionGetH264ParameterSetAtIndex(desc, i, &mut ptr, &mut size, &mut count, &mut nal_len);
        if st != 0 {
            return Err(st);
        }
        sets.push(std::slice::from_raw_parts(ptr, size).to_vec());
    }
    let pps = sets.pop().unwrap();
    let sps = sets.pop().unwrap();
    Ok((sps, pps, nal_len.max(1) as usize))
}

unsafe fn is_sync(sample: *mut c_void) -> bool {
    let list = CMSampleBufferGetSampleAttachmentsArray(sample, 0);
    if list.is_null() || CFArrayGetCount(list) == 0 {
        return true;
    }
    let not_sync = CFDictionaryGetValue(CFArrayGetValueAtIndex(list, 0), kCMSampleAttachmentKey_NotSync);
    not_sync.is_null() || CFBooleanGetValue(not_sync) == 0
}

extern "C" fn on_output(refcon: *mut c_void, _: *mut c_void, status: OSStatus, flags: u32, sample: *mut c_void) {
    let shared = unsafe { &*(refcon as *const Mutex<Shared>) };
    let Ok(mut s) = shared.lock() else { return };
    if s.error.is_some() {
        return;
    }
    if status != 0 {
        s.error = Some(format!("VideoToolbox could not encode a frame ({status})"));
        return;
    }
    if sample.is_null() || flags & FRAME_DROPPED != 0 {
        s.error = Some("VideoToolbox dropped a frame".into());
        return;
    }
    unsafe {
        let (sps, pps, nal_len) = match parameter_sets(sample) {
            Ok(p) => p,
            Err(st) => {
                s.error = Some(format!("VideoToolbox gave no SPS and PPS ({st})"));
                return;
            }
        };
        if s.params.is_none() {
            s.params = Some((sps, pps));
        }
        let block = CMSampleBufferGetDataBuffer(sample);
        let len = CMBlockBufferGetDataLength(block);
        let mut data = vec![0u8; len];
        if CMBlockBufferCopyDataBytes(block, 0, len, data.as_mut_ptr() as *mut c_void) != 0 {
            s.error = Some("VideoToolbox's sample could not be read".into());
            return;
        }
        let pts = CMSampleBufferGetPresentationTimeStamp(sample);
        if pts.timescale <= 0 {
            s.error = Some("VideoToolbox gave a sample no time".into());
            return;
        }
        let index = (pts.value as f64 * s.fps as f64 / pts.timescale as f64).round() as u64;
        let sync = is_sync(sample);
        s.samples.push(Sample { index, sync, data: mp4_sample(&data, nal_len) });
    }
}

impl Session {
    pub fn new(shape: Shape, o: &Settings) -> Result<Session, String> {
        let shared = Box::new(Mutex::new(Shared { fps: shape.fps(), ..Shared::default() }));
        let (width, height) = shape.size();
        let hw = unsafe { if o.software { kCFBooleanFalse } else { kCFBooleanTrue } };
        let spec = dict(&[(unsafe { kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder }, hw)]);
        let (format, w, h, surface) = (int(NV12_VIDEO_RANGE as i32), int(width as i32), int(height as i32), dict(&[]));
        let src = unsafe {
            dict(&[
                (kCVPixelBufferPixelFormatTypeKey, format.0),
                (kCVPixelBufferWidthKey, w.0),
                (kCVPixelBufferHeightKey, h.0),
                (kCVPixelBufferIOSurfacePropertiesKey, surface.0),
            ])
        };
        let mut raw = std::ptr::null_mut();
        let refcon = &*shared as *const Mutex<Shared> as *mut c_void;
        let st = unsafe { VTCompressionSessionCreate(std::ptr::null(), width as i32, height as i32, AVC1, spec.0, src.0, std::ptr::null(), on_output, refcon, &mut raw) };
        if st != 0 || raw.is_null() {
            return Err(format!("VideoToolbox has no H.264 encoder for {width} x {height} here ({st})"));
        }
        let mut s = Session { shape, raw, shared, pool: std::ptr::null_mut(), hardware: false };
        let (key, fps) = (int(key_interval(shape) as i32), int(shape.fps() as i32));
        unsafe {
            let mut using: CFTypeRef = std::ptr::null();
            if VTSessionCopyProperty(s.raw, kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder, std::ptr::null(), &mut using as *mut CFTypeRef as *mut c_void) == 0 && !using.is_null() {
                s.hardware = CFBooleanGetValue(using) != 0;
                CFRelease(using);
            }
            let (cap, window) = (int((o.kbps as u64 * 1000 / 8 * 3 / 2) as i32), float(1.0));
            let limits = array(&[cap.0, window.0]);
            let rate = int((o.kbps * 1000) as i32);
            let profile = match o.profile {
                Profile::Baseline => kVTProfileLevel_H264_Baseline_AutoLevel,
                Profile::Main => kVTProfileLevel_H264_Main_AutoLevel,
                Profile::High => kVTProfileLevel_H264_High_AutoLevel,
            };
            s.set("profile", kVTCompressionPropertyKey_ProfileLevel, profile)?;
            if o.profile != Profile::Baseline {
                s.set("CABAC", kVTCompressionPropertyKey_H264EntropyMode, kVTH264EntropyMode_CABAC)?;
            }
            s.set("real time off", kVTCompressionPropertyKey_RealTime, kCFBooleanFalse)?;
            s.set("no frame reordering", kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse)?;
            s.set("bit rate", kVTCompressionPropertyKey_AverageBitRate, rate.0)?;
            s.set("data rate limit", kVTCompressionPropertyKey_DataRateLimits, limits.0)?;
            s.set("key frame interval", kVTCompressionPropertyKey_MaxKeyFrameInterval, key.0)?;
            s.set("frame rate", kVTCompressionPropertyKey_ExpectedFrameRate, fps.0)?;
            s.set("BT.709 primaries", kVTCompressionPropertyKey_ColorPrimaries, kCVImageBufferColorPrimaries_ITU_R_709_2)?;
            s.set("BT.709 transfer", kVTCompressionPropertyKey_TransferFunction, kCVImageBufferTransferFunction_ITU_R_709_2)?;
            s.set("BT.709 matrix", kVTCompressionPropertyKey_YCbCrMatrix, kCVImageBufferYCbCrMatrix_ITU_R_709_2)?;
            let st = VTCompressionSessionPrepareToEncodeFrames(s.raw);
            if st != 0 {
                return Err(format!("VideoToolbox could not prepare the encoder ({st})"));
            }
            s.pool = VTCompressionSessionGetPixelBufferPool(s.raw);
        }
        Ok(s)
    }

    fn set(&mut self, what: &str, key: CFTypeRef, value: CFTypeRef) -> Result<(), String> {
        match unsafe { VTSessionSetProperty(self.raw, key, value) } {
            0 => Ok(()),
            st => Err(format!("VideoToolbox refused the {what} setting ({st})")),
        }
    }

    fn pixel_buffer(&self) -> Result<*mut c_void, String> {
        let (w, h) = self.shape.size();
        let mut pb = std::ptr::null_mut();
        let st = unsafe {
            if self.pool.is_null() {
                let surface = dict(&[]);
                let attrs = dict(&[(kCVPixelBufferIOSurfacePropertiesKey, surface.0)]);
                CVPixelBufferCreate(std::ptr::null(), w as usize, h as usize, NV12_VIDEO_RANGE, attrs.0, &mut pb)
            } else {
                CVPixelBufferPoolCreatePixelBuffer(std::ptr::null(), self.pool, &mut pb)
            }
        };
        if st != 0 || pb.is_null() {
            return Err(format!("no pixel buffer for the encoder ({st})"));
        }
        Ok(pb)
    }

    fn check(&self) -> Result<(), String> {
        match self.shared.lock().unwrap().error.clone() {
            Some(e) => Err(e),
            None => Ok(()),
        }
    }
}

impl Video for Session {
    /// Queues frame `index` as NV12.
    fn encode(&mut self, i420: &[u8], index: u64) -> Result<(), String> {
        let (w, h) = self.shape.size();
        let (w, h) = (w as usize, h as usize);
        let (cw, ch) = (w.div_ceil(2), h.div_ceil(2));
        if i420.len() < w * h + 2 * cw * ch {
            return Err("frame is smaller than the encoder's size".into());
        }
        let pb = self.pixel_buffer()?;
        let st = unsafe {
            CVPixelBufferLockBaseAddress(pb, 0);
            let (y_plane, y_stride) = (CVPixelBufferGetBaseAddressOfPlane(pb, 0), CVPixelBufferGetBytesPerRowOfPlane(pb, 0));
            for r in 0..h {
                std::ptr::copy_nonoverlapping(i420.as_ptr().add(r * w), y_plane.add(r * y_stride), w);
            }
            let (uv_plane, uv_stride) = (CVPixelBufferGetBaseAddressOfPlane(pb, 1), CVPixelBufferGetBytesPerRowOfPlane(pb, 1));
            let (u, v) = i420[w * h..].split_at(cw * ch);
            for r in 0..ch {
                let row = std::slice::from_raw_parts_mut(uv_plane.add(r * uv_stride), cw * 2);
                for x in 0..cw {
                    row[2 * x] = u[r * cw + x];
                    row[2 * x + 1] = v[r * cw + x];
                }
            }
            CVPixelBufferUnlockBaseAddress(pb, 0);
            let pts = CMTime { value: index as i64, timescale: self.shape.fps() as i32, flags: TIME_VALID, epoch: 0 };
            let dur = CMTime { value: 1, timescale: self.shape.fps() as i32, flags: TIME_VALID, epoch: 0 };
            let st = VTCompressionSessionEncodeFrame(self.raw, pb, pts, dur, std::ptr::null(), std::ptr::null_mut(), std::ptr::null_mut());
            CFRelease(pb);
            st
        };
        if st != 0 {
            return Err(format!("VideoToolbox could not take frame {index} ({st})"));
        }
        self.check()
    }

    fn take(&mut self) -> Result<Vec<Sample>, String> {
        self.check()?;
        Ok(std::mem::take(&mut self.shared.lock().unwrap().samples))
    }

    fn params(&self) -> Option<(Vec<u8>, Vec<u8>)> {
        self.shared.lock().unwrap().params.clone()
    }

    fn finish(&mut self) -> Result<Vec<Sample>, String> {
        let st = unsafe { VTCompressionSessionCompleteFrames(self.raw, INVALID_TIME) };
        if st != 0 {
            return Err(format!("VideoToolbox could not finish the clip ({st})"));
        }
        self.take()
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        unsafe {
            VTCompressionSessionInvalidate(self.raw);
            CFRelease(self.raw);
        }
    }
}
