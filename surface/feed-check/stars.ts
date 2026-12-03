// Feed check: how many points of light survive what a platform hands back.
//   bun stars.ts <original.mp4> <returned.mp4> [--at 1.5,3.5,9.5] [--thumbs DIR] [--size WxH] [--require-majority]
// --thumbs writes the compared frames at 270 px wide, preserving the aspect ratio.
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const [original, returned, ...rest] = process.argv.slice(2);
if (!original || !returned) throw new Error("usage: bun stars.ts <original.mp4> <returned.mp4> [--at s,s,s] [--thumbs DIR] [--size WxH] [--require-majority]");
const opt = (k: string) => {
  const i = rest.indexOf(k);
  return i >= 0 ? rest[i + 1] : undefined;
};
const times = (opt("--at") ?? "1.5,3.5,5.5,7.0,9.5,11.9").split(",").map(Number);
const thumbs = opt("--thumbs");
const size = (opt("--size") ?? "720x1280").match(/^([1-9]\d*)x([1-9]\d*)$/);
if (!size) throw new Error("--size needs WIDTHxHEIGHT");
const [, w, h] = size.map(Number);
const thumbWidth = 270;
const thumbHeight = Math.round(thumbWidth * h / w);

/** Distinct points of light in one frame: pixels at least 40/255 bright and 8 levels above every neighbour, counted on luma. */
function stars(src: string, at: number) {
  const r = spawnSync("timeout", ["60", "ffmpeg", "-hide_banner", "-loglevel", "error", "-ss", String(at), "-i", src, "-vf", `scale=${w}:${h}:flags=lanczos,format=gray`, "-frames:v", "1", "-f", "rawvideo", "-"], { maxBuffer: 64 << 20 });
  const g = r.stdout as Buffer;
  if (!g || r.status !== 0 || g.length !== w * h) throw new Error(`stars: got ${g?.length ?? 0} bytes from ${src} at ${at} s: ${String(r.stderr).slice(-300)}`);
  let count = 0;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const v = g[y * w + x];
      if (v < 40) continue;
      let peak = true;
      for (let dy = -1; dy <= 1 && peak; dy++)
        for (let dx = -1; dx <= 1; dx++)
          if ((dx || dy) && g[(y + dy) * w + x + dx] > v - 8) {
            peak = false;
            break;
          }
      if (peak) count++;
    }
  return count;
}

const probe = (f: string) =>
  spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,width,height,r_frame_rate,bit_rate:format=duration,size", "-of", "compact=p=0:nk=0", f], { encoding: "utf8" }).stdout.trim().replace(/\n/g, " | ");

console.log(`original: ${probe(original)}`);
console.log(`returned: ${probe(returned)}`);
console.log("\n| At | Stars, original | Stars, returned | Survived |\n|---|---|---|---|");
let worst = 1;
if (thumbs) mkdirSync(thumbs, { recursive: true });
for (const at of times) {
  const a = stars(original, at);
  const b = stars(returned, at);
  const share = a ? b / a : 1;
  worst = Math.min(worst, share);
  console.log(`| ${at.toFixed(1)} s | ${a} | ${b} | ${(share * 100).toFixed(0)}% |`);
  if (thumbs) {
    const path = join(thumbs, `returned-${at.toFixed(1)}s-${thumbWidth}x${thumbHeight}.png`);
    const r = spawnSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-ss", String(at), "-i", returned, "-vf", `scale=${thumbWidth}:${thumbHeight}:flags=bicubic`, "-frames:v", "1", path], { timeout: 60_000, stdio: "inherit" });
    if (r.status !== 0) throw new Error("could not write " + path);
  }
}
console.log(`\nworst frame keeps ${(worst * 100).toFixed(0)}% of its stars; pass is more than 50% on every frame, and the headline number readable in the ${thumbWidth} x ${thumbHeight} thumbnails`);
if (rest.includes("--require-majority") && worst <= 0.5) process.exitCode = 1;
