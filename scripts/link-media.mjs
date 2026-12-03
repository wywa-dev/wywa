// node scripts/link-media.mjs OUT-DIR
// The synthetic upload files share-link's tests read (SHARE_LINK_SYNTHETIC), made
// from nothing but Node and ffmpeg, so a clean checkout on any platform can run
// them.
//   card-wide.png 1200 × 675, card-story.png 1080 × 1920, card-feed.png 1080 × 1350
//   src-wide.png 1200 × 630, the wrong size; exif-wide.png, card-wide with an eXIf chunk
//   feed, vertical and legacy portrait MP4s from ffmpeg test sources
//   still.jpg 1080 × 1350 and still-vertical.jpg 1008 × 1792, plain JFIF; still-comment.jpg with ffmpeg's own COM segment
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { deflateSync } from "node:zlib";

const out = process.argv[2] ? resolve(process.argv[2]) : null;
if (!out) {
  console.error("usage: node scripts/link-media.mjs OUT-DIR");
  process.exit(2);
}
mkdirSync(out, { recursive: true });

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const b = Buffer.alloc(12 + data.length);
  b.writeUInt32BE(data.length, 0);
  b.write(type, 4, "latin1");
  data.copy(b, 8);
  b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
  return b;
}
function png(width, height, extra = []) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const row = 1 + width * 3;
  const raw = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    const shade = 6 + Math.round((y / height) * 24);
    for (let x = 0; x < width; x++) raw.set([shade, shade + 1, shade + 4], y * row + 1 + x * 3);
  }
  let seed = width * 7919 + height;
  const next = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;
  for (let i = 0; i < 2000; i++) {
    const x = Math.floor(next() * (width - 1));
    const y = Math.floor(next() * (height - 1));
    const v = 120 + Math.floor(next() * 135);
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) raw.set([v, v, Math.min(255, v + 20)], (y + dy) * row + 1 + (x + dx) * 3);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    ...extra,
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const exif = Buffer.from("MM\0*\0\0\0\x08\0\0\0\0\0\0", "latin1");
writeFileSync(join(out, "card-wide.png"), png(1200, 675));
writeFileSync(join(out, "card-story.png"), png(1080, 1920));
writeFileSync(join(out, "card-feed.png"), png(1080, 1350));
writeFileSync(join(out, "src-wide.png"), png(1200, 630));
writeFileSync(join(out, "exif-wide.png"), png(1200, 675, [chunk("eXIf", exif)]));

for (const [file, size, rate] of [
  ["clip.mp4", "1080x1350", 60],
  ["clip-vertical.mp4", "1008x1792", 30],
  ["clip-legacy.mp4", "1080x1920", 30],
]) {
  try {
    execFileSync("ffmpeg", [
      "-v", "error", "-y",
      "-f", "lavfi", "-i", "color=c=0x06070A:s=" + size + ":r=" + rate + ":d=14",
      "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000:duration=14",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "96k", "-shortest", "-movflags", "+faststart",
      "-threads", "4", join(out, file),
    ], { stdio: ["ignore", "inherit", "inherit"], timeout: 120_000 });
  } catch (e) {
    console.error(`link-media: ffmpeg could not make the synthetic clip (${e.code ?? e.status}); install ffmpeg with libx264`);
    process.exit(1);
  }
}
for (const [file, size, flags] of [
  ["still.jpg", "1080x1350", ["-flags", "+bitexact", "-fflags", "+bitexact"]],
  ["still-vertical.jpg", "1008x1792", ["-flags", "+bitexact", "-fflags", "+bitexact"]],
  ["still-comment.jpg", "1080x1350", []],
]) {
  try {
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc2=size=${size}:rate=1`, "-frames:v", "1", "-q:v", "6", ...flags, join(out, file)], { stdio: ["ignore", "inherit", "inherit"], timeout: 60_000 });
  } catch (e) {
    console.error(`link-media: ffmpeg could not make the synthetic still (${e.code ?? e.status})`);
    process.exit(1);
  }
}
console.log(out);
