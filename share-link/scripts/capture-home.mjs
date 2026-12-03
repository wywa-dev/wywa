// node share-link/scripts/capture-home.mjs URL [--out DIR] [--only stills,video,timing] [--headed]
// The home page in one Google Chrome on the GPU (Playwright from story/): stills at 1440 × 900 and 390 × 844
// through the first minute, the same with reduced motion and scrolled, an 8 s recording of the
// sky, and frame times over 20 s at 1440 × 900 with the pointer moving. Reports CSP violations,
// page errors, requests off the page's host and the GPU the page drew on. The browser is closed
// before exit.

import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const args = process.argv.slice(2);
const url = args.find((a) => /^https?:/.test(a)) ?? "http://127.0.0.1:8787/";
const out = resolve(args.includes("--out") ? args[args.indexOf("--out") + 1] : join(homedir(), ".cache/agent-wrapped/home-sky"));
const only = args.includes("--only") ? args[args.indexOf("--only") + 1].split(",") : ["stills", "video", "timing"];
mkdirSync(out, { recursive: true });

const { chromium } = createRequire(join(REPO, "story/package.json"))("playwright");
const browser = await chromium.launch({
  channel: "chrome",
  headless: !args.includes("--headed"),
  args: ["--disable-background-networking", "--no-first-run", "--enable-gpu", "--ignore-gpu-blocklist", "--use-angle=metal", "--disable-renderer-backgrounding", "--disable-background-timer-throttling"],
});
const origin = new URL(url).host;
const report = { url, issues: [] };

async function open(opts, path = "") {
  const context = await browser.newContext({ deviceScaleFactor: 2, ...opts });
  const page = await context.newPage();
  page.on("console", (m) => /Content Security Policy|Refused/.test(m.text()) && report.issues.push(`csp: ${m.text().slice(0, 200)}`));
  page.on("pageerror", (e) => report.issues.push(`error: ${e.message}`));
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (!["data:", "blob:"].includes(u.protocol) && u.host !== origin) report.issues.push(`off-host: ${r.url()}`);
  });
  await page.goto(url + path, { waitUntil: "load" });
  return { context, page };
}

const WIDE = { viewport: { width: 1440, height: 900 } };
const TALL = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

try {
  if (only.includes("stills")) {
    for (const [name, size] of [["1440x900", WIDE], ["390x844", TALL]]) {
      const dir = join(out, name);
      mkdirSync(dir, { recursive: true });
      const { context, page } = await open({ ...size, reducedMotion: "no-preference" });
      if (!report.gpu) report.gpu = await page.evaluate(() => { const gl = document.createElement("canvas").getContext("webgl2"); const x = gl && gl.getExtension("WEBGL_debug_renderer_info"); return x ? gl.getParameter(x.UNMASKED_RENDERER_WEBGL) : "unknown"; });
      const t0 = Date.now();
      const at = async (s, file) => { const wait = s * 1000 - (Date.now() - t0); if (wait > 0) await page.waitForTimeout(wait); await page.screenshot({ path: join(dir, file) }); };
      await at(1.0, "01-ignite-1s.png");
      await at(4.5, "02-arriving-4.5s.png");
      await at(10.5, "03-named-10.5s.png");
      await at(19, "04-leaving-19s.png");
      await at(34, "05-second-visit-34s.png");
      await page.mouse.wheel(0, 2400);
      await page.waitForTimeout(1800);
      await page.screenshot({ path: join(dir, "06-scrolled.png") });
      report[name] = await page.evaluate(() => ({ hscroll: document.documentElement.scrollWidth > innerWidth, docH: document.documentElement.scrollHeight }));
      await context.close();
      const rm = await open({ ...size, reducedMotion: "reduce" });
      await rm.page.waitForTimeout(1500);
      await rm.page.screenshot({ path: join(dir, "07-reduced-motion.png") });
      await rm.context.close();
    }
  }

  if (only.includes("video")) {
    const tmp = join(out, "video-tmp");
    rmSync(tmp, { recursive: true, force: true });
    const { context, page } = await open({ ...WIDE, deviceScaleFactor: 1, recordVideo: { dir: tmp, size: { width: 1440, height: 900 } } });
    const t0 = Date.now();
    await page.mouse.move(720, 450);
    while (Date.now() - t0 < 15500) {
      const u = (Date.now() - t0) / 1000;
      await page.mouse.move(720 + 420 * Math.sin(u * 0.55), 450 + 200 * Math.sin(u * 0.37 + 1));
      await page.waitForTimeout(50);
    }
    await context.close();
    const webm = readdirSync(tmp).find((f) => f.endsWith(".webm"));
    renameSync(join(tmp, webm), join(out, "sky-full.webm"));
    rmSync(tmp, { recursive: true, force: true });
    const r = spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-ss", "5", "-t", "8", "-i", join(out, "sky-full.webm"), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "16", "-preset", "slow", join(out, "sky-8s.mp4")]);
    report.video = r.status === 0 ? join(out, "sky-8s.mp4") : `ffmpeg failed: ${r.stderr}`;
  }

  if (only.includes("timing")) {
    const { context, page } = await open({ ...WIDE }, "?stats");
    await page.waitForTimeout(1000);
    await page.evaluate(() => {
      window.__ft = [];
      let last = 0;
      const tick = (t) => { if (last) window.__ft.push(t - last); last = t; if (window.__ft.length < 5000) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    });
    const t0 = Date.now();
    while (Date.now() - t0 < 20000) {
      const u = (Date.now() - t0) / 1000;
      await page.mouse.move(720 + 500 * Math.sin(u * 0.7), 450 + 260 * Math.sin(u * 0.43));
      await page.waitForTimeout(32);
    }
    const res = await page.evaluate(() => ({ frames: window.__ft.slice(), work: window.wywoSky ? window.wywoSky.stats() : [], heap: performance.memory ? performance.memory.usedJSHeapSize : null }));
    const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(2); };
    report.timing = {
      seconds: 20,
      frames: res.frames.length,
      frameMs: { median: q(res.frames, 0.5), p95: q(res.frames, 0.95), p99: q(res.frames, 0.99), max: +Math.max(...res.frames).toFixed(2) },
      over20ms: res.frames.filter((f) => f > 20).length,
      skyWorkMs: { median: q(res.work, 0.5), p95: q(res.work, 0.95) },
    };
    await context.close();
  }
} finally {
  await browser.close();
}
writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
