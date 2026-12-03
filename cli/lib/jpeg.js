// The link's still: wywo-render writes the clip's first frame as a PNG, and this turns it into a small baseline
// JPEG with nothing in it but the picture (a JFIF header, tables and the scan; no EXIF, ICC or comment).
// No dependencies, like the rest of the command.

import { inflateSync } from "node:zlib";

/** An 8-bit RGB or RGBA PNG without interlacing, as wywo-render writes them, to { width, height, rgb }. */
export function decodePng(b) {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (b.length < 8 || !sig.every((v, i) => b[i] === v)) throw new Error("not a PNG");
  let o = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  let ended = false;
  const idat = [];
  while (o + 12 <= b.length) {
    const len = b.readUInt32BE(o);
    if (len > b.length - o - 12) throw new Error("the PNG has a chunk that runs past its end");
    const type = b.toString("latin1", o + 4, o + 8);
    const data = b.subarray(o + 8, o + 8 + len);
    if (o === 8 && (type !== "IHDR" || len !== 13)) throw new Error("the PNG does not start with its header");
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const [depth, color, , , interlace] = data.subarray(8, 13);
      channels = { 2: 3, 6: 4 }[color];
      if (depth !== 8 || !channels || interlace !== 0 || !width || !height) throw new Error("the PNG is not 8-bit RGB without interlacing");
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") {
      ended = true;
      break;
    }
    o += 12 + len;
  }
  if (!ended || !idat.length) throw new Error("the PNG has no image data or no end");
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  if (raw.length !== (stride + 1) * height) throw new Error(`the PNG holds ${raw.length} bytes of rows; its header needs ${(stride + 1) * height}`);
  const px = Buffer.allocUnsafe(stride * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];
    const src = rowStart + 1;
    const cur = y * stride;
    const prev = cur - stride;
    if (filter === 0) {
      raw.copy(px, cur, src, src + stride);
    } else if (filter === 1) {
      for (let x = 0; x < channels; x++) px[cur + x] = raw[src + x];
      for (let x = channels; x < stride; x++) px[cur + x] = (raw[src + x] + px[cur + x - channels]) & 255;
    } else if (filter === 2) {
      if (y === 0) raw.copy(px, cur, src, src + stride);
      else for (let x = 0; x < stride; x++) px[cur + x] = (raw[src + x] + px[prev + x]) & 255;
    } else if (filter === 3) {
      if (y === 0) {
        for (let x = 0; x < channels; x++) px[cur + x] = raw[src + x];
        for (let x = channels; x < stride; x++) px[cur + x] = (raw[src + x] + (px[cur + x - channels] >> 1)) & 255;
      } else {
        for (let x = 0; x < channels; x++) px[cur + x] = (raw[src + x] + (px[prev + x] >> 1)) & 255;
        for (let x = channels; x < stride; x++) px[cur + x] = (raw[src + x] + ((px[cur + x - channels] + px[prev + x]) >> 1)) & 255;
      }
    } else if (filter === 4) {
      if (y === 0) {
        for (let x = 0; x < channels; x++) px[cur + x] = raw[src + x];
        for (let x = channels; x < stride; x++) px[cur + x] = (raw[src + x] + px[cur + x - channels]) & 255;
      } else {
        for (let x = 0; x < channels; x++) px[cur + x] = (raw[src + x] + px[prev + x]) & 255;
        for (let x = channels; x < stride; x++) {
          const a = px[cur + x - channels];
          const up = px[prev + x];
          const c = px[prev + x - channels];
          const p = a + up - c;
          const pa = p >= a ? p - a : a - p;
          const pb = p >= up ? p - up : up - p;
          const pc = p >= c ? p - c : c - p;
          px[cur + x] = (raw[src + x] + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c)) & 255;
        }
      }
    } else {
      throw new Error(`PNG filter ${filter}`);
    }
  }
  if (channels === 3) return { width, height, rgb: px };
  const rgb = Buffer.allocUnsafe(width * height * 3);
  for (let i = 0, j = 0; i < px.length; i += 4, j += 3) {
    rgb[j] = px[i];
    rgb[j + 1] = px[i + 1];
    rgb[j + 2] = px[i + 2];
  }
  return { width, height, rgb };
}

const ZIGZAG = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];

