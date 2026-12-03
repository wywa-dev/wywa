// Seeded synthetic heavy history: Claude Code sessions and subagents, Codex
// rollouts (some zstd), Pi sessions and a T3 Code database, sized like a heavy
// year of real use (big tool results, file reads, thinking signatures).
// bun cli/scripts/measure/gen-heavy.ts --out DIR --run ID [--gb 22] [--files 9000] [--seed S] [--shard K/N]
// bun cli/scripts/measure/gen-heavy.ts --out DIR --run ID [--gb ...] --finish
// T3's tables carry the indexes upstream T3 Code creates on the columns the engine reads.
// Every shard plans the same home and writes files i % N == K; --finish then
// writes the prompt histories, settings and T3's database from what they kept.
// The first shard needs an empty or missing DIR and records the run in DIR/.gen/run.json; the other shards and
// --finish write only into a DIR whose own (not linked) record names the same run, folder and plan; --finish also
// needs every shard to have recorded that it finished. DIR, with its
// links resolved, may not be or hold a home folder or sit in an agent's folder.
import { mkdirSync, openSync, writeSync, closeSync, utimesSync, writeFileSync, readdirSync, readFileSync, rmSync, rmdirSync, lstatSync, realpathSync, renameSync, symlinkSync, constants } from "node:fs";
import { randomBytes } from "node:crypto";
import { join, dirname, basename, resolve, relative, isAbsolute } from "node:path";
import { userInfo } from "node:os";
import { Database } from "bun:sqlite";

const refuse = (why: string): never => {
  console.error(`gen-heavy: ${why}`);
  process.exit(2);
};
/** The value after `--k`, refused when it is missing or looks like another option. */
const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  if (i < 0) return d;
  const v = process.argv[i + 1];
  if (v === undefined || v === "" || v.startsWith("-")) refuse(`--${k} needs a value`);
  return v;
};
const outArg = arg("out", "");
const run = arg("run", "");
const gb = arg("gb", "22");
const totalBytes = Number(gb) * 1e9;
const totalFiles = Number(arg("files", "9000"));
const seed0 = Number(arg("seed", "20261203")) >>> 0;
const [shard, shards] = arg("shard", "0/1").split("/").map(Number);
const finish = process.argv.includes("--finish");
if (!outArg) refuse("--out DIR");
if (!run) refuse("--run ID: one ID for every shard and the --finish of one home");
if (!(totalBytes > 0) || !Number.isInteger(totalFiles) || totalFiles < 1 || !Number.isInteger(shard) || !Number.isInteger(shards) || shard < 0 || shard >= shards) {
  refuse("--gb, --files and --shard K/N need a positive size, a whole number of files and 0 <= K < N");
}

const lstat = (p: string) => {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
};
/** `p` with every part that exists resolved through its links, so an alias cannot hide where it points. */
const real = (p: string) => {
  let head = resolve(p);
  const rest: string[] = [];
  while (!lstat(head) && dirname(head) !== head) {
    rest.unshift(basename(head));
    head = dirname(head);
  }
  try {
    return join(realpathSync(head), ...rest);
  } catch {
    return refuse(`${p} leads through a link that points nowhere`);
  }
};
const out = real(outArg);
// Compared with case folded: on a case-insensitive disk (APFS by default) ~/.CoDeX and ~/.codex are one folder.
const fold = (p: string) => p.toLowerCase();
const within = (inner: string, outer: string) => {
  const r = relative(fold(outer), fold(inner));
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
};
for (const home of new Set([process.env.HOME, userInfo().homedir].filter((h): h is string => !!h).map(real))) {
  if (within(home, out)) refuse(`${out} is or holds the home folder ${home}`);
  if (within(out, home) && /^\.(claude|codex|t3|pi|config)/i.test(relative(fold(home), fold(out)))) refuse(`${out} is inside an agent's or app's folder`);
}
const gen = join(out, ".gen");
const marker = join(gen, "run.json");
const record = JSON.stringify({ run, out, gb, files: totalFiles, seed: seed0, shards: finish ? undefined : shards });
/**
 * Writes `text` to `path` in `.gen` through a new file of a random name, created only if nothing (not even a link)
 * is there, then renamed into place and checked to be a plain file.
 */
