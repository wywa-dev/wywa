/**
 * A bzip2 decoder, for the one file Cisco serves compressed. Node has no bzip2, and a missing
 * `bzip2` command would otherwise cost the clip. Each block's CRC is checked; the caller then
 * checks the whole file's SHA-256.
 */

const CRC = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i << 24;
  for (let k = 0; k < 8; k++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1;
  CRC[i] = c >>> 0;
}

const MAX_GROUPS = 6;
const MAX_ALPHA = 258;
const MAX_CODE_LEN = 20;
const MAX_SELECTORS = 18002;
const GROUP_SIZE = 50;

class Bits {
  constructor(buf) {
    this.buf = buf;
    this.i = 0;
    this.acc = 0;
    this.count = 0;
  }
  /** Up to 24 bits, most significant first. */
  bits(n) {
    while (this.count < n) {
      if (this.i >= this.buf.length) throw new Error("bzip2: the data ends early");
      this.acc = (this.acc << 8) | this.buf[this.i++];
      this.count += 8;
    }
    this.count -= n;
    return (this.acc >>> this.count) & ((1 << n) - 1);
  }
  bit() {
    return this.bits(1);
  }
  bits32() {
    return (this.bits(16) * 0x10000 + this.bits(16)) >>> 0;
  }
  align() {
    this.count -= this.count & 7;
  }
  get done() {
    return this.i >= this.buf.length && this.count === 0;
  }
}

function decodeTable(lengths, alphaSize) {
  let minLen = 32;
  let maxLen = 0;
  for (let i = 0; i < alphaSize; i++) {
    minLen = Math.min(minLen, lengths[i]);
    maxLen = Math.max(maxLen, lengths[i]);
  }
  const perm = new Int32Array(MAX_ALPHA);
  const base = new Int32Array(MAX_CODE_LEN + 2);
  const limit = new Int32Array(MAX_CODE_LEN + 2);
  let pp = 0;
  for (let len = minLen; len <= maxLen; len++) for (let s = 0; s < alphaSize; s++) if (lengths[s] === len) perm[pp++] = s;
  for (let s = 0; s < alphaSize; s++) base[lengths[s] + 1]++;
  for (let i = 1; i < base.length; i++) base[i] += base[i - 1];
  let vec = 0;
  for (let len = minLen; len <= maxLen; len++) {
    vec += base[len + 1] - base[len];
    limit[len] = vec - 1;
    vec <<= 1;
  }
  for (let len = minLen + 1; len <= maxLen; len++) base[len] = ((limit[len - 1] + 1) << 1) - base[len];
  return { minLen, maxLen, perm, base, limit, alphaSize };
}

function symbol(r, t) {
  let len = t.minLen;
  let v = r.bits(len);
  while (v > t.limit[len]) {
    if (++len > t.maxLen) throw new Error("bzip2: a bad Huffman code");
    v = (v << 1) | r.bit();
  }
  const i = v - t.base[len];
  if (i < 0 || i >= t.alphaSize) throw new Error("bzip2: a bad Huffman code");
  return t.perm[i];
}

