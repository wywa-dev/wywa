//! The clip on macOS: H.264 from VideoToolbox and AAC from AudioToolbox, which Apple licenses.

use crate::audio::{self, Pcm};
use crate::look::Look;
use crate::mp4;
use crate::recap::Recap;
use crate::share::{fit, Done, Options, Report, Stop};
use crate::vt::{Profile, Session, Settings};

pub fn available(_: &Options) -> Result<(), String> {
    Ok(())
}

pub fn encode(r: &Recap, look: &Look, threads: usize, o: &Options, pcm: Option<&Pcm>, out: &str) -> Result<Done, Stop> {
    let aac = pcm.map(|p| audio::aac(p, o.audio_kbps.unwrap_or(160))).transpose()?;
    let profile = Profile::parse(o.profile.as_deref().unwrap_or("high"))?;
    let mut software = o.software;
    fit(o.kbps.unwrap_or(o.shape.kbps()), |kbps| {
        let attempt = |software: bool| -> Result<(Report, Session), Stop> {
            let mut s = Session::new(o.shape, &Settings { kbps, profile, software }).map_err(Stop::Unavailable)?;
            let rep = mp4::write(r, look, o.shape, threads, &mut s, aac.as_ref(), out)?;
            Ok((rep, s))
        };
        let (rep, s) = match attempt(software) {
            Err(Stop::Unavailable(e) | Stop::Failed(e)) if !software => {
                eprintln!("wywo-render clip: {e}; encoding in software");
                software = true;
                attempt(true)?
            }
            other => other?,
        };
        let sound = aac.as_ref().map(|a| format!("AAC {} Hz x{} by AudioToolbox", a.rate, a.channels)).unwrap_or("none".into());
        let encoder = if s.hardware { "hardware" } else { "software" };
        Ok(rep.done(&format!("VideoToolbox {encoder} H.264 {} at {kbps} kbit/s", profile.name()), &sound))
    })
}
