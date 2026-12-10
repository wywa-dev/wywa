import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ARCHETYPE_NAMES, stat } from "../server/copy.mjs";
import { FAVICON_LINKS, renderHome } from "../server/page.mjs";
import { publicRecord } from "../server/record.mjs";
import { GITHUB_URL } from "../server/home.mjs";
import { LOOK } from "../server/look.gen.mjs";
import { createLink, deleteLink } from "../client/upload.mjs";
import { shareFromRecap } from "../shared/safe-json.mjs";
import { inlineParts, sha256, TMP, withServer } from "./helpers.mjs";
import { REPO, SYNTHETIC, sampleRecap, syntheticFiles, syntheticShare } from "./synthetic.mjs";

const feedFiles = syntheticFiles();
const share = syntheticShare();
const cspHash = (text) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;
function assertStrictCsp(html, csp, what) {
  const { scripts, styles } = inlineParts(html);
  assert.ok(scripts.length === 1 && styles.length === 1, `${what}: one inline script and one inline style`);
  const want = [
    "default-src 'none'",
    "img-src 'self'",
    "media-src 'self'",
    "font-src 'self'",
    `style-src ${cspHash(styles[0])}`,
    `script-src ${cspHash(scripts[0])}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ];
  const got = (csp ?? "").split(";").map((d) => d.trim()).filter(Boolean);
  assert.deepEqual(got, want, `${what}: exact CSP directive list`);
}
/** The CTA's quiet links, each as its href and its text. */
function ctaAlso(html) {
  const block = /<div class="cta">[\s\S]*?<p class="also">([\s\S]*?)<\/p>[\s\S]*?<\/div>/.exec(html)?.[1] ?? "";
  return [...block.matchAll(/<a ([^>]*)>([^<]*)<\/a>/g)].map((m) => {
    const label = /aria-label="([^"]*)"/.exec(m[1])?.[1];
    const link = [/href="([^"]+)"/.exec(m[1])?.[1], m[2]];
    return label === undefined ? link : [...link, label.replace(/&nbsp;/g, " ")];
  });
}
// The home link's text is short; its accessible name starts with that text (label in name) and says where it goes.
const QUIET_LINKS = [["/", "What is this?", "What is this? About while you were away"], [GITHUB_URL, "Source on GitHub"]];

function walk(dir) {
  return readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
}

for (const direct of [false, true]) {
  const files = direct ? { ...feedFiles, clip: join(SYNTHETIC, "clip-vertical.mp4"), still: join(SYNTHETIC, "still-vertical.jpg") } : feedFiles;
  const [width, height] = direct ? [1008, 1792] : [1080, 1350];
  test(`upload, view and delete${direct ? " a vertical clip with direct-to-storage uploads" : " a feed clip"}`, async () => {
    await withServer({ direct }, async (server, dir) => {
      const seen = [];
      const tracked = async (url, init) => {
        const res = await fetch(url, init);
        seen.push(res);
        return res;
      };
      const progress = [];
      const link = await createLink({ endpoint: server.url, files, share, fetch: tracked, onProgress: (p) => progress.push(p.slot) });
      assert.match(link.url, new RegExp(`^${server.url}/[A-Za-z0-9_-]{16}$`));
      assert.match(link.deleteToken, /^[A-Za-z0-9_-]{43}$/);
      assert.deepEqual(progress, ["clip", "still", "wide", "story", "feed"]);

      const page = await fetch(link.url);
      seen.push(page);
      assert.equal(page.status, 200);
      const html = await page.text();
      const video = /<video [^>]+>[\s\S]*?<\/video>/.exec(html)?.[0] ?? "";
      assert.ok(video.includes(`preload="none" poster="${link.url}/still.jpg" width="${width}" height="${height}"`), `the clip's poster is its own first frame, and nothing loads before play: ${video}`);
      assert.ok(!/\.png/.test(video), `no card stands in for the clip: ${video}`);
      assert.ok(video.includes(`<source src="${link.url}/clip.mp4#t=0.001" type="video/mp4">`), video);
      assert.ok(html.includes(`<td>while-you-were-away-first-frame.jpg</td><td>${Math.round(statSync(files.still).size / 1024)} KB</td><td>${sha256(readFileSync(files.still))}</td>`), "the uploaded list names the still");
      assert.match(html, /uploaded only these five files/);
      assert.ok(html.includes(`<h1 class="${LOOK.roles.name}">${ARCHETYPE_NAMES.foreman}</h1>`), "the name takes look/constellation.json's name colour");
      for (const k of share.headline) {
        const tone = LOOK.roles.numbers[k] ?? LOOK.roles.otherNumbers;
        assert.ok(html.includes(`<dd class="${tone}">${stat(share, k).value}</dd>`), `${k} is drawn ${tone}, the colour of what it counts`);
      }
      assert.match(html, /made on their machine; only these files were uploaded/);
      assert.match(html, /npx wywa/);
      assert.match(html, /holds its delete code\./);
      assert.match(html, /Made this link\? Delete it with the command wywa printed\./);
      const hrefs = [...html.matchAll(/<a [^>]*href="([^"]+)"/g)].map((m) => m[1]);
      assert.deepEqual(ctaAlso(html), QUIET_LINKS, "the CTA carries quiet links to / and GitHub");
      assert.doesNotMatch(html, /sample story/i, "/ is the front page, not a sample story");
      for (const h of hrefs) {
        assert.ok(h === "/" || h === GITHUB_URL || h.startsWith("#") || h.startsWith(`${link.url}/`), `unexpected link target on page: ${h}`);
      }
      const codes = [...html.matchAll(/<code>([^<]*)<\/code>/g)].map((m) => m[1]);
      assert.ok(codes.length > 0 && codes.every((c) => c === "npx wywa"), `codes: ${codes}`);
      for (const k of Object.keys(share.numbers)) assert.ok(html.includes(`>${stat(share, k).value}<`), `${k} is not shown on the page`);
      assertStrictCsp(html, page.headers.get("content-security-policy"), "link page");
      assert.equal(page.headers.get("referrer-policy"), "no-referrer");

      for (const [slot, path] of Object.entries(files)) {
        const res = await fetch(`${link.url}/${slot}.${{ clip: "mp4", still: "jpg" }[slot] ?? "png"}`);
        seen.push(res);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("content-type"), { clip: "video/mp4", still: "image/jpeg" }[slot] ?? "image/png");
        assert.equal(sha256(Buffer.from(await res.arrayBuffer())), sha256(readFileSync(path)), `${slot} came back different`);
      }
      const wide = seen.find((res) => res.url === `${link.url}/wide.png`);
      const etag = wide.headers.get("etag");
      assert.ok(etag, "the wide card has a validator");
      let wideReads = 0;
      const get = server.store.get;
      server.store.get = (key, options) => {
        if (key.endsWith("/wide.png")) wideReads++;
        return get(key, options);
      };
      for (const [method, validator] of [["GET", etag], ["HEAD", `"different", W/${etag}`], ["GET", "*"]]) {
        const replay = await fetch(wide.url, { method, headers: { "if-none-match": validator } });
        assert.equal(replay.status, 304);
        assert.equal(replay.headers.get("cache-control"), "no-cache");
        assert.equal(replay.headers.get("etag"), etag);
        assert.equal(await replay.text(), "");
      }
      assert.equal(wideReads, 0);
      const ranged = await fetch(`${link.url}/clip.mp4`, { headers: { range: "bytes=1000-1999" } });
      assert.equal(ranged.status, 206);
      assert.equal(ranged.headers.get("content-range"), `bytes 1000-1999/${statSync(files.clip).size}`);
      assert.deepEqual(Buffer.from(await ranged.arrayBuffer()), readFileSync(files.clip).subarray(1000, 2000));
      const head = await fetch(`${link.url}/clip.mp4`, { method: "HEAD" });
      assert.equal(head.headers.get("content-length"), String(statSync(files.clip).size));

      const manifest = await fetch(`${link.url}/share.json`);
      const record = await manifest.json();
      assert.deepEqual(record.share, share);
      assert.equal(record.files.clip.sha256, sha256(readFileSync(files.clip)));
      assert.equal(record.files.clip.width, width);
      assert.equal(record.files.clip.height, height);
      assert.ok(!JSON.stringify(record).includes("Hash"), "token hashes must not be published");

      for (const res of [...seen, ranged, head, manifest]) {
        assert.equal(res.headers.get("set-cookie"), null);
        if (res.url.startsWith(link.url)) {
          const cache = res.url === link.url || res.url === manifest.url ? "no-store" : "no-cache";
          assert.equal(res.headers.get("cache-control"), cache, new URL(res.url).pathname);
        }
      }
      const stored = walk(dir);
      const written = stored.filter((f) => f.endsWith(".json"));
      assert.ok(written.length >= 2);
      for (const f of written) {
        const text = readFileSync(f, "utf8");
        assert.ok(!/127\.0\.0\.1|::1|::ffff|user-agent|Mozilla|undici/i.test(text), `request details were stored in ${f}`);
      }
      const meta = JSON.parse(readFileSync(written.find((f) => f.endsWith("meta.json")), "utf8"));
      assert.deepEqual(Object.keys(meta).sort(), ["committedAt", "createdAt", "deleteTokenHash", "expiresAt", "files", "id", "share", "status", "v"]);
      const id = link.url.split("/").pop();
      assert.ok(!stored.some((f) => f.includes(".receipt.")), "receipts are removed at commit");

      assert.deepEqual(await deleteLink({ url: link.url, deleteToken: link.deleteToken }), { deleted: true, id });
      const gone = await fetch(link.url);
      assert.equal(gone.status, 404);
      assert.equal(gone.headers.get("cache-control"), "no-store");
      const goneHtml = await gone.text();
      assert.deepEqual(ctaAlso(goneHtml), QUIET_LINKS, "the gone page CTA carries quiet links to / and GitHub");
      assert.doesNotMatch(goneHtml, /sample story/i, "/ is the front page, not a sample story");
      assertStrictCsp(goneHtml, gone.headers.get("content-security-policy"), "gone page");
      for (const path of ["wide.png", "still.jpg", "clip.mp4", "story.png", "feed.png", "share.json"]) {
        const response = await fetch(`${link.url}/${path}`, { headers: { range: "bytes=0-100", "if-none-match": path === "wide.png" ? etag : "*" } });
        assert.equal(response.status, 404, path);
        assert.equal(response.headers.get("cache-control"), "no-store", path);
      }
      assert.equal(wideReads, 0);
      assert.equal(existsSync(join(dir, "links", id)), false, "nothing is left on disk");
      await assert.rejects(deleteLink({ url: link.url, deleteToken: link.deleteToken }), { status: 404 });
    });
  });
}

