// node share-link/scripts/check-home.mjs URL [--out DIR] [--only chromium,firefox,webkit]
// The home page in headless Chromium, Firefox and WebKit (Playwright from story/), one browser at a
// time, at 1440 × 900 and 390 × 844: the headline is set in Instrument Serif, the sky draws frames
// that move, the visitor's name lands under its constellation, the words keep their contrast over
// the sky, there is no horizontal scroll, a hidden tab stops drawing, reduced motion holds one still
// sky, and with WebGL switched off the page still stands. Every policy violation, page error,
// console error and request off the page's host is a failure. Screenshots and report.json go to
// DIR (~/.cache/agent-wrapped/home-ship by default). Exits 1 when a check fails.

import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const val = (f, d) => (args.includes(f) ? args[args.indexOf(f) + 1] : d);
const url = args.find((a) => /^https?:/.test(a));
if (!url) {
  console.error("usage: node share-link/scripts/check-home.mjs URL [--out DIR] [--only chromium,firefox,webkit]");
  process.exit(2);
}
const out = resolve(val("--out", join(homedir(), ".cache/agent-wrapped/home-ship")));
const only = val("--only", "chromium,firefox,webkit").split(",");
const pw = createRequire(join(REPO, "story/package.json"))("playwright");
const host = new URL(url).host;

const SIZES = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
};
/**
 * The sky's clock advances at most 50 ms a frame (home/sky/sky.ts), so where a browser draws on the
 * CPU it runs slower than the wall clock; the checks wait on the sky's own state, never on time.
 */
const NAMED_WAIT_MS = 180_000;

const report = { url, at: new Date().toISOString(), engines: {} };
let failed = 0;

function decodePng(buf) {
  let p = 8, width = 0, height = 0, type = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), kind = buf.toString("ascii", p + 4, p + 8), body = buf.subarray(p + 8, p + 8 + len);
    if (kind === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      type = body[9];
      if (body[8] !== 8 || body[12] !== 0 || (type !== 2 && type !== 6)) throw new Error("unexpected PNG format");
    } else if (kind === "IDAT") idat.push(body);
    p += 12 + len;
  }
  const bpp = type === 6 ? 4 : 3, stride = width * bpp, raw = inflateSync(Buffer.concat(idat));
  const px = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), row = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[row + x - bpp] : 0, b = y ? px[row - stride + x] : 0, c = x >= bpp && y ? px[row - stride + x - bpp] : 0;
      const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
      const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      px[row + x] = (src[x] + pred) & 255;
    }
  }
  return { width, height, bpp, px };
}
const lin = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const luminance = (r, g, b) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const hexLum = (hex) => luminance(...[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)));
const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

/** Pixels brighter than the ground, and the 95th-percentile luminance inside each rect, of a CSS-scale screenshot. */
function measure(png, rects = []) {
  const { width, height, bpp, px } = decodePng(png);
  let bright = 0;
  for (let i = 0; i < width * height; i++) if (px[i * bpp] + px[i * bpp + 1] + px[i * bpp + 2] > 150) bright++;
  const p95 = rects.map((r) => {
    const ls = [];
    for (let y = Math.max(0, Math.floor(r.y)); y < Math.min(height, Math.ceil(r.y + r.h)); y++)
      for (let x = Math.max(0, Math.floor(r.x)); x < Math.min(width, Math.ceil(r.x + r.w)); x++) {
        const i = (y * width + x) * bpp;
        ls.push(luminance(px[i], px[i + 1], px[i + 2]));
      }
    ls.sort((a, b) => a - b);
    return ls.length ? ls[Math.floor(ls.length * 0.95)] : 0;
  });
  return { bright, p95, px, width, height, bpp };
}
/** Whether two decoded screenshots are the same image, byte for byte. */
const identical = (a, b) => a.width === b.width && a.height === b.height && a.px.equals(b.px);
function differing(a, b) {
  if (a.width !== b.width || a.height !== b.height) return Infinity;
  let n = 0;
  for (let i = 0; i < a.px.length; i += a.bpp) if (Math.abs(a.px[i] - b.px[i]) + Math.abs(a.px[i + 1] - b.px[i + 1]) + Math.abs(a.px[i + 2] - b.px[i + 2]) > 24) n++;
  return n;
}

