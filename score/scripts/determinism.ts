import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createScore, renderScore } from "../src/index.ts";
import { CLIP, STORY } from "./cues.ts";

/**
 * Renders the sample recap twice whole and once in 2 ms steps, for the story and the clip, and
 * prints one hash per render. Every hash for a cue list must match, and must match across engines:
 *
 *   bun scripts/determinism.ts && node scripts/determinism.ts
 */
const recap = JSON.parse(readFileSync(join(import.meta.dirname, "../../fixtures/recap.sample.json"), "utf8"));
const sha = (s: { left: Float32Array; right: Float32Array }) =>
  createHash("sha256").update(new Uint8Array(s.left.buffer, 0, s.left.byteLength)).update(new Uint8Array(s.right.buffer, 0, s.right.byteLength)).digest("hex");

const engine = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "bun" : `node ${process.version}`;
let ok = true;
for (const [label, cues] of [
  ["story", STORY],
  ["clip", CLIP],
] as const) {
  const a = sha(renderScore(recap, cues, { sampleRate: 48000 }));
  const b = sha(renderScore(recap, cues, { sampleRate: 48000 }));
  const job = createScore(recap, cues, { sampleRate: 48000 });
  let steps = 0;
  while (!job.step(2)) steps++;
  const c = sha(job.result());
  const same = a === b && b === c;
  ok &&= same;
  console.log(`${engine} ${label}: ${same ? "identical" : "DIFFERENT"} ${a.slice(0, 16)} ${b.slice(0, 16)} ${c.slice(0, 16)} (stepped in ${steps + 1} calls)`);
}
process.exit(ok ? 0 : 1);
