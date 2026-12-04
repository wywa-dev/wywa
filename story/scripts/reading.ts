/**
 * The reading screen and its handover to the story, from file:// as the command writes them.
 *
 *   bun scripts/reading.ts [--webkit] [--wide] [--shots DIR]
 *
 * `--wide` opens it in a window wider than tall, where the reading screen and the story take the wide stage.
 *
 * Writes a reading page to a temporary folder, opens it, keeps rewriting it as the command does while the
 * engine reads, then writes the story into the same file and measures how long the page takes to start
 * it. Every frame from the reading screen's first to two seconds into the story is captured (Chrome's
 * screencast, or screenshots in WebKit) and none may be blank. Then the clip's state reaches the open
 * page, a failed read and a silent command each end the reading, and nothing is requested off the disk.
 */
import { chromium, webkit, type Browser, type Page } from "playwright";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sampleRecap } from "../../fixtures/gen";
// @ts-expect-error the command's page writer is plain JavaScript
import { writePage } from "../../cli/lib/page.js";
import { DIST } from "./browser";

const useWebkit = process.argv.includes("--webkit");
const viewport = process.argv.includes("--wide") ? { width: 960, height: 540 } : { width: 540, height: 960 };
const shotsArg = process.argv.indexOf("--shots");
const shots = shotsArg > 0 ? resolve(process.argv[shotsArg + 1]) : null;
const template = readFileSync(DIST, "utf8");
const dir = mkdtempSync(join(tmpdir(), "wywo-reading-"));
const file = join(dir, "story.html");
const homes = { claude: 3, codex: 2, t3: 1 };
const share = { dir: "~/Downloads/while-you-were-away-2026", linksEnabled: true };
const reading = (state = "reading", writtenAt = Date.now()) => writePage(template, { reading: { state, writtenAt, homes } }, file);
const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};

