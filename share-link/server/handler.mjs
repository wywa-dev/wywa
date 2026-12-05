// The whole service as one fetch handler: (Request) => Response. Hosts supply
// a store, a limiter and a way to read the caller's address for rate limits.
// The handler never logs, never sets a cookie and never stores an address.

import { checkSlot, checkStill } from "../shared/media.mjs";
import { FILE_SLOTS, slotsFor, validateShare } from "../shared/safe-json.mjs";
import { DEFAULT_RULES, memoryLimiter } from "./limiter.mjs";
import { FONT_FILE, FONT_WOFF2, ICONS } from "./look.gen.mjs";
import { renderHome, renderMissing, renderPage, ROBOTS_TXT } from "./page.mjs";
import { publicRecord } from "./record.mjs";
import { bearer, isId, isSecret, newId, newSecret, randomToken, sameHex, sha256Hex } from "./tokens.mjs";

export const DEFAULT_DAILY_LINK_CAP = 50_000;

const SLOTS = Object.keys(FILE_SLOTS);
const MEDIA_FILE = new RegExp(`^(${SLOTS.join("|")})\\.([a-z0-9]+)$`);
const MAX_CREATE_BYTES = 8 * 1024;
const DAY_MS = 86_400_000;
const HOME_MAX_AGE = 300;
const BASE_HEADERS = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };
const ICON_CACHE = "public, max-age=86400";
const decodedIcons = new Map();
const iconBytes = (name) => {
  let bytes = decodedIcons.get(name);
  if (!bytes) {
    bytes = Uint8Array.from(atob(ICONS[name].base64), (c) => c.charCodeAt(0));
    decodedIcons.set(name, bytes);
  }
  return bytes;
};

const metaKey = (id) => `links/${id}/meta.json`;
const fileKey = (id, slot) => `links/${id}/${slot}.${FILE_SLOTS[slot].ext}`;
const receiptKey = (id, slot) => `links/${id}/${slot}.receipt.json`;
const counterKey = (day) => `counters/links-${day}.json`;
const allKeys = (id) => [...SLOTS.flatMap((s) => [fileKey(id, s), receiptKey(id, s)]), metaKey(id)];

