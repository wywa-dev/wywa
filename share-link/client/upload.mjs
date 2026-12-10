import { checkSnapshot, LinkError, snapshotUpload } from "./prepare.mjs";

export { LinkError, snapshotUpload as prepareLink };

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

function safeUrl(raw, what) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new LinkError(`${what} is not a URL`, { stage: "check" });
  }
  if (u.protocol === "https:" || (u.protocol === "http:" && LOOPBACK.has(u.hostname))) return u;
  throw new LinkError(`${what} must use https`, { stage: "check" });
}

async function call(fetchImpl, url, init, stage, timeoutMs) {
  if (timeoutMs <= 0) throw new LinkError("upload timed out", { stage });
  const target = new URL(url);
  if (process.env.WYWO_LINK_TEST === "1" && !LOOPBACK.has(target.hostname)) {
    throw new LinkError(`automated link requests must use loopback (${target.hostname} refused)`, { stage });
  }
  let res, text;
  try {
    res = await fetchImpl(url, { ...init, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
    text = await res.text();
  } catch (e) {
    const detail = e.cause?.code ? `: ${e.cause.code}` : " (no connection)";
    throw new LinkError(`could not reach ${target.host}${detail}`, { stage });
  }
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {}
  if (!res.ok) throw new LinkError(body?.error ?? `server answered ${res.status}`, { status: res.status, details: body?.errors, stage });
  return body;
}

/**
 * Uploads the files and SAFE numbers for a card post or full share link. Returns the public
 * link and a token that deletes it; the token is shown once and kept nowhere.
 *
 * Supply a snapshot from snapshotUpload, or paths and a SAFE share document.
 */
export async function createLink({
  endpoint, files, share, kind, snapshot, fetch: fetchImpl = globalThis.fetch, onProgress, beforeCommit,
  timeoutMs = 120_000, budgetMs = Infinity, cleanupTimeoutMs = 10_000,
}) {
  const base = safeUrl(endpoint, "the link endpoint");
  const prepared = snapshot ? checkSnapshot(snapshot) : await snapshotUpload({ files, share, kind });
  const api = new URL("api/links", base.href.endsWith("/") ? base.href : `${base.href}/`).href;

  const deadline = performance.now() + budgetMs;
  const request = (url, init, stage) =>
    call(fetchImpl, url, init, stage, Math.min(timeoutMs, Math.floor(deadline - performance.now())));
  const created = await request(
    api,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: prepared.kind, share: prepared.share, files: prepared.files.map((f) => ({ slot: f.slot, bytes: f.bytes.length, sha256: f.sha256 })) }),
    },
    "create",
  );

  try {
    const total = prepared.files.reduce((n, f) => n + f.bytes.length, 0);
    const uploads = prepared.files.map((f) => {
      const up = created.uploads.find((u) => u.slot === f.slot);
      if (!up) throw new LinkError(`the server gave no upload for ${f.slot}`, { stage: "upload" });
      return { f, up, target: safeUrl(up.url, "an upload URL") };
    });
    let firstError = null;
    const tasks = uploads.map(({ f, up, target }) => {
      const done = request(target.href, { method: up.method ?? "PUT", headers: up.headers, body: f.bytes }, "upload");
      done.catch((err) => {
        if (!firstError) firstError = err;
      });
      return { f, done };
    });
    let sent = 0;
    try {
      for (const { f, done } of tasks) {
        await done;
        sent += f.bytes.length;
        onProgress?.({ slot: f.slot, sent, total });
      }
    } catch (e) {
      await Promise.allSettled(tasks.map((t) => t.done));
      throw firstError ?? e;
    }
    const commitUrl = safeUrl(created.commit.url, "the commit URL").href;
    beforeCommit?.({ url: created.url, deleteToken: created.deleteToken });
    const done = await request(commitUrl, { method: "POST", headers: created.commit.headers }, "commit");
    if (typeof done?.url !== "string") throw new LinkError("the server did not confirm publishing", { stage: "commit" });
    return { url: done.url, deleteToken: created.deleteToken, id: created.id, expiresAt: done.expiresAt };
  } catch (e) {
    const error = e instanceof LinkError ? e : new LinkError(e?.message ?? String(e));
    error.cleanup = await deleteLink({ url: created.url, deleteToken: created.deleteToken, fetch: fetchImpl, timeoutMs: cleanupTimeoutMs }).then(
      (result) => result?.deleted === true ? "deleted" : "unconfirmed",
      (failure) => failure?.status === 404 ? "absent" : "unconfirmed",
    );
    error.commitRejected = error.stage === "commit" && error.status >= 400 && error.status < 500 && ![408, 499].includes(error.status) && error.message !== "this link is already published";
    throw error;
  }
}

/** Deletes a link made by createLink. `url` is the link as printed. */
export async function deleteLink({ url, deleteToken, fetch: fetchImpl = globalThis.fetch, timeoutMs = 30_000 }) {
  const u = safeUrl(url, "the link");
  const id = u.pathname.split("/").filter(Boolean).pop();
  if (!id || !/^[A-Za-z0-9_-]{16}$/.test(id)) throw new LinkError("that does not look like a link", { stage: "delete" });
  if (typeof deleteToken !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(deleteToken)) throw new LinkError("that does not look like a delete token", { stage: "delete" });
  return call(fetchImpl, `${u.origin}/api/links/${id}`, { method: "DELETE", headers: { authorization: `Bearer ${deleteToken}` } }, "delete", timeoutMs);
}
