// Cloudflare Workers entry. Uploads come through the Worker (bodies up to
// 100 MB are accepted on every plan), so every byte is checked before R2 sees
// it. A daily cron sweeps abandoned uploads and expired links. The home page and its files come
// from server/home.gen.mjs, committed and checked by wrangler's build command (wrangler.toml).

import { createHandler, DEFAULT_DAILY_LINK_CAP } from "../../server/handler.mjs";
import { homeSite } from "../../server/home.mjs";
import { LEGACY_HOST, PUBLIC_ORIGIN } from "../../shared/origin.mjs";
import { bindingLimiter, r2Store } from "./r2.mjs";

let handler;
function handlerFor(env) {
  handler ??= createHandler({
    store: r2Store(env.LINKS),
    limiter: bindingLimiter({ create: env.CREATE_LIMIT, upload: env.UPLOAD_LIMIT, delete: env.DELETE_LIMIT }),
    origin: env.PUBLIC_ORIGIN || PUBLIC_ORIGIN,
    clientAddress: (request) => request.headers.get("cf-connecting-ip"),
    salt: env.LIMIT_SALT || undefined,
    linkTtlDays: Number(env.LINK_TTL_DAYS ?? 365),
    dailyLinkCap: Number(env.DAILY_LINK_CAP ?? DEFAULT_DAILY_LINK_CAP),
    adminTokenHash: env.ADMIN_TOKEN_SHA256 || null,
    home: homeSite(),
  });
  return handler;
}

export default {
  fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname === LEGACY_HOST && !/^\/+api(?:\/|$)/.test(url.pathname)) {
      const target = new URL(env.PUBLIC_ORIGIN || PUBLIC_ORIGIN);
      if (target.hostname !== url.hostname) {
        target.pathname = url.pathname;
        target.search = url.search;
        return Response.redirect(target, 301);
      }
    }
    return handlerFor(env).fetch(request);
  },
  scheduled(_event, env, ctx) {
    ctx.waitUntil(handlerFor(env).sweep());
  },
};
