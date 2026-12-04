#!/usr/bin/env node
// Checks the share clips with ffprobe, reads the PNGs' bytes, and captures stills from both clips.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, PLATFORM, Refusal, appEnv, captureDir, checker, envGuard, loadRun, needTools, outDir } from "./lib.mjs";

const HELP = `drive-share.mjs --run ID [--before]
drive-share.mjs check DIR

--run renders the share files with the run's build (cli/bin/wywo.js --no-open), checks them, encodes both clips
again with wywo-render to identify the encoders, and saves four stills from each clip and the cards
in <run>/captures/share/. Then it plays the clone's
fixtures/edge/prompts-only.json, a recap with no agent records, through cli/bin/wywo.js --recap and checks, from
wywo-render check at both shapes, that the cards carry the prompt count alone and neither clip makes a fleet
claim. --before checks a fresh output folder before the command runs, where every check must fail.
check DIR runs only the file checks on a folder holding while-you-were-away-<year>*.{mp4,png}.

The clips: H.264 at 1080 x 1350 at 60 fps and 1008 x 1792 at 30 fps, each 12 to 15 s with every
frame, one AAC-LC or MP3 audio stream, and at most 19,000,000 bytes. The cards: 1200 x 675, 1080 x 1920 and 1080 x 1350 PNGs with
IHDR, IDAT and IEND chunks only and nothing after IEND.
Needs ffprobe and ffmpeg. Exit 0 when every check passed, 1 when one failed, 2 bad usage, 3 a guard
refused, 4 a prerequisite is missing.`;

const CARDS = { wide: [1200, 675], story: [1080, 1920], feed: [1080, 1350] };
const CLIPS = [
  { shape: "feed", pattern: /^while-you-were-away-\d{4}\.mp4$/, width: 1080, height: 1350, fps: 60 },
  { shape: "vertical", pattern: /^while-you-were-away-\d{4}-vertical\.mp4$/, width: 1008, height: 1792, fps: 30 },
];
const MAX_CLIP = 19_000_000;

/** Width, height and chunk types of a PNG, read from its bytes. */
export function pngInfo(file) {
  const b = readFileSync(file);
  if (b.length < 33 || b.toString("latin1", 1, 4) !== "PNG") return { error: "not a PNG" };
  const chunks = [];
  let at = 8;
  let trailing = 0;
  while (at + 8 <= b.length) {
    const len = b.readUInt32BE(at);
    const type = b.toString("latin1", at + 4, at + 8);
    chunks.push(type);
    at += 12 + len;
    if (type === "IEND") {
      trailing = b.length - at;
      break;
    }
  }
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), chunks: [...new Set(chunks)], trailing };
}

export function probe(file) {
  const r = spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,codec_name,profile,width,height,r_frame_rate,nb_frames,duration:format=duration,size", "-of", "json", file], { encoding: "utf8" });
  if (r.status !== 0) return { error: (r.stderr || "ffprobe failed").trim().split("\n")[0] };
  return JSON.parse(r.stdout);
}