/** No error, no violation of the page's own, and no more excused console lines than excused violations. */
const clean = (r) => r.errors.length === 0 && (r.csp ?? []).length === 0 && (r.harnessConsole ?? 0) <= (r.harnessViolations ?? 0);

function check(r, name, ok, detail) {
  r.checks.push({ name, ok: Boolean(ok), detail });
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${r.label}: ${name}${detail === undefined ? "" : ` (${typeof detail === "string" ? detail : JSON.stringify(detail)})`}`);
}

async function openPage(browser, opts, r, path = "?stats", base = url) {
  const context = await browser.newContext(opts);
  const home = new URL(base).host;
  const webkit = browser.browserType().name() === "webkit";
  // The page's own policy, with 'report-sample' added to style-src on the way in, so a refused style
  // is reported with its first 40 characters. The keyword changes what a report says, never what is
  // enforced. A redirect is never followed here: the browser is left to fetch it again and follow it
  // itself (WebKit cannot be handed a 3xx), so a hop to another host is a request the run reports.
  await context.route("**/*", async (route) => {
    if (route.request().resourceType() !== "document") return route.continue();
    const res = await route.fetch({ maxRedirects: 0 });
    if (res.status() >= 300 && res.status() < 400) return route.continue();
    const headers = res.headers();
    if (headers["content-security-policy"]) headers["content-security-policy"] = headers["content-security-policy"].replace(/(style-src [^;]+)/, "$1 'report-sample'");
    return route.fulfill({ response: res, headers });
  });
  await context.addInitScript(({ webkit, sample }) => {
    window.__csp = [];
    window.__harnessCsp = 0;
    window.__excusable = 0;
    // Only WebKit's screenshot style is the harness's: while a shot is taken, one inline <style>
    // whose whole text is Playwright's "body {}". A second one in the same shot is the page's.
    const harness = (e) => webkit && window.__shooting && window.__excusable > 0 && e.violatedDirective === "style-src-elem" && e.blockedURI === "inline" && e.sample === sample && window.__excusable--;
    document.addEventListener("securitypolicyviolation", (e) => (harness(e) ? window.__harnessCsp++ : window.__csp.push(`${e.violatedDirective} ${e.blockedURI} ${e.sample}`.trim())));
  }, { webkit, sample: HARNESS_STYLE });
  const page = await context.newPage();
  page.on("pageerror", (e) => r.errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    if (webkit && r.shooting && m.text().startsWith(HARNESS_CONSOLE)) r.harnessConsole = (r.harnessConsole ?? 0) + 1;
    else r.errors.push(`console: ${m.text().slice(0, 240)}`);
  });
  page.on("request", (q) => {
    const u = new URL(q.url());
    if (!["data:", "blob:", "about:"].includes(u.protocol) && u.host !== home) r.errors.push(`off-host: ${q.url()}`);
  });
  const t0 = Date.now();
  await page.goto(base + path, { waitUntil: "load" }).catch((e) => r.errors.push(`navigation: ${e.message.split("\n")[0]}`));
  const at = async (s) => {
    const wait = s * 1000 - (Date.now() - t0);
    if (wait > 0) await page.waitForTimeout(wait);
  };
  return { context, page, at };
}

// Playwright's WebKit appends <style>body {}</style> for one layout while it takes a screenshot
// (screenshotter.ts, inPagePrepareForScreenshots, when the browser asks to sync animations), which
// the page's policy rightly refuses. In WebKit, while a shot is taken, that one violation, known by
// its sample, is counted apart (report.json, harnessViolations), and as many of its console lines
// (harnessConsole); anything else, in any browser, at any time, is the page's and fails the run.
// runHarnessGuard proves a page's own style refused during a shot is still caught.
const HARNESS_STYLE = "body {}";
const HARNESS_CONSOLE = "Refused to apply a stylesheet because its hash, its nonce, or 'unsafe-inline' does not appear in the style-src directive";
/** One screenshot, during which one "body {}" violation may be excused; `pageStyle` adds a style of the page's own first. */
async function shoot(page, r, opts, pageStyle = null) {
  r.shooting = (r.shooting ?? 0) + 1;
  await page.evaluate((pageStyle) => {
    window.__shooting = true;
    window.__excusable = 1;
    if (pageStyle !== null) {
      const s = document.createElement("style");
      s.textContent = pageStyle;
      document.head.append(s);
    }
  }, pageStyle);
  try {
    return await page.screenshot({ caret: "initial", ...opts });
  } finally {
    await page.waitForTimeout(150);
    await page.evaluate(() => ((window.__shooting = false), (window.__excusable = 0)));
    r.shooting--;
  }
}

/** A screenshot of the sky alone: the words hidden through the style object, which the policy allows. */
async function skyShot(page, r, path) {
  await page.evaluate(() => {
    for (const el of document.querySelectorAll("main,header")) el.style.visibility = "hidden";
  });
  const png = await shoot(page, r, { scale: "css", path });
  await page.evaluate(() => {
    for (const el of document.querySelectorAll("main,header")) el.style.visibility = "";
  });
  return png;
}

const rectsOf = (page, sels) =>
  page.evaluate((s) => s.map((q) => { const e = document.querySelector(q); const b = e.getBoundingClientRect(); return { q, x: b.left, y: b.top, w: b.width, h: b.height, color: getComputedStyle(e).color }; }), sels);
const rgbLum = (css) => luminance(...css.match(/[\d.]+/g).slice(0, 3).map(Number));

async function runSize(browser, engine, size, dir) {
  const r = { label: `${engine} ${size}`, checks: [], errors: [] };
  const opts = { ...SIZES[size], reducedMotion: "no-preference" };
  if (engine === "firefox") delete opts.isMobile;
  const { context, page, at } = await openPage(browser, opts, r);
  try {
    const env = await page.evaluate(async () => {
      await document.fonts.ready;
      const h1 = document.querySelector("h1");
      const probe = (family) => { const s = document.createElement("span"); s.textContent = h1.textContent; s.style.cssText = ""; s.style.font = `400 80px ${family}`; s.style.position = "absolute"; s.style.whiteSpace = "nowrap"; document.body.append(s); const w = s.getBoundingClientRect().width; s.remove(); return w; };
      const gl = document.createElement("canvas").getContext("webgl2");
      const dbg = gl && gl.getExtension("WEBGL_debug_renderer_info");
      const canvas = document.querySelector(".sky canvas");
      return {
        h1Family: getComputedStyle(h1).fontFamily,
        endStyle: getComputedStyle(h1.querySelector(".end")).fontStyle,
        faces: [...document.fonts].map((f) => `${f.family} ${f.style} ${f.status}`),
        serifLoaded: document.fonts.check('400 80px "Instrument Serif"') && document.fonts.check('italic 400 80px "Instrument Serif"'),
        serifWidth: probe('"Instrument Serif"'),
        georgiaWidth: probe("Georgia, serif"),
        webgl2: Boolean(gl),
        renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl ? gl.getParameter(gl.RENDERER) : null,
        canvas: { hidden: canvas.hidden, w: canvas.width, h: canvas.height, cssW: canvas.clientWidth, cssH: canvas.clientHeight },
        dpr: devicePixelRatio,
        typedOM: typeof CSS !== "undefined" && "px" in CSS && "attributeStyleMap" in document.querySelector(".sky .name") && typeof CSSTransformValue !== "undefined",
      };
    });
    r.env = env;
    check(r, "the headline is set in Instrument Serif, its last line italic, both faces loaded", /^"?Instrument Serif"?/.test(env.h1Family) && env.endStyle === "italic" && env.serifLoaded && env.faces.filter((f) => f.startsWith('"Instrument Serif"') || f.startsWith("Instrument Serif")).every((f) => f.endsWith("loaded")) && Math.abs(env.serifWidth - env.georgiaWidth) > 20, { family: env.h1Family, faces: env.faces, widths: [Math.round(env.serifWidth), Math.round(env.georgiaWidth)] });
    check(r, "WebGL 2 is available and the sky's canvas is drawn at no more than twice its CSS size", env.webgl2 && !env.canvas.hidden && env.canvas.w <= Math.ceil(env.canvas.cssW * 2) + 1 && env.canvas.w >= env.canvas.cssW, { renderer: env.renderer, canvas: env.canvas, dpr: env.dpr });
    if (env.canvas.hidden) return [r];

    await at(1.8);
    await shoot(page, r, { path: join(dir, "01-first-screen.png") });
    const t0 = Date.now();
    const named = await page.waitForFunction(() => document.querySelector(".sky .name.on"), null, { timeout: NAMED_WAIT_MS, polling: 200 }).then(() => true, () => false);
    r.namedAfterMs = Date.now() - t0 + 1800;
    await page.waitForTimeout(1300);
    await shoot(page, r, { path: join(dir, "04-named.png") });
    const frames = () => page.evaluate(() => window.wywoSky.stats().length);
    const f0 = await frames();
    const a = measure(await skyShot(page, r, join(dir, "02-sky-a.png")));
    await page.waitForFunction((n) => window.wywoSky.stats().length >= n, f0 + 12, { timeout: 30_000 });
    const b = measure(await skyShot(page, r, join(dir, "03-sky-b.png")));
    const moved = differing(a, b);
    check(r, "the sky draws lit frames, and they move", named && a.bright > 400 && moved > 200, { brightPixels: a.bright, pixelsChangedIn12Frames: moved });
    const label = await page.evaluate(() => {
      const l = document.querySelector(".sky .name");
      const b = l.getBoundingClientRect(), t = document.querySelector(".stack").getBoundingClientRect();
      return { text: l.textContent, on: l.classList.contains("on"), opacity: getComputedStyle(l).opacity, inline: l.style.transform, computed: getComputedStyle(l).transform, x: b.left, y: b.top, w: b.width, h: b.height, overlapsWords: !(b.right < t.left || b.left > t.right || b.bottom < t.top || b.top > t.bottom), vw: innerWidth, vh: innerHeight };
    });
    if (label.w > 0) await shoot(page, r, { path: join(dir, "05-name-crop.png"), clip: { x: Math.max(0, label.x - 160), y: Math.max(0, label.y - 260), width: Math.min(label.w + 320, label.vw - Math.max(0, label.x - 160)), height: Math.min(320, label.vh - Math.max(0, label.y - 260)) } });
    check(r, `the first visitor is named under its constellation (${env.typedOM ? "Typed OM transform" : "string transform"}), on screen and clear of the words`, label.text === "The Conductor" && label.on && label.x >= 0 && label.x + label.w <= label.vw && label.y >= 0 && label.y + label.h <= label.vh && !label.overlapsWords && label.computed !== "none", label);

    const words = await rectsOf(page, ["h1 span:first-child", "h1 .end", ".lede", ".stack > .copy code", "header .mark", "header .src"]);
    const sky = measure(await skyShot(page, r, join(dir, "06-sky-named.png")), words);
    const ratios = words.map((w, i) => ({ q: w.q, contrast: +contrast(rgbLum(w.color), sky.p95[i]).toFixed(2) }));
    check(r, "every line of the first screen keeps a contrast of at least 4.5 against the sky behind it (95th percentile)", ratios.every((x) => x.contrast >= 4.5), ratios);

    const hscroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(r, "no horizontal scroll", hscroll <= 0, `${hscroll} px`);

    const pause = await page.evaluate(async () => {
      const n = () => window.wywoSky.stats().length;
      const wait = (ms) => new Promise((res) => setTimeout(res, ms));
      const n0 = n();
      Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
      await wait(100);
      const n1 = n();
      await wait(1500);
      const n2 = n();
      delete document.hidden;
      delete document.visibilityState;
      document.dispatchEvent(new Event("visibilitychange"));
      for (let i = 0; i < 50 && n() < n2 + 3; i++) await wait(100);
      return { before: n0, hidden: n1, after1500ms: n2, resumed: n() };
    });
    check(r, "a hidden tab draws no frames, and drawing resumes when it shows again", pause.after1500ms - pause.hidden === 0 && pause.resumed - pause.after1500ms >= 3, pause);

    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(1800);
    await shoot(page, r, { path: join(dir, "07-promise.png") });
    const deepWords = await rectsOf(page, [".w h2", ".w li:first-child", ".w li:last-child", ".w .close span"]);
    const deepSky = measure(await skyShot(page, r, join(dir, "08-sky-promise.png")), deepWords);
    const deepRatios = deepWords.map((w, i) => ({ q: w.q, contrast: +contrast(rgbLum(w.color) * 0.86 + (1 - 0.86) * deepSky.p95[i], deepSky.p95[i]).toFixed(2) }));
    check(r, "the promise keeps a contrast of at least 4.5 against the sky behind it", deepRatios.every((x) => x.contrast >= 4.5), deepRatios);
    const hscroll2 = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(r, "no horizontal scroll below the first screen", hscroll2 <= 0, `${hscroll2} px`);
    r.frames = await page.evaluate(() => { const s = window.wywoSky.stats().sort((a, b) => a - b); return { drawn: s.length, workMedianMs: +s[Math.floor(s.length / 2)].toFixed(2), workP95Ms: +s[Math.floor(s.length * 0.95)].toFixed(2) }; });
    [r.csp, r.harnessViolations] = await page.evaluate(() => [window.__csp, window.__harnessCsp]);
  } finally {
    await context.close();
  }

  const rm = { label: `${engine} ${size} reduced motion`, checks: [], errors: [] };
  const still = await openPage(browser, { ...opts, reducedMotion: "reduce" }, rm);
  try {
    await still.page.waitForTimeout(1800);
    await shoot(still.page, rm, { path: join(dir, "09-reduced-motion.png") });
    const frames = () => still.page.evaluate(() => window.wywoSky.stats().length);
    const n1 = await frames();
    const s1 = measure(await skyShot(still.page, rm, join(dir, "10-reduced-sky-a.png")));
    await still.page.waitForTimeout(2000);
    const s2 = measure(await skyShot(still.page, rm, join(dir, "11-reduced-sky-b.png")));
    const n2 = await frames();
    const named = await still.page.evaluate(() => { const l = document.querySelector(".sky .name"); return { text: l.textContent, on: l.classList.contains("on") }; });
    check(rm, "reduced motion draws one lit, still sky with The Conductor named, and no animation runs", s1.bright > 400 && identical(s1, s2) && named.text === "The Conductor" && named.on && n2 === n1, { brightPixels: s1.bright, identical: identical(s1, s2), named, animationFramesIn2s: n2 - n1 });
    const scrolled = await still.page.evaluate(async () => {
      scrollTo(0, document.documentElement.scrollHeight);
      await new Promise((res) => setTimeout(res, 1200));
      return { scrollY, max: document.documentElement.scrollHeight - innerHeight };
    });
    const s3 = measure(await skyShot(still.page, rm, join(dir, "12-reduced-sky-scrolled.png")));
    const n3 = await frames();
    check(rm, "scrolling under reduced motion leaves the still sky byte for byte as it was", scrolled.scrollY > 0 && scrolled.scrollY >= scrolled.max - 1 && identical(s1, s3) && n3 === n2, { ...scrolled, identical: identical(s1, s3), pixelsOffBy25OrMore: differing(s1, s3), framesDrawnByScroll: n3 - n2 });
    [rm.csp, rm.harnessViolations] = await still.page.evaluate(() => [window.__csp, window.__harnessCsp]);
  } finally {
    await still.context.close();
  }
  for (const x of [r, rm]) check(x, "no policy violation, page error, console error or request off the page's host", clean(x), [...x.errors, ...(x.csp ?? [])].slice(0, 5));
  return [r, rm];
}

/**
 * The harness's own exceptions must not hide the page's faults: a style of the page's own refused
 * during a screenshot, a second "body {}" in one shot, and a redirect to another host are all reported.
 */
async function runHarnessGuard(browser, engine) {
  const r = { label: `${engine} harness guard`, checks: [], errors: [] };
  const webkit = engine === "webkit";
  for (const [style, want] of [[".page-owned-probe{color:red}", "style-src-elem inline .page-owned-probe"], ["body {}", "style-src-elem inline body {}"]]) {
    const g = { label: r.label, checks: [], errors: [] };
    const { context, page } = await openPage(browser, { ...SIZES.desktop }, g);
    try {
      await page.waitForTimeout(500);
      await shoot(page, g, {}, style);
      await page.waitForTimeout(300);
      const [csp, excused] = await page.evaluate(() => [window.__csp, window.__harnessCsp]);
      check(r, `a page's own ${JSON.stringify(style)} refused during a screenshot is reported as the page's, and at most Playwright's one style is excused`, csp.length === 1 && csp[0].startsWith(want) && excused === (webkit ? 1 : 0), { pageViolations: csp, excused });
    } finally {
      await context.close();
    }
  }
  // Two loopback servers: the first answers / with a redirect to the second.
  const second = createServer((q, s) => s.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>elsewhere</title>"));
  await new Promise((res) => second.listen(0, "127.0.0.1", res));
  const away = `http://127.0.0.1:${second.address().port}/`;
  const first = createServer((q, s) => s.writeHead(302, { location: away }).end());
  await new Promise((res) => first.listen(0, "127.0.0.1", res));
  const g = { label: r.label, checks: [], errors: [] };
  try {
    const { context } = await openPage(browser, { ...SIZES.desktop }, g, "", `http://127.0.0.1:${first.address().port}/`);
    await context.close();
  } finally {
    first.close();
    second.close();
  }
  check(r, "a redirect from the page's host to another is reported as a request off the host", g.errors.includes(`off-host: ${away}`), g.errors);
  return r;
}

