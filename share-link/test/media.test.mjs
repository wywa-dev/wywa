import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { checkSlot, checkStill, inspectJpeg, inspectMp4, inspectPng } from "../shared/media.mjs";
import { SYNTHETIC, syntheticFiles } from "./synthetic.mjs";

const files = syntheticFiles();
const read = (slot) => new Uint8Array(readFileSync(files[slot]));

function chunk(type, data) {
  const b = Buffer.alloc(12 + data.length);
  b.writeUInt32BE(data.length, 0);
  b.write(type, 4, "latin1");
  Buffer.from(data).copy(b, 8);
  return b;
}
function withChunk(png, type, data) {
  const b = Buffer.from(png);
  return new Uint8Array(Buffer.concat([b.subarray(0, 33), chunk(type, Buffer.from(data)), b.subarray(33)]));
}
function box(type, ...children) {
  const body = Buffer.concat(children.map((c) => Buffer.from(c)));
  const h = Buffer.alloc(8);
  h.writeUInt32BE(8 + body.length, 0);
  h.write(type, 4, "latin1");
  return Buffer.concat([h, body]);
}
function withMoovChild(mp4, child) {
  const b = Buffer.from(mp4);
  let o = 0;
  while (o < b.length) {
    const size = b.readUInt32BE(o);
    if (b.toString("latin1", o + 4, o + 8) === "moov") {
      const moov = Buffer.concat([b.subarray(o, o + size), child]);
      moov.writeUInt32BE(moov.length, 0);
      return new Uint8Array(Buffer.concat([b.subarray(0, o), moov, b.subarray(o + size)]));
    }
    o += size;
  }
  throw new Error("no moov");
}

test("the synthetic cards, clip and still pass their slots", () => {
  for (const slot of ["clip", "still", "wide", "story", "feed"]) {
    const r = checkSlot(slot, read(slot));
    assert.ok(r.ok, `${slot}: ${r.error}`);
  }
  const vertical = checkSlot("clip", readFileSync(join(SYNTHETIC, "clip-vertical.mp4")));
  assert.ok(vertical.ok, vertical.error);
  assert.match(checkSlot("clip", readFileSync(join(SYNTHETIC, "clip-legacy.mp4"))).error, /1080 × 1920; it must be 1080 × 1350 or 1008 × 1792/);
});

test("PNG metadata chunks are refused: EXIF from sips, text, compressed text", () => {
  assert.match(checkSlot("wide", new Uint8Array(readFileSync(join(SYNTHETIC, "exif-wide.png")))).error, /eXIf chunk/);
  assert.match(checkSlot("wide", withChunk(read("wide"), "tEXt", "Comment\0/Users/someone/work")).error, /tEXt chunk/);
  assert.match(checkSlot("wide", withChunk(read("wide"), "zTXt", "a\0\0" + deflateSync("x"))).error, /zTXt chunk/);
  assert.match(checkSlot("wide", withChunk(read("wide"), "iTXt", "XML:com.adobe.xmp\0\0\0\0\0<x/>")).error, /iTXt chunk/);
});

test("a PNG of the wrong size, with trailing bytes, truncated, or not a PNG is refused", () => {
  assert.match(checkSlot("wide", new Uint8Array(readFileSync(join(SYNTHETIC, "src-wide.png")))).error, /1200 × 630; it must be 1200 × 675/);
  assert.match(checkSlot("feed", read("wide")).error, /must be 1080 × 1350/);
  assert.match(inspectPng(new Uint8Array([...read("wide"), 0x50, 0x4b, 3, 4])).error, /data after the end/);
  assert.equal(inspectPng(read("wide").subarray(0, 5000)).ok, false);
  assert.match(checkSlot("wide", read("clip")).error, /not a PNG/);
  assert.match(checkSlot("wide", new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Uint8Array(200)])).error, /not a PNG/);
});

/** Inserts one segment straight after a JPEG's SOI. */
function withSegment(jpeg, marker, body) {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  const b = Buffer.from(jpeg);
  return new Uint8Array(Buffer.concat([b.subarray(0, 2), head, Buffer.from(body), b.subarray(2)]));
}

