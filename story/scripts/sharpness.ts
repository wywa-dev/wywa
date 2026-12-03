import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import type { Page } from "playwright";
import { sampleRecap } from "../../fixtures/gen";
import { DIST, launch, recordWebGL } from "./browser";

/**
 * Whether the story is drawn at the screen's real pixel density: `bun scripts/sharpness.ts [--before=old.html] [--out=dir]`.
 * The page's own controls over the canvas are hidden while it captures, so only what the canvas draws is measured.
 * Opens the page in windows at a device pixel ratio of 2 (and 1), with no fixed frame, and checks that the canvas's backing
 * store is the stage's size in device pixels. Then it captures the stage as the screen shows it, headless, and measures
 * edge contrast on the luminance: the mean squared Sobel gradient (Tenengrad) and the 99th percentile of the gradient,
 * which sits on the edges of type and points. With `--before`, the same frames from that build are measured too, and at a
 * ratio of 2 every frame must have more edge energy and be as bright, within 3% of the mean luminance, so points and bloom
 * look the same at every density. At a ratio of 1 the stage here is under half the frame's size, and both are only
 * reported: a frame shrunk that far aliases, which raises the gradient without being sharper, and type drawn at that size
 * keeps stems about a pixel wide, so it covers more of the frame than large type shrunk (17% more for the brand line).
 * Wide windows get the wide stage, which builds before it did not have, so they are only checked against the stage's device
 * pixels. Synthetic sample only.
 */
const args = process.argv.slice(2);
const before = args.find((a) => a.startsWith("--before="))?.slice(9);
const outDir = args.find((a) => a.startsWith("--out="))?.slice(6) ?? resolve(homedir(), ".cache/agent-wrapped/d-story/sharpness");
const WINDOWS = [
  { name: "laptop-portrait", width: 600, height: 900, dpr: 2 },
  { name: "4k-portrait", width: 1300, height: 1300, dpr: 2 },
  { name: "dpr1-portrait", width: 600, height: 900, dpr: 1 },
  { name: "laptop-wide", width: 1440, height: 900, dpr: 2, wide: true },
  { name: "4k-wide", width: 1920, height: 1080, dpr: 2, wide: true },
];
const BEATS = ["alone", "peaks", "lanes", "card"];

type Shot = { png: Buffer; backing: [number, number]; device: [number, number] };

async function shots(page: Page, html: string, win: (typeof WINDOWS)[number], recap: unknown): Promise<Record<string, Shot>> {
  await page.addInitScript(recordWebGL);
  await page.addInitScript((r) => ((window as any).__recap = r), recap);
  await page.goto(`file://${html}?paused=1&nosound=1`);
  await page.waitForFunction(() => typeof (window as any).story?.renderAt === "function", null, { timeout: 30000 });
  await page.addStyleTag({ content: "#stage > :not(canvas) { visibility: hidden !important; }" });
  await page.waitForTimeout(300);
  const beats: { id: string; start: number; end: number }[] = await page.evaluate(() => (window as any).story.beats);
  const out: Record<string, Shot> = {};
  for (const id of BEATS) {
    const b = beats.find((x) => x.id === id);
    if (!b) continue;
    const t = Math.round(b.start + (b.end - b.start) * 0.92);
    const sizes = await page.evaluate(
      ([t, dpr]) => {
        const s = (window as any).story;
        s.renderAt(t);
        const c = s.canvas as HTMLCanvasElement;
        const r = c.getBoundingClientRect();
        return { backing: [c.width, c.height], device: [Math.round(r.width * dpr), Math.round(r.height * dpr)] };
      },
      [t, win.dpr] as const,
    );
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const png = await page.locator("#story").screenshot({ animations: "disabled" });
    out[id] = { png, backing: sizes.backing as [number, number], device: sizes.device as [number, number] };
  }
  return out;
}

/** Tenengrad and the 99th-percentile gradient of a PNG's luminance, decoded in the page. */
async function measure(page: Page, png: Buffer): Promise<{ tenengrad: number; p99: number; mean: number; lit: number; w: number; h: number }> {
  return page.evaluate(async (b64) => {
    const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const c = new OffscreenCanvas(img.width, img.height);
    const ctx = c.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    const { data, width: w, height: h } = ctx.getImageData(0, 0, img.width, img.height);
    const L = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) L[i] = 0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2];
    const g: number[] = [];
    let sum = 0;
    let lum = 0;
    for (let i = 0; i < w * h; i++) lum += L[i];
    for (let y = 1; y < h - 1; y++)
      for (let x = 1; x < w - 1; x++) {
        const p = (dx: number, dy: number) => L[(y + dy) * w + x + dx];
        const gx = p(1, -1) + 2 * p(1, 0) + p(1, 1) - p(-1, -1) - 2 * p(-1, 0) - p(-1, 1);
        const gy = p(-1, 1) + 2 * p(0, 1) + p(1, 1) - p(-1, -1) - 2 * p(0, -1) - p(1, -1);
        const m2 = gx * gx + gy * gy;
        sum += m2;
        if (m2 > 400) g.push(Math.sqrt(m2));
      }
    g.sort((a, b) => a - b);
    let lit = 0;
    for (let i = 0; i < w * h; i++) if (L[i] > 60) lit++;
    return { tenengrad: sum / ((w - 2) * (h - 2)), p99: g.length ? g[Math.floor(g.length * 0.99)] : 0, mean: lum / (w * h), lit: lit / (w * h), w, h };
  }, png.toString("base64"));
}