const writeOwn = (path: string, text: string) => {
  const tmp = join(gen, `.tmp-${randomBytes(8).toString("hex")}`);
  if (process.env.GEN_HEAVY_TEST_PLANT) symlinkSync(process.env.GEN_HEAVY_TEST_PLANT, tmp);
  let fd: number;
  try {
    fd = openSync(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o644);
  } catch {
    return refuse(`${tmp} already exists; something else is writing in ${gen}`);
  }
  writeSync(fd, text);
  closeSync(fd);
  renameSync(tmp, path);
  if (!lstat(path)?.isFile()) refuse(`${path} is not a plain file`);
};
/** The run record in this folder's own `.gen`, never one reached through a link. */
const ownRecord = () => {
  const g = lstat(gen);
  const m = lstat(marker);
  if (g?.isSymbolicLink() || m?.isSymbolicLink()) refuse(`${gen} is a link; a run's record must be its own`);
  return g?.isDirectory() && m?.isFile() ? readFileSync(marker, "utf8") : null;
};
const sameRun = (text: string | null) => {
  if (!text) return false;
  const a = JSON.parse(text);
  const b = JSON.parse(record);
  return a.run === b.run && a.out === b.out && a.gb === b.gb && a.files === b.files && a.seed === b.seed && (finish || a.shards === b.shards);
};
const done = (k: number) => join(gen, `done-${k}.json`);
let planned = shards;
if (finish) {
  const own = ownRecord();
  if (!sameRun(own)) refuse(`${out} was not made by run ${run} with this plan; --finish writes only into its own run's home`);
  planned = JSON.parse(own!).shards;
  const missing = Array.from({ length: planned }, (_, k) => k).filter((k) => !lstat(done(k))?.isFile());
  if (missing.length) refuse(`shard${missing.length > 1 ? "s" : ""} ${missing.map((k) => `${k}/${planned}`).join(", ")} did not finish; --finish needs every shard`);
} else {
  mkdirSync(out, { recursive: true });
  try {
    mkdirSync(gen);
    if (readdirSync(out).some((n) => n !== ".gen")) {
      rmdirSync(gen);
      refuse(`${out} is not empty; the first shard needs an empty or missing folder`);
    }
    writeOwn(marker, record);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    for (let t = 0; t < 200 && !ownRecord(); t++) Bun.sleepSync(50);
    if (!sameRun(ownRecord())) refuse(`${out} holds another run; every shard needs the same --run and plan`);
  }
}

const rng = (s: number) => () => {
  s = (s + 0x6d2b79f5) >>> 0;
  let t = s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const plan = rng(seed0);
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() || 1e-12)) * Math.cos(2 * Math.PI * r());
const pick = <T>(r: () => number, xs: T[]) => xs[Math.floor(r() * xs.length)];
const hex = (r: () => number, n: number) => Array.from({ length: n }, () => "0123456789abcdef"[Math.floor(r() * 16)]).join("");
const uuid = (r: () => number) => `${hex(r, 8)}-${hex(r, 4)}-4${hex(r, 3)}-8${hex(r, 3)}-${hex(r, 12)}`;

