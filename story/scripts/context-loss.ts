import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Page } from "playwright";
import { edgeRecaps } from "../../fixtures/gen";
// @ts-expect-error the command's page writer is plain JavaScript
import { writePage } from "../../cli/lib/page.js";
import { DIST, launch, openStory, recordWebGL } from "./browser";

/**
 * A lost WebGL context (a GPU reset, a driver update, a laptop waking) must not leave the page black. A browser may
 * never give a lost context back, so nothing here restores one: WEBGL_lose_context loses it, in the built page in
 * headless Chrome, and the page must draw again by itself.
 *
 *   paused    the story shows the frame it showed before, with no seek, and a seek draws what it drew before
 *   playing   the story is lit again, still playing, and shows the frame for its position
 *   reading   the reading screen is lit again
 *   start-up  a context lost as it is made, or before the first frame, still gives the story's first frame
 *   cap       a context lost again every time ends in the page's visible WebGL failure, and the page stops trying
 *   card      each of twenty Copy cards lets go of its own context for good, and the story keeps its own, over
 *             the browser's limit of 16 live contexts
 *
 *   bun scripts/context-loss.ts [--headed]
 */
const results: boolean[] = [];
const check = (name: string, ok: boolean, detail: string) => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
};

type Shot = { lit: number; hash: string; lost: boolean };
const show = (s: Shot) => `${s.lit} lit px${s.lost ? ", context lost" : ""}`;
const same = (a: Shot, b: Shot) => (a.hash === b.hash ? "the same pixels" : `pixels ${a.hash} where they were ${b.hash}`);

/**
 * Gives the page `__gl` for the canvas `selector` names (the story's own canvas when empty), whichever element that is
 * now: grab() copies what it shows, shot() measures it, lose() loses its context and never asks for it back.
 */
function attach(page: Page, selector: string) {
  return page.evaluate((sel) => {
    const current = () => (sel ? document.querySelector(sel) : (window as any).story.canvas) as HTMLCanvasElement;
    const context = (c: HTMLCanvasElement) => c.getContext("webgl2") as WebGL2RenderingContext;
    const frames = (n: number) =>
      new Promise<void>((done) => {
        const step = () => (--n <= 0 ? done() : requestAnimationFrame(step));
        requestAnimationFrame(step);
      });
    const grab = () => {
      const canvas = current();
      const c = document.createElement("canvas");
      c.width = canvas.width;
      c.height = canvas.height;
      const ctx = c.getContext("2d", { willReadFrequently: true })!;
      ctx.drawImage(canvas, 0, 0);
      return { px: ctx.getImageData(0, 0, c.width, c.height).data, lost: context(canvas).isContextLost() };
    };
    const measure = async ({ px, lost }: ReturnType<typeof grab>) => {
      let lit = 0;
      for (let k = 0; k < px.length; k += 4) if (px[k] + px[k + 1] + px[k + 2] > 150) lit++;
      const d = new Uint8Array(await crypto.subtle.digest("SHA-256", px));
      return { lit, lost, hash: Array.from(d.slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("") };
    };
    (window as any).__gl = {
      frames,
      grab,
      measure,
      shot: () => measure(grab()),
      /** Whether the context the page drew with is lost once the page has heard and drawn three frames, and whether the canvas is another element now. */
      lose: () =>
        new Promise<{ took: boolean; replaced: boolean }>((done) => {
          const canvas = current();
          const gl = context(canvas);
          canvas.addEventListener("webglcontextlost", () => frames(3).then(() => done({ took: gl.isContextLost(), replaced: current() !== canvas })), { once: true });
          gl.getExtension("WEBGL_lose_context")!.loseContext();
        }),
    };
  }, selector);
}

type Loss = { took: boolean; replaced: boolean };
const shot = (page: Page): Promise<Shot> => page.evaluate(() => (window as any).__gl.shot());
const lose = (page: Page): Promise<Loss> => page.evaluate(() => (window as any).__gl.lose());
const renderAt = (page: Page, ms: number) => page.evaluate((t) => (window as any).story.renderAt(t), ms);
const how = (l: Loss) => `the context ${l.took ? "was lost" : "was not lost"}, ${l.replaced ? "and the page drew on a new canvas" : "on the same canvas"}`;

const lightTen = edgeRecaps().find((c) => c.name === "light-ten")!.recap;
const viewport = { width: 540, height: 960 };
const browser = await launch(process.argv.includes("--headed"));
const dir = mkdtempSync(join(tmpdir(), "wywo-context-loss-"));

/** Opens light-ten paused at 20 s with `fault` run before the page's scripts; waits up to 8 s for the story. */
async function startWith(fault: (when: string) => void, when: string) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(recordWebGL);
  await page.addInitScript(fault, when);
  await page.addInitScript((r) => ((window as any).__recap = r), lightTen);
  await page.goto(`file://${DIST}?paused=1&nosound=1&t=20000&frame=portrait`);
  const started = await page.waitForFunction(() => typeof (window as any).story?.renderAt === "function", null, { timeout: 8000 }).then(
    () => true,
    () => false,
  );
  const shown: string = await page.evaluate(() => document.querySelector(".error")?.textContent ?? "");
  return { page, errors, started, shown };
}

