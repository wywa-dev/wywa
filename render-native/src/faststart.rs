//! The finished clip with `moov` in front of its media, on every platform, so a browser can start it from its first
//! request instead of first asking for the file's end. It runs after the clip has met the size limit.

/// Rewrites the MP4 at `path` with `moov` before the first `mdat`. Samples keep their bytes.
pub fn moov_first_file(path: &str) -> Result<(), String> {
    let file = std::fs::read(path).map_err(|e| format!("{path}: {e}"))?;
    let moved = moov_first(&file)?;
    if moved != file {
        std::fs::write(path, moved).map_err(|e| format!("{path}: {e}"))?;
    }
    Ok(())
}

/// The file with `moov` moved in front of the first `mdat`. The bytes from that `mdat` up to `moov` move later by
/// `moov`'s length, so only chunk offsets pointing into them change; media after `moov` stays where it was. A `moov`
/// sized to the end of the file (size 0) gets its length written out, since it no longer ends the file.
fn moov_first(f: &[u8]) -> Result<Vec<u8>, String> {
    let boxes = top_boxes(f)?;
    let find = |t: &[u8; 4]| boxes.iter().find(|b| &b.kind == t).copied();
    let (Some(mdat), Some(moov)) = (find(b"mdat"), find(b"moov")) else { return Err("the clip has no mdat or moov box".into()) };
    if moov.at < mdat.at {
        return Ok(f.to_vec());
    }
    let mut m = f[moov.at..moov.at + moov.size].to_vec();
    if u32_at(f, moov.at) == 0 {
        let size = u32::try_from(moov.size).map_err(|_| "the clip's moov is too large to size")?;
        m[..4].copy_from_slice(&size.to_be_bytes());
    }
    let moved = (mdat.at as u64)..(moov.at as u64);
    shift_chunk_offsets(&mut m, moov.header, moov.size, &moved, moov.size as u64)?;
    let mut out = Vec::with_capacity(f.len());
    out.extend_from_slice(&f[..mdat.at]);
    out.extend_from_slice(&m);
    out.extend_from_slice(&f[mdat.at..moov.at]);
    out.extend_from_slice(&f[moov.at + moov.size..]);
    Ok(out)
}

#[derive(Clone, Copy)]
struct Box4 {
    at: usize,
    size: usize,
    header: usize,
    kind: [u8; 4],
}

/// The box at `i` inside `[i, end)`: its size, read as a 32-bit size, a 64-bit size (size 1) or to `end` (size 0),
/// and the length of its header, which for a `uuid` box includes its 16-byte user type. `None` when it does not fit.
fn header(f: &[u8], i: usize, end: usize) -> Option<Box4> {
    if i + 8 > end {
        return None;
    }
    let kind: [u8; 4] = f[i + 4..i + 8].try_into().unwrap();
    let (size, mut header) = match u32_at(f, i) {
        0 => (end - i, 8),
        1 if i + 16 <= end => (usize::try_from(u64::from_be_bytes(f[i + 8..i + 16].try_into().unwrap())).ok()?, 16),
        1 => return None,
        s => (s, 8),
    };
    if &kind == b"uuid" {
        header += 16;
    }
    (size >= header && size <= end - i).then_some(Box4 { at: i, size, header, kind })
}

/// The top-level boxes of an MP4.
fn top_boxes(f: &[u8]) -> Result<Vec<Box4>, String> {
    let mut boxes = Vec::new();
    let mut i = 0;
    while i < f.len() {
        let b = header(f, i, f.len()).ok_or("the clip's boxes run past its end")?;
        boxes.push(b);
        i += b.size;
    }
    Ok(boxes)
}

/// Adds `delta` to every chunk offset (`stco`, `co64`) under `[start, end)` of a `moov` that points into `moved`.
fn shift_chunk_offsets(m: &mut [u8], start: usize, end: usize, moved: &std::ops::Range<u64>, delta: u64) -> Result<(), String> {
    let mut i = start;
    while i < end {
        let b = header(m, i, end).ok_or("the clip's moov box is malformed")?;
        let body = i + b.header;
        match &b.kind {
            b"trak" | b"mdia" | b"minf" | b"stbl" => shift_chunk_offsets(m, body, i + b.size, moved, delta)?,
            b"stco" | b"co64" => {
                let width = if &b.kind == b"co64" { 8 } else { 4 };
                if body + 8 > i + b.size {
                    return Err("the clip's chunk offset table is malformed".into());
                }
                let count = u32_at(m, body + 4);
                if body + 8 + count * width > i + b.size {
                    return Err("the clip's chunk offset table is malformed".into());
                }
                for k in 0..count {
                    let at = body + 8 + k * width;
                    let v = if width == 8 { u64::from_be_bytes(m[at..at + 8].try_into().unwrap()) } else { u32_at(m, at) as u64 };
                    if !moved.contains(&v) {
                        continue;
                    }
                    if width == 8 {
                        m[at..at + 8].copy_from_slice(&(v + delta).to_be_bytes());
                    } else {
                        let v = u32::try_from(v + delta).map_err(|_| "the clip is too large for 32-bit chunk offsets")?;
                        m[at..at + 4].copy_from_slice(&v.to_be_bytes());
                    }
                }
            }
            _ => {}
        }
        i += b.size;
    }
    Ok(())
}