// Text that escapes the way tool output does: quotes, backslashes, tabs,
// newlines, ANSI colour and non-ASCII.
const pool = (() => {
  const r = rng(seed0 ^ 0x5eed);
  const ids = "config,handler,request,result,parser,state,buffer,router,session,token,value,index,render,frame,cache,error,stream,client,schema,layout".split(",");
  const lines: string[] = [];
  let n = 0;
  while (n < 6_000_000) {
    const ind = "\t".repeat(Math.floor(r() * 4));
    const a = pick(r, ids), b = pick(r, ids), c = pick(r, ids);
    const forms = [
      `${ind}const ${a}${Math.floor(r() * 99)} = await ${b}.${c}("${a}/${b}", { retries: ${Math.floor(r() * 9)} });`,
      `${ind}if (!${a}) throw new Error(\`${b} \\"${c}\\" failed: \${${a}}\`);`,
      `${ind}// ${a} → ${b}: résumé of the ${c} path, naïve version`,
      `\u001b[32m✓\u001b[0m ${a} ${b} ${c} (${Math.floor(r() * 900)} ms)`,
      `${ind}path = "C:\\\\Users\\\\test\\\\${a}\\\\${b}.ts"; ok = ${r() < 0.5}`,
      `${ind}fn ${a}_${b}(&mut self, ${c}: &[u8]) -> Result<${pick(r, ids)}, Error> {`,
      `${a}.${b}.${c}: ${hex(r, 40)}`,
    ];
    const l = pick(r, forms);
    lines.push(l);
    n += l.length + 1;
  }
  return lines.join("\n");
})();
const text = (r: () => number, len: number) => {
  len = Math.max(1, Math.floor(len));
  let s = "";
  while (s.length < len) {
    const at = Math.floor(r() * (pool.length - 1));
    s += pool.slice(at, at + Math.min(len - s.length, pool.length - at));
  }
  return s;
};
const b64 = (r: () => number, len: number) => {
  const at = Math.floor(r() * 1000);
  return Buffer.from(pool.slice(at, at + Math.ceil(len * 0.75))).toString("base64").slice(0, len);
};
const logSize = (r: () => number, median: number, sigma: number, cap: number) => Math.min(cap, median * Math.exp(sigma * gauss(r)));

const start = Date.UTC(2026, 0, 6);
const end = Date.UTC(2026, 10, 30);
const projects = ["orrery", "lanternfish", "dotfiles", "tidepool", "moonbase", "kestrel", "quarry", "saltmarsh", "pinwheel", "fernhill"];
const prompts = "make the header sticky,fix the failing test,why is this slow,try again,no use the other one,rename it,add a retry,ship it,looks good,can you explain,undo that,keep it simple,run the tests,what changed,one more thing,open a PR for this,review the diff,profile the export path".split(",");
const claudeModels = ["claude-sonnet-5", "claude-opus-5", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];

type Kind = "claude" | "sub" | "codex" | "codex-zst" | "pi";
type File = { kind: Kind; i: number; id: string; project: string; t0: number; bytes: number; parent?: number };
const shares: [Kind, number, number][] = [
  ["claude", 0.48, 0.6],
  ["sub", 0.32, 0.24],
  ["codex", 0.14, 0.11],
  ["codex-zst", 0.015, 0.02],
  ["pi", 0.045, 0.03],
];
const files: File[] = [];
for (const [kind, fileShare, byteShare] of shares) {
  const n = Math.round(totalFiles * fileShare);
  const w = Array.from({ length: n }, () => Math.exp(1.7 * gauss(plan)));
  const sum = w.reduce((a, b) => a + b, 0);
  for (let k = 0; k < n; k++) {
    const t0 = start + Math.pow(plan(), 0.7) * (end - start);
    files.push({ kind, i: files.length, id: uuid(plan), project: pick(plan, projects), t0, bytes: Math.min(900e6, Math.max(4000, (w[k] / sum) * totalBytes * byteShare)) });
  }
}
const mains = files.filter((f) => f.kind === "claude");
for (const f of files.filter((f) => f.kind === "sub")) {
  const p = pick(plan, mains);
  f.parent = p.i;
  f.project = p.project;
  f.t0 = p.t0 + plan() * 3_600_000;
}

const iso = (ms: number) => new Date(ms).toISOString();
const encodeProject = (p: string) => `-Users-test-code-${p}`;
const cwdOf = (p: string) => `/Users/test/code/${p}`;

