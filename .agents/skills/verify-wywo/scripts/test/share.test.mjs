// Behaviour tests for drive-share.mjs check, through its CLI, on media made here with ffmpeg and PNGs
// built byte by byte. Needs ffmpeg with libx264 and ffprobe.
//   node --test .agents/skills/verify-wywo/scripts/test/
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { clearGitRepoEnv } from "../../../../../scripts/git-env.mjs";

clearGitRepoEnv();
import { deflateSync } from "node:zlib";

const SHARE = join(fileURLToPath(new URL(".", import.meta.url)), "..", "drive-share.mjs");
const scratch = mkdtempSync("/tmp/wywo-verify-share-test-");

function crc32(buf) {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function png(w, h, extra = []) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  const raw = Buffer.alloc((w + 1) * h);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), ...extra, chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const check = (dir) => {
  const r = spawnSync("node", [SHARE, "check", dir], { encoding: "utf8" });
  return { code: r.status, out: r.stdout + r.stderr };
};
const clip = (file, args) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args, file]);
const good = join(scratch, "good");
const feed = "while-you-were-away-2026.mp4";
const vertical = "while-you-were-away-2026-vertical.mp4";

before(() => {
  mkdirSync(good);
  for (const [name, source, audio] of [
    [feed, "1080x1350:r=60", "aac"],
    [vertical, "1008x1792:r=30", "libmp3lame"],
  ]) {
    clip(join(good, name), ["-f", "lavfi", "-i", `color=c=black:s=${source}:d=14`, "-f", "lavfi", "-i", "sine=d=14", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", audio, "-shortest"]);
  }
  writeFileSync(join(good, "while-you-were-away-2026-wide.png"), png(1200, 675));
  writeFileSync(join(good, "while-you-were-away-2026-story.png"), png(1080, 1920));
  writeFileSync(join(good, "while-you-were-away-2026-feed.png"), png(1080, 1350));
});
after(() => rmSync(scratch, { recursive: true, force: true }));

test("--help and bad usage", () => {
  const h = spawnSync("node", [SHARE, "--help"], { encoding: "utf8" });
  assert.equal(h.status, 0);
  assert.match(h.stdout, /drive-share\.mjs check DIR/);
  assert.equal(spawnSync("node", [SHARE, "check"]).status, 2);
  assert.equal(spawnSync("node", [SHARE, "--bogus"]).status, 2);
});

test("both clips and three clean cards pass every check", () => {
  const r = check(good);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /11\/11 pass/);
});

test("an empty folder fails every check", () => {
  mkdirSync(join(scratch, "empty"));
  const r = check(join(scratch, "empty"));
  assert.equal(r.code, 1);
  assert.match(r.out, /0\/11 pass/);
});

test("a short, silent clip at the old dimensions fails while the vertical clip passes", () => {
  const d = join(scratch, "bad-clip");
  cpSync(good, d, { recursive: true });
  clip(join(d, feed), ["-f", "lavfi", "-i", "color=c=black:s=1080x1920:r=60:d=2", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"]);
  const r = check(d);
  assert.equal(r.code, 1);
  assert.match(r.out, /FAIL feed clip: one H\.264 video stream, 1080 x 1350 at 60 fps: h264 [\w ]+ 1080x1920 60\/1/);
  assert.match(r.out, /FAIL feed clip: 12 to 15 s with all 840 frames/);
  assert.match(r.out, /FAIL feed clip: the score as one AAC-LC or MP3 stream: no audio/);
  assert.match(r.out, /8\/11 pass/);
});

test("the vertical clip must use the vertical filename", () => {
  const d = join(scratch, "misnamed");
  cpSync(good, d, { recursive: true });
  renameSync(join(d, vertical), join(d, "vertical.mp4"));
  const r = check(d);
  assert.equal(r.code, 1);
  assert.match(r.out, /FAIL vertical clip: .*missing/);
  assert.match(r.out, /7\/11 pass/);
});

test("both clips are checked against the exact 19,000,000-byte cap", () => {
  const d = join(scratch, "at-cap");
  cpSync(good, d, { recursive: true });
  for (const [name, size] of [[feed, 19_000_000], [vertical, 19_000_001]]) {
    const file = join(d, name);
    const free = Buffer.from([0, 0, 0, 0, 0x66, 0x72, 0x65, 0x65]);
    free.writeUInt32BE(size - statSync(file).size);
    appendFileSync(file, free);
    truncateSync(file, size);
  }
  const r = check(d);
  assert.equal(r.code, 1);
  assert.match(r.out, /PASS feed clip: at most 19,000,000 bytes: 19,000,000 bytes/);
  assert.match(r.out, /FAIL vertical clip: at most 19,000,000 bytes: 19,000,001 bytes/);
  assert.match(r.out, /10\/11 pass/);
});

test("a card of the wrong size, with a text chunk, or with bytes after IEND fails", () => {
  const d = join(scratch, "bad-cards");
  mkdirSync(d);
  for (const f of [feed, vertical]) writeFileSync(join(d, f), readFileSync(join(good, f)));
  writeFileSync(join(d, "while-you-were-away-2026-wide.png"), png(1200, 630));
  writeFileSync(join(d, "while-you-were-away-2026-story.png"), png(1080, 1920, [chunk("tEXt", Buffer.from("Comment\0hello"))]));
  writeFileSync(join(d, "while-you-were-away-2026-feed.png"), Buffer.concat([png(1080, 1350), Buffer.from("trailing")]));
  const r = check(d);
  assert.equal(r.code, 1);
  assert.match(r.out, /FAIL card wide: .*1200x630/);
  assert.match(r.out, /FAIL card story: .*tEXt/);
  assert.match(r.out, /FAIL card feed: .*8 bytes after IEND/);
  assert.match(r.out, /8\/11 pass/);
});
