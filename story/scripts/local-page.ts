import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Page } from "playwright";
import { pageKeys, writePage } from "../../cli/lib/page.js";
import { startPostHandoff } from "../../cli/lib/post-handoff.js";
import { sampleRecap } from "../../fixtures/gen";
import { DIST, launch } from "./browser";
import { syntheticInsights } from "./insights-fixture";

const dir = mkdtempSync(join(tmpdir(), "wywo-local-page-"));
const file = join(dir, "story.html");
const template = readFileSync(DIST, "utf8");
const recap = sampleRecap();
const share = { dir: "~/Downloads/while-you-were-away-2026", clip: "made", linksEnabled: true };
const browser = await launch();
const dropped = { ...recap, totals: { ...recap.totals, prompts: 275 } };

async function dropFile(page: Page, payload: string) {
  await page.evaluate((text) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([text], "recap.json", { type: "application/json" }));
    window.dispatchEvent(new DragEvent("drop", { dataTransfer, cancelable: true }));
  }, payload);
}

async function rerunReading() {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  const readingFile = join(dir, ".wywo-reading.html");
  const runId = "synthetic-reading-run";
  writePage(template, { recap, share, reading: { state: "ready", runId: "old-run" } }, file);
  writePage(template, { reading: { state: "reading", writtenAt: Date.now(), runId } }, readingFile);
  await page.goto(`${pathToFileURL(readingFile).href}?paused=1&nosound=1`);
  await page.waitForFunction(() => window.reading?.firstFrameAt);
  await page.waitForFunction(() => (window.reading?.probes ?? 0) >= 2);
  assert.equal(await page.evaluate(() => window.story?.recap), undefined);
  assert.match(page.url(), /\.wywo-reading\.html/);
  writePage(template, { recap: dropped, reading: { state: "ready", runId } }, file);
  rmSync(readingFile);
  await page.waitForURL(`${pathToFileURL(file).href}?paused=1&nosound=1`, { timeout: 8000 });
  await page.waitForFunction(() => window.story?.recap.totals.prompts === 275);
  await page.close();
}

async function stoppedRerunReading() {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  const readingFile = join(dir, ".wywo-reading.html");
  writePage(template, { recap, share }, file);
  writePage(template, { reading: { state: "reading", writtenAt: Date.now(), runId: "failed-run" } }, readingFile);
  await page.clock.install();
  await page.goto(pathToFileURL(readingFile).href);
  await page.waitForFunction(() => (window.reading?.probes ?? 0) >= 2);
  rmSync(readingFile);
  await page.clock.fastForward(21_000);
  await page.locator("iframe.probe").waitFor({ state: "detached", timeout: 5000 });
  assert.equal(await page.evaluate(() => window.reading?.state()), "stopped");
  assert.match(await page.locator("#story-words").textContent() ?? "", /The read was stopped/);
  assert.equal(await page.evaluate(() => window.story?.recap), undefined);
  await page.close();
}

async function droppedRecap() {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  writePage(template, { recap, share, insights: { state: "none" } }, file);
  await page.goto(`${pathToFileURL(file).href}?paused=1&nosound=1&t=999999`);
  const folder = page.locator("#folder");
  const link = page.locator("#link-note");
  await link.waitFor({ state: "visible" });
  const probe = page.locator('iframe.probe[src*="wywo-probe"]');
  await probe.waitFor({ state: "attached" });

  await dropFile(page, "null");
  await page.locator(".error").waitFor({ state: "visible" });
  assert.match(await folder.innerText(), /Downloads\/while-you-were-away-2026/);
  assert.equal(await link.isVisible(), true);
  assert.equal(await probe.count(), 1, "a failed drop leaves the current recap following its file");

  await dropFile(page, JSON.stringify(dropped));
  await page.waitForFunction(() => window.story?.recap.totals.prompts === 275);
  for (let i = 0; i < 8; i++) await page.keyboard.press("ArrowRight");
  await page.locator("#copy").waitFor({ state: "visible" });
  assert.doesNotMatch(await folder.innerText(), /Downloads\/while-you-were-away-2026/);
  assert.equal(await link.isVisible(), false, "the dropped recap has no terminal link action");
  assert.equal(await probe.count(), 0);
  await page.close();
}

async function dropDuringLoad() {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  writePage(template, { recap, share, insights: { state: "none" } }, file);
  await page.addInitScript(() => {
    const fonts = document.fonts;
    const load = fonts.load.bind(fonts);
    const release = new Promise<void>((resolve) => window.addEventListener("release-initial-load", () => resolve(), { once: true }));
    let first = true;
    fonts.load = (font, text) => {
      if (!first) return load(font, text);
      first = false;
      return load(font, text).then(async (faces) => { await release; return faces; });
    };
  });
  await page.goto(`${pathToFileURL(file).href}?paused=1&nosound=1`);
  assert.equal(await page.evaluate(() => window.story?.recap), undefined);
  await dropFile(page, JSON.stringify(dropped));
  await page.waitForFunction(() => window.story?.recap.totals.prompts === 275);
  await page.evaluate(async () => {
    window.dispatchEvent(new Event("release-initial-load"));
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  assert.equal(await page.evaluate(() => window.story?.recap.totals.prompts), 275);
  assert.equal(await page.locator("iframe.probe").count(), 0, "the late load did not resume following the old file");
  assert.equal(await page.locator("#folder").textContent(), "");
  await page.close();
}

async function notesOff() {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  const hash = "synthetic-notes-off";
  const slots = { recap, share, recapIdentity: { hash } };
  const data = syntheticInsights(recap, hash);
  const tagline = "A distinct synthetic note.";
  data.tagline = { text: tagline, personal: false };
  writePage(template, { ...slots, insights: { state: "ready", data } }, file);
  await page.clock.install();
  await page.goto(`${pathToFileURL(file).href}?paused=1&nosound=1&t=999999`);
  const button = page.locator("#notes-btn");
  const drawer = page.locator("#notes-sheet");
  await button.click();
  assert.equal(await drawer.isVisible(), true);
  assert.match(await drawer.innerText(), /Prompt volume/);
  const probe = page.locator('iframe.probe[src*="wywo-probe"]');
  const first = await probe.getAttribute("src");
  const nextReply = page.evaluate(() => new Promise<void>((resolve) => {
    window.addEventListener("message", function onProbe(event) {
      if (event.data?.wywo === "probe") {
        window.removeEventListener("message", onProbe);
        resolve();
      }
    });
  }));
  await page.clock.fastForward(6 * 60_000);
  await nextReply;
  const backedOff = await probe.getAttribute("src");
  assert.notEqual(backedOff, first);
  await page.clock.fastForward(5000);
  assert.equal(await probe.getAttribute("src"), backedOff, "notes polling backs off after five minutes");

  const setHidden = (hidden: boolean) => page.evaluate((value) => {
    Object.defineProperty(document, "hidden", { value, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
  await setHidden(true);
  await page.clock.fastForward(30_000);
  assert.equal(await probe.getAttribute("src"), backedOff, "a hidden page does not poll");

  writePage(template, { ...slots, insights: { state: "none" } }, file);
  await setHidden(false);
  await page.waitForFunction(() => !(document.getElementById("notes-list")?.textContent ?? "").includes("Prompt volume"), null, { timeout: 5000 });
  assert.equal(await button.isVisible(), true, "the Detail View stays, in the rules' own words");

  await page.close();
}

async function pausedNotesOff() {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  const hash = "synthetic-paused-notes";
  const data = syntheticInsights(recap, hash);
  data.tagline = { text: "A distinct synthetic note.", personal: false };
  const slots = { recap, share, recapIdentity: { hash } };
  const url = `${pathToFileURL(file).href}?paused=1&nosound=1`;
  writePage(template, { ...slots, insights: { state: "ready", data } }, file);
  await page.goto(url);
  await page.waitForFunction(() => window.story?.recap);
  const time = await page.evaluate(() => {
    const beat = window.story!.beats.find((b) => b.id === "name")!;
    return (beat.start + beat.end) / 2;
  });
  await page.goto(`${url}&t=${time}`);
  await page.waitForFunction(() => window.story?.recap);
  const before = await page.evaluate(() => {
    const s = window.story!;
    return { playing: s.playing(), tagline: s.notesAt(s.position())?.tagline?.text, pixels: s.canvas.toDataURL() };
  });
  assert.equal(before.playing, false);
  assert.equal(before.tagline, data.tagline.text);

  writePage(template, { ...slots, insights: { state: "none" } }, file);
  await page.waitForFunction(() => {
    const s = window.story!;
    return !s.notesAt(s.position());
  });
  await page.waitForFunction((pixels) => window.story!.canvas.toDataURL() !== pixels, before.pixels, { timeout: 3000 });
  assert.deepEqual(await page.evaluate(() => [window.story!.playing(), window.story!.position()]), [false, time]);
  await page.close();
}

async function fallbackNotesOff() {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  const hash = "synthetic-text-notes";
  const slots = { recap, recapIdentity: { hash } };
  const data = syntheticInsights(recap, hash);
  const tagline = "A synthetic note in the text version.";
  data.tagline = { text: tagline, personal: false };
  writePage(template, { ...slots, insights: { state: "ready", data } }, file);
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
      return kind === "webgl2" ? null : Reflect.apply(get, this, [kind, ...rest]);
    } as typeof get;
  });
  await page.goto(`${pathToFileURL(file).href}?nosound=1`);
  await page.locator("#read-btn.shown").click();
  const text = page.locator("#text-view");
  await text.waitFor({ state: "visible" });
  assert.ok((await text.textContent())?.includes(tagline));

  writePage(template, { ...slots, insights: { state: "none" } }, file);
  await page.waitForFunction((note) => !document.getElementById("text-view")?.textContent?.includes(note), tagline, { timeout: 5000 });
  assert.equal(await text.isVisible(), true);
  await page.close();
}

async function dropDuringFailedReshape() {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  writePage(template, { recap }, file);
  await page.goto(`${pathToFileURL(file).href}?paused=1&nosound=1`);
  await page.waitForFunction(() => window.story?.shape === "portrait");
  await page.evaluate(() => {
    const fonts = document.fonts;
    const ready = fonts.ready;
    const blocked = new Promise<FontFaceSet>((_, reject) => {
      window.addEventListener("reject-reshape", () => reject(new Error("synthetic reshape failure")), { once: true });
    });
    Object.defineProperty(fonts, "ready", {
      configurable: true,
      get() {
        Object.defineProperty(fonts, "ready", { value: ready });
        document.documentElement.dataset.reshapeBlocked = "true";
        return blocked;
      },
    });
  });
  await page.setViewportSize({ width: 960, height: 540 });
  await page.locator('html[data-reshape-blocked="true"]').waitFor({ state: "attached" });
  await dropFile(page, JSON.stringify(dropped));
  await page.waitForFunction(() => window.story?.recap.totals.prompts === 275);
  assert.equal(await page.evaluate(() => window.story?.shape), "wide");
  await page.setViewportSize({ width: 540, height: 960 });
  await page.evaluate(() => window.dispatchEvent(new Event("reject-reshape")));
  await page.waitForFunction(() => window.story?.shape === "portrait", null, { timeout: 5000 });
  assert.equal(await page.locator("#stage").getAttribute("data-shape"), "portrait");
  assert.equal(await page.evaluate(() => window.story?.recap.totals.prompts), 275);
  await page.close();
}

/** The notes drawer is a modal: what is behind it takes no click or focus, Tab stays inside, and Escape gives focus back. */
async function notesModal() {
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 720 }]) {
    const page = await browser.newPage({ viewport });
    const hash = "synthetic-notes-modal";
    writePage(template, { recap, share, recapIdentity: { hash }, insights: { state: "ready", data: syntheticInsights(recap, hash) } }, file);
    await page.goto(`${pathToFileURL(file).href}?paused=1&nosound=1&t=999999`);
    const drawer = page.locator("#notes-sheet");
    const inside = () => page.evaluate(() => document.getElementById("notes-sheet")!.contains(document.activeElement));
    const sound = () => page.locator("#mute").innerText();
    await page.click("#notes-btn");
    assert.equal(await page.evaluate(() => document.getElementById("notes-sheet")!.matches(":modal")), true, "the drawer is a modal dialog");
    assert.equal(await inside(), true, "the open drawer takes focus");
    const [box, stage] = [(await drawer.boundingBox())!, (await page.locator("#stage").boundingBox())!];
    assert.ok(box.x >= stage.x && box.y >= stage.y && box.x + box.width <= stage.x + stage.width + 0.5 && box.y + box.height <= stage.y + stage.height + 0.5, "the drawer keeps to the stage");
    const before = { sound: await sound(), position: await page.evaluate(() => window.story?.position()) };
    for (const id of ["#mute", "#hide", "#copy"]) {
      const b = (await page.locator(id).boundingBox())!;
      await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
      assert.equal(await drawer.isVisible(), true, `a click on ${id} leaves the drawer open`);
      assert.equal(await inside(), true, `a click on ${id} leaves focus in the drawer`);
    }
    assert.deepEqual({ sound: await sound(), position: await page.evaluate(() => window.story?.position()) }, before, "nothing behind the drawer answered");
    assert.equal(await page.isChecked("#hide"), false);
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press(i % 2 ? "Shift+Tab" : "Tab");
      assert.equal(await inside(), true, "Tab stays in the drawer");
    }
    await page.locator(".notes-sheet .switch").click();
    assert.equal(await page.isChecked("#hide"), true, "the drawer's own switch hides personal text");
    await page.keyboard.press("Escape");
    assert.equal(await drawer.isVisible(), false);
    assert.equal(await page.evaluate(() => document.activeElement?.id), "notes-btn", "Escape gives focus back to the button");
    await page.close();
  }
}