class Out {
  fd: number;
  bytes = 0;
  parts: string[] = [];
  held = 0;
  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.fd = openSync(path, "w");
  }
  line(s: string) {
    this.parts.push(s, "\n");
    this.held += s.length + 1;
    this.bytes += Buffer.byteLength(s) + 1;
    if (this.held > 8 << 20) this.flush();
  }
  flush() {
    if (this.parts.length) writeSync(this.fd, this.parts.join(""));
    this.parts = [];
    this.held = 0;
  }
  close() {
    this.flush();
    closeSync(this.fd);
  }
}

type Prompt = { file: number; ts: number; text: string };
const userPrompts: Prompt[] = [];

function claudeFile(f: File) {
  const r = rng(seed0 ^ (f.i * 2654435761));
  const parent = f.parent === undefined ? undefined : files[f.parent];
  const path = parent
    ? join(out, ".claude/projects", encodeProject(f.project), parent.id, "subagents", `agent-${f.id.slice(0, 17).replace(/-/g, "")}.jsonl`)
    : join(out, ".claude/projects", encodeProject(f.project), `${f.id}.jsonl`);
  const sessionId = parent ? parent.id : f.id;
  const o = new Out(path);
  const model = pick(r, claudeModels);
  const base = { parentUuid: null, isSidechain: !!parent, userType: "external", cwd: cwdOf(f.project), sessionId, version: "2.1.0", gitBranch: "main" };
  let ts = f.t0;
  let u = 0;
  let bytes = 0;
  const emit = (obj: object) => {
    const s = JSON.stringify(obj);
    bytes += s.length + 1;
    o.line(s);
  };
  if (!parent) emit({ type: "file-history-snapshot", messageId: `m${u}`, snapshot: { messageId: `m${u}`, trackedFileBackups: {}, timestamp: iso(ts) }, isSnapshotUpdate: false });
  let first = true;
  while (bytes < f.bytes) {
    const said = parent && first ? `Investigate the ${pick(r, projects)} module and report back ${hex(r, 6)}` : `${pick(r, prompts)} ${Math.floor(r() * 1e6)}`;
    if (!parent) userPrompts.push({ file: f.i, ts, text: said });
    first = false;
    emit({ ...base, type: "user", message: { role: "user", content: said }, uuid: `${f.id}-u${++u}`, timestamp: iso(ts), entrypoint: "cli", ...(parent ? { agentId: f.id.slice(0, 8) } : {}) });
    const calls = 2 + Math.floor(r() * 18);
    for (let c = 0; c < calls && bytes < f.bytes; c++) {
      ts += 2000 + r() * 40000;
      const mid = `msg_${hex(r, 24)}`;
      const usage = { input_tokens: Math.floor(r() * 50), cache_creation_input_tokens: Math.floor(r() * 4000), cache_read_input_tokens: Math.floor(20000 + r() * 150000), output_tokens: Math.floor(r() * 2000) };
      const asst = (content: object[]) =>
        emit({ ...base, message: { model, id: mid, type: "message", role: "assistant", content, stop_reason: null, stop_sequence: null, usage }, requestId: `req_${hex(r, 24)}`, type: "assistant", uuid: `${f.id}-a${++u}`, timestamp: iso(ts) });
      if (r() < 0.35) asst([{ type: "thinking", thinking: text(r, logSize(r, 600, 1.0, 20000)), signature: b64(r, logSize(r, 1500, 0.6, 12000)) }]);
      const tool = pick(r, ["Bash", "Bash", "Read", "Read", "Read", "Grep", "Edit", "Write", "Task", "WebFetch"]);
      const id = `toolu_${hex(r, 24)}`;
      const input =
        tool === "Bash" ? { command: `cd ${cwdOf(f.project)} && bun test ${pick(r, projects)}`, description: "run tests" }
        : tool === "Write" ? { file_path: `${cwdOf(f.project)}/src/${pick(r, projects)}.ts`, content: text(r, logSize(r, 4000, 1.1, 300000)) }
        : tool === "Edit" ? { file_path: `${cwdOf(f.project)}/src/${pick(r, projects)}.ts`, old_string: text(r, logSize(r, 300, 1, 20000)), new_string: text(r, logSize(r, 400, 1, 20000)) }
        : { file_path: `${cwdOf(f.project)}/src/${pick(r, projects)}.ts` };
      asst([{ type: "tool_use", id, name: tool, input }]);
      ts += 500 + r() * 120000;
      const big = tool === "Read" || tool === "WebFetch" ? logSize(r, 12000, 1.3, 2_000_000) : tool === "Bash" || tool === "Task" ? logSize(r, 3000, 1.6, 1_500_000) : logSize(r, 200, 0.5, 2000);
      const body = text(r, big);
      const result = tool === "Read" ? { type: "text", file: { filePath: input.file_path, content: body, numLines: 400, startLine: 1, totalLines: 400 } } : { stdout: body, stderr: "", interrupted: false, isImage: false };
      emit({ ...base, type: "user", message: { role: "user", content: [{ tool_use_id: id, type: "tool_result", content: body, is_error: false }] }, uuid: `${f.id}-r${++u}`, timestamp: iso(ts), toolUseResult: result });
      if (tool === "Task" && r() < 0.6) {
        for (let p = 0; p < 1 + Math.floor(r() * 6); p++) {
          emit({ ...base, type: "progress", data: { type: "agent_progress", message: { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: text(r, logSize(r, 1500, 1.2, 60000)) }] } } }, toolUseID: id, parentToolUseID: id, uuid: `${f.id}-p${++u}`, timestamp: iso(ts) });
        }
      }
    }
    ts += 3000 + r() * 30000;
    emit({ ...base, message: { model, id: `msg_${hex(r, 24)}`, type: "message", role: "assistant", content: [{ type: "text", text: text(r, logSize(r, 500, 1, 8000)) }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 3, cache_creation_input_tokens: 200, cache_read_input_tokens: 40000, output_tokens: 300 } }, requestId: `req_${hex(r, 24)}`, type: "assistant", uuid: `${f.id}-a${++u}`, timestamp: iso(ts) });
    if (!parent && r() < 0.2) emit({ type: "attachment", timestamp: iso(ts), attachment: { type: "file", content: { file: { filePath: `${cwdOf(f.project)}/notes.md`, content: text(r, logSize(r, 3000, 1, 100000)) } } } });
    ts += 60000 + r() * 1_800_000;
  }
  o.close();
  utimesSync(path, new Date(ts), new Date(ts));
  return { path, bytes };
}

