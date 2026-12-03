// The top-level boxes of an MP4, read strictly: every header whole, every box inside the file, and the last box ending
// exactly at the file's end. Reads only the headers, so a clip of any size costs a few small reads.

import { closeSync, fstatSync, openSync, readSync } from "node:fs";

/**
 * `{ boxes, error }`: the boxes as `{ type, at, size }` in order, and why the file is malformed, or null. A size of 1
 * is a 64-bit size after the type; a size of 0 runs to the end of the file; a `uuid` box carries 16 more header bytes.
 */
export function topBoxes(read, length) {
  const boxes = [];
  const head = Buffer.alloc(16);
  let at = 0;
  while (at < length) {
    if (length - at < 8) return { boxes, error: `${length - at} stray bytes after the last box, at ${at}` };
    const got = read(head, at);
    const type = head.toString("latin1", 4, 8);
    let size = head.readUInt32BE(0);
    let header = 8;
    if (size === 1) {
      if (got < 16 || length - at < 16) return { boxes, error: `${type} at ${at} has a cut 64-bit size` };
      size = Number(head.readBigUInt64BE(8));
      header = 16;
    } else if (size === 0) {
      size = length - at;
    }
    if (type === "uuid") header += 16;
    if (size < header) return { boxes, error: `${type} at ${at} is ${size} bytes, shorter than its ${header}-byte header` };
    if (size > length - at) return { boxes, error: `${type} at ${at} claims ${size} bytes, ${size - (length - at)} past the end` };
    boxes.push({ type, at, size });
    at += size;
  }
  return { boxes, error: null };
}

/** `topBoxes` of the file at `path`. */
export function fileBoxes(path) {
  const fd = openSync(path, "r");
  try {
    return topBoxes((buf, at) => readSync(fd, buf, 0, buf.length, at), fstatSync(fd).size);
  } finally {
    closeSync(fd);
  }
}
