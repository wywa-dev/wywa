/**
 * The story for a screen reader, in a browser, from file:// as the command writes it.
 *
 *   bun scripts/access.ts [--webkit] [--out DIR] [--against=old.html]
 *
 * Every check holds the page's text to what the canvas draws (the type layer's audit), never to the page's own words:
 *
 * - paused in "How your year changed" on the full-coverage recap at the wide stage, every string drawn is in the
 *   accessibility tree (Chrome's own through the DevTools protocol, or Playwright's aria snapshot in WebKit);
 * - stepping with →, the canvas is named for each scene and the beat's settled strings are in the page;
 * - playing, every beat of the first scene is said once, with every string it draws once settled and no number before
 *   it is drawn, while the region only grows; a replay says them again; a window turned across square says nothing twice;
 * - framed in another page, as on the home page, nothing is said and the text stays;
 * - Read as text is the first Tab stop, shows when focused, opens a modal dialog whose body scrolls from the keyboard,
 *   holds every string every beat draws once settled, keeps focus and the story still, follows Hide personal text,
 *   and gives focus back; with no WebGL2 it opens, and follows Hide personal text too;
 * - a wrapped sentence is read whole; the reading screen offers no text version and names its canvas with its status.
 *
 * `--out` writes the tree check as `accessibility.json`. `--against` also requires the stage, controls and all, to look
 * the same as another build's.
 */
import { chromium, webkit, type Browser, type Page } from "playwright";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sampleRecap } from "../../fixtures/gen";
// @ts-expect-error the command's page writer is plain JavaScript
import { writePage } from "../../cli/lib/page.js";
import { cardNumbers } from "../src/beats";
import { contextOf } from "../src/story";
import { DIST, openStory, recordWebGL } from "./browser";
import { syntheticInsights } from "./insights-fixture";

const useWebkit = process.argv.includes("--webkit");
const outArg = process.argv.indexOf("--out");
const out = outArg > 0 ? resolve(process.argv[outArg + 1]) : null;
const against = process.argv.find((a) => a.startsWith("--against="))?.slice(10);
const full = JSON.parse(readFileSync(resolve(import.meta.dir, "../../fixtures/edge/full-coverage.json"), "utf8"));
const sample = sampleRecap();
const projectNames = [...new Set((sample.projects ?? []).map((p: { label?: string }) => p.label))].filter((l): l is string => typeof l === "string" && l.length >= 3);
const scratch = mkdtempSync(join(tmpdir(), "wywo-access-"));
type CheckResult = { name: string; ok: boolean; detail: string };
type CheckFn = (name: string, ok: boolean, detail?: string) => void;
const show = (xs: string[]) => xs.slice(0, 4).map((x) => JSON.stringify(x)).join(", ");

