// Seeded synthetic Claude Code history: sessions as JSONL files with mtimes set
// to each session's last record, the way real histories sit on disk.
// bun cli/scripts/measure/gen-history.ts --out DIR --prompts N [--pad BYTES] [--seed S]
// bun cli/scripts/measure/gen-history.ts --out DIR --persona NAME [--seed S]
//   one made-up person's year (personas.ts) as DIR/claude and DIR/codex, for --claude-dir and --codex-dir
import { mkdirSync, writeFileSync, utimesSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PERSONA_NAMES, writePersona } from "./personas";

const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const out = arg("out", "");
if (!out) throw new Error("--out DIR");
const persona = arg("persona", "");
if (persona) {
  if (!PERSONA_NAMES.includes(persona)) throw new Error(`--persona wants one of ${PERSONA_NAMES.join(", ")}`);
  console.log(JSON.stringify({ out, persona, ...writePersona(out, persona, Number(arg("seed", "20261203"))) }));
  process.exit(0);
}
const total = Number(arg("prompts", "600"));
const pad = Number(arg("pad", "0"));
let seed = Number(arg("seed", "20261122")) >>> 0;
const rand = () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

rmSync(out, { recursive: true, force: true });
const root = join(out, "projects");
const projects = ["-Users-test-code-orrery", "-Users-test-code-lanternfish", "-Users-test-code-dotfiles", "-Users-test-code-tidepool"];
for (const p of projects) mkdirSync(join(root, p), { recursive: true });

const words = "make the header sticky,fix the failing test,why is this slow,try again,no use the other one,rename it,add a retry,ship it,looks good,can you explain,undo that,keep it simple,run the tests,what changed,one more thing".split(",");
const start = Date.UTC(2026, 0, 6);
const end = Date.UTC(2026, 10, 21);
const dayMs = 86_400_000;
const days = Math.floor((end - start) / dayMs);
const weights: number[] = [];
for (let d = 0; d < days; d++) {
  const growth = 0.25 + (d / days) ** 1.6 * 1.8;
  const weekend = [0, 6].includes(new Date(start + d * dayMs).getUTCDay()) ? 0.45 : 1;
  const off = rand() < (total < 50 ? 0.97 : 0.18) ? 0 : 1;
  weights.push(growth * weekend * off * (0.4 + rand()));
}
const wsum = weights.reduce((a, b) => a + b, 0) || 1;
let left = total;
const perDay = weights.map((w, i) => {
  const n = i === weights.length - 1 ? left : Math.min(left, Math.round((w / wsum) * total));
  left -= n;
  return n;
});
if (left > 0) perDay[perDay.findIndex((n) => n > 0)] += left;

const filler = pad > 0 ? "x".repeat(Math.min(pad, 200_000)) : "";
let files = 0;
let bytes = 0;
let uid = 0;
for (let d = 0; d < days; d++) {
  let n = perDay[d];
  while (n > 0) {
    const k = Math.min(n, 3 + Math.floor(rand() * 30));
    n -= k;
    const sid = `${String(d).padStart(8, "0")}-0000-4000-8000-${String(files).padStart(12, "0")}`;
    const project = projects[Math.floor(rand() * projects.length)];
    const model = d < days * 0.55 ? (rand() < 0.7 ? "claude-sonnet-5" : "claude-opus-5") : rand() < 0.6 ? "claude-opus-5-5" : "claude-sonnet-5-5";
    let ts = start + d * dayMs + (8 + rand() * 14) * 3_600_000;
    const lines: string[] = [];
    const base = { parentUuid: null, isSidechain: false, userType: "external", cwd: `/Users/test/code/${project.split("-").pop()}`, sessionId: sid, version: "2.1.0", gitBranch: "main", entrypoint: "cli" };
    for (let j = 0; j < k; j++) {
      const text = `${words[Math.floor(rand() * words.length)]} ${Math.floor(rand() * 1e6)}`;
      lines.push(JSON.stringify({ ...base, type: "user", message: { role: "user", content: text }, uuid: `u${++uid}`, timestamp: new Date(ts).toISOString() }));
      ts += 4000 + rand() * 30000;
      const mid = `msg_${uid}`;
      lines.push(JSON.stringify({ ...base, type: "assistant", requestId: `req_${uid}`, uuid: `a${uid}`, timestamp: new Date(ts).toISOString(), message: { model, id: mid, type: "message", role: "assistant", content: [{ type: "tool_use", id: `toolu_${uid}`, name: "Bash", input: { command: "bun test" } }], stop_reason: null, usage: { input_tokens: 5, cache_creation_input_tokens: 40, cache_read_input_tokens: 9000, output_tokens: 120 } } }));
      if (pad > 0) {
        let rest = pad;
        while (rest > 0) {
          const chunk = filler.slice(0, Math.min(rest, filler.length));
          rest -= chunk.length;
          lines.push(JSON.stringify({ ...base, type: "user", uuid: `t${++uid}`, timestamp: new Date(ts + 500).toISOString(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_${uid}`, content: chunk }] }, toolUseResult: { stdout: chunk.slice(0, 200) } }));
        }
      }
      ts += 20000 + rand() * 600000;
    }
    const body = lines.join("\n") + "\n";
    const path = join(root, project, `${sid}.jsonl`);
    writeFileSync(path, body);
    const t = new Date(ts);
    utimesSync(path, t, t);
    files++;
    bytes += body.length;
  }
}
console.log(JSON.stringify({ out, prompts: total, files, bytes }));