/** Loses the story canvas's first WebGL2 context as it is made, or in the microtask after, before the story's first frame. */
function loseFirstContext(when: string) {
  const getContext = HTMLCanvasElement.prototype.getContext;
  let done = false;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
    const ctx = (getContext as Function).call(this, type, ...rest);
    if (!done && type === "webgl2" && this.id === "story" && ctx) {
      done = true;
      const lose = () => ctx.getExtension("WEBGL_lose_context").loseContext();
      if (when === "as it is made") lose();
      else queueMicrotask(lose);
    }
    return ctx;
  } as typeof getContext;
}

try {
  let reference: Shot;
  {
    const page = await openStory(browser, "paused=1&nosound=1&t=20000", lightTen, viewport);
    await attach(page, "");
    await renderAt(page, 41000);
    const seekBefore = await shot(page);
    await renderAt(page, 20000);
    const before = await shot(page);
    reference = before;
    const loss = await lose(page);
    const after = await shot(page);
    await renderAt(page, 41000);
    const seekAfter = await shot(page);
    check("paused: the loss takes the context", loss.took && before.lit > 1000, `${show(before)} before; ${how(loss)}`);
    check("paused, never restored: the same frame shows, with no seek", !after.lost && after.lit > 1000 && after.hash === before.hash, `${show(after)}, ${same(after, before)}`);
    check("paused, never restored: a seek draws what it drew before", seekAfter.lit > 1000 && seekAfter.hash === seekBefore.hash, `${show(seekAfter)}, ${same(seekAfter, seekBefore)}`);
    check("paused: no page error", page.errLog.length === 0, page.errLog.join(" | ") || "none");
    await page.close();
  }
  {
    const page = await openStory(browser, "nosound=1", undefined, viewport);
    await page.click("#play-start");
    await attach(page, "");
    await page.waitForTimeout(1500);
    const lostAt = await page.evaluate(() => (window as any).story.position());
    const loss = await lose(page);
    await page.waitForTimeout(500);
    const now = await page.evaluate(async () => {
      const g = (window as any).__gl;
      const story = (window as any).story;
      const shown = g.grab();
      const pos = story.position();
      story.renderAt(pos);
      const drawn = g.grab();
      return { shown: await g.measure(shown), drawn: await g.measure(drawn), pos, playing: story.playing() };
    });
    check("playing: the loss takes the context", loss.took, how(loss));
    check(
      "playing, never restored: lit again, still playing, showing the frame for its position",
      now.playing && now.pos > lostAt && !now.shown.lost && now.shown.lit > 1000 && now.shown.hash === now.drawn.hash,
      `at ${Math.round(now.pos)} ms, ${Math.round(lostAt)} when lost; ${show(now.shown)}, ${now.shown.hash === now.drawn.hash ? "the frame for its position" : "not the frame for its position"}`,
    );
    check("playing: no page error", page.errLog.length === 0, page.errLog.join(" | ") || "none");
    await page.close();
  }
  {
    const file = join(dir, "story.html");
    writePage(readFileSync(DIST, "utf8"), { reading: { state: "reading", writtenAt: Date.now() + 120_000, homes: { claude: 2, codex: 1 } } }, file);
    const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(pathToFileURL(file).href);
    await page.waitForFunction(() => (window as any).reading?.firstFrameAt > 0, null, { timeout: 30000 });
    await page.waitForTimeout(1200);
    await attach(page, "canvas.reading");
    const before = await shot(page);
    const loss = await lose(page);
    await page.waitForTimeout(300);
    const after = await shot(page);
    check("reading: the loss takes the context", loss.took && before.lit > 1000, `${show(before)} before; ${how(loss)}`);
    check("reading, never restored: lit again", !after.lost && after.lit > before.lit / 2, `${show(after)}, ${before.lit} before the loss`);
    check("reading: no page error", errors.length === 0, errors.join(" | ") || "none");
    await page.close();
  }
  for (const when of ["as it is made", "before the first frame"]) {
    const { page, errors, started, shown } = await startWith(loseFirstContext, when);
    let after: Shot | null = null;
    if (started) {
      await attach(page, "");
      await page.evaluate(() => (window as any).__gl.frames(3));
      after = await shot(page);
    }
    const events: string = await page.evaluate(() => (window as any).__glEvents.join(", ") || "none");
    check(
      `start-up, lost ${when}: the story's first frame shows`,
      started && !!after && !after.lost && after.lit > 1000 && after.hash === reference.hash,
      `${started ? `${show(after!)}, ${same(after!, reference)} as a page that lost nothing` : `the story never started${shown ? `: "${shown}"` : ""}`}; ${events}`,
    );
    check(`start-up, lost ${when}: no page error`, errors.length === 0, errors.join(" | ") || "none");
    await page.close();
  }
  {
    const page = await openStory(browser, "paused=1&nosound=1&t=20000", lightTen, viewport);
    const res = await page.evaluate(async () => {
      const t0 = performance.now();
      const replaced = () => ((window as any).__glEvents as string[]).filter((e) => e.startsWith("canvas replaced")).length;
      let losses = 0;
      while (performance.now() - t0 < 6000 && !document.querySelector(".error")) {
        const gl = (window as any).story.canvas.getContext("webgl2") as WebGL2RenderingContext;
        if (!gl.isContextLost()) {
          gl.getExtension("WEBGL_lose_context")!.loseContext();
          losses++;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      const ms = performance.now() - t0;
      const atFailure = replaced();
      await new Promise((r) => setTimeout(r, 2000));
      return { ms, losses, atFailure, later: replaced(), shown: document.querySelector(".error")?.textContent ?? "" };
    });
    check(
      "cap: a context lost every time ends in the visible failure, and the page stops trying",
      /WebGL/.test(res.shown) && res.later === res.atFailure && res.atFailure <= 3,
      `${res.losses} losses; ${res.shown ? `"${res.shown}" after ${(res.ms / 1000).toFixed(1)} s` : `no failure shown in ${(res.ms / 1000).toFixed(1)} s`}; ${res.atFailure} new canvases by then, ${res.later} two seconds later`,
    );
    check("cap: no page error", page.errLog.length === 0, page.errLog.join(" | ") || "none");
    await page.close();
  }
  {
    const page = await openStory(browser, "paused=1&nosound=1&t=20000", lightTen, viewport);
    await attach(page, "");
    const before = await shot(page);
    const cards = await page.evaluate(async () => {
      const made: WebGL2RenderingContext[] = [];
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
        const ctx = (getContext as Function).call(this, type, ...rest);
        if (type === "webgl2" && ctx && !made.includes(ctx)) made.push(ctx);
        return ctx;
      } as typeof getContext;
      const sizes: number[] = [];
      for (let k = 0; k < 20; k++) sizes.push((await (window as any).story.wideCard()).size);
      HTMLCanvasElement.prototype.getContext = getContext;
      await (window as any).__gl.frames(3);
      return { sizes, made: made.length, held: made.filter((c) => !c.isContextLost()).length };
    });
    const after = await shot(page);
    const events: string = await page.evaluate(() => (window as any).__glEvents.join(", ") || "none");
    check(
      "card: each card lets go of its context, and the story keeps its own",
      cards.made === 20 && cards.held === 0 && cards.sizes.every((s) => s > 10_000) && !/\(story\)/.test(events) && !after.lost && after.hash === before.hash,
      `${cards.made} cards of ${Math.min(...cards.sizes)} to ${Math.max(...cards.sizes)} bytes, ${cards.held} still holding a context; the page's WebGL events: ${events}; ${show(after)}, ${same(after, before)}`,
    );
    await page.close();
  }
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
const passed = results.filter(Boolean).length;
console.log(`${passed}/${results.length} pass`);
process.exitCode = results.length && passed === results.length ? 0 : 1;
