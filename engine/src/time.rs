use chrono::{DateTime, FixedOffset, Local, NaiveDate, Offset, TimeZone};
use std::collections::HashMap;

pub type Ms = i64;

pub const MINUTE: Ms = 60_000;
const HOUR: Ms = 60 * MINUTE;

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn digits(b: &[u8]) -> Option<i64> {
    let mut n = 0i64;
    for &c in b {
        if !c.is_ascii_digit() {
            return None;
        }
        n = n * 10 + (c - b'0') as i64;
    }
    Some(n)
}

/// Parses `YYYY-MM-DDTHH:MM:SS[.fff][Z|±HH:MM]` to epoch milliseconds.
pub fn parse_ts(b: &[u8]) -> Option<Ms> {
    if b.len() < 19 || b[4] != b'-' || b[7] != b'-' || b[13] != b':' || b[16] != b':' {
        return None;
    }
    let y = digits(&b[0..4])?;
    let mo = digits(&b[5..7])?;
    let d = digits(&b[8..10])?;
    let h = digits(&b[11..13])?;
    let mi = digits(&b[14..16])?;
    let s = digits(&b[17..19])?;
    let mut i = 19;
    let mut ms = 0i64;
    if b.get(i) == Some(&b'.') {
        i += 1;
        let start = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        let frac = &b[start..i.min(start + 3)];
        ms = digits(frac)? * 10i64.pow(3 - frac.len() as u32);
    }
    let mut offset = 0i64;
    match b.get(i) {
        Some(b'+') | Some(b'-') if b.len() >= i + 6 => {
            let sign = if b[i] == b'-' { -1 } else { 1 };
            offset = sign * (digits(&b[i + 1..i + 3])? * 60 + digits(&b[i + 4..i + 6])?) * MINUTE;
        }
        _ => {}
    }
    let days = days_from_civil(y, mo, d);
    Some(((days * 24 + h) * 60 + mi) * MINUTE + s * 1000 + ms - offset)
}

/// Converts instants to the machine's local zone, caching the offset per hour.
pub struct Clock {
    cache: HashMap<i64, i32>,
    last_hour: i64,
    last_offset: i32,
}

impl Default for Clock {
    fn default() -> Self {
        Clock { cache: HashMap::new(), last_hour: i64::MIN, last_offset: 0 }
    }
}

impl Clock {
    pub fn offset_secs(&mut self, ms: Ms) -> i32 {
        let hour = ms.div_euclid(HOUR);
        if hour == self.last_hour {
            return self.last_offset;
        }
        let off = *self.cache.entry(hour).or_insert_with(|| match Local.timestamp_millis_opt(ms) {
            chrono::LocalResult::Single(t) => t.offset().fix().local_minus_utc(),
            _ => 0,
        });
        self.last_hour = hour;
        self.last_offset = off;
        off
    }

    pub fn local(&mut self, ms: Ms) -> DateTime<FixedOffset> {
        let off = FixedOffset::east_opt(self.offset_secs(ms)).unwrap();
        off.timestamp_millis_opt(ms).unwrap()
    }

    /// Returns `(unix_day, weekday_mon0, hour, sec_of_day)` in local time.
    pub fn parts(&mut self, ms: Ms) -> (i64, usize, usize, u32) {
        let local_secs = (ms + i64::from(self.offset_secs(ms)) * 1000).div_euclid(1000);
        let unix_day = local_secs.div_euclid(86_400);
        let sec_of_day = local_secs.rem_euclid(86_400) as u32;
        let hour = (sec_of_day / 3600) as usize;
        let weekday = (unix_day + 3).rem_euclid(7) as usize;
        (unix_day, weekday, hour, sec_of_day)
    }

    pub fn unix_day(&mut self, ms: Ms) -> i64 {
        let local_secs = (ms + i64::from(self.offset_secs(ms)) * 1000).div_euclid(1000);
        local_secs.div_euclid(86_400)
    }

    pub fn day(&mut self, ms: Ms) -> NaiveDate {
        self.local(ms).date_naive()
    }

    pub fn iso(&self, ms: Ms) -> String {
        let local = Local.timestamp_millis_opt(ms);
        local
            .earliest()
            .or_else(|| local.latest())
            .map_or_else(
                || DateTime::from_timestamp_millis(ms).unwrap_or(DateTime::<chrono::Utc>::UNIX_EPOCH).format("%Y-%m-%dT%H:%M:%S%:z").to_string(),
                |t| t.format("%Y-%m-%dT%H:%M:%S%:z").to_string(),
            )
    }

    /// The first local minute on or after `date`.
    pub fn start_of(&mut self, date: NaiveDate) -> Ms {
        first_local_minute(date)
    }
}

fn local_date_at_secs(secs: i64) -> NaiveDate {
    match Local.timestamp_opt(secs, 0) {
        chrono::LocalResult::Single(t) => t.date_naive(),
        chrono::LocalResult::Ambiguous(a, _) => a.date_naive(),
        chrono::LocalResult::None => DateTime::from_timestamp(secs, 0).unwrap().date_naive(),
    }
}

