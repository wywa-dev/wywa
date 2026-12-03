import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { startLocal } from "../hosts/local/server.mjs";
import { DEFAULT_RULES, memoryLimiter } from "../server/limiter.mjs";
import { syntheticFiles, syntheticShare } from "./synthetic.mjs";

export const TMP = join(homedir(), ".cache/agent-wrapped/share-link/test");

const roomy = () => memoryLimiter(Object.fromEntries(Object.entries(DEFAULT_RULES).map(([k, r]) => [k, { ...r, limit: 1000 }])));

/** A stand-in on a fresh store; rate limits are lifted unless the test passes its own limiter. */
export async function withServer(opts, fn) {
  const dir = join(TMP, `store-${process.pid}-${randomBytes(4).toString("hex")}`);
  mkdirSync(dir, { recursive: true });
  const server = await startLocal({ dir, ...opts, handlerOptions: { limiter: roomy(), ...opts.handlerOptions } });
  try {
    return await fn(server, dir);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Inline scripts that run (no src, no data type) and inline styles: what a hash-only policy must list. */
export function inlineParts(html) {
  const scripts = [];
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = m[1];
    if (/\bsrc\s*=/i.test(attrs)) continue;
    const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1]?.toLowerCase();
    if (type && type !== "module" && !/^(text|application)\/(java|ecma)script$/.test(type)) continue;
    scripts.push(m[2]);
  }
  const styles = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)].map((m) => m[1]);
  return { scripts, styles };
}

export const sha256 = (b) => createHash("sha256").update(b).digest("hex");

export function manifest(files = syntheticFiles()) {
  return Object.entries(files).map(([slot, path]) => {
    const bytes = readFileSync(path);
    return { slot, bytes: bytes.length, sha256: sha256(bytes), data: bytes };
  });
}

/** Raw create call, bypassing the client's own checks. */
export async function rawCreate(base, { share = syntheticShare(), files = manifest(), extra = {} } = {}) {
  const res = await fetch(`${base}/api/links`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ share, files: files.map(({ slot, bytes, sha256 }) => ({ slot, bytes, sha256 })), ...extra }),
  });
  return { res, body: await res.json() };
}

export async function put(upload, data, headers = {}) {
  const res = await fetch(upload.url, { method: "PUT", headers: { ...upload.headers, ...headers }, body: data });
  return { res, body: await res.json().catch(() => null) };
}

/** A fetch that fails the test if anything calls it. */
export function noNetwork() {
  const calls = [];
  const f = async (url) => {
    calls.push(String(url));
    throw new Error("network used");
  };
  f.calls = calls;
  return f;
}
