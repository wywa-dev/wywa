#!/usr/bin/env node
// The local stand-in: the same handler on Node's http server, with storage on
// disk under ~/.cache/agent-wrapped/share-link/. It prints its address once
// and logs nothing per request.
//
//   node share-link/hosts/local/server.mjs [--port 8787] [--dir DIR] [--direct]
//
// The home page is server/home.mjs's, as every host serves it.

import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { createHandler } from "../../server/handler.mjs";
import { homeSite } from "../../server/home.mjs";
import { diskStore } from "../../server/stores/disk.mjs";

export const DEFAULT_DIR = join(homedir(), ".cache/agent-wrapped/share-link/store");

// Hosts' front ends read the whole request before answering; doing the same
// here lets a client that is still sending read an early refusal.
async function drain(req, cap = 16 * 1024 * 1024) {
  let n = 0;
  try {
    for await (const chunk of req) if ((n += chunk.length) > cap) return req.destroy();
  } catch {}
}

export async function startLocal({ port = 0, host = "127.0.0.1", dir = DEFAULT_DIR, direct = false, origin, store = diskStore(dir, { direct }), handlerOptions = {}, home = homeSite() } = {}) {
  let base = origin;
  const handler = createHandler({
    store,
    home,
    clientAddress: (request) => request.headers.get("x-local-peer"),
    directUploads: direct,
    ...(origin ? { origin } : {}),
    ...handlerOptions,
  });

  const server = createServer(async (req, res) => {
    try {
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (k === "x-local-peer") continue;
        if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
        else if (v !== undefined) headers.set(k, v);
      }
      headers.set("x-local-peer", req.socket.remoteAddress ?? "");
      const hasBody = req.method !== "GET" && req.method !== "HEAD";
      const request = new Request(new URL(req.url, base), {
        method: req.method,
        headers,
        body: hasBody ? Readable.toWeb(req) : undefined,
        duplex: hasBody ? "half" : undefined,
      });
      const response = await handler.fetch(request);
      if (hasBody && !req.readableEnded) await drain(req);
      res.statusCode = response.status;
      response.headers.forEach((v, k) => res.setHeader(k, v));
      if (!response.body || req.method === "HEAD") return res.end();
      if (/^(text\/|application\/json|image\/svg)/.test(response.headers.get("content-type") ?? "") && /\bgzip\b/.test(req.headers["accept-encoding"] ?? "")) {
        const body = gzipSync(new Uint8Array(await response.arrayBuffer()));
        res.setHeader("content-encoding", "gzip");
        res.setHeader("vary", "accept-encoding");
        res.setHeader("content-length", String(body.length));
        return res.end(body);
      }
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!res.write(value)) await new Promise((r) => res.once("drain", r));
      }
      res.end();
    } catch {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("content-type", "application/json");
        res.end('{"error":"server error"}');
      } else res.destroy();
    }
  });
  server.requestTimeout = 60_000;
  server.headersTimeout = 10_000;

  await new Promise((resolve) => server.listen(port, host, resolve));
  const addr = server.address();
  base ??= `http://${host}:${addr.port}`;
  return {
    url: base,
    store,
    handler,
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const val = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : undefined);
  const s = await startLocal({ port: Number(val("--port") ?? 8787), dir: val("--dir") ?? DEFAULT_DIR, direct: args.includes("--direct") });
  console.log(`share-link stand-in on ${s.url}, storing under ${s.store.root}`);
  const stop = () => s.close().then(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