/** The card's page at its end, with the share actions on screen, and `window.open` answering as `opens` says. */
async function cardPage(opens: "blocked" | "opened") {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  await page.addInitScript((blocked) => {
    (window as any).__opened = [];
    window.open = ((url: string) => ((window as any).__opened.push(String(url)), blocked ? null : ({ opener: window } as unknown as Window))) as typeof window.open;
  }, opens === "blocked");
  writePage(template, { recap, share }, file);
  await page.goto(`${pathToFileURL(file).href}?paused=1&nosound=1&t=999999`);
  await page.locator("#copy").waitFor({ state: "visible" });
  return page;
}

async function blockedComposer() {
  const page = await cardPage("blocked");
  const status = page.locator("#share-status");
  await page.click("#post-x");
  assert.doesNotMatch(await status.innerText(), /The post is written/);
  const draft = status.locator("a");
  const href = await draft.getAttribute("href");
  assert.ok(href?.startsWith("https://x.com/intent/post?text=") && decodeURIComponent(href).includes("npx wywa"), `a link to the post: ${href}`);

  await dropFile(page, "null");
  await page.locator(".error").waitFor({ state: "visible" });
  assert.equal(await draft.getAttribute("href"), href, "a refused drop keeps the current draft");

  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: { write: () => new Promise<void>((resolve) => {
      document.addEventListener("finish-copy", () => resolve(), { once: true });
      document.documentElement.dataset.copyPending = "true";
    }) } });
  });
  await page.click("#copy");
  await page.waitForSelector("html[data-copy-pending]", { state: "attached" });
  const next = readFileSync(new URL("../../fixtures/edge/prompts-only.json", import.meta.url), "utf8");
  await dropFile(page, next);
  await page.waitForFunction(() => window.story?.recap.totals.prompts === 6064);
  for (let i = 0; i < 8; i++) await page.keyboard.press("ArrowRight");
  await page.locator("#copy").waitFor({ state: "visible" });
  assert.equal(await status.textContent(), "", "a new recap clears the draft before the copy finishes");
  await page.click("#post-x");
  const newDraft = await draft.getAttribute("href");
  assert.match(decodeURIComponent(newDraft ?? ""), /6,064 prompts/);
  await page.evaluate(() => document.dispatchEvent(new Event("finish-copy")));
  await page.waitForFunction(() => document.getElementById("share-status")?.textContent?.includes("Copied the previous card."), null, { timeout: 3000 });
  assert.equal(await draft.getAttribute("href"), newDraft, "the copy acknowledgement keeps the new draft");
  await page.close();
}

async function badDropThenGood() {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  writePage(template, { recap, share }, file);
  await page.goto(`${pathToFileURL(file).href}?paused=1&nosound=1`);
  await page.waitForFunction(() => typeof window.story?.renderAt === "function");
  const drop = (payload: string) =>
    page.evaluate((text) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([text], "recap.json", { type: "application/json" }));
      window.dispatchEvent(new DragEvent("drop", { dataTransfer, cancelable: true }));
    }, payload);
  await drop("{ not json");
  await drop("{ still not json");
  await page.locator(".error").first().waitFor({ state: "visible" });
  assert.equal(await page.locator(".error").count(), 1, "a second bad file replaces the first one's error");
  await drop(JSON.stringify({ ...recap, totals: { ...recap.totals, prompts: 275 } }));
  await page.waitForFunction(() => window.story?.recap.totals.prompts === 275);
  assert.equal(await page.locator(".error").count(), 0, "the story that started clears the error");
  await page.close();
}

async function malformedRecap() {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  writePage(template, { recap: { schema: 1 }, share }, file);
  await page.goto(`${pathToFileURL(file).href}?paused=1&nosound=1`);
  const error = page.locator(".error");
  await error.waitFor({ state: "visible" });
  assert.equal(await error.innerText(), "This story could not start: this is not a complete recap: it needs period, totals, rhythm and agentWork.");
  assert.equal(await page.evaluate(() => typeof window.story?.renderAt), "undefined", "nothing of the story was built");
  await page.close();
  // A recap of another schema: whole enough to tell in words, so only the story's refusal keeps the text version away.
  const other = await browser.newPage({ viewport: { width: 540, height: 960 } });
  writePage(template, { recap: { ...recap, schema: 2 }, share }, file);
  await other.goto(`${pathToFileURL(file).href}?paused=1&nosound=1`);
  await other.locator(".error").waitFor({ state: "visible" });
  assert.equal(await other.locator(".error").innerText(), "This story could not start: this is not a complete recap: it needs schema 1.");
  await other.waitForTimeout(800);
  assert.equal(await other.locator("#read-btn").isVisible(), false, "no text version is offered for a recap the story refuses");
  await other.close();
}

async function noClipboard() {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new Error("denied")) } });
    document.execCommand = () => false;
  });
  writePage(template, { recap, share: { ...share, clip: "none" } }, file);
  await page.goto(`${pathToFileURL(file).href}?paused=1&nosound=1&t=999999`);
  await page.locator("#cmd").click();
  const code = page.locator("#share-status code");
  await code.waitFor({ state: "visible" });
  assert.equal(await code.innerText(), "npx wywa");
  assert.equal(await page.evaluate(() => getSelection()?.toString()), "npx wywa", "the command is selected, ready to copy");
  assert.equal(await code.evaluate((el) => getComputedStyle(el).userSelect), "text");
  await page.close();
}

