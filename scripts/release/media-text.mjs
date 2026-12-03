// The text a binary can carry, by format: every place a person or a tool can write words, without the compressed
// pixel and sample data, whose bytes spell words and addresses by chance. Each place is read as latin1 and as UTF-16
// in both byte orders and alignments, since EXIF's XP tags and MP4's 3GPP strings hold UTF-16. A file that is none of
// these formats is read whole, as latin1; one whose header claims a format but does not parse is read whole too, and
// `error` says why, so the scan can report it.
import { brotliDecompressSync, inflateSync } from "node:zlib";

/** JPEG: every segment, APPn (EXIF, XMP, ICC) and COM among them, and any bytes after EOI; not the scan data after SOS. */
function jpeg(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  const parts = [];
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xff) throw new Error(`no marker at byte ${i}`);
    while (b[i + 1] === 0xff) i++;
    const m = b[i + 1];
    if (m === 0xd9) {
      if (i + 2 < b.length) parts.push(b.subarray(i + 2));
      return parts;
    }
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      i += 2;
      continue;
    }
    if (i + 4 > b.length) throw new Error(`a segment cut short at byte ${i}`);
    const len = b.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > b.length) throw new Error(`a segment at byte ${i} runs past the end`);
    parts.push(b.subarray(i + 4, i + 2 + len));
    i += 2 + len;
    if (m === 0xda) {
      // Entropy-coded data runs to the next marker; FF 00 is a stuffed byte and FF D0-D7 a restart, both inside it.
      while (i < b.length && !(b[i] === 0xff && b[i + 1] !== 0x00 && !(b[i + 1] >= 0xd0 && b[i + 1] <= 0xd7))) i++;
    }
  }
  throw new Error("no end-of-image marker");
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** PNG: every chunk, tEXt, iTXt and zTXt (decompressed), eXIf, iCCP and any unknown one; not IDAT or fdAT. */
function png(b) {
  if (b.length < 8 || !b.subarray(0, 8).equals(PNG)) return null;
  const parts = [];
  let i = 8;
  while (i < b.length) {
    if (i + 12 > b.length) throw new Error(`a chunk cut short at byte ${i}`);
    const len = b.readUInt32BE(i);
    const type = b.toString("latin1", i + 4, i + 8);
    if (i + 12 + len > b.length) throw new Error(`${type} at byte ${i} runs past the end`);
    const data = b.subarray(i + 8, i + 8 + len);
    const nul = (from) => {
      const at = data.indexOf(0, from);
      if (at < 0) throw new Error(`${type} at byte ${i} has no separator`);
      return at;
    };
    if (type === "IDAT" || type === "fdAT") {
      // pixel data
    } else if (type === "zTXt" || type === "iCCP") {
      const k = nul(0);
      parts.push(data.subarray(0, k), inflateSync(data.subarray(k + 2)));
    } else if (type === "iTXt") {
      const k = nul(0);
      const compressed = data[k + 1] === 1;
      const lang = nul(k + 3);
      const translated = nul(lang + 1);
      const text = data.subarray(translated + 1);
      parts.push(data.subarray(0, k), data.subarray(k + 3, lang), data.subarray(lang + 1, translated), compressed ? inflateSync(text) : text);
    } else parts.push(data);
    i += 12 + len;
    if (type === "IEND") {
      if (i < b.length) parts.push(b.subarray(i));
      return parts;
    }
  }
  throw new Error("no IEND chunk");
}

/** MP4 and other ISO media: every top-level box but mdat, so moov with its udta, meta, ilst and uuid boxes, and free. */
function mp4(b) {
  if (b.length < 8 || b.toString("latin1", 4, 8) !== "ftyp") return null;
  const parts = [];
  let i = 0;
  while (i < b.length) {
    if (i + 8 > b.length) throw new Error(`a box cut short at byte ${i}`);
    let size = b.readUInt32BE(i);
    const type = b.toString("latin1", i + 4, i + 8);
    let head = 8;
    if (size === 1) {
      if (i + 16 > b.length) throw new Error(`${type} at byte ${i} cut short`);
      size = Number(b.readBigUInt64BE(i + 8));
      head = 16;
    } else if (size === 0) size = b.length - i;
    if (size < head || i + size > b.length) throw new Error(`${type} at byte ${i} runs past the end`);
    if (type !== "mdat") parts.push(b.subarray(i + head, i + size));
    i += size;
  }
  return parts;
}

