import { chromium, type Browser, type Page } from "playwright";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { edgeRecaps } from "../../fixtures/gen";
import { yearRecaps } from "./year-fixtures";

export const DIST = resolve(import.meta.dir, "../dist/index.html");

/**
 * Chrome for every story check: WebGL in software where there is no GPU, and every host name resolving to nothing but
 * the loopback address, so no check can open a connection off this machine.
 */
export const CHROME_ARGS = ["--enable-gpu", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader", "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1"];

export async function launch(headed = false): Promise<Browser> {
  return chromium.launch({ channel: "chrome", headless: !headed, args: [...CHROME_ARGS, "--autoplay-policy=user-gesture-required"] });
}

/**
 * Opens the built page from file://, with the recap set before any script runs, at the frame's own size (`frame=portrait`,
 * 1080 × 1920, whatever the window) unless the query names another or `frame=` is empty. Records every request that leaves the page,
 * and in `window.__glEvents`, in ms since navigation, what happened to the WebGL canvases in the page: a context lost
 * (and whether the page prevented its default, which a browser needs before it restores one), restored, a canvas
 * replaced by a new one, and the renderer giving up.
 */
export async function openStory(browser: Browser, query = "paused=1", recap?: unknown, viewport = { width: 720, height: 1280 }, deviceScaleFactor = 1, globals: Record<string, unknown> = {}): Promise<Page & { netLog: string[]; errLog: string[] }> {
  const page = (await browser.newPage({ viewport, deviceScaleFactor })) as Page & { netLog: string[]; errLog: string[] };
  try {
    page.netLog = [];
    page.errLog = [];
    await page.addInitScript(recordWebGL);
    if (recap) await page.addInitScript((r) => ((window as any).__recap = r), recap);
    if (Object.keys(globals).length) await page.addInitScript((g) => Object.assign(window, g), globals);
    page.on("pageerror", (e) => page.errLog.push(e.message));
    page.on("console", (m) => m.type() === "error" && page.errLog.push(m.text()));
    page.on("request", (r) => {
      const u = r.url();
      if (!u.startsWith("file:") && !u.startsWith("data:") && !u.startsWith("blob:")) page.netLog.push(u);
    });
    const q = new URLSearchParams(query);
    if (!q.has("frame")) q.set("frame", "portrait");
    else if (!q.get("frame")) q.delete("frame");
    await page.goto(`file://${DIST}?${q}`);
    await page.waitForFunction(() => typeof (window as any).story?.renderAt === "function", null, { timeout: 30000 });
    return page;
  } catch (err) {
    await page.close().catch(() => {});
    throw err;
  }
}

/** The page side of openStory's WebGL log; runs before any of the page's scripts. */
export function recordWebGL() {
  const log: string[] = ((window as any).__glEvents = []);
  const at = () => `${Math.round(performance.now())} ms`;
  const name = (t: unknown) => (t as Element).id || (t as Element).className || "canvas";
  window.addEventListener(
    "webglcontextlost",
    (e) => {
      const i = log.push(`lost at ${at()} (${name(e.target)})`) - 1;
      setTimeout(() => (log[i] += e.defaultPrevented ? ", default prevented" : ", default not prevented"));
    },
    true,
  );
  window.addEventListener("webglcontextrestored", (e) => log.push(`restored at ${at()} (${name(e.target)})`), true);
  window.addEventListener("wywo-webgl-failed", (e) => log.push(`gave up at ${at()} (${name(e.target)})`), true);
  new MutationObserver((records) => {
    for (const r of records)
      if ([...r.removedNodes].some((n) => n instanceof HTMLCanvasElement) && [...r.addedNodes].some((n) => n instanceof HTMLCanvasElement))
        log.push(`canvas replaced at ${at()} (${name(r.addedNodes[0])})`);
  }).observe(document, { childList: true, subtree: true });
}

export async function frameAt(page: Page, ms: number, type = "image/png"): Promise<Buffer> {
  const url: string = await page.evaluate(
    ({ t, type }) => {
      const s = (window as any).story;
      s.renderAt(t);
      return (s.canvas as HTMLCanvasElement).toDataURL(type, 0.9);
    },
    { t: ms, type },
  );
  return Buffer.from(url.split(",")[1], "base64");
}

/** The generated recap named by `--gen=name`, or the real one with `--real` (kept outside the repo), if any. */
export function genRecap(): unknown {
  if (process.argv.includes("--real")) return JSON.parse(readFileSync(resolve(homedir(), ".cache/agent-wrapped/recap.v1.json"), "utf8"));
  const name = process.argv.find((a) => a.startsWith("--gen="))?.slice(6);
  return name ? [...edgeRecaps(), ...yearRecaps()].find((c) => c.name === name)?.recap : undefined;
}