async function commandAppears() {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  writePage(template, { recap, share }, file);
  await page.goto(`${pathToFileURL(file).href}?paused=1&nosound=1`);
  await page.waitForFunction(() => typeof window.story?.renderAt === "function");
  const card: number = await page.evaluate(() => window.story!.scenes.find((s) => s.id === "card")!.startMs);
  const said = (t: number) =>
    page.evaluate((at) => {
      const s = window.story!;
      s.audit.on = true;
      s.audit.draws.length = 0;
      s.renderAt(at);
      s.audit.on = false;
      return (s.audit.draws.find((x: { s: string }) => x.s === "npx wywa")?.a as number | undefined) ?? 0;
    }, t);
  for (const after of [1300, 1700, 1900, 2600]) {
    await page.goto(`${pathToFileURL(file).href}?paused=1&nosound=1&t=${card + after}`);
    await page.waitForFunction(() => typeof window.story?.renderAt === "function");
    const live = await page.locator("#cmd").isVisible();
    const shown = await said(card + after);
    assert.equal(live, shown > 0.02, `${after} ms into the card: the button is ${live ? "live" : "hidden"} and its command drawn at alpha ${shown.toFixed(2)}`);
  }
  await page.close();
}

async function cardsFailed() {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  writePage(template, { recap, share: { ...share, clip: "made", cards: "none" } }, file);
  await page.goto(`${pathToFileURL(file).href}?paused=1&nosound=1&t=999999`);
  await page.locator("#copy").waitFor({ state: "visible" });
  assert.equal(await page.locator("#folder").innerText(), "Your clip is in ~/Downloads/while-you-were-away-2026. The cards weren’t made.");
  assert.equal(await page.locator("#link-note").isVisible(), false, "no link is offered without the cards");
  writePage(template, { recap, share: { ...share, clip: "none", cards: "none" } }, file);
  await page.reload();
  await page.locator("#copy").waitFor({ state: "visible" });
  assert.equal(await page.locator("#folder").innerText(), "The clip and cards weren’t made.");
  await page.close();
}

async function linksOff() {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  writePage(template, { recap, share: { ...share, cards: "made", linksEnabled: false } }, file);
  await page.goto(`${pathToFileURL(file).href}?paused=1&nosound=1&t=999999`);
  await page.locator("#copy").waitFor({ state: "visible" });
  assert.match(await page.locator("#folder").innerText(), /^Your clip and cards are in /);
  assert.equal(await page.locator("#link-note").isVisible(), false);
  await page.close();
}

async function linkInstructions() {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  for (const [interactive, expected] of [
    [false, "For a full share link, run npx wywa --link."],
    [true, "For a full share link, press l in your terminal."],
  ] as const) {
    writePage(template, { recap, share: { ...share, interactive, terminalUntil: Date.now() + 60_000 } }, file);
    await page.goto(`${pathToFileURL(file).href}?paused=1&nosound=1&t=999999`);
    const note = page.locator("#link-note");
    await note.waitFor({ state: "visible" });
    assert.equal(await note.innerText(), expected);
  }
  await page.close();
}

async function terminalQuit() {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  await page.clock.install();
  const slot = { ...share, terminalRun: "synthetic-terminal", terminalUntil: Date.now() + 60_000 };
  writePage(template, { recap, share: { ...slot, interactive: true } }, file);
  await page.goto(`${pathToFileURL(file).href}?paused=1&nosound=1&t=999999`);
  const note = page.locator("#link-note");
  await note.waitFor({ state: "visible" });
  assert.match(await note.innerText(), /press l in your terminal/);
  writePage(template, { recap, share: { ...slot, interactive: false } }, file);
  await page.clock.fastForward(22_000);
  await page.waitForFunction(() => document.getElementById("link-note")?.textContent === "For a full share link, run npx wywa --link.", null, { timeout: 6000 });
  assert.equal(await page.locator("iframe.probe").count(), 0);
  await page.close();
}

async function terminalWhileHidden() {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  await page.clock.install();
  const slot = { ...share, cards: "made", interactive: true, terminalRun: "live-terminal" };
  const renew = async (dir = slot.dir) => {
    const now = await page.evaluate(() => Date.now());
    writePage(template, { recap, share: { ...slot, dir, terminalUntil: now + 60_000 } }, file);
  };
  const setHidden = (hidden: boolean) => page.evaluate((value) => {
    Object.defineProperty(document, "hidden", { value, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
  await renew();
  await page.goto(`${pathToFileURL(file).href}?paused=1&nosound=1&t=999999`);
  const note = page.locator("#link-note");
  await note.waitFor({ state: "visible" });
  assert.match(await note.innerText(), /press l in your terminal/);
  await setHidden(true);
  for (let i = 1; i <= 9; i++) {
    await page.clock.fastForward(10_000);
    if (i % 2 === 0) await renew("~/renewed-while-hidden");
  }
  await setHidden(false);
  await page.waitForFunction(() => document.getElementById("folder")?.textContent?.includes("~/renewed-while-hidden"), null, { timeout: 6000 });
  assert.match(await note.innerText(), /press l in your terminal/);

  await setHidden(true);
  await page.clock.fastForward(90_000);
  await setHidden(false);
  await page.waitForFunction(() => document.getElementById("link-note")?.textContent?.startsWith("If wywa is still open"));
  await renew("~/renewed-after-wake");
  await page.clock.fastForward(22_000);
  await page.waitForFunction(() => document.getElementById("folder")?.textContent?.includes("~/renewed-after-wake"));
  assert.match(await note.innerText(), /press l in your terminal/);
  await page.close();
}

async function terminalExpires() {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  await page.clock.install();
  const url = `${pathToFileURL(file).href}?paused=1&nosound=1&t=999999`;
  const slot = { ...share, terminalRun: "synthetic-terminal", interactive: true };
  const note = page.locator("#link-note");
  const expired = "If wywa is still open in your terminal, press l there for a full share link. Otherwise run npx wywa --link.";
  for (const duration of [60_000, 6 * 60_000]) {
    const now = await page.evaluate(() => Date.now());
    writePage(template, { recap, share: { ...slot, terminalUntil: now + duration } }, file);
    await page.goto(url);
    await note.waitFor({ state: "visible" });
    assert.match(await note.innerText(), /press l in your terminal/);
    if (duration > 5 * 60_000) {
      await page.clock.fastForward(5 * 60_000 + 5000);
      assert.match(await note.innerText(), /press l in your terminal/);
    }
    await page.clock.fastForward(65_000);
    await page.waitForFunction((expected) => document.getElementById("link-note")?.textContent === expected, expired, { timeout: 6000 });
    await page.clock.fastForward(22_000);
    await page.locator("iframe.probe").waitFor({ state: "detached" });
  }
  writePage(template, { recap, share: { ...slot, terminalUntil: Date.now() - 60_000 } }, file);
  await page.reload();
  await note.waitFor({ state: "visible" });
  assert.equal(await note.innerText(), expired);
  await page.close();
}

async function pendingClipExpires() {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  await page.clock.install();
  const slot = { ...share, clip: "pending", interactive: true, terminalRun: "synthetic-terminal" };
  writePage(template, { recap, share: slot }, file);
  await page.goto(`${pathToFileURL(file).href}?paused=1&nosound=1&t=999999`);
  const probe = page.locator('iframe.probe[src*="wywo-probe"]');
  await probe.waitFor({ state: "attached" });
  for (let i = 0; i < 2; i++) {
    await page.clock.fastForward(30_000);
    await page.waitForTimeout(100);
  }
  assert.equal(await probe.count(), 1, "the clip can wait for the key loop's first heartbeat during terminal playback");

  const now = await page.evaluate(() => Date.now());
  writePage(template, { recap, share: { ...slot, terminalUntil: now - 60_000 } }, file);
  await page.reload();
  await probe.waitFor({ state: "attached" });
  await page.clock.fastForward(10_000);
  assert.equal(await probe.count(), 1, "the terminal still has time to renew after waking");
  for (let i = 0; i < 3; i++) {
    await page.clock.fastForward(22_000);
    await page.waitForTimeout(100);
  }
  assert.equal(await page.locator("iframe.probe").count(), 0, "a pending clip must stop polling after its terminal heartbeat expires");
  await page.close();
}

async function notesWithTerminalHint() {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  await page.clock.install();
  const now = await page.evaluate(() => Date.now());
  const hash = "notes-with-terminal-hint";
  const slots = {
    recap, recapIdentity: { hash },
    share: { ...share, cards: "made", interactive: true, terminalRun: "live-terminal", terminalUntil: now + 60_000 },
  };
  writePage(template, { ...slots, insights: { state: "ready", data: syntheticInsights(recap, hash) } }, file);
  await page.goto(`${pathToFileURL(file).href}?paused=1&nosound=1&t=999999`);
  const note = page.locator("#link-note");
  await note.waitFor({ state: "visible" });
  assert.match(await note.innerText(), /press l in your terminal/);
  const notes = page.locator("#notes-btn");
  await notes.waitFor({ state: "visible" });
  await page.locator('iframe.probe[src*="wywo-probe"]').waitFor({ state: "attached" });
  await page.clock.fastForward(1000);
  writePage(template, { ...slots, insights: { state: "none" } }, file);
  await page.clock.fastForward(3000);
  await page.waitForFunction(() => !(document.getElementById("notes-list")?.textContent ?? "").includes("Prompt volume"), null, { timeout: 4000 })
    .catch(() => assert.fail("the terminal hint delayed clearing the notes"));
  assert.equal(await notes.isVisible(), true, "the Detail View stays, in the rules' own words");
  assert.match(await note.innerText(), /press l in your terminal/);
  await page.close();
}

async function refusedDropWhileReading() {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  await page.addInitScript(() => {
    Object.defineProperty(crypto, "subtle", { value: undefined });
    const replies: string[][] = [];
    Object.assign(window, { probeReplies: replies });
    addEventListener("message", ({ data }) => {
      if (data?.wywo === "probe") replies.push(Object.keys(data).sort());
    });
  });
  writePage(template, { reading: { state: "reading", writtenAt: Date.now(), homes: { claude: 1 } } }, file);
  await page.goto(`${pathToFileURL(file).href}?paused=1&nosound=1`);
  await page.waitForFunction(() => window.reading?.state() === "reading");
  await page.evaluate((text) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([text], "recap.json", { type: "application/json" }));
    window.dispatchEvent(new DragEvent("drop", { dataTransfer, cancelable: true }));
  }, JSON.stringify({ schema: 1 }));
  await page.locator(".error").waitFor({ state: "visible" });
  assert.match(await page.locator(".error").innerText(), /it needs period, totals, rhythm and agentWork/);
  writePage(template, { recap, share }, file);
  await page.waitForFunction(() => typeof window.story?.renderAt === "function", null, { timeout: 8000 }).catch(() => assert.fail("the reading screen stopped asking for its story after a refused drop"));
  assert.equal(await page.locator(".error").count(), 0, "the story that arrived clears the refused file's error");
  const replies = await page.evaluate(() => (window as unknown as { probeReplies: string[][] }).probeReplies);
  assert.ok(replies.length > 0);
  for (const keys of replies) assert.deepEqual(keys, ["challenge", "id", "wywo"]);
  await page.close();
}

async function composeCopiesSelectedCard() {
  const context = await browser.newContext({
    viewport: { width: 540, height: 960 }, permissions: ["clipboard-read", "clipboard-write"],
  });
  try {
    await context.route("https://x.com/**", (route) => route.fulfill({
      contentType: "text/html", body: "<script>document.title = window.opener === null ? 'no opener' : 'opener'</script>",
    }));
    const page = await context.newPage();
    writePage(template, { recap, share: { ...share, interactive: true, terminalUntil: Date.now() - 1000, postPort: 18181 } }, file);
    await page.goto(`${pathToFileURL(file).href}?paused=1&nosound=1&t=999999`);
    await page.locator('[data-card-shape="feed"]').click();
    await page.waitForFunction(() => document.querySelector<HTMLImageElement>("#card-preview-img")?.naturalHeight === 1350);
    const [popup] = await Promise.all([context.waitForEvent("page"), page.click("#post-x")]);
    await popup.waitForFunction(() => document.title !== "");
    assert.equal(await popup.title(), "no opener", "the compose page cannot reach the story's page");
    assert.equal(new URL(popup.url()).pathname, "/intent/post");
    assert.match(new URL(popup.url()).searchParams.get("text") ?? "", /npx wywa$/);
    await popup.close();
    await page.bringToFront();
    const status = page.locator("#share-status");
    await page.waitForFunction(() => document.getElementById("share-status")?.textContent?.includes("Card copied."));
    assert.equal(await status.innerText(), "Card copied. Press ⌘V / Ctrl+V in the post to add it.");
    const dimensions = await page.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      const image = await createImageBitmap(await item.getType("image/png"));
      return [image.width, image.height];
    });
    assert.deepEqual(dimensions, [1080, 1350]);
  } finally {
    await context.close();
  }
}

