import assert from "node:assert/strict";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { createLink, deleteLink, LinkError } from "../client/upload.mjs";
import { snapshotUpload } from "../client/prepare.mjs";
import { DEFAULT_RULES, memoryLimiter } from "../server/limiter.mjs";
import { manifest, noNetwork, put, rawCreate, sha256, TMP, withServer } from "./helpers.mjs";
import { SYNTHETIC, syntheticFiles, syntheticShare } from "./synthetic.mjs";

const files = syntheticFiles();
const share = syntheticShare();
const bySlot = (m) => Object.fromEntries(m.map((f) => [f.slot, f]));

test("a file that grows during the confirmation read is refused", async (t) => {
  mkdirSync(TMP, { recursive: true });
  const dir = mkdtempSync(join(TMP, "growing-"));
  const wide = join(dir, "wide.png");
  copyFileSync(files.wide, wide);
  const { open } = fs;
  let grew = false;
  t.mock.method(fs, "open", async (path, ...args) => {
    const file = await open(path, ...args);
    if (path === wide) {
      const read = file.read.bind(file);
      file.read = async (...a) => {
        const result = await read(...a);
        if (!grew) {
          appendFileSync(path, "extra bytes");
          grew = true;
        }
        return result;
      };
    }
    return file;
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    rmSync(dir, { recursive: true, force: true });
  });
  await assert.rejects(snapshotUpload({ files: { ...files, wide }, share }), /wide changed while reading it/);
  assert.equal(grew, true);
});

test("oversize: refused on the machine before any connection, and by the server", async () => {
  const big = join(TMP, "big.mp4");
  (await import("node:fs")).mkdirSync(TMP, { recursive: true });
  (await import("node:fs")).writeFileSync(big, Buffer.alloc(19_000_001));
  const net = noNetwork();
  try {
    await assert.rejects(createLink({ endpoint: "https://link.invalid", files: { ...files, clip: big }, share, fetch: net }), (e) => e instanceof LinkError && e.stage === "check" && /limit is 19000000/.test(e.message));
  } finally {
    (await import("node:fs")).rmSync(big, { force: true });
  }
  assert.equal(net.calls.length, 0);

  await withServer({}, async (server) => {
    const m = manifest();
    m.find((f) => f.slot === "clip").bytes = 19_000_001;
    const { res, body } = await rawCreate(server.url, { files: m });
    assert.equal(res.status, 413);
    assert.match(body.error, /clip is 19000001 bytes; the limit is 19000000/);

    const { body: created } = await rawCreate(server.url);
    const up = created.uploads.find((u) => u.slot === "wide");
    const more = Buffer.concat([readFileSync(files.wide), Buffer.alloc(10)]);
    const r = await put(up, more);
    assert.equal(r.res.status, 413);

    const huge = await fetch(`${server.url}/api/links`, { method: "POST", headers: { "content-type": "application/json" }, body: "x".repeat(9000) });
    assert.equal(huge.status, 413);
  });
});