/** One block: returns its bytes, already through the final run-length step. */
function block(r, maxBlock) {
  const wantCrc = r.bits32();
  if (r.bit()) throw new Error("bzip2: randomised blocks are not supported");
  const origPtr = r.bits(24);

  const seqToUnseq = [];
  const used16 = r.bits(16);
  for (let i = 0; i < 16; i++) {
    if (!(used16 & (0x8000 >>> i))) continue;
    const used = r.bits(16);
    for (let j = 0; j < 16; j++) if (used & (0x8000 >>> j)) seqToUnseq.push(i * 16 + j);
  }
  if (!seqToUnseq.length) throw new Error("bzip2: a block uses no bytes");
  const alphaSize = seqToUnseq.length + 2;

  const nGroups = r.bits(3);
  if (nGroups < 2 || nGroups > MAX_GROUPS) throw new Error("bzip2: a bad table count");
  const nSelectors = r.bits(15);
  if (nSelectors < 1) throw new Error("bzip2: no selectors");
  const mtfGroups = [0, 1, 2, 3, 4, 5].slice(0, nGroups);
  const selectors = new Uint8Array(Math.min(nSelectors, MAX_SELECTORS));
  for (let i = 0; i < nSelectors; i++) {
    let j = 0;
    while (r.bit()) if (++j >= nGroups) throw new Error("bzip2: a bad selector");
    const v = mtfGroups[j];
    mtfGroups.splice(j, 1);
    mtfGroups.unshift(v);
    if (i < MAX_SELECTORS) selectors[i] = v;
  }

  const tables = [];
  for (let g = 0; g < nGroups; g++) {
    const lengths = new Uint8Array(alphaSize);
    let len = r.bits(5);
    for (let s = 0; s < alphaSize; s++) {
      for (;;) {
        if (len < 1 || len > MAX_CODE_LEN) throw new Error("bzip2: a bad code length");
        if (!r.bit()) break;
        len += r.bit() ? -1 : 1;
      }
      lengths[s] = len;
    }
    tables.push(decodeTable(lengths, alphaSize));
  }

  const eob = alphaSize - 1;
  const mtf = Uint8Array.from(seqToUnseq.keys());
  const counts = new Int32Array(256);
  const tt = new Uint32Array(maxBlock);
  let n = 0;
  let group = -1;
  let left = 0;
  let run = 0;
  let runWeight = 1;
  const put = (byte, times) => {
    if (n + times > maxBlock) throw new Error("bzip2: a block is longer than its header allows");
    counts[byte] += times;
    tt.fill(byte, n, n + times);
    n += times;
  };
  for (;;) {
    if (left === 0) {
      if (++group >= selectors.length) throw new Error("bzip2: too few selectors");
      left = GROUP_SIZE;
    }
    left--;
    const s = symbol(r, tables[selectors[group]]);
    if (s <= 1) {
      run += runWeight << s;
      runWeight <<= 1;
      if (run > maxBlock) throw new Error("bzip2: a run is longer than the block");
      continue;
    }
    if (run) {
      put(seqToUnseq[mtf[0]], run);
      run = 0;
      runWeight = 1;
    }
    if (s === eob) break;
    const k = s - 1;
    const v = mtf[k];
    mtf.copyWithin(1, 0, k);
    mtf[0] = v;
    put(seqToUnseq[v], 1);
  }
  if (origPtr >= n) throw new Error("bzip2: a bad block origin");

  const start = new Int32Array(256);
  for (let i = 1; i < 256; i++) start[i] = start[i - 1] + counts[i - 1];
  for (let i = 0; i < n; i++) {
    const b = tt[i] & 0xff;
    tt[start[b]++] |= i << 8;
  }

  let out = new Uint8Array(n + (n >>> 1) + 16);
  let len = 0;
  let pos = tt[origPtr] >>> 8;
  let last = -1;
  let same = 0;
  let crc = 0xffffffff;
  const emit = (b) => {
    if (len === out.length) {
      const bigger = new Uint8Array(out.length * 2);
      bigger.set(out);
      out = bigger;
    }
    out[len++] = b;
    crc = ((crc << 8) ^ CRC[((crc >>> 24) ^ b) & 0xff]) >>> 0;
  };
  for (let i = 0; i < n; i++) {
    pos = tt[pos];
    const b = pos & 0xff;
    pos >>>= 8;
    if (same === 4) {
      for (let k = 0; k < b; k++) emit(last);
      same = 0;
      last = -1;
      continue;
    }
    if (b === last) same++;
    else {
      last = b;
      same = 1;
    }
    emit(b);
  }
  if ((~crc >>> 0) !== wantCrc) throw new Error("bzip2: a block's CRC does not match");
  return out.subarray(0, len);
}

/** Decompresses a whole .bz2 file, including several streams one after another. */
export function bunzip2(input) {
  const r = new Bits(input);
  const parts = [];
  do {
    if (r.bits(8) !== 0x42 || r.bits(8) !== 0x5a || r.bits(8) !== 0x68) throw new Error("bzip2: not a bzip2 file");
    const level = r.bits(8) - 0x30;
    if (level < 1 || level > 9) throw new Error("bzip2: a bad block size");
    for (;;) {
      const hi = r.bits(24);
      const lo = r.bits(24);
      if (hi === 0x314159 && lo === 0x265359) parts.push(block(r, level * 100000));
      else if (hi === 0x177245 && lo === 0x385090) break;
      else throw new Error("bzip2: a bad block marker");
    }
    r.bits32();
    r.align();
  } while (!r.done);
  return Buffer.concat(parts);
}
