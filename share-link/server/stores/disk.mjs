// Local stand-in for object storage: one file per key under `root`.

import { mkdir, open, readdir, readFile, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

const TYPES = { json: "application/json", png: "image/png", jpg: "image/jpeg", mp4: "video/mp4" };
const typeOf = (key) => TYPES[key.slice(key.lastIndexOf(".") + 1)] ?? "application/octet-stream";

export function diskStore(root, { direct = false } = {}) {
  const base = resolve(root);
  const grants = new Map();
  const pathOf = (key) => {
    if (!/^[A-Za-z0-9_\-./]+$/.test(key) || key.includes("..")) throw new Error("bad key");
    const p = resolve(base, key);
    if (!p.startsWith(base + sep)) throw new Error("bad key");
    return p;
  };
  const write = async (key, bytes) => {
    const p = pathOf(key);
    await mkdir(dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, bytes);
    await rename(tmp, p);
  };

  return {
    root: base,
    async put(key, bytes) {
      await write(key, bytes);
    },
    async get(key, { range } = {}) {
      const p = pathOf(key);
      try {
        if (!range) {
          const body = new Uint8Array(await readFile(p));
          return { body, size: body.length, contentType: typeOf(key) };
        }
        const fh = await open(p, "r");
        try {
          const { size } = await fh.stat();
          const body = new Uint8Array(Math.max(0, Math.min(range.length, size - range.offset)));
          await fh.read(body, 0, body.length, range.offset);
          return { body, size, contentType: typeOf(key) };
        } finally {
          await fh.close();
        }
      } catch (e) {
        if (e.code === "ENOENT") return null;
        throw e;
      }
    },
    async head(key) {
      try {
        const s = await stat(pathOf(key));
        return { size: s.size, contentType: typeOf(key) };
      } catch (e) {
        if (e.code === "ENOENT") return null;
        throw e;
      }
    },
    async delete(keys) {
      for (const k of keys) await rm(pathOf(k), { force: true });
      const dirs = new Set(keys.map((k) => dirname(pathOf(k))));
      for (const d of dirs) if (d !== base) await rmdir(d).catch(() => {});
    },
    async listLinks() {
      try {
        return await readdir(join(base, "links"));
      } catch (e) {
        if (e.code === "ENOENT") return [];
        throw e;
      }
    },
    presignPut: direct
      ? async (key, { contentType, maxBytes, expiresAt, origin }) => {
          pathOf(key);
          const grant = crypto.randomUUID();
          grants.set(grant, { key, contentType, maxBytes, expiresAt });
          return { url: `${origin}/_direct/${grant}`, headers: { "content-type": contentType } };
        }
      : undefined,
    async takeDirect(grant, request, now = Date.now()) {
      const g = grants.get(grant);
      if (!g || g.expiresAt < now) return new Response("expired", { status: 403 });
      if (request.headers.get("content-type") !== g.contentType) return new Response("wrong type", { status: 415 });
      const declared = Number(request.headers.get("content-length"));
      if (declared > g.maxBytes) return new Response("too large", { status: 413 });
      const bytes = new Uint8Array(await request.arrayBuffer());
      if (bytes.length > g.maxBytes) return new Response("too large", { status: 413 });
      grants.delete(grant);
      await write(g.key, bytes);
      return new Response(null, { status: 200 });
    },
  };
}