test("wrong types: content type, bytes that are not the slot's format, EXIF, wrong size", async () => {
  await withServer({}, async (server) => {
    const { body } = await rawCreate(server.url);
    const ups = bySlot(body.uploads.map((u) => ({ ...u })));
    assert.equal((await put(ups.wide, readFileSync(files.wide), { "content-type": "image/jpeg" })).res.status, 415);
    assert.equal((await put(ups.clip, readFileSync(files.clip), { "content-type": "application/octet-stream" })).res.status, 415);

    const exif = readFileSync(join(SYNTHETIC, "exif-wide.png"));
    const m = manifest();
    const wide = m.find((f) => f.slot === "wide");
    Object.assign(wide, { bytes: exif.length, sha256: sha256(exif) });
    const { body: c2 } = await rawCreate(server.url, { files: m });
    const r = await put(c2.uploads.find((u) => u.slot === "wide"), exif);
    assert.equal(r.res.status, 422);
    assert.match(r.body.error, /eXIf chunk/);

    const png = readFileSync(files.story);
    const m3 = manifest();
    Object.assign(m3.find((f) => f.slot === "clip"), { bytes: png.length, sha256: sha256(png) });
    const { body: c3 } = await rawCreate(server.url, { files: m3 });
    const r3 = await put(c3.uploads.find((u) => u.slot === "clip"), png);
    assert.equal(r3.res.status, 422);
    assert.match(r3.body.error, /not an MP4/);

    const small = readFileSync(join(SYNTHETIC, "src-wide.png"));
    const m4 = manifest();
    Object.assign(m4.find((f) => f.slot === "wide"), { bytes: small.length, sha256: sha256(small) });
    const { body: c4 } = await rawCreate(server.url, { files: m4 });
    const r4 = await put(c4.uploads.find((u) => u.slot === "wide"), small);
    assert.equal(r4.res.status, 422);
    assert.match(r4.body.error, /1200 × 630; it must be 1200 × 675/);
  });

  const net = noNetwork();
  await assert.rejects(createLink({ endpoint: "https://link.invalid", files: { ...files, wide: join(SYNTHETIC, "exif-wide.png") }, share, fetch: net }), /eXIf chunk/);
  await assert.rejects(createLink({ endpoint: "https://link.invalid", files: { ...files, clip: files.story }, share, fetch: net }), /not an MP4/);
  assert.equal(net.calls.length, 0);
});

test("the still: a comment is refused at upload, and a still that does not match the clip at commit and on the machine", async () => {
  const vertical = join(SYNTHETIC, "still-vertical.jpg");
  const net = noNetwork();
  await assert.rejects(createLink({ endpoint: "https://link.invalid", files: { ...files, still: vertical }, share, fetch: net }), (e) => e.stage === "check" && /still is 1008 × 1792; it must match the clip, 1080 × 1350/.test(e.message));
  await assert.rejects(createLink({ endpoint: "https://link.invalid", files: { ...files, still: join(SYNTHETIC, "still-comment.jpg") }, share, fetch: net }), /COM segment/);
  await assert.rejects(createLink({ endpoint: "https://link.invalid", files: { ...files, still: undefined }, share, fetch: net }), /no file given for still/);
  assert.equal(net.calls.length, 0);

  await withServer({}, async (server, dir) => {
    const commented = readFileSync(join(SYNTHETIC, "still-comment.jpg"));
    const m = manifest();
    Object.assign(m.find((f) => f.slot === "still"), { bytes: commented.length, sha256: sha256(commented) });
    const { body: c1 } = await rawCreate(server.url, { files: m });
    const r1 = await put(c1.uploads.find((u) => u.slot === "still"), commented);
    assert.equal(r1.res.status, 422);
    assert.match(r1.body.error, /COM segment/);

    const { res: missing, body: noStill } = await rawCreate(server.url, { files: manifest().filter((f) => f.slot !== "still") });
    assert.equal(missing.status, 422);
    assert.match(noStill.errors.join(), /still is missing/);

    const m2 = manifest({ ...files, still: vertical });
    const { body: c2 } = await rawCreate(server.url, { files: m2 });
    for (const f of m2) assert.equal((await put(c2.uploads.find((u) => u.slot === f.slot), f.data)).res.status, 200, f.slot);
    const commit = await fetch(c2.commit.url, { method: "POST", headers: c2.commit.headers });
    assert.equal(commit.status, 422);
    assert.match((await commit.json()).error, /still is 1008 × 1792; it must match the clip, 1080 × 1350/);
    assert.equal((await fetch(c2.url)).status, 404);
    const left = join(dir, "links", c2.id);
    assert.ok(!existsSync(left) || readdirSync(left).length === 0, "nothing of the refused link is kept");
  });
});

