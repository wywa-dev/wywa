// The constellation of each recap as JSON, byte for byte what `wywo-render marks` writes.
// usage: bun scripts/marks.ts RECAP... [--out FILE]
//        bun scripts/marks.ts --set [--out FILE]   the golden set: the sample, fixtures/edge and render-native/tests/marks/recaps
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { buildMark, markJson } from "../src/mark";

const repo = join(import.meta.dir, "../..");
export const GOLDEN = join(repo, "render-native/tests/marks/golden.json");

export function goldenSet(): string[] {
  const dir = (d: string) => readdirSync(join(repo, d)).filter((f) => f.endsWith(".json")).sort().map((f) => join(repo, d, f));
  return [join(repo, "fixtures/recap.sample.json"), ...dir("fixtures/edge"), ...dir("render-native/tests/marks/recaps")];
}

export function marksText(files: string[]): string {
  const lines = files.map((f) => markJson(basename(f).replace(/\.json$/, ""), buildMark(JSON.parse(readFileSync(f, "utf8")))));
  return `[\n${lines.join(",\n")}\n]\n`;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--out");
  const out = at >= 0 ? args[at + 1] : null;
  const rest = args.filter((_, k) => at < 0 || (k !== at && k !== at + 1));
  const text = marksText(rest.includes("--set") ? goldenSet() : rest);
  if (out) writeFileSync(out, text);
  else process.stdout.write(text);
}