mkdirSync(outDir, { recursive: true });
const browser = await launch(false);
const results: [string, boolean, string][] = [];
const recap = sampleRecap();
try {
  for (const win of WINDOWS) {
    const ctx = await browser.newContext({ viewport: { width: win.width, height: win.height }, deviceScaleFactor: win.dpr });
    const now = await shots(await ctx.newPage(), DIST, win, recap);
    const old = before && !("wide" in win) ? await shots(await ctx.newPage(), resolve(before), win, recap) : null;
    const meter = await ctx.newPage();
    for (const [id, shot] of Object.entries(now)) {
      const [bw, bh] = shot.backing;
      const [dw, dh] = shot.device;
      const exact = Math.abs(bw - dw) <= 1 && Math.abs(bh - dh) <= 1;
      const m = await measure(meter, shot.png);
      writeFileSync(resolve(outDir, `${win.name}-${id}-now.png`), shot.png);
      let detail = `backing ${bw}×${bh}, stage ${dw}×${dh} device px; Tenengrad ${m.tenengrad.toFixed(0)}, p99 gradient ${m.p99.toFixed(0)}`;
      let sharper = true;
      if (old?.[id]) {
        const o = await measure(meter, old[id].png);
        writeFileSync(resolve(outDir, `${win.name}-${id}-before.png`), old[id].png);
        const sameLight = Math.abs(m.mean / o.mean - 1) < 0.03;
        sharper = win.dpr === 1 || (sameLight && m.tenengrad > o.tenengrad);
        detail += `; before: backing ${old[id].backing.join("×")}, Tenengrad ${o.tenengrad.toFixed(0)}, p99 ${o.p99.toFixed(0)}: ${((m.tenengrad / o.tenengrad - 1) * 100).toFixed(1)}% more edge energy, mean luminance ${m.mean.toFixed(2)} against ${o.mean.toFixed(2)}`;
      }
      const lit = m.lit > 0.002;
      detail += `; ${(m.lit * 100).toFixed(2)}% of pixels lit`;
      results.push([`${win.name} ${id}: drawn at the stage's device pixels, and lit${old ? `, ${win.dpr > 1 ? "sharper than before and as bright" : "measured against before"}` : ""}`, exact && sharper && lit, detail]);
    }
    await ctx.close();
  }

  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    await page.addInitScript((r) => ((window as any).__recap = r), recap);
    await page.goto(`file://${DIST}?paused=1&nosound=1`);
    await page.waitForFunction(() => typeof (window as any).story?.renderAt === "function");
    const size = () => page.evaluate(() => {
      const c = (window as any).story.canvas as HTMLCanvasElement;
      const r = c.getBoundingClientRect();
      return { backing: [c.width, c.height], css: [r.width, r.height], dpr: devicePixelRatio };
    });
    const a = await size();
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1.1, mobile: false });
    await page.waitForTimeout(500);
    const b = await size();
    const near = (x: number, y: number) => Math.abs(x - y) <= 2;
    results.push(["a move to a screen of another, fractional, density redraws at it", near(b.backing[0], b.css[0] * 1.1) && near(b.backing[1], b.css[1] * 1.1) && Math.abs(b.dpr - 1.1) < 0.001, `${a.backing.join("×")} at ${a.dpr} -> ${b.backing.join("×")} at ${b.dpr}, stage ${b.css.map(Math.round).join("×")} CSS px`]);
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 2560, height: 1440, deviceScaleFactor: 2, mobile: false });
    await page.waitForTimeout(500);
    const k = await size();
    results.push(["a 5K window draws at most twice the frame's size, keeping its shape", k.backing[0] <= 3840 && k.backing[1] <= 2160 && Math.abs(k.backing[0] / k.backing[1] - k.css[0] / k.css[1]) < 0.01, `${k.backing.join("×")} for a stage of ${k.css.map((x) => Math.round(x * 2)).join("×")} device px`]);
    const big = await page.evaluate(() => {
      const s = (window as any).story;
      s.resize(30000, 16875);
      s.renderAt(1000);
      const c = s.canvas as HTMLCanvasElement;
      return { w: c.width, h: c.height, max: s.maxBacking, error: (c.getContext("webgl2") as WebGL2RenderingContext).getError() };
    });
    const lost = await page
      .evaluate(async () => {
      const s = (window as any).story;
      s.resize(1000, 563);
      (s.canvas.getContext("webgl2") as WebGL2RenderingContext).getExtension("WEBGL_lose_context")!.loseContext();
      s.resize(30000, 16875);
      s.renderAt(2000);
      await new Promise((r) => setTimeout(r, 400));
      s.renderAt(2000);
      const c = s.canvas as HTMLCanvasElement;
      const gl = c.getContext("webgl2") as WebGL2RenderingContext;
      return { w: c.width, h: c.height, max: s.maxBacking, lost: gl.isContextLost(), error: gl.getError() };
      })
      .catch((e: Error) => ({ w: 0, h: 0, max: 0, lost: true, error: -1, threw: e.message.split("\n")[0] }));
    results.push(["a backing store asked past the GPU's largest while the context is lost is clamped when it is made again", !lost.lost && lost.w <= lost.max && lost.h <= lost.max && lost.error === 0, JSON.stringify(lost)]);
    results.push(["a backing store asked past the GPU's largest is clamped to it, keeping its shape", big.w <= big.max && big.h <= big.max && Math.abs(big.w / big.h - 30000 / 16875) < 0.01 && big.error === 0, JSON.stringify(big)]);
    await ctx.close();
  }
} finally {
  await browser.close();
  for (const [n, ok, d] of results) console.log(`${ok ? "pass" : "FAIL"}  ${n}  (${d})`);
  console.log(`${results.filter((r) => r[1]).length}/${results.length} pass; captures in ${outDir}`);
  process.exitCode = results.length && results.every((r) => r[1]) ? 0 : 1;
}
