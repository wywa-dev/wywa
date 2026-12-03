// The store interface over an R2 bucket binding, and the limiter interface over
// Workers rate-limit bindings.

export function r2Store(bucket) {
  return {
    async put(key, bytes, { contentType }) {
      await bucket.put(key, bytes, { httpMetadata: { contentType } });
    },
    async get(key, { range } = {}) {
      const o = await bucket.get(key, range ? { range: { offset: range.offset, length: range.length } } : undefined);
      if (!o) return null;
      return { body: o.body, size: o.size, contentType: o.httpMetadata?.contentType };
    },
    async head(key) {
      const o = await bucket.head(key);
      return o ? { size: o.size, contentType: o.httpMetadata?.contentType } : null;
    },
    async delete(keys) {
      if (keys.length) await bucket.delete(keys);
    },
    async listLinks() {
      const ids = [];
      let cursor;
      do {
        const page = await bucket.list({ prefix: "links/", delimiter: "/", cursor });
        for (const p of page.delimitedPrefixes ?? []) ids.push(p.slice("links/".length, -1));
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
      return ids;
    },
  };
}

/** Each binding is a `[[ratelimits]]` entry; its window is 10 or 60 seconds. */
export function bindingLimiter(bindings) {
  return {
    async limit(rule, key) {
      const b = bindings[rule];
      if (!b) return { ok: true };
      const { success } = await b.limit({ key: `${rule}:${key}` });
      return success ? { ok: true } : { ok: false, retryAfterS: 60 };
    },
  };
}