async function composeThroughHandoff() {
  const context = await browser.newContext({ viewport: { width: 568, height: 320 } });
  const composeUrl = "https://compose.invalid/intent/compose?text=synthetic";
  const posts: Array<{ target: string; preview: string | null }> = [];
  const server = await startPostHandoff(pageKeys.postToken, async (target: string, opts?: { preview?: string | null }) => {
    posts.push({ target, preview: opts?.preview ?? null });
    return composeUrl;
  });
  try {
    await context.route("https://bsky.app/**", (route) => route.fulfill({ body: "synthetic compose window" }));
    await context.route("https://x.com/**", (route) => route.fulfill({ body: "synthetic compose window" }));
    const page = await context.newPage();
    writePage(template, {
      recap, share: { ...share, interactive: true, terminalUntil: Date.now() + 60_000, postPort: server.port },
    }, file);
    await page.goto(`${pathToFileURL(file).href}?paused=1&nosound=1&t=999999`);
    await page.locator('[data-card-shape="feed"]').click();
    const button = page.locator("#post-bsky");
    assert.equal(await button.getAttribute("aria-describedby"), null);
    assert.doesNotMatch(await page.locator("#link-note").innerText(), /Opening a post uploads/);
    // First click asks inline before any handoff upload happens.
    await button.click();
    assert.deepEqual(posts, []);
    const status = page.locator("#share-status");
    assert.match(await status.innerText(), /Post with a preview card\? This uploads the wide card and the 3 numbers in your post\./);
    const yesBtn = status.getByRole("button", { name: "Yes, with preview" });
    const [popup] = await Promise.all([
      context.waitForEvent("page"),
      context.waitForEvent("response", {
        predicate: (response) => response.url().startsWith(`http://127.0.0.1:${server.port}/post?`) &&
          response.status() === 302 && response.headers().location === composeUrl,
        timeout: 5000,
      }),
      yesBtn.click(),
    ]);
    assert.deepEqual(posts, [{ target: "bluesky", preview: "1" }]);
    assert.match(await status.innerText(), /^If Bluesky didn't open, press b in the terminal\./);
    const fallback = status.getByRole("button", { name: "Copy card and open post" });
    assert.equal(await fallback.evaluate((button) => {
      const { x, y, width, height } = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }), true, "the recovery button is hittable in the pinned slot");
    await popup.close();
    const [retry] = await Promise.all([context.waitForEvent("page"), fallback.click()]);
    await retry.waitForURL("https://bsky.app/intent/compose?text=*");
    assert.match(new URL(retry.url()).searchParams.get("text") ?? "", /npx wywa$/);
    await retry.close();
    assert.deepEqual(posts, [{ target: "bluesky", preview: "1" }]);

    // Terminal answered n (previewConsent: false): opens post locally without asking or calling handoff.
    const pageDeclined = await context.newPage();
    writePage(template, {
      recap, share: { ...share, interactive: true, terminalUntil: Date.now() + 60_000, postPort: server.port, previewConsent: false },
    }, file);
    await pageDeclined.goto(`${pathToFileURL(file).href}?paused=1&nosound=1&t=999999`);
    const [declinedPopup] = await Promise.all([
      context.waitForEvent("page"),
      pageDeclined.locator("#post-x").click(),
    ]);
    await declinedPopup.waitForURL("https://x.com/intent/post?text=*");
    await declinedPopup.close();
    await pageDeclined.close();
    assert.deepEqual(posts, [{ target: "bluesky", preview: "1" }]);
  } finally {
    server.close();
    await context.close();
  }
}

async function handoffRejectsOtherRequests() {
  const context = await browser.newContext();
  const posts: string[] = [];
  const server = await startPostHandoff(pageKeys.postToken, async (target: string) => {
    posts.push(target);
    return "about:blank";
  });
  try {
    const home = `http://127.0.0.1:${server.port}/test`;
    const url = `http://127.0.0.1:${server.port}/post?token=${pageKeys.postToken}&to=x`;
    await context.route(home, (route) => route.fulfill({
      contentType: "text/html",
      body: `<img id="image"><iframe name="embedded"></iframe><a href="${url}" target="embedded">Open in frame</a>`,
    }));
    const page = await context.newPage();
    await page.goto(home);
    const [image] = await Promise.all([
      page.waitForResponse(url, { timeout: 5000 }),
      page.locator("#image").evaluate((element: HTMLImageElement, src) => { element.src = src; }, url),
    ]);
    assert.equal(image.status(), 403, "image request");
    assert.equal(await page.evaluate(async (src) => (await fetch(src)).status, url), 403, "fetch request");
    const [frame] = await Promise.all([
      page.waitForResponse(url, { timeout: 5000 }),
      page.getByRole("link", { name: "Open in frame" }).click(),
    ]);
    assert.equal(frame.status(), 403, "iframe navigation with a click");
    assert.deepEqual(posts, []);
  } finally {
    server.close();
    await context.close();
  }
}

async function foreignFrameGetsNoProbe() {
  const page = await browser.newPage();
  const foreign = join(dir, "foreign.html");
  const data = syntheticInsights(recap, "foreign-frame");
  data.tagline = { text: "Synthetic personal note", personal: true };
  writePage(template, { recap, share, insights: { state: "ready", data } }, file);
  const storyUrl = pathToFileURL(file).href;
  writeFileSync(foreign, `<!doctype html><body>
    <script>window.replies = []; addEventListener("message", (event) => replies.push(event.data));</script>
    <iframe src="${storyUrl}?wywo-probe=1"></iframe>
    <iframe src="${storyUrl}?wywo-probe=read:1#foreign-challenge"></iframe>`);
  await page.goto(pathToFileURL(foreign).href);
  const frames = page.frames().slice(1);
  assert.equal(frames.length, 2);
  for (const frame of frames) {
    assert.equal(new URL(frame.url()).pathname, new URL(storyUrl).pathname);
    assert.match(await frame.locator("#wywo-insights").textContent() ?? "", /Synthetic personal note/);
  }
  assert.deepEqual(await page.evaluate(() => (window as unknown as { replies: unknown[] }).replies), []);
  await page.close();
}

async function reducedMotionCommand() {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new Error("denied")) } });
    document.execCommand = () => false;
  });
  writePage(template, { recap, share }, file);
  await page.goto(`${pathToFileURL(file).href}?paused=1&nosound=1&rm=1`);
  await page.waitForFunction(() => typeof window.story?.renderAt === "function");
  const card: number = await page.evaluate(() => window.story!.scenes.find((s) => s.id === "card")!.startMs);
  await page.goto(`${pathToFileURL(file).href}?paused=1&nosound=1&rm=1&t=${card + 800}`);
  await page.waitForFunction(() => typeof window.story?.renderAt === "function");
  await page.locator("#cmd").click();
  assert.equal(await page.locator("#share-status code").isVisible(), true, "the command offered to select is on screen as soon as its button is");
  await page.close();
}

