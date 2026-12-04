// The text a binary can carry, by format: every place a person or a tool can write words, without the compressed
// pixel and sample data, whose bytes spell words and addresses by chance. Each place is read as latin1, UTF-8 and
// UTF-16 in both byte orders and alignments, since EXIF's XP tags and MP4's 3GPP strings hold UTF-16 and XMP and
// iTXt hold UTF-8. A file that is none of these formats is read whole, as latin1. One whose signature claims a
// format but does not parse, or whose compressed text would outgrow the file's budget, is read whole too, and
// `error` says why. An MP4 with a text or timed-metadata track, whose samples in mdat are words the scan does not
// read, comes back with `review` saying so. The scan reports both.
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";

/** The most a file's compressed text may decompress to, in all: enough for any real metadata, not for a bomb. */
export const BUDGET = 8 << 20;

class Budget {
  constructor(max) {
    this.left = max;
  }
  take(decompress, data, what) {
    let out;
    try {
      out = decompress(data, { maxOutputLength: Math.max(1, this.left) });
    } catch (e) {
      if (e.code === "ERR_BUFFER_TOO_LARGE") throw new Error(`${what} would decompress past the ${BUDGET >> 20} MiB budget`);
      throw new Error(`${what} does not decompress (${e.code ?? e.message})`);
    }
    this.charge(out.length, what);
    return out;
  }
  /** Counts `size` bytes of text against the budget, decompressed or decoded. */
  charge(size, what) {
    if (size > this.left) throw new Error(`${what} would decompress past the ${BUDGET >> 20} MiB budget`);
    this.left -= size;
  }
}

/** JPEG: every segment, APPn (EXIF, XMP, ICC) and COM among them, between scans too, and any bytes after EOI. */
function jpeg(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  const parts = [];
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xff) throw new Error(`no marker at byte ${i}`);
    while (b[i + 1] === 0xff) i++;
    const m = b[i + 1];
    if (m === undefined) throw new Error("fill bytes run to the end");
    if (m === 0xd9) {
      if (i + 2 < b.length) parts.push(b.subarray(i + 2));
      return { parts };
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
      // Entropy-coded data runs to the next marker. Inside it, a run of FF fill bytes ends in 00 (a stuffed FF) or in
      // D0-D7 (a restart); a run that ends in anything else is the next marker, which the loop above reads.
      while (i < b.length) {
        if (b[i] !== 0xff) {
          i++;
          continue;
        }
        let j = i;
        while (b[j + 1] === 0xff) j++;
        const n = b[j + 1];
        if (n === 0x00 || (n >= 0xd0 && n <= 0xd7)) i = j + 2;
        else break;
      }
    }
  }
  throw new Error("no end-of-image marker");
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** PNG: every chunk, tEXt, iTXt and zTXt (decompressed), eXIf, iCCP and any unknown one, and bytes after IEND; not IDAT. */
function png(b, budget) {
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
      parts.push(data.subarray(0, k), budget.take(inflateSync, data.subarray(k + 2), type));
    } else if (type === "iTXt") {
      // keyword\0 flag method language\0 translated\0 text, the last two UTF-8 by the spec but latin1 in some writers
      const k = nul(0);
      const compressed = data[k + 1] === 1;
      const lang = nul(k + 3);
      const translated = nul(lang + 1);
      const text = data.subarray(translated + 1);
      parts.push(data.subarray(0, k), data.subarray(k + 3, lang), data.subarray(lang + 1, translated), compressed ? budget.take(inflateSync, text, type) : text);
    } else parts.push(data);
    i += 12 + len;
    if (type === "IEND") {
      if (i < b.length) parts.push(b.subarray(i));
      return { parts };
    }
  }
  throw new Error("no IEND chunk");
}

/** ISO boxes in `b` from `start` to `end`: type, payload start and end. */
function boxes(b, start, end) {
  const out = [];
  let i = start;
  while (i < end) {
    if (i + 8 > end) throw new Error(`a box cut short at byte ${i}`);
    let size = b.readUInt32BE(i);
    const type = b.toString("latin1", i + 4, i + 8);
    let head = 8;
    if (size === 1) {
      if (i + 16 > end) throw new Error(`${type} at byte ${i} cut short`);
      size = Number(b.readBigUInt64BE(i + 8));
      head = 16;
    } else if (size === 0) size = end - i;
    if (size < head || i + size > end) throw new Error(`${type} at byte ${i} runs past its parent`);
    out.push({ type, from: i + head, to: i + size });
    i += size;
  }
  return out;
}

/** Handlers and sample entries whose samples are words: text, subtitles, captions and timed metadata. */
const TEXT_TRACKS = new Set(["text", "sbtl", "subt", "clcp", "meta", "tx3g", "wvtt", "stpp", "mett", "metx", "urim", "c608", "c708"]);

