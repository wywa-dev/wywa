// Stands in for `open story.html` during measurement, in Chrome, closing the tab once the story has started
// (or WYWO_MEASURE_HOLD_MS after that). Writes what it saw to $WYWO_MEASURE_OUT: when the page began to
// navigate, when its first frame was drawn, which is the reading screen while the engine reads, and when the
// story started. WYWO_HEADED=1 shows a window that draws on the GPU; headless Chrome draws WebGL on the CPU.
//
// bun open-headless.ts <story.html>   a Chrome started for this page, as when no browser is running
// bun open-headless.ts --serve <dir>  a Chrome left running with this script attached, as a person's open
//                                     browser is; it opens a tab as soon as <dir>/open names a page and the
//                                     file to write to, so its own start-up never counts
import { chromium, type Browser } from "playwright-core";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const ARGS = ["--host-resolver-rules=MAP * ~NOTFOUND", "--disable-background-networking", "--disable-component-update", "--no-first-run"];
const headless = process.env.WYWO_HEADED !== "1";
const holdMs = Number(process.env.WYWO_MEASURE_HOLD_MS ?? 0);

async function measure(browser: Browser, file: string, out: string) {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  const requests: string[] = [];
  page.on("request", (r) => {
    const u = r.url();
    if (!u.startsWith("file:") && !u.startsWith("data:") && !u.startsWith("blob:")) requests.push(u);
  });
  page.on("websocket", (w) => requests.push(w.url()));
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await page.goto(pathToFileURL(file).href, { waitUntil: "commit" });
    const stamp = (keys: string[]) =>
      page
        .waitForFunction((ks) => ks.map((k) => Number(document.documentElement.dataset[k]) || 0).find((v) => v > 0) ?? 0, keys, { timeout: 60_000, polling: 5 })
        .then((h) => h.jsonValue() as Promise<number>);
    const firstFrameAt = await stamp(["readingFrameAt", "storyFrameAt"]);
    const storyFrameAt = await stamp(["storyFrameAt"]);
    const readingFrameAt = await page.evaluate(() => Number(document.documentElement.dataset.readingFrameAt) || null);
    const navigatedAt = await page.evaluate(() => Math.round(performance.timeOrigin));
    if (holdMs) await page.waitForTimeout(holdMs);
    const position = await page.evaluate(() => (window as unknown as { story?: { position?: () => number } }).story?.position?.() ?? null);
    writeFileSync(out, JSON.stringify({ navigatedAt, firstFrameAt, readingFrameAt, storyFrameAt, heldMs: holdMs, storyPositionMs: position, nonLocalRequests: requests, pageErrors: errors }) + "\n");
  } finally {
    await page.close();
  }
}

if (process.argv[2] === "--serve") {
  const dir = process.argv[3];
  const browser = await chromium.launch({ channel: "chrome", headless, args: ARGS });
  await (await browser.newPage()).close();
  let running = true;
  process.on("SIGTERM", () => (running = false));
  writeFileSync(join(dir, "ready"), "");
  const request = join(dir, "open");
  while (running) {
    if (existsSync(request)) {
      const [file, out] = readFileSync(request, "utf8").split("\n");
      rmSync(request);
      measure(browser, file, out).catch((e) => writeFileSync(out + ".error", String(e)));
    }
    await Bun.sleep(2);
  }
  await browser.close();
  process.exit(0);
}

const browser = await chromium.launch({ channel: "chrome", headless, args: ARGS });
try {
  await measure(browser, process.argv[2], process.env.WYWO_MEASURE_OUT ?? "/tmp/wywo-measure.json");
} finally {
  await browser.close();
}