function codexFile(f: File) {
  const r = rng(seed0 ^ (f.i * 2654435761));
  const d = new Date(f.t0);
  const y = d.getUTCFullYear(), m = String(d.getUTCMonth() + 1).padStart(2, "0"), day = String(d.getUTCDate()).padStart(2, "0");
  const stamp = iso(f.t0).slice(0, 19).replace(/:/g, "-");
  const zst = f.kind === "codex-zst";
  const path = join(out, ".codex/sessions", String(y), m, day, `rollout-${stamp}-${f.id}.jsonl${zst ? ".zst" : ""}`);
  const lines: string[] = [];
  const o = zst ? null : new Out(path);
  let bytes = 0;
  let ord = 0;
  let ts = f.t0;
  const emit = (type: string, payload: object) => {
    const s = JSON.stringify({ timestamp: iso(ts), ordinal: ord++, type, payload });
    bytes += s.length + 1;
    if (o) o.line(s);
    else lines.push(s);
  };
  const cwd = cwdOf(f.project);
  emit("session_meta", { session_id: f.id, id: f.id, timestamp: iso(ts), cwd, originator: "codex_cli_rs", cli_version: "0.99.0", source: "cli", model_provider: "openai", base_instructions: { text: text(r, 12000) }, git: { commit_hash: hex(r, 40), branch: "main", repository_url: `https://github.com/test/${f.project}.git` } });
  let total = 0;
  let turn = 0;
  while (bytes < f.bytes) {
    const tid = `turn${++turn}`;
    emit("turn_context", { turn_id: tid, cwd, model: pick(r, ["gpt-5.5-codex", "gpt-5.5"]), effort: "high" });
    emit("event_msg", { type: "task_started", turn_id: tid });
    const said = `${pick(r, prompts)} ${Math.floor(r() * 1e6)}`;
    userPrompts.push({ file: f.i, ts, text: said });
    emit("event_msg", { type: "item_completed", thread_id: "t", turn_id: tid, item: { type: "UserMessage", id: `${f.id}-um${turn}`, content: [{ type: "text", text: said, text_elements: [] }] } });
    const calls = 2 + Math.floor(r() * 16);
    for (let c = 0; c < calls && bytes < f.bytes; c++) {
      ts += 1000 + r() * 30000;
      emit("response_item", { type: "reasoning", summary: [{ type: "summary_text", text: text(r, 200) }], encrypted_content: b64(r, logSize(r, 3000, 0.7, 30000)) });
      const call = `${f.id}-c${turn}_${c}`;
      const cmd = `bun test ${pick(r, projects)}`;
      emit("response_item", { type: "function_call", id: `f${call}`, name: "exec_command", arguments: JSON.stringify({ cmd }), call_id: call });
      ts += 500 + r() * 60000;
      const outText = text(r, logSize(r, 4000, 1.5, 1_000_000));
      emit("event_msg", { type: "item_completed", thread_id: "t", turn_id: tid, item: { type: "CommandExecution", id: call, command: ["/bin/zsh", "-lc", cmd], cwd, process_id: "1", source: "unified_exec_startup", status: "completed", aggregated_output: outText, exit_code: 0, parsed_cmd: [{ type: "unknown", cmd }] } });
      emit("response_item", { type: "function_call_output", call_id: call, output: outText });
      const last = { input_tokens: Math.floor(5000 + r() * 50000), cached_input_tokens: Math.floor(r() * 40000), output_tokens: Math.floor(r() * 3000), reasoning_output_tokens: Math.floor(r() * 1000), total_tokens: 0 };
      total += last.input_tokens + last.output_tokens;
      emit("event_msg", { type: "token_count", info: { total_token_usage: { ...last, total_tokens: total }, last_token_usage: last, model_context_window: 400000 }, rate_limits: null });
    }
    emit("response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: text(r, logSize(r, 600, 1, 8000)) }] });
    emit("event_msg", { type: "task_complete", turn_id: tid, last_agent_message: "done" });
    ts += 60000 + r() * 1_800_000;
  }
  if (o) o.close();
  else {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, Bun.zstdCompressSync(Buffer.from(lines.join("\n") + "\n"), { level: 3 }));
  }
  utimesSync(path, new Date(ts), new Date(ts));
  return { path, bytes };
}

