// Type-checks a recap file against schema/recap.ts: every field, every
// literal, and no field the schema does not name.
// Usage: bun engine/scripts/check-schema.ts RECAP.json
// PERSONAL labels are blanked first, so a compiler error never prints one.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

const file = process.argv[2];
if (!file) {
  console.error("usage: bun engine/scripts/check-schema.ts RECAP.json");
  process.exit(2);
}
const recap = JSON.parse(readFileSync(file, "utf8"));
for (const p of recap.projects ?? []) p.label = "x";
if (recap.agentWork?.longestRun) recap.agentWork.longestRun.projectLabel = "x";

const schema = resolve(import.meta.dir, "../../schema/recap.ts");
const dir = mkdtempSync(join(tmpdir(), "recap-check-"));
const check = join(dir, "check.ts");
writeFileSync(check, `import type { Recap } from ${JSON.stringify(schema)};\nexport const recap = ${JSON.stringify(recap)} satisfies Recap;\n`);
const tsc = Bun.spawnSync(["bunx", "typescript@5.9.3", "--noEmit", "--strict", "--target", "es2022", "--moduleResolution", "bundler", "--module", "esnext", "--allowImportingTsExtensions", check], {
  stdout: "pipe",
  stderr: "pipe",
});
rmSync(dir, { recursive: true, force: true });
const out = (tsc.stdout.toString() + tsc.stderr.toString()).trim();
if (tsc.exitCode !== 0) {
  console.error(out.split("\n").slice(0, 20).join("\n"));
  process.exit(1);
}
console.log(`${file}: matches schema/recap.ts`);
