import { resolve } from "node:path";
import type { Page } from "playwright";
import { genRecap, launch, openStory, recordWebGL } from "./browser";

/**
 * 20 seeks, ascending, then shuffled, then in a fresh page reversed; every frame must hash the same.
 * `--against=old.html` also opens another build at the same frame and requires its 20 frames to be byte-identical too.
 * Then the type layer, which uploads only the bands of rows whose drawing changed: 120 frames across the story, each drawn
 * 16 ms after the frame before it as playback draws them, must match the same frames drawn whole, after a resize.
 */
const headed = process.argv.includes("--headed");
const query = process.argv.find((a) => a.startsWith("--q="))?.slice(4) ?? "paused=1&nosound=1";
const against = process.argv.find((a) => a.startsWith("--against="))?.slice(10);

async function hashes(page: Page, times: number[]): Promise<string[]> {
  return page.evaluate(async (ts) => {
    const s = (window as any).story;
    const out: string[] = [];
    for (const t of ts) {
      s.renderAt(t);
      const d = await crypto.subtle.digest("SHA-256", s.readPixels());
      out.push(Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16));
    }
    return out;
  }, times);
}

/** Each time drawn 16 ms after the time before it, then drawn whole: [as played, whole, bands uploaded as played]. */
async function played(page: Page, times: number[]): Promise<[string, string, number][]> {
  return page.evaluate(async (ts) => {
    const s = (window as any).story;
    const hash = async () => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", s.readPixels())), (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
    const [w, h] = [s.canvas.width, s.canvas.height];
    const out: [string, string, number][] = [];
    for (const t of ts) {
      s.renderAt(t - 16);
      s.renderAt(t);
      const bands = s.bandsUploaded();
      const asPlayed = await hash();
      s.resize(w, h + 1);
      s.resize(w, h);
      s.renderAt(t);
      out.push([asPlayed, await hash(), bands]);
    }
    return out;
  }, times);
}

const browser = await launch(headed);
try {
  const page = await openStory(browser, query, genRecap());
  const duration: number = await page.evaluate(() => (window as any).story.durationMs);
  const times = Array.from({ length: 20 }, (_, k) => Math.round(((k + 0.5) / 20) * duration) + (k % 3) * 17);
  const first = await hashes(page, times);
  const order = times.map((t, i) => [t, i] as const).sort((a, b) => ((a[1] * 7) % 20) - ((b[1] * 7) % 20));
  const shuffled = await hashes(page, order.map(([t]) => t));
  const second: string[] = new Array(times.length);
  order.forEach(([, i], k) => (second[i] = shuffled[k]));
  await page.close();
  const fresh = await openStory(browser, query, genRecap());
  const third = (await hashes(fresh, times.slice().reverse())).reverse();
  let fourth: string[] | null = null;
  if (against) {
    const old = await browser.newPage({ viewport: { width: 720, height: 1280 }, deviceScaleFactor: 1 });
    await old.addInitScript(recordWebGL);
    const recap = genRecap();
    if (recap) await old.addInitScript((r) => ((window as any).__recap = r), recap);
    const q = new URLSearchParams(query);
    if (!q.has("frame")) q.set("frame", "portrait");
    await old.goto(`file://${resolve(against)}?${q}`);
    await old.waitForFunction(() => typeof (window as any).story?.renderAt === "function", null, { timeout: 30000 });
    fourth = await hashes(old, times);
  }
  let same = 0;
  times.forEach((t, i) => {
    const ok = first[i] === second[i] && first[i] === third[i] && (!fourth || fourth[i] === first[i]);
    if (ok) same++;
    console.log(`${String(t).padStart(6)} ms  ${first[i]}  ${ok ? "identical" : `DIFFERS ${second[i]} ${third[i]}${fourth ? ` ${fourth[i]}` : ""}`}`);
  });
  console.log(`${same}/${times.length} identical across ${fourth ? "four" : "three"} passes (ascending, shuffled, fresh page reversed${fourth ? `, ${against}` : ""}); ${new Set(first).size} distinct frames`);
  const steps = Array.from({ length: 120 }, (_, k) => Math.round(((k + 0.5) / 120) * duration));
  const play = await played(fresh, steps);
  const match = play.filter(([a, b]) => a === b).length;
  const bands: number[] = play.map(([, , n]) => n);
  const total = await fresh.evaluate(() => Math.ceil((window as any).story.canvas.height / 32));
  const none = bands.filter((n) => n === 0).length;
  const mean = bands.reduce((a, n) => a + n, 0) / bands.length;
  console.log(`${match}/${steps.length} frames drawn after the frame before them match the frame drawn whole; bands uploaded per frame: mean ${mean.toFixed(1)} of ${total}, none in ${none}`);
  process.exitCode = same === times.length && match === steps.length ? 0 : 1;
} finally {
  await browser.close();
}
