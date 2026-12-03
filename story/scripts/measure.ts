import { genRecap, launch, openStory } from "./browser";

/**
 * First frame and playback: `bun scripts/measure.ts [--gen=name] [--speed=6] [--headless] [--wide] [--window=1300x1300@2]`.
 * `--wide` measures the wide stage's fixed 1920 × 1080 frame; a `--window` wider than tall gets the wide stage anyway.
 * Runs headed by default, because headless Chrome draws WebGL in software here.
 * Playback drives renderAt from requestAnimationFrame across the whole story at `speed` times real time, at the frame's
 * own size, or with `--window` in a window of that size and device pixel ratio, at the density the screen would draw.
 */
const headed = !process.argv.includes("--headless");
const speed = Number(process.argv.find((a) => a.startsWith("--speed="))?.slice(8) ?? 6);
const win = /^(\d+)x(\d+)@([\d.]+)$/.exec(process.argv.find((a) => a.startsWith("--window="))?.slice(9) ?? "");
const browser = await launch(headed);
try {
  const page = win
    ? await openStory(browser, "paused=1&nosound=1&frame=", genRecap(), { width: Number(win[1]), height: Number(win[2]) }, Number(win[3]))
    : await openStory(browser, `paused=1&nosound=1&frame=${process.argv.includes("--wide") ? "wide" : "portrait"}`, genRecap());
  const boot = await page.evaluate(() => {
    const s = (window as any).story;
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
    return { shape: s.shape, backing: `${s.canvas.width}×${s.canvas.height}`, points: s.pointCount, durationS: +(s.durationMs / 1000).toFixed(1), firstFrameMs: Math.round(s.firstFrameMs), buildMs: Math.round(s.buildMs), domInteractiveMs: Math.round(nav.domInteractive), timings: Object.fromEntries(Object.entries(s.timings).map(([k, v]) => [k, Math.round(v as number)])) };
  });
  console.log("boot", JSON.stringify(boot));
  const result = await page.evaluate(
    (speed) =>
      new Promise<any>((done) => {
        const s = (window as any).story;
        const gaps: number[] = [];
        const costs: number[] = [];
        let last = 0;
        const start = performance.now();
        const span = s.durationMs / speed;
        const step = (now: number) => {
          if (last) gaps.push(now - last);
          last = now;
          const t0 = performance.now();
          s.renderAt(Math.min(s.durationMs, (now - start) * speed));
          costs.push(performance.now() - t0);
          if (now - start < span) requestAnimationFrame(step);
          else {
            const sorted = (a: number[]) => a.slice().sort((x, y) => x - y);
            const pct = (a: number[], p: number) => sorted(a)[Math.floor((a.length - 1) * p)];
            done({
              frames: gaps.length,
              fps: +(gaps.length / (gaps.reduce((a, b) => a + b, 0) / 1000)).toFixed(1),
              gapP95: +pct(gaps, 0.95).toFixed(2),
              gapMax: +Math.max(...gaps).toFixed(1),
              over20ms: gaps.filter((g) => g > 20).length,
              renderP50: +pct(costs, 0.5).toFixed(2),
              renderP95: +pct(costs, 0.95).toFixed(2),
              renderMax: +Math.max(...costs).toFixed(2),
            });
          }
        };
        requestAnimationFrame(step);
      }),
    speed,
  );
  console.log("playback", JSON.stringify(result));
} finally {
  await browser.close();
}