test("the still is a plain JPEG: ffmpeg's comment, EXIF, XMP, an ICC profile and Adobe's segment are refused", () => {
  const still = read("still");
  assert.match(checkSlot("still", readFileSync(join(SYNTHETIC, "still-comment.jpg"))).error, /COM segment/);
  assert.match(checkSlot("still", withSegment(still, 0xe1, Buffer.from("Exif\0\0MM\0*\0\0\0\x08\0\0", "latin1"))).error, /APP1 segment/);
  assert.match(checkSlot("still", withSegment(still, 0xe1, Buffer.from("http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>", "latin1"))).error, /APP1 segment/);
  assert.match(checkSlot("still", withSegment(still, 0xe2, Buffer.from("ICC_PROFILE\0\x01\x01", "latin1"))).error, /APP2 segment/);
  assert.match(checkSlot("still", withSegment(still, 0xee, Buffer.from("Adobe\0d\0\0\0\0\x01", "latin1"))).error, /APP14 segment/);
  assert.match(checkSlot("still", withSegment(still, 0xe0, Buffer.from("JFXX\0\x10", "latin1"))).error, /APP0 that is not JFIF/);
});

/** The offset of a segment's marker, searching the header only (before the first scan). */
function segmentAt(jpeg, marker) {
  for (let o = 2; o + 4 <= jpeg.length && jpeg[o] === 0xff; o += 2 + ((jpeg[o + 2] << 8) | jpeg[o + 3])) if (jpeg[o + 1] === marker) return o;
  throw new Error(`no 0x${marker.toString(16)} segment`);
}
/** Replaces the segment at `at` with one of the same marker and a new body. */
function withBody(jpeg, at, body) {
  const b = Buffer.from(jpeg);
  const old = 2 + b.readUInt16BE(at + 2);
  const head = Buffer.from([0xff, b[at + 1], 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return new Uint8Array(Buffer.concat([b.subarray(0, at), head, Buffer.from(body), b.subarray(at + old)]));
}
const JFIF = (thumb = [0, 0], extra = []) => Buffer.from([0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, ...thumb, ...extra]);

test("the still's JFIF header carries no thumbnail or extra bytes, and there is one", () => {
  const still = read("still");
  const app0 = segmentAt(still, 0xe0);
  assert.ok(inspectJpeg(withBody(still, app0, JFIF())).ok, "the plain header passes");
  assert.match(inspectJpeg(withBody(still, app0, JFIF([1, 1], [200, 10, 10]))).error, /APP0 that is not a plain JFIF header/);
  assert.match(inspectJpeg(withBody(still, app0, JFIF([0, 0], [0x2f, 0x55]))).error, /APP0 that is not a plain JFIF header/);
  assert.match(inspectJpeg(withSegment(still, 0xe0, JFIF())).error, /two APP0 segments/);
});

test("restart intervals and frame headers must be their own size", () => {
  const still = read("still");
  assert.ok(inspectJpeg(withSegment(still, 0xdd, Buffer.from([0, 0]))).ok, "a DRI of 4 bytes passes");
  assert.match(inspectJpeg(withSegment(still, 0xdd, Buffer.from([0, 0, 7]))).error, /restart interval/);
  assert.match(inspectJpeg(withSegment(still, 0xdd, Buffer.from([0]))).error, /restart interval/);
  const sof = segmentAt(still, 0xc0);
  for (const body of [[], [8]]) assert.match(inspectJpeg(withBody(still, sof, Buffer.from(body))).error, /frame header/, `SOF of ${body.length + 2} bytes`);
  const zero = Buffer.from(still);
  zero.writeUInt16BE(0, sof + 7);
  assert.match(inspectJpeg(zero).error, /frame header/, "a width of 0");
  assert.match(inspectJpeg(withSegment(still, 0xc0, Buffer.from(still.subarray(sof + 4, sof + 2 + ((still[sof + 2] << 8) | still[sof + 3]))))).error, /two frame headers/);
});

test("fill bytes before a restart marker inside the scan are part of the picture", () => {
  const still = Buffer.from(read("still"));
  const sos = segmentAt(still, 0xda);
  const data = sos + 2 + still.readUInt16BE(sos + 2) + 40;
  for (const marker of [[0xff, 0xd0], [0xff, 0xff, 0xd3], [0xff, 0xff, 0xff, 0xd7]]) {
    const b = new Uint8Array(Buffer.concat([still.subarray(0, data), Buffer.from(marker), still.subarray(data)]));
    const r = inspectJpeg(b);
    assert.ok(r.ok, `${marker.map((v) => v.toString(16)).join(" ")}: ${r.error}`);
  }
});

test("a still of the wrong size, with trailing bytes, truncated, over the cap or not a JPEG is refused", () => {
  const still = read("still");
  assert.match(checkSlot("still", readFileSync(files.wide)).error, /not a JPEG/);
  assert.match(checkSlot("still", read("clip")).error, /not a JPEG/);
  assert.match(inspectJpeg(new Uint8Array([...still, 0x50, 0x4b, 3, 4])).error, /data after the end of the JPEG/);
  assert.equal(inspectJpeg(still.subarray(0, still.length - 200)).ok, false);
  assert.equal(inspectJpeg(still.subarray(0, 400)).ok, false);
  const big = new Uint8Array(500_001);
  big.set(still);
  assert.match(checkSlot("still", big).error, /500001 bytes; the limit is 500000/);
  const info = inspectJpeg(still);
  assert.deepEqual([info.ok, info.width, info.height], [true, 1080, 1350]);
});

test("the still must match the clip it stands for", () => {
  const vertical = { ok: true, width: 1008, height: 1792 };
  const feed = { ok: true, width: 1080, height: 1350 };
  assert.ok(checkStill(feed, feed).ok);
  assert.ok(checkStill(vertical, vertical).ok);
  assert.match(checkStill(vertical, feed).error, /still is 1008 × 1792; it must match the clip, 1080 × 1350/);
  assert.ok(checkSlot("still", readFileSync(join(SYNTHETIC, "still-vertical.jpg"))).ok, "a vertical still passes its slot alone");
});

test("MP4 metadata boxes are refused: location, title, XMP, top-level meta", () => {
  const clip = read("clip");
  assert.match(checkSlot("clip", withMoovChild(clip, box("udta", box("©xyz", "+51.5-000.1/")))).error, /\\xa9xyz box inside udta/);
  const ilstTitle = box("udta", Buffer.concat([box("meta", Buffer.alloc(4), box("ilst", box("©nam", "my project")))]));
  assert.match(checkSlot("clip", withMoovChild(clip, ilstTitle)).error, /\\xa9nam box inside ilst/);
  assert.match(checkSlot("clip", new Uint8Array(Buffer.concat([Buffer.from(clip), box("uuid", Buffer.alloc(16), "<x:xmpmeta/>")]))).error, /uuid box at the top level/);
  assert.match(checkSlot("clip", new Uint8Array(Buffer.concat([Buffer.from(clip), box("meta", Buffer.alloc(4))]))).error, /meta box at the top level/);
});

test("an MP4 that is truncated, has trailing bytes or is a PNG is refused", () => {
  const clip = read("clip");
  assert.equal(inspectMp4(clip.subarray(0, clip.length - 100)).ok, false);
  assert.equal(inspectMp4(new Uint8Array([...clip.subarray(0, 64), ...clip.subarray(64)])).ok, true);
  assert.equal(checkSlot("clip", new Uint8Array([...clip, 1, 2, 3])).ok, false);
  assert.match(checkSlot("clip", read("wide")).error, /not an MP4/);
});

test("a clip exactly at the cap passes and an extra byte is refused", () => {
  const clip = Buffer.from(read("clip"));
  for (const bytes of [19_000_000, 19_000_001]) {
    const padded = Buffer.alloc(bytes);
    clip.copy(padded);
    padded.writeUInt32BE(bytes - clip.length, clip.length);
    padded.write("free", clip.length + 4, "latin1");
    const checked = checkSlot("clip", padded);
    if (bytes === 19_000_000) assert.ok(checked.ok, checked.error);
    else assert.match(checked.error, /19000001 bytes; the limit is 19000000/);
  }
});