// ITU T.81 Annex K: the example quantisation tables and Huffman tables, in natural order and as (bits, values).
const LUMA_Q = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
const CHROMA_Q = [17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, ...Array(38).fill(99)];
const AC_LUMA_VALUES = [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33,
  0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55,
  0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96,
  0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4,
  0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
];
const AC_CHROMA_VALUES = [
  0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71, 0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0, 0x15, 0x62,
  0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54,
  0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94,
  0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2,
  0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
];
const DC_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const TABLES = {
  dcLuma: { cls: 0, id: 0, bits: [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], values: DC_VALUES },
  acLuma: { cls: 1, id: 0, bits: [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d], values: AC_LUMA_VALUES },
  dcChroma: { cls: 0, id: 1, bits: [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0], values: DC_VALUES },
  acChroma: { cls: 1, id: 1, bits: [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77], values: AC_CHROMA_VALUES },
};

/** Canonical codes for one table as flat arrays indexed by symbol value. */
function codes({ bits, values }) {
  const codeArr = new Uint16Array(256);
  const lenArr = new Uint8Array(256);
  let code = 0;
  let k = 0;
  for (let len = 1; len <= 16; len++) {
    for (let i = 0; i < bits[len - 1]; i++) {
      const sym = values[k++];
      codeArr[sym] = code++;
      lenArr[sym] = len;
    }
    code <<= 1;
  }
  return { code: codeArr, len: lenArr };
}

const HUFF = {
  dcLuma: codes(TABLES.dcLuma),
  acLuma: codes(TABLES.acLuma),
  dcChroma: codes(TABLES.dcChroma),
  acChroma: codes(TABLES.acChroma),
};

/** IJG's quality scaling of a table, in zigzag order as DQT stores it. */
function scaled(table, quality) {
  const s = quality < 50 ? 5000 / quality : 200 - quality * 2;
  return ZIGZAG.map((n) => Math.min(255, Math.max(1, Math.floor((table[n] * s + 50) / 100))));
}

const COS = Float64Array.from({ length: 64 }, (_, i) => {
  const u = i >> 3;
  const x = i & 7;
  return (u === 0 ? Math.SQRT1_2 : 1) * 0.5 * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
});
const ZZ_V = Uint8Array.from(ZIGZAG, (n) => (n >> 3) * 8);
const ZZ_U = Uint8Array.from(ZIGZAG, (n) => (n & 7) * 8);

class Bits {
  constructor(initial = 131072) {
    this.buf = Buffer.allocUnsafe(initial);
    this.len = 0;
    this.acc = 0;
    this.n = 0;
  }
  grow(need) {
    let cap = this.buf.length;
    while (cap < need) cap *= 2;
    const next = Buffer.allocUnsafe(cap);
    this.buf.copy(next, 0, 0, this.len);
    this.buf = next;
  }
  put(code, bits) {
    let acc = (this.acc << bits) | code;
    let n = this.n + bits;
    if (n >= 8) {
      if (this.len + 8 > this.buf.length) this.grow(this.len + 8);
      const buf = this.buf;
      let len = this.len;
      while (n >= 8) {
        n -= 8;
        const b = (acc >> n) & 0xff;
        buf[len++] = b;
        if (b === 0xff) buf[len++] = 0;
      }
      this.len = len;
      acc &= (1 << n) - 1;
    }
    this.acc = acc;
    this.n = n;
  }
  end() {
    if (this.n) this.put((1 << (8 - this.n)) - 1, 8 - this.n);
    return this.buf.subarray(0, this.len);
  }
}

const category = (v) => (v === 0 ? 0 : 32 - Math.clz32(v < 0 ? -v : v));
const amplitude = (v, n) => (v < 0 ? v + (1 << n) - 1 : v);

function segment(marker, body) {
  const head = Buffer.allocUnsafe(4);
  head.writeUInt16BE(0xff00 | marker, 0);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}

const DHT_SEGMENTS = Object.values(TABLES).map((t) => segment(0xc4, Buffer.from([(t.cls << 4) | t.id, ...t.bits, ...t.values])));