test("the favicon routes serve the project icons, cacheable, and every page links to them", async () => {
  await withServer({}, async (server) => {
    const routes = [
      ["/favicon.ico", "image/x-icon", "share-link/icons/favicon.ico"],
      ["/favicon-32.png", "image/png", "share-link/icons/favicon-32.png"],
      ["/favicon-16.png", "image/png", "share-link/icons/favicon-16.png"],
      ["/apple-touch-icon.png", "image/png", "share-link/icons/apple-touch-icon.png"],
    ];
    for (const [route, type, file] of routes) {
      const want = readFileSync(join(REPO, file));
      const res = await fetch(`${server.url}${route}`);
      assert.equal(res.status, 200, route);
      assert.equal(res.headers.get("content-type"), type, route);
      assert.equal(res.headers.get("cache-control"), "public, max-age=86400", route);
      assert.equal(res.headers.get("content-length"), String(want.length), route);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff", route);
      assert.equal(res.headers.get("referrer-policy"), "no-referrer", route);
      assert.equal(res.headers.get("set-cookie"), null, route);
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), want, `${route} serves ${file}`);

      const head = await fetch(`${server.url}${route}`, { method: "HEAD" });
      assert.equal(head.status, 200, `HEAD ${route}`);
      assert.equal(head.headers.get("content-type"), type, `HEAD ${route}`);
      assert.equal(head.headers.get("cache-control"), "public, max-age=86400", `HEAD ${route}`);
      assert.equal(head.headers.get("content-length"), String(want.length), `HEAD ${route}`);
      assert.equal(await head.text(), "", `HEAD ${route}`);
    }

    for (const method of ["GET", "HEAD"]) {
      const legacy = await fetch(`${server.url}/favicon.svg`, { method, redirect: "manual" });
      assert.equal(legacy.status, 301, `${method} /favicon.svg`);
      assert.equal(legacy.headers.get("location"), "/favicon-32.png", `${method} /favicon.svg`);
      assert.equal(legacy.headers.get("cache-control"), "public, max-age=86400", `${method} /favicon.svg`);
      assert.equal(legacy.headers.get("x-content-type-options"), "nosniff", `${method} /favicon.svg`);
    }

    const link = await createLink({ endpoint: server.url, files: feedFiles, share });
    try {
      const pages = [
        ["home", await (await fetch(`${server.url}/`)).text()],
        ["link", await (await fetch(link.url)).text()],
        ["missing", await (await fetch(`${server.url}/missing-page`)).text()],
        ["plain home", (await renderHome({ origin: server.url })).html],
      ];
      for (const [label, html] of pages) {
        const head = html.slice(0, html.indexOf("</head>"));
        assert.ok(head.includes(FAVICON_LINKS), `${label}: head includes all favicon links`);
        assert.ok(!head.includes("/favicon.svg"), `${label}: head no longer links to /favicon.svg`);
      }
    } finally {
      await deleteLink({ url: link.url, deleteToken: link.deleteToken });
    }
  });
});