export function createHandler(options) {
  const {
    store,
    limiter = memoryLimiter(DEFAULT_RULES),
    origin: fixedOrigin,
    now = () => Date.now(),
    clientAddress = () => null,
    linkTtlDays = 365,
    pendingMinutes = 15,
    dailyLinkCap = DEFAULT_DAILY_LINK_CAP,
    directUploads = Boolean(store.presignPut),
    adminTokenHash = null,
    home = null,
  } = options;
  const salt = options.salt ?? randomToken(32);
  let lastSweep = 0;

  const getJson = async (key) => {
    const o = await store.get(key);
    return o ? JSON.parse(new TextDecoder().decode(await bytesOf(o))) : null;
  };
  const putJson = (key, value) => store.put(key, new TextEncoder().encode(JSON.stringify(value)), { contentType: "application/json" });

  const limitKey = async (request) => {
    const addr = clientAddress(request);
    return addr ? (await sha256Hex(salt + addr)).slice(0, 32) : "unknown";
  };
  const refuseOverLimit = async (rule, request) => {
    const r = await limiter.limit(rule, await limitKey(request));
    return r.ok ? null : fail(429, "too many requests; try again later", { "retry-after": String(r.retryAfterS ?? 60) });
  };

  const liveMeta = async (id) => {
    const meta = await getJson(metaKey(id));
    if (!meta || meta.status !== "live" || meta.expiresAt <= now()) return null;
    return meta;
  };

  async function sweep() {
    if (!store.listLinks) return 0;
    let removed = 0;
    for (const id of await store.listLinks()) {
      if (!isId(id)) continue;
      const meta = await getJson(metaKey(id)).catch(() => null);
      const t = now();
      const stale = !meta || (meta.status === "pending" && meta.pendingUntil <= t) || meta.expiresAt <= t;
      if (stale) {
        await store.delete(allKeys(id));
        removed++;
      }
    }
    return removed;
  }

  async function create(request, origin) {
    const refused = await refuseOverLimit("create", request);
    if (refused) return refused;
    if (!(request.headers.get("content-type") ?? "").startsWith("application/json")) return fail(415, "send application/json");
    const read = await readCapped(request, MAX_CREATE_BYTES);
    if (read.tooLarge) return fail(413, "request too large");
    let body;
    try {
      body = JSON.parse(new TextDecoder().decode(read.bytes));
    } catch {
      return fail(400, "request is not JSON");
    }
    if (body === null || typeof body !== "object" || Array.isArray(body)) return fail(400, "request must be an object");
    const extra = Object.keys(body).filter((k) => k !== "share" && k !== "files" && k !== "kind");
    if (extra.length) return fail(422, { error: "unknown request fields", errors: extra.map((k) => `${k} is not accepted`) });

    const kind = body.kind;
    const slots = slotsFor(kind);
    if (!slots) return fail(422, "unknown link kind");
    const checked = validateShare(body.share, kind);
    if (!checked.ok) return fail(422, { error: "the share document was refused", errors: checked.errors });

    const files = Array.isArray(body.files) ? body.files : [];
    const manifest = {};
    const errors = [];
    for (const f of files) {
      if (f === null || typeof f !== "object" || Object.keys(f).some((k) => !["slot", "bytes", "sha256"].includes(k))) {
        errors.push("each file is { slot, bytes, sha256 }");
        continue;
      }
      const spec = FILE_SLOTS[f.slot];
      if (!slots.includes(f.slot)) errors.push(`unknown file slot ${String(f.slot).slice(0, 20)}`);
      else if (manifest[f.slot]) errors.push(`${f.slot} is listed twice`);
      else if (!Number.isInteger(f.bytes) || f.bytes < 1) errors.push(`${f.slot} size is not a byte count`);
      else if (f.bytes > spec.maxBytes) return fail(413, { error: `${f.slot} is ${f.bytes} bytes; the limit is ${spec.maxBytes}` });
      else if (typeof f.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(f.sha256)) errors.push(`${f.slot} needs a SHA-256 in hex`);
      else manifest[f.slot] = { bytes: f.bytes, sha256: f.sha256 };
    }
    for (const s of slots) if (!manifest[s] && !errors.length) errors.push(`${s} is missing`);
    if (errors.length) return fail(422, { error: "the file list was refused", errors });

    const t = now();
    const day = new Date(t).toISOString().slice(0, 10);
    const counter = (await getJson(counterKey(day))) ?? { count: 0 };
    if (counter.count >= dailyLinkCap) return fail(503, "link making is paused for today; the files are still on your machine", { "retry-after": "3600" });
    await putJson(counterKey(day), { count: counter.count + 1 });

    if (t - lastSweep > 10 * 60_000) {
      lastSweep = t;
      await sweep();
    }

    const id = newId();
    const uploadToken = newSecret();
    const deleteToken = newSecret();
    const meta = {
      v: 1,
      id,
      status: "pending",
      ...(kind === "card" ? { kind } : {}),
      createdAt: t,
      pendingUntil: t + pendingMinutes * 60_000,
      expiresAt: t + linkTtlDays * DAY_MS,
      share: checked.share,
      files: manifest,
      uploadTokenHash: await sha256Hex(uploadToken),
      deleteTokenHash: await sha256Hex(deleteToken),
    };
    await putJson(metaKey(id), meta);

    const auth = { authorization: `Bearer ${uploadToken}` };
    const uploads = [];
    for (const slot of slots) {
      const spec = FILE_SLOTS[slot];
      if (directUploads && store.presignPut) {
        const p = await store.presignPut(fileKey(id, slot), { contentType: spec.type, maxBytes: manifest[slot].bytes, expiresAt: meta.pendingUntil, origin });
        uploads.push({ slot, method: "PUT", url: p.url, headers: p.headers });
      } else {
        uploads.push({ slot, method: "PUT", url: `${origin}/api/links/${id}/${slot}`, headers: { ...auth, "content-type": spec.type } });
      }
    }
    return json(201, {
      id,
      url: `${origin}/${id}`,
      deleteToken,
      expiresAt: new Date(meta.expiresAt).toISOString(),
      uploads,
      commit: { method: "POST", url: `${origin}/api/links/${id}/commit`, headers: auth },
    });
  }

  async function pendingFor(request, id) {
    if (!isId(id)) return { error: fail(404, "no such link") };
    const meta = await getJson(metaKey(id));
    if (!meta) return { error: fail(404, "no such link") };
    if (meta.status !== "pending") return { error: fail(409, "this link is already published") };
    if (meta.pendingUntil <= now()) return { error: fail(410, "the upload window closed; start again") };
    const token = bearer(request);
    if (!isSecret(token) || !sameHex(await sha256Hex(token), meta.uploadTokenHash)) return { error: fail(403, "wrong upload token") };
    return { meta };
  }

  async function upload(request, id, slot) {
    const refused = await refuseOverLimit("upload", request);
    if (refused) return refused;
    if (!Object.hasOwn(FILE_SLOTS, slot)) return fail(404, "no such file slot");
    const spec = FILE_SLOTS[slot];
    const { meta, error } = await pendingFor(request, id);
    if (error) return error;
    const want = meta.files[slot];
    if (!want) return fail(404, "no such file slot");
    if ((request.headers.get("content-type") ?? "").split(";")[0].trim() !== spec.type) return fail(415, `${slot} must be sent as ${spec.type}`);
    if (await store.head(receiptKey(id, slot))) return fail(409, `${slot} is already uploaded`);
    const read = await readCapped(request, Math.min(want.bytes, spec.maxBytes));
    if (read.tooLarge) return fail(413, `${slot} is larger than the ${want.bytes} bytes declared`);
    if (read.bytes.length !== want.bytes) return fail(400, `${slot} is ${read.bytes.length} bytes, not the ${want.bytes} declared`);
    if (!sameHex(await sha256Hex(read.bytes), want.sha256)) return fail(422, `${slot} does not match the SHA-256 declared`);
    const info = checkSlot(slot, read.bytes);
    if (!info.ok) return fail(422, info.error);
    await store.put(fileKey(id, slot), read.bytes, { contentType: spec.type });
    await putJson(receiptKey(id, slot), receipt(want, info));
    return json(200, { slot, bytes: read.bytes.length });
  }

  async function commit(request, id, origin) {
    const { meta, error } = await pendingFor(request, id);
    if (error) return error;
    const slots = slotsFor(meta.kind);
    const files = {};
    for (const slot of slots) {
      const want = meta.files[slot];
      const r = await getJson(receiptKey(id, slot));
      if (r) {
        const stored = await store.head(fileKey(id, slot));
        if (!stored || stored.size !== want.bytes) return fail(409, `${slot} is missing`);
        files[slot] = r;
        continue;
      }
      const o = await store.get(fileKey(id, slot));
      if (!o) return fail(409, `${slot} has not been uploaded`);
      const bytes = await bytesOf(o);
      const info = bytes.length === want.bytes && sameHex(await sha256Hex(bytes), want.sha256) ? checkSlot(slot, bytes) : { ok: false, error: `${slot} does not match what was declared` };
      if (!info.ok) {
        await store.delete(allKeys(id));
        return fail(422, info.error);
      }
      files[slot] = receipt(want, info);
    }
    if (files.clip) {
      const still = checkStill(files.still, files.clip);
      if (!still.ok) {
        await store.delete(allKeys(id));
        return fail(422, still.error);
      }
    }
    const live = { ...meta, status: "live", committedAt: now(), files };
    delete live.uploadTokenHash;
    delete live.pendingUntil;
    await putJson(metaKey(id), live);
    await store.delete(slots.map((s) => receiptKey(id, s)));
    return json(200, { id, url: `${origin}/${id}`, expiresAt: new Date(live.expiresAt).toISOString() });
  }

  async function remove(request, id) {
    const refused = await refuseOverLimit("delete", request);
    if (refused) return refused;
    if (!isId(id)) return fail(404, "no such link");
    const meta = await getJson(metaKey(id));
    if (!meta) return fail(404, "no such link");
    const token = bearer(request);
    const hash = token ? await sha256Hex(token) : "";
    const owner = isSecret(token) && sameHex(hash, meta.deleteTokenHash);
    const admin = Boolean(adminTokenHash) && Boolean(token) && sameHex(hash, adminTokenHash);
    if (!owner && !admin) return fail(403, "wrong delete token");
    await store.delete(allKeys(id));
    return json(200, { deleted: true, id });
  }

  async function media(request, id, slot, headOnly) {
    const meta = await liveMeta(id);
    if (!meta) return new Response(headOnly ? null : "not found", { status: 404, headers: { ...BASE_HEADERS, "cache-control": "no-store" } });
    if (!meta.files[slot]) return new Response(headOnly ? null : "not found", { status: 404, headers: { ...BASE_HEADERS, "cache-control": "no-store" } });
    const spec = FILE_SLOTS[slot];
    const size = meta.files[slot].bytes;
    const etag = `"${meta.files[slot].sha256}"`;
    const headers = {
      ...BASE_HEADERS,
      "content-type": spec.type,
      "cache-control": "no-cache",
      "accept-ranges": "bytes",
      "content-disposition": `inline; filename="while-you-were-away-${slot}.${spec.ext}"`,
      etag,
    };
    const noneMatch = request.headers.get("if-none-match");
    if (noneMatch?.trim() === "*" || noneMatch?.match(/"[^"]*"/g)?.includes(etag)) return new Response(null, { status: 304, headers });
    const range = parseRange(request.headers.get("range"), size);
    if (range?.unsatisfiable) return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${size}` } });
    if (headOnly) return new Response(null, { status: 200, headers: { ...headers, "content-length": String(size) } });
    const o = await store.get(fileKey(id, slot), range ? { range } : {});
    if (!o) return new Response("not found", { status: 404, headers: { ...BASE_HEADERS, "cache-control": "no-store" } });
    if (range) {
      return new Response(o.body, {
        status: 206,
        headers: { ...headers, "content-range": `bytes ${range.offset}-${range.offset + range.length - 1}/${size}`, "content-length": String(range.length) },
      });
    }
    return new Response(o.body, { status: 200, headers: { ...headers, "content-length": String(size) } });
  }

  const html = (status, body, maxAge, headOnly, csp) =>
    new Response(headOnly ? null : body, {
      status,
      headers: {
        ...BASE_HEADERS,
        "content-type": "text/html; charset=utf-8",
        "cache-control": maxAge ? `public, max-age=${maxAge}` : "no-store",
        "content-security-policy": csp,
        "cross-origin-opener-policy": "same-origin",
        "permissions-policy": "camera=(), microphone=(), geolocation=()",
      },
    });

  const originOf = (request) => fixedOrigin ?? new URL(request.url).origin;

  return {
    sweep,
    async fetch(request) {
      const url = new URL(request.url);
      const origin = originOf(request);
      const parts = url.pathname.split("/").filter(Boolean);
      const m = request.method;
      const headOnly = m === "HEAD";

      if (parts[0] === "api" && parts[1] === "links") {
        if (parts.length === 2 && m === "POST") return create(request, origin);
        if (parts.length === 3 && m === "DELETE") return remove(request, parts[2]);
        if (parts.length === 4 && parts[3] === "commit" && m === "POST") return commit(request, parts[2], origin);
        if (parts.length === 4 && m === "PUT") return upload(request, parts[2], parts[3]);
        return fail(405, "method not allowed");
      }
      if (parts[0] === "_direct" && parts.length === 2 && m === "PUT" && store.takeDirect && directUploads) return store.takeDirect(parts[1], request, now());

      if (m !== "GET" && !headOnly) return fail(405, "method not allowed");
      const site = await home;
      if (parts.length === 0) {
        const page = site ? site.page(origin) : await renderHome({ origin });
        return html(200, page.html, HOME_MAX_AGE, headOnly, page.csp);
      }
      const asset = site?.assets.get(url.pathname);
      if (asset) {
        return new Response(headOnly ? null : asset.bytes(), {
          headers: { ...BASE_HEADERS, "content-type": asset.type, "cache-control": asset.cache, "content-length": String(asset.length) },
        });
      }
      if (parts.length === 1 && parts[0] === "robots.txt") {
        return new Response(headOnly ? null : ROBOTS_TXT, { headers: { ...BASE_HEADERS, "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=86400" } });
      }
      if (parts.length === 1 && parts[0] === "favicon.svg") {
        return new Response(null, { status: 301, headers: { ...BASE_HEADERS, location: "/favicon-32.png", "cache-control": ICON_CACHE } });
      }
      if (parts.length === 1 && Object.hasOwn(ICONS, parts[0])) {
        const icon = ICONS[parts[0]];
        return new Response(headOnly ? null : iconBytes(parts[0]), {
          headers: { ...BASE_HEADERS, "content-type": icon.type, "cache-control": ICON_CACHE, "content-length": String(icon.length) },
        });
      }
      if (parts.length === 2 && parts[0] === "a" && parts[1] === FONT_FILE) {
        return new Response(headOnly ? null : FONT_WOFF2, {
          headers: { ...BASE_HEADERS, "content-type": "font/woff2", "cache-control": "public, max-age=31536000, immutable", "content-length": String(FONT_WOFF2.length) },
        });
      }
      if (isId(parts[0])) {
        const id = parts[0];
        if (parts.length === 1) {
          const meta = await liveMeta(id);
          const page = meta ? await renderPage(meta, { origin }) : await renderMissing({ origin });
          return html(meta ? 200 : 404, page.html, 0, headOnly, page.csp);
        }
        if (parts.length === 2 && parts[1] === "share.json") {
          const meta = await liveMeta(id);
          if (!meta) return fail(404, "no such link");
          return json(200, publicRecord(meta));
        }
        const file = parts.length === 2 && MEDIA_FILE.exec(parts[1]);
        if (file && FILE_SLOTS[file[1]].ext === file[2]) return media(request, id, file[1], headOnly);
      }
      const page = await renderMissing({ origin });
      return html(404, page.html, 0, headOnly, page.csp);
    },
  };
}

function json(status, body, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...BASE_HEADERS, "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra },
  });
}
const fail = (status, error, extra) => json(status, typeof error === "string" ? { error } : error, extra);

async function readCapped(request, cap) {
  const declared = request.headers.get("content-length");
  if (declared !== null && Number(declared) > cap) return { tooLarge: true };
  if (!request.body) return { bytes: new Uint8Array(0) };
  const reader = request.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > cap) {
      await reader.cancel().catch(() => {});
      return { tooLarge: true };
    }
    parts.push(value);
  }
  const bytes = new Uint8Array(size);
  let o = 0;
  for (const p of parts) bytes.set(p, (o += p.length) - p.length);
  return { bytes };
}

function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (!m || (m[1] === "" && m[2] === "")) return null;
  let start;
  let end;
  if (m[1] === "") {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start > end || start >= size) return { unsatisfiable: true };
  return { offset: start, length: end - start + 1 };
}

async function bytesOf(object) {
  return object.body instanceof Uint8Array ? object.body : new Uint8Array(await new Response(object.body).arrayBuffer());
}

function receipt(want, info) {
  const r = { bytes: want.bytes, sha256: want.sha256, type: info.type, width: info.width, height: info.height };
  if (info.seconds !== undefined) Object.assign(r, { seconds: Math.round(info.seconds * 100) / 100, audio: info.audio });
  return r;
}