test("with uploads straight to storage, a still that does not match the clip is refused at commit and nothing is kept", async () => {
  await withServer({ direct: true }, async (server, dir) => {
    const m = manifest({ ...files, still: join(SYNTHETIC, "still-vertical.jpg") });
    const { body } = await rawCreate(server.url, { files: m });
    const up = bySlot(body.uploads);
    assert.ok(!up.still.url.includes("/api/links/"), "the still goes straight to storage");
    for (const f of m) assert.ok((await put(up[f.slot], f.data)).res.ok, f.slot);
    const commit = await fetch(body.commit.url, { method: "POST", headers: body.commit.headers });
    assert.equal(commit.status, 422);
    assert.match((await commit.json()).error, /still is 1008 × 1792; it must match the clip, 1080 × 1350/);
    assert.equal((await fetch(body.url)).status, 404);
    const left = join(dir, "links", body.id);
    assert.ok(!existsSync(left) || readdirSync(left).length === 0, "nothing of the refused link is kept");
  });
});

test("PERSONAL fields: the client refuses before connecting, the server refuses by name", async () => {
  const net = noNetwork();
  const leaky = { ...share, projects: [{ label: "acme-payroll" }] };
  await assert.rejects(createLink({ endpoint: "https://link.invalid", files, share: leaky, fetch: net }), (e) => e.stage === "check" && /projects is a PERSONAL field/.test(e.details.join()));
  await assert.rejects(createLink({ endpoint: "https://link.invalid", files, share: { ...share, numbers: { ...share.numbers, projectLabel: 3 } }, fetch: net }), /refused on this machine/);
  assert.equal(net.calls.length, 0);

  await withServer({}, async (server) => {
    for (const [bad, want] of [
      [leaky, /projects is a PERSONAL field/],
      [{ ...share, archetype: "acme-payroll" }, /archetype must be one of/],
      [{ ...share, numbers: { ...share.numbers, prompts: "my prompt text" } }, /numbers\.prompts must be a whole number/],
      [{ ...share, title: "Sam's year" }, /title is a PERSONAL field/],
    ]) {
      const { res, body } = await rawCreate(server.url, { share: bad });
      assert.equal(res.status, 422);
      assert.match(body.errors.join("\n"), want);
    }
    const { res, body } = await rawCreate(server.url, { extra: { note: "hello" } });
    assert.equal(res.status, 422);
    assert.match(body.errors.join(), /note is not accepted/);
    const { body: listed } = await (async () => {
      const r = await fetch(`${server.url}/api/links`, { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" });
      return { body: r.status };
    })();
    assert.equal(listed, 415);
  });
});

test("a bad delete token deletes nothing", async () => {
  await withServer({}, async (server) => {
    const a = await createLink({ endpoint: server.url, files, share });
    const b = await createLink({ endpoint: server.url, files, share });
    const id = a.url.split("/").pop();
    for (const auth of [undefined, "Bearer nope", `Bearer ${"A".repeat(43)}`, `Bearer ${b.deleteToken}`, `Basic ${a.deleteToken}`]) {
      const res = await fetch(`${server.url}/api/links/${id}`, { method: "DELETE", headers: auth ? { authorization: auth } : {} });
      assert.equal(res.status, 403, auth);
    }
    await assert.rejects(deleteLink({ url: a.url, deleteToken: b.deleteToken }), { status: 403 });
    await assert.rejects(deleteLink({ url: a.url, deleteToken: "short" }), /does not look like a delete token/);
    assert.equal((await fetch(a.url)).status, 200);
    assert.equal((await fetch(b.url)).status, 200);
    await deleteLink(a);
    await deleteLink(b);
  });
});

test("upload tokens, order and the upload window", async () => {
  let clock = Date.now();
  await withServer({ handlerOptions: { now: () => clock } }, async (server) => {
    const m = manifest();
    const { body } = await rawCreate(server.url, { files: m });
    const ups = bySlot(body.uploads);
    const data = bySlot(m);

    assert.equal((await fetch(body.url)).status, 404, "a pending link is not public");
    assert.equal((await put(ups.wide, data.wide.data, { authorization: `Bearer ${"B".repeat(43)}` })).res.status, 403);
    const tampered = Buffer.from(data.wide.data);
    tampered[tampered.length - 20] ^= 1;
    assert.match((await put(ups.wide, tampered)).body.error, /does not match the SHA-256/);
    assert.equal((await put(ups.wide, data.wide.data)).res.status, 200);
    assert.equal((await put(ups.wide, data.wide.data)).res.status, 409);

    const early = await fetch(body.commit.url, { method: "POST", headers: body.commit.headers });
    assert.equal(early.status, 409);
    for (const s of ["clip", "still", "story", "feed"]) assert.equal((await put(ups[s], data[s].data)).res.status, 200);
    assert.equal((await fetch(body.commit.url, { method: "POST", headers: body.commit.headers })).status, 200);
    assert.equal((await put(ups.feed, data.feed.data)).res.status, 409);
    assert.equal((await fetch(body.url)).status, 200);

    const { body: late } = await rawCreate(server.url);
    clock += 16 * 60_000;
    assert.equal((await put(late.uploads[0], bySlot(manifest())[late.uploads[0].slot].data)).res.status, 410);

    clock += 366 * 86_400_000;
    assert.equal((await fetch(body.url)).status, 404, "an expired link is gone");
  });
});

test("rate limit and daily cap", async () => {
  await withServer({ handlerOptions: { limiter: memoryLimiter(DEFAULT_RULES) } }, async (server) => {
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await rawCreate(server.url)).res.status);
    assert.deepEqual(statuses, [201, 201, 201, 201, 201, 429]);
    const r = await rawCreate(server.url);
    assert.ok(Number(r.res.headers.get("retry-after")) > 0);
  });
  await withServer({ handlerOptions: { dailyLinkCap: 1 } }, async (server) => {
    assert.equal((await rawCreate(server.url)).res.status, 201);
    const r = await rawCreate(server.url);
    assert.equal(r.res.status, 503);
    assert.match(r.body.error, /paused for today/);
  });
});

