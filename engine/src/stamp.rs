//! A line's top-level `timestamp`, read without serde when serde_json would certainly accept the line as an
//! object with every other member ignored. The scan reads every line this way, and serde's skipping of long
//! strings full of escapes was most of its time.
//!
//! It accepts only what serde_json 1.0.154 (pinned in Cargo.toml) accepts for `{"timestamp": …}` with the rest
//! ignored: an object, JSON whitespace, strings with no byte below 0x20 and only the escapes `\" \\ \/ \b \f \n
//! \r \t` and `\u` with four hex digits, numbers by JSON's grammar, any nesting, nothing after the object. It
//! claims a line only when the top-level keys are plain ASCII, `timestamp` appears at most once and is a plain
//! string with valid UTF-8; everything else, every malformed line included, goes to serde, so a line counts as
//! unreadable exactly when serde says so. Strings are scanned 16 bytes at a time with NEON or SSE2 where the
//! target has them, byte by byte elsewhere; the tests hold both to serde on fixture lines, edge cases and
//! seeded random and mutated lines.

/// `Some(ts)` when serde would read `line` as an object whose top-level `timestamp` is `ts`: absent, or a string
/// with no escapes and valid UTF-8. `None` when serde must decide: malformed lines, arrays, escaped or non-ASCII
/// top-level keys, a timestamp that is not a plain string, or a repeated one.
pub fn timestamp(line: &[u8]) -> Option<Option<&[u8]>> {
    read::<false>(line)
}

/// `timestamp`, with the byte-by-byte scan when `SCALAR` holds.
fn read<const SCALAR: bool>(line: &[u8]) -> Option<Option<&[u8]>> {
    let mut r = Reader::<SCALAR> { b: line, i: 0 };
    r.ws();
    r.eat(b'{')?;
    r.ws();
    let mut ts = None;
    if r.at()? == b'}' {
        r.i += 1;
    } else {
        loop {
            let start = r.i + 1;
            if r.at()? != b'"' || r.string()? {
                return None;
            }
            let key = &line[start..r.i - 1];
            if !key.is_ascii() {
                return None;
            }
            r.ws();
            r.eat(b':')?;
            r.ws();
            if key == b"timestamp" {
                if ts.is_some() || r.at()? != b'"' {
                    return None;
                }
                let s = r.i + 1;
                if r.string()? {
                    return None;
                }
                let v = &line[s..r.i - 1];
                std::str::from_utf8(v).ok()?;
                ts = Some(v);
            } else {
                r.value()?;
            }
            r.ws();
            match r.at()? {
                b',' => {
                    r.i += 1;
                    r.ws();
                }
                b'}' => {
                    r.i += 1;
                    break;
                }
                _ => return None,
            }
        }
    }
    r.ws();
    (r.i == line.len()).then_some(ts)
}

struct Reader<'a, const SCALAR: bool> {
    b: &'a [u8],
    i: usize,
}

/// The `"`, `\` and bytes below 0x20 among the 16 bytes at `p`, as a mask with `1 << LANE` bits per byte, lowest
/// byte first.
#[cfg(all(target_arch = "aarch64", target_feature = "neon"))]
const LANE: u32 = 2;
#[cfg(all(target_arch = "aarch64", target_feature = "neon"))]
#[inline(always)]
fn special_mask(p: &[u8]) -> u64 {
    use std::arch::aarch64::*;
    assert!(p.len() >= 16);
    // SAFETY: the target has NEON, and `p` holds the 16 bytes the load reads.
    unsafe {
        let v = vld1q_u8(p.as_ptr());
        let m = vorrq_u8(vorrq_u8(vceqq_u8(v, vdupq_n_u8(b'"')), vceqq_u8(v, vdupq_n_u8(b'\\'))), vcltq_u8(v, vdupq_n_u8(0x20)));
        vget_lane_u64(vreinterpret_u64_u8(vshrn_n_u16(vreinterpretq_u16_u8(m), 4)), 0)
    }
}

#[cfg(all(target_arch = "x86_64", target_feature = "sse2"))]
const LANE: u32 = 0;
#[cfg(all(target_arch = "x86_64", target_feature = "sse2"))]
#[inline(always)]
fn special_mask(p: &[u8]) -> u64 {
    use std::arch::x86_64::*;
    assert!(p.len() >= 16);
    // SAFETY: the target has SSE2, and `p` holds the 16 bytes the unaligned load reads.
    unsafe {
        let v = _mm_loadu_si128(p.as_ptr().cast());
        let low = _mm_cmpeq_epi8(_mm_max_epu8(v, _mm_set1_epi8(0x1f)), _mm_set1_epi8(0x1f));
        let m = _mm_or_si128(_mm_or_si128(_mm_cmpeq_epi8(v, _mm_set1_epi8(b'"' as i8)), _mm_cmpeq_epi8(v, _mm_set1_epi8(b'\\' as i8))), low);
        _mm_movemask_epi8(m) as u32 as u64
    }
}

