import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function identifyRecap(recap) {
  const stable = { ...recap, generatedAt: undefined, engine: { ...recap.engine, scanMs: undefined } };
  const hash = createHash("sha256").update(JSON.stringify(stable)).digest("hex");
  return { generatedAt: recap.generatedAt, hash };
}

/** Notes are cached under the recap, who writes and reads, what they may see, how Pi is routed and who was withheld. */
export function insightsCache(home, recap, { agent, agents, tier, piRoute = "direct", blocked = [] }) {
  const folder = join(home, ".cache", "wywo", "insights");
  const scope = tier === 1 ? "1-by-agent" : "0";
  const held = blocked.length ? `-held-${[...blocked].sort().join("+")}` : "";
  const file = join(folder, `${recap.hash}-${agent}-${[...agents].sort().join("+")}-${scope}-pi-${piRoute}${held}-v10.json`);
  return {
    read() {
      try {
        const data = JSON.parse(readFileSync(file, "utf8"));
        const { insights } = data;
        if (insights?.schema === 2 && insights.tier === tier && insights.recap?.hash === recap.hash) {
          return { ...data, insights: { ...insights, recap } };
        }
      } catch {}
      return {};
    },
    write(data) {
      const temp = `${file}.${randomUUID()}.tmp`;
      try {
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        writeFileSync(temp, JSON.stringify(data), { mode: 0o600 });
        renameSync(temp, file);
        prune(folder);
      } catch {
        rmSync(temp, { force: true });
      }
    },
  };
}

function prune(folder) {
  const files = readdirSync(folder).filter((name) => /^[a-f0-9]{64}-[a-z+0-9-]+\.json$/.test(name));
  const recent = files.map((name) => [name, statSync(join(folder, name), { throwIfNoEntry: false })?.mtimeMs ?? 0])
    .sort((a, b) => b[1] - a[1]);
  const newest = new Set([...new Set(recent.map(([name]) => name.slice(0, 64)))].slice(0, 5));
  for (const [name] of recent) {
    if (!newest.has(name.slice(0, 64))) rmSync(join(folder, name), { force: true });
  }
}
