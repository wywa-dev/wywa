// Fixed-window counters kept in memory only. Keys are salted hashes made by the
// handler; the salt is random per process, so a key cannot be turned back into
// an address and is gone when the process ends.

export function memoryLimiter(rules, now = () => Date.now()) {
  const windows = new Map();
  let lastSweep = 0;
  return {
    async limit(rule, key) {
      const r = rules[rule];
      if (!r) return { ok: true };
      const t = now();
      if (t - lastSweep > 60_000) {
        for (const [k, w] of windows) if (w.resetAt <= t) windows.delete(k);
        lastSweep = t;
      }
      const id = `${rule}:${key}`;
      let w = windows.get(id);
      if (!w || w.resetAt <= t) windows.set(id, (w = { count: 0, resetAt: t + r.periodMs }));
      w.count += 1;
      return w.count <= r.limit ? { ok: true } : { ok: false, retryAfterS: Math.ceil((w.resetAt - t) / 1000) };
    },
  };
}

export const DEFAULT_RULES = {
  create: { limit: 5, periodMs: 10 * 60_000 },
  upload: { limit: 40, periodMs: 10 * 60_000 },
  delete: { limit: 20, periodMs: 10 * 60_000 },
};