/// The size of the box at `i`, reading a 64-bit size and a size of 0 (to `end`) as MP4 allows.
pub fn box_size(f: &[u8], i: usize, end: usize) -> usize {
    header(f, i, end).map_or(0, |b| b.size)
}

pub fn u32_at(f: &[u8], i: usize) -> usize {
    u32::from_be_bytes([f[i], f[i + 1], f[i + 2], f[i + 3]]) as usize
}

#[cfg(test)]
mod tests {
    use super::*;

    fn boxed(t: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let mut b = ((body.len() + 8) as u32).to_be_bytes().to_vec();
        b.extend_from_slice(t);
        b.extend_from_slice(body);
        b
    }

    #[test]
    fn moov_first_keeps_every_chunk_offset_on_its_sample() {
        let ftyp = boxed(b"ftyp", b"isom\0\0\x02\0");
        let mdat = boxed(b"mdat", b"AAAABBBBBB");
        let a = (ftyp.len() + 8) as u32;
        let b = a + 4;
        let stco = boxed(b"stco", &[&[0u8; 4][..], &2u32.to_be_bytes(), &a.to_be_bytes(), &b.to_be_bytes()].concat());
        let co64 = boxed(b"co64", &[&[0u8; 4][..], &1u32.to_be_bytes(), &(b as u64).to_be_bytes()].concat());
        let trak = |chunks: &[u8]| boxed(b"trak", &boxed(b"mdia", &boxed(b"minf", &boxed(b"stbl", chunks))));
        let moov = boxed(b"moov", &[boxed(b"mvhd", &[0; 4]), trak(&stco), trak(&co64)].concat());
        let file = [ftyp.clone(), mdat.clone(), moov.clone()].concat();

        let out = moov_first(&file).unwrap();
        let order: Vec<_> = top_boxes(&out).unwrap().iter().map(|b| b.kind).collect();
        assert_eq!(order, [*b"ftyp", *b"moov", *b"mdat"]);
        assert_eq!(out.len(), file.len());
        let at = |needle: &[u8]| out.windows(4).position(|w| w == needle).unwrap();
        let (s, c) = (at(b"stco"), at(b"co64"));
        let first = u32_at(&out, s + 12);
        let second = u32_at(&out, s + 16);
        let wide = u64::from_be_bytes(out[c + 12..c + 20].try_into().unwrap()) as usize;
        assert_eq!(&out[first..first + 4], b"AAAA");
        assert_eq!(&out[second..second + 6], b"BBBBBB");
        assert_eq!(wide, second);
        assert_eq!(moov_first(&out).unwrap(), out);
    }

    /// Every chunk offset under the file's `moov`, in order.
    fn chunk_offsets(f: &[u8]) -> Vec<usize> {
        fn walk(f: &[u8], start: usize, end: usize, out: &mut Vec<usize>) {
            let mut i = start;
            while let Some(b) = header(f, i, end) {
                let body = i + b.header;
                match &b.kind {
                    b"moov" | b"trak" | b"mdia" | b"minf" | b"stbl" => walk(f, body, i + b.size, out),
                    b"stco" | b"co64" => {
                        let width = if &b.kind == b"co64" { 8 } else { 4 };
                        for k in 0..u32_at(f, body + 4) {
                            let at = body + 8 + k * width;
                            out.push(if width == 8 { u64::from_be_bytes(f[at..at + 8].try_into().unwrap()) as usize } else { u32_at(f, at) });
                        }
                    }
                    _ => {}
                }
                i += b.size;
                if i >= end {
                    break;
                }
            }
        }
        let mut out = Vec::new();
        walk(f, 0, f.len(), &mut out);
        out
    }

    /// `after` holds `before`'s boxes with `moov` first and every chunk's first bytes where its offset says.
    fn same_samples(before: &[u8], after: &[u8]) {
        let order: Vec<_> = top_boxes(after).unwrap().iter().map(|b| b.kind).collect();
        assert_eq!(order.iter().position(|k| k == b"moov") < order.iter().position(|k| k == b"mdat"), true, "moov first: {order:?}");
        assert_eq!(after.len(), before.len());
        let (a, b) = (chunk_offsets(before), chunk_offsets(after));
        assert_eq!(a.len(), b.len());
        assert!(!a.is_empty());
        let boxes = top_boxes(before).unwrap();
        for (x, y) in a.iter().zip(&b) {
            let holder = boxes.iter().find(|b| &b.kind == b"mdat" && (b.at + b.header..b.at + b.size).contains(x)).expect("every chunk is in an mdat");
            let n = 16.min(holder.at + holder.size - x);
            assert_eq!(&before[*x..x + n], &after[*y..y + n], "the chunk at {x} moved to {y}");
        }
        assert_eq!(moov_first(after).unwrap(), after, "a second pass changes nothing");
    }

