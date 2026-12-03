import assert from "node:assert/strict";
import { test } from "node:test";
import { topBoxes } from "../mp4-boxes.mjs";

const box = (type, body, size = body.length + 8) => Buffer.concat([Buffer.from([size >>> 24, (size >>> 16) & 255, (size >>> 8) & 255, size & 255]), Buffer.from(type, "latin1"), body]);
const boxesOf = (file) => topBoxes((buf, at) => file.copy(buf, 0, at, at + buf.length), file.length);
const clip = () => Buffer.concat([box("ftyp", Buffer.from("isom\0\0\x02\0")), box("moov", Buffer.alloc(24)), box("mdat", Buffer.alloc(40, 7))]);

test("a well-formed file reads to its end", () => {
  const r = boxesOf(clip());
  assert.equal(r.error, null);
  assert.deepEqual(r.boxes.map((b) => b.type), ["ftyp", "moov", "mdat"]);
  const wide = Buffer.concat([box("ftyp", Buffer.from("isom\0\0\x02\0")), Buffer.from([0, 0, 0, 1]), Buffer.from("mdat"), Buffer.from([0, 0, 0, 0, 0, 0, 0, 20]), Buffer.alloc(4)]);
  assert.equal(boxesOf(wide).error, null);
  const toEnd = Buffer.concat([box("ftyp", Buffer.from("isom\0\0\x02\0")), box("mdat", Buffer.alloc(9), 0)]);
  assert.equal(boxesOf(toEnd).error, null);
});

test("a last box one byte too long, a stray byte after it, and a short header are malformed", () => {
  const long = clip();
  long.writeUInt32BE(long.readUInt32BE(long.length - 48) + 1, long.length - 48);
  assert.match(boxesOf(long).error, /mdat .* 1 past the end/);
  assert.match(boxesOf(Buffer.concat([clip(), Buffer.from([0])])).error, /1 stray bytes/);
  assert.match(boxesOf(Buffer.concat([clip(), box("free", Buffer.alloc(0), 4)])).error, /shorter than its 8-byte header/);
  assert.match(boxesOf(Buffer.concat([clip(), box("uuid", Buffer.alloc(8))])).error, /shorter than its 24-byte header/);
});