function piFile(f: File) {
  const r = rng(seed0 ^ (f.i * 2654435761));
  const cwd = cwdOf(f.project);
  const path = join(out, ".pi/agent/sessions", `--Users-test-code-${f.project}--`, `${iso(f.t0).replace(/[:.]/g, "-")}_${f.id}.jsonl`);
  const o = new Out(path);
  let bytes = 0;
  let ts = f.t0;
  let n = 0;
  let prev: string | null = null;
  const emit = (obj: Record<string, unknown>) => {
    const id = `${f.id}-e${String(++n).padStart(7, "0")}`;
    const s = JSON.stringify({ ...obj, id, parentId: prev, timestamp: iso(ts) });
    prev = id;
    bytes += s.length + 1;
    o.line(s);
  };
  const head = JSON.stringify({ type: "session", version: 3, id: f.id, timestamp: iso(ts), cwd });
  bytes += head.length + 1;
  o.line(head);
  emit({ type: "model_change", provider: "anthropic", modelId: "claude-sonnet-5-5" });
  while (bytes < f.bytes) {
    const said = `${pick(r, prompts)} ${Math.floor(r() * 1e6)}`;
    userPrompts.push({ file: f.i, ts, text: said });
    emit({ type: "message", message: { role: "user", content: said, timestamp: ts } });
    const calls = 1 + Math.floor(r() * 10);
    for (let c = 0; c < calls && bytes < f.bytes; c++) {
      ts += 2000 + r() * 30000;
      const id = `tc_${hex(r, 12)}`;
      emit({ type: "message", message: { role: "assistant", content: [{ type: "thinking", thinking: text(r, 400) }, { type: "toolCall", id, name: "bash", arguments: { command: `bun test ${pick(r, projects)}` } }], api: "anthropic-messages", provider: "anthropic", model: "claude-sonnet-5-5", usage: { input: 200, output: 100, cacheRead: 20000, cacheWrite: 0, totalTokens: 20300, cost: { input: 0.0006, output: 0.0015, cacheRead: 0.006, cacheWrite: 0, total: 0.0081 } }, stopReason: "toolUse", timestamp: ts } });
      ts += 500 + r() * 60000;
      emit({ type: "message", message: { role: "toolResult", toolCallId: id, toolName: "bash", content: [{ type: "text", text: text(r, logSize(r, 5000, 1.4, 800000)) }], isError: false, timestamp: ts } });
    }
    ts += 60000 + r() * 1_800_000;
  }
  o.close();
  utimesSync(path, new Date(ts), new Date(ts));
  return { path, bytes };
}

