// The Cloudflare and Vercel store adapters, run through the whole flow against
// in-memory fakes of an R2 bucket and of the @vercel/blob SDK. The fakes copy
// the documented behaviour each adapter relies on; they are not the services.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ARCHETYPE_NAMES } from "../server/copy.mjs";
import { createLink, deleteLink } from "../client/upload.mjs";
import { bindingLimiter, r2Store } from "../hosts/cloudflare/r2.mjs";
import worker from "../hosts/cloudflare/worker.mjs";
import { blobStore } from "../hosts/vercel/blob.mjs";
import { startLocal } from "../hosts/local/server.mjs";
import { createHandler } from "../server/handler.mjs";
import { sha256 } from "./helpers.mjs";
import { syntheticFiles, syntheticShare } from "./synthetic.mjs";

const files = syntheticFiles();
const share = syntheticShare();
const stream = (bytes) => new Response(bytes).body;

function fakeR2() {
  const objects = new Map();
  return {
    objects,
    async put(key, body, { httpMetadata }) {
      objects.set(key, { bytes: new Uint8Array(body), httpMetadata });
    },
    async get(key, opts) {
      const o = objects.get(key);
      if (!o) return null;
      const r = opts?.range;
      const bytes = r ? o.bytes.subarray(r.offset, r.offset + r.length) : o.bytes;
      return { body: stream(bytes), size: o.bytes.length, httpMetadata: o.httpMetadata };
    },
    async head(key) {
      const o = objects.get(key);
      return o ? { size: o.bytes.length, httpMetadata: o.httpMetadata } : null;
    },
    async delete(keys) {
      for (const k of [].concat(keys)) objects.delete(k);
    },
    async list({ prefix, delimiter, cursor }) {
      const all = [...new Set([...objects.keys()].filter((k) => k.startsWith(prefix)).map((k) => prefix + k.slice(prefix.length).split(delimiter)[0] + delimiter))].sort();
      const start = Number(cursor ?? 0);
      const page = all.slice(start, start + 2);
      return { delimitedPrefixes: page, truncated: start + 2 < all.length, cursor: String(start + 2) };
    },
  };
}

function fakeRateBinding(limit) {
  const counts = new Map();
  return { async limit({ key }) {
    counts.set(key, (counts.get(key) ?? 0) + 1);
    return { success: counts.get(key) <= limit };
  } };
}