pub fn first_local_minute(date: NaiveDate) -> Ms {
    let utc_mid = date.and_hms_opt(0, 0, 0).unwrap().and_utc().timestamp();
    let offset = match Local.timestamp_opt(utc_mid, 0) {
        chrono::LocalResult::Single(t) => i64::from(t.offset().fix().local_minus_utc()),
        chrono::LocalResult::Ambiguous(a, _) => i64::from(a.offset().fix().local_minus_utc()),
        chrono::LocalResult::None => 0,
    };
    let est = utc_mid - offset;
    if local_date_at_secs(est) == date
        && local_date_at_secs(est - 1) < date
        && local_date_at_secs(est - 1800) < date
        && local_date_at_secs(est - 3600) < date
    {
        return est * 1000;
    }
    let step = 900i64;
    let mut lo = est - 3 * 3600;
    while local_date_at_secs(lo) >= date {
        lo -= 3600;
    }
    let mut hi = lo + step;
    while local_date_at_secs(hi) < date {
        lo = hi;
        hi += step;
    }
    while lo + 1 < hi {
        let mid = lo + (hi - lo) / 2;
        if local_date_at_secs(mid) >= date {
            hi = mid;
        } else {
            lo = mid;
        }
    }
    hi * 1000
}

pub fn ymd(d: NaiveDate) -> String {
    d.format("%Y-%m-%d").to_string()
}

/// One bit per wall-clock minute of the period.
#[derive(Clone)]
pub struct Minutes {
    from: Ms,
    n: usize,
    bits: Vec<u64>,
}

impl Minutes {
    pub fn new(from: Ms, to: Ms) -> Self {
        let n = ((to - from).max(0) / MINUTE) as usize + 1;
        Minutes { from, n, bits: vec![0; n.div_ceil(64)] }
    }

    fn index(&self, t: Ms) -> usize {
        (((t - self.from).max(0) / MINUTE) as usize).min(self.n - 1)
    }

    /// Sets every minute that `a..=b` touches.
    pub fn set(&mut self, a: Ms, b: Ms) {
        if b < self.from || a > self.from + self.n as Ms * MINUTE {
            return;
        }
        let (i, j) = (self.index(a), self.index(b));
        for w in i / 64..=j / 64 {
            let lo = if w == i / 64 { i % 64 } else { 0 };
            let hi = if w == j / 64 { j % 64 } else { 63 };
            let mask = if hi - lo == 63 { u64::MAX } else { ((1u64 << (hi - lo + 1)) - 1) << lo };
            self.bits[w] |= mask;
        }
    }

    pub fn count(&self) -> u64 {
        self.bits.iter().map(|w| w.count_ones() as u64).sum()
    }

    pub fn minus(&self, o: &Minutes) -> Minutes {
        Minutes { from: self.from, n: self.n, bits: self.bits.iter().zip(&o.bits).map(|(a, b)| a & !b).collect() }
    }

    pub fn overlap(&self, o: &Minutes) -> u64 {
        self.bits.iter().zip(&o.bits).map(|(a, b)| (a & b).count_ones() as u64).sum()
    }

    pub fn union_with(&mut self, other: &Minutes) {
        for (a, b) in self.bits.iter_mut().zip(&other.bits) {
            *a |= *b;
        }
    }

    pub fn count_in(&self, from: Ms, to: Ms) -> u64 {
        self.overlap_in(self, from, to)
    }

    pub fn overlap_in(&self, o: &Minutes, from: Ms, to: Ms) -> u64 {
        let offset = |t: Ms| ((t - self.from).max(0) as usize).div_ceil(MINUTE as usize).min(self.n);
        let start = offset(from);
        let end = offset(to);
        if start >= end {
            return 0;
        }
        let first_word = start / 64;
        let last_word = (end - 1) / 64;
        (first_word..=last_word).map(|w| {
            let mut bits = self.bits[w] & o.bits[w];
            if w == first_word {
                bits &= u64::MAX << (start % 64);
            }
            if w == last_word {
                bits &= u64::MAX >> (63 - (end - 1) % 64);
            }
            bits.count_ones() as u64
        }).sum()
    }

    /// The start of every set minute.
    pub fn ones(&self) -> impl Iterator<Item = Ms> + '_ {
        self.bits.iter().enumerate().flat_map(move |(w, &bits)| {
            let mut b = bits;
            std::iter::from_fn(move || {
                if b == 0 {
                    return None;
                }
                let k = b.trailing_zeros() as usize;
                b &= b - 1;
                Some(self.from + ((w * 64 + k) as Ms) * MINUTE)
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_utc_and_offset_timestamps() {
        assert_eq!(parse_ts(b"1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_ts(b"1970-01-01T00:00:01.5Z"), Some(1500));
        assert_eq!(parse_ts(b"2026-11-22T18:40:00.123Z"), Some(1_795_372_800_123));
        assert_eq!(parse_ts(b"2026-11-22T19:40:00.123+01:00"), Some(1_795_372_800_123));
        assert_eq!(parse_ts(b"not a time"), None);
    }

    #[test]
    fn clock_parts_match_local_across_year() {
        use chrono::{Datelike, Timelike};
        let epoch = NaiveDate::from_ymd_opt(1970, 1, 1).unwrap();
        let mut clock = Clock::default();
        let start = parse_ts(b"2026-01-01T00:00:00.500Z").unwrap();
        for step in (-10..400).map(|h| h * 23 * HOUR + 123_456) {
            let ts = start + step;
            let local = clock.local(ts);
            let (ud, wd, h, sec) = clock.parts(ts);
            assert_eq!(ud, local.date_naive().signed_duration_since(epoch).num_days());
            assert_eq!(clock.unix_day(ts), ud);
            assert_eq!(wd, local.weekday().num_days_from_monday() as usize);
            assert_eq!(h, local.hour() as usize);
            assert_eq!(sec, local.num_seconds_from_midnight());
        }
    }
}
