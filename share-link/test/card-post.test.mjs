import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createLink, deleteLink } from "../client/upload.mjs";
import { memoryLimiter } from "../server/limiter.mjs";
import { manifest, put, rawCreate, sha256, withServer } from "./helpers.mjs";
import { syntheticFiles } from "./synthetic.mjs";

const { wide, story, still } = syntheticFiles();
const share = {
  v: 1, year: 2026, archetype: "foreman",
  headline: ["aloneMinutes", "peakParallel"],
  numbers: { aloneMinutes: 120, peakParallel: 2 },
};
const headline = "While I was AFK, my agents worked 2 hours without me, 2 at once at their peak.";
const wideFiles = manifest({ wide });
const card = (endpoint) => createLink({ endpoint, kind: "card", share, files: { wide } });
const rawCard = (endpoint, files = wideFiles, doc = share) => rawCreate(endpoint, { share: doc, files, extra: { kind: "card" } });

test("a card post publishes its own wide image and complete social tags, and the delete code removes both", async () => {
  await withServer({}, async ({ url }) => {
    const link = await card(url);
    const page = await fetch(link.url);
    assert.equal(page.status, 200);
    const html = await page.text();
    const image = `${link.url}/wide.png`;
    const tags = Object.fromEntries([...html.matchAll(/<meta (?:property|name)="([^"]+)" content="([^"]+)">/g)].map(([, name, value]) => [name, value]));
    assert.equal(tags["twitter:card"], "summary_large_image");
    assert.equal(tags["og:url"], link.url);
    assert.equal(tags["og:image"], image);
    assert.equal(tags["og:image:type"], "image/png");
    assert.equal(tags["og:image:width"], "1200");
    assert.equal(tags["og:image:height"], "675");
    assert.match(tags["og:title"], /2 hours/);
    assert.ok(tags["og:description"].startsWith(headline));
    assert.match(tags["og:image:alt"], /2026 constellation card.*2 hours without me/);
    for (const tag of ["title", "description", "image", "image:alt"]) assert.equal(tags[`twitter:${tag}`], tags[`og:${tag}`]);
    assert.ok(html.includes(`<h1>${headline}</h1>`));
    assert.match(html, /<a href="\/">What is this\?<\/a>/);
    assert.match(html, /<code>npx wywa<\/code>/);
    assert.doesNotMatch(html, /<video\b|data-src=/);
    const png = await fetch(image);
    assert.equal(png.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await png.arrayBuffer()), readFileSync(wide));
    const { files, share: stored } = await (await fetch(`${link.url}/share.json`)).json();
    assert.deepEqual(Object.keys(files), ["wide"]);
    assert.deepEqual(stored, share);
    for (const path of ["clip.mp4", "still.jpg"]) assert.equal((await fetch(`${link.url}/${path}`)).status, 404);
    await assert.rejects(deleteLink({ ...link, deleteToken: "B".repeat(43) }), { status: 403 });
    await deleteLink(link);
    for (const target of [link.url, image]) assert.equal((await fetch(target)).status, 404);
  });
});

test("card posts reject extra files or numbers and validate the wide PNG dimensions and type", async () => {
  await withServer({}, async ({ url }) => {
    assert.equal((await rawCard(url, manifest({ wide, still }))).res.status, 422);
    assert.equal((await rawCard(url, [], share)).res.status, 422);
    assert.equal((await rawCard(url, wideFiles, { ...share, numbers: { ...share.numbers, prompts: 17 } })).res.status, 422);
    assert.equal((await rawCard(url, [{ ...wideFiles[0], bytes: 5 * 1024 * 1024 + 1 }])).res.status, 413);
    const png = wideFiles[0].data;
    const empty = Buffer.concat([png.subarray(0, 33), png.subarray(-12)]);
    const blank = await rawCard(url, [{ slot: "wide", bytes: empty.length, sha256: sha256(empty) }]);
    assert.equal(blank.res.status, 201);
    const emptyPicture = await put(blank.body.uploads[0], empty);
    assert.equal(emptyPicture.res.status, 422);
    assert.match(emptyPicture.body.error, /without a complete picture/);
    for (const [path, error] of [[story, /must be 1200 × 675/], [still, /not a PNG/]]) {
      const files = manifest({ wide: path });
      const { res, body } = await rawCard(url, files);
      assert.equal(res.status, 201);
      const upload = body.uploads[0];
      assert.equal((await put(upload, files[0].data, { "content-type": "image/jpeg" })).res.status, 415);
      const unexpected = { ...upload, url: upload.url.replace(/wide$/, "still") };
      assert.equal((await put(unexpected, files[0].data)).res.status, 404);
      const result = await put(upload, files[0].data);
      assert.equal(result.res.status, 422);
      assert.match(result.body.error, error);
    }
  });
});

test("card posts share the create and upload limits and the daily cap with full links", async () => {
  const limiter = memoryLimiter({
    create: { limit: 2, periodMs: 60_000 },
    upload: { limit: 1, periodMs: 60_000 },
    delete: { limit: 1, periodMs: 60_000 },
  });
  await withServer({ handlerOptions: { limiter } }, async ({ url }) => {
    const first = await rawCard(url);
    const next = await rawCard(url);
    assert.equal(first.res.status, 201);
    assert.equal(next.res.status, 201);
    assert.equal((await rawCreate(url)).res.status, 429);
    assert.equal((await put(first.body.uploads[0], wideFiles[0].data)).res.status, 200);
    assert.equal((await put(next.body.uploads[0], wideFiles[0].data)).res.status, 429);
    await deleteLink(first.body);
    await assert.rejects(deleteLink(next.body), { status: 429 });
  });
  await withServer({ handlerOptions: { dailyLinkCap: 1 } }, async ({ url }) => {
    await card(url);
    assert.equal((await rawCreate(url)).res.status, 503);
  });
});

test("a card and its image stop resolving after a year, and the sweep removes the expired record", async () => {
  const created = Date.UTC(2026, 11, 6);
  let now = created;
  await withServer({ handlerOptions: { now: () => now } }, async (server) => {
    const link = await card(server.url);
    assert.equal(link.expiresAt, "2027-12-06T00:00:00.000Z");
    now = Date.parse(link.expiresAt) - 1;
    assert.equal((await fetch(link.url)).status, 200);
    now++;
    for (const target of [link.url, `${link.url}/wide.png`]) assert.equal((await fetch(target)).status, 404);
    assert.equal(await server.handler.sweep(), 1);
    await assert.rejects(deleteLink(link), { status: 404 });
  });
});
