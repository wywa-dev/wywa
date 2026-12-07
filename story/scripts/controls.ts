import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { writePage } from "../../cli/lib/page.js";
import { sampleRecap } from "../../fixtures/gen";
import { HINT_FADE_MS, HINT_REDUCED_FADE_MS } from "../src/column";
import { launch, DIST } from "./browser";
import { syntheticInsights } from "./insights-fixture";

/**
 * Taps (left third back, middle third pause and resume, right third forward), hold, keys, the pause mark, the one-time
 * hint, the Sound button's honesty, mute, hide, replay and the share actions, in a headed browser.
 */
const HINT = "Tap the middle to pause · sides to skip · Space on a keyboard";
const scratch = mkdtempSync(join(tmpdir(), "wywo-controls-"));
const sharePage = join(scratch, "story.html");
writePage(
  readFileSync(DIST, "utf8"),
  { recap: sampleRecap(), share: { dir: "~/Downloads/while-you-were-away-2026", clip: "made", cards: "made", linksEnabled: true } },
  sharePage,
);
const browser = await launch(!process.argv.includes("--headless"));
const results: [string, boolean, string][] = [];
const check = (name: string, ok: boolean, detail: string) => results.push([name, ok, detail]);
try {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });
  const page = await ctx.newPage();
  const net: string[] = [];
  page.on("request", (r) => !/^(file|data|blob):/.test(r.url()) && net.push(r.url()));
  await ctx.addInitScript(() => {
    (window as any).__opened = [];
    window.open = ((url: string) => {
      (window as any).__opened.push(String(url));
      return null;
    }) as typeof window.open;
  });
  const state = (p = page) =>
    p.evaluate(() => ({
      pos: Math.round((window as any).story.position()),
      playing: (window as any).story.playing(),
      scenes: (window as any).story.scenes.map((s: any) => s.startMs),
      sound: (window as any).story.sound(),
      fullscreen: (window as any).story.fullscreen(),
      mark: document.getElementById("playmark")?.dataset.state ?? "none",
      label: document.getElementById("mute")?.textContent?.trim() ?? "",
      fsLabel: document.getElementById("fullscreen")?.textContent?.trim() ?? "",
      fsPressed: document.getElementById("fullscreen")?.getAttribute("aria-pressed") ?? "",
    }));

  const fresh = await ctx.newPage();
  await fresh.goto(`file://${DIST}`);
  await fresh.waitForFunction(() => !!(window as any).story);
  const f0 = await state(fresh);
  check("opens on the Play screen at frame 0 without auto-fullscreen", (await fresh.locator("#play-screen").isVisible()) && !f0.playing && f0.pos === 0 && !f0.fullscreen.active, `${f0.pos} ms, playing ${f0.playing}`);
  check("the Sound button shows Sound on while pressed on the Play screen before audio unlocks", !f0.sound.unlocked && f0.label === "Sound on" && (await fresh.locator("#mute").getAttribute("aria-pressed")) === "true", `${f0.label}, ${JSON.stringify(f0.sound)}`);
  await fresh.waitForFunction(() => ["ready", "failed"].includes((window as any).story.sound().state), null, { timeout: 20000 }).catch(() => undefined);
  await fresh.click("#play-start");
  await fresh.waitForTimeout(200);
  const f1 = await state(fresh);
  const hint0 = await fresh.locator("#hint").textContent();
  check("Play starts the film, unlocks sound and requests fullscreen", f1.playing && f1.pos > 0 && f1.sound.unlocked && !f1.sound.muted && f1.label === "Sound on" && f1.fullscreen.active && f1.fsLabel === "Exit fullscreen" && f1.fsPressed === "true", `${f1.pos} ms, ${f1.label}, ${f1.fsLabel}`);
  check("the one-time hint shows as the film starts", (await fresh.locator("#hint").isVisible()) && hint0?.trim() === HINT, JSON.stringify(hint0));
  check("the pause mark shows playing", f1.mark === "playing" && (await fresh.locator("#playmark").isVisible()), f1.mark);
  await fresh.keyboard.press("f");
  await fresh.waitForTimeout(150);
  const fOut = await state(fresh);
  await fresh.keyboard.press("f");
  await fresh.waitForTimeout(150);
  const fIn = await state(fresh);
  check("F toggles fullscreen without pausing", !fOut.fullscreen.active && fOut.fsLabel === "Fullscreen" && fOut.playing && fIn.fullscreen.active && fIn.fsLabel === "Exit fullscreen" && fIn.playing, `${fOut.fsLabel} -> ${fIn.fsLabel}`);
  await fresh.click("#fullscreen");
  await fresh.waitForTimeout(150);
  const fBtn = await state(fresh);
  check("the Fullscreen button exits fullscreen without pausing", !fBtn.fullscreen.active && fBtn.fsLabel === "Fullscreen" && fBtn.playing, fBtn.fsLabel);
  await fresh.click("#mute");
  const f2 = await state(fresh);
  check("tapping Sound after Play turns it off", f2.sound.muted && f2.label === "Sound off", f2.label);
  await fresh.click("#mute");
  const f3 = await state(fresh);
  check("tapping Sound again turns it back on", !f3.sound.muted && f3.label === "Sound on", f3.label);
  await fresh.waitForTimeout(5600);
  check("the hint has faded a few seconds in", !(await fresh.locator("#hint").isVisible()), "");
  await fresh.close();

  const keyed = await ctx.newPage();
  await keyed.goto(`file://${DIST}`);
  await keyed.waitForFunction(() => !!(window as any).story);
  await keyed.waitForFunction(() => ["ready", "failed"].includes((window as any).story.sound().state), null, { timeout: 20000 }).catch(() => undefined);
  await keyed.keyboard.press("m");
  const k0 = await state(keyed);
  const kPlayStill = await keyed.locator("#play-screen").isVisible();
  check("M on the Play screen mutes without unlocking audio and leaves Play screen up", !k0.sound.unlocked && k0.sound.muted && k0.label === "Sound off" && !k0.playing && kPlayStill, `${k0.label}, ${JSON.stringify(k0.sound)}`);
  await keyed.keyboard.press("Space");
  await keyed.locator("#play-start").waitFor({ state: "hidden", timeout: 2000 }).catch(() => undefined);
  const kStart = await state(keyed);
  const kFocus = await keyed.evaluate(() => document.activeElement?.id ?? "");
  check("Space starts the film muted from the Play screen and moves focus to playmark", kStart.playing && kStart.pos > 0 && kStart.sound.unlocked && kStart.sound.muted && kStart.label === "Sound off" && kFocus === "playmark", `${kStart.pos} ms, ${kStart.label}, focus ${kFocus}`);
  await keyed.close();

  for (const mode of ["missing", "rejected"] as const) {
    const fb = await ctx.newPage();
    if (mode === "missing") {
      await fb.addInitScript(() => {
        Object.defineProperty(HTMLElement.prototype, "requestFullscreen", { value: undefined, configurable: true });
        Object.defineProperty(HTMLElement.prototype, "webkitRequestFullscreen", { value: undefined, configurable: true });
        Object.defineProperty(document, "fullscreenEnabled", { value: false, configurable: true });
      });
    } else {
      await fb.addInitScript(() => {
        HTMLElement.prototype.requestFullscreen = () => Promise.reject(new Error("denied"));
      });
    }
    await fb.goto(`file://${DIST}`);
    await fb.waitForFunction(() => !!(window as any).story);
    await fb.click("#play-start");
    await fb.waitForTimeout(250);
    const fsState = await state(fb);
    const fsHidden = await fb.locator("#fullscreen").isHidden();
    if (mode === "missing") {
      check("when fullscreen is missing, Play still starts with sound and hides the toggle", fsState.playing && fsState.pos > 0 && fsState.sound.unlocked && !fsState.fullscreen.supported && fsHidden, `${fsState.pos} ms, hidden ${fsHidden}`);
    } else {
      check("when fullscreen is transiently refused, Play still starts with sound and keeps the toggle", fsState.playing && fsState.pos > 0 && fsState.sound.unlocked && fsState.fullscreen.supported && !fsHidden, `${fsState.pos} ms, hidden ${fsHidden}`);
    }
    await fb.close();
  }

  for (const [shapeName, vp] of [["wide", { width: 1200, height: 900 }], ["portrait", { width: 390, height: 844 }]] as const) {
    const dc = await browser.newPage({ viewport: vp });
    await dc.goto(`file://${DIST}?nosound=1`);
    await dc.waitForFunction(() => !!(window as any).story);
    await dc.dblclick("#play-start");
    await dc.waitForTimeout(550);
    const ds = await state(dc);
    check(`double-clicking Play in ${shapeName} keeps the film playing`, ds.playing && ds.pos > 150, `${ds.pos} ms, playing ${ds.playing}`);
    await dc.close();
  }

  // The top row's box spans the gap beside the sample tag and between its toggles; only the toggles take a tap there.
  for (const vp of [{ width: 844, height: 390 }, { width: 1200, height: 900 }]) {
    const gp = await browser.newPage({ viewport: vp });
    await gp.goto(`file://${DIST}?paused=1&nosound=1`);
    await gp.waitForFunction(() => !!(window as any).story);
    const spots = await gp.evaluate(() => {
      const tag = document.getElementById("sample")!.getBoundingClientRect();
      const items = [...document.querySelectorAll(".chrome > *")].filter((e) => !(e as HTMLElement).hidden).map((e) => e.getBoundingClientRect());
      const frame = document.getElementById("frame")!.getBoundingClientRect();
      // In the gap, inside the frame's middle third, so a tap there pauses or resumes rather than skipping.
      const x = (Math.max(tag.right, frame.left + frame.width / 3) + Math.min(items[0].left, frame.left + (frame.width * 2) / 3)) / 2;
      const y = items[0].top + items[0].height / 2;
      return { gap: { x, y }, open: x > tag.right && x < items[0].left, tagShown: tag.width > 0 };
    });
    const g0 = await state(gp);
    await gp.mouse.click(spots.gap.x, spots.gap.y);
    await gp.waitForTimeout(150);
    const g1 = await state(gp);
    const size = `${vp.width} × ${vp.height}`;
    check(`${size}: a tap in the top row's gap beside the sample tag pauses or resumes the story`, spots.tagShown && spots.open && g1.playing !== g0.playing, `${JSON.stringify(spots)}; playing ${g0.playing} -> ${g1.playing}`);
    const hideBox = gp.locator("#hide");
    const hidden0 = await hideBox.isChecked();
    await gp.click(".chrome .switch");
    await gp.waitForTimeout(150);
    const g2 = await state(gp);
    check(`${size}: a tap on a toggle of the top row works the toggle and leaves the story as it was`, (await hideBox.isChecked()) !== hidden0 && g2.playing === g1.playing && Math.abs(g2.pos - g1.pos) < 400 + (g1.playing ? 300 : 0), `hide ${hidden0} -> ${!hidden0}; playing ${g1.playing} -> ${g2.playing}, ${g1.pos} -> ${g2.pos} ms`);
    await gp.close();
  }

  const compact = await ctx.newPage();
  await compact.addInitScript((notes) => {
    window.__insights = { state: "ready", data: notes };
    window.__recapIdentity = notes.recap;
  }, syntheticInsights(sampleRecap(), "compact-controls"));
  const cdp = await ctx.newCDPSession(compact);
  for (const [height, bottom, withDetails] of [[280, 34, false], [280, 34, true], [300, 21, true]] as const) {
    await compact.setViewportSize({ width: 844, height });
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 0, right: 47, bottom, left: 47 } });
    await compact.goto(`${pathToFileURL(withDetails ? sharePage : DIST).href}?paused=1&nosound=1&t=999999`);
    await compact.locator("#share").waitFor({ state: "visible" });
    const frame = (await compact.locator("#frame").boundingBox())!;
    const dock = (await compact.locator("#end-controls").boundingBox())!;
    const rim = frame.y + frame.height * 802 / 1080;
    const label = `844 × ${height} ${withDetails ? "with" : "without"} share details`;
    const detailsVisible = Boolean(await compact.locator("#folder").textContent());
    check(`${label}: dock clears the card dial`, dock.y >= rim && detailsVisible === withDetails, `dock y=${dock.y.toFixed(1)}, rim y=${rim.toFixed(1)}`);
    if (withDetails) {
      const notes = await compact.locator("#share").evaluate((share) => {
        const bounds = share.getBoundingClientRect();
        return Array.from(share.querySelectorAll<HTMLElement>("#folder, #link-note"), (note) => {
          const box = note.getBoundingClientRect();
          const style = getComputedStyle(note);
          const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          const whole = box.height > 0 && box.top >= bounds.top && box.bottom <= bounds.bottom && note.contains(hit)
            && box.height <= parseFloat(style.lineHeight) + 0.5;
          return { id: note.id, whole, ellipsis: style.textOverflow === "ellipsis", tooltip: !!note.title && note.title === note.textContent };
        });
      });
      check(`${label}: full-height share notes with ellipses and full-text tooltips`, notes.every(({ whole, ellipsis, tooltip }) => whole && ellipsis && tooltip), JSON.stringify(notes));
      const buttons = await compact.locator("#card-shape button:visible, .share-row button:visible, #replay:visible").all();
      const reachable: boolean[] = [];
      for (const button of buttons) reachable.push(await button.click({ trial: true, timeout: 3000 }).then(() => true, () => false));
      check(`${label}: every share control is reachable`, reachable.length === 8 && reachable.every(Boolean), `${reachable.filter(Boolean).length}/${reachable.length}`);
    }
  }
  await compact.close();

  for (const [rm, fadeMs] of [[0, HINT_FADE_MS], [1, HINT_REDUCED_FADE_MS]]) {
    const hintPage = await ctx.newPage();
    await hintPage.goto(`file://${DIST}?paused=1&nosound=1&rm=${rm}`);
    await hintPage.locator("#hint").waitFor({ state: "visible" });
    await hintPage.keyboard.press("h");
    const duration = await hintPage.locator("#hint").evaluate((hint) => parseFloat(getComputedStyle(hint).transitionDuration) * 1000);
    check(`hint uses the shared ${rm ? "reduced-motion " : ""}fade duration`, duration === fadeMs, `${duration} ms, expected ${fadeMs} ms`);
    await hintPage.close();
  }

  await page.goto(`${pathToFileURL(sharePage).href}?t=20000`);
  await page.waitForFunction(() => !!(window as any).story);
  const box = (await page.locator("#stage").boundingBox())!;
  let s = await state();
  const sceneAt = (p: number) => s.scenes.filter((x: number) => p >= x).length - 1;
  check("sound waits for a gesture", !s.sound.unlocked, JSON.stringify(s.sound));
  await page.waitForFunction(() => ["ready", "failed"].includes((window as any).story.sound().state), null, { timeout: 20000 }).catch(() => undefined);
  const ready = (await state()).sound;
  check("the score renders in the page", ready.state === "ready", `${ready.state} in ${Math.round(ready.renderMs)} ms (${ready.score})`);
  s = await state();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(80);
  const s1 = await state();
  await page.waitForTimeout(400);
  const s1b = await state();
  check("tap in the middle pauses, without skipping, and starts sound", s1.sound.unlocked && !s1.playing && s1b.pos === s1.pos && s1.pos - s.pos < 400 && sceneAt(s1.pos) === sceneAt(s.pos), `${s.pos} -> ${s1.pos} -> ${s1b.pos}`);
  check("the pause mark shows paused", s1.mark === "paused" && (await page.locator("#playmark").isVisible()), s1.mark);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(300);
  const s1c = await state();
  check("tap in the middle again resumes", s1c.playing && s1c.pos > s1b.pos && s1c.mark === "playing", `${s1b.pos} -> ${s1c.pos}, ${s1c.mark}`);
  s = s1c;
  await page.mouse.click(box.x + box.width * 0.8, box.y + box.height / 2);
  await page.waitForTimeout(80);
  const s2 = await state();
  check("tap right goes to the next scene", sceneAt(s2.pos) === sceneAt(s.pos) + 1 && s2.pos - s.scenes[sceneAt(s2.pos)] < 250, `${s.pos} -> ${s2.pos}`);
  await page.waitForTimeout(1200);
  await page.mouse.click(box.x + box.width * 0.15, box.y + box.height / 2);
  await page.waitForTimeout(80);
  const s3 = await state();
  check("tap left restarts the scene", s3.pos - s.scenes[sceneAt(s2.pos)] < 250, `-> ${s3.pos}`);
  await page.mouse.click(box.x + box.width * 0.15, box.y + box.height / 2);
  await page.waitForTimeout(80);
  const s4 = await state();
  check("tap left again goes back a scene", sceneAt(s4.pos) === sceneAt(s3.pos) - 1, `-> ${s4.pos}`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(400);
  const h1 = await state();
  await page.waitForTimeout(600);
  const h2 = await state();
  check("hold pauses", !h1.playing && h1.pos === h2.pos && h1.mark === "paused", `${h1.pos} == ${h2.pos}, ${h1.mark}`);
  await page.mouse.up();
  await page.waitForTimeout(300);
  const h3 = await state();
  check("release resumes without skipping", h3.playing && h3.pos > h2.pos && sceneAt(h3.pos) === sceneAt(h2.pos), `${h2.pos} -> ${h3.pos}`);
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(80);
  const k1 = await state();
  check("arrow right", sceneAt(k1.pos) === sceneAt(h3.pos) + 1, `-> ${k1.pos}`);
  await page.keyboard.press("Space");
  await page.waitForTimeout(300);
  const k2 = await state();
  await page.waitForTimeout(300);
  const k3 = await state();
  check("space pauses", !k2.playing && k2.pos === k3.pos && k2.mark === "paused", `${k2.pos} == ${k3.pos}, ${k2.mark}`);
  await page.keyboard.press("Space");
  await page.keyboard.press("m");
  const m1 = await state();
  const onPressed = await page.locator("#mute").getAttribute("aria-pressed");
  await page.click("#mute");
  const m2 = await state();
  check("mute toggles (M and the button)", m1.sound.muted && onPressed === "false" && m1.label === "Sound off" && !m2.sound.muted && m2.label === "Sound on", `${m1.label} -> ${m2.label}`);
  await page.click(".switch-label");
  check("hide personal text switch", await page.isChecked("#hide"), "");
  for (let i = 0; i < 14; i++) await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(300);
  const dur = await page.evaluate(() => (window as any).story.durationMs);
  const end = await state();
  check("end shows replay and the share actions", end.pos === dur && (await page.locator("#replay").isVisible()) && (await page.locator("#share").isVisible()), `${end.pos}/${dur}`);
  const folder = await page.locator("#folder").textContent();
  check("names the folder", /while-you-were-away-\d{4}/.test(folder ?? ""), folder ?? "");
  await page.click("#copy");
  await page.waitForTimeout(800);
  const readClipSize = () =>
    page.evaluate(async () => {
      try {
        const items = await navigator.clipboard.read();
        const blob = await items[0].getType("image/png");
        const bmp = await createImageBitmap(blob);
        return `${bmp.width}x${bmp.height}`;
      } catch (e) {
        return `failed: ${(e as Error).message}`;
      }
    });
  const clip = await readClipSize();
  check("copy card puts a 1200 × 675 PNG on the clipboard", clip === "1200x675", clip);
  const cmd = page.locator("#cmd");
  const pill = await cmd.boundingBox();
  await cmd.click();
  await page.waitForTimeout(300);
  const copiedText = await page.evaluate(() => navigator.clipboard.readText().catch((e) => `failed: ${e.message}`));
  const copiedState = (await cmd.getAttribute("class"))?.includes("copied") && (await page.locator("#cmd-state").textContent()) === "copied";
  const drawn = await page.evaluate(() => {
    const s = (window as any).story;
    s.audit.on = true;
    s.renderAt(s.durationMs);
    s.audit.on = false;
    const d = s.audit.draws.find((x: any) => x.s === "npx wywa");
    return d ? { cx: (d.x0 + d.x1) / 2 / s.frame[0], cy: (d.y0 + d.y1) / 2 / s.frame[1] } : null;
  });
  const frameBox = (await page.locator("#frame").boundingBox())!;
  const over = !!pill && !!drawn && Math.abs(pill.x + pill.width / 2 - (frameBox.x + drawn.cx * frameBox.width)) < 4 && Math.abs(pill.y + pill.height / 2 - (frameBox.y + drawn.cy * frameBox.height)) < pill.height / 3;
  check("the npx wywa pill copies the command and says so", copiedText === "npx wywa" && !!copiedState && over, `${copiedText}, ${copiedState ? "copied shown" : "no copied state"}, ${over ? "over the drawn pill" : "misplaced"}`);
  for (const [cardShape, wantW, wantH] of [
    ["feed", 1080, 1350],
    ["story", 1080, 1920],
    ["wide", 1200, 675],
  ] as const) {
    await page.click(`#card-shape [data-card-shape="${cardShape}"]`);
    await page.waitForFunction(
      ([sh, w, h]) => {
        const img = document.getElementById("card-preview-img") as HTMLImageElement | null;
        return !!img && img.dataset.previewShape === sh && img.complete && img.naturalWidth === w && img.naturalHeight === h;
      },
      [cardShape, wantW, wantH] as const,
      { timeout: 10_000 },
    );
    await page.click("#copy");
    await page.waitForTimeout(500);
    const sz = await readClipSize();
    check(`picking ${cardShape} previews and copies a ${wantW} × ${wantH} PNG`, sz === `${wantW}x${wantH}`, sz);
  }
  await page.click('#card-shape [data-card-shape="feed"]');
  await page.waitForFunction(() => document.querySelector('#card-shape [data-card-shape="feed"]')?.getAttribute("aria-checked") === "true");
  await page.keyboard.press("Escape");
  const escState = await page.evaluate(() => ({
    open: (document.getElementById("card-preview") as HTMLDialogElement).open,
    focused: (document.activeElement as HTMLElement | null)?.dataset.cardShape ?? "",
  }));
  const escOk = !escState.open && escState.focused === "feed" && (await cmd.isVisible());
  check("Escape closes the card preview, restores focus to the selected radio and restores the npx wywa pill", escOk, JSON.stringify(escState));
  await page.click('#card-shape [data-card-shape="feed"]');
  await page.waitForFunction(() => (document.getElementById("card-preview") as HTMLDialogElement).open, null, { timeout: 5000 });
  await page.click("#card-preview-close");
  const closeOk = await page.evaluate(() => !(document.getElementById("card-preview") as HTMLDialogElement).open && (document.activeElement as HTMLElement | null)?.dataset.cardShape === "feed");
  check("the Close button dismisses the card preview and restores focus to the selected radio", closeOk, "");
  await page.click("#post-x");
  await page.waitForTimeout(500);
  await page.click("#post-bsky");
  await page.waitForTimeout(500);
  const opened: string[] = await page.evaluate(() => (window as any).__opened);
  const xUrl = opened.find((u) => u.startsWith("https://x.com/intent/post?text=")) ?? "";
  const bUrl = opened.find((u) => u.startsWith("https://bsky.app/intent/compose?text=")) ?? "";
  check("post on X opens compose with npx wywa", decodeURIComponent(xUrl).includes("npx wywa"), xUrl.slice(0, 40));
  check("post on Bluesky opens compose with npx wywa", decodeURIComponent(bUrl).includes("npx wywa"), bUrl.slice(0, 44));
  const post = decodeURIComponent(xUrl.split("text=")[1] ?? "");
  check("the post fits in 280 characters", post.length > 0 && post.length <= 280, `${post.length} chars`);
  await page.click("#replay");
  await page.waitForTimeout(150);
  const r = await state();
  const keptShape = await page.evaluate(() => (window as any).story.cardShape());
  check("replay restarts while keeping the session card shape", r.pos < 400 && r.playing && keptShape === "feed", `-> ${r.pos}, shape ${keptShape}`);
  const shapeOf = () => page.evaluate(() => ({ stage: document.getElementById("stage")!.dataset.shape, story: (window as any).story.shape, pos: Math.round((window as any).story.position()), canvases: document.querySelectorAll("#stage canvas").length }));
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Space");
  const w0 = await shapeOf();
  await page.setViewportSize({ width: 700, height: 1000 });
  await page.waitForFunction(() => (window as any).story.shape === "portrait", null, { timeout: 5000 }).catch(() => undefined);
  const p0 = await shapeOf();
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.waitForFunction(() => (window as any).story.shape === "wide", null, { timeout: 5000 }).catch(() => undefined);
  const w1 = await shapeOf();
  check(
    "a window turned narrower than wide gets the portrait stage, and back, at the same moment",
    w0.stage === "wide" && w0.story === "wide" && p0.stage === "portrait" && p0.story === "portrait" && w1.story === "wide" && p0.pos === w0.pos && w1.pos === w0.pos && p0.canvases === 1 && w1.canvases === 1,
    `${w0.story} ${w0.pos} -> ${p0.story} ${p0.pos} -> ${w1.story} ${w1.pos}, ${w1.canvases} canvas`,
  );
  await page.keyboard.press("Space");
  await page.evaluate(() => {
    const load = document.fonts.load.bind(document.fonts);
    document.fonts.load = (...a: Parameters<typeof load>) => new Promise((r) => setTimeout(() => r(load(...a)), 250));
  });
  await page.evaluate(() => {
    const log: { pos: number; shape: string; skew: number; mounted: boolean }[] = ((window as any).__frames = []);
    const tick = () => {
      const s = (window as any).story;
      const c = s.canvas as HTMLCanvasElement;
      const st = document.getElementById("stage")!.getBoundingClientRect();
      const shown = c.isConnected && getComputedStyle(c).opacity !== "0" && getComputedStyle(c).visibility !== "hidden";
      log.push({ pos: s.position(), shape: s.shape, skew: shown ? Math.abs(c.width / c.height / (st.width / st.height) - 1) : 0, mounted: c.isConnected });
      if (log.length < 400) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.waitForTimeout(300);
  await page.setViewportSize({ width: 700, height: 1000 });
  await page.waitForTimeout(700);
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.waitForTimeout(900);
  const frames: { pos: number; shape: string; skew: number; mounted: boolean }[] = await page.evaluate(() => (window as any).__frames);
  const back = frames.filter((f, k) => k && f.pos < frames[k - 1].pos - 1).length;
  const skewed = frames.filter((f) => f.skew > 0.03).length;
  const unmounted = frames.filter((f) => !f.mounted).length;
  const playingAfter = await page.evaluate(() => (window as any).story.playing());
  check(
    "a resize across square while playing, with a slow build, never steps back, never shows a stretched frame, and plays on from the story's own canvas",
    back === 0 && skewed === 0 && unmounted === 0 && playingAfter && frames[frames.length - 1].pos > frames[0].pos && new Set(frames.map((f) => f.shape)).size === 2,
    `${frames.length} frames, ${back} stepping back, ${skewed} stretched, ${unmounted} on a canvas not in the page, ${Math.round(frames[0].pos)} -> ${Math.round(frames[frames.length - 1].pos)} ms`,
  );
  check("the page made no request of its own", net.length === 0, `${net.length}`);

  const pp = await ctx.newPage();
  const recap = sampleRecap() as any;
  await pp.addInitScript(
    ([r, n]) => Object.assign(window, { __recap: r, __insights: { state: "ready", data: n }, __recapIdentity: { hash: "h" } }),
    [recap, syntheticInsights(recap, "h")] as const,
  );
  await pp.goto(`file://${DIST}?t=20000&nosound=1`);
  await pp.waitForFunction(() => !!(window as any).story);
  const st = () => pp.evaluate(() => ({ pos: Math.round((window as any).story.position()), playing: (window as any).story.playing(), said: document.getElementById("play-status")?.textContent ?? "", pressed: document.getElementById("playmark")!.getAttribute("aria-pressed") }));
  const sb = (await pp.locator("#stage").boundingBox())!;
  const mid = { x: sb.x + sb.width / 2, y: sb.y + sb.height / 2 };
  const runs = async () => {
    const a = await st();
    await pp.waitForTimeout(300);
    const b = await st();
    return b.playing && b.pos > a.pos;
  };
  for (const [name, target] of [["the pause mark", "#playmark"], ["the switches", ".chrome .switch"]] as const) {
    await pp.mouse.move(mid.x, mid.y);
    await pp.mouse.down();
    await pp.waitForTimeout(400);
    const held = await st();
    const tb = (await pp.locator(target).boundingBox())!;
    await pp.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2, { steps: 4 });
    await pp.mouse.up();
    check(`a hold released over ${name} lets go, and clicks nothing`, !held.playing && (await runs()) && !(await pp.isChecked("#hide")), "");
  }
  await pp.mouse.move(mid.x, mid.y);
  await pp.mouse.down();
  await pp.waitForTimeout(400);
  await pp.mouse.move(sb.x + sb.width + 5, mid.y, { steps: 4 });
  await pp.mouse.move(2000, 2000, { steps: 2 });
  await pp.mouse.up();
  check("a hold dragged out of the stage and the window lets go when released", await runs(), "");
  const r0 = await st();
  await pp.mouse.click(mid.x, mid.y, { button: "right" });
  await pp.mouse.down({ button: "right" });
  await pp.waitForTimeout(400);
  const r1 = await st();
  await pp.mouse.up({ button: "right" });
  check("a right click or a right hold neither pauses nor skips", r1.playing && (await runs()) && r1.pos - r0.pos < 1500, `${r0.pos} -> ${r1.pos}`);
  await pp.keyboard.press("Space");
  await pp.waitForTimeout(100);
  const a1 = await st();
  await pp.keyboard.press("Space");
  await pp.waitForTimeout(100);
  const a2 = await st();
  check("pausing and resuming are announced, and the pause mark is pressed while paused", a1.said === "Paused" && a1.pressed === "true" && a2.said === "Playing" && a2.pressed === "false", `${a1.said}/${a1.pressed}, ${a2.said}/${a2.pressed}`);
  const pm0 = await st();
  await pp.click("#playmark");
  await pp.waitForTimeout(100);
  const pm1 = await st();
  await pp.click("#playmark");
  await pp.waitForTimeout(100);
  const pm2 = await st();
  await pp.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  check("a click on the pause mark pauses, and again resumes", pm0.playing && !pm1.playing && pm2.playing, `${pm0.playing} -> ${pm1.playing} -> ${pm2.playing}`);
  const c0 = await st();
  await pp.keyboard.press("Control+ArrowRight");
  await pp.keyboard.press("Meta+r");
  await pp.keyboard.press("Alt+Space");
  const c1 = await st();
  check("Ctrl, Meta and Alt chords are left to the browser", c1.playing && c1.pos - c0.pos < 1000 && c1.pos >= c0.pos, `${c0.pos} -> ${c1.pos}`);
  await pp.keyboard.down(" ");
  await pp.keyboard.down(" ");
  await pp.keyboard.down(" ");
  await pp.keyboard.up(" ");
  await pp.waitForTimeout(100);
  const k = await st();
  check("Space held down toggles once, not on every repeat", !k.playing && k.said === "Paused", JSON.stringify(k));
  await pp.keyboard.press("Space");
  for (let i = 0; i < 14; i++) await pp.keyboard.press("ArrowRight");
  await pp.waitForTimeout(400);
  check("the pause mark stays hidden at the end", !(await pp.locator("#playmark").isVisible()), "");
  await pp.click("#notes-btn");
  const sh = (await pp.locator("#notes-sheet").boundingBox())!;
  const e0 = await st();
  await pp.mouse.move(sh.x + 20, sh.y + 40);
  await pp.mouse.down();
  await pp.mouse.move(sb.x + 40, sb.y + sb.height / 2, { steps: 5 });
  await pp.mouse.up();
  const e1 = await st();
  check("a press in the notes drawer released over the story does nothing to it", e0.pos === e1.pos && e0.playing === e1.playing, `${JSON.stringify(e0)} -> ${JSON.stringify(e1)}`);
  const focus = () => pp.evaluate(() => (document.activeElement as HTMLElement | null)?.id || (document.activeElement as HTMLElement | null)?.className || "");
  await pp.click("#notes-close");
  await pp.focus("#notes-btn");
  await pp.keyboard.press("Enter");
  await pp.waitForTimeout(50);
  const nf0 = await focus();
  await pp.keyboard.press("Tab");
  const nf1 = await focus();
  await pp.keyboard.press("Tab");
  const nf2 = await focus();
  await pp.keyboard.press("Shift+Tab");
  await pp.keyboard.press("Shift+Tab");
  const nf3 = await focus();
  const stops = ["notes-sheet", "notes-hide", "notes-close"];
  check("the open drawer takes focus and keeps Tab inside it", nf0 === "notes-sheet" && nf1 === "notes-hide" && stops.includes(nf2) && stops.includes(nf3), [nf0, nf1, nf2, nf3].join(", "));
  const d0 = await st();
  await pp.keyboard.press("ArrowLeft");
  await pp.keyboard.press("r");
  await pp.keyboard.press("h");
  await pp.waitForTimeout(100);
  const d1 = await st();
  check("while the drawer is open the story's keys do nothing", d0.pos === d1.pos && !(await pp.isChecked("#hide")) && (await pp.locator("#notes-sheet").isVisible()), `${d0.pos} -> ${d1.pos}`);
  await pp.keyboard.press("Escape");
  check("Escape closes the drawer and gives focus back to its button", !(await pp.locator("#notes-sheet").isVisible()) && (await focus()) === "notes-btn", await focus());
  await pp.click("#notes-btn");
  const b0 = await st();
  await pp.mouse.click(sb.x + sb.width * 0.15, sb.y + sb.height * 0.5);
  await pp.waitForTimeout(150);
  const b1 = await st();
  check("a tap on the story behind the open drawer does nothing: the page behind it is inert", (await pp.locator("#notes-sheet").isVisible()) && b0.pos === b1.pos && (await focus()) !== "mute", `${b0.pos} -> ${b1.pos}`);
  await pp.keyboard.press("Escape");
  await pp.close();

  for (const [name, url] of [["at the end", `file://${DIST}?t=999999&nosound=1`]] as const) {
    const pe = await ctx.newPage();
    await pe.goto(url);
    await pe.waitForFunction(() => !!(window as any).story);
    check(`the pause mark is hidden when the story opens ${name}`, !(await pe.locator("#playmark").isVisible()), "");
    await pe.close();
  }

  {
    const pf = await ctx.newPage();
    const errs: string[] = [];
    pf.on("pageerror", (e) => errs.push(e.message));
    await pf.setViewportSize({ width: 1200, height: 900 });
    await pf.goto(`file://${DIST}?t=20000&nosound=1`);
    await pf.waitForFunction(() => typeof (window as any).story?.renderAt === "function");
    await pf.evaluate(() => {
      const get = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
        return type === "webgl2" ? null : (get as Function).call(this, type, ...rest);
      } as typeof get;
    });
    await pf.setViewportSize({ width: 700, height: 1000 });
    await pf.waitForTimeout(800);
    const f = await pf.evaluate(() => {
      const s = (window as any).story;
      const c = s.canvas as HTMLCanvasElement;
      return { stage: document.getElementById("stage")!.dataset.shape, shape: s.shape, shown: c.isConnected && getComputedStyle(c).visibility !== "hidden", pos: s.position(), playing: s.playing() };
    });
    await pf.waitForTimeout(300);
    const later = await pf.evaluate(() => (window as any).story.position());
    check("a new shape that cannot be built leaves the story playing at its old shape", f.stage === "wide" && f.shape === "wide" && f.shown && f.playing && later > f.pos && errs.length === 0, `${JSON.stringify(f)}, ${errs.join(" | ")}`);
    await pf.close();
  }

  {
    const ps = await ctx.newPage();
    await ps.setViewportSize({ width: 1200, height: 900 });
    await ps.addInitScript(() => {
      const fonts = document.fonts;
      const load = fonts.load.bind(fonts);
      fonts.load = (...a: Parameters<typeof load>) => new Promise((r) => setTimeout(() => r(load(...a)), 700));
    });
    await ps.goto(`file://${DIST}?nosound=1`);
    await ps.waitForTimeout(150);
    await ps.setViewportSize({ width: 700, height: 1000 });
    await ps.waitForFunction(() => typeof (window as any).story?.renderAt === "function", null, { timeout: 10000 });
    await ps.waitForTimeout(1600);
    const g = await ps.evaluate(() => ({ stage: document.getElementById("stage")!.dataset.shape, shape: (window as any).story.shape }));
    check("a window turned across square while the story first builds gets a story of the window's shape", g.stage === "portrait" && g.shape === "portrait", JSON.stringify(g));
    await ps.close();
  }

  {
    const pr = await ctx.newPage();
    await pr.setViewportSize({ width: 1200, height: 900 });
    await pr.addInitScript(() => {
      const raf = window.requestAnimationFrame.bind(window);
      const w = window as any;
      w.__rafCalls = 0;
      w.__rafFrames = new Set<number>();
      window.requestAnimationFrame = (cb) => {
        w.__rafCalls++;
        return raf((t) => {
          w.__rafFrames.add(t);
          cb(t);
        });
      };
    });
    await pr.goto(`file://${DIST}?nosound=1`);
    await pr.waitForFunction(() => typeof (window as any).story?.renderAt === "function");
    await pr.click("#play-start");
    await pr.waitForTimeout(300);
    const loops = await pr.evaluate(async () => {
      const w = window as any;
      w.__rafCalls = 0;
      w.__rafFrames.clear();
      await new Promise((r) => setTimeout(r, 1000));
      return { calls: w.__rafCalls, frames: w.__rafFrames.size };
    });
    check("one animation loop drives the playing story", loops.frames > 10 && loops.calls <= loops.frames * 1.2, `${loops.calls} requests over ${loops.frames} frames`);
    await pr.close();
  }

  {
    const pd = await ctx.newPage();
    const recapD = sampleRecap() as any;
    await pd.setViewportSize({ width: 1200, height: 900 });
    await pd.addInitScript(([r, nn]) => Object.assign(window, { __recap: r, __insights: { state: "ready", data: nn }, __recapIdentity: { hash: "h" } }), [recapD, syntheticInsights(recapD, "h")] as const);
    await pd.goto(`file://${DIST}?t=999999`);
    await pd.waitForFunction(() => typeof (window as any).story?.renderAt === "function");
    await pd.click("#notes-btn");
    const look = await pd.evaluate(() => {
      const sh = document.getElementById("notes-sheet")!;
      const cs = getComputedStyle(sh);
      return { modal: sh.matches(":modal"), outline: cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0 ? "outline" : "none", focused: document.activeElement === sh };
    });
    check("the drawer is modal and shows its focus", look.modal && look.focused && look.outline !== "none", JSON.stringify(look));
    await pd.keyboard.press("Escape");
    const snd = await pd.evaluate(() => (window as any).story.sound().unlocked);
    check("Escape in the drawer closes it without starting sound", !snd && !(await pd.locator("#notes-sheet").isVisible()), `unlocked ${snd}`);
    await pd.close();
  }

  {
    const pt = await ctx.newPage();
    await pt.setViewportSize({ width: 1200, height: 900 });
    await pt.goto(`file://${DIST}?t=20000&nosound=1`);
    await pt.waitForFunction(() => typeof (window as any).story?.renderAt === "function");
    const two = await pt.evaluate(async () => {
      const st = document.getElementById("stage")!;
      const r = st.getBoundingClientRect();
      const at = (id: number, primary: boolean, type: string) => st.dispatchEvent(new PointerEvent(type, { pointerId: id, isPrimary: primary, button: 0, pointerType: "touch", clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true }));
      const s = (window as any).story;
      at(11, true, "pointerdown");
      await new Promise((res) => setTimeout(res, 100));
      at(12, false, "pointerdown");
      await new Promise((res) => setTimeout(res, 300));
      const held = !s.playing();
      at(12, false, "pointerup");
      at(11, true, "pointerup");
      await new Promise((res) => setTimeout(res, 100));
      return { held, after: s.playing() };
    });
    check("a second finger neither ends a hold nor turns it into a tap", two.held && two.after, JSON.stringify(two));
    await pt.close();
  }

  {
    const pw = await browser.newPage({ viewport: { width: 500, height: 650 } });
    await pw.goto(`file://${DIST}?nosound=1`);
    await pw.waitForFunction(() => typeof (window as any).story?.renderAt === "function");
    await pw.click("#play-start");
    await pw.waitForTimeout(150);
    const hb2 = (await pw.locator("#hint").boundingBox())!;
    const pb2 = (await pw.locator("#playmark").boundingBox())!;
    const clear2 = hb2.x >= pb2.x + pb2.width || hb2.y + hb2.height <= pb2.y || pb2.y + pb2.height <= hb2.y;
    check("in a 500 × 650 window the hint keeps clear of the pause mark", clear2, `hint ${Math.round(hb2.x)},${Math.round(hb2.y)} ${Math.round(hb2.width)}×${Math.round(hb2.height)}; mark ${Math.round(pb2.x)},${Math.round(pb2.y)}`);
    await pw.close();
  }

  {
    const pc = await ctx.newPage();
    const errs: string[] = [];
    pc.on("pageerror", (e) => errs.push(e.message));
    await pc.goto(`file://${DIST}?paused=1&nosound=1&t=999999`);
    await pc.waitForFunction(() => typeof (window as any).story?.renderAt === "function");
    await pc.evaluate(() => {
      const get = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
        return type === "webgl2" ? null : (get as Function).call(this, type, ...rest);
      } as typeof get;
    });
    await pc.click('#card-shape [data-card-shape="feed"]');
    await pc.waitForFunction(() => document.getElementById("share-status")?.textContent === "The card preview could not be drawn.", null, { timeout: 5000 });
    await pc.click("#copy");
    await pc.waitForFunction(() => document.getElementById("share-status")?.textContent === "The card could not be drawn.", null, { timeout: 5000 });
    const status = (await pc.locator("#share-status").textContent()) ?? "";
    check("when card WebGL2 rendering fails, Copy card reports the error without unhandled rejections", status === "The card could not be drawn." && errs.length === 0, `${JSON.stringify(status)}, errs=${errs.length}`);
    await pc.close();
  }

  const phone = await browser.newPage({ viewport: { width: 375, height: 667 } });
  await phone.goto(`file://${DIST}`);
  await phone.waitForFunction(() => !!(window as any).story);
  await phone.waitForFunction(() => (window as any).story.sound().state === "ready", null, { timeout: 20000 }).catch(() => undefined);
  const phonePlay = await phone.locator("#play-start").isVisible();
  check("on a 375 px phone the Play screen shows in portrait", phonePlay && (await phone.evaluate(() => (window as any).story.shape === "portrait")), "");
  await phone.click("#play-start");
  await phone.waitForTimeout(200);
  const hb = (await phone.locator("#hint").boundingBox())!;
  const pb = (await phone.locator("#playmark").boundingBox())!;
  const clear = hb.x >= pb.x + pb.width || hb.y + hb.height <= pb.y || pb.y + pb.height <= hb.y;
  check("on a 375 px phone the hint keeps clear of the pause mark", clear, `hint ${Math.round(hb.x)},${Math.round(hb.y)} ${Math.round(hb.width)}×${Math.round(hb.height)}; mark ${Math.round(pb.x)},${Math.round(pb.y)} ${Math.round(pb.width)}×${Math.round(pb.height)}`);
  await phone.waitForFunction(() => document.getElementById("mute")!.getAttribute("aria-pressed") === "true", null, { timeout: 5000 }).catch(() => undefined);
  const on = await phone.evaluate(() => getComputedStyle(document.getElementById("mute")!).color);
  await phone.click("#mute");
  const off = await phone.evaluate(() => getComputedStyle(document.getElementById("mute")!).color);
  const alpha = (c: string) => Number(/rgba?\([^)]*?,[^)]*?,[^)]*?(?:,\s*([\d.]+))?\)/.exec(c)?.[1] ?? 1);
  check("the Sound button is no dimmer on than off", alpha(on) >= alpha(off), `on ${on}, off ${off}`);
  await phone.close();
} finally {
  for (const [n, ok, d] of results) console.log(`${ok ? "pass" : "FAIL"}  ${n}  (${d})`);
  console.log(`${results.filter((r) => r[1]).length}/${results.length} pass`);
  await browser.close();
  rmSync(scratch, { recursive: true, force: true });
  process.exitCode = results.every((r) => r[1]) ? 0 : 1;
}