async function playScreenAndFullscreen() {
  writePage(template, { recap, share }, file);
  for (const [label, viewport, trigger] of [
    ["16:9 wide", { width: 1440, height: 900 }, "click"],
    ["9:16 portrait", { width: 390, height: 844 }, "Space"],
    ["16:9 Enter", { width: 1280, height: 720 }, "Enter"],
  ] as const) {
    const page = await browser.newPage({ viewport });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(pathToFileURL(file).href);
    await page.waitForFunction(() => typeof window.story?.renderAt === "function");

    const before = await page.evaluate(() => {
      const s = window.story!;
      const fs = document.getElementById("fullscreen") as HTMLButtonElement;
      const mute = document.getElementById("mute") as HTMLButtonElement;
      const play = document.getElementById("play-screen")!;
      const line = document.getElementById("play-line")!;
      const btn = document.getElementById("play-start")!;
      return {
        shape: s.shape,
        pos: s.position(),
        playing: s.playing(),
        unlocked: s.sound().unlocked,
        muted: s.sound().muted,
        muteText: mute.textContent?.trim(),
        mutePressed: mute.getAttribute("aria-pressed"),
        fs: s.fullscreen(),
        fsText: fs.textContent?.trim(),
        fsPressed: fs.getAttribute("aria-pressed"),
        playHidden: play.hidden,
        playText: play.textContent ?? "",
        line: line.textContent ?? "",
        btnLabel: btn.getAttribute("aria-label"),
        hintHidden: document.getElementById("hint")!.hidden,
        playmarkHidden: document.getElementById("playmark")!.hidden,
        fullscreenEl: Boolean(document.fullscreenElement),
      };
    });
    assert.equal(before.playHidden, false, `${label}: Play screen shows on open`);
    assert.match(before.line, /^Your year, in \d+ seconds$/, `${label}: non-spoiling duration line shows`);
    assert.equal(before.btnLabel, "Play story", `${label}: button label does not spoil archetype`);
    assert.equal(before.playText.includes("The Conductor"), false, `${label}: archetype name is not spoiled on Play screen`);
    assert.equal(before.playing, false, `${label}: story stays still on Play screen`);
    assert.equal(before.pos, 0, `${label}: starts at frame 0`);
    assert.equal(before.unlocked, false, `${label}: sound waits for Play`);
    assert.equal(before.muteText, "Sound on", `${label}: Sound shows Sound on on Play screen`);
    assert.equal(before.mutePressed, "true", `${label}: Sound is pressed on Play screen`);
    assert.equal(before.fullscreenEl, false, `${label}: never auto-requests fullscreen`);
    assert.equal(before.fsText, "Fullscreen");
    assert.equal(before.fsPressed, "false");
    assert.equal(before.hintHidden, true);
    assert.equal(before.playmarkHidden, true);

    // Pressing Sound, Hide and Fullscreen on the Play screen leaves it up and still.
    await page.click("#mute");
    const mutedOnPlay = await page.evaluate(() => ({
      playing: window.story!.playing(),
      pos: window.story!.position(),
      unlocked: window.story!.sound().unlocked,
      muted: window.story!.sound().muted,
      muteText: document.getElementById("mute")!.textContent?.trim(),
      mutePressed: document.getElementById("mute")!.getAttribute("aria-pressed"),
      playHidden: document.getElementById("play-screen")!.hidden,
    }));
    assert.equal(mutedOnPlay.playHidden, false, `${label}: clicking Sound leaves Play screen up`);
    assert.equal(mutedOnPlay.playing, false, `${label}: clicking Sound keeps film still`);
    assert.equal(mutedOnPlay.pos, 0);
    assert.equal(mutedOnPlay.unlocked, false, `${label}: clicking Sound on Play screen does not unlock audio`);
    assert.equal(mutedOnPlay.muted, true);
    assert.equal(mutedOnPlay.muteText, "Sound off");
    assert.equal(mutedOnPlay.mutePressed, "false");
    if (trigger !== "Enter") await page.click("#mute");

    await page.click(".chrome .switch");
    assert.equal(await page.isChecked("#hide"), true);
    assert.equal(await page.evaluate(() => !document.getElementById("play-screen")!.hidden && !window.story!.playing()), true, `${label}: Hide leaves Play screen up and still`);
    await page.click(".chrome .switch");

    await page.click("#fullscreen");
    await page.waitForFunction(() => Boolean(document.fullscreenElement), null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => !document.getElementById("play-screen")!.hidden && !window.story!.playing()), true, `${label}: Fullscreen leaves Play screen up and still`);
    await page.click("#fullscreen");
    await page.waitForFunction(() => !document.fullscreenElement, null, { timeout: 5000 });
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

    if (trigger === "click") await page.click("#play-start");
    else await page.keyboard.press(trigger);

    await page.waitForFunction(() => window.story!.playing() && window.story!.position() > 150, null, { timeout: 5000 });
    const after = await page.evaluate(() => {
      const s = window.story!;
      const fs = document.getElementById("fullscreen") as HTMLButtonElement;
      const mute = document.getElementById("mute") as HTMLButtonElement;
      return {
        playing: s.playing(),
        pos: s.position(),
        unlocked: s.sound().unlocked,
        muted: s.sound().muted,
        muteText: mute.textContent?.trim(),
        fs: s.fullscreen(),
        fsText: fs.textContent?.trim(),
        fsPressed: fs.getAttribute("aria-pressed"),
        fullscreenEl: Boolean(document.fullscreenElement),
        activeId: document.activeElement?.id ?? "",
      };
    });
    assert.equal(after.playing, true, `${label}: Play starts playback`);
    assert.equal(after.unlocked, true, `${label}: Play unlocks sound`);
    if (trigger === "Enter") {
      assert.equal(after.muted, true, `${label}: Play honors muted choice made on Play screen`);
      assert.equal(after.muteText, "Sound off");
    } else {
      assert.equal(after.muted, false);
    }
    if (trigger !== "click") {
      assert.equal(after.activeId, "playmark", `${label}: keyboard Play moves focus to playmark`);
    }
    assert.equal(after.fullscreenEl, true, `${label}: Play enters fullscreen`);
    assert.equal(after.fs.active, true);
    assert.equal(after.fsText, "Exit fullscreen");
    assert.equal(after.fsPressed, "true");

    await page.keyboard.press("f");
    await page.waitForFunction(() => !document.fullscreenElement, null, { timeout: 5000 });
    const afterExit = await page.evaluate(() => ({
      playing: window.story!.playing(),
      pos: window.story!.position(),
      fsText: document.getElementById("fullscreen")!.textContent?.trim(),
      fsPressed: document.getElementById("fullscreen")!.getAttribute("aria-pressed"),
    }));
    assert.equal(afterExit.playing, true, `${label}: leaving fullscreen with F pauses nothing`);
    assert.equal(afterExit.fsText, "Fullscreen");
    assert.equal(afterExit.fsPressed, "false");

    await page.keyboard.press("f");
    await page.waitForFunction(() => Boolean(document.fullscreenElement), null, { timeout: 5000 });
    await page.evaluate(() => document.exitFullscreen());
    await page.waitForFunction(() => !document.fullscreenElement, null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => window.story!.playing()), true, `${label}: exiting fullscreen pauses nothing`);
    assert.equal(errors.length, 0, errors.join(" | "));
    await page.close();
  }
}

