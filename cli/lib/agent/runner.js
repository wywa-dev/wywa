import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { run, which } from "../proc.js";
import { serviceReasons } from "./service.js";

export const AGENTS = ["claude", "codex"];
export const MARKER = "[wywo-facts-pack v1]";

const CLAUDE_ENV = { CLAUDE_CODE_SKIP_PROMPT_HISTORY: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
const PROJECT_BIN = /(?:^|[/\\])node_modules[/\\]\.bin(?:[/\\]|$)/i;
/** The child's whole environment: what any program needs to run, and where its own agent keeps its login. */
const ALLOWED = /^(?:HOME|USER|LOGNAME|SHELL|TERM|LANG|LC_[A-Z_]+|TZ|TMPDIR|TEMP|TMP|XDG_(?:CONFIG|DATA|STATE|CACHE|RUNTIME)_(?:HOME|DIR)|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|APPDATA|LOCALAPPDATA|PROGRAMDATA|USERPROFILE|HOMEDRIVE|HOMEPATH)$/i;
const OWN_ENV = { claude: ["CLAUDE_CONFIG_DIR", "ANTHROPIC_API_KEY"], codex: ["CODEX_HOME", "OPENAI_API_KEY"] };
const told = new Set();

/** Says once in a run which agent wywa sent no history and why. Piped runs say it on stderr. */
function tellWithheld(agent, why) {
  const line = `wywa sent ${agent} no messages and no dossier: ${why.join("; ")}.`;
  if (told.has(line)) return;
  told.add(line);
  process.stderr.write(`${line}\n`);
}

/** Why history must not go to this agent now; empty when it may. Said once in the terminal. */
export async function withheld(agent) {
  const why = await serviceReasons(agent);
  if (why.length) tellWithheld(agent, why);
  return why;
}
const MAX_CONCURRENT = 3;
const queue = [];
let running = 0;

export async function availableAgents(signal) {
  const results = await Promise.all(AGENTS.map(async (agent) => {
    const env = agentEnv(agent);
    const cmd = command(agent, env.PATH);
    if (!cmd) return null;
    const claude = agent === "claude";
    const status = claude ? ["auth", "status"] : ["login", "status"];
    const r = await run(cmd.bin, [...cmd.args, ...status], { signal, timeout: 3000, stdout: "pipe", maxOutput: 4096, processGroup: true, env });
    if (r.code !== 0) return null;
    if (claude) {
      const info = parse(r.out);
      if (info?.loggedIn !== true) return null;
    } else if (!/^Logged in using (?:ChatGPT|OpenAI(?: API key)?)\s*$/m.test(`${r.out}\n${r.err}`)) {
      return null;
    }
    return [agent, cmd];
  }));
  return Object.fromEntries(results.filter(Boolean));
}

/**
 * Runs one request. A request that carries history (`request.history`: messages or a dossier) is checked again right
 * before the agent starts, and goes nowhere when wywa cannot verify the agent's service.
 */
export function runAgent(agent, cmd, request, signal) {
  return new Promise((resolve, reject) => {
    queue.push(async () => {
      try {
        if (request.history && (await withheld(agent)).length) return resolve(null);
        resolve(await invoke(agent, cmd, request, signal));
      }
      catch (error) { reject(error); }
    });
    drain();
  });
}

function drain() {
  while (running < MAX_CONCURRENT && queue.length) {
    running++;
    queue.shift()().finally(() => {
      running--;
      drain();
    });
  }
}

async function invoke(agent, cmd, { system, prompt, schema, effort = "low" }, signal) {
  if (!cmd || signal?.aborted) return null;
  const cwd = mkdtempSync(join(tmpdir(), "wywo-agent-"));
  const cleanup = () => rmSync(cwd, { recursive: true, force: true });
  process.once("exit", cleanup);
  try {
    const options = { cwd, signal, timeout: 60000, stdout: "pipe", maxOutput: 512000, processGroup: true, env: agentEnv(agent) };
    if (agent === "claude") {
      const r = await run(cmd.bin, [...cmd.args, "-p", "--no-session-persistence", "--safe-mode", "--tools", "",
        "--strict-mcp-config", "--disable-slash-commands", "--effort", effort, "--output-format", "json", "--json-schema", JSON.stringify(schema), "--system-prompt", system],
      { ...options, input: prompt });
      if (r.code !== 0) return null;
      const envelope = parse(r.out);
      return envelope?.is_error ? null : envelope?.structured_output ?? parse(envelope?.result);
    }
    const schemaFile = join(cwd, "schema.json");
    writeFileSync(schemaFile, JSON.stringify(schema), { mode: 0o600 });
    const r = await run(cmd.bin, [...cmd.args, "exec", "--ephemeral", "-c", 'history.persistence="none"',
      "--ignore-user-config", "--ignore-rules", "-s", "read-only", "--skip-git-repo-check", "--disable", "shell_tool",
      "--disable", "apps", "--disable", "plugins", "-c", 'web_search="disabled"', "-c", `model_reasoning_effort="${effort}"`,
      "--output-schema", schemaFile, "--json", "-"], { ...options, input: `${prompt}\n\n${system}` });
    if (r.code !== 0) return null;
    for (const line of r.out.trimEnd().split("\n").reverse()) {
      const event = parse(line);
      if (event?.type === "item.completed" && event.item?.type === "agent_message") return parse(event.item.text);
    }
    return null;
  } finally {
    process.removeListener("exit", cleanup);
    cleanup();
  }
}

function command(agent, path) {
  const bin = which(agent, path);
  if (!bin) return null;
  if (process.platform !== "win32" || !/\.(?:cmd|bat)$/i.test(bin)) return { bin, args: [] };
  const packages = {
    claude: ["@anthropic-ai", "claude-code", "cli.js"],
    codex: ["@openai", "codex", "bin", "codex.js"],
  };
  const script = join(dirname(bin), "node_modules", ...packages[agent]);
  return existsSync(script) ? { bin: process.execPath, args: [script] } : null;
}

function agentEnv(agent) {
  const path = (process.env.PATH ?? "").split(delimiter).filter((dir) => {
    if (!isAbsolute(dir) || PROJECT_BIN.test(dir)) return false;
    try { return !PROJECT_BIN.test(realpathSync(dir)); } catch { return false; }
  }).join(delimiter);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => ALLOWED.test(key) || OWN_ENV[agent].includes(key)));
  return { ...env, PATH: path, ...(agent === "claude" ? CLAUDE_ENV : {}) };
}

function parse(value) {
  try { return JSON.parse(value); } catch { return null; }
}
