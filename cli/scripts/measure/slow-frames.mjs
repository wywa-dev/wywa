// The story page's two polls of its own file on a machine whose frames are slow, as a GPU-less one's are.
//
// Each frame in which a canvas draws with WebGL holds the main thread for --cost ms more (default 90, what a reading
// frame held on GitHub's windows-latest, which draws in software), added by a script that runs before the page; the
// page itself is the build's. For each build:
//   reading  the reading page, rewritten every 2 s as the command does, for 12 s; then the recap written into it,
//            and how long until the story starts in the same tab;
//   clip     the story playing with its clip pending for 8 s; then the clip written as made, and how long until the
//            page says so.
// Each line gives how often frames came, how long a frame held the main thread, how late a 100 ms timer fired, and
// how often the page's poll was answered.
// --cpu N also slows the page's main thread N times (Chrome's CPU throttling), as a machine with few cores is.
// usage: node slow-frames.mjs [--cost MS] [--cpu N] [--only reading|clip] <label>=<story page>...
// Needs `bun install` in this folder (playwright-core) and Chrome.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const here = dirname(fileURLToPath(import.meta.url));
const { writePage } = await import(pathToFileURL(resolve(here, "../../lib/page.js")).href);
const recap = JSON.parse(readFileSync(resolve(here, "../../../fixtures/recap.sample.json"), "utf8"));
const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const cost = Number(opt("--cost", 90));
const cpu = Number(opt("--cpu", 1));
const only = opt("--only", null);
const builds = args.filter((a) => a.includes("=")).map((a) => a.split(/=(.*)/s).slice(0, 2));
if (!builds.length) {
  console.error("usage: node slow-frames.mjs [--cost MS] [--cpu N] [--only reading|clip] <label>=<story page>...");
  process.exit(2);
}

/** Runs before the page: the added cost, and the timings. */
function slowFrames(cost) {
  if (window !== window.top) return;
  const m = (window.__slow = { frames: [], held: [], late: [], replies: [] });
  let frame = 0;
  const draw = WebGL2RenderingContext.prototype.drawArrays;
  WebGL2RenderingContext.prototype.drawArrays = function (...a) {
    if (this.canvas.__frame !== frame) {
      this.canvas.__frame = frame;
      for (const t = performance.now(); performance.now() - t < cost; );
    }
    return draw.apply(this, a);
  };
  const raf = window.requestAnimationFrame.bind(window);
  let last = -1;
  window.requestAnimationFrame = (cb) =>
    raf((ts) => {
      const t = performance.now();
      if (ts !== last) {
        last = ts;
        frame++;
        m.frames.push(t);
      }
      cb(ts);
      m.held.push(performance.now() - t);
    });
  let due = performance.now() + 100;
  const tick = () => {
    const now = performance.now();
    m.late.push(now - due);
    due = now + 100;
    setTimeout(tick, 100);
  };
  setTimeout(tick, 100);
  addEventListener("message", (e) => e.data?.wywo === "probe" && m.replies.push(performance.now()), true);
}

/** The timings since `from` (ms on the page's clock), in words. */
const timings = (page, from) =>
  page.evaluate((from) => {
    const m = window.__slow;
    const since = (v) => v.filter((t) => t >= from);
    const q = (v, p) => (v.length ? Math.round(v.slice().sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(p * v.length))]) : "-");
    const frames = since(m.frames);
    const gaps = frames.slice(1).map((t, i) => t - frames[i]);
    const held = m.held.slice(-gaps.length - 1);
    const replies = since(m.replies);
    const rg = replies.slice(1).map((t, i) => t - replies[i]);
    return `frames every ${q(gaps, 0.5)} ms (p90 ${q(gaps, 0.9)}), each holding the main thread ${q(held, 0.5)} ms (p90 ${q(held, 0.9)}); a 100 ms timer ${q(m.late.slice(-50), 0.5)} ms late (p90 ${q(m.late.slice(-50), 0.9)}); the poll answered ${replies.length} times, ${q(rg, 0.5)} ms apart`;
  }, from);

const now = (page) => page.evaluate(() => performance.now());
const until = async (page, fn, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if (await page.evaluate(fn).catch(() => false)) return true;
  return false;
};

const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-gpu", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"] });
try {
  for (const [label, file] of builds) {
    const template = readFileSync(file, "utf8");
    for (const scenario of ["reading", "clip"].filter((s) => !only || s === only)) {
      const dir = mkdtempSync(join(tmpdir(), "wywo-slow-"));
      const page_ = join(dir, "story.html");
      const ctx = await browser.newContext({ viewport: { width: 540, height: 960 }, deviceScaleFactor: 1 });
      await ctx.addInitScript(slowFrames, cost);
      const page = await ctx.newPage();
      if (cpu > 1) await (await ctx.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: cpu });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      let line;
      if (scenario === "reading") {
        const reading = () => writePage(template, { reading: { state: "reading", writtenAt: Date.now(), homes: { claude: 3, codex: 2, t3: 1 } } }, page_);
        reading();
        const beat = setInterval(() => {
          try {
            reading();
          } catch {}
        }, 2000);
        await page.goto(pathToFileURL(page_).href, { waitUntil: "commit" });
        await new Promise((r) => setTimeout(r, 12_000));
        clearInterval(beat);
        const seen = await timings(page, 0);
        const written = Date.now();
        writePage(template, { recap, share: { dir: "~/Downloads/while-you-were-away-2026", clip: "pending" } }, page_);
        const ok = await until(page, () => Boolean(document.documentElement.dataset.storyFrameAt), 60_000);
        line = `reading: ${seen}; the story ${ok ? `${Date.now() - written} ms after the recap` : "not within 60 s"}`;
      } else {
        const share = (clip) => writePage(template, { recap, share: { dir: "~/Downloads/while-you-were-away-2026", clip } }, page_);
        share("pending");
        await page.goto(pathToFileURL(page_).href, { waitUntil: "commit" });
        await until(page, () => Boolean(document.documentElement.dataset.storyFrameAt), 60_000);
        const from = await now(page);
        await new Promise((r) => setTimeout(r, 8_000));
        const seen = await timings(page, from);
        const pos = await page.evaluate(() => Math.round(window.story?.position?.() ?? -1));
        const written = Date.now();
        share("made");
        const ok = await until(page, () => document.getElementById("folder")?.textContent?.startsWith("Your clip"), 60_000);
        line = `clip: ${seen}; the story at ${pos} ms after 8 s; the page knew the clip was made ${ok ? `${Date.now() - written} ms after` : "not within 60 s"}`;
      }
      console.log(`${label}, ${cost} ms a frame${cpu > 1 ? `, CPU ${cpu}× slower` : ""}, ${line}${errors.length ? `; page errors: ${errors.join(" | ")}` : ""}`);
      await ctx.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
} finally {
  await browser.close();
}