test("the optional longest run stat describes the full run duration", async () => {
  await withServer({}, async (server) => {
    const recap = sampleRecap();
    for (const [run, expected] of [
      [{ minutes: 32, minutesAlone: 7 }, "<b>32</b> minutes, the longest an agent ran in one go"],
      [{ minutes: 1 }, "<b>1</b> minute, the longest an agent ran in one go"],
    ]) {
      recap.agentWork.longestRun = run;
      const share = shareFromRecap(recap, { extra: ["longestRunMinutes"] });
      const link = await createLink({ endpoint: server.url, files: feedFiles, share });
      const page = await fetch(link.url);
      assert.equal(page.status, 200);
      const html = await page.text();
      const longestRun = /<li>(<b>\d+<\/b> [^<]*longest[^<]*)<\/li>/.exec(html)?.[1];
      assert.equal(longestRun, expected);
      await deleteLink(link);
    }
  });
});

test("a link made before the still existed plays its clip's own first frame instead", async () => {
  await withServer({}, async (server, dir) => {
    const link = await createLink({ endpoint: server.url, files: feedFiles, share });
    const id = link.url.split("/").pop();
    const metaFile = join(dir, "links", id, "meta.json");
    const meta = JSON.parse(readFileSync(metaFile, "utf8"));
    delete meta.files.still;
    writeFileSync(metaFile, JSON.stringify(meta));
    rmSync(join(dir, "links", id, "still.jpg"));

    const html = await (await fetch(link.url)).text();
    const video = /<video [^>]+>[\s\S]*?<\/video>/.exec(html)?.[0] ?? "";
    assert.ok(video.includes('preload="metadata" width="1080" height="1350"') && !video.includes("poster="), video);
    assert.ok(video.includes(`<source src="${link.url}/clip.mp4#t=0.001" type="video/mp4">`), video);
    assert.match(html, /uploaded only these four files/);
    assert.ok(!html.includes("first-frame.jpg"));
    assert.equal((await fetch(`${link.url}/still.jpg`)).status, 404);
    assert.equal((await fetch(`${link.url}/clip.mp4`)).status, 200);
    assert.deepEqual(Object.keys((await (await fetch(`${link.url}/share.json`)).json()).files), ["clip", "wide", "story", "feed"]);
    assert.deepEqual(Object.keys(publicRecord(meta).files), ["clip", "wide", "story", "feed"], "the record lists only the files the link holds");
    await deleteLink({ url: link.url, deleteToken: link.deleteToken });
  });
});