/** Bright pixels in a captured frame, counted by ffmpeg as grey levels above 40. */
function brightPixels(image: Buffer): number {
  const p = Bun.spawnSync(["ffmpeg", "-v", "error", "-i", "pipe:0", "-vf", "scale=135:240", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"], { stdin: image });
  let n = 0;
  for (const v of p.stdout) if (v > 40) n++;
  return n;
}

async function launch(): Promise<Browser> {
  if (!useWebkit) return chromium.launch({ channel: "chrome", headless: true, args: ["--enable-gpu", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"] });
  return webkit.launch(process.env.WEBKIT_PATH ? { executablePath: process.env.WEBKIT_PATH } : {});
}

async function open(browser: Browser) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  const net: string[] = [];
  const errors: string[] = [];
  page.on("request", (r) => !/^(file|data|blob):/.test(r.url()) && net.push(r.url()));
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(pathToFileURL(file).href, { waitUntil: "commit" });
  return { page, net, errors };
}

/** Captures frames until `until` resolves: the screencast in Chrome, screenshots in WebKit. */
async function frames(page: Page, until: Promise<unknown>): Promise<Buffer[]> {
  const out: Buffer[] = [];
  if (!useWebkit) {
    const cdp = await page.context().newCDPSession(page);
    cdp.on("Page.screencastFrame", (f: { data: string; sessionId: number }) => {
      out.push(Buffer.from(f.data, "base64"));
      cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
    });
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 70, everyNthFrame: 1 });
    await until;
    await cdp.send("Page.stopScreencast");
    await cdp.detach();
    return out;
  }
  let done = false;
  until.then(() => (done = true));
  while (!done) out.push(await page.screenshot({ type: "jpeg", quality: 70 }));
  return out;
}

const browser = await launch();
try {
  reading();
  const t0 = Date.now();
  const { page, net, errors } = await open(browser);
  await page.waitForFunction(() => document.documentElement.dataset.readingFrameAt, null, { timeout: 15000, polling: 10 });
  const firstAt = Number(await page.evaluate(() => document.documentElement.dataset.readingFrameAt));
  check("the reading screen draws", firstAt > 0, `${firstAt - t0} ms after the page was opened`);
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await page.waitForTimeout(2200);
    await page.locator("#stage").screenshot({ path: join(shots, `reading${useWebkit ? "-webkit" : ""}.png`) });
  }

  const storyDrawn = page.waitForFunction(() => document.documentElement.dataset.storyFrameAt, null, { timeout: 15000, polling: 10 });
  const capture = frames(
    page,
    storyDrawn.then(() => page.waitForTimeout(2000)),
  );
  for (let k = 0; k < 2; k++) {
    await page.waitForTimeout(1000);
    reading();
  }
  const still = await page.evaluate(() => ({ state: window.reading?.state(), probes: window.reading?.probes ?? 0 }));
  check("it keeps reading while the command rewrites it", still.state === "reading" && still.probes > 3, `${still.probes} probes so far`);
  const recap = sampleRecap();
  writePage(template, { recap, share: { ...share, clip: "pending" } }, file);
  const writtenAt = Date.now();
  await storyDrawn;
  const storyAt = Number(await page.evaluate(() => document.documentElement.dataset.storyFrameAt));
  check("the story starts within 1 s of being written", storyAt - writtenAt <= 1000, `${storyAt - writtenAt} ms`);
  const shot = await capture;
  const bright = shot.map(brightPixels);
  const blank = bright.filter((n) => n < 40).length;
  check("no blank frame from the reading screen into the story", shot.length > 20 && blank === 0, `${shot.length} frames, fewest bright pixels ${Math.min(...bright)}, ${blank} blank`);
  const gone = await page.evaluate(() => !document.querySelector("canvas.reading"));
  check("the reading screen fades out and lets go of its canvas", gone);

  const settled = async (p: Page) => {
    await p.waitForFunction(() => !document.querySelector("iframe.probe"), null, { timeout: 6000, polling: 50 }).catch(() => {});
    return p.evaluate(() => ({ folder: document.getElementById("folder")?.textContent ?? "", link: (document.getElementById("link-note") as HTMLElement).hidden !== true, probes: document.querySelectorAll("iframe.probe").length }));
  };
  writePage(template, { recap, share: { ...share, clip: "made" } }, file);
  const made = await settled(page);
  check("an open story learns the clip was made, offers the link, and stops asking", made.folder.startsWith("Your clip and cards are in ~/Downloads/") && made.link && made.probes === 0, `${made.folder}; ${made.probes} probe frames`);

  writePage(template, { recap, share: { ...share, clip: "pending" } }, file);
  const pending = await open(browser);
  await pending.page.waitForFunction(() => window.story, null, { timeout: 15000 });
  const whilePending = await pending.page.evaluate(() => ({ folder: document.getElementById("folder")?.textContent ?? "", link: (document.getElementById("link-note") as HTMLElement).hidden !== true }));
  writePage(template, { recap, share: { ...share, clip: "none" } }, file);
  const none = await settled(pending.page);
  check(
    "while the clip is pending the page names only the cards; when none is made it never offers the clip or a link",
    whilePending.folder.startsWith("Your cards are in") && !whilePending.link && none.folder.startsWith("Your cards are in") && !none.link && none.probes === 0,
    `${none.folder}; ${none.probes} probe frames`,
  );
  net.push(...pending.net);
  errors.push(...pending.errors);
  await pending.page.close();

  writePage(template, { recap, share: { ...share, linksEnabled: false, clip: "pending" } }, file);
  const disabled = await open(browser);
  await disabled.page.waitForFunction(() => window.story, null, { timeout: 15000 });
  writePage(template, { recap, share: { ...share, linksEnabled: false, clip: "made" } }, file);
  await disabled.page.waitForFunction(() => document.getElementById("folder")?.textContent?.startsWith("Your clip and cards are in "));
  const madeWithLinksOff = await settled(disabled.page);
  check("when links are off, a made clip and cards do not advertise a link", !madeWithLinksOff.link);
  net.push(...disabled.net);
  errors.push(...disabled.errors);
  await disabled.page.close();

  check("no request off the disk and no page error", net.length === 0 && errors.length === 0, [...net, ...errors].join("; "));
  await page.close();

  reading();
  const failed = await open(browser);
  await failed.page.waitForFunction(() => window.reading?.state(), null, { timeout: 15000 });
  await failed.page.waitForTimeout(600);
  reading("failed");
  const failedState = await failed.page
    .waitForFunction(() => window.reading?.state() === "failed" && !document.querySelector("iframe.probe"), null, { timeout: 5000, polling: 50 })
    .then(() => "failed")
    .catch(() => failed.page.evaluate(() => window.reading?.state() ?? "none"));
  check("a failed read ends the reading and stops probing", failedState === "failed", String(failedState));
  if (shots) await failed.page.locator("#stage").screenshot({ path: join(shots, `reading-failed${useWebkit ? "-webkit" : ""}.png`) });
  await failed.page.close();

  reading("reading", Date.now() - 60_000);
  const stale = await open(browser);
  const staleState = await stale.page
    .waitForFunction(() => window.reading?.state() === "stopped", null, { timeout: 5000, polling: 50 })
    .then(() => "stopped")
    .catch(() => stale.page.evaluate(() => window.reading?.state()));
  check("a command that stopped writing ends the reading", staleState === "stopped", String(staleState));
  await stale.page.close();

  reading();
  const turned = await open(browser);
  await turned.page.waitForFunction(() => (window.reading?.firstFrameAt ?? 0) > 0, null, { timeout: 30000 });
  const first = viewport.width > viewport.height ? { width: 540, height: 960 } : { width: 960, height: 540 };
  const want = first.width > first.height ? "wide" : "portrait";
  await turned.page.setViewportSize(first);
  await turned.page.waitForTimeout(400);
  const during = await turned.page.evaluate(() => {
    const c = document.querySelector("canvas.reading") as HTMLCanvasElement | null;
    const st = document.getElementById("stage")!.getBoundingClientRect();
    return { stage: document.getElementById("stage")!.dataset.shape, skew: c ? Math.abs(c.width / c.height / (st.width / st.height) - 1) : 1 };
  });
  writePage(template, { recap, share: { ...share, clip: "made" } }, file);
  await turned.page.waitForFunction(() => typeof (window as any).story?.renderAt === "function", null, { timeout: 10000 });
  const after = await turned.page.evaluate(() => ({ stage: document.getElementById("stage")!.dataset.shape, story: (window as any).story.shape }));
  check("a window turned across square while reading gets the other stage, for the reading screen and the story", during.stage === want && during.skew < 0.03 && after.stage === want && after.story === want, `${JSON.stringify(during)} then ${JSON.stringify(after)}`);
  await turned.page.close();

  reading();
  const dropped = await open(browser);
  await dropped.page.waitForFunction(() => (window.reading?.firstFrameAt ?? 0) > 0, null, { timeout: 30000 });
  const beforePlay = await dropped.page.evaluate(async (r) => {
    const dt = new DataTransfer();
    dt.items.add(new File([JSON.stringify(r)], "recap.json", { type: "application/json" }));
    window.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, cancelable: true }));
    await new Promise((res) => setTimeout(res, 1500));
    const s = (window as any).story;
    return {
      playScreen: !document.getElementById("play-screen")!.hidden,
      playing: s?.playing?.() ?? false,
      readingCanvas: !!document.querySelector("canvas.reading"),
      probes: document.querySelectorAll("iframe.probe").length,
    };
  }, recap);
  await dropped.page.click("#play-start");
  const drop = await dropped.page.evaluate(async () => {
    const s = (window as any).story;
    const a = s?.position?.() ?? -1;
    await new Promise((res) => setTimeout(res, 500));
    return { playing: (s?.position?.() ?? -1) > a };
  });
  check("a recap dropped on the reading screen stops the reading screen and its poll, shows Play, and plays on Play", beforePlay.playScreen && !beforePlay.playing && !beforePlay.readingCanvas && beforePlay.probes === 0 && drop.playing, JSON.stringify({ ...beforePlay, ...drop }));
  await dropped.page.close();
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} ${useWebkit ? "WebKit" : "Chrome"}`);
process.exit(failed ? 1 : 0);