/** The handler and sample-entry types of each track in a moov, to find the ones whose samples hold words. */
function trackKinds(b, moov) {
  const kinds = [];
  for (const trak of boxes(b, moov.from, moov.to).filter((x) => x.type === "trak")) {
    for (const mdia of boxes(b, trak.from, trak.to).filter((x) => x.type === "mdia")) {
      for (const x of boxes(b, mdia.from, mdia.to)) {
        if (x.type === "hdlr" && x.to - x.from >= 12) kinds.push(b.toString("latin1", x.from + 8, x.from + 12));
        if (x.type !== "minf") continue;
        for (const stbl of boxes(b, x.from, x.to).filter((y) => y.type === "stbl")) {
          for (const stsd of boxes(b, stbl.from, stbl.to).filter((y) => y.type === "stsd")) {
            // full box (4) and entry count (4), then the sample entries
            if (stsd.to - stsd.from >= 8) for (const e of boxes(b, stsd.from + 8, stsd.to)) kinds.push(e.type);
          }
        }
      }
    }
  }
  return kinds;
}

/** MP4 and other ISO media: every top-level box but mdat, so moov with its udta, meta, ilst and uuid boxes, and free. */
function mp4(b) {
  if (b.length < 8 || b.toString("latin1", 4, 8) !== "ftyp") return null;
  const top = boxes(b, 0, b.length);
  const parts = top.filter((x) => x.type !== "mdat").map((x) => b.subarray(x.from, x.to));
  const text = top.filter((x) => x.type === "moov").flatMap((m) => trackKinds(b, m)).filter((k) => TEXT_TRACKS.has(k));
  return { parts, review: text.length ? `a text or timed-metadata track (${[...new Set(text)].join(", ")}) whose samples in mdat are not read` : null };
}

const WOFF2_TAGS = ["cmap", "head", "hhea", "hmtx", "maxp", "name", "OS/2", "post", "cvt ", "fpgm", "glyf", "loca", "prep", "CFF ", "VORG", "EBDT", "EBLC", "gasp", "hdmx", "kern", "LTSH", "PCLT", "VDMX", "vhea", "vmtx", "BASE", "GDEF", "GPOS", "GSUB", "EBSC", "JSTF", "MATH", "CBDT", "CBLC", "COLR", "CPAL", "SVG ", "sbix", "acnt", "avar", "bdat", "bloc", "bsln", "cvar", "fdsc", "feat", "fmtx", "fvar", "gvar", "hsty", "just", "lcar", "mort", "morx", "opbd", "prop", "trak", "Zapf", "Silf", "Glat", "Gloc", "Feat", "Sill"];
/** Tables that hold words: names, the meta table's data, PostScript glyph names and SVG documents. */
const TEXT_TABLES = new Set(["meta", "post", "SVG "]);

/** A font's name table as strings: UTF-16BE for Unicode and Windows records, single bytes for Mac ones. Each span is
 * decoded once however many records point at it, and every distinct one counts against the budget. */
function nameStrings(t, budget) {
  if (t.length < 6) throw new Error("a name table cut short");
  const count = t.readUInt16BE(2);
  const strings = t.readUInt16BE(4);
  if (6 + count * 12 > t.length) throw new Error("name records run past the table");
  const seen = new Set();
  const out = [];
  for (let r = 0; r < count; r++) {
    const at = 6 + r * 12;
    const mac = t.readUInt16BE(at) === 1;
    const len = t.readUInt16BE(at + 8);
    const off = t.readUInt16BE(at + 10);
    if (strings + off + len > t.length) throw new Error(`name record ${r} runs past the table`);
    const key = `${mac}:${off}:${len}`;
    if (seen.has(key)) continue;
    seen.add(key);
    budget.charge(len, "the name table's strings");
    const raw = t.subarray(strings + off, strings + off + len);
    out.push(mac ? raw.toString("latin1") : Buffer.from(raw.subarray(0, raw.length & ~1)).swap16().toString("utf16le"));
  }
  return out;
}

/** An SVG table's gzipped documents, decompressed: the table itself is read whole, which covers the plain ones. Each
 * span is checked against the table, and each gzipped one is decompressed once, against the budget. */
function svgDocuments(t, budget) {
  if (t.length < 10) throw new Error("an SVG table cut short");
  const list = t.readUInt32BE(2);
  if (list + 2 > t.length) throw new Error("the SVG document list runs past the table");
  const count = t.readUInt16BE(list);
  if (list + 2 + count * 12 > t.length) throw new Error("SVG document records run past the table");
  const seen = new Set();
  const out = [];
  for (let r = 0; r < count; r++) {
    const at = list + 2 + r * 12;
    const off = t.readUInt32BE(at + 4);
    const len = t.readUInt32BE(at + 8);
    if (list + off + len > t.length) throw new Error(`SVG document ${r} runs past the table`);
    const doc = t.subarray(list + off, list + off + len);
    const key = `${off}:${len}`;
    if (doc[0] !== 0x1f || doc[1] !== 0x8b || seen.has(key)) continue;
    seen.add(key);
    out.push(budget.take(gunzipSync, doc, `SVG document ${r}`));
  }
  return out;
}

