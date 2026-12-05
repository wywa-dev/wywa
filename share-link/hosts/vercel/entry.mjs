// Vercel Functions entry, bundled to api/index.mjs by build.sh. Every path is
// rewritten to this one function (vercel.json). A daily cron calls
// /api/sweep with the CRON_SECRET Vercel sends.

import * as sdk from "@vercel/blob";
import { createHandler, DEFAULT_DAILY_LINK_CAP } from "../../server/handler.mjs";
import { homeSite } from "../../server/home.mjs";
import { sameHex, sha256Hex } from "../../server/tokens.mjs";
import { blobStore } from "./blob.mjs";

const env = process.env;
let handler;
function handlerFor() {
  handler ??= createHandler({
    store: blobStore(sdk),
    origin: env.PUBLIC_ORIGIN || undefined,
    clientAddress: (request) => request.headers.get("x-real-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? null,
    salt: env.LIMIT_SALT || undefined,
    linkTtlDays: Number(env.LINK_TTL_DAYS ?? 365),
    dailyLinkCap: Number(env.DAILY_LINK_CAP ?? DEFAULT_DAILY_LINK_CAP),
    adminTokenHash: env.ADMIN_TOKEN_SHA256 || null,
    directUploads: true,
    home: homeSite(),
  });
  return handler;
}

async function handle(request) {
  if (new URL(request.url).pathname === "/api/sweep") {
    const given = request.headers.get("authorization") ?? "";
    const ok = env.CRON_SECRET && sameHex(await sha256Hex(given), await sha256Hex(`Bearer ${env.CRON_SECRET}`));
    if (!ok) return new Response(null, { status: 403 });
    return Response.json({ removed: await handlerFor().sweep() });
  }
  return handlerFor().fetch(request);
}

export const GET = handle;
export const HEAD = handle;
export const POST = handle;
export const PUT = handle;
export const DELETE = handle;