const WOFF2_TAGS = ["cmap", "head", "hhea", "hmtx", "maxp", "name", "OS/2", "post", "cvt ", "fpgm", "glyf", "loca", "prep", "CFF ", "VORG", "EBDT", "EBLC", "gasp", "hdmx", "kern", "LTSH", "PCLT", "VDMX", "vhea", "vmtx", "BASE", "GDEF", "GPOS", "GSUB", "EBSC", "JSTF", "MATH", "CBDT", "CBLC", "COLR", "CPAL", "SVG ", "sbix", "acnt", "avar", "bdat", "bloc", "bsln", "cvar", "fdsc", "feat", "fmtx", "fvar", "gvar", "hsty", "just", "lcar", "mort", "morx", "opbd", "prop", "trak", "Zapf", "Silf", "Glat", "Gloc", "Feat", "Sill"];

/** A font's name table as strings: UTF-16BE for Unicode and Windows records, single bytes for Mac ones. */
function nameStrings(t) {
  const count = t.readUInt16BE(2);
  const strings = t.readUInt16BE(4);
  const out = [];
  for (let r = 0; r < count; r++) {
    const at = 6 + r * 12;
    const platform = t.readUInt16BE(at);
    const len = t.readUInt16BE(at + 8);
    const off = t.readUInt16BE(at + 10);
    const raw = t.subarray(strings + off, strings + off + len);
    out.push(platform === 1 ? raw.toString("latin1") : Buffer.from(raw).swap16().toString("utf16le"));
  }
  return out;
}

/** WOFF2: the name table, from the font's one Brotli stream. */
function woff2(b) {
  if (b.length < 48 || b.toString("latin1", 0, 4) !== "wOF2") return null;
  if (b.toString("latin1", 4, 8) === "ttcf") throw new Error("a font collection");
  const count = b.readUInt16BE(12);
  const compressed = b.readUInt32BE(20);
  let i = 48;
  const base128 = () => {
    let v = 0;
    for (let k = 0; k < 5; k++) {
      const x = b[i++];
      v = v * 128 + (x & 0x7f);
      if (!(x & 0x80)) return v;
    }
    throw new Error("a table length runs too long");
  };
  const tables = [];
  for (let t = 0; t < count; t++) {
    const flags = b[i++];
    const tag = (flags & 63) === 63 ? b.toString("latin1", i, (i += 4)) : WOFF2_TAGS[flags & 63];
    const version = flags >> 6;
    let length = base128();
    if ((tag === "glyf" || tag === "loca") ? version === 0 : version !== 0) length = base128();
    tables.push({ tag, length });
  }
  const data = brotliDecompressSync(b.subarray(i, i + compressed));
  let off = 0;
  for (const t of tables) {
    if (t.tag === "name") return nameStrings(data.subarray(off, off + t.length));
    off += t.length;
  }
  return [];
}

const FORMATS = [["JPEG", jpeg], ["PNG", png], ["MP4", mp4], ["WOFF2", woff2]];

/** A part as text: latin1, and UTF-16 little- and big-endian at both byte alignments. */
function views(part) {
  if (typeof part === "string") return part;
  const out = [part.toString("latin1")];
  for (const off of [0, 1]) {
    const p = part.subarray(off, off + ((part.length - off) & ~1));
    if (p.length < 2) continue;
    out.push(p.toString("utf16le"), Buffer.from(p).swap16().toString("utf16le"));
  }
  return out.join("\n");
}

/** What the scan reads of a binary: `{ format, text, error }`, `format` null for a file it reads whole. */
export function binaryText(bytes) {
  for (const [format, parse] of FORMATS) {
    let parts;
    try {
      parts = parse(bytes);
    } catch (e) {
      return { format, text: bytes.toString("latin1"), error: e.message };
    }
    if (parts) return { format, text: parts.map(views).join("\n"), error: null };
  }
  return { format: null, text: bytes.toString("latin1"), error: null };
}