async function launch(): Promise<Browser> {
  if (!useWebkit) return chromium.launch({ channel: "chrome", headless: true, args: ["--enable-gpu", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"] });
  return webkit.launch(process.env.WEBKIT_PATH ? { executablePath: process.env.WEBKIT_PATH } : {});
}

/** Everything the accessibility tree gives a screen reader, one name per line. */
async function heard(page: Page): Promise<string[]> {
  if (useWebkit) return (await page.locator("body").ariaSnapshot()).split("\n").map((l) => l.replace(/\\(.)/g, "$1"));
  const cdp = await page.context().newCDPSession(page);
  const tree = (await cdp.send("Accessibility.getFullAXTree")) as { nodes: { ignored: boolean; name?: { value?: string } }[] };
  await cdp.detach();
  return tree.nodes.filter((n) => !n.ignored).map((n) => n.name?.value ?? "").filter(Boolean);
}

/** The strings the canvas draws at `ms`, or now, as the checks count them (alpha above 0.05); the frame on screen is drawn again after. */
const drawnAt = (page: Page, ms?: number) =>
  page.evaluate((ms) => {
    const s = (window as any).story;
    s.audit.on = true;
    s.renderAt(ms ?? s.position());
    const out: string[] = s.audit.draws.filter((d: any) => d.a > 0.05).map((d: any) => d.s);
    s.audit.on = false;
    s.renderAt(s.position());
    return out;
  }, ms);

/** What each beat draws once settled, 420 ms before its end. */
const settledDrawn = (page: Page) =>
  page.evaluate(() => {
    const s = (window as any).story;
    s.audit.on = true;
    const out = s.beats.map((b: any) => {
      s.renderAt(b.end - 420);
      return s.audit.draws.filter((d: any) => d.a > 0.05).map((d: any) => d.s) as string[];
    });
    s.audit.on = false;
    s.renderAt(s.position());
    return out as string[][];
  });

const frame = (page: Page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
/** WebKit on a Mac, as Safari, moves focus to buttons only with Option held. */
const TAB = useWebkit && process.platform === "darwin" ? "Alt+Tab" : "Tab";

/** Records what the live region says, with the beat on screen and what is drawn then, and nodes the region loses. */
function listen() {
  const w = window as any;
  w.__said = [];
  w.__removed = 0;
  w.__added = 0;
  const live = document.getElementById("story-live")!;
  new MutationObserver(() => {
    const s = w.story;
    const text = live.textContent ?? "";
    if (!text) return w.__said.push({ text: "", bi: -1, now: [] });
    s.audit.on = true;
    s.renderAt(s.position());
    const now = s.audit.draws.filter((d: any) => d.a > 0.05).map((d: any) => d.s);
    s.audit.on = false;
    w.__said.push({ text, bi: s.beatAt(s.position()), now });
  }).observe(live, { childList: true, characterData: true, subtree: true });
  new MutationObserver((records) => {
    for (const r of records) {
      w.__removed += r.removedNodes.length;
      w.__added += r.addedNodes.length;
    }
  }).observe(document.getElementById("story-words")!, { childList: true, subtree: true, characterData: true });
}
type Said = { text: string; bi: number; now: string[] };
const numbers = (t: string): string[] => t.match(/\d[\d,.:]*\d|\d/g) ?? [];

const browser = await launch();
const results: CheckResult[] = [];
try {
  const tasks: ((check: CheckFn) => Promise<void>)[] = [
    async (check) => {
      const page = await openStory(browser, "paused=1&nosound=1&frame=wide", full, { width: 1280, height: 720 });
      try {
        const year = await page.evaluate(() => (window as any).story.beats.find((b: any) => b.scene === "year") ?? null);
        check("the full-coverage recap plays How your year changed", !!year);
        if (year) {
          await page.goto(page.url().replace("paused=1", `paused=1&t=${year.end - 650}`));
          await page.waitForFunction(() => !!(window as any).story);
          await frame(page);
          const visible = await drawnAt(page);
          const names = await heard(page);
          const all = names.join("\n");
          const missing = visible.filter((s) => !all.includes(s));
          const label = await page.locator("canvas").first().getAttribute("aria-label");
          check("paused in the year, every string the canvas draws is in the accessibility tree", visible.length > 0 && missing.length === 0, missing.length ? `missing ${show(missing)}` : `${visible.length} strings`);
          check("the canvas is named for the year's scene", !!label?.startsWith("How your year changed"), JSON.stringify(label));
          if (out) {
            mkdirSync(out, { recursive: true });
            writeFileSync(join(out, `accessibility${useWebkit ? "-webkit" : ""}.json`), JSON.stringify({ engine: useWebkit ? "webkit" : "chrome", recap: "fixtures/edge/full-coverage.json", at: year.end - 650, hasYearScene: true, canvasName: label, visibleWords: visible, missing, accessibleNames: names }, null, 2) + "\n");
            await page.locator("#stage").screenshot({ path: join(out, `year-accessibility${useWebkit ? "-webkit" : ""}.png`) });
          }
        }
      } finally {
        await page.close().catch(() => {});
      }
    },

    async (check) => {
      const page = await openStory(browser, "paused=1&nosound=1&frame=wide", full, { width: 1280, height: 720 });
      try {
        const scenes: { title: string }[] = await page.evaluate(() => (window as any).story.scenes);
        const settled = await settledDrawn(page);
        const labels: string[] = [];
        const gaps: string[] = [];
        for (let k = 0; k < scenes.length; k++) {
          if (k) {
            await page.keyboard.press("ArrowRight");
            await page.keyboard.press("Space");
          }
          await frame(page);
          labels.push((await page.locator("canvas").first().getAttribute("aria-label")) ?? "");
          const bi: number = await page.evaluate(() => (window as any).story.beatAt((window as any).story.position()));
          const region = (await page.locator("#story-words").textContent()) ?? "";
          gaps.push(...settled[bi].filter((w) => !region.includes(w)).map((w) => `${scenes[k].title}: ${JSON.stringify(w)}`));
        }
        const want = scenes.map((s, k) => `${s.title}, scene ${k + 1} of ${scenes.length}`);
        check("stepping with →, the canvas takes each scene's name", labels.join("|") === want.join("|"), labels.join(" | "));
        check("stepping with → and paused, every string the beat draws once settled is in the page", gaps.length === 0, gaps.slice(0, 4).join(", ") || `${scenes.length} scenes`);
      } finally {
        await page.close().catch(() => {});
      }
    },

    async (check) => {
      const page = await openStory(browser, "nosound=1&rm=0", sample, { width: 540, height: 960 });
      try {
        await page.evaluate(listen);
        await page.click("#play-start");
        const s0 = await page.evaluate(() => {
          const s = (window as any).story;
          return { end: s.scenes[0].endMs, beats: s.beats.map((b: any, bi: number) => ({ bi, scene: b.scene })).filter((b: any) => b.scene === s.scenes[0].id).map((b: any) => b.bi) as number[] };
        });
        const settled = await settledDrawn(page);
        await page.waitForFunction((end) => (window as any).story.position() >= end, s0.end, { timeout: 90_000, polling: 100 });
        const said: Said[] = (await page.evaluate(() => (window as any).__said)).filter((x: Said) => x.text);
        const grown = await page.evaluate(() => ({ removed: (window as any).__removed, added: (window as any).__added }));
        const unsaid = s0.beats.filter((bi) => said.filter((x) => x.bi === bi).length !== 1);
        const lacking = s0.beats.flatMap((bi) => {
          const before = new Set(s0.beats.filter((k) => k < bi).flatMap((k) => settled[k]));
          const text = said.find((x) => x.bi === bi)?.text ?? "";
          return settled[bi].filter((w) => !before.has(w) && !text.includes(w)).map((w) => `beat ${bi}: ${JSON.stringify(w)}`);
        });
        const early = said.flatMap((x) => numbers(x.text).filter((n) => !x.now.some((d) => numbers(d).includes(n))).map((n) => `${n} in ${JSON.stringify(x.text)}`));
        check("playing, every beat of the first scene is said, once", unsaid.length === 0 && said.length === s0.beats.length, said.map((x) => JSON.stringify(x.text)).join(" / "));
        check("each says every string its beat draws once settled", lacking.length === 0, lacking.slice(0, 4).join(", ") || `${s0.beats.length} beats`);
        check("each is said once its numbers are drawn, never on the way up", early.length === 0, early.join(", ") || `${said.length} said`);
        check("moving on, the region only grows: nothing a reader is on is taken away", grown.removed === 0 && grown.added > 0, `${grown.added} added, ${grown.removed} removed`);
        await page.keyboard.press("r");
        await page.waitForFunction(() => (window as any).__said.filter((x: any) => x.text && x.bi === 0).length >= 2, null, { timeout: 30_000, polling: 100 }).catch(() => {});
        const again: Said[] = await page.evaluate(() => (window as any).__said);
        const cleared = again.findIndex((x, i) => i >= said.length && !x.text) >= 0;
        check("after a replay, the live region is cleared and the first beat is said again", cleared && again.filter((x) => x.text && x.bi === 0).length === 2, `${again.filter((x) => x.bi === 0).length} times`);
      } finally {
        await page.close().catch(() => {});
      }
    },

    async (check) => {
      const page = await openStory(browser, "frame=&nosound=1&rm=0", sample, { width: 1280, height: 720 });
      try {
        await page.evaluate(listen);
        await page.click("#play-start");
        await page.waitForFunction(() => (window as any).__said.some((x: any) => x.text), null, { timeout: 30_000, polling: 50 });
        const before: Said[] = await page.evaluate(() => (window as any).__said.filter((x: any) => x.text));
        await page.setViewportSize({ width: 540, height: 960 });
        await page.waitForFunction(() => (window as any).story.shape === "portrait", null, { timeout: 30_000 });
        const bi: number = await page.evaluate(() => (window as any).story.beatAt((window as any).story.position()));
        await page.waitForFunction((bi) => (window as any).story.beatAt((window as any).story.position()) > bi, bi, { timeout: 30_000, polling: 50 });
        const after: Said[] = await page.evaluate(() => (window as any).__said.filter((x: any) => x.text));
        const twice = after.filter((x, i) => after.findIndex((y) => y.text === x.text) !== i);
        check("a window turned across square goes on without saying a beat twice", before.length > 0 && twice.length === 0, twice.length ? show(twice.map((x) => x.text)) : `${after.length} said`);
      } finally {
        await page.close().catch(() => {});
      }
    },

    async (check) => {
      const wrapper = join(scratch, "framed.html");
      writeFileSync(wrapper, `<!doctype html><title>framed</title><iframe id="f" src="${pathToFileURL(DIST).href}?nosound=1&frame=portrait" width="540" height="960"></iframe>`);
      const page = await browser.newPage({ viewport: { width: 600, height: 1000 } });
      try {
        await page.addInitScript((r) => ((window as any).__recap = r), sample);
        await page.goto(pathToFileURL(wrapper).href);
        const f = page.frameLocator("#f");
        await page.waitForFunction(() => document.querySelector("iframe")?.contentDocument !== undefined, null, { timeout: 10_000 });
        let inner = page.frames().find((x) => x !== page.mainFrame());
        for (let k = 0; !inner && k < 150; k++) {
          await page.waitForTimeout(100);
          inner = page.frames().find((x) => x !== page.mainFrame());
        }
        if (!inner) {
          check("framed in another page, as on the home page, nothing is said aloud and the text stays", false, "iframe did not attach");
          return;
        }
        await inner.waitForFunction(() => !!(window as any).story, null, { timeout: 30_000 });
        await f.locator("#play-start").click();
        await inner.waitForFunction(() => !!(window as any).story && (window as any).story.position() > (window as any).story.beats[2].end, null, { timeout: 60_000, polling: 100 });
        const live = (await f.locator("#story-live").textContent()) ?? "";
        const region = (await f.locator("#story-words").textContent()) ?? "";
        check("framed in another page, as on the home page, nothing is said aloud and the text stays", live === "" && region.includes("Your sky"), `live ${JSON.stringify(live)}, region ${region.length} characters`);
      } finally {
        await page.close().catch(() => {});
      }
    },

    async (check) => {
      const page = await openStory(browser, "paused=1&nosound=1", sample, { width: 540, height: 960 });
      try {
        const settled = await settledDrawn(page);
        const titles: string[] = await page.evaluate(() => (window as any).story.scenes.map((s: any) => s.title));
        const box = (await page.locator("#read-btn").boundingBox()) ?? { width: 0, height: 0 };
        await page.keyboard.press(TAB);
        const first = await page.evaluate(() => document.activeElement?.id);
        const focused = await page.locator("#read-btn").evaluate((b) => ({ ...b.getBoundingClientRect().toJSON(), clip: getComputedStyle(b).clipPath }));
        check("Read as text is the first Tab stop, out of sight until then", first === "read-btn" && box.width <= 1 && box.height <= 1, `${first}, ${box.width} × ${box.height} before`);
        check("focused, it shows at its full size, unclipped", focused.width >= 60 && focused.height >= 24 && focused.clip === "none", `${Math.round(focused.width)} × ${Math.round(focused.height)}, clip-path ${focused.clip}`);
        const quietly = await page.locator("#read-btn").evaluate((b) => {
          (b as HTMLElement).blur();
          (b as HTMLElement).focus({ focusVisible: false } as FocusOptions);
          const r = b.getBoundingClientRect();
          return { w: r.width, visible: b.matches(":focus-visible") };
        });
        check("focused by a screen reader's cursor (no focus ring), it shows too", quietly.w >= 60, `${Math.round(quietly.w)} px wide, focus-visible ${quietly.visible}`);
        await page.keyboard.press("Enter");
        const state = await page.evaluate(() => ({ modal: document.getElementById("text-view")!.matches(":modal"), focus: document.activeElement?.id }));
        check("it opens a modal dialog with focus on its body", state.modal && state.focus === "text-view-body", JSON.stringify(state));
        const text = (await page.locator("#text-view").textContent()) ?? "";
        const lacking = [...titles, ...settled.flat()].filter((w) => !text.includes(w));
        check("it holds every scene's title and every string each beat draws once settled", lacking.length === 0, lacking.length ? show(lacking) : `${titles.length} scenes, ${settled.flat().length} strings`);
        await frame(page);
        const top = () => page.locator("#text-view-body").evaluate((b) => b.scrollTop);
        const scrollAfter = async (key: string, prev: number) => {
          await page.keyboard.press(key);
          const moved = await page
            .waitForFunction(
              (p) => (document.getElementById("text-view-body")?.scrollTop ?? 0) > p,
              prev,
              { timeout: 5000, polling: 50 },
            )
            .then(() => true, () => false);
          if (moved) {
            await page.evaluate(() => {
              const w = window as any;
              w.__scrollLast = document.getElementById("text-view-body")?.scrollTop ?? 0;
              w.__scrollStill = performance.now();
            });
            await page
              .waitForFunction(
                () => {
                  const el = document.getElementById("text-view-body");
                  if (!el) return true;
                  const w = window as any;
                  const now = el.scrollTop;
                  if (w.__scrollLast !== now) {
                    w.__scrollLast = now;
                    w.__scrollStill = performance.now();
                    return false;
                  }
                  return performance.now() - w.__scrollStill >= 150;
                },
                null,
                { timeout: 5000, polling: 50 },
              )
              .catch(() => {});
          }
          return top();
        };
        const paged = await scrollAfter("PageDown", 0);
        const arrowed = await scrollAfter("ArrowDown", paged);
        const spaced = await scrollAfter(" ", arrowed);
        check("its body scrolls from the keyboard: Page Down, ↓ and Space", paged > 0 && arrowed > paged && spaced > arrowed && (await page.locator("#text-view").isVisible()), `${paged}, ${arrowed}, ${spaced} px`);
        const stops: string[] = [];
        for (let k = 0; k < 6; k++) {
          await page.keyboard.press(TAB);
          stops.push(await page.evaluate(() => (document.activeElement && document.getElementById("text-view")!.contains(document.activeElement) ? "in" : document.activeElement?.className || document.activeElement?.tagName) ?? "none"));
        }
        const stage = (await page.locator("#stage").boundingBox())!;
        for (const [fx, fy] of [[0.5, 0.025], [0.98, 0.5]]) await page.mouse.click(stage.x + stage.width * fx, stage.y + stage.height * fy);
        await page.waitForTimeout(300);
        await frame(page);
        const still = await page.evaluate(() => ({ playing: (window as any).story.playing(), inert: !document.getElementById("hide")!.matches(":focus") }));
        check("focus stays in the dialog and the story stays paused, even after clicks behind it", stops.every((s) => s === "in" || s === "BODY" || s === "none") && !still.playing, `${stops.join(", ")}; ${still.playing ? "playing" : "paused"}`);
        const named = (t: string) => projectNames.filter((l) => t.includes(l));
        const shown = named((await page.locator("#text-view").textContent()) ?? "");
        await page.evaluate(() => {
          const box = document.getElementById("hide") as HTMLInputElement;
          box.checked = true;
          box.dispatchEvent(new Event("change"));
        });
        const hidden = (await page.locator("#text-view").textContent()) ?? "";
        check("open, it follows Hide personal text", shown.length > 0 && named(hidden).length === 0 && hidden.includes("Project A"), `${shown.length} names before, ${named(hidden).length} after`);
        await page.keyboard.press("Escape");
        await page
          .waitForFunction(
            () => !(document.getElementById("text-view") as HTMLDialogElement).open && document.activeElement?.id === "read-btn",
            null,
            { timeout: 5000, polling: 50 },
          )
          .catch(() => {});
        const after = await page.evaluate(() => ({ open: (document.getElementById("text-view") as HTMLDialogElement).open, focus: document.activeElement?.id }));
        check("Escape closes it and gives focus back", !after.open && after.focus === "read-btn", JSON.stringify(after));
      } finally {
        await page.close().catch(() => {});
      }
    },

    async (check) => {
      const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
      try {
        await page.addInitScript(recordWebGL);
        await page.addInitScript(() => {
          const get = HTMLCanvasElement.prototype.getContext;
          HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
            return kind === "webgl2" ? null : (get as any).call(this, kind, ...rest);
          } as typeof get;
        });
        await page.addInitScript((r) => ((window as any).__recap = r), sample);
        await page.goto(`file://${DIST}?nosound=1&frame=portrait`);
        await page.waitForSelector("#read-btn.shown", { timeout: 30_000 });
        const error = (await page.locator(".error").textContent()) ?? "";
        const named = (t: string) => projectNames.filter((l) => t.includes(l));
        const before = named((await page.locator("#story-words").textContent()) ?? "");
        await page.keyboard.press("h");
        const region = (await page.locator("#story-words").textContent()) ?? "";
        await page.locator("#read-btn").click();
        const text = (await page.locator("#text-view").textContent()) ?? "";
        check("with no WebGL2, the button shows and the text version opens", text.includes("Your sky") && text.includes("The card") && /WebGL2/.test(error), `${error}; ${text.length} characters`);
        check("with no WebGL2, the text follows Hide personal text", before.length > 0 && named(region).length === 0 && named(text).length === 0 && text.includes("Project A"), `${before.length} names before H, ${named(region).length} in the region and ${named(text).length} in the text after`);
      } finally {
        await page.close().catch(() => {});
      }
    },

    async (check) => {
      const gaps: string[] = [];
      for (const [name, recap] of [["sample", sample], ["full-coverage", full]] as const)
        for (const frameName of ["portrait", "wide"]) {
          const page = await openStory(browser, `paused=1&nosound=1&frame=${frameName}`, recap, frameName === "wide" ? { width: 1280, height: 720 } : { width: 540, height: 960 });
          try {
            const words: { id: string; items: string[] }[] = await page.evaluate(() => {
              const s = (window as any).story;
              return s.beats.map((b: any, bi: number) => ({ id: b.id, items: s.words(bi) }));
            });
            for (const b of words) {
              for (const s of b.items) if (/^Drawn from/.test(s) && !/\.$/.test(s)) gaps.push(`${name} ${frameName} ${b.id}: ${JSON.stringify(s)}`);
              if (b.id === "card") for (const n of cardNumbers(contextOf(recap as never))) if (!b.items.includes(n.label)) gaps.push(`${name} ${frameName} card: ${JSON.stringify(n.label)} not whole`);
            }
          } finally {
            await page.close().catch(() => {});
          }
        }
      check("a sentence wrapped onto two lines is read whole: the constellation's provenance and the card's labels", gaps.length === 0, gaps.slice(0, 4).join(", ") || "sample and full coverage, both shapes");
    },

    async (check) => {
      const file = join(scratch, "story.html");
      writePage(readFileSync(DIST, "utf8"), { reading: { state: "reading", writtenAt: Date.now(), homes: { claude: 3, codex: 2 } } }, file);
      const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
      try {
        await page.goto(pathToFileURL(file).href);
        await page.waitForFunction(() => !!(window as any).reading?.firstFrameAt, null, { timeout: 30_000 });
        await frame(page);
        const btn = await page.locator("#read-btn").isHidden();
        const label = (await page.locator("canvas#story").getAttribute("aria-label")) ?? "";
        check("while reading, there is no text version to offer, and the canvas says what it is reading", btn && /Reading 5 agent homes/.test(label), `${btn ? "no button" : "a button"}; ${JSON.stringify(label)}`);
      } finally {
        await page.close().catch(() => {});
      }
    },

    ...([false, true] as const).map((paused) => async (check: CheckFn) => {
      const when = paused ? "paused" : "playing";
      const page = await openStory(browser, "nosound=1&rm=0", sample, { width: 540, height: 960 });
      try {
        const projects: number = await page.evaluate(() => (window as any).story.beats.find((b: any) => b.id === "projects").start);
        await page.goto(page.url().replace("nosound=1", `nosound=1&t=${projects}`));
        await page.waitForFunction(() => !!(window as any).story);
        await page.evaluate(listen);
        await page.waitForFunction((names) => names.some((n: string) => (document.getElementById("story-live")!.textContent ?? "").includes(n)), projectNames, { timeout: 30_000, polling: 50 });
        if (paused) await page.keyboard.press("Space");
        const before = await page.evaluate(() => (window as any).__said.length);
        await page.keyboard.press("h");
        const now = (await page.locator("#story-live").textContent()) ?? "";
        await frame(page);
        await page.waitForTimeout(1500);
        const later: Said[] = (await page.evaluate(() => (window as any).__said)).slice(before);
        const tree = (await heard(page)).join("\n");
        const region = (await page.locator("#story-words").textContent()) ?? "";
        const leaks = [
          ...projectNames.filter((n) => now.includes(n)).map((n) => `live at once: ${n}`),
          ...later.flatMap((x) => projectNames.filter((n) => x.text.includes(n)).map((n) => `said again: ${n}`)),
          ...projectNames.filter((n) => tree.includes(n)).map((n) => `tree: ${n}`),
          ...projectNames.filter((n) => region.includes(n)).map((n) => `region: ${n}`),
        ];
        check(`${when}, H takes a project's name just said out of the live region and the tree at once, and never says it again`, leaks.length === 0 && (await page.isChecked("#hide")), leaks.slice(0, 4).join(", ") || `${projectNames.length} names gone`);
      } finally {
        await page.close().catch(() => {});
      }
    }),

    ...([false, true] as const).map((paused) => async (check: CheckFn) => {
      const when = paused ? "paused" : "playing";
      const file = join(scratch, `notes-${when}.html`);
      const identity = { generatedAt: sample.generatedAt, hash: `access-${when}` };
      const notes = syntheticInsights(sample, identity.hash);
      const write = (insights: unknown) => writePage(readFileSync(DIST, "utf8"), { recap: sample, recapIdentity: identity, insights }, file);
      write({ state: "ready", data: notes });
      const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
      try {
        await page.goto(`${pathToFileURL(file).href}?nosound=1&frame=portrait`);
        await page.waitForFunction(() => !!(window as any).story);
        const ship: { start: number; note: string } = await page.evaluate(() => {
          const s = (window as any).story;
          const bi = s.beats.findIndex((b: any) => b.id === "ship");
          return { start: s.beats[bi].start, note: "" };
        });
        const line = (notes.scenes as any).built?.text as string;
        await page.goto(`${pathToFileURL(file).href}?nosound=1&frame=portrait&t=${ship.start}`);
        await page.waitForFunction(() => !!(window as any).story);
        await page.evaluate(listen);
        const heardNote = await page.waitForFunction((line) => (document.getElementById("story-live")!.textContent ?? "").includes(line), line, { timeout: 30_000, polling: 50 }).then(() => true, () => false);
        if (paused) await page.keyboard.press("Space");
        const before = await page.evaluate(() => (window as any).__said.length);
        write({ state: "none" });
        await page.waitForFunction(() => (window as any).story.notesAt((window as any).story.durationMs) === null, null, { timeout: 30_000, polling: 20 });
        const now = (await page.locator("#story-live").textContent()) ?? "";
        await page.waitForTimeout(1500);
        const later: Said[] = (await page.evaluate(() => (window as any).__said)).slice(before);
        const tree = (await heard(page)).join("\n");
        const leaks = [now.includes(line) ? "live at once" : "", later.some((x) => x.text.includes(line)) ? "said again" : "", tree.includes(line) ? "tree" : ""].filter(Boolean);
        check(`${when}, notes turned off take a note just said out of the live region and the tree at once, and never say it again`, heardNote && leaks.length === 0, heardNote ? leaks.join(", ") || "gone" : `the note was never said: ${JSON.stringify(line)}`);
      } finally {
        await page.close().catch(() => {});
      }
    }),

    async (check) => {
      const page = await openStory(browser, "paused=1&nosound=1&t=999999", sample, { width: 1440, height: 900 });
      try {
        await page.locator("#card-shape").waitFor({ state: "visible" });
        const initial = await page.evaluate(() => {
          const group = document.getElementById("card-shape")!;
          const radios = [...group.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
          const boxes = radios.map((r) => {
            const b = r.getBoundingClientRect();
            const cs = getComputedStyle(r);
            return { shape: r.dataset.cardShape, checked: r.getAttribute("aria-checked"), tab: r.tabIndex, w: b.width, h: b.height, top: b.top, border: cs.borderTopStyle, bg: cs.backgroundColor };
          });
          return {
            role: group.getAttribute("role"),
            label: group.getAttribute("aria-label"),
            pos: (window as any).story.position(),
            dur: (window as any).story.durationMs,
            boxes,
          };
        });
        const oneRow = initial.boxes.length === 3 && initial.boxes.every((b) => Math.abs(b.top - initial.boxes[0].top) <= 2);
        const touchOk = initial.boxes.every((b) => b.w >= 24 && b.h >= 24);
        const frameless = initial.boxes.every((b) => b.border === "none" && (b.bg === "rgba(0, 0, 0, 0)" || b.bg === "transparent"));
        const roving = initial.boxes.map((b) => `${b.shape}:${b.checked}:${b.tab}`).join(",");
        check(
          "the card-shape picker is a frameless radiogroup with roving tabindex and >= 24 × 24 px targets",
          initial.role === "radiogroup" && !!initial.label && oneRow && touchOk && frameless && roving === "wide:true:0,feed:false:-1,story:false:-1",
          `${initial.role} "${initial.label}", ${roving}`,
        );

        await page.locator('#card-shape [data-card-shape="wide"]').focus();
        await page.keyboard.press("ArrowRight");
        await page.waitForFunction(() => {
          const img = document.getElementById("card-preview-img") as HTMLImageElement | null;
          return !!img && img.dataset.previewShape === "feed" && img.complete && img.naturalWidth === 1080 && img.naturalHeight === 1350;
        }, null, { timeout: 10_000 });
        await frame(page);
        const afterRight = await page.evaluate(() => {
          const active = document.activeElement as HTMLElement | null;
          const cs = active ? getComputedStyle(active) : null;
          return {
            focused: active?.dataset.cardShape ?? "",
            checked: active?.getAttribute("aria-checked") ?? "",
            outline: cs ? `${cs.outlineStyle} ${cs.outlineWidth}` : "none",
            pos: (window as any).story.position(),
            dur: (window as any).story.durationMs,
            announced: document.getElementById("card-shape-status")?.textContent ?? "",
            alt: document.getElementById("card-preview-img")?.getAttribute("alt") ?? "",
          };
        });
        await page.keyboard.press("ArrowRight");
        await page.waitForFunction(() => {
          const img = document.getElementById("card-preview-img") as HTMLImageElement | null;
          return !!img && img.dataset.previewShape === "story" && img.complete && img.naturalWidth === 1080 && img.naturalHeight === 1920;
        }, null, { timeout: 10_000 });
        await page.keyboard.press("ArrowLeft");
        await page.waitForFunction(() => document.querySelector('#card-shape [data-card-shape="feed"]')?.getAttribute("aria-checked") === "true", null, { timeout: 5000 });
        const afterLeft = await page.evaluate(() => ({
          focused: (document.activeElement as HTMLElement | null)?.dataset.cardShape ?? "",
          pos: (window as any).story.position(),
          dur: (window as any).story.durationMs,
          announced: document.getElementById("card-shape-status")?.textContent ?? "",
        }));
        const altLeaks = projectNames.filter((n) => afterRight.alt.includes(n));
        check(
          "arrow keys move the card-shape radio selection without skipping scenes, show focus and announce the shape",
          afterRight.focused === "feed" &&
            afterRight.checked === "true" &&
            !afterRight.outline.startsWith("none") &&
            afterRight.pos === afterRight.dur &&
            afterRight.announced.includes("Feed 4:5") &&
            afterLeft.focused === "feed" &&
            afterLeft.pos === afterLeft.dur &&
            altLeaks.length === 0,
          `${afterRight.focused}, outline ${afterRight.outline}, announced ${JSON.stringify(afterRight.announced)}`,
        );

        await page.keyboard.press("Escape");
        const closed = await page.evaluate(() => ({
          preview: (document.getElementById("card-preview") as HTMLDialogElement).open,
          shape: (window as any).story.cardShape(),
          focused: (document.activeElement as HTMLElement | null)?.dataset.cardShape ?? document.activeElement?.id ?? document.activeElement?.tagName ?? "",
        }));
        check(
          "Escape closes the card preview, keeps the selected shape, and returns focus to its radio",
          !closed.preview && closed.shape === "feed" && closed.focused === "feed",
          JSON.stringify(closed),
        );

        await page.locator('#card-shape [data-card-shape="feed"]').click();
        await page.waitForFunction(() => (document.getElementById("card-preview") as HTMLDialogElement).open, null, { timeout: 5000 });
        const modalInfo = await page.evaluate(() => {
          const dlg = document.getElementById("card-preview") as HTMLDialogElement;
          return {
            modal: dlg.matches(":modal"),
            label: dlg.getAttribute("aria-label") ?? "",
            focused: (document.activeElement as HTMLElement | null)?.dataset.cardShape ?? "",
          };
        });
        const tabStops: string[] = [];
        let escapedDialog = false;
        for (let i = 0; i < 8; i++) {
          await page.keyboard.press(TAB);
          const cur = await page.evaluate(() => {
            const dlg = document.getElementById("card-preview")!;
            const el = document.activeElement as HTMLElement | null;
            return { inside: !!el && dlg.contains(el), id: el?.dataset.cardShape ? `radio:${el.dataset.cardShape}` : el?.id || el?.tagName || "" };
          });
          if (!cur.inside) escapedDialog = true;
          tabStops.push(cur.id);
        }
        const leakedBg = tabStops.some((id) => ["read-btn", "mute", "fullscreen", "hide", "cmd"].includes(id));
        const leakedInactiveRadio = tabStops.some((id) => id === "radio:wide" || id === "radio:story");
        check(
          "the card preview is a modal dialog with a named Close button that traps Tab inside its controls and keeps page chrome inert",
          modalInfo.modal &&
            modalInfo.label === "Card preview" &&
            modalInfo.focused === "feed" &&
            !escapedDialog &&
            !leakedBg &&
            !leakedInactiveRadio &&
            tabStops.includes("card-preview-close") &&
            tabStops.includes("copy") &&
            tabStops.includes("replay"),
          `${JSON.stringify(modalInfo)}, stops: ${tabStops.join(" -> ")}`,
        );

        await page.locator("#copy").focus();
        await page.keyboard.press("Escape");
        const escFromCopy = await page.evaluate(() => ({
          open: (document.getElementById("card-preview") as HTMLDialogElement).open,
          focused: (document.activeElement as HTMLElement | null)?.dataset.cardShape ?? document.activeElement?.id ?? document.activeElement?.tagName ?? "",
        }));
        await page.locator('#card-shape [data-card-shape="feed"]').click();
        await page.waitForFunction(() => (document.getElementById("card-preview") as HTMLDialogElement).open, null, { timeout: 5000 });
        await page.locator("#card-preview-close").click();
        const afterCloseBtn = await page.evaluate(() => ({
          open: (document.getElementById("card-preview") as HTMLDialogElement).open,
          focused: (document.activeElement as HTMLElement | null)?.dataset.cardShape ?? document.activeElement?.id ?? document.activeElement?.tagName ?? "",
        }));
        await page.locator('#card-shape [data-card-shape="feed"]').click();
        await page.waitForFunction(() => (document.getElementById("card-preview") as HTMLDialogElement).open, null, { timeout: 5000 });
        const frameRect = (await page.locator("#card-frame").boundingBox())!;
        await page.mouse.click(frameRect.x + 8, frameRect.y + 8);
        const afterBackdrop = await page.evaluate(() => ({
          open: (document.getElementById("card-preview") as HTMLDialogElement).open,
          focused: (document.activeElement as HTMLElement | null)?.dataset.cardShape ?? document.activeElement?.id ?? document.activeElement?.tagName ?? "",
        }));
        check(
          "Escape, Close button and backdrop click all dismiss the preview and restore focus to the selected radio",
          !escFromCopy.open && escFromCopy.focused === "feed" && !afterCloseBtn.open && afterCloseBtn.focused === "feed" && !afterBackdrop.open && afterBackdrop.focused === "feed",
          `esc=${JSON.stringify(escFromCopy)}, close=${JSON.stringify(afterCloseBtn)}, backdrop=${JSON.stringify(afterBackdrop)}`,
        );

        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForFunction(() => (window as any).story.shape === "portrait", null, { timeout: 10_000 });
        await page.locator("#card-shape").waitFor({ state: "visible" });
        const phone = await page.evaluate(() => {
          const radios = [...document.querySelectorAll<HTMLButtonElement>('#card-shape [role="radio"]')];
          const boxes = radios.map((r) => r.getBoundingClientRect());
          const sr = document.getElementById("stage")!.getBoundingClientRect();
          return {
            shape: (window as any).story.cardShape(),
            oneRow: boxes.every((b) => Math.abs(b.top - boxes[0].top) <= 2),
            fits: boxes.every((b) => b.left >= sr.left && b.right <= sr.right),
            touch: boxes.every((b) => b.width >= 24 && b.height >= 24),
          };
        });
        check("on a 390 px phone the shape picker keeps its session selection on one row with >= 24 × 24 px targets", phone.shape === "feed" && phone.oneRow && phone.fits && phone.touch, JSON.stringify(phone));

        await page.locator("#replay").focus();
        await page.keyboard.press("Enter");
        const afterReplayFocus = await page.evaluate(() => ({
          id: document.activeElement?.id || document.activeElement?.tagName || "",
          pos: Math.round((window as any).story.position()),
        }));
        check("activating Replay from the keyboard moves focus to the pause control instead of dropping to body", afterReplayFocus.id === "playmark" && afterReplayFocus.pos < 500, JSON.stringify(afterReplayFocus));
      } finally {
        await page.close().catch(() => {});
      }
    },
  ];

  if (against) {
    tasks.push(async (check) => {
      const differ: string[] = [];
      for (const [query, view] of [
        ["paused=1&nosound=1&t=6000", { width: 540, height: 960 }],
        ["paused=1&nosound=1&t=66000", { width: 540, height: 960 }],
        ["paused=1&nosound=1&frame=wide&t=30000", { width: 1280, height: 720 }],
      ] as const) {
        const shots: Buffer[] = [];
        for (const file of [DIST, resolve(against)]) {
          const page = await browser.newPage({ viewport: view, deviceScaleFactor: 1 });
          try {
            await page.addInitScript((r) => ((window as any).__recap = r), full);
            await page.goto(`file://${file}?${query.includes("frame") ? query : `${query}&frame=portrait`}`);
            await page.waitForFunction(() => !!(window as any).story);
            await page.waitForFunction(() => {
              const hint = document.getElementById("hint");
              return !hint || hint.hidden;
            }, null, { timeout: 15_000, polling: 100 });
            await frame(page);
            shots.push(await page.locator("#stage").screenshot());
          } finally {
            await page.close().catch(() => {});
          }
        }
        if (!shots[0].equals(shots[1])) differ.push(query);
      }
      check("the stage, controls and all, looks exactly as the other build's", differ.length === 0, differ.join(", ") || "3 of 3 identical");
    });
  }

  const byTask: CheckResult[][] = tasks.map(() => []);
  const workers = useWebkit ? 1 : Math.min(4, Math.max(1, availableParallelism()));
  let nextTask = 0;
  await Promise.all(
    Array.from({ length: Math.min(workers, tasks.length) }, async () => {
      while (true) {
        const i = nextTask++;
        if (i >= tasks.length) return;
        const slot = byTask[i];
        await tasks[i]((name, ok, detail = "") => slot.push({ name, ok, detail }));
      }
    }),
  );
  for (const slot of byTask) {
    for (const r of slot) {
      results.push(r);
      console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name}${r.detail ? `: ${r.detail}` : ""}`);
    }
  }
} finally {
  await browser.close();
  rmSync(scratch, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} pass${useWebkit ? " (WebKit)" : ""}`);
process.exit(failed ? 1 : 0);
