//! What `clip` asks of each platform's encoders, and what they answer. The clip is only ever encoded by
//! encoders whose patent licences someone else holds: macOS's own, Windows' own, or Cisco's OpenH264 binary.

use crate::shape::Shape;

pub const MAX_BYTES: u64 = 19_000_000;
pub fn key_interval(shape: Shape) -> u32 {
    shape.fps() * 2
}

pub struct Options {
    pub shape: Shape,
    pub kbps: Option<u32>,
    pub audio_kbps: Option<u32>,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub profile: Option<String>,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub software: bool,
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    pub openh264: Option<String>,
}

pub struct Done {
    pub bytes: u64,
    /// One line on how the clip was made, for stderr.
    pub summary: String,
}

/// What every platform's encoder reports. The hash is over the I420 frames before encoding.
pub struct Report {
    pub frames: usize,
    pub bytes: u64,
    pub frames_hash: u64,
}

impl Report {
    pub fn done(&self, video: &str, sound: &str) -> Done {
        Done { bytes: self.bytes, summary: format!("{} frames, {} bytes, {video}, audio {sound}, frames {:016x}", self.frames, self.bytes, self.frames_hash) }
    }
}

pub enum Stop {
    /// This machine cannot make the clip; `clip` exits 4 and writes nothing.
    Unavailable(String),
    Failed(String),
}

impl From<String> for Stop {
    fn from(e: String) -> Stop {
        Stop::Failed(e)
    }
}

/// Re-encodes at a lower rate until the file fits in [`MAX_BYTES`], at most three more times.
pub fn fit<F>(mut kbps: u32, mut encode: F) -> Result<Done, Stop>
where
    F: FnMut(u32) -> Result<Done, Stop>,
{
    if kbps == 0 {
        return Err(Stop::Failed("--kbps must be at least 1".into()));
    }
    let mut done = encode(kbps)?;
    let mut tries = 1;
    while done.bytes > MAX_BYTES && tries < 4 && kbps > 1 {
        kbps = ((kbps as f64 * MAX_BYTES as f64 / done.bytes as f64 * 0.95) as u32).max(1);
        done = encode(kbps)?;
        tries += 1;
    }
    if done.bytes > MAX_BYTES {
        return Err(Stop::Failed(format!("the clip is {} bytes at {kbps} kbit/s, over the 19 MB limit", done.bytes)));
    }
    if tries > 1 {
        done.summary = format!("{} after {tries} tries", done.summary);
    }
    Ok(done)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn done(bytes: u64) -> Done {
        Done { bytes, summary: "encoded".into() }
    }

    #[test]
    fn fit_accepts_the_cap_on_the_first_try() {
        let mut rates = Vec::new();
        let result = fit(10_000, |kbps| {
            rates.push(kbps);
            Ok(done(19_000_000))
        });
        assert!(matches!(result, Ok(clip) if clip.summary == "encoded"));
        assert_eq!(rates, [10_000]);
    }

    #[test]
    fn fit_retries_an_overshoot_with_headroom() {
        let mut rates = Vec::new();
        let result = fit(10_000, |kbps| {
            rates.push(kbps);
            Ok(done(if rates.len() == 1 { 19_000_001 } else { 19_000_000 }))
        });
        assert!(matches!(result, Ok(clip) if clip.summary == "encoded after 2 tries"));
        assert_eq!(rates, [10_000, 9_499]);
    }

    #[test]
    fn fit_stops_at_the_smallest_positive_rate() {
        let mut rates = Vec::new();
        let result = fit(2, |kbps| {
            rates.push(kbps);
            Ok(done(19_000_001))
        });
        assert!(matches!(result, Err(Stop::Failed(reason)) if reason.contains("at 1 kbit/s")));
        assert_eq!(rates, [2, 1]);
    }

    #[test]
    fn fit_rejects_zero_before_calling_the_encoder() {
        let result = fit(0, |_| panic!("the encoder must not receive a zero rate"));
        assert!(matches!(result, Err(Stop::Failed(reason)) if reason == "--kbps must be at least 1"));
    }
}