async function doubleClickDropAndResizeOnPlay() {
  writePage(template, { recap, share }, file);
  // Double-clicking Play must not fall through and pause at 0 s in either shape.
  for (const [label, viewport] of [["wide", { width: 1440, height: 900 }], ["portrait", { width: 390, height: 844 }]] as const) {
    const page = await browser.newPage({ viewport });
    await page.goto(`${pathToFileURL(file).href}?nosound=1`);
    await page.waitForFunction(() => typeof window.story?.renderAt === "function");
    await page.dblclick("#play-start");
    await page.waitForTimeout(550);
    const s = await page.evaluate(() => ({ playing: window.story!.playing(), pos: window.story!.position() }));
    assert.equal(s.playing, true, `${label}: double-clicking Play leaves the film playing`);
    assert.ok(s.pos > 150, `${label}: film advances after double-click (${s.pos} ms)`);
    await page.close();
  }

  // Resizing across square while on the Play screen keeps the Play screen up and still.
  {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    await page.goto(`${pathToFileURL(file).href}?nosound=1`);
    await page.waitForFunction(() => window.story?.shape === "wide");
    await page.setViewportSize({ width: 500, height: 900 });
    await page.waitForFunction(() => window.story?.shape === "portrait", null, { timeout: 5000 });
    const mid = await page.evaluate(() => ({
      shape: window.story!.shape,
      playing: window.story!.playing(),
      pos: window.story!.position(),
      playHidden: document.getElementById("play-screen")!.hidden,
    }));
    assert.deepEqual(mid, { shape: "portrait", playing: false, pos: 0, playHidden: false });
    await page.click("#play-start");
    await page.waitForFunction(() => window.story!.playing() && window.story!.position() > 100, null, { timeout: 5000 });
    await page.close();
  }

  // Dropping a recap on the Play screen keeps the Play screen up for the new recap until Play is pressed.
  {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    await page.goto(pathToFileURL(file).href);
    await page.waitForFunction(() => typeof window.story?.renderAt === "function");
    await dropFile(page, JSON.stringify(dropped));
    await page.waitForFunction(() => window.story?.recap.totals.prompts === 275);
    const afterDrop = await page.evaluate(() => ({
      playing: window.story!.playing(),
      pos: window.story!.position(),
      unlocked: window.story!.sound().unlocked,
      playHidden: document.getElementById("play-screen")!.hidden,
    }));
    assert.deepEqual(afterDrop, { playing: false, pos: 0, unlocked: false, playHidden: false });
    await page.click("#play-start");
    await page.waitForFunction(() => window.story!.playing() && window.story!.sound().unlocked && window.story!.position() > 100, null, { timeout: 5000 });
    await page.close();
  }
}

async function fullscreenFallbacks() {
  writePage(template, { recap, share }, file);
  for (const mode of ["missing", "disallowed", "transient-refusal"] as const) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    if (mode === "missing") {
      await page.addInitScript(() => {
        Object.defineProperty(HTMLElement.prototype, "requestFullscreen", { value: undefined, configurable: true });
        Object.defineProperty(HTMLElement.prototype, "webkitRequestFullscreen", { value: undefined, configurable: true });
        Object.defineProperty(document, "fullscreenEnabled", { value: false, configurable: true });
      });
    } else if (mode === "disallowed") {
      await page.addInitScript(() => {
        Object.defineProperty(document, "fullscreenEnabled", { value: false, configurable: true });
      });
    } else {
      await page.addInitScript(() => {
        const orig = HTMLElement.prototype.requestFullscreen;
        let refused = false;
        HTMLElement.prototype.requestFullscreen = function (this: HTMLElement) {
          if (!refused) {
            refused = true;
            return Promise.reject(new Error("transient refusal"));
          }
          return orig.call(this);
        };
      });
    }
    await page.goto(pathToFileURL(file).href);
    await page.waitForFunction(() => typeof window.story?.renderAt === "function");
    if (mode !== "transient-refusal") {
      assert.equal(await page.locator("#fullscreen").isHidden(), true, `${mode}: hides the toggle on load`);
    }
    await page.click("#play-start");
    await page.waitForFunction(() => window.story!.playing() && window.story!.position() > 150, null, { timeout: 5000 });
    const state = await page.evaluate(() => {
      const s = window.story!;
      const fs = document.getElementById("fullscreen") as HTMLButtonElement;
      return {
        playing: s.playing(),
        unlocked: s.sound().unlocked,
        fs: s.fullscreen(),
        hidden: fs.hidden,
        disabled: fs.disabled,
        label: fs.textContent?.trim(),
        pressed: fs.getAttribute("aria-pressed"),
      };
    });
    assert.equal(state.playing, true, `${mode}: film still starts`);
    assert.equal(state.unlocked, true, `${mode}: sound still unlocks`);
    if (mode === "transient-refusal") {
      assert.equal(state.hidden, false, "transient refusal keeps the toggle visible");
      assert.equal(state.label, "Fullscreen");
      assert.equal(state.pressed, "false");
      await page.click("#fullscreen");
      await page.waitForFunction(() => Boolean(document.fullscreenElement), null, { timeout: 5000 });
    } else {
      assert.equal(state.fs.supported, false, `${mode}: reports fullscreen unavailable`);
      assert.equal(state.hidden, true, `${mode}: toggle hides itself`);
      assert.equal(state.disabled, true, `${mode}: toggle disables itself`);
    }
    assert.equal(errors.length, 0, `${mode}: no page error`);
    await page.close();
  }
}

