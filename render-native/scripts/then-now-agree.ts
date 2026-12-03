// The then-and-now card's numbers, from wywo-render's Rust copy of the rule, against the one rule the story and the
// score read (share-link/shared/year.mjs): on every generated recap, the story's made-up years and their edge cases
// (story/scripts/year-fixtures.ts), and any recaps in an extra folder. `make check-render` runs it, so the two cannot drift.
//   bun scripts/then-now-agree.ts path/to/wywo-render [DIR-OF-RECAPS]
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ratioText, runText, yearOf } from "../../share-link/shared/year.mjs";
import { yearRecaps } from "../../story/scripts/year-fixtures";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const repo = new URL("../..", import.meta.url).pathname;
const made = mkdtempSync(join(tmpdir(), "then-now-"));
try {
  for (const { name, recap } of yearRecaps()) writeFileSync(join(made, `${name}.json`), JSON.stringify(recap));
  const from = (dir: string) => readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => join(dir, f));
  const files = [...from(`${repo}fixtures/edge`), `${repo}fixtures/recap.sample.json`, ...from(made), ...(process.argv[3] ? from(process.argv[3]) : [])];
  const said = spawnSync(process.argv[2], ["check", ...files], { encoding: "utf8" });
  if (said.status !== 0) throw new Error(`wywo-render check exited ${said.status}: ${said.stderr}`);
  const out = said.stdout.trim().split("\n");
  let bad = 0;
  let shown = 0;
  files.forEach((f, i) => {
    const got = out[i]?.split("\tthen and now ")[1];
    const y = yearOf(JSON.parse(readFileSync(f, "utf8")));
    const name = (m: { y: number; m: number }) => MONTHS[m.m] + (y!.months.length > 12 ? ` ${m.y}` : "");
    const want = y
      ? `${name(y.first)} ${ratioText(y.first.ratio!)} / ${name(y.last)} ${ratioText(y.last.ratio!)}; ${runText(y.first.longestRunMinutes)} / ${runText(y.last.longestRunMinutes)}; ${y.first.maxParallel.toLocaleString("en")} / ${y.last.maxParallel.toLocaleString("en")}`
      : "none";
    if (y) shown++;
    if (got !== want) {
      bad++;
      console.log(`${f}\n  rust: ${got}\n  js:   ${want}`);
    }
  });
  console.log(`${files.length - bad} of ${files.length} agree; ${shown} make a card`);
  process.exitCode = bad ? 1 : 0;
} finally {
  rmSync(made, { recursive: true, force: true });
}
