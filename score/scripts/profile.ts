import { readFileSync } from "node:fs";
import { createScore } from "../src/index.ts";

/** Time per pipeline stage, best of several runs: bun scripts/profile.ts RECAP CUES [runs] */
const [recapPath, cuesPath, runsArg] = process.argv.slice(2);
const recap = JSON.parse(readFileSync(recapPath, "utf8"));
const cues = JSON.parse(readFileSync(cuesPath, "utf8"));
const runs = Number(runsArg ?? 3);
const best: Record<string, number> = {};
const totals: number[] = [];
for (let r = 0; r < runs; r++) {
  const s = createScore(recap, cues, { sampleRate: 48000 });
  const by: Record<string, number> = {};
  const t0 = performance.now();
  for (;;) {
    const t = performance.now();
    if (s.step(0)) break;
    by[s.stage] = (by[s.stage] ?? 0) + performance.now() - t;
  }
  totals.push(performance.now() - t0);
  for (const [k, v] of Object.entries(by)) best[k] = Math.min(best[k] ?? Infinity, v);
}
console.log(JSON.stringify({ totalMs: totals.map(Math.round), bestByStage: Object.fromEntries(Object.entries(best).map(([k, v]) => [k, Math.round(v)])) }));