#[cfg(not(any(all(target_arch = "aarch64", target_feature = "neon"), all(target_arch = "x86_64", target_feature = "sse2"))))]
const LANE: u32 = 2;
#[cfg(not(any(all(target_arch = "aarch64", target_feature = "neon"), all(target_arch = "x86_64", target_feature = "sse2"))))]
#[inline(always)]
fn special_mask(p: &[u8]) -> u64 {
    scalar_mask(p)
}

/// `special_mask` one byte at a time, four bits per byte.
#[inline(always)]
fn scalar_mask(p: &[u8]) -> u64 {
    p[..16].iter().enumerate().fold(0, |m, (k, &c)| m | (u64::from(c == b'"' || c == b'\\' || c < 0x20) * 0xf) << (k * 4))
}

impl<const SCALAR: bool> Reader<'_, SCALAR> {
    #[inline(always)]
    fn at(&self) -> Option<u8> {
        self.b.get(self.i).copied()
    }

    #[inline(always)]
    fn eat(&mut self, c: u8) -> Option<()> {
        (self.at()? == c).then(|| self.i += 1)
    }

    #[inline(always)]
    fn ws(&mut self) {
        while let Some(b' ' | b'\n' | b'\t' | b'\r') = self.at() {
            self.i += 1;
        }
    }

    /// Steps over the string the cursor is on, as serde_json's `ignore_str` accepts it: no byte below 0x20, and
    /// only `\" \\ \/ \b \f \n \r \t` and `\u` with four hex digits. Says whether it held an escape.
    fn string(&mut self) -> Option<bool> {
        let b = self.b;
        let mut i = self.i + 1;
        let mut escaped = false;
        // Every special byte in a 16-byte window is dealt with from one load, so text dense with escapes is not
        // reloaded at each one.
        while let Some(window) = b.get(i..i + 16) {
            let (mut m, lane) = if SCALAR { (scalar_mask(window), 2) } else { (special_mask(window), LANE) };
            let base = i;
            i += 16;
            while m != 0 {
                let k = base + (m.trailing_zeros() >> lane) as usize;
                let next = match b[k] {
                    b'"' => {
                        self.i = k + 1;
                        return Some(escaped);
                    }
                    b'\\' => {
                        escaped = true;
                        match *b.get(k + 1)? {
                            b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't' => k + 2,
                            b'u' if b.get(k + 2..k + 6)?.iter().all(u8::is_ascii_hexdigit) => k + 6,
                            _ => return None,
                        }
                    }
                    _ => return None,
                };
                let used = next - base;
                if used >= 16 {
                    i = next;
                    break;
                }
                m &= u64::MAX << ((used as u32) << lane);
            }
        }
        loop {
            match *b.get(i)? {
                b'"' => {
                    self.i = i + 1;
                    return Some(escaped);
                }
                b'\\' => {
                    escaped = true;
                    match *b.get(i + 1)? {
                        b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't' => i += 2,
                        b'u' if b.get(i + 2..i + 6)?.iter().all(u8::is_ascii_hexdigit) => i += 6,
                        _ => return None,
                    }
                }
                c if c < 0x20 => return None,
                _ => i += 1,
            }
        }
    }

    /// Steps over a number as serde_json's `ignore_integer` accepts it.
    fn number(&mut self) -> Option<()> {
        let digits = |r: &mut Self| {
            let s = r.i;
            while let Some(b'0'..=b'9') = r.at() {
                r.i += 1;
            }
            r.i > s
        };
        if self.at()? == b'-' {
            self.i += 1;
        }
        match self.at()? {
            b'0' => {
                self.i += 1;
                if let Some(b'0'..=b'9') = self.at() {
                    return None;
                }
            }
            b'1'..=b'9' => {
                digits(self);
            }
            _ => return None,
        }
        if self.at() == Some(b'.') {
            self.i += 1;
            digits(self).then_some(())?;
        }
        if let Some(b'e' | b'E') = self.at() {
            self.i += 1;
            if let Some(b'+' | b'-') = self.at() {
                self.i += 1;
            }
            digits(self).then_some(())?;
        }
        Some(())
    }

    fn word(&mut self, w: &[u8]) -> Option<()> {
        (self.b.get(self.i..self.i + w.len())? == w).then(|| self.i += w.len())
    }

    /// Steps over one value as serde_json's `ignore_value` accepts it, nesting kept on a stack of open brackets.
    fn value(&mut self) -> Option<()> {
        let mut open: Vec<u8> = Vec::new();
        loop {
            self.ws();
            match self.at()? {
                b'"' => {
                    self.string()?;
                }
                b't' => self.word(b"true")?,
                b'f' => self.word(b"false")?,
                b'n' => self.word(b"null")?,
                b'-' | b'0'..=b'9' => self.number()?,
                c @ (b'[' | b'{') => {
                    self.i += 1;
                    self.ws();
                    let close = if c == b'[' { b']' } else { b'}' };
                    if self.at()? == close {
                        self.i += 1;
                    } else {
                        open.push(c);
                        if c == b'{' {
                            self.key()?;
                        }
                        continue;
                    }
                }
                _ => return None,
            }
            loop {
                let Some(&frame) = open.last() else { return Some(()) };
                self.ws();
                match self.at()? {
                    b',' => {
                        self.i += 1;
                        if frame == b'{' {
                            self.ws();
                            self.key()?;
                        }
                        break;
                    }
                    b']' if frame == b'[' => {
                        self.i += 1;
                        open.pop();
                    }
                    b'}' if frame == b'{' => {
                        self.i += 1;
                        open.pop();
                    }
                    _ => return None,
                }
            }
        }
    }

    /// A key inside an ignored object and its colon.
    fn key(&mut self) -> Option<()> {
        if self.at()? != b'"' {
            return None;
        }
        self.string()?;
        self.ws();
        self.eat(b':')
    }
}