/** WebGL lost again and again until the story's renderer gives up: the loop stops and the page falls back. */
async function runGivesUp(browser, engine, dir) {
  const r = { label: `${engine} when WebGL keeps failing`, checks: [], errors: [] };
  const { context, page } = await openPage(browser, { ...SIZES.desktop }, r);
  try {
    await page.waitForFunction(() => window.wywoSky && window.wywoSky.stats().length > 10, null, { timeout: 60_000 });
    const losses = await page.evaluate(async () => {
      const wait = (ms) => new Promise((res) => setTimeout(res, ms));
      let n = 0;
      for (; n < 8 && !document.querySelector(".sky canvas").hidden; n++) {
        const gl = document.querySelector(".sky canvas").getContext("webgl2");
        gl?.getExtension("WEBGL_lose_context")?.loseContext();
        await wait(1500);
      }
      return n;
    });
    const f1 = await page.evaluate(() => window.wywoSky.stats().length);
    await page.waitForTimeout(1500);
    const state = await page.evaluate(() => {
      const c = document.querySelector(".sky canvas"), l = document.querySelector(".sky .name");
      return { canvases: document.querySelectorAll(".sky canvas").length, canvasHidden: c.hidden, canvasDisplay: getComputedStyle(c).display, labelHidden: l.hidden, labelDisplay: getComputedStyle(l).display, h1: getComputedStyle(document.querySelector("h1")).fontFamily, frames: window.wywoSky.stats().length };
    });
    await shoot(page, r, { path: join(dir, "webgl-gave-up.png") });
    const ground = measure(await skyShot(page, r, join(dir, "webgl-gave-up-sky.png")));
    check(r, "after the renderer gives up, no frame is drawn, the canvas and the name are gone and the words stand on the plain ground", state.canvasHidden && state.canvasDisplay === "none" && state.labelHidden && state.labelDisplay === "none" && state.frames === f1 && ground.bright === 0 && /Instrument Serif/.test(state.h1), { losses, ...state, framesAfterGivingUp: state.frames - f1, skyBrightPixels: ground.bright });
    [r.csp, r.harnessViolations] = await page.evaluate(() => [window.__csp, window.__harnessCsp]);
  } finally {
    await context.close();
  }
  check(r, "no policy violation, page error, console error or request off the page's host", clean(r), [...r.errors, ...(r.csp ?? [])].slice(0, 5));
  return r;
}

