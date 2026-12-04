import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { basename, join } from "node:path";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { type Cue, renderScore } from "../src/index.ts";
import { CLIP, STORY, STORY_LIGHT } from "./cues.ts";

/**
 * Renders every fixture recap with the story's and the clip's cues and checks each one:
 * finite samples, -16 LUFS within 0.1, true peak at or under -1 dBTP, no cue quieter than
 * -45 LUFS short-term, and the constellation (the one arrival) at least 1 LU louder, short-term, than anything else.
 *
 *   bun scripts/check.ts [recap.json ...]     defaults to fixtures/recap.sample.json and fixtures/edge/*.json
 */

const sha = (s: { left: Float32Array; right: Float32Array }) =>
  createHash("sha256").update(new Uint8Array(s.left.buffer)).update(new Uint8Array(s.right.buffer)).digest("hex").slice(0, 16);

function inspect(name: string, recap: unknown, cues: Cue[], arrival: string) {
  const s = renderScore(recap as never, cues, { sampleRate: 48000 });
  const r = s.report;
  const fails: string[] = [];
  for (const ch of [s.left, s.right])
    for (let i = 0; i < ch.length; i++)
      if (!Number.isFinite(ch[i])) {
        fails.push(`non-finite sample at ${i}`);
        break;
      }
  if (Math.abs(r.lufs + 16) > 0.1) fails.push(`loudness ${r.lufs.toFixed(2)} LUFS`);
  if (r.truePeak > -1) fails.push(`true peak ${r.truePeak.toFixed(2)} dBTP`);
  const st = r.shortTerm;
  const quiet: string[] = [];
  for (const c of cues) {
    const from = Math.min(st.length - 1, Math.floor(c.startMs / 100) + 20);
    const to = Math.min(st.length, Math.ceil(c.endMs / 100));
    const peak = Math.max(...st.slice(from, Math.max(from + 1, to)));
    if (peak < -45) quiet.push(`${c.scene} ${peak.toFixed(1)}`);
  }
  if (quiet.length) fails.push(`quiet: ${quiet.join(", ")}`);
  const a = cues.find((c) => c.scene === arrival);
  let inside = -Infinity;
  let outside = -Infinity;
  for (let k = 30; k < st.length; k++) {
    const at = k * 100;
    if (a && at >= a.startMs && at <= a.endMs + 2000) inside = Math.max(inside, st[k]);
    else outside = Math.max(outside, st[k]);
  }
  const margin = inside - outside;
  if (a && !(margin >= 1)) fails.push(`arrival only ${margin.toFixed(1)} LU above the rest`);
  return { name, lufs: +r.lufs.toFixed(2), truePeak: +r.truePeak.toFixed(2), limited: +r.limited.toFixed(2), margin: +margin.toFixed(1), hash: sha(s), fails };
}

function runFile(file: string) {
  const recap = JSON.parse(readFileSync(file, "utf8"));
  const light = !(Array.isArray(recap?.fleet?.peakDay?.sessions) && recap.fleet.peakDay.sessions.length > 0);
  return ([
    ["story", light ? STORY_LIGHT : STORY, "constellation"],
    ["clip", CLIP, "clip-constellation"],
  ] as const).map(([label, cues, arrival]) => inspect(`${basename(file, ".json")} ${label}`, recap, cues, arrival));
}

type Result = ReturnType<typeof inspect>;

if (!isMainThread) {
  const chunk: { index: number; file: string }[] = workerData;
  const out = chunk.map(({ index, file }) => ({ index, items: runFile(file) }));
  parentPort!.postMessage(out);
} else {
  const root = join(import.meta.dirname, "../../fixtures");
  const args = process.argv.slice(2);
  const files = args.length ? args : [join(root, "recap.sample.json"), ...readdirSync(join(root, "edge")).filter((f) => f.endsWith(".json")).sort().map((f) => join(root, "edge", f))];
  const workers = Math.min(files.length, Math.max(1, Math.min(8, availableParallelism())));
  let byFile: Result[][];
  if (workers <= 1) {
    byFile = files.map(runFile);
  } else {
    byFile = new Array(files.length);
    const buckets: { index: number; file: string }[][] = Array.from({ length: workers }, () => []);
    files.forEach((file, index) => buckets[index % workers].push({ index, file }));
    await Promise.all(
      buckets.map(
        (chunk) =>
          new Promise<void>((resolve, reject) => {
            const w = new Worker(new URL(import.meta.url), { workerData: chunk });
            w.on("message", (rows: { index: number; items: Result[] }[]) => {
              for (const row of rows) byFile[row.index] = row.items;
            });
            w.on("error", reject);
            w.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`score check worker exited ${code}`))));
          }),
      ),
    );
  }
  let failed = 0;
  for (const items of byFile) {
    for (const res of items) {
      if (res.fails.length) failed++;
      console.log(`${res.fails.length ? "FAIL" : "ok  "} ${res.name.padEnd(28)} ${res.lufs} LUFS  ${res.truePeak} dBTP  limiter ${res.limited} dB  arrival +${res.margin} LU  ${res.hash}${res.fails.length ? "  " + res.fails.join("; ") : ""}`);
    }
  }
  console.log(failed ? `${failed} failed` : `all ${files.length * 2} passed`);
  process.exit(failed ? 1 : 0);
}
