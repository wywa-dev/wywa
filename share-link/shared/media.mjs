// Byte-level checks for the five files. A card must be a plain PNG of the exact
// size with no text or EXIF chunks; the clip must be a plain H.264 MP4 of the
// right size and length with no metadata beyond an encoder tag; the still, the
// clip's first frame, must be a plain JFIF JPEG of the clip's size with no EXIF,
// XMP, ICC or comment segment. Nothing may trail the last chunk, box or marker.

import { CLIP_SECONDS, FILE_SLOTS } from "./safe-json.mjs";

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const PNG_CHUNKS = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "pHYs", "sBIT", "bKGD"]);

const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const u16 = (b, o) => (b[o] << 8) | b[o + 1];
const fourcc = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
const printable = (t) => t.replace(/[^\x20-\x7e]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`);

export function inspectPng(b) {
  if (b.length < 8 + 25 + 12 || !PNG_SIGNATURE.every((v, i) => b[i] === v)) return { ok: false, error: "not a PNG file" };
  let o = 8;
  let width = 0;
  let height = 0;
  let hasData = false;
  while (o + 12 <= b.length) {
    const len = u32(b, o);
    const type = fourcc(b, o + 4);
    if (len > b.length - o - 12) return { ok: false, error: "PNG chunk runs past the end of the file" };
    if (o === 8) {
      if (type !== "IHDR" || len !== 13) return { ok: false, error: "PNG does not start with IHDR" };
      width = u32(b, o + 8);
      height = u32(b, o + 12);
    } else if (type === "IHDR" || !PNG_CHUNKS.has(type)) {
      return { ok: false, error: `PNG carries a ${printable(type)} chunk; only image data is accepted` };
    }
    o += 12 + len;
    if (type === "IDAT" && len > 0) hasData = true;
    if (type === "IEND") {
      if (len !== 0 || !hasData) return { ok: false, error: "PNG ends without a complete picture" };
      if (o !== b.length) return { ok: false, error: "data after the end of the PNG" };
      return { ok: true, type: "image/png", width, height };
    }
  }
  return { ok: false, error: "PNG has no IEND chunk" };
}

// JPEG markers a plain picture needs: frame headers, tables, restart intervals and scans. APP0 must be JFIF.
const JPEG_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc4, 0xdb, 0xdd, 0xda, 0xe0]);
const JPEG_NAMES = { 0xfe: "COM", ...Object.fromEntries(Array.from({ length: 16 }, (_, i) => [0xe0 + i, `APP${i}`])) };

export function inspectJpeg(b) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return { ok: false, error: "not a JPEG file" };
  let o = 2;
  let width = 0;
  let height = 0;
  let scans = 0;
  let app0 = false;
  for (;;) {
    if (o + 2 > b.length || b[o] !== 0xff) return { ok: false, error: "JPEG has no end marker" };
    while (b[o + 1] === 0xff && o + 2 < b.length) o++;
    const marker = b[o + 1];
    if (marker === 0xd9) {
      if (!scans || !width) return { ok: false, error: "JPEG ends before its picture" };
      if (o + 2 !== b.length) return { ok: false, error: "data after the end of the JPEG" };
      return { ok: true, type: "image/jpeg", width, height };
    }
    if (!JPEG_MARKERS.has(marker)) {
      const name = JPEG_NAMES[marker] ?? `0x${marker.toString(16)}`;
      return { ok: false, error: `JPEG carries a ${name} segment; only the picture is accepted` };
    }
    if (o + 4 > b.length) return { ok: false, error: "JPEG segment runs past the end of the file" };
    const len = u16(b, o + 2);
    if (len < 2 || o + 2 + len > b.length) return { ok: false, error: "JPEG segment runs past the end of the file" };
    const body = o + 4;
    if (marker === 0xe0) {
      if (app0) return { ok: false, error: "JPEG carries two APP0 segments" };
      app0 = true;
      if (!(len >= 7 && fourcc(b, body) === "JFIF" && b[body + 4] === 0)) return { ok: false, error: "JPEG carries an APP0 that is not JFIF" };
      if (len !== 16 || b[body + 12] !== 0 || b[body + 13] !== 0) return { ok: false, error: "JPEG carries an APP0 that is not a plain JFIF header (a thumbnail or extra bytes)" };
    }
    if (marker === 0xdd && len !== 4) return { ok: false, error: "JPEG restart interval is not 4 bytes" };
    if (marker >= 0xc0 && marker <= 0xc2) {
      if (width) return { ok: false, error: "JPEG has two frame headers" };
      if (len < 8 || len !== 8 + 3 * b[body + 5]) return { ok: false, error: "JPEG frame header is the wrong length" };
      height = u16(b, body + 1);
      width = u16(b, body + 3);
      if (!width || !height) return { ok: false, error: "JPEG frame header gives no size" };
    }
    o += 2 + len;
    if (marker === 0xda) {
      if (!width) return { ok: false, error: "JPEG scan before its frame header" };
      scans++;
      for (; o + 1 < b.length; o++) {
        if (b[o] !== 0xff) continue;
        let m = o + 1;
        while (b[m] === 0xff && m + 1 < b.length) m++;
        if (b[m] !== 0 && (b[m] < 0xd0 || b[m] > 0xd7)) break;
        o = m;
      }
    }
  }
}

/** The still stands for the clip, so it must be the clip's size. */
export function checkStill(still, clip) {
  if (still.width === clip.width && still.height === clip.height) return { ok: true };
  return { ok: false, error: `still is ${still.width} × ${still.height}; it must match the clip, ${clip.width} × ${clip.height}` };
}

const INSPECT = { "image/png": inspectPng, "image/jpeg": inspectJpeg, "video/mp4": inspectMp4 };

const MP4_BRANDS = new Set(["isom", "iso2", "iso4", "iso5", "iso6", "mp41", "mp42", "avc1", "M4V "]);
const MP4_CHILDREN = {
  "": new Set(["ftyp", "moov", "mdat", "free", "skip", "wide"]),
  moov: new Set(["mvhd", "trak", "udta", "iods", "free", "skip"]),
  trak: new Set(["tkhd", "edts", "mdia", "udta", "tref", "free"]),
  edts: new Set(["elst"]),
  mdia: new Set(["mdhd", "hdlr", "minf", "elng"]),
  minf: new Set(["vmhd", "smhd", "nmhd", "dinf", "stbl"]),
  stbl: new Set(["stsd", "stts", "stss", "ctts", "stsc", "stsz", "stz2", "stco", "co64", "sgpd", "sbgp", "sdtp", "cslg"]),
  udta: new Set(["meta"]),
  meta: new Set(["hdlr", "ilst"]),
  ilst: new Set(["©too"]),
};
const FULL_BOX = new Set(["meta"]);

function boxes(b, start, end) {
  const out = [];
  let o = start;
  while (o < end) {
    if (end - o < 8) return { error: "MP4 box header runs past its parent" };
    let size = u32(b, o);
    const type = fourcc(b, o + 4);
    let header = 8;
    if (size === 1) {
      if (end - o < 16) return { error: "MP4 box header runs past its parent" };
      size = u32(b, o + 8) * 2 ** 32 + u32(b, o + 12);
      header = 16;
    } else if (size === 0) {
      size = end - o;
    }
    if (size < header || o + size > end) return { error: `MP4 ${printable(type)} box runs past its parent` };
    out.push({ type, start: o, body: o + header, end: o + size });
    o += size;
  }
  return { list: out };
}

function walk(b, parent, start, end, found, depth) {
  if (depth > 12) return "MP4 nests too deeply";
  const r = boxes(b, start, end);
  if (r.error) return r.error;
  const allowed = MP4_CHILDREN[parent];
  for (const box of r.list) {
    if (!allowed.has(box.type)) {
      const where = parent ? `inside ${printable(parent)}` : "at the top level";
      return `MP4 carries a ${printable(box.type)} box ${where}; only plain video and audio are accepted`;
    }
    if (box.type === "trak") found.tracks.push((found.track = {}));
    if (box.type === "mvhd") {
      const v = b[box.body];
      found.timescale = u32(b, box.body + (v === 1 ? 20 : 12));
      found.duration = v === 1 ? u32(b, box.body + 24) * 2 ** 32 + u32(b, box.body + 28) : u32(b, box.body + 16);
    }
    if (box.type === "tkhd" && found.track) {
      const at = box.body + (b[box.body] === 1 ? 88 : 76);
      found.track.width = u32(b, at) / 65536;
      found.track.height = u32(b, at + 4) / 65536;
    }
    if (box.type === "hdlr" && parent === "mdia" && found.track) found.track.handler = fourcc(b, box.body + 8);
    if (box.type === "stsd" && found.track && box.end - box.body >= 16) found.track.codec = fourcc(b, box.body + 12);
    if (MP4_CHILDREN[box.type]) {
      const err = walk(b, box.type, box.body + (FULL_BOX.has(box.type) ? 4 : 0), box.end, found, depth + 1);
      if (err) return err;
    }
  }
  return null;
}

export function inspectMp4(b) {
  if (b.length < 16 || fourcc(b, 4) !== "ftyp") return { ok: false, error: "not an MP4 file" };
  const brand = fourcc(b, 8);
  if (!MP4_BRANDS.has(brand)) return { ok: false, error: `MP4 brand ${printable(brand)} is not accepted` };
  const found = { tracks: [], track: null };
  const err = walk(b, "", 0, b.length, found, 0);
  if (err) return { ok: false, error: err };
  const video = found.tracks.filter((t) => t.handler === "vide");
  const audio = found.tracks.filter((t) => t.handler === "soun");
  if (video.length !== 1) return { ok: false, error: "MP4 must have exactly one video track" };
  if (!["avc1", "avc3"].includes(video[0].codec)) return { ok: false, error: "the video track must be H.264" };
  if (audio.length > 1 || (audio.length === 1 && audio[0].codec !== "mp4a")) return { ok: false, error: "audio must use at most one mp4a track" };
  if (found.tracks.length !== video.length + audio.length) return { ok: false, error: "MP4 has a track that is neither video nor audio" };
  if (!found.timescale) return { ok: false, error: "MP4 has no movie header" };
  const seconds = found.duration / found.timescale;
  return { ok: true, type: "video/mp4", width: video[0].width, height: video[0].height, seconds, audio: audio.length === 1 };
}

/** Checks one file's bytes against its slot. */
export function checkSlot(slot, bytes) {
  const spec = FILE_SLOTS[slot];
  if (!spec) return { ok: false, error: `unknown file slot ${slot}` };
  if (bytes.length > spec.maxBytes) return { ok: false, error: `${slot} is ${bytes.length} bytes; the limit is ${spec.maxBytes}` };
  const info = INSPECT[spec.type](bytes);
  if (!info.ok) return { ok: false, error: `${slot}: ${info.error}` };
  const sizes = spec.sizes ?? [[spec.width, spec.height]];
  if (!sizes.some(([width, height]) => info.width === width && info.height === height)) {
    const expected = sizes.map(([width, height]) => width + " × " + height).join(" or ");
    return { ok: false, error: `${slot} is ${info.width} × ${info.height}; it must be ${expected}` };
  }
  if (spec.type === "video/mp4" && (info.seconds < CLIP_SECONDS.min || info.seconds > CLIP_SECONDS.max)) {
    return { ok: false, error: `clip is ${info.seconds.toFixed(1)} s; it must be ${CLIP_SECONDS.min} to ${CLIP_SECONDS.max} s` };
  }
  return { ...info, bytes: bytes.length };
}
