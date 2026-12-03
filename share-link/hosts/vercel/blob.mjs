// The store interface over the @vercel/blob SDK, passed in as `sdk` so it can
// be tested without the package. Functions accept 4.5 MB request bodies, so
// the five files go straight to a private Blob store by presigned PUT, and the
// handler checks their bytes when the link is committed.

const notFound = (e) => e?.name === "BlobNotFoundError" || e?.constructor?.name === "BlobNotFoundError" || e?.status === 404;

export function blobStore(sdk, { access = "private", token } = {}) {
  const auth = token ? { token } : {};
  return {
    async put(key, bytes, { contentType }) {
      await sdk.put(key, bytes, { access, contentType, addRandomSuffix: false, allowOverwrite: true, cacheControlMaxAge: 60, ...auth });
    },
    async get(key, { range } = {}) {
      let r;
      try {
        const headers = range ? { range: `bytes=${range.offset}-${range.offset + range.length - 1}` } : undefined;
        r = await sdk.get(key, { access, headers, useCache: false, ...auth });
      } catch (e) {
        if (notFound(e)) return null;
        throw e;
      }
      if (!r?.stream || r.statusCode === 404) return null;
      const total = /\/(\d+)$/.exec(r.headers?.get?.("content-range") ?? "")?.[1];
      return { body: r.stream, size: total ? Number(total) : r.blob.size, contentType: r.blob.contentType };
    },
    async head(key) {
      try {
        const h = await sdk.head(key, auth);
        return { size: h.size, contentType: h.contentType };
      } catch (e) {
        if (notFound(e)) return null;
        throw e;
      }
    },
    async delete(keys) {
      if (keys.length) await sdk.del(keys, auth);
    },
    async listLinks() {
      const ids = [];
      let cursor;
      do {
        const page = await sdk.list({ prefix: "links/", mode: "folded", cursor, ...auth });
        for (const f of page.folders ?? []) ids.push(f.slice("links/".length).replace(/\/$/, ""));
        cursor = page.hasMore ? page.cursor : undefined;
      } while (cursor);
      return ids;
    },
    async presignPut(key, { contentType, maxBytes, expiresAt }) {
      const limits = { allowedContentTypes: [contentType], maximumSizeInBytes: maxBytes };
      const signed = await sdk.issueSignedToken({ pathname: key, operations: ["put"], validUntil: expiresAt, ...limits, ...auth });
      const { presignedUrl } = await sdk.presignUrl(signed, { operation: "put", pathname: key, access, addRandomSuffix: false, allowOverwrite: false, validUntil: expiresAt, ...limits });
      return { url: presignedUrl, headers: { "content-type": contentType } };
    },
  };
}