test("the plain home page names every file a link uploads", async () => {
  const { html } = await renderHome({ origin: "https://example.test" });
  assert.match(html, /Posting with a preview card asks first and uploads only the wide card, the 3 numbers in your post, the year and the constellation\./);
  assert.match(html, /A full share link asks first and uploads only the cards, the clip, its first frame and the numbers on them\./);
});

test("the stand-in prints one line at start and nothing per request", async () => {
  const dir = join(TMP, `child-${process.pid}`);
  const child = spawn(process.execPath, [join(REPO, "share-link/hosts/local/server.mjs"), "--port", "0", "--dir", dir], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  try {
    const url = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("no start line")), 10_000);
      child.stdout.on("data", () => {
        const m = /on (http:\/\/\S+),/.exec(out);
        if (m) clearTimeout(t), resolve(m[1]);
      });
    });
    const link = await createLink({ endpoint: url, files: feedFiles, share });
    await fetch(link.url);
    await fetch(`${link.url}/wide.png`);
    await fetch(`${url}/nope`);
    await deleteLink({ url: link.url, deleteToken: link.deleteToken });
    assert.equal(out.trim().split("\n").length, 1, out);
  } finally {
    child.kill("SIGTERM");
    await new Promise((r) => child.once("exit", r));
    (await import("node:fs")).rmSync(dir, { recursive: true, force: true });
  }
});