async function ultrawideTapZones() {
  writePage(template, { recap, share }, file);
  const page = await browser.newPage({ viewport: { width: 2560, height: 1080 } });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${pathToFileURL(file).href}?t=16000&nosound=1`);
  await page.waitForFunction(() => typeof window.story?.renderAt === "function");
  const info = await page.evaluate(() => {
    const s = window.story!;
    const r = document.getElementById("frame")!.getBoundingClientRect();
    return {
      frame: { x: Math.round(r.left), w: Math.round(r.width) },
      scenes: s.scenes.map((sc) => ({ id: sc.id, start: sc.startMs })),
    };
  });
  assert.deepEqual(info.frame, { x: 320, w: 1920 });
  const target = info.scenes[2];
  await page.goto(`${pathToFileURL(file).href}?t=${target.start + 1500}&nosound=1`);
  await page.waitForFunction(() => typeof window.story?.renderAt === "function");
  const read = () => page.evaluate(() => ({ playing: window.story!.playing(), pos: Math.round(window.story!.position()) }));
  const tap = async (x: number) => {
    await page.mouse.click(x, 540);
    await page.waitForTimeout(80);
    return read();
  };
  // x=900 is past 1/3 of 2560 (853) but inside the 1920px frame's left third (320..960): restarts scene 2, does not pause.
  const leftFrame = await tap(900);
  assert.equal(leftFrame.playing, true, "21:9 frame left third keeps playing");
  assert.ok(leftFrame.pos >= target.start && leftFrame.pos < target.start + 600, `21:9 frame left third restarts scene (${leftFrame.pos} vs ${target.start})`);

  // Left outer band (x=120) goes back to scene 1.
  const leftBand = await tap(120);
  assert.equal(leftBand.playing, true, "21:9 left band keeps playing");
  assert.ok(leftBand.pos >= info.scenes[1].start && leftBand.pos < target.start, `21:9 left band goes back (${leftBand.pos})`);

  // Middle third (x=1280) pauses and resumes.
  const paused = await tap(1280);
  assert.equal(paused.playing, false, "21:9 middle pauses");
  const resumed = await tap(1280);
  assert.equal(resumed.playing, true, "21:9 middle resumes");

  // x=1660 is before 2/3 of 2560 (1707) but inside the frame's right third (1600..2240): skips forward to scene 2.
  const rightFrame = await tap(1660);
  assert.equal(rightFrame.playing, true, "21:9 frame right third keeps playing");
  assert.ok(rightFrame.pos >= target.start && rightFrame.pos < info.scenes[3].start, `21:9 frame right third advances (${rightFrame.pos})`);

  // Right outer band (x=2440) skips forward to scene 3.
  const rightBand = await tap(2440);
  assert.equal(rightBand.playing, true, "21:9 right band keeps playing");
  assert.ok(rightBand.pos >= info.scenes[3].start, `21:9 right band advances (${rightBand.pos} vs ${info.scenes[3].start})`);
  assert.equal(errors.length, 0, errors.join(" | "));
  await page.close();
}

async function mobileClosedEndLayout() {
  const hash = "synthetic-mobile-closed";
  writePage(
    template,
    {
      recap,
      share: {
        ...share, interactive: true, terminalUntil: Date.now() + 60_000,
        postPort: 18181,
      },
      recapIdentity: { hash },
      insights: { state: "ready", data: syntheticInsights(recap, hash) },
    },
    file,
  );
  const viewports: { width: number; height: number; portrait: boolean; safeBottom?: number; safeSide?: number }[] = [
    { width: 320, height: 568, portrait: true },
    { width: 360, height: 640, portrait: true },
    { width: 360, height: 720, portrait: true },
    { width: 390, height: 568, portrait: true },
    { width: 390, height: 600, portrait: true },
    { width: 390, height: 667, portrait: true },
    { width: 390, height: 701, portrait: true },
    { width: 393, height: 727, portrait: true },
    { width: 390, height: 844, portrait: true },
    { width: 568, height: 320, portrait: false },
    { width: 667, height: 375, portrait: false },
    { width: 844, height: 390, portrait: false },
    { width: 844, height: 280, portrait: false, safeBottom: 34 },
    { width: 844, height: 280, portrait: false, safeBottom: 34, safeSide: 47 },
    { width: 844, height: 300, portrait: false, safeBottom: 21, safeSide: 47 },
    { width: 580, height: 521, portrait: false },
    { width: 1024, height: 521, portrait: false },
    { width: 1280, height: 560, portrait: false },
    { width: 1440, height: 600, portrait: false },
  ];
  for (const { width, height, portrait, safeBottom = 0, safeSide = 0 } of viewports) {
    const insets = safeBottom || safeSide ? ` (bottom ${safeBottom}px, each side ${safeSide}px)` : "";
    const tag = `${width}x${height}${insets}`;
    const page = await browser.newPage({ viewport: { width, height } });
    if (safeBottom > 0 || safeSide > 0) {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: safeBottom, left: safeSide, right: safeSide } });
    }
    // Force image clipboard denial AND blocked popup return value to exercise both recovery flows.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: { write: () => Promise.reject(new Error("denied")), writeText: () => Promise.reject(new Error("denied")) },
      });
      window.open = () => null;
    });
    await page.goto(`${pathToFileURL(file).href}?paused=1&nosound=1&t=999999`);
    await page.locator("#link-note").waitFor({ state: "visible" });
    await page.locator("#notes-btn").waitFor({ state: "visible" });
    const safeH = height - safeBottom;
    const measure = () =>
      page.evaluate(([vw, vh]) => {
        const probe = (sel: string) => {
          const el = document.querySelector<HTMLElement>(sel);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          const inBounds = r.top >= -0.5 && r.bottom <= vh + 0.5 && r.left >= -0.5 && r.right <= vw + 0.5 && r.width > 0 && r.height > 0;
          const hit = inBounds ? document.elementFromPoint(cx, cy) : null;
          return { sel, top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height, inBounds, hittable: !!hit && (hit === el || el.contains(hit)) };
        };
        const box = (id: string) => {
          const r = document.getElementById(id)!.getBoundingClientRect();
          return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height };
        };
        const statusEl = document.getElementById("share-status")!;
        const sr = statusEl.getBoundingClientRect();
        const notesDisplay = getComputedStyle(document.getElementById("share-notes")!).display;
        return {
          open: (document.getElementById("card-preview") as HTMLDialogElement).open,
          status: statusEl.textContent ?? "",
          statusRect: { top: sr.top, bottom: sr.bottom, left: sr.left, right: sr.right, height: sr.height, scrollH: statusEl.scrollHeight },
          statusLink: probe("#share-status a"),
          notesDisplay,
          cmd: box("cmd"),
          share: box("share"),
          replayBox: box("replay"),
          controls: [
            '#card-shape [data-card-shape="wide"]',
            '#card-shape [data-card-shape="feed"]',
            '#card-shape [data-card-shape="story"]',
            "#copy",
            "#post-x",
            "#post-bsky",
            "#replay",
          ].map((sel) => probe(sel)!),
          close: probe("#card-preview-close")!,
        };
      }, [width, safeH] as const);

    const assertAllHittable = (m: Awaited<ReturnType<typeof measure>>, phase: string, expectStatus = false, expectLink = false) => {
      assert.notEqual(m.notesDisplay, "none", `${tag} (${phase}): passive share notes must remain reachable (not display:none)`);
      for (const c of m.controls) {
        assert.ok(c.inBounds && c.width >= 20 && c.height >= 20 && c.hittable, `${tag} (${phase}): ${c.sel} not fully hittable (${JSON.stringify(c)})`);
      }
      if (expectStatus) {
        assert.ok(
          m.statusRect.height > 8 &&
            m.statusRect.top >= m.share.top - 0.5 &&
            m.statusRect.bottom <= m.share.bottom + 0.5 &&
            m.statusRect.bottom <= safeH + 0.5 &&
            m.statusRect.height + 1.5 >= m.statusRect.scrollH,
          `${tag} (${phase}): status clipped (status=${JSON.stringify(m.statusRect)}, share=${JSON.stringify(m.share)}, safeH=${safeH})`,
        );
      }
      if (expectLink) {
        assert.ok(m.statusLink && m.statusLink.inBounds && m.statusLink.hittable, `${tag} (${phase}): Open the post link not visible & hittable without scrolling (${JSON.stringify(m.statusLink)})`);
      }
      if (!m.open && portrait) {
        assert.ok(m.cmd.bottom <= m.share.top + 1.5, `${tag} (${phase}): cmd bottom ${m.cmd.bottom} overlaps share top ${m.share.top}`);
        assert.ok(m.share.bottom <= m.replayBox.top + 0.5, `${tag} (${phase}): share bottom ${m.share.bottom} overlaps replay top ${m.replayBox.top}`);
      }
      if (!m.open && !portrait) {
        const overlapsCmd = (b: { top: number; bottom: number; left: number; right: number }) =>
          Math.min(b.right, m.cmd.right) - Math.max(b.left, m.cmd.left) > 1 && Math.min(b.bottom, m.cmd.bottom) - Math.max(b.top, m.cmd.top) > 1;
        assert.equal(overlapsCmd(m.share), false, `${tag} (${phase}): share overlaps cmd`);
        assert.equal(overlapsCmd(m.replayBox), false, `${tag} (${phase}): replay overlaps cmd`);
      }
    };

    const rest = await measure();
    assert.equal(rest.open, false, `${tag}: preview closed at rest`);
    assertAllHittable(rest, "closed-rest");

    // On full-height landscape viewports (>= 320 px), prove zero dial-rim occlusion: compare bright pixels on the settled dial rim with controls visible vs hidden.
    if (!portrait && height >= 320) {
      const shotWith = await page.screenshot();
      await page.evaluate(() => {
        document.getElementById("end-controls")!.style.visibility = "hidden";
      });
      const shotClear = await page.screenshot();
      await page.evaluate(() => {
        document.getElementById("end-controls")!.style.visibility = "";
      });
      const dims = await page.evaluate(
        async ([aB64, bB64]) => {
          const load = async (b64: string) => {
            const img = new Image();
            img.src = `data:image/png;base64,${b64}`;
            await img.decode();
            const c = document.createElement("canvas");
            c.width = img.naturalWidth;
            c.height = img.naturalHeight;
            const ctx = c.getContext("2d")!;
            ctx.drawImage(img, 0, 0);
            return { w: c.width, h: c.height, d: ctx.getImageData(0, 0, c.width, c.height).data };
          };
          const [wImg, cImg] = await Promise.all([load(aB64), load(bB64)]);
          const fr = document.getElementById("frame")!.getBoundingClientRect();
          const sx = wImg.w / window.innerWidth;
          const sy = wImg.h / window.innerHeight;
          // Wide card dial: cx=1380/1920, cy=440/1080, R_DIAL=362/1080 of frame height.
          const cx = (fr.left + fr.width * (1380 / 1920)) * sx;
          const cy = (fr.top + fr.height * (440 / 1080)) * sy;
          const r = fr.height * (362 / 1080) * sy;
          let bright = 0;
          let dimmed = 0;
          // Sample lower arc of the dial rim (bottom 120 degrees, ±4 px radial band).
          for (let deg = 30; deg <= 150; deg += 1) {
            const th = (deg * Math.PI) / 180;
            for (let dr = -3; dr <= 3; dr++) {
              const px = Math.round(cx + (r + dr) * Math.cos(th));
              const py = Math.round(cy + (r + dr) * Math.sin(th));
              if (px < 0 || py < 0 || px >= cImg.w || py >= cImg.h) continue;
              const k = (py * cImg.w + px) * 4;
              const lumC = 0.2126 * cImg.d[k] + 0.7152 * cImg.d[k + 1] + 0.0722 * cImg.d[k + 2];
              if (lumC >= 35) {
                bright++;
                const lumW = 0.2126 * wImg.d[k] + 0.7152 * wImg.d[k + 1] + 0.0722 * wImg.d[k + 2];
                if (lumW < lumC * 0.5) dimmed++;
              }
            }
          }
          return { bright, dimmed };
        },
        [shotWith.toString("base64"), shotClear.toString("base64")] as const,
      );
      // The rim is drawn as sparse points, so how many of its pixels clear the cutoff moves with the frame's size and
      // where it falls between pixels: from 11 where a landscape phone's frame starts below the top row, to 50 on a
      // desktop. Ten is enough to show the sample found the rim; none of them may be dimmed.
      assert.ok(dims.bright >= 10 && dims.dimmed === 0, `${tag}: dial rim obscured (${dims.dimmed} of ${dims.bright} bright rim pixels dimmed)`);
    }

    // Trigger denied-copy status while closed and verify full status + every control stay visible & hittable without scrolling.
    await page.click("#copy");
    await page.waitForFunction(() => (document.getElementById("share-status")?.textContent ?? "").includes("saved instead"), null, { timeout: 5000 });
    const withCopyStatus = await measure();
    assert.equal(withCopyStatus.open, false, `${tag}: preview still closed after copy fallback`);
    assertAllHittable(withCopyStatus, "closed-copy-fallback", true, false);

    // Trigger blocked-popup fallback on Post on Bluesky while closed (first click asks consent inline once) and verify "Open the post" link is visible & hittable without scrolling.
    await page.click("#post-bsky");
    await page.locator("#share-status").getByRole("button", { name: "Yes, with preview" }).click();
    await page.waitForFunction(() => !!document.querySelector("#share-status a"), null, { timeout: 5000 });
    const withPopupStatus = await measure();
    assert.equal(withPopupStatus.open, false, `${tag}: preview still closed after blocked popup`);
    assertAllHittable(withPopupStatus, "closed-blocked-popup", true, true);

    // Open preview (Story on portrait, Feed on landscape) and exercise BOTH denied copy AND blocked popup while open.
    await page.click(`#card-shape [data-card-shape="${portrait ? "story" : "feed"}"]`);
    await page.waitForFunction(() => (document.getElementById("card-preview") as HTMLDialogElement).open, null, { timeout: 5000 });
    await page.click("#copy");
    await page.waitForFunction(() => (document.getElementById("share-status")?.textContent ?? "").includes("saved instead"), null, { timeout: 5000 });
    const openedCopy = await measure();
    assert.equal(openedCopy.open, true, `${tag}: preview open after copy fallback`);
    assert.ok(openedCopy.close.inBounds && openedCopy.close.hittable, `${tag} (open-copy): Close button not fully hittable (${JSON.stringify(openedCopy.close)})`);
    assertAllHittable(openedCopy, "open-copy-fallback", true, false);

    await page.click("#post-bsky");
    await page.waitForFunction(() => !!document.querySelector("#share-status a"), null, { timeout: 5000 });
    const opened = await measure();
    assert.equal(opened.open, true, `${tag}: preview open after blocked popup`);
    assert.ok(opened.close.inBounds && opened.close.hittable, `${tag} (open-popup): Close button not fully hittable (${JSON.stringify(opened.close)})`);
    assertAllHittable(opened, "open-blocked-popup", true, true);

    await page.click("#card-preview-close");
    const after = await measure();
    assert.equal(after.open, false, `${tag}: Close button dismissed preview`);
    assertAllHittable(after, "after-close", true, true);
    await page.close();
  }
}

