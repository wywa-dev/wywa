import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { isTailnetIp } from "./tailscale.js";

export const DEFAULT_SERVE_TIMEOUT_S = 300;

/**
 * Generates a fresh unguessable token prefixed with a letter so the story page
 * never mistakes `?t=<token>` for a numeric millisecond seek parameter.
 */
export function generateToken() {
  return `t${randomBytes(24).toString("base64url")}`;
}

export function tokensMatch(given, expected) {
  if (typeof given !== "string" || typeof expected !== "string" || !expected.length) return false;
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function isLoopbackBind(bind) {
  return bind === "127.0.0.1" || bind === "::1";
}

export function assertSafeBind(bind) {
  if (typeof bind !== "string" || !bind.trim()) {
    throw new Error("story server requires an explicit loopback or tailnet bind address");
  }
  const clean = bind.trim();
  const bare = clean.startsWith("[") && clean.endsWith("]") ? clean.slice(1, -1) : clean;
  if (bare === "0.0.0.0" || bare === "::" || bare === "::0") {
    throw new Error(`refusing to bind story server to wildcard address ${clean}`);
  }
  if (/^::ffff:/i.test(bare)) {
    throw new Error(`refusing to bind story server to IPv4-mapped IPv6 address ${clean}`);
  }
  if (!isLoopbackBind(bare) && !isTailnetIp(bare)) {
    throw new Error(`refusing to bind story server to non-loopback, non-tailnet address ${clean}`);
  }
  return bare;
}

function formatHostForUrl(host) {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

/**
 * Serves the self-contained story HTML on loopback or a validated Tailscale address,
 * protected by an unguessable `?t=<token>` query parameter. Requests without the
 * exact token receive an empty 404 response. Never binds to 0.0.0.0, ::, or ::ffff:.
 */
export async function startStoryServer({ bind = "127.0.0.1", displayHost, token = generateToken(), getPage }) {
  const safeBind = assertSafeBind(bind);
  const mode = isLoopbackBind(safeBind) ? "loopback" : "tailnet";

  const server = createServer((req, res) => {
    res.setHeader("cache-control", "no-store");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("x-frame-options", "DENY");

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(404).end();
      return;
    }

    let parsed;
    try {
      parsed = new URL(req.url ?? "/", "http://localhost");
    } catch {
      res.writeHead(404).end();
      return;
    }

    const given = parsed.searchParams.get("t") ?? "";
    if (!tokensMatch(given, token)) {
      res.writeHead(404).end();
      return;
    }

    if (parsed.pathname === "/" || parsed.pathname === "/story.html") {
      try {
        const html = getPage();
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(req.method === "HEAD" ? undefined : html);
      } catch {
        res.writeHead(503).end();
      }
      return;
    }

    res.writeHead(404).end();
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, safeBind, resolve);
  });

  const addr = server.address();
  if (!addr || typeof addr === "string" || addr.address === "0.0.0.0" || addr.address === "::") {
    server.close();
    throw new Error("story server bound to an unsafe address");
  }

  const hostForUrl = mode === "loopback" ? formatHostForUrl(safeBind) : formatHostForUrl(displayHost || safeBind);
  const url = `http://${hostForUrl}:${addr.port}/?t=${token}`;

  let closed = false;
  return {
    port: addr.port,
    bind: safeBind,
    address: addr.address,
    mode,
    token,
    url,
    close() {
      if (closed) return Promise.resolve();
      closed = true;
      return new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}