/** A baseline JFIF JPEG with 4:2:0 chroma from { width, height, rgb }. */
export function encodeJpeg({ width, height, rgb }, quality = 80) {
  const qLuma = scaled(LUMA_Q, quality);
  const qChroma = scaled(CHROMA_Q, quality);
  const qLumaF = Float64Array.from(qLuma);
  const qChromaF = Float64Array.from(qChroma);
  const bits = new Bits(Math.max(65536, (width * height) >> 3));
  const block = new Float64Array(64);
  const tmp = new Float64Array(64);
  const coef = new Int32Array(64);
  const pred = new Int32Array(3);

  const encodeBlock = (q, dcCode, dcLen, acCode, acLen, c) => {
    for (let v = 0; v < 8; v++) {
      const vo = v * 8;
      const c0 = COS[vo], c1 = COS[vo + 1], c2 = COS[vo + 2], c3 = COS[vo + 3];
      const c4 = COS[vo + 4], c5 = COS[vo + 5], c6 = COS[vo + 6], c7 = COS[vo + 7];
      for (let x = 0; x < 8; x++) {
        tmp[vo + x] =
          c0 * block[x] + c1 * block[8 + x] + c2 * block[16 + x] + c3 * block[24 + x] +
          c4 * block[32 + x] + c5 * block[40 + x] + c6 * block[48 + x] + c7 * block[56 + x];
      }
    }
    for (let k = 0; k < 64; k++) {
      const vo = ZZ_V[k];
      const uo = ZZ_U[k];
      const s =
        COS[uo] * tmp[vo] + COS[uo + 1] * tmp[vo + 1] + COS[uo + 2] * tmp[vo + 2] + COS[uo + 3] * tmp[vo + 3] +
        COS[uo + 4] * tmp[vo + 4] + COS[uo + 5] * tmp[vo + 5] + COS[uo + 6] * tmp[vo + 6] + COS[uo + 7] * tmp[vo + 7];
      coef[k] = Math.round(s / q[k]);
    }
    const diff = coef[0] - pred[c];
    pred[c] = coef[0];
    const dn = category(diff);
    bits.put(dcCode[dn], dcLen[dn]);
    if (dn) bits.put(amplitude(diff, dn), dn);
    let run = 0;
    for (let k = 1; k < 64; k++) {
      const v = coef[k];
      if (v === 0) {
        run++;
        continue;
      }
      while (run > 15) {
        bits.put(acCode[0xf0], acLen[0xf0]);
        run -= 16;
      }
      const n = category(v);
      const sym = (run << 4) | n;
      bits.put(acCode[sym], acLen[sym]);
      bits.put(amplitude(v, n), n);
      run = 0;
    }
    if (run) bits.put(acCode[0], acLen[0]);
  };

  const stride = width * 3;
  const maxX = width - 1;
  const maxY = height - 1;
  const { code: dcLC, len: dcLL } = HUFF.dcLuma;
  const { code: acLC, len: acLL } = HUFF.acLuma;
  const { code: dcCC, len: dcCL } = HUFF.dcChroma;
  const { code: acCC, len: acCL } = HUFF.acChroma;

  const cbBlock = new Float64Array(64);
  const crBlock = new Float64Array(64);

  for (let my = 0; my < height; my += 16) {
    const fullY = my + 16 <= height;
    for (let mx = 0; mx < width; mx += 16) {
      const interior = fullY && mx + 16 <= width;
      for (let bi = 0; bi < 4; bi++) {
        const bx = (bi & 1) << 3;
        const by = (bi & 2) << 2;
        if (interior) {
          for (let y = 0; y < 8; y++) {
            let i = (my + by + y) * stride + (mx + bx) * 3;
            const ro = y * 8;
            for (let x = 0; x < 8; x++, i += 3) {
              block[ro + x] = 0.299 * rgb[i] + 0.587 * rgb[i + 1] + 0.114 * rgb[i + 2] - 128;
            }
          }
        } else {
          for (let y = 0; y < 8; y++) {
            const py = my + by + y;
            const row = (py < height ? py : maxY) * stride;
            const ro = y * 8;
            for (let x = 0; x < 8; x++) {
              const px = mx + bx + x;
              const i = row + (px < width ? px : maxX) * 3;
              block[ro + x] = 0.299 * rgb[i] + 0.587 * rgb[i + 1] + 0.114 * rgb[i + 2] - 128;
            }
          }
        }
        encodeBlock(qLumaF, dcLC, dcLL, acLC, acLL, 0);
      }
      if (interior) {
        for (let y = 0; y < 8; y++) {
          let i0 = (my + 2 * y) * stride + mx * 3;
          let i1 = i0 + stride;
          const ro = y * 8;
          for (let x = 0; x < 8; x++, i0 += 6, i1 += 6) {
            const cb00 = -0.168736 * rgb[i0] - 0.331264 * rgb[i0 + 1] + 0.5 * rgb[i0 + 2];
            const cb01 = -0.168736 * rgb[i0 + 3] - 0.331264 * rgb[i0 + 4] + 0.5 * rgb[i0 + 5];
            const cb10 = -0.168736 * rgb[i1] - 0.331264 * rgb[i1 + 1] + 0.5 * rgb[i1 + 2];
            const cb11 = -0.168736 * rgb[i1 + 3] - 0.331264 * rgb[i1 + 4] + 0.5 * rgb[i1 + 5];
            cbBlock[ro + x] = (cb00 + cb01 + cb10 + cb11) / 4;
            const cr00 = 0.5 * rgb[i0] - 0.418688 * rgb[i0 + 1] - 0.081312 * rgb[i0 + 2];
            const cr01 = 0.5 * rgb[i0 + 3] - 0.418688 * rgb[i0 + 4] - 0.081312 * rgb[i0 + 5];
            const cr10 = 0.5 * rgb[i1] - 0.418688 * rgb[i1 + 1] - 0.081312 * rgb[i1 + 2];
            const cr11 = 0.5 * rgb[i1 + 3] - 0.418688 * rgb[i1 + 4] - 0.081312 * rgb[i1 + 5];
            crBlock[ro + x] = (cr00 + cr01 + cr10 + cr11) / 4;
          }
        }
      } else {
        for (let y = 0; y < 8; y++) {
          const py0 = my + 2 * y;
          const py1 = py0 + 1;
          const r0 = (py0 < height ? py0 : maxY) * stride;
          const r1 = (py1 < height ? py1 : maxY) * stride;
          const ro = y * 8;
          for (let x = 0; x < 8; x++) {
            const px0 = mx + 2 * x;
            const px1 = px0 + 1;
            const c0 = (px0 < width ? px0 : maxX) * 3;
            const c1 = (px1 < width ? px1 : maxX) * 3;
            const i00 = r0 + c0, i01 = r0 + c1, i10 = r1 + c0, i11 = r1 + c1;
            const cb00 = -0.168736 * rgb[i00] - 0.331264 * rgb[i00 + 1] + 0.5 * rgb[i00 + 2];
            const cb01 = -0.168736 * rgb[i01] - 0.331264 * rgb[i01 + 1] + 0.5 * rgb[i01 + 2];
            const cb10 = -0.168736 * rgb[i10] - 0.331264 * rgb[i10 + 1] + 0.5 * rgb[i10 + 2];
            const cb11 = -0.168736 * rgb[i11] - 0.331264 * rgb[i11 + 1] + 0.5 * rgb[i11 + 2];
            cbBlock[ro + x] = (cb00 + cb01 + cb10 + cb11) / 4;
            const cr00 = 0.5 * rgb[i00] - 0.418688 * rgb[i00 + 1] - 0.081312 * rgb[i00 + 2];
            const cr01 = 0.5 * rgb[i01] - 0.418688 * rgb[i01 + 1] - 0.081312 * rgb[i01 + 2];
            const cr10 = 0.5 * rgb[i10] - 0.418688 * rgb[i10 + 1] - 0.081312 * rgb[i10 + 2];
            const cr11 = 0.5 * rgb[i11] - 0.418688 * rgb[i11 + 1] - 0.081312 * rgb[i11 + 2];
            crBlock[ro + x] = (cr00 + cr01 + cr10 + cr11) / 4;
          }
        }
      }
      block.set(cbBlock);
      encodeBlock(qChromaF, dcCC, dcCL, acCC, acCL, 1);
      block.set(crBlock);
      encodeBlock(qChromaF, dcCC, dcCL, acCC, acCL, 2);
    }
  }

  const sof = Buffer.from([8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe0, Buffer.from([0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0])),
    segment(0xdb, Buffer.from([0, ...qLuma, 1, ...qChroma])),
    segment(0xc0, sof),
    ...DHT_SEGMENTS,
    segment(0xda, Buffer.from([3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0])),
    bits.end(),
    Buffer.from([0xff, 0xd9]),
  ]);
}
