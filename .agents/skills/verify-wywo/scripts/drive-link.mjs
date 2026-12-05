#!/usr/bin/env node
// The optional link, against this run's own share-link stand-in on loopback and nothing else:
// l in the terminal through keys.py (a no, then a yes), then the link's page, files and record
// over HTTP, then its deletion with the token printed once. Then the stand-in's home page, over
// HTTP and in one headless Chromium at a phone size and a desktop size.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { EXIT, PLATFORM, Refusal, appEnv, captureDir, checker, claimLock, envGuard, linkGuard, loadRun, outDir, own, procs, releaseLock } from "./lib.mjs";

const HELP = `drive-link.mjs --run ID [--only link,home] [--before]

Needs a run launched with --link. Checks the endpoint with the same rule as verify.mjs link-guard
(this run's loopback stand-in only), then runs cli/scripts/measure/keys.py with WYWO_LINK_ENDPOINT
set to it: l lists the files and asks, n uploads nothing, l and y make a link and print its delete
token once. Then it reads the link's page, checks that the page and its unfurl lead with the numbers
the post leads with, checks its quiet links to / and GitHub and its delete note, opens it in
Playwright's Chromium at 390 x 844 and 1440 x 900 with requests off the stand-in blocked, reads its
wide card and share.json, runs the printed delete command, and reads the gone page again. The token
never reaches the captures or the output.
home reads the home page, its preview card and its preloaded fonts over HTTP, then opens the home
page in Playwright's Chromium from the run's story/ at 390 x 844 (touch) and 1440 x 900, with every
request off the stand-in blocked and logged: the headline is set in Instrument Serif, the sky alone
(the words hidden) lights the page, the copy button puts npx wywa on the clipboard and says
"copied", and nothing breaks the content security policy.
--before reads a link page that does not exist yet, where the page check must fail, and runs the home
page's browser checks with no click or key press, checked at once on load, after the page tries a
fetch off the stand-in: each must fail.
Captures: <run>/captures/link/. Exit 0 when every check passed, 1 when one failed, 2 bad usage,
3 a guard refused.`;

const mask = (s, secret = "") => {
  let out = s.replace(/((?:shown only once:|npx wywa --delete \S+) )[A-Za-z0-9_-]{43}/g, "$1<delete token, 43 characters, not kept>");
  if (secret) out = out.replaceAll(secret, "<delete token, 43 characters, not kept>");
  return out;
};

