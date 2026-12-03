import { readFileSync, writeFileSync } from "node:fs";
import { renderScore, type Cue } from "./index.ts";
import { wav } from "./wav.ts";

const USAGE = `usage: score --recap RECAP.json --cues CUES.json --out OUT.wav [--sample-rate 48000] [--pcm16] [--exclusive]

Writes the score as a stereo WAV (32-bit float by default) and prints a JSON line:
seconds, samples, lufs, truePeak (dBTP), ms. CUES.json is an array of
{ "scene": string, "startMs": number, "endMs": number }, or { "cues": [...] }.`;

function arg(name: string): string | undefined {
  const k = process.argv.indexOf(name);
  return k >= 0 ? process.argv[k + 1] : undefined;
}

const recapPath = arg("--recap");
const cuesPath = arg("--cues");
const outPath = arg("--out");
if (!recapPath || !cuesPath || !outPath || process.argv.includes("--help")) {
  console.error(USAGE);
  process.exit(2);
}
const sampleRate = Number(arg("--sample-rate") ?? 48000);
const recap = JSON.parse(readFileSync(recapPath, "utf8"));
const raw = JSON.parse(readFileSync(cuesPath, "utf8"));
const cues: Cue[] = Array.isArray(raw) ? raw : raw?.cues;
if (!Array.isArray(cues)) {
  console.error("cues must be an array of { scene, startMs, endMs } or { cues: [...] }");
  process.exit(2);
}

const t = performance.now();
const s = renderScore(recap, cues, { sampleRate });
const ms = performance.now() - t;
writeFileSync(
  outPath,
  wav(s.left, s.right, sampleRate, process.argv.includes("--pcm16") ? "s16" : "f32"),
  process.argv.includes("--exclusive") ? { flag: "wx", mode: 0o600 } : undefined,
);
const r2 = (x: number) => Math.round(x * 100) / 100;
console.log(JSON.stringify({ out: outPath, seconds: s.report.seconds, samples: s.left.length, lufs: r2(s.report.lufs), truePeak: r2(s.report.truePeak), ms: Math.round(ms) }));