async function runNoWebgl(engine, dir) {
  const r = { label: `${engine} without WebGL`, checks: [], errors: [] };
  const launch = engine === "chromium" ? { args: ["--disable-webgl", "--disable-webgl2", "--disable-3d-apis"] } : { firefoxUserPrefs: { "webgl.disabled": true } };
  const browser = await pw[engine].launch({ headless: true, ...launch });
  try {
    for (const size of ["desktop", "phone"]) {
      const opts = { ...SIZES[size] };
      if (engine === "firefox") delete opts.isMobile;
      const { context, page } = await openPage(browser, opts, r);
      await page.waitForTimeout(1500);
      const state = await page.evaluate(() => ({ webgl: Boolean(document.createElement("canvas").getContext("webgl2") || document.createElement("canvas").getContext("webgl")), canvasHidden: document.querySelector(".sky canvas").hidden, h1: getComputedStyle(document.querySelector("h1")).fontFamily, hscroll: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
      await shoot(page, r, { path: join(dir, `no-webgl-${size}.png`) });
      await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForTimeout(800);
      await shoot(page, r, { path: join(dir, `no-webgl-${size}-promise.png`) });
      const [csp, harness] = await page.evaluate(() => [window.__csp, window.__harnessCsp]);
      r.csp = [...(r.csp ?? []), ...csp];
      r.harnessViolations = (r.harnessViolations ?? 0) + harness;
      check(r, `${size}: WebGL is off, the sky's canvas is hidden and the words stand on the ground`, !state.webgl && state.canvasHidden && /Instrument Serif/.test(state.h1) && state.hscroll <= 0, state);
      await context.close();
    }
  } finally {
    await browser.close();
  }
  check(r, "no policy violation, page error, console error or request off the page's host", clean(r), [...r.errors, ...(r.csp ?? [])].slice(0, 5));
  return r;
}

for (const engine of only) {
  // Headless Firefox without a GPU leaves WebGL off; force its software path so the sky is drawn.
  const browser = await pw[engine].launch({ headless: true, ...(engine === "firefox" ? { firefoxUserPrefs: { "webgl.force-enabled": true } } : {}) });
  const runs = [];
  try {
    report.engines[engine] = { version: browser.version() };
    for (const size of Object.keys(SIZES)) {
      const dir = join(out, engine, size);
      mkdirSync(dir, { recursive: true });
      runs.push(...(await runSize(browser, engine, size, dir)));
    }
    runs.push(await runGivesUp(browser, engine, join(out, engine)));
    runs.push(await runHarnessGuard(browser, engine));
  } finally {
    await browser.close();
  }
  if (engine !== "webkit") {
    const dir = join(out, engine);
    runs.push(await runNoWebgl(engine, dir));
  }
  report.engines[engine].runs = runs;
}

writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
console.log(`${failed ? `${failed} checks failed` : "every check passed"}; screenshots and report.json in ${out}`);
process.exit(failed ? 1 : 0);