export function checkFiles(dir, check) {
  const files = existsSync(dir) ? readdirSync(dir) : [];
  const clips = CLIPS.map(({ shape, pattern, width, height, fps }) => {
    const name = files.find((file) => pattern.test(file));
    const file = name && join(dir, name);
    const p = file ? probe(file) : { error: "missing" };
    const videos = (p.streams ?? []).filter((s) => s.codec_type === "video");
    const audio = (p.streams ?? []).filter((s) => s.codec_type === "audio");
    const [v] = videos;
    const [a] = audio;
    const dur = Number(p.format?.duration ?? 0);
    const size = file ? statSync(file).size : 0;
    check(`${shape} clip: one H.264 video stream, ${width} x ${height} at ${fps} fps`,
      videos.length === 1 && v.codec_name === "h264" && v.width === width && v.height === height && v.r_frame_rate === `${fps}/1`,
      p.error ?? videos.map((s) => `${s.codec_name} ${s.profile} ${s.width}x${s.height} ${s.r_frame_rate}`).join("; "));
    check(`${shape} clip: 12 to 15 s with all ${14 * fps} frames`,
      dur >= 12 && dur <= 15 && Number(v?.nb_frames) === 14 * fps, `${dur.toFixed(3)} s, ${v?.nb_frames ?? 0} frames`);
    check(`${shape} clip: the score as one AAC-LC or MP3 stream`,
      audio.length === 1 && ((a.codec_name === "aac" && a.profile === "LC") || a.codec_name === "mp3"),
      audio.map((s) => [s.codec_name, s.profile].filter(Boolean).join(" ")).join("; ") || "no audio");
    check(`${shape} clip: at most ${MAX_CLIP.toLocaleString("en-US")} bytes`, size > 0 && size <= MAX_CLIP, `${size.toLocaleString("en-US")} bytes`);
    return { shape, file, dur, probe: p };
  });
  for (const [slot, [w, h]] of Object.entries(CARDS)) {
    const card = files.find((f) => new RegExp(`^while-you-were-away-\\d{4}-${slot}\\.png$`).test(f));
    const info = card ? pngInfo(join(dir, card)) : { error: "missing" };
    const clean = info.chunks?.every((c) => ["IHDR", "IDAT", "IEND"].includes(c)) && info.trailing === 0;
    check(`card ${slot}: a ${w} x ${h} PNG with image chunks only`, info.width === w && info.height === h && clean, info.error ?? `${info.width}x${info.height}, ${info.chunks.join(" ")}, ${info.trailing} bytes after IEND`);
  }
  return clips;
}

async function drive(o) {
  const run = loadRun(o.run);
  const { paths, meta } = run;
  envGuard(paths);
  needTools(["ffprobe", "ffmpeg"]);
  const cap = captureDir(run, o.before ? "share-before" : "share", "the share files wywa renders");
  const c = checker();
  const out = outDir(paths, "share");
  if (o.before) {
    mkdirSync(out, { recursive: true });
    checkFiles(out, c.check);
    return c.done();
  }
  const cli = join(paths.src, "cli");
  const r = spawnSync("node", [join(cli, "bin", "wywo.js"), "--only-dirs", "--claude-dir", join(paths.home, ".claude"), "--agent", "off", "--no-open", "--out-dir", out], { env: appEnv(paths), encoding: "utf8", timeout: 300_000 });
  writeFileSync(join(cap, "command.txt"), `--- stdout\n${r.stdout}--- stderr\n${r.stderr}--- exit ${r.status ?? r.signal}\n`);
  if (r.status !== 0) throw new Refusal(`wywa --no-open failed (exit ${r.status ?? r.signal}); see ${join(cap, "command.txt")}`, EXIT.failed);
  c.read("share", paths, join(out, "recap.json"));
  const clips = checkFiles(out, c.check);
  writeFileSync(join(cap, "ffprobe.json"), JSON.stringify(Object.fromEntries(clips.map(({ shape, probe }) => [shape, probe])), null, 2));
  const renderer = join(cli, "vendor", PLATFORM, "wywo-render");
  const again = join(paths.tmp, "encoder-check.mp4");
  const want = { darwin: /VideoToolbox/, win32: /Media Foundation/, linux: /OpenH264/ }[process.platform] ?? /./;
  for (const { shape, file, dur } of clips) {
    const enc = spawnSync(renderer, ["clip", join(out, "recap.json"), "--shape", shape, "--out", again], { encoding: "utf8", timeout: 300_000 });
    rmSync(again, { force: true });
    const line = `${enc.stdout}${enc.stderr}`.trim().split("\n").find((l) => / frames, .* bytes, /.test(l)) ?? "";
    writeFileSync(join(cap, `encoder-${shape}.txt`), `${enc.stdout}${enc.stderr}exit ${enc.status}\n`);
    c.check(`${shape} clip: comes from the native encoder (second view: wywo-render's report)`, enc.status === 0 && want.test(line), line.replace(/^.*?: /, ""));

    for (const t of [3.0, 6.9, 10.0, 13.0]) {
      const still = join(cap, `clip-${shape}-${t.toFixed(1)}s.png`);
      if (file && t < dur) spawnSync("ffmpeg", ["-v", "error", "-y", "-ss", String(t), "-i", file, "-frames:v", "1", "-vf", "scale=540:-1", still]);
      const bytes = existsSync(still) ? statSync(still).size : 0;
      c.check(`${shape} clip: a still at ${t.toFixed(1)} s decodes`, bytes > 1000, `${bytes} bytes`);
    }
  }
  for (const f of readdirSync(out).filter((f) => f.endsWith(".png"))) copyFileSync(join(out, f), join(cap, f));
  noRecords(c, { paths, cli, cap });
  console.log(`share: ${meta.rev.slice(0, 10)} ${PLATFORM}; captures in ${cap}; open the stills and cards to look at them`);
  return c.done();
}