#[cfg(test)]
mod tests {
    use super::{read, timestamp};
    use serde::Deserialize;
    use std::path::Path;

    #[derive(Deserialize)]
    struct Stamp<'a> {
        #[serde(borrow, default)]
        timestamp: crate::json::Text<'a>,
    }

    /// What the scan did before: serde's verdict and the timestamp it read.
    fn serde(line: &[u8]) -> Result<Option<String>, ()> {
        serde_json::from_slice::<Stamp>(line).map(|s| s.timestamp.as_deref().map(str::to_owned)).map_err(|_| ())
    }

    /// The vector and byte-by-byte scans give the same answer, and any line they claim, serde reads the same.
    /// Returns whether the line was claimed.
    fn agrees(line: &[u8]) -> bool {
        let fast = timestamp(line);
        assert_eq!(fast, read::<true>(line), "the two scans differ on {:?}", String::from_utf8_lossy(&line[..line.len().min(200)]));
        let Some(ts) = fast else { return false };
        let ts = ts.map(|t| std::str::from_utf8(t).unwrap().to_owned());
        assert_eq!(serde(line), Ok(ts), "{:?}", String::from_utf8_lossy(&line[..line.len().min(200)]));
        true
    }

    #[test]
    fn reads_what_serde_reads() {
        let lines: &[&[u8]] = &[
            br#"{"timestamp":"2026-03-02T10:00:00.000Z","type":"user"}"#,
            br#" {"a":[1,-2.5e+3,0,true,false,null,{"b":{}},[]],"timestamp":"t","c":"\"\\\/\b\f\n\r\t\u00e9"} "#,
            br#"{}"#,
            b"{\"timestamp\":\"x\"}\r",
            br#"{"a":{"timestamp":5}}"#,
            b"{\"k\":\"caf\xc3\xa9\",\"timestamp\":\"z\"}",
        ];
        for l in lines {
            assert!(timestamp(l).is_some(), "{}", String::from_utf8_lossy(l));
            agrees(l);
        }
    }

    #[test]
    fn leaves_to_serde_what_it_might_refuse() {
        let lines: &[&[u8]] = &[
            br#"{"timestamp":"a","timestamp":"b"}"#,
            br#"{"timestamp":5}"#,
            br#"{"timestamp":"a\nb"}"#,
            br#"{"time\u0073tamp":"x"}"#,
            br#"["2026-03-02T10:00:00Z"]"#,
            br#"{"a":01}"#,
            br#"{"a":1.}"#,
            br#"{"a":"\x"}"#,
            br#"{"a":"\u12"}"#,
            br#"{"a":1,}"#,
            br#"{"a":[1,]}"#,
            br#"{"a":1}x"#,
            br#"{"a":tru}"#,
            b"{\"a\":\"\x01\"}",
            br#"{"a":{"b":1"c":2}}"#,
            br#"{"a":1"#,
        ];
        for l in lines {
            assert!(timestamp(l).is_none(), "{}", String::from_utf8_lossy(l));
        }
    }

    struct Rng(u64);

    impl Rng {
        fn n(&mut self, n: usize) -> usize {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            (self.0 % n.max(1) as u64) as usize
        }
    }

    /// `src` with one to six bytes changed, removed, inserted, cut or added, drawn from JSON's own punctuation, the
    /// line itself and any byte.
    fn mutated(rng: &mut Rng, src: &[u8]) -> Vec<u8> {
        const JSONISH: &[u8] = b"0123456789-+.eE\"\\[]{}:, \t\r\nfnultru";
        let mut b = src.to_vec();
        for _ in 0..1 + rng.n(6) {
            let at = rng.n(b.len() + 1);
            let c = match rng.n(3) {
                0 => rng.n(256) as u8,
                1 => JSONISH[rng.n(JSONISH.len())],
                _ => b.get(rng.n(b.len())).copied().unwrap_or(b' '),
            };
            match rng.n(6) {
                0 if at < b.len() => b[at] = c,
                1 if at < b.len() => {
                    b.remove(at);
                }
                2 => b.truncate(at),
                3 if at < b.len() => {
                    let end = at + 1 + rng.n((b.len() - at).min(8));
                    b.drain(at..end);
                }
                4 => b.push(c),
                _ => b.insert(at, c),
            }
        }
        b
    }

    fn value(rng: &mut Rng, depth: usize) -> String {
        const SCALARS: &[&str] = &[
            "true", "false", "null", "0", "-0", "42", "-260123.2E-23", "2e+400", "123456789012345678901234567890",
            r#""x""#, r#""\t\\\"\u0061""#, r#""\udfff""#, "\"é中😀\"", r#""\ud834\udd1e""#, r#""\u0000""#,
        ];
        match rng.n(if depth == 0 { 1 } else { 5 }) {
            1 => {
                let items: Vec<_> = (0..rng.n(4)).map(|_| value(rng, depth - 1)).collect();
                format!("[ \t{}\r ]", items.join(",\n"))
            }
            2 => {
                let members: Vec<_> = (0..rng.n(4)).map(|_| format!(r#""timestamp" : {}"#, value(rng, depth - 1))).collect();
                format!("{{ \n{}  }}", members.join(",\t"))
            }
            3 => {
                const PIECES: &[&str] = &[r#"\""#, r#"\\"#, r#"\u0041"#, r#"\b"#, "😀", "é", "x"];
                let mut s = "\"".to_owned();
                for _ in 0..rng.n(64) {
                    if rng.n(2) == 0 {
                        s.push_str(&"x".repeat(rng.n(33)));
                    }
                    s.push_str(PIECES[rng.n(PIECES.len())]);
                }
                s.push('"');
                s
            }
            _ => SCALARS[rng.n(SCALARS.len())].to_owned(),
        }
    }

    fn fixture_lines(dir: &Path, lines: &mut Vec<Vec<u8>>) {
        for e in std::fs::read_dir(dir).unwrap().flatten() {
            let path = e.path();
            if path.is_dir() {
                fixture_lines(&path, lines);
            } else if path.extension().is_some_and(|x| x == "jsonl") {
                lines.extend(std::fs::read(&path).unwrap().split(|&c| c == b'\n').filter(|l| !l.is_empty()).map(<[u8]>::to_vec));
            }
        }
    }

    /// Run before moving serde_json in Cargo.toml: the reader must still claim only what serde accepts, with the
    /// same timestamp, on every line here.
    #[test]
    fn claims_only_what_serde_reads_the_same_on_both_scans() {
        let mut rng = Rng(0x47ad_960e_30e2_2785);
        let mut claimed = 0usize;
        let mut cases = 0usize;
        let mut check = |line: &[u8]| {
            cases += 1;
            claimed += usize::from(agrees(line));
        };
        let edge: &[&[u8]] = &[
            b"", b"{}", b"null", b"[]", b"[null]", b"[\"2026-03-02T10:00:00Z\"]", b"\xef\xbb\xbf{}", b"\x00{}", b"\x0b{}",
            b"\x0c{}", b"{}\xc2\xa0", b"\t\r \n{}\r\n", b"{}x", br#"{"timestamp":"x","timestamp":"y"}"#,
            br#"{"timestamp":0,"timestamp":"x"}"#, br#"{"time\u0073tamp":"x","timestamp":"y"}"#,
            br#"{"timestamp":"a\u0000b"}"#, br#"{"timestamp":"a\uD800b"}"#, br#"{"x":"a\uD800b","timestamp":"y"}"#,
            br#"{"x":{"\uDFFF":0},"timestamp":"y"}"#, br#"{"timestamp":"\uD834\uDD1E"}"#,
            b"{\"x\":\"\xff\",\"timestamp\":\"y\"}", b"{\"timestamp\":\"\xff\"}", b"{\"x\":\"\xc0\xaf\",\"timestamp\":\"y\"}",
            b"{\"timestamp\":\"\xc0\xaf\"}", b"{\"\xc0\xaf\":0}", b"{\"x\":{\"\xc0\xaf\":0}}", b"{\"x\":\"a\x00b\"}",
            br#"{"timestamp":1e999}"#, br#"{"x":1e999}"#, br#"{"x":[{"timestamp":"x"}],"timestamp":"y"}"#,
            br#"{"x":{"timestamp":"x"},"timestamp":"y"}"#,
        ];
        let mut lines: Vec<Vec<u8>> = edge.iter().map(|l| l.to_vec()).collect();
        fixture_lines(&Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures"), &mut lines);
        for src in &lines {
            check(src);
            for end in 0..src.len().min(1024) {
                check(&src[..end]);
            }
            for _ in 0..128 {
                check(&mutated(&mut rng, src));
            }
        }
        // Escapes, quotes and stray bytes at every offset across the 16-byte windows, in values, keys and the
        // timestamp, at every start alignment.
        for n in 0..96 {
            let pad = "p".repeat(n);
            for escape in [r#"\""#, r#"\\"#, r#"\u0022"#, r#"\u005c"#, r#"\u12x4"#, r#"\u0000"#] {
                for s in [
                    format!(r#"{{"x":"{pad}{escape}","timestamp":"yes"}}"#),
                    format!(r#"{{"timestamp":"{pad}{escape}","x":true}}"#),
                    format!(r#"{{"{pad}{escape}":7,"timestamp":"yes"}}"#),
                    format!(r#"{{"a":"{pad}{escape}x{escape}"}}"#),
                ] {
                    for prefix in 0..33 {
                        let b = format!("{}{s}", " ".repeat(prefix));
                        check(b.as_bytes());
                    }
                    for end in 0..s.len() {
                        check(&s.as_bytes()[..end]);
                    }
                }
            }
            let s = format!(r#"{{"x":"{}"}}"#, "a".repeat(n));
            for pos in 6..s.len() - 2 {
                for c in [0, 1, 10, 31, b'\\', b'"', 0x80, 0xff] {
                    let mut b = s.as_bytes().to_vec();
                    b[pos] = c;
                    check(&b);
                }
            }
        }
        for depth in [127, 128, 129, 256, 1_000, 16_000] {
            let s = format!(r#"{{"x":{}true{},"timestamp":"yes"}}"#, "[".repeat(depth), "]".repeat(depth));
            check(s.as_bytes());
            check(&s.as_bytes()[..s.len() - 1]);
        }
        for n in [15, 16, 17, 31, 32, 33, 1 << 16, 1 << 20, (1 << 20) + 7] {
            let s = format!(r#"{{"x":"{}","timestamp":"yes"}}"#, "x".repeat(n));
            check(s.as_bytes());
            check(&s.as_bytes()[..s.len() - 1]);
        }
        for _ in 0..200_000 {
            let payload = value(&mut rng, 4);
            let t = value(&mut rng, 2);
            let prefix = if rng.n(2) == 0 { "\n \t\r" } else { "" };
            let b = match rng.n(8) {
                0 => format!(r#"{prefix}{{"x":{payload},"timestamp":{t}}}"#),
                1 => format!(r#"{prefix}{{"timestamp":"x","x":{payload}}}"#),
                2 => format!(r#"{prefix}{{"x":{payload},"timestamp":"x","timestamp":{t}}}"#),
                3 => format!(r#"{prefix}{{"x":{payload},"time\u0073tamp":{t}}}"#),
                4 => format!(r#"{prefix}{{"x":{payload},"k":{t}}}"#),
                5 => format!("{prefix}{{\"é\":{payload},\"timestamp\":\"x\"}}"),
                6 => format!("{prefix}{{\"x\":{payload},\"timestamp\":\"é中😀\"}}"),
                _ => format!(r#"{prefix}{{"x":{payload}}}"#),
            };
            check(b.as_bytes());
            check(&mutated(&mut rng, b.as_bytes()));
            check(&mutated(&mut rng, b.as_bytes()));
        }
        assert!(cases > 900_000, "{cases} cases");
        assert!(claimed > cases / 10, "{claimed} of {cases} claimed: the reader should claim the ordinary lines");
    }
}
