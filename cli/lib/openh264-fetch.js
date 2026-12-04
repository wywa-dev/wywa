import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { get as httpGet } from "node:http";
import { get as httpsGet } from "node:https";
import { join } from "node:path";
import { bunzip2 } from "./bunzip2.js";

// Besides the link client, the only code in wywa that opens a connection. lib/openh264.js loads it after the yes.

const LIMIT_BYTES = 16 * 1024 * 1024;
const IDLE_MS = 20_000;
const TOTAL_MS = 120_000;
const REDIRECTS = 3;

function plain(e, host) {
  if (e.code === "ENOTFOUND" || e.code === "EAI_AGAIN") return `${host} could not be found (no network or no DNS)`;
  if (["ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH", "ECONNRESET", "ETIMEDOUT"].includes(e.code)) return `${host} could not be reached (${e.code})`;
  return e.message;
}

function fetchBytes(url, redirectsLeft = REDIRECTS, deadline = Date.now() + TOTAL_MS) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const get = u.protocol === "https:" ? httpsGet : u.protocol === "http:" ? httpGet : null;
    if (!get) return reject(new Error(`refusing a ${u.protocol} address`));
    const req = get(u, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (!redirectsLeft) return reject(new Error("too many redirects"));
        return resolve(fetchBytes(new URL(res.headers.location, u).href, redirectsLeft - 1, deadline));
      }
      if (status !== 200) {
        res.resume();
        return reject(new Error(`${u.host} answered ${status}`));
      }
      const chunks = [];
      let size = 0;
      res.on("data", (c) => {
        size += c.length;
        if (size > LIMIT_BYTES) return req.destroy(new Error(`the download passed ${LIMIT_BYTES} bytes`));
        chunks.push(c);
      });
      res.on("end", () => (res.complete ? resolve(Buffer.concat(chunks)) : reject(new Error("the download was cut off"))));
      res.on("error", (e) => reject(new Error(plain(e, u.host))));
    });
    req.setTimeout(IDLE_MS, () => req.destroy(new Error(`${u.host} stopped answering`)));
    const total = setTimeout(() => req.destroy(new Error("the download took too long")), Math.max(0, deadline - Date.now()));
    req.on("close", () => clearTimeout(total));
    req.on("error", (e) => reject(new Error(plain(e, u.host))));
  });
}

/**
 * Downloads `want.url`, decompresses it when Cisco serves it as .bz2, and keeps it in `dir` only when its SHA-256
 * is `want.sha256`. The transport is not trusted; the hash is. Resolves with { path }, { mismatch }, or { error }.
 */
export async function download(want, dir, licence) {
  let body;
  try {
    body = await fetchBytes(want.url);
  } catch (e) {
    return { error: e.message };
  }
  let lib;
  try {
    lib = new URL(want.url).pathname.endsWith(".bz2") ? bunzip2(body) : body;
  } catch {
    return { mismatch: true };
  }
  if (createHash("sha256").update(lib).digest("hex") !== want.sha256) return { mismatch: true };
  const path = join(dir, want.file);
  const part = `${path}.${process.pid}.part`;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(part, lib, { mode: 0o644 });
    renameSync(part, path);
    try {
      copyFileSync(licence, join(dir, "BINARY_LICENSE.txt"));
    } catch {}
  } catch (e) {
    rmSync(part, { force: true });
    return { error: `could not write to ${dir}: ${e.message}` };
  }
  return { path };
}
