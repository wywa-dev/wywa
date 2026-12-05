import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { overLimit, peakGb } from "./unit-guard";

/**
 * The story's unit tests, `bun scripts/unit-tests.ts` (make check-story, check-story-rest): the heaviest files each in a
 * `bun test` process of their own and the rest in one more, so no process holds every file's stories at once. Each
 * process's peak resident memory is read from the operating system once it exits, and the run fails if any goes over
 * WYWO_TEST_RSS_GB (4 by default; CI's runner has 16 GB), if any test fails, or if a test file is in no process or
 * in two. It prints each process's tests and peak, and the total.
 */
const story = resolve(import.meta.dir, "..");
const LIMIT_GB = Number(process.env.WYWO_TEST_RSS_GB ?? 4);
/** The files that plan every fixture's story: each runs alone. */
const HEAVY = ["scenes.test.ts", "access.test.ts", "locked.test.ts", "pace.test.ts", "moved.test.ts", "lineup.test.ts"];

const files = readdirSync(join(story, "test"))
  .filter((f) => f.endsWith(".test.ts"))
  .sort();
const missing = HEAVY.filter((f) => !files.includes(f));
if (missing.length) {
  console.error(`unit-tests: no such test file: ${missing.join(", ")}`);
  process.exit(1);
}
const groups: string[][] = [...HEAVY.map((f) => [f]), files.filter((f) => !HEAVY.includes(f))].filter((g) => g.length);
const counted = groups.flat();
if (counted.length !== files.length || new Set(counted).size !== files.length) {
  console.error("unit-tests: every test file must run in exactly one process");
  process.exit(1);
}


const rows: { files: string; pass: number; fail: number; gb: number; code: number }[] = [];
for (const group of groups) {
  const proc = Bun.spawn(["bun", "test", ...group.map((f) => `./test/${f}`)], { cwd: story, stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const code = await proc.exited;
  process.stdout.write(out);
  process.stderr.write(err);
  const all = out + err;
  const pass = Number(/^\s*(\d+) pass$/m.exec(all)?.[1] ?? 0);
  const fail = Number(/^\s*(\d+) fail$/m.exec(all)?.[1] ?? 0);
  const gb = peakGb(proc.resourceUsage()?.maxRSS);
  rows.push({ files: group.length === 1 ? group[0] : `${group.length} other files`, pass, fail, gb, code });
}

const width = Math.max(...rows.map((r) => r.files.length));
console.log("\nstory unit tests, one bun process each:");
for (const r of rows) console.log(`  ${r.files.padEnd(width)}  ${String(r.pass).padStart(3)} pass  ${String(r.fail).padStart(2)} fail  peak ${r.gb.toFixed(2)} GB`);
const total = rows.reduce((a, r) => a + r.pass, 0);
const failed = rows.reduce((a, r) => a + r.fail, 0);
console.log(`  ${"total".padEnd(width)}  ${String(total).padStart(3)} pass  ${String(failed).padStart(2)} fail  limit ${LIMIT_GB} GB a process`);
const over = overLimit(rows, LIMIT_GB);
for (const why of over) console.error(`unit-tests: ${why}`);
process.exit(rows.some((r) => r.code !== 0) || failed > 0 || over.length ? 1 : 0);
