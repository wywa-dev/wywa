// Audio sync and repeatability of a clip's sound: decodes the clip's audio with ffmpeg, cross-correlates it with
// the score's WAV round a cue, and prints the lag in samples (0 is in sync) and the SHA-256 of the decoded PCM.
// usage: bun scripts/sync.ts CLIP.mp4 SCORE.wav [--at SECONDS]   (default 4.2, the fleet cue)
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const [clip, wav] = process.argv.slice(2);
const atArg = process.argv.indexOf("--at");
const at = atArg > 0 ? Number(process.argv[atArg + 1]) : 4.2;
if (!clip || !wav) {
  console.error("usage: bun scripts/sync.ts CLIP.mp4 SCORE.wav [--at SECONDS]");
  process.exit(2);
}

function readWav(path: string): { rate: number; channels: number; mono: Float32Array } {
  const b = readFileSync(path);
  let i = 12;
  let fmt = { format: 0, channels: 0, rate: 0, bits: 0 };
  let data: Buffer | undefined;
  while (i + 8 <= b.length) {
    const id = b.toString("ascii", i, i + 4);
    const len = b.readUInt32LE(i + 4);
    const body = i + 8;
    if (id === "fmt ") {
      fmt = { format: b.readUInt16LE(body), channels: b.readUInt16LE(body + 2), rate: b.readUInt32LE(body + 4), bits: b.readUInt16LE(body + 14) };
      if (fmt.format === 0xfffe) fmt.format = b.readUInt16LE(body + 24);
    }
    if (id === "data") data = b.subarray(body, Math.min(body + len, b.length));
    i = body + len + (len & 1);
  }
  if (!data) throw new Error(`${path}: no data chunk`);
  const step = fmt.bits / 8;
  const frames = Math.floor(data.length / (step * fmt.channels));
  const mono = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let s = 0;
    for (let c = 0; c < fmt.channels; c++) {
      const o = (f * fmt.channels + c) * step;
      s += fmt.format === 3 ? data.readFloatLE(o) : fmt.bits === 16 ? data.readInt16LE(o) / 32768 : data.readIntLE(o, 3) / 8388608;
    }
    mono[f] = s / fmt.channels;
  }
  return { rate: fmt.rate, channels: fmt.channels, mono };
}

const ref = readWav(wav);
const ff = spawnSync("ffmpeg", ["-v", "error", "-i", clip, "-map", "0:a:0", "-f", "f32le", "-ac", String(ref.channels), "-ar", String(ref.rate), "-"], { maxBuffer: 1 << 28 });
if (ff.status !== 0) {
  console.error(`ffmpeg could not decode the clip's audio: ${ff.stderr.toString().trim()}`);
  process.exit(1);
}
const pcm = new Float32Array(ff.stdout.buffer, ff.stdout.byteOffset, ff.stdout.byteLength / 4);
const decoded = new Float32Array(Math.floor(pcm.length / ref.channels));
for (let f = 0; f < decoded.length; f++) {
  let s = 0;
  for (let c = 0; c < ref.channels; c++) s += pcm[f * ref.channels + c];
  decoded[f] = s / ref.channels;
}

const start = Math.round((at - 0.1) * ref.rate);
const len = Math.round(0.5 * ref.rate);
const maxLag = Math.round(0.05 * ref.rate);
let best = { lag: 0, r: -2 };
for (let lag = -maxLag; lag <= maxLag; lag++) {
  let xy = 0, xx = 0, yy = 0;
  for (let k = 0; k < len; k++) {
    const x = ref.mono[start + k] ?? 0;
    const y = decoded[start + k + lag] ?? 0;
    xy += x * y;
    xx += x * x;
    yy += y * y;
  }
  const r = xy / Math.sqrt(xx * yy || 1);
  if (r > best.r) best = { lag, r };
}
const sha = createHash("sha256").update(ff.stdout).digest("hex");
console.log(`lag ${best.lag} samples at ${at} s (correlation ${best.r.toFixed(4)}), ${decoded.length} decoded frames against ${ref.mono.length} in the WAV, PCM sha256 ${sha.slice(0, 16)}`);
