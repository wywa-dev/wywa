import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Cue, renderScore } from "../src/index.ts";
import { wav } from "../src/wav.ts";
import { CLIP, STORY, STORY_LIGHT } from "./cues.ts";

/**
 * WAVs to listen to and a labelled spectrogram of each: a heavy orchestrator, a light
 * Claude-only user and a Codex-only user, with the story's cues and the clip's. Each WAV is
 * also measured with ffmpeg's ebur128. Writes to ~/.cache/agent-wrapped/score/.
 *
 *   bun scripts/listen.ts
 */
const fixtures = join(import.meta.dirname, "../../fixtures");
const out = join(homedir(), ".cache/agent-wrapped/score");
mkdirSync(join(out, "work"), { recursive: true });

const people: [string, string, Cue[]][] = [
  ["heavy-orchestrator", "recap.sample.json", STORY],
  ["light-claude", "edge/light-ten.json", STORY_LIGHT],
  ["codex-only", "edge/codex-only.json", STORY],
];

function ebur128(file: string) {
  const r = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-i", file, "-af", "ebur128=peak=true", "-f", "null", "-"], { encoding: "utf8", timeout: 120000 });
  const text = r.stderr ?? "";
  const tail = text.slice(text.lastIndexOf("Summary:"));
  const num = (re: RegExp) => Number(tail.match(re)?.[1]);
  return { lufs: num(/I:\s+(-?[\d.]+) LUFS/), truePeak: num(/Peak:\s+(-?[\d.]+) dBFS/), range: num(/LRA:\s+(-?[\d.]+) LU/) };
}

const rows: unknown[] = [];
for (const [who, file, story] of people) {
  const recap = JSON.parse(readFileSync(join(fixtures, file), "utf8"));
  for (const [cut, cues] of [
    ["story", story],
    ["clip", CLIP],
  ] as const) {
    const name = `${who}-${cut}`;
    const s = renderScore(recap, cues, { sampleRate: 48000 });
    const path = join(out, `${name}.wav`);
    writeFileSync(path, wav(s.left, s.right, 48000, "s16"));
    const meta = join(out, "work", `${name}.json`);
    writeFileSync(meta, JSON.stringify({ title: `while you were away: ${who.replace(/-/g, " ")}, ${cut}`, cues, shortTerm: s.report.shortTerm, report: { ...s.report, shortTerm: undefined } }));
    const spectrum = join(out, "work", `${name}-spectrum.png`);
    spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", path, "-lavfi", "showspectrumpic=s=1800x520:mode=combined:scale=log:fscale=log:legend=0:color=intensity:gain=2", spectrum], { timeout: 120000 });
    const label = spawnSync("python3", [join(import.meta.dirname, "spectrogram.py"), spectrum, meta, join(out, `${name}.png`)], { encoding: "utf8", timeout: 60000 });
    if (label.status !== 0) console.error(label.stderr);
    const ff = ebur128(path);
    const row = { name, seconds: s.report.seconds, key: s.report.key, module: { lufs: +s.report.lufs.toFixed(2), truePeak: +s.report.truePeak.toFixed(2), limited: +s.report.limited.toFixed(2) }, ffmpeg: ff };
    rows.push(row);
    console.log(JSON.stringify(row));
  }
}
writeFileSync(join(out, "listen.json"), JSON.stringify(rows, null, 1));