/** @vercel/blob as the adapter uses it, with presigned PUTs served by a fake CDN that enforces type and size. */
async function fakeBlob() {
  const objects = new Map();
  const cache = new Map();
  const grants = new Map();
  const cdn = createServer(async (req, res) => {
    const g = grants.get(new URL(req.url, "http://x").searchParams.get("sig"));
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const bytes = new Uint8Array(Buffer.concat(chunks));
    if (!g || g.validUntil < Date.now()) return res.writeHead(403).end();
    const type = { mp4: "video/mp4", jpg: "image/jpeg", png: "image/png" }[g.pathname.split(".").pop()];
    if (!g.allowedContentTypes.includes(type) || req.headers["content-type"] !== type) return res.writeHead(400).end();
    if (bytes.length > g.maximumSizeInBytes) return res.writeHead(413).end();
    if (objects.has(g.pathname) && !g.allowOverwrite) return res.writeHead(409).end();
    objects.set(g.pathname, { bytes, contentType: type });
    res.writeHead(200, { "content-type": "application/json" }).end("{}");
  });
  await new Promise((r) => cdn.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${cdn.address().port}`;
  class BlobNotFoundError extends Error {}
  const sdk = {
    async put(pathname, body, o) {
      assert.equal(o.access, "private");
      objects.set(pathname, { bytes: new Uint8Array(body), contentType: o.contentType });
    },
    async head(pathname) {
      const o = objects.get(pathname);
      if (!o) throw new BlobNotFoundError();
      return { size: o.bytes.length, contentType: o.contentType };
    },
    async get(pathname, o) {
      const b = objects.get(pathname);
      if (b) cache.set(pathname, b);
      else if (o.useCache === false || !cache.has(pathname)) return null;
      const blob = b ?? cache.get(pathname);
      const m = /^bytes=(\d+)-(\d+)$/.exec(o.headers?.range ?? "");
      const bytes = m ? blob.bytes.subarray(Number(m[1]), Number(m[2]) + 1) : blob.bytes;
      const headers = new Headers(m ? { "content-range": `bytes ${m[1]}-${m[2]}/${blob.bytes.length}` } : {});
      return { statusCode: m ? 206 : 200, stream: stream(bytes), headers, blob: { size: bytes.length, contentType: blob.contentType } };
    },
    async del(paths) {
      for (const p of [].concat(paths)) objects.delete(p);
    },
    async list({ prefix, cursor }) {
      const folders = [...new Set([...objects.keys()].filter((k) => k.startsWith(prefix)).map((k) => prefix + k.slice(prefix.length).split("/")[0] + "/"))].sort();
      const start = Number(cursor ?? 0);
      return { blobs: [], folders: folders.slice(start, start + 2), hasMore: start + 2 < folders.length, cursor: String(start + 2) };
    },
    async issueSignedToken(o) {
      assert.deepEqual(o.operations, ["put"]);
      return { delegation: o };
    },
    async presignUrl(signed, o) {
      assert.equal(o.pathname, signed.delegation.pathname);
      const sig = crypto.randomUUID();
      grants.set(sig, { ...signed.delegation, ...o });
      return { presignedUrl: `${base}/${o.pathname}?sig=${sig}` };
    },
  };
  return { sdk, objects, close: () => new Promise((r) => cdn.close(r)) };
}

async function flow(store, extra = {}) {
  const server = await startLocal({ store, handlerOptions: extra });
  try {
    const link = await createLink({ endpoint: server.url, files, share });
    const page = await fetch(link.url);
    assert.equal(page.status, 200);
    assert.ok((await page.text()).includes(ARCHETYPE_NAMES.foreman));
    const clip = await fetch(`${link.url}/clip.mp4`);
    assert.equal(sha256(Buffer.from(await clip.arrayBuffer())), sha256(readFileSync(files.clip)));
    const part = await fetch(`${link.url}/clip.mp4`, { headers: { range: "bytes=0-1023" } });
    assert.equal(part.status, 206);
    assert.equal((await part.arrayBuffer()).byteLength, 1024);
    await deleteLink(link);
    assert.equal((await fetch(link.url)).status, 404);
    return server;
  } finally {
    await server.close();
  }
}

test("Cloudflare: R2 store and rate-limit bindings through the whole flow", async () => {
  const bucket = fakeR2();
  await flow(r2Store(bucket), { limiter: bindingLimiter({ create: fakeRateBinding(100), upload: fakeRateBinding(100), delete: fakeRateBinding(100) }) });
  assert.deepEqual([...bucket.objects.keys()].filter((k) => k.startsWith("links/")), []);

  const limiter = bindingLimiter({ create: fakeRateBinding(3) });
  const results = [];
  for (let i = 0; i < 4; i++) results.push((await limiter.limit("create", "k")).ok);
  assert.deepEqual(results, [true, true, true, false]);
});

test("Cloudflare: the old domain serves the link API and redirects share pages", async () => {
  const oldOrigin = "https://whileyouwereout.dev";
  const origin = "https://recap.example";
  const env = { LINKS: fakeR2(), PUBLIC_ORIGIN: origin };
  const call = (url, init) => worker.fetch(new Request(url, init), env);
  const media = Object.entries(files).map(([slot, path]) => ({ slot, bytes: readFileSync(path) }));
  const created = await call(oldOrigin + "/api/links", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ share, files: media.map(({ slot, bytes }) => ({ slot, bytes: bytes.length, sha256: sha256(bytes) })) }),
  });
  assert.equal(created.status, 201, "the legacy create request must reach the API");
  const link = await created.json();
  const linkPath = `/${link.id}`;
  assert.equal(link.url, origin + linkPath);

  for (const { slot, bytes } of media) {
    const upload = link.uploads.find((u) => u.slot === slot);
    const path = `/api/links/${link.id}/${slot}`;
    assert.equal(upload.url, origin + path);
    const response = await call(oldOrigin + path, { method: upload.method, headers: upload.headers, body: bytes });
    assert.equal(response.status, 200, `legacy upload for ${slot}`);
  }
  const commitPath = `/api/links/${link.id}/commit`;
  assert.equal(link.commit.url, origin + commitPath);
  const committed = await call(oldOrigin + commitPath, { method: link.commit.method, headers: link.commit.headers });
  assert.equal(committed.status, 200);
  assert.equal((await committed.json()).url, origin + linkPath);

  for (const path of ["/", linkPath, "/a/home-wide.png"]) {
    for (const method of ["GET", "HEAD"]) {
      const suffix = `${path}?from=old%2Flink&tag=1&tag=2`;
      const redirect = await call(oldOrigin + suffix, { method });
      assert.equal(redirect.status, 301);
      assert.equal(redirect.headers.get("location"), origin + suffix);
      if (method === "HEAD") assert.equal(redirect.body, null);
      const destination = await call(redirect.headers.get("location"), { method });
      assert.equal(destination.status, 200);
      assert.equal(destination.headers.get("location"), null);
    }
  }

  const wide = readFileSync(files.wide);
  const cardCreate = await call(oldOrigin + "/api/links", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      kind: "card",
      share: { v: 1, year: 2026, archetype: "foreman", headline: ["prompts"], numbers: { prompts: 17 } },
      files: [{ slot: "wide", bytes: wide.length, sha256: sha256(wide) }],
    }),
  });
  assert.equal(cardCreate.status, 201);
  const card = await cardCreate.json();
  const [upload] = card.uploads;
  assert.equal((await call(upload.url, { method: upload.method, headers: upload.headers, body: wide })).status, 200);
  assert.equal((await call(card.commit.url, { method: card.commit.method, headers: card.commit.headers })).status, 200);
  const cardPath = new URL(card.url).pathname;
  const cardRedirect = await call(oldOrigin + cardPath);
  assert.equal(cardRedirect.status, 301);
  assert.equal(cardRedirect.headers.get("location"), card.url);
  const cardPage = await call(card.url);
  assert.match(await cardPage.text(), /17 prompts to my coding agents/);
  const cardImage = await call(`${card.url}/wide.png`);
  assert.deepEqual(Buffer.from(await cardImage.arrayBuffer()), wide);

  const doubleSlash = await call(oldOrigin + "//example.invalid/?to=away");
  assert.equal(doubleSlash.headers.get("location"), origin + "//example.invalid/?to=away");

  const deleted = await call(`${oldOrigin}/api/links/${link.id}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${link.deleteToken}` },
  });
  assert.equal(deleted.status, 200);
  assert.deepEqual(await deleted.json(), { deleted: true, id: link.id });
  assert.equal((await call(link.url)).status, 404);
});

test("Cloudflare: the sweep pages through R2 and removes only stale links", async () => {
  const bucket = fakeR2();
  let clock = Date.now();
  const server = await startLocal({ store: r2Store(bucket), handlerOptions: { now: () => clock } });
  try {
    const keep = await createLink({ endpoint: server.url, files, share });
    const pending = await (await fetch(`${server.url}/api/links`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ share, files: Object.entries(files).map(([slot, p]) => { const b = readFileSync(p); return { slot, bytes: b.length, sha256: sha256(b) }; }) }),
    })).json();
    clock += 20 * 60_000;
    const handler = createHandler({ store: r2Store(bucket), now: () => clock });
    assert.equal(await handler.sweep(), 1);
    const ids = new Set([...bucket.objects.keys()].filter((k) => k.startsWith("links/")).map((k) => k.split("/")[1]));
    assert.deepEqual([...ids], [keep.url.split("/").pop()]);
    assert.ok(!ids.has(pending.id));
  } finally {
    await server.close();
  }
});

test("Vercel: Blob store with presigned uploads, checked at commit", async () => {
  const blob = await fakeBlob();
  try {
    await flow(blobStore(blob.sdk), { directUploads: true });
    assert.equal([...blob.objects.keys()].filter((k) => k.startsWith("links/")).length, 0);

    const server = await startLocal({ store: blobStore(blob.sdk), handlerOptions: { directUploads: true } });
    try {
      const exifLike = Buffer.concat([readFileSync(files.wide), Buffer.from("trailing")]);
      const body = {
        share,
        files: Object.entries(files).map(([slot, p]) => {
          const b = slot === "wide" ? exifLike : readFileSync(p);
          return { slot, bytes: b.length, sha256: sha256(b) };
        }),
      };
      const created = await (await fetch(`${server.url}/api/links`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
      assert.ok(created.uploads.every((u) => u.url.includes("?sig=")), "uploads go straight to storage");
      for (const u of created.uploads) {
        const data = u.slot === "wide" ? exifLike : readFileSync(files[u.slot]);
        assert.equal((await fetch(u.url, { method: "PUT", headers: u.headers, body: data })).status, 200);
      }
      const commit = await fetch(created.commit.url, { method: "POST", headers: created.commit.headers });
      assert.equal(commit.status, 422, "bytes that reached storage unchecked are checked at commit");
      assert.match((await commit.json()).error, /data after the end of the PNG/);
      assert.equal([...blob.objects.keys()].filter((k) => k.includes(created.id)).length, 0, "a refused link leaves nothing behind");

      const over = await fetch(created.uploads[0].url, { method: "PUT", headers: created.uploads[0].headers, body: new Uint8Array(9 * 1024 * 1024) });
      assert.equal(over.status, 413);
    } finally {
      await server.close();
    }
  } finally {
    await blob.close();
  }
});
