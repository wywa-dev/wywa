// node share-link/scripts/measure-page.mjs [--shots DIR]
// Makes a link on the local stand-in from the synthetic files, then loads its
// page in one headless Chrome (Playwright from story/, after its bun install), at a
// phone size on a throttled network and at a desktop size unthrottled. Prints
// page weight, first paint, largest paint, CSP violations, cookies and any
// request that left the stand-in. The browser is closed before exit.

import { createRequire } from "node:module";
import { mkdirSync, rmSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createLink, deleteLink } from "../client/upload.mjs";
import { startLocal } from "../hosts/local/server.mjs";
import { syntheticFiles, syntheticShare } from "../test/synthetic.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { chromium } = createRequire(join(repo, "story/package.json"))("playwright");
const args = process.argv.slice(2);
const shots = args.includes("--shots") ? resolve(args[args.indexOf("--shots") + 1]) : join(homedir(), ".cache/agent-wrapped/share-link/shots");
const storeDir = join(homedir(), ".cache/agent-wrapped/share-link/measure-store");
mkdirSync(shots, { recursive: true });

const PROFILES = [
  { name: "phone-4g", viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, net: { latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 }, cpu: 4 },
  { name: "desktop", viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, isMobile: false },
];

const server = await startLocal({ dir: storeDir });
process.env.WYWO_LINK_ENDPOINT = server.url;
process.env.WYWO_LINK_TEST = "1";
let browser;
try {
  const link = await createLink({ endpoint: server.url, files: syntheticFiles(), share: syntheticShare() });
  if (new URL(link.url).origin !== server.url) throw new Error("the stand-in returned an off-host link");
  const html = await (await fetch(link.url, { redirect: "error" })).text();
  console.log(`link ${link.url}`);
  console.log(`html ${html.length} bytes, ${gzipSync(html).length} gzipped`);

  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--disable-background-networking", "--disable-component-update", "--no-first-run"] });
  for (const p of PROFILES) {
    const context = await browser.newContext({ viewport: p.viewport, deviceScaleFactor: p.deviceScaleFactor, isMobile: p.isMobile, hasTouch: p.isMobile });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    if (p.net) await cdp.send("Network.emulateNetworkConditions", { offline: false, ...p.net });
    if (p.cpu) await cdp.send("Emulation.setCPUThrottlingRate", { rate: p.cpu });
    const offsite = [];
    const bytes = {};
    await context.route("**/*", (route) => {
      const url = route.request().url();
      if (url.startsWith(`${server.url}/`) || /^(data|blob):/.test(url)) return route.continue();
      offsite.push(url);
      return route.abort();
    });
    cdp.on("Network.loadingFinished", (e) => (bytes[e.requestId] = e.encodedDataLength));
    const types = {};
    cdp.on("Network.responseReceived", (e) => {
      if (e.response.url.startsWith("http")) types[e.requestId] = `${e.type}:${new URL(e.response.url).pathname.split("/").pop() || "page"}`;
    });
    await page.addInitScript(() => {
      window.__csp = [];
      document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
      window.__lcp = 0;
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) window.__lcp = e.startTime;
      }).observe({ type: "largest-contentful-paint", buffered: true });
    });
    await page.goto(link.url, { waitUntil: "load", timeout: 60_000 });
    await page.waitForTimeout(800);
    const m = await page.evaluate(() => ({
      fcp: performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? null,
      fp: performance.getEntriesByName("first-paint")[0]?.startTime ?? null,
      lcp: window.__lcp,
      load: performance.getEntriesByType("navigation")[0].loadEventEnd,
      ttfb: performance.getEntriesByType("navigation")[0].responseStart,
      htmlDone: performance.getEntriesByType("navigation")[0].responseEnd,
      dcl: performance.getEntriesByType("navigation")[0].domContentLoadedEventEnd,
      csp: window.__csp,
      fontsOk: document.fonts.check("40px Jost"),
    }));
    await page.screenshot({ path: join(shots, `${p.name}-top.png`) });
    await page.screenshot({ path: join(shots, `${p.name}-full.png`), fullPage: true });
    const cookies = await context.cookies();
    const wire = Object.entries(bytes).filter(([id]) => types[id]);
    const total = wire.reduce((a, [, n]) => a + n, 0);
    const perType = wire.map(([id, n]) => `${types[id]} ${n}`).join(", ");
    console.log(
      `${p.name}: first byte ${Math.round(m.ttfb)} ms, html done ${Math.round(m.htmlDone)} ms, DOM ready ${Math.round(m.dcl)} ms, first paint ${Math.round(m.fp)} ms, first contentful ${Math.round(m.fcp)} ms, largest ${Math.round(m.lcp)} ms, load ${Math.round(m.load)} ms; ` +
        `${wire.length} requests, ${total} bytes on the wire (${perType}); jost loaded ${m.fontsOk}; csp violations ${m.csp.length}; cookies ${cookies.length}; requests off the stand-in ${offsite.length}`,
    );
    await context.close();
  }
  await deleteLink({ url: link.url, deleteToken: link.deleteToken });
} finally {
  if (browser) await browser.close();
  await server.close();
  rmSync(storeDir, { recursive: true, force: true });
}
console.log(`shots in ${shots}`);