const write = (f: File) => (f.kind === "codex" || f.kind === "codex-zst" ? codexFile(f) : f.kind === "pi" ? piFile(f) : claudeFile(f));
const keep = (k: number) => join(out, ".gen", `prompts-${k}.json`);

let written = 0;
let mine = 0;
if (!finish) {
  for (const f of files) {
    if (f.i % shards !== shard) continue;
    written += write(f).bytes;
    mine++;
  }
  writeOwn(keep(shard), JSON.stringify(userPrompts));
  writeOwn(done(shard), JSON.stringify({ shard, shards, files: mine }));
} else {
  for (let k = 0; k < planned; k++) userPrompts.push(...(JSON.parse(readFileSync(keep(k), "utf8")) as Prompt[]));
  userPrompts.sort((a, b) => a.ts - b.ts);
}

if (finish) {
  mkdirSync(join(out, ".claude"), { recursive: true });
  writeFileSync(join(out, ".claude/settings.json"), JSON.stringify({ cleanupPeriodDays: 365 }));
  writeFileSync(
    join(out, ".claude/history.jsonl"),
    userPrompts.filter((p) => files[p.file].kind === "claude").map((p) => JSON.stringify({ display: p.text, pastedContents: {}, project: cwdOf(files[p.file].project), sessionId: files[p.file].id, timestamp: Math.floor(p.ts) })).join("\n") + "\n",
  );
  mkdirSync(join(out, ".codex"), { recursive: true });
  writeFileSync(
    join(out, ".codex/history.jsonl"),
    userPrompts.filter((p) => files[p.file].kind.startsWith("codex")).map((p) => JSON.stringify({ session_id: files[p.file].id, ts: Math.floor(p.ts / 1000), text: p.text })).join("\n") + "\n",
  );

  const dbPath = join(out, ".t3/userdata/statev2.sqlite");
  mkdirSync(dirname(dbPath), { recursive: true });
  rmSync(dbPath, { force: true });
  const db = new Database(dbPath);
  const r = rng(seed0 ^ 0x73);
  db.exec(`
    create table orchestration_v2_projection_threads (thread_id text primary key, created_at text not null, deleted_at text, payload_json text not null);
    create table orchestration_v2_projection_provider_threads (provider_thread_id text primary key, thread_id text, provider text not null, driver text, payload_json text not null);
    create table orchestration_v2_projection_subagents (subagent_id text primary key, thread_id text not null, provider_thread_id text, child_thread_id text, origin text not null, driver text, payload_json text not null);
    create table orchestration_v2_projection_messages (message_id text primary key, thread_id text not null, run_id text, role text not null, created_at text not null, payload_json text not null, updated_at text);
    create table orchestration_v2_projection_runs (run_id text primary key, thread_id text not null, provider text not null, provider_thread_id text, payload_json text not null);
    create table orchestration_v2_projection_turn_items (turn_item_id text primary key, thread_id text not null, run_id text, provider_thread_id text, type text not null, updated_at text not null, payload_json text not null);
    create index orchestration_v2_projection_runs_provider_thread_idx on orchestration_v2_projection_runs(provider_thread_id);
    create index orchestration_v2_projection_provider_threads_thread_idx on orchestration_v2_projection_provider_threads(thread_id);
    create index orchestration_v2_projection_messages_thread_created_idx on orchestration_v2_projection_messages(thread_id, created_at, message_id);
    create index orchestration_v2_projection_messages_run_idx on orchestration_v2_projection_messages(run_id);
    create index orchestration_v2_projection_messages_latest_user_idx on orchestration_v2_projection_messages(thread_id, updated_at desc, message_id desc) where role = 'user';
    create index orchestration_v2_projection_turn_items_run_idx on orchestration_v2_projection_turn_items(run_id);`);
  const th = db.prepare("insert into orchestration_v2_projection_threads values (?, ?, null, ?)");
  const pt = db.prepare("insert into orchestration_v2_projection_provider_threads values (?, ?, ?, ?, ?)");
  const run = db.prepare("insert into orchestration_v2_projection_runs values (?, ?, ?, ?, '{}')");
  const msg = db.prepare("insert into orchestration_v2_projection_messages values (?, ?, ?, ?, ?, ?, ?5)");
  const item = db.prepare("insert into orchestration_v2_projection_turn_items values (?, ?, ?, ?, 'run_interrupt_request', ?, ?)");
  const byFile = new Map<number, Prompt[]>();
  for (const p of userPrompts) (byFile.get(p.file) ?? byFile.set(p.file, []).get(p.file)!).push(p);
  let m = 0;
  db.transaction(() => {
    for (const f of files) {
      if (f.kind === "sub" || r() > 0.4) continue;
      const tid = `t-${f.id}`;
      const provider = f.kind === "claude" ? "claudeAgent" : f.kind === "pi" ? "pi" : "codex";
      th.run(tid, iso(f.t0 - 30000), JSON.stringify({ createdBy: r() < 0.85 ? "user" : "agent", creationSource: "web", title: `${f.project} work` }));
      pt.run(`p-${f.id}`, tid, provider, provider, JSON.stringify({ id: `p-${f.id}`, nativeThreadRef: { nativeId: f.id }, createdAt: iso(f.t0 - 10000) }));
      run.run(`r-${f.id}`, tid, provider, `p-${f.id}`);
      for (const p of byFile.get(f.i) ?? []) {
        msg.run(`m${++m}`, tid, `r-${f.id}`, "user", iso(p.ts), JSON.stringify({ createdBy: "user", creationSource: "web", text: p.text }));
        msg.run(`m${++m}`, tid, `r-${f.id}`, "assistant", iso(p.ts + 5000), JSON.stringify({ createdBy: "agent", text: text(r, logSize(r, 2500, 1.2, 200000)) }));
        if (r() < 0.03) item.run(`i${m}`, tid, `r-${f.id}`, `p-${f.id}`, iso(p.ts + 9000), JSON.stringify({ message: "Stopped by user", startedAt: iso(p.ts + 9000) }));
      }
    }
  })();
  db.close();
}

console.log(JSON.stringify({ out, shard: `${shard}/${shards}`, files: mine, bytes: written, plannedFiles: files.length, plannedBytes: Math.round(files.reduce((a, f) => a + f.bytes, 0)), prompts: userPrompts.length }));
