import { type Cue, createScore, renderScore } from "../src/index.ts";
import { fnv } from "./fnv.ts";

/** Runs inside the bench page: times a cold render, a warm one and a stepped one, and writes JSON into the page. */
declare const window: { __RECAP: unknown; __CUES: Cue[] };
declare const document: { body: { textContent: string | null } };

const opts = { sampleRate: 48000 };
const t0 = performance.now();
const cold = renderScore(window.__RECAP as never, window.__CUES, opts);
const coldMs = performance.now() - t0;
const t1 = performance.now();
renderScore(window.__RECAP as never, window.__CUES, opts);
const warmMs = performance.now() - t1;
const job = createScore(window.__RECAP as never, window.__CUES, opts);
let longest = 0;
let calls = 0;
const t2 = performance.now();
for (;;) {
  const t = performance.now();
  const done = job.step(8);
  longest = Math.max(longest, performance.now() - t);
  calls++;
  if (done) break;
}
const steppedMs = performance.now() - t2;
document.body.textContent = JSON.stringify({
  userAgent: (globalThis as { navigator?: { userAgent: string } }).navigator?.userAgent,
  seconds: cold.report.seconds,
  coldMs,
  warmMs,
  steppedMs,
  calls,
  longestStepMs: longest,
  fnv: fnv(cold),
  lufs: cold.report.lufs,
  truePeak: cold.report.truePeak,
});
