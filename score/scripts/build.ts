import { spawnSync } from "node:child_process";
import { join } from "node:path";

/**
 * Bundles the score for the other parts, into score/dist/ (not committed):
 *   score.js         ES module for the story page (renderScore, createScore)
 *   score-worker.js  one-file worker script to inline and start from a Blob
 *   score-cli.mjs    the CLI for Node, with no imports
 */
const root = join(import.meta.dirname, "..");
const out = join(root, "dist");
const builds: [string, string, string[]][] = [
  ["src/index.ts", "score.js", ["--target=browser", "--format=esm"]],
  ["src/worker.ts", "score-worker.js", ["--target=browser", "--format=iife", "--minify"]],
  ["src/cli.ts", "score-cli.mjs", ["--target=node", "--format=esm"]],
];
for (const [entry, file, flags] of builds) {
  const r = spawnSync("bun", ["build", join(root, entry), `--outfile=${join(out, file)}`, ...flags], { encoding: "utf8", timeout: 60000 });
  if (r.status !== 0) {
    console.error(r.stderr || r.stdout);
    process.exit(1);
  }
  console.log(`dist/${file}`);
}
