import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createScore, renderScore } from "../src/index.ts";
import { STORY_80 } from "./cues.ts";
import { fnv } from "./fnv.ts";

/**
 * Generation time for 80 s of 48 kHz stereo from the sample recap: in this runtime, then in
 * headless Chrome (one browser, which exits after the page loads). Checks Chrome's samples
 * hash the same as this runtime's.
 *
 *   bun scripts/bench.ts [--no-chrome]
 */
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const recapPath = join(import.meta.dirname, "../../fixtures/recap.sample.json");
const recap = JSON.parse(readFileSync(recapPath, "utf8"));
const opts = { sampleRate: 48000 };

function local() {
  const t0 = performance.now();
  const s = renderScore(recap, STORY_80, opts);
  const coldMs = performance.now() - t0;
  const warm: number[] = [];
  for (let k = 0; k < 3; k++) {
    const t = performance.now();
    renderScore(recap, STORY_80, opts);
    warm.push(performance.now() - t);
  }
  const job = createScore(recap, STORY_80, opts);
  let longest = 0;
  while (true) {
    const t = performance.now();
    const done = job.step(8);
    longest = Math.max(longest, performance.now() - t);
    if (done) break;
  }
  return { seconds: s.report.seconds, coldMs, warmMs: Math.min(...warm), longestStepMs: longest, fnv: fnv(s) };
}

function chrome() {
  if (!existsSync(CHROME)) return { error: `no Chrome at ${CHROME}` };
  const out = join(homedir(), ".cache/agent-wrapped/score/bench");
  mkdirSync(out, { recursive: true });
  const built = spawnSync("bun", ["build", join(import.meta.dirname, "bench-page.ts"), "--format=iife", "--target=browser"], { encoding: "utf8", timeout: 60000 });
  if (built.status !== 0) return { error: built.stderr };
  const page = join(out, "bench.html");
  const data = `window.__RECAP=${JSON.stringify(recap)};window.__CUES=${JSON.stringify(STORY_80)};`;
  writeFileSync(page, `<!doctype html><meta charset="utf-8"><body>running<script>${data}</script><script>${built.stdout.replace(/<\/script/g, "<\\/script")}</script>`);
  const profile = mkdtempSync(join(tmpdir(), "score-bench-"));
  try {
    const run = spawnSync(CHROME, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${profile}`, "--dump-dom", `file://${page}`], { encoding: "utf8", timeout: 120000 });
    const m = run.stdout?.match(/<body>(\{.*\})/s);
    if (!m) return { error: `no result: ${run.stderr?.slice(0, 400)}` };
    return JSON.parse(m[1].replace(/<\/body>.*$/s, ""));
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

const engine = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? `bun ${(globalThis as unknown as { Bun: { version: string } }).Bun.version}` : `node ${process.version}`;
const here = local();
console.log(JSON.stringify({ engine, ...here }));
if (!process.argv.includes("--no-chrome")) {
  const c = chrome();
  console.log(JSON.stringify({ engine: "headless chrome", ...c, sameSamples: "fnv" in c ? c.fnv === here.fnv : undefined }));
}