test("the client only talks https, or http on this machine", async () => {
  const net = noNetwork();
  await assert.rejects(createLink({ endpoint: "http://example.com", files, share, fetch: net }), /must use https/);
  assert.equal(net.calls.length, 0);
});

test("when an upload fails, in-flight PUTs settle before DELETE so no file lands after deletion", async () => {
  await withServer({ direct: false }, async (server, dir) => {
    const events = [];
    const customFetch = async (url, init) => {
      const u = new URL(url);
      if (init?.method === "PUT" && u.pathname.endsWith("/still")) {
        events.push("put-still-failed");
        return new Response(JSON.stringify({ error: "injected failure" }), { status: 500, headers: { "content-type": "application/json" } });
      }
      if (init?.method === "PUT" && u.pathname.endsWith("/clip")) {
        await new Promise((r) => setTimeout(r, 60));
        const res = await fetch(url, init);
        events.push("put-clip-settled");
        return res;
      }
      if (init?.method === "DELETE") {
        events.push("delete-started");
      }
      return fetch(url, init);
    };
    let caught = null;
    try {
      await createLink({ endpoint: server.url, files, share, fetch: customFetch });
    } catch (e) {
      caught = e;
    }
    assert.ok(caught instanceof LinkError);
    assert.equal(caught.stage, "upload");
    assert.equal(caught.status, 500);
    assert.equal(caught.cleanup, "deleted");
    assert.ok(events.includes("put-clip-settled"), `expected in-flight clip PUT to settle: ${events}`);
    assert.ok(events.includes("delete-started"), `expected DELETE cleanup to run: ${events}`);
    assert.ok(events.indexOf("put-clip-settled") < events.indexOf("delete-started"), `PUT must settle before DELETE: ${events}`);
    const linksDir = join(dir, "links");
    const remaining = existsSync(linksDir) ? readdirSync(linksDir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name) : [];
    assert.deepEqual(remaining, [], "no uploaded file may remain after DELETE");
  });
});