function exactLinkCsp(html, csp) {
  const styles = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)].map((m) => m[1]);
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)].filter((m) => !/\bsrc\s*=/i.test(m[1])).map((m) => m[2]);
  if (styles.length !== 1 || scripts.length !== 1) return { ok: false, detail: `${styles.length} styles, ${scripts.length} scripts` };
  const hash = (s) => `'sha256-${createHash("sha256").update(s).digest("base64")}'`;
  const want = [
    "default-src 'none'",
    "img-src 'self'",
    "media-src 'self'",
    "font-src 'self'",
    `style-src ${hash(styles[0])}`,
    `script-src ${hash(scripts[0])}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ];
  const got = (csp ?? "").split(";").map((d) => d.trim()).filter(Boolean);
  const ok = got.length === want.length && want.every((d, i) => got[i] === d);
  return { ok, detail: ok ? "9 exact directives" : `got ${JSON.stringify(got)}` };
}

function ctaAlsoHrefs(html) {
  const block = /<div class="cta">[\s\S]*?<p class="also">([\s\S]*?)<\/p>[\s\S]*?<\/div>/.exec(html)?.[1] ?? "";
  return [...block.matchAll(/<a [^>]*href="([^"]+)"/g)].map((m) => m[1]);
}

/** A JPEG's size from its frame header, as "WxH". */
function jpegSize(b) {
  for (let o = 2; o + 9 < b.length && b[o] === 0xff; o += 2 + b.readUInt16BE(o + 2)) {
    if (b[o + 1] >= 0xc0 && b[o + 1] <= 0xc2) return `${b.readUInt16BE(o + 7)}x${b.readUInt16BE(o + 5)}`;
  }
  return "none";
}

async function get(url, init) {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000), redirect: "manual" });
  return { status: r.status, type: r.headers.get("content-type") ?? "", headers: r.headers, body: Buffer.from(await r.arrayBuffer()) };
}

async function main(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--run") o.run = argv[++i];
    else if (argv[i] === "--only") o.only = String(argv[++i] ?? "").split(",");
    else if (argv[i] === "--before") o.before = true;
    else if (argv[i] === "-h" || argv[i] === "--help") return console.log(HELP), EXIT.ok;
    else throw new Refusal(`unknown option ${argv[i]}\n\n${HELP}`, EXIT.usage);
  }
  o.only ??= ["link", "home"];
  if (!o.only.length || o.only.some((p) => !["link", "home"].includes(p))) throw new Refusal(`--only takes link and home\n\n${HELP}`, EXIT.usage);
  const run = loadRun(o.run);
  const { paths, meta } = run;
  envGuard(paths);
  const endpoint = linkGuard(meta, meta.link?.url);
  const cap = captureDir(run, o.before ? "link-before" : "link", `l in the terminal and the home page, against ${new URL(endpoint).host}`);
  const c = checker();
  if (o.only.includes("link")) await driveLink(o, run, endpoint, cap, c);
  if (o.only.includes("home")) await driveHome(run, endpoint, cap, c, o.before);
  console.log(`link: ${meta.rev.slice(0, 10)} ${PLATFORM}; captures in ${cap}`);
  return c.done();
}

async function driveLink(o, run, endpoint, cap, c) {
  const { paths } = run;
  const pageCheck = async (url) => {
    const page = await get(url);
    const html = page.body.toString("utf8");
    c.check("the link's page answers with its card in the unfurl tags", page.status === 200 && /<meta property="og:image" content="[^"]+wide\.png"/.test(html) && html.includes("npx wywa"), `status ${page.status}`);
    return { page, html };
  };
  if (o.before) return pageCheck(`${endpoint}/aaaaaaaaaaaaaaaa`);

  const out = outDir(paths, "link");
  const r = spawnSync("python3", [join(paths.src, "cli", "scripts", "measure", "keys.py"), paths.home, "--", "node", join(paths.src, "cli", "bin", "wywo.js"), "--only-dirs", "--claude-dir", join(paths.home, ".claude"), "--out-dir", out], { env: appEnv(paths, { WYWO_LINK_ENDPOINT: endpoint }), encoding: "utf8", timeout: 300_000 });
  const text = `${r.stdout}${r.stderr}`;
  const published = new RegExp(`✦ (${endpoint.replace(/[.]/g, "\\.")}/[A-Za-z0-9_-]{16})\\b`);
  const url = published.exec(text)?.[1];
  const commands = [...text.matchAll(/npx wywa --delete (\S+) ([A-Za-z0-9_-]{43})/g)];
  const command = commands.find(([, target]) => target === url);
  const token = command?.[2] ?? /shown only once: ([A-Za-z0-9_-]{43})/.exec(text)?.[1];
  writeFileSync(join(cap, "keys.txt"), mask(`${text}exit ${r.status ?? r.signal}\n`, token));
  console.log(mask(text.split("\n").filter((l) => /^(PASS|FAIL) /.test(l)).join("\n"), token));
  const fails = text.match(/^FAIL .*/gm) ?? [];
  c.check("keys.py's link run passes every check, the no and the yes included", r.status === 0 && fails.length === 0 && /PASS no at the question uploads nothing/.test(text) && /PASS yes makes a link/.test(text), `${fails.length} FAIL`);
  c.read("link", paths, join(out, "recap.json"));
  c.check("a link and a delete token were printed", Boolean(url && token), url ?? "no link");
  if (!url || !token) return;
  const id = url.split("/").pop();

  const { page: pageRes, html } = await pageCheck(url);
  writeFileSync(join(cap, "page.html"), html);
  const unescape = (t) => t.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const post = text.split("\n").map((l) => l.replace(/\r/g, "").trim()).find((l) => /^(While I was AFK, my agents worked |My agents ran [\d,]+ at once\b|[\d,]+ prompts to my coding agents\.)/.test(l)) ?? "";
  const big = [...html.matchAll(/<dt>([^<]*)<\/dt><dd class="[a-z]+">([^<]*)<\/dd>/g)].map((m) => ({ label: unescape(m[1]), value: unescape(m[2]) }));
  const unfurl = unescape(/<meta property="og:description" content="([^"]*)"/.exec(html)?.[1] ?? "");
  const said = `${big.map((b) => `${b.value} ${b.label}.`).join(" ")} See yours: npx wywa`;
  const postNumbers = post.match(/\d[\d,]*/g) ?? [];
  const cmdRule = /\.cmd code\{([^}]*)\}/.exec(html)?.[1] ?? "";
  const codes = [...html.matchAll(/<code>([^<]*)<\/code>/g)].map((m) => unescape(m[1]));
  c.check("the page's commands read npx wywa and are set with ligatures off", codes.length > 0 && codes.every((t) => t === "npx wywa") && /font-variant-ligatures:none/.test(cmdRule) && /"liga" 0/.test(cmdRule) && /"calt" 0/.test(cmdRule), `${codes.length} commands; .cmd code{${cmdRule}}`);
  c.check("the page leads with the numbers the post leads with, and its unfurl says the same", post !== "" && postNumbers.length > 0 && postNumbers.every((n, i) => big[i]?.value === n) && big.every((b) => b.value !== "0") && unfurl === said, `post ${JSON.stringify(post)}; page ${JSON.stringify(said)}; unfurl ${JSON.stringify(unfurl)}`);
  const homeHtml = (await get(`${endpoint}/`)).body.toString("utf8");
  const githubUrl = /<a [^>]*href="(https:\/\/github\.com\/[^"]+)"/.exec(homeHtml)?.[1] ?? "";
  const alsoHrefs = ctaAlsoHrefs(html);
  const pageCsp = exactLinkCsp(html, pageRes.headers.get("content-security-policy"));
  c.check(
    "the page's CTA links to / and GitHub, tells the maker how to delete it, and keeps the exact strict CSP",
    alsoHrefs.length === 2 && alsoHrefs[0] === "/" && Boolean(githubUrl) && alsoHrefs[1] === githubUrl && /Made this link\? Delete it with the command wywa printed\./.test(html) && pageCsp.ok && pageRes.headers.get("referrer-policy") === "no-referrer",
    `also ${JSON.stringify(alsoHrefs)}, github ${githubUrl || "none"}, csp ${pageCsp.detail}, referrer ${pageRes.headers.get("referrer-policy")}`,
  );
  await withBrowser(paths, "chromium for the link page", async (browser) => {
    for (const p of PROFILES) {
      const ctx = await browser.newContext({ ...p, permissions: ["clipboard-read", "clipboard-write"] });
      const off = [];
      const errors = [];
      await ctx.route("**/*", (r) => {
        const u = r.request().url();
        if (u.startsWith(`${endpoint}/`) || /^(data|blob):/.test(u)) return r.continue();
        off.push(u);
        return r.abort();
      });
      await ctx.addInitScript(() => {
        window.__csp = [];
        document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
      });
      const page = await ctx.newPage();
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(url, { waitUntil: "load" });
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(cap, `link-${p.name}.png`) });
      await page.evaluate(async () => {
        for (const img of document.querySelectorAll("img")) {
          img.loading = "eager";
          img.scrollIntoView();
          await img.decode().catch(() => {});
        }
        window.scrollTo(0, 0);
      });
      await page.screenshot({ path: join(cap, `link-${p.name}-full.png`), fullPage: true });
      const homeVisible = await page.locator('.cta .also a[href="/"]').isVisible();
      const ghVisible = githubUrl ? await page.locator(`.cta .also a[href="${githubUrl}"]`).isVisible() : false;
      const makerVisible = await page.locator(".maker").isVisible();
      const copy = page.locator(".cmd:visible").first();
      await copy.click();
      await copy.locator(".hint").filter({ hasText: "copied" }).waitFor({ state: "visible", timeout: 5_000 }).catch(() => {});
      const saidCopy = await copy.locator(".hint").textContent();
      const clipText = await page.evaluate(() => navigator.clipboard.readText());
      const violations = await page.evaluate(() => window.__csp);
      c.check(
        `link ${p.name}: CTA home/GitHub links and delete note are visible, copy works, no third-party request or CSP error`,
        homeVisible && ghVisible && makerVisible && saidCopy === "copied" && clipText === "npx wywa" && off.length === 0 && violations.length === 0 && errors.length === 0,
        `home ${homeVisible}, gh ${ghVisible}, maker ${makerVisible}, copy ${JSON.stringify(saidCopy)}/${JSON.stringify(clipText)}, ${off.length} off-host, ${violations.length} csp, ${errors.length} errors`,
      );
      await ctx.close();
    }
  });
  const wide = await get(`${url}/wide.png`);
  c.check("the wide card is served as a PNG", wide.status === 200 && wide.type.startsWith("image/png") && wide.body.readUInt32BE(16) === 1200 && wide.body.readUInt32BE(20) === 675, `status ${wide.status}, ${wide.type}, ${wide.body.length > 24 ? `${wide.body.readUInt32BE(16)}x${wide.body.readUInt32BE(20)}` : "no image"}`);
  const videoTag = /<video [^>]*>/.exec(html)?.[0] ?? "";
  const poster = /poster="([^"]+)"/.exec(videoTag)?.[1] ?? "";
  const hasLocalPoster = poster === `${url}/still.jpg`;
  const still = hasLocalPoster ? await get(poster) : { status: 0, type: "", body: Buffer.alloc(0) };
  c.check(
    "the clip's poster is its own first frame, a JPEG under 200 KB, and the clip waits for play",
    hasLocalPoster && /preload="none"/.test(videoTag) && still.status === 200 && still.type.startsWith("image/jpeg") && jpegSize(still.body) === "1080x1350" && still.body.length < 200_000,
    `poster ${poster || "none"}, ${/preload="([a-z]+)"/.exec(videoTag)?.[1]}; ${still.status} ${still.type} ${jpegSize(still.body)} ${still.body.length} bytes`,
  );
  const share = await get(`${url}/share.json`);
  const record = share.body.toString("utf8");
  writeFileSync(join(cap, "share.json"), record);
  const recap = JSON.parse(readFileSync(join(out, "recap.json"), "utf8"));
  const labels = (recap.projects ?? []).map((p) => p.label).filter((l) => l && l.length >= 3);
  c.check("share.json carries numbers only, no project name", share.status === 200 && !labels.some((l) => record.includes(l)) && !/"projects"/.test(record), `${record.length} bytes`);
  const stored = readdirSync(paths.store, { recursive: true }).filter((f) => String(f).includes(id));
  c.check("the stand-in stored the link in this run's folder (second view)", stored.length > 0, `${stored.length} entries under ${paths.store}`);

  if (command) {
    const matches = command[1] === url;
    const del = matches && spawnSync("node", [join(paths.src, "cli", "bin", "wywo.js"), "--delete", url, token], { env: appEnv(paths, { WYWO_LINK_ENDPOINT: endpoint }), encoding: "utf8", timeout: 40_000 });
    c.check("the printed command deletes the link", del?.status === 0 && del.stdout.trim() === "Link deleted.", matches ? `exit ${del.status ?? del.signal}` : "the command names a different link");
  } else {
    const del = await get(`${endpoint}/api/links/${id}`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } });
    c.check("the delete token deletes the link", del.status >= 200 && del.status < 300, `status ${del.status}`);
  }
  for (const [, target, code] of commands) {
    if (target === url || !target.startsWith(`${endpoint}/`)) continue;
    const cardId = target.slice(endpoint.length + 1);
    if (/^[A-Za-z0-9_-]{16}$/.test(cardId)) {
      await get(`${endpoint}/api/links/${cardId}`, { method: "DELETE", headers: { authorization: `Bearer ${code}` } });
    }
  }
  const gone = await get(url);
  const goneHtml = gone.body.toString("utf8");
  const goneAlso = ctaAlsoHrefs(goneHtml);
  const goneCsp = exactLinkCsp(goneHtml, gone.headers.get("content-security-policy"));
  c.check("after deletion the page is gone, keeps the exact strict CSP, and links to / and GitHub", gone.status === 404 && goneAlso.length === 2 && goneAlso[0] === "/" && Boolean(githubUrl) && goneAlso[1] === githubUrl && goneCsp.ok, `status ${gone.status}, also ${JSON.stringify(goneAlso)}, csp ${goneCsp.detail}`);
  const left = readdirSync(paths.store, { recursive: true }).filter((f) => String(f).includes(id) && !String(f).endsWith("/"));
  c.check("and nothing of it is left in the store", left.every((f) => !/\.(png|jpg|mp4|json)$/.test(String(f))), `${left.length} entries`);
}

async function withBrowser(paths, what, fn) {
  const pw = createRequire(join(paths.src, "story", "package.json"))("playwright");
  const lock = join(paths.tmp, "browser");
  const held = claimLock(lock, paths.id);
  if (held.busy) throw new Refusal(`this run already has a browser open (${lock}); one browser per run`, EXIT.busy);
  const browser = await pw.chromium.launch({ headless: true, args: ["--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--autoplay-policy=user-gesture-required"] });
  const mine = procs();
  const myGroup = mine.find((p) => p.pid === process.pid)?.pgid;
  for (const g of new Set(mine.filter((p) => (p.ppid === process.pid || p.args.includes(paths.tmp)) && p.pgid !== myGroup).map((p) => p.pgid))) own(paths, { kind: "group", value: g, mark: "created", what });
  try {
    return await fn(browser);
  } finally {
    await browser.close();
    releaseLock(lock, paths.id);
  }
}

/** Pixels of a PNG at its own size with a grey level above 40: the sky's stars are too small to survive scaling. */
function litPixels(png) {
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", "pipe:0", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"], { input: png, maxBuffer: 1 << 26 });
  let n = 0;
  for (const v of r.stdout ?? []) if (v > 40) n++;
  return n;
}

const PROFILES = [
  { name: "phone", viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  { name: "desktop", viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
];

async function driveHome(run, endpoint, cap, c, before = false) {
  const { paths } = run;
  const check = before ? () => {} : c.check;
  const home = await get(`${endpoint}/`);
  const html = home.body.toString("utf8");
  writeFileSync(join(cap, "home.html"), html);
  const csp = home.headers.get("content-security-policy") ?? "";
  const promise = [...html.matchAll(/<div class="w">.*?<ul>(.*?)<\/ul>/g)].flatMap((m) => [...m[1].matchAll(/<li>([^<]*)<\/li>/g)].map((l) => l[1]));
  const codes = [...html.matchAll(/<code>([^<]*)<\/code>/g)].map((m) => m[1]);
  const source = /<a class="src" href="(https:\/\/github\.com\/[^"]+)"/.exec(html)?.[1];
  check(
    "home: / sets the headline over the sky and gives npx wywa, the privacy promise and the source, under a policy of hashes",
    home.status === 200 && html.includes('<div class="sky" aria-hidden="true"><canvas>') && /<h1><span>The world your agents built<\/span>/.test(html) && promise.length === 4 && promise.includes("Opening a post uploads only the wide card, the post numbers, the year and the constellation.") && codes.length > 0 && codes.every((t) => t === "npx wywa") && Boolean(source) && /^default-src 'none'/.test(csp) && !/unsafe-inline|data:/.test(csp),
    `status ${home.status}; ${promise.length} promise lines; commands ${JSON.stringify(codes)}; source ${source ?? "none"}`,
  );
  const image = /<meta property="og:image" content="([^"]+)"/.exec(html)?.[1] ?? "";
  const hasLocalCard = image === `${endpoint}/a/home-wide.png`;
  const card = hasLocalCard ? await get(image) : { status: 0, type: "", body: Buffer.alloc(0) };
  const size = card.body.length > 24 ? `${card.body.readUInt32BE(16)}x${card.body.readUInt32BE(20)}` : "no image";
  check("home: the unfurl is a large card, a 1200 x 675 PNG from this host", hasLocalCard && /name="twitter:card" content="summary_large_image"/.test(html) && card.status === 200 && card.type === "image/png" && size === "1200x675", `${image || "no og:image"}: ${card.status} ${card.type} ${size}`);
  const fontUrls = [...html.matchAll(/<link rel="preload" href="(\/a\/[^"]+\.woff2)" as="font"/g)].map((m) => m[1]);
  const fonts = await Promise.all(fontUrls.map((u) => get(`${endpoint}${u}`)));
  check("home: its three faces load from /a/ as woff2 cached for a year, under font-src 'self'", fontUrls.length === 3 && fonts.every((f) => f.status === 200 && f.type === "font/woff2" && /max-age=31536000, immutable/.test(f.headers.get("cache-control") ?? "")) && /font-src 'self'(;|$)/.test(csp), `${fontUrls.join(", ") || "no preloads"}: ${fonts.map((f) => `${f.status} ${f.type}`).join(", ")}`);
  if (home.status !== 200) return;

  await withBrowser(paths, "chromium for the home page", async (browser) => {
    for (const p of PROFILES) {
      const ctx = await browser.newContext({ ...p, permissions: ["clipboard-read", "clipboard-write"] });
      const off = [];
      const errors = [];
      await ctx.route("**/*", (r) => {
        const u = r.request().url();
        if (u.startsWith(`${endpoint}/`) || /^(data|blob):/.test(u)) return r.continue();
        off.push(u);
        return r.abort();
      });
      await ctx.addInitScript(() => {
        window.__csp = [];
        document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
      });
      const page = await ctx.newPage();
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`${endpoint}/`);
      if (before) await page.evaluate(() => fetch("https://example.org/").catch(() => {}));
      const serif = await page.evaluate(async () => (await document.fonts.ready, document.fonts.check('400 80px "Instrument Serif"') && document.fonts.check('italic 400 80px "Instrument Serif"')));
      await page.waitForTimeout(before ? 0 : 6000);
      const sky = await page.evaluate(() => !document.querySelector(".sky canvas").hidden);
      if (!before) await page.screenshot({ path: join(cap, `home-${p.name}.png`) });
      // The words alone light thousands of pixels, so the sky is measured with them hidden (through the style object, which the policy allows).
      const words = (v) => page.evaluate((v) => document.querySelectorAll("main,header").forEach((el) => (el.style.visibility = v)), v);
      await words("hidden");
      const lit = litPixels(await page.screenshot({ scale: "css" }));
      await words("");
      c.check(`home ${p.name}: the headline is set in Instrument Serif and the sky alone lights the page`, serif && sky && lit >= 100, `serif ${serif}, sky ${sky ? "drawn" : "hidden"}, ${lit} lit pixels with the words hidden`);
      const copy = page.locator(".stack > .copy");
      if (!before) await copy.click();
      await page.waitForTimeout(150);
      const said = await copy.locator(".hint").textContent();
      const clip = await page.evaluate(() => navigator.clipboard.readText());
      c.check(`home ${p.name}: the copy button puts npx wywa on the clipboard and says copied`, said === "copied" && clip === "npx wywa", `${JSON.stringify(said)}, clipboard ${JSON.stringify(clip)}`);
      const violations = await page.evaluate(() => window.__csp);
      c.check(`home ${p.name}: no request left the stand-in, nothing broke the policy, no page error`, off.length === 0 && violations.length === 0 && errors.length === 0, `${off.length} off the stand-in, ${violations.length} violations${violations.length ? `: ${violations.slice(0, 3).join("; ")}` : ""}, ${errors.length} errors`);
      await ctx.close();
    }
  });
}

main(process.argv.slice(2))
  .then((code) => (process.exitCode = code))
  .catch((e) => {
    console.error(`drive-link: ${e.message}`);
    process.exitCode = e instanceof Refusal ? e.code : EXIT.failed;
  });
