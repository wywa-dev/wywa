import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { run } from "../proc.js";

/**
 * Whether wywa can tell that an agent's text would reach the agent's own service (docs/SPEC.md, the smarter mode,
 * "Where the text may go"). It does not model how each CLI picks an endpoint. It withholds history from an agent when
 * any endpoint, base-URL, proxy or provider-override setting exists for it: in the environment, in its settings or
 * config files read as raw text, in a managed-policy location, in the hosts file, or as a system proxy. Each reason
 * names a setting and where it is, never its value.
 */
const OWN = { claude: /^(?:ANTHROPIC|CLAUDE)_/i, codex: /^(?:OPENAI|CODEX|AZURE_OPENAI)_/i };
const SETTING = /BASE_?URL|API_?BASE|ENDPOINT|PROXY|GATEWAY|PROVIDERS?$|BEDROCK|VERTEX|FOUNDRY/i;
const GENERIC = /^(?:HTTPS?|ALL|FTP|SOCKS5?)_PROXY$/i;
/** A key in a settings or config file, as text: an environment name, or a key like `base_url` or `model_provider`. */
const KEY = /(?:^|_)(?:base_?url|api_?base|endpoint|proxy|gateway|providers?)$/i;
const HOSTS = { claude: /(?:^|\.)(?:anthropic\.com|claude\.ai|claude\.com)$/i, codex: /(?:^|\.)(?:openai\.com|chatgpt\.com)$/i };

const named = (agent, name) => GENERIC.test(name) || (OWN[agent].test(name) && SETTING.test(name));

/** The home an agent's own call uses: where its settings, its login and the sessions it records live. */
export function agentHome(agent, env = process.env, home = homedir()) {
  return agent === "claude" ? env.CLAUDE_CONFIG_DIR || join(home, ".claude") : env.CODEX_HOME || join(home, ".codex");
}

function configFiles(agent, env, home) {
  if (agent === "claude") {
    const dir = agentHome("claude", env, home);
    return [join(dir, "settings.json"), join(dir, "settings.local.json")];
  }
  const dir = agentHome("codex", env, home);
  let tomls = [];
  try { tomls = readdirSync(dir).filter((f) => f.endsWith(".toml")).map((f) => join(dir, f)); } catch {}
  return tomls;
}

function policyFiles(agent, root, platform) {
  const at = (...parts) => join(root, ...parts);
  const dropIns = (dir) => {
    try { return readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => join(dir, f)); } catch { return []; }
  };
  const managedPrefs = (domain) => {
    const dir = at("Library", "Managed Preferences");
    let user = "";
    try { user = userInfo().username; } catch {}
    return [join(dir, `${domain}.plist`), ...(user ? [join(dir, user, `${domain}.plist`)] : [])];
  };
  if (agent === "claude") {
    if (platform === "darwin") {
      const dir = at("Library", "Application Support", "ClaudeCode");
      return [join(dir, "managed-settings.json"), ...dropIns(join(dir, "managed-settings.d")), ...managedPrefs("com.anthropic.claudecode")];
    }
    if (platform === "win32") return ["Program Files", "ProgramData"].flatMap((p) => [at(p, "ClaudeCode", "managed-settings.json"), ...dropIns(at(p, "ClaudeCode", "managed-settings.d"))]);
    return [at("etc", "claude-code", "managed-settings.json"), ...dropIns(at("etc", "claude-code", "managed-settings.d"))];
  }
  if (platform === "darwin") return managedPrefs("com.openai.codex");
  if (platform === "win32") return [];
  return [at("etc", "codex", "managed_config.toml"), at("etc", "codex", "requirements.toml")];
}

/**
 * The settings a file names, read as text: each name in a key's place (`name =`, `"name":`, `[name.…]`,
 * `<key>name</key>`), so a project path that happens to say "proxy" names nothing. A binary plist keeps its keys
 * among its values, so every word in one counts.
 */
function keysIn(text, agent) {
  const words = text.startsWith("bplist") ? text.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [] : [
    ...[...text.matchAll(/^[ \t]*"?([A-Za-z_][\w.-]*)"?[ \t]*=/gm)].flatMap((m) => m[1].split(".")),
    ...[...text.matchAll(/^[ \t]*\[\[?[ \t]*([A-Za-z_][\w-]*)/gm)].map((m) => m[1]),
    ...[...text.matchAll(/"([A-Za-z_]\w*)"[ \t]*:/g)].map((m) => m[1]),
    ...[...text.matchAll(/<key>([^<]+)<\/key>/g)].map((m) => m[1]),
  ];
  return [...new Set(words)].filter((t) => named(agent, t) || KEY.test(t));
}

async function systemProxy(platform) {
  if (platform === "darwin") {
    const r = await run("/usr/sbin/scutil", ["--proxy"], { stdout: "pipe", timeout: 2000, maxOutput: 65536 });
    if (r.code !== 0) return "the system proxy settings could not be read";
    return /(?:HTTP|HTTPS|SOCKS|FTP|ProxyAutoConfig|ProxyAutoDiscovery)Enable\s*:\s*1\b/.test(r.out) ? "a system proxy is on" : null;
  }
  if (platform === "win32") {
    const key = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";
    const r = await run("reg", ["query", key], { stdout: "pipe", timeout: 2000, maxOutput: 65536 });
    if (r.code !== 0) return null;
    return /ProxyEnable\s+REG_DWORD\s+0x0*1\b|AutoConfigURL\s+REG_SZ\s+\S/i.test(r.out) ? "a system proxy is on" : null;
  }
  return null;
}

/**
 * Why history must not go to `agent`; empty when nothing says its text would go anywhere but its own service.
 * `root`, `platform` and `proxy` say where the system's files are and how to read its proxy setting.
 */
export async function serviceReasons(agent, { env = process.env, home = homedir(), root = "/", platform = process.platform, proxy = () => systemProxy(platform) } = {}) {
  const why = [];
  for (const [name, value] of Object.entries(env)) if (value && named(agent, name)) why.push(`${name} is set in the environment`);
  const read = (file, where) => {
    let text;
    try { text = readFileSync(file, "latin1"); } catch (e) {
      if (e.code !== "ENOENT" && e.code !== "ENOTDIR") why.push(`${where} ${file} could not be read`);
      return;
    }
    const keys = keysIn(text, agent);
    if (keys.length) why.push(`${where} ${file} sets ${keys.slice(0, 3).join(", ")}`);
  };
  for (const file of configFiles(agent, env, home)) read(file, "its config file");
  for (const file of policyFiles(agent, root, platform)) read(file, "managed policy");
  const hosts = platform === "win32" ? join(env.SystemRoot || "C:\\Windows", "System32", "drivers", "etc", "hosts") : join(root, "etc", "hosts");
  if (existsSync(hosts)) {
    try {
      const mapped = readFileSync(hosts, "utf8").split(/\r?\n/).map((l) => l.replace(/#.*/, "").trim().split(/\s+/).slice(1)).flat().filter((h) => HOSTS[agent].test(h));
      if (mapped.length) why.push(`${hosts} maps ${mapped[0]}`);
    } catch {
      why.push(`${hosts} could not be read`);
    }
  }
  const system = await proxy();
  if (system) why.push(system);
  return why;
}