/** A recap with no agent records: its share files state the prompt count and nothing the recap doesn't have. */
function noRecords(c, { paths, cli, cap }) {
  const given = join(paths.src, "fixtures", "edge", "prompts-only.json");
  const out = outDir(paths, "share-no-records");
  const r = spawnSync("node", [join(cli, "bin", "wywo.js"), "--only-dirs", "--claude-dir", join(paths.home, ".claude"), "--agent", "off", "--recap", given, "--no-open", "--out-dir", out], { env: appEnv(paths), encoding: "utf8", timeout: 300_000 });
  writeFileSync(join(cap, "no-records-command.txt"), `--- stdout\n${r.stdout}--- stderr\n${r.stderr}--- exit ${r.status ?? r.signal}\n`);
  const made = existsSync(out) ? readdirSync(out) : [];
  c.check("no records: the built CLI's --recap makes the story, three cards and both clips", r.status === 0 && made.includes("story.html") && made.filter((f) => /-(wide|story|feed)\.png$/.test(f)).length === 3 && CLIPS.every(({ pattern }) => made.some((file) => pattern.test(file))), `exit ${r.status ?? r.signal}, ${made.length} files`);
  const prompts = JSON.parse(readFileSync(given, "utf8")).totals.prompts.toLocaleString("en-US");
  for (const { shape, pattern } of CLIPS) {
    const said = spawnSync(join(cli, "vendor", PLATFORM, "wywo-render"), ["check", given, "--shape", shape], { encoding: "utf8", timeout: 120_000 });
    const cols = (said.stdout ?? "").trim().split("\t");
    const cards = cols.find((x) => x.startsWith("cards "))?.slice(6) ?? "";
    const fleet = cols.find((x) => x.startsWith("fleet says "))?.slice(11) ?? "";
    writeFileSync(join(cap, `no-records-check-${shape}.txt`), `${said.stdout}${said.stderr}exit ${said.status}\n`);
    c.check(`no records (${shape}): the cards carry the prompt count alone (wywo-render check)`, said.status === 0 && cards === `${prompts} prompts you sent`, cards || "wywo-render check names no card numbers");
    c.check(`no records (${shape}): the fleet beat makes no fleet claim`, said.status === 0 && /^Their records are gone\./.test(fleet), fleet || "wywo-render check names no fleet words");
    const clip = made.find((file) => pattern.test(file));
    if (clip) spawnSync("ffmpeg", ["-v", "error", "-y", "-ss", "6.9", "-i", join(out, clip), "-frames:v", "1", "-vf", "scale=540:-1", join(cap, `no-records-clip-${shape}-6.9s.png`)]);
  }
  for (const f of made.filter((f) => f.endsWith("-wide.png"))) copyFileSync(join(out, f), join(cap, `no-records-${f}`));
}

async function main(argv) {
  if (argv.includes("-h") || argv.includes("--help")) return console.log(HELP), 0;
  if (argv[0] === "check") {
    if (!argv[1] || argv.length > 2) return console.error(HELP), 2;
    let failed = 0;
    let n = 0;
    checkFiles(argv[1], (name, ok, detail) => {
      n++;
      if (!ok) failed++;
      console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
    });
    console.log(`${n - failed}/${n} pass`);
    return failed ? 1 : 0;
  }
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--run") o.run = argv[++i];
    else if (argv[i] === "--before") o.before = true;
    else return console.error(`unknown option ${argv[i]}\n\n${HELP}`), 2;
  }
  if (!o.run) return console.error(HELP), 2;
  return drive(o);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2))
    .then((code) => (process.exitCode = code))
    .catch((e) => {
      console.error(`drive-share: ${e.message}`);
      process.exitCode = e.code ?? 1;
    });
}