/** WOFF2: the name table and the other tables that hold words, the metadata block (XML) and the private block. */
function woff2(b, budget) {
  if (b.length < 4 || b.toString("latin1", 0, 4) !== "wOF2") return null;
  if (b.length < 48) throw new Error("a header cut short");
  if (b.toString("latin1", 4, 8) === "ttcf") throw new Error("a font collection");
  if (b.readUInt32BE(8) !== b.length) throw new Error(`a header that says ${b.readUInt32BE(8)} bytes, in ${b.length}`);
  const count = b.readUInt16BE(12);
  const compressed = b.readUInt32BE(20);
  const [metaOffset, metaLength, metaOrig, privOffset, privLength] = [28, 32, 36, 40, 44].map((o) => b.readUInt32BE(o));
  let i = 48;
  const byte = () => {
    if (i >= b.length) throw new Error("a table directory cut short");
    return b[i++];
  };
  const base128 = () => {
    let v = 0;
    for (let k = 0; k < 5; k++) {
      const x = byte();
      v = v * 128 + (x & 0x7f);
      if (!(x & 0x80)) return v;
    }
    throw new Error("a table length runs too long");
  };
  const tables = [];
  for (let t = 0; t < count; t++) {
    const flags = byte();
    let tag = WOFF2_TAGS[flags & 63];
    if ((flags & 63) === 63) {
      if (i + 4 > b.length) throw new Error("a table tag cut short");
      tag = b.toString("latin1", i, (i += 4));
    }
    const version = flags >> 6;
    let length = base128();
    if ((tag === "glyf" || tag === "loca") ? version === 0 : version !== 0) length = base128();
    tables.push({ tag, length });
  }
  const streamEnd = i + compressed;
  if (streamEnd > b.length) throw new Error(`a font stream of ${compressed} bytes runs past the end`);
  // Each optional block starts after the stream and inside the file, and the two do not overlap.
  const blocks = [[metaOffset, metaLength, "metadata"], [privOffset, privLength, "private"]].filter(([, length]) => length);
  for (const [offset, length, what] of blocks) {
    if (offset < streamEnd) throw new Error(`the ${what} block starts inside the font stream`);
    if (offset + length > b.length) throw new Error(`the ${what} block runs past the end`);
  }
  if (blocks.length === 2 && blocks[0][0] < blocks[1][0] + blocks[1][1] && blocks[1][0] < blocks[0][0] + blocks[0][1]) throw new Error("the metadata and private blocks overlap");
  const data = budget.take(brotliDecompressSync, b.subarray(i, streamEnd), "the font stream");
  const parts = [];
  let off = 0;
  for (const t of tables) {
    if (off + t.length > data.length) throw new Error(`${t.tag} runs past the font stream`);
    const table = data.subarray(off, off + t.length);
    if (t.tag === "name") parts.push(...nameStrings(table, budget));
    else if (TEXT_TABLES.has(t.tag)) parts.push(table);
    if (t.tag === "SVG ") parts.push(...svgDocuments(table, budget));
    off += t.length;
  }
  if (off !== data.length) throw new Error(`the font stream holds ${data.length - off} bytes no table claims`);
  const block = (offset, length) => (length ? b.subarray(offset, offset + length) : null);
  const meta = block(metaOffset, metaLength);
  if (meta) {
    const xml = budget.take(brotliDecompressSync, meta, "the metadata block");
    if (xml.length !== metaOrig) throw new Error(`the metadata block is ${xml.length} bytes, not ${metaOrig}`);
    parts.push(xml.toString("utf8"));
  }
  const priv = block(privOffset, privLength);
  if (priv) parts.push(priv);
  return { parts };
}

const FORMATS = [["JPEG", jpeg], ["PNG", png], ["MP4", mp4], ["WOFF2", woff2]];

/** A part as text: latin1, UTF-8, and UTF-16 little- and big-endian at both byte alignments. */
function views(part) {
  if (typeof part === "string") return part;
  const out = [part.toString("latin1"), part.toString("utf8")];
  for (const off of [0, 1]) {
    const p = part.subarray(off, off + ((part.length - off) & ~1));
    if (p.length < 2) continue;
    out.push(p.toString("utf16le"), Buffer.from(p).swap16().toString("utf16le"));
  }
  return out.join("\n");
}

/** The format whose signature `bytes` start with, if any: a file that claims one is a binary, whatever its bytes. */
export function claimsFormat(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "JPEG";
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG)) return "PNG";
  if (bytes.length >= 8 && bytes.toString("latin1", 4, 8) === "ftyp") return "MP4";
  if (bytes.length >= 4 && bytes.toString("latin1", 0, 4) === "wOF2") return "WOFF2";
  return null;
}

/** What the scan reads of a binary: `{ format, text, error, review }`, `format` null for a file it reads whole. */
export function binaryText(bytes, budget = BUDGET) {
  for (const [format, parse] of FORMATS) {
    let got;
    try {
      got = parse(bytes, new Budget(budget));
    } catch (e) {
      return { format, text: bytes.toString("latin1"), error: e.message, review: null };
    }
    if (got) return { format, text: got.parts.map(views).join("\n"), error: null, review: got.review ?? null };
  }
  return { format: null, text: bytes.toString("latin1"), error: null, review: null };
}