    fn trak(chunks: &[u8]) -> Vec<u8> {
        boxed(b"trak", &boxed(b"mdia", &boxed(b"minf", &boxed(b"stbl", chunks))))
    }

    fn stco(offsets: &[u32]) -> Vec<u8> {
        boxed(b"stco", &[&[0u8; 4][..], &(offsets.len() as u32).to_be_bytes(), &offsets.iter().flat_map(|o| o.to_be_bytes()).collect::<Vec<_>>()].concat())
    }

    #[test]
    fn media_after_moov_keeps_its_offsets() {
        let ftyp = boxed(b"ftyp", b"isom\0\0\x02\0");
        let free = boxed(b"free", b"");
        let first = boxed(b"mdat", b"AAAABBBB");
        let a = (ftyp.len() + free.len() + 8) as u32;
        let moov_len = boxed(b"moov", &[boxed(b"mvhd", &[0; 4]), trak(&stco(&[0, 0, 0]))].concat()).len() as u32;
        let z = a + 8 + moov_len + 8;
        let moov = boxed(b"moov", &[boxed(b"mvhd", &[0; 4]), trak(&stco(&[a, a + 4, z]))].concat());
        let file = [ftyp, free, first, moov, boxed(b"mdat", b"ZZZZYYYY")].concat();
        assert_eq!(&file[z as usize..z as usize + 4], b"ZZZZ");
        same_samples(&file, &moov_first(&file).unwrap());
    }

    #[test]
    fn a_moov_with_a_64_bit_size_moves_whole() {
        let ftyp = boxed(b"ftyp", b"isom\0\0\x02\0");
        let mdat = boxed(b"mdat", b"AAAABBBB");
        let a = (ftyp.len() + 8) as u32;
        let body = [boxed(b"mvhd", &[0; 4]), trak(&stco(&[a, a + 4]))].concat();
        let moov = [&1u32.to_be_bytes()[..], b"moov", &((body.len() + 16) as u64).to_be_bytes(), &body].concat();
        let file = [ftyp, mdat, moov].concat();
        same_samples(&file, &moov_first(&file).unwrap());
    }

    #[test]
    fn a_moov_sized_to_the_end_gets_its_length_when_it_moves() {
        let ftyp = boxed(b"ftyp", b"isom\0\0\x02\0");
        let mdat = boxed(b"mdat", b"AAAABBBB");
        let a = (ftyp.len() + 8) as u32;
        let mut moov = boxed(b"moov", &[boxed(b"mvhd", &[0; 4]), trak(&stco(&[a, a + 4]))].concat());
        let len = moov.len();
        moov[..4].copy_from_slice(&0u32.to_be_bytes());
        let file = [ftyp, mdat, moov].concat();
        let out = moov_first(&file).unwrap();
        let moved = top_boxes(&out).unwrap().into_iter().find(|b| &b.kind == b"moov").unwrap();
        assert_eq!(u32_at(&out, moved.at), len, "the moved moov states its length");
        same_samples(&file, &out);
    }

    /// A real clip laid out `ftyp, free, mdat, moov, mdat`, the second `mdat` holding samples after `moov`.
    #[test]
    fn a_clip_with_media_on_both_sides_of_moov_keeps_every_chunk() {
        let file = include_bytes!("../tests/faststart/two-mdats.mp4");
        same_samples(file, &moov_first(file).unwrap());
    }

    #[test]
    fn a_uuid_box_needs_its_user_type() {
        let ftyp = boxed(b"ftyp", b"isom\0\0\x02\0");
        for short in [0usize, 8, 15] {
            let file = [ftyp.clone(), boxed(b"uuid", &vec![0; short])].concat();
            assert!(top_boxes(&file).is_err(), "a uuid box of {} bytes", short + 8);
            let wide = [ftyp.clone(), [&1u32.to_be_bytes()[..], b"uuid", &((short + 16) as u64).to_be_bytes(), &vec![0; short]].concat()].concat();
            assert!(top_boxes(&wide).is_err(), "a 64-bit uuid box of {} bytes", short + 16);
        }
        let whole = [ftyp.clone(), boxed(b"uuid", &[7; 16])].concat();
        assert_eq!(top_boxes(&whole).unwrap()[1].header, 24);
        let wide = [ftyp, [&1u32.to_be_bytes()[..], b"uuid", &32u64.to_be_bytes(), &[7; 16]].concat()].concat();
        assert_eq!(top_boxes(&wide).unwrap()[1].header, 32);
    }
}
