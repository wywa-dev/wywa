import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, statSync } from "node:fs";
import { fileBoxes } from "./mp4-boxes.mjs";

const [clip, ...rest] = process.argv.slice(2);
const opt = (flag, fallback) => rest.includes(flag) ? rest[rest.indexOf(flag) + 1] : fallback;
const audio = opt("--audio", "aac");
const shape = opt("--shape", "feed");
const sizes = new Map([
  ["feed", [1080, 1350, 60]],
  ["vertical", [1008, 1792, 30]],
]);
if (!clip || !sizes.has(shape) || !["aac", "mp3", "any"].includes(audio)) {
  console.error("usage: node scripts/probe-clip.mjs CLIP.mp4 [--shape feed|vertical] [--audio aac|mp3|any]");
  process.exit(2);
}

const [width, height, fps] = sizes.get(shape);
const probe = JSON.parse(execFileSync("ffprobe", [
  "-v", "error",
  "-show_entries", "stream=codec_type,codec_name,profile,width,height,r_frame_rate,nb_frames,sample_rate,channels:format=duration",
  "-of", "json", clip,
], { encoding: "utf8" }));
const video = probe.streams.filter((s) => s.codec_type === "video");
const sound = probe.streams.filter((s) => s.codec_type === "audio");
const v = video[0] ?? {};
const bytes = statSync(clip).size;
const seconds = Number(probe.format?.duration ?? 0);
const heard = sound.map((s) => `${s.codec_name} ${s.sample_rate} Hz ${s.channels} ch`).join(", ") || "none";

const { boxes: found, error: boxError } = fileBoxes(clip);
const boxes = found.map((b) => b.type);
// Every frame and sample decoded, so a clip whose offsets point at the wrong bytes cannot pass on its headers.
const decode = spawnSync("ffmpeg", ["-nostdin", "-v", "error", "-i", clip, "-map", "0", "-f", "null", "-"], { encoding: "utf8", maxBuffer: 64 << 20 });
const decodeErrors = `${decode.stderr ?? ""}`.trim().split("\n").filter(Boolean);

const rows = [
  ["one video stream", video.length === 1, `${video.length}`],
  ["H.264", v.codec_name === "h264", `${v.codec_name} ${v.profile ?? ""}`.trim()],
  [`${width} × ${height}`, v.width === width && v.height === height, `${v.width} × ${v.height}`],
  [`${fps} fps`, v.r_frame_rate === `${fps}/1`, v.r_frame_rate],
  [`${fps * 14} frames`, Number(v.nb_frames) === fps * 14, v.nb_frames],
  ["12 to 15 s", seconds >= 12 && seconds <= 15, `${seconds.toFixed(2)} s`],
  ["at most 19,000,000 bytes", bytes <= 19_000_000, bytes.toLocaleString("en-US")],
  ["decodes with no error", decode.status === 0 && decodeErrors.length === 0, decodeErrors.length ? `${decodeErrors.length} lines: ${decodeErrors[0].slice(0, 80)}` : "clean"],
  ["boxes whole and ending at the file's end", !boxError, boxError ?? `${boxes.length} boxes`],
  ["moov before mdat", boxes.includes("moov") && boxes.indexOf("moov") < boxes.indexOf("mdat"), boxes.join(", ")],
  audio === "any"
    ? ["audio (any)", true, heard]
    : [`one ${audio.toUpperCase()} stream`, sound.length === 1 && sound[0].codec_name === audio, heard],
];

const table = ["| Check | Result | Found |", "|---|---|---|", ...rows.map(([name, ok, found]) => `| ${name} | ${ok ? "pass" : "FAIL"} | ${found} |`)].join("\n");
console.log(table);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### ${clip}\n\n${table}\n\n`);
process.exit(rows.every(([, ok]) => ok) ? 0 : 1);