async function cardPreviewEdgeCases() {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  writePage(template, { recap, share }, file);
  await page.goto(`${pathToFileURL(file).href}?paused=1&nosound=1&t=999999`);
  await page.locator("#copy").waitFor({ state: "visible" });

  // 1. Closing and reopening in one task must keep #end-controls inside the open modal after the queued close event runs.
  const sameTask = await page.evaluate(async () => {
    const storyBtn = document.querySelector<HTMLButtonElement>('#card-shape [data-card-shape="story"]')!;
    const closeBtn = document.getElementById("card-preview-close") as HTMLButtonElement;
    storyBtn.click();
    closeBtn.click();
    storyBtn.click();
    await new Promise((r) => setTimeout(r, 50));
    const dlg = document.getElementById("card-preview") as HTMLDialogElement;
    const controls = document.getElementById("card-preview-controls")!;
    const end = document.getElementById("end-controls")!;
    return { open: dlg.open, inside: controls.contains(end) };
  });
  assert.deepEqual(sameTask, { open: true, inside: true }, "queued close event must not detach controls from a reopened preview");

  // 2. Preview failure on shape switch clears old image src/alt and hides the broken image.
  await page.waitForFunction(() => (document.getElementById("card-preview-img") as HTMLImageElement).dataset.previewShape === "story", null, { timeout: 10_000 });
  const failed = await page.evaluate(async () => {
    const s = window.story! as any;
    const orig = s.card.bind(s);
    s.card = (sh: string) => (sh === "feed" ? Promise.reject(new Error("boom")) : orig(sh));
    document.querySelector<HTMLButtonElement>('#card-shape [data-card-shape="feed"]')!.click();
    await new Promise((r) => setTimeout(r, 60));
    const img = document.getElementById("card-preview-img") as HTMLImageElement;
    return {
      hasSrc: img.hasAttribute("src"),
      alt: img.alt,
      hidden: img.hidden,
      shape: img.dataset.previewShape ?? "",
      status: document.getElementById("share-status")?.textContent ?? "",
    };
  });
  assert.deepEqual(
    failed,
    { hasSrc: false, alt: "", hidden: true, shape: "", status: "The card preview could not be drawn." },
    "failed preview clears previous shape image and alt",
  );
  await page.click("#card-preview-close");

  // 3. Dropping a recap with 2026-99-99 coverage date, poisoned evidence, poisoned year generations/dates, and invalid run timestamps never throws or leaks.
  const poisoned = {
    ...recap,
    coverage: { ...recap.coverage, partial: true, agentWorkFrom: "2026-99-99" },
    agentWork: {
      ...recap.agentWork,
      longestRun: { ...recap.agentWork.longestRun, startedAt: "2026-10-08T15:15:99+99:99", endedAt: undefined },
    },
    archetype: { ...recap.archetype, evidence: [{ label: "Secret", value: "CEDAR HARBOR" }] },
    timeline: {
      months: [
        { month: "2026-05", all: { agentMinutes: 6000, presentMinutes: 4000, longestRunMinutes: 120, longestRunStartedAt: null, maxParallel: 4, activeDays: 18 }, sources: {} },
        { month: "2026-06", all: { agentMinutes: 8000, presentMinutes: 4000, longestRunMinutes: 180, longestRunStartedAt: null, maxParallel: 6, activeDays: 18 }, sources: {} },
        { month: "2026-07", all: { agentMinutes: 10000, presentMinutes: 4000, longestRunMinutes: 240, longestRunStartedAt: null, maxParallel: 8, activeDays: 18 }, sources: {} },
      ],
      generations: [
        { family: "claude", version: "5", label: "POISONED MODEL LABEL", firstUsed: "2026-06-10", sessions: 80 },
        { family: "claude", version: "5.2", label: "Claude 5.2", firstUsed: "2026-05-32", sessions: 90 },
      ],
    },
  };
  await dropFile(page, JSON.stringify(poisoned));
  await page.waitForFunction(() => window.story?.recap.coverage.agentWorkFrom === "2026-99-99", null, { timeout: 5000 });
  const auditLines = await page.evaluate(() => {
    const s = window.story! as any;
    const out: string[] = [];
    for (const id of ["out", "year", "trust", "constellation", "card"]) {
      const sc = s.scenes.find((x: any) => x.id === id);
      if (!sc) continue;
      s.audit.on = true;
      s.audit.draws.length = 0;
      s.renderAt(sc.endMs - 100);
      s.audit.on = false;
      out.push(...s.audit.draws.map((d: any) => d.s as string));
    }
    return out;
  });
  assert.equal(errors.length, 0, `no pageerror on poisoned drop: ${errors.join("; ")}`);
  assert.equal(auditLines.some((s) => /cedar|harbor|poisoned|1 Jan|15:15|00:00/i.test(s)), false, `poisoned drop leaked: ${auditLines.join(" | ")}`);
  await page.close();
}

try {
  for (const [name, check] of [
    ["on portrait (360×640..390×844) and landscape (568×320..844×390) with notes and copy fallback, every control stays hittable open and closed", mobileClosedEndLayout],
    ["card preview guards queued close events, clears failed previews and rejects invalid drop dates/evidence", cardPreviewEdgeCases],
    ["Play screen opens at 16:9 and 9:16, starts film/sound/fullscreen, and F toggles without pausing", playScreenAndFullscreen],
    ["double-clicking Play, resizing on the Play screen, and dropping a recap on the Play screen stay clean", doubleClickDropAndResizeOnPlay],
    ["missing/disallowed fullscreen hides the toggle while transient refusal keeps it retryable", fullscreenFallbacks],
    ["in 21:9, tap thirds measure the centered frame and outer bands skip back and forward", ultrawideTapZones],
    ["with reduced motion, the share actions and the command to select show as soon as the command does", reducedMotionCommand],
    ["an expired handoff copies the selected feed PNG, opens X and drops the opener", composeCopiesSelectedCard],
    ["a live handoff opens a loopback navigation and offers clipboard fallback", composeThroughHandoff],
    ["the handoff refuses image, fetch and iframe requests with the right token", handoffRejectsOtherRequests],
    ["a foreign framing page receives no story probe reply", foreignFrameGetsNoProbe],
    ["a refused drop while reading leaves the reading and its poll alone, and its error goes when the story arrives", refusedDropWhileReading],
    ["cards the command could not write are never said to be in the folder, and no link is offered", cardsFailed],
    ["when links are off, a made clip and cards do not advertise a link", linksOff],
    ["the link hint offers the key only when the command has a terminal key loop", linkInstructions],
    ["an open card switches to the link command when the terminal quits", terminalQuit],
    ["the hint stays available after 90 seconds in a live terminal", terminalWhileHidden],
    ["a fresh terminal keeps its hint past five minutes and an expired heartbeat stops polling", terminalExpires],
    ["a pending clip stops polling after its terminal heartbeat expires", pendingClipExpires],
    ["clearing notes takes effect promptly while the terminal hint is visible", notesWithTerminalHint],
    ["where the browser copies nothing, the command is offered as selected text", noClipboard],
    ["the command's button is live only once its command is drawn", commandAppears],
    ["a recap missing its sections says what it lacks and plays nothing", malformedRecap],
    ["a bad recap dropped on the page leaves no error once a good one plays", badDropThenGood],
    ["a replacement recap clears the old draft and labels a clipboard write that finishes late", blockedComposer],
    ["the rerun reading page opens the new story after it is ready", rerunReading],
    ["a removed reading page stops polling when the story was never replaced", stoppedRerunReading],
    ["a dropped recap keeps its share actions without the previous files and link tip", droppedRecap],
    ["a drop during the initial load supersedes that story and its status poll", dropDuringLoad],
    ["notes polling backs off and pauses when hidden, then takes the agent's words out of the Detail View", notesOff],
    ["turning notes off redraws the paused canvas", pausedNotesOff],
    ["turning notes off updates the open text version without WebGL", fallbackNotesOff],
    ["a failed reshape leaves a newer dropped story in place", dropDuringFailedReshape],
    ["the notes drawer is a modal: nothing behind it answers, and Escape gives focus back", notesModal],
  ] as const) {
    try {
      await check();
      console.log(`PASS ${name}`);
    } catch (error) {
      console.error(`FAIL ${name}`, error);
      process.exitCode = 1;
      for (const context of browser.contexts()) await context.close();
    }
  }
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
