// node share-link/scripts/check-host.mjs URL
// Runs the link flow against a running host: rejections on a pending link,
// a full upload, view and delete through the client, the unfurl meta read as
// a crawler would, and creates until the host's rate limit refuses one.
// Uses the synthetic files.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createLink, deleteLink } from "../client/upload.mjs";
import { inspectPng } from "../shared/media.mjs";
import { FILE_SLOTS } from "../shared/safe-json.mjs";
import { manifest, rawCreate, sha256 } from "../test/helpers.mjs";
import { SYNTHETIC, syntheticFiles, syntheticShare } from "../test/synthetic.mjs";

const base = process.argv[2];
if (process.env.WYWO_LINK_TEST === "1" || process.env.CI) {
  console.error("check-host is for manual runs. Automated checks use the local stand-in.");
  process.exit(2);
}
if (!base) {
  console.error("usage: node share-link/scripts/check-host.mjs URL");
  process.exit(2);
}
const files = syntheticFiles();
const share = syntheticShare();
const results = [];
const check = async (name, fn) => {
  try {
    await fn();
    results.push(["ok", name]);
  } catch (e) {
    results.push(["FAIL", `${name}: ${e.message}`]);
  }
};

const m = manifest();
const exif = readFileSync(join(SYNTHETIC, "exif-wide.png"));
const { res: pendingRes, body: pending } = await rawCreate(base, { files: m });
await check("create a pending link", () => assert.equal(pendingRes.status, 201));
const up = Object.fromEntries((pending.uploads ?? []).map((u) => [u.slot, u]));
const send = (slot, data, headers = {}) => fetch(up[slot].url, { method: "PUT", headers: { ...up[slot].headers, ...headers }, body: data });

await check("wrong content type is 415", async () => assert.equal((await send("wide", readFileSync(files.wide), { "content-type": "image/jpeg" })).status, 415));
await check("a body larger than declared is 413", async () => assert.equal((await send("story", Buffer.concat([readFileSync(files.story), Buffer.alloc(64)]))).status, 413));
await check("a PNG that is not what was declared is 422", async () => assert.equal((await send("wide", Buffer.concat([exif.subarray(0, m.find((f) => f.slot === "wide").bytes)]))).status, 422));
await check("a wrong upload token is 403", async () => assert.equal((await send("feed", readFileSync(files.feed), { authorization: `Bearer ${"Z".repeat(43)}` })).status, 403));
await check("a pending link is not public", async () => assert.equal((await fetch(pending.url)).status, 404));

let link;
const t0 = performance.now();
await check("upload through the client", async () => {
  link = await createLink({ endpoint: base, files, share });
});
const uploadMs = Math.round(performance.now() - t0);

if (link) {
  await check("page, media, range and record", async () => {
    const page = await fetch(link.url);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /made on their machine; only these files were uploaded/);
    assert.equal(page.headers.get("set-cookie"), null);
    for (const [slot, path] of Object.entries(files)) {
      const r = await fetch(`${link.url}/${slot}.${FILE_SLOTS[slot].ext}`);
      assert.equal(sha256(Buffer.from(await r.arrayBuffer())), sha256(readFileSync(path)), slot);
    }
    const part = await fetch(`${link.url}/clip.mp4`, { headers: { range: "bytes=100-199" } });
    assert.equal(part.status, 206);
    assert.equal((await part.arrayBuffer()).byteLength, 100);
    assert.deepEqual((await (await fetch(`${link.url}/share.json`)).json()).share, share);
  });
  await check("unfurl meta as Twitterbot reads it", async () => {
    const html = await (await fetch(link.url, { headers: { "user-agent": "Twitterbot/1.0" } })).text();
    const head = html.slice(0, html.indexOf("</head>"));
    const tag = (k) => new RegExp(`<meta (?:property|name)="${k}" content="([^"]*)"`).exec(head)?.[1];
    assert.equal(tag("twitter:card"), "summary_large_image");
    assert.equal(tag("og:image"), `${link.url}/wide.png`);
    assert.equal(tag("og:url"), link.url);
    const img = new Uint8Array(await (await fetch(tag("og:image"))).arrayBuffer());
    const png = inspectPng(img);
    assert.deepEqual([png.width, png.height], [1200, 675]);
  });
  await check("a bad delete token is 403 and deletes nothing", async () => {
    const r = await fetch(`${base}/api/links/${link.id}`, { method: "DELETE", headers: { authorization: `Bearer ${"Q".repeat(43)}` } });
    assert.equal(r.status, 403);
    assert.equal((await fetch(link.url)).status, 200);
  });
  await check("delete with the token", async () => {
    await deleteLink(link);
    assert.equal((await fetch(link.url)).status, 404);
    assert.equal((await fetch(`${link.url}/clip.mp4`)).status, 404);
  });
}

await check("PERSONAL fields are 422 by name", async () => {
  const { res, body } = await rawCreate(base, { share: { ...share, projects: [{ label: "x" }] } });
  assert.equal(res.status, 422);
  assert.match(body.errors.join(), /projects is a PERSONAL field/);
});
let creates = 3;
await check("creates are refused with 429 once over the limit", async () => {
  for (; creates < 12; creates++) {
    const { res } = await rawCreate(base);
    if (res.status === 429) return assert.ok(Number(res.headers.get("retry-after")) > 0);
    assert.equal(res.status, 201);
  }
  assert.fail("no 429 after 12 creates");
});

for (const [s, msg] of results) console.log(`${s.padEnd(4)} ${msg}`);
console.log(`upload of ${Object.values(files).reduce((n, f) => n + readFileSync(f).length, 0)} bytes took ${uploadMs} ms; create number ${creates + 1} was refused`);
process.exit(results.some(([s]) => s === "FAIL") ? 1 : 0);
