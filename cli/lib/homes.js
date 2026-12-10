import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { findPi } from "./pi-homes.js";

const exists = (p, kind) => {
  try {
    const s = statSync(p);
    return kind === "dir" ? s.isDirectory() : s.isFile();
  } catch {
    return false;
  }
};

const isClaudeHome = (d) => exists(join(d, "projects"), "dir") || exists(join(d, "history.jsonl"), "file");
const isCodexHome = (d, named) => exists(join(d, "sessions"), "dir") ||
  (named && (exists(join(d, "archived_sessions"), "dir") || exists(join(d, "history.jsonl"), "file")));

/** T3 Code's home as T3 Code reads T3CODE_HOME: trimmed, with ~ for the home folder, and unset when blank. */
function t3Home(raw, home) {
  const s = (raw ?? "").trim();
  if (!s) return null;
  if (s === "~") return home;
  return s.startsWith("~/") || s.startsWith("~\\") ? join(home, s.slice(2)) : s;
}

/**
 * Agent homes, found rather than assumed: the env vars, the default folders and
 * every sibling such as ~/.claude-work, because people keep more than one.
 * Folders given on the command line are always kept; --only-dirs keeps only them.
 */
export function findHomes(o, home, env = process.env) {
  const claude = new Set(o.claude);
  const codex = new Set(o.codex);
  let t3 = null;
  if (!o.onlyDirs) {
    if (env.CLAUDE_CONFIG_DIR && isClaudeHome(env.CLAUDE_CONFIG_DIR)) claude.add(env.CLAUDE_CONFIG_DIR);
    if (env.CODEX_HOME && isCodexHome(env.CODEX_HOME, true)) codex.add(env.CODEX_HOME);
    let names = [];
    try {
      names = readdirSync(home).sort();
    } catch {}
    for (const name of names) {
      const d = join(home, name);
      if ((name === ".claude" || name.startsWith(".claude-")) && isClaudeHome(d)) claude.add(d);
      if ((name === ".codex" || name.startsWith(".codex-")) && isCodexHome(d, name === ".codex")) codex.add(d);
    }
    const named = t3Home(env.T3CODE_HOME, home);
    const dbs = [named, join(home, ".t3")].filter(Boolean).map((h) => join(h, "userdata", "statev2.sqlite"));
    t3 = dbs.find((db) => exists(db, "file")) ?? null;
  }
  return { claude: [...claude], codex: [...codex], pi: findPi(o, home, env).homes, t3 };
}

export const homeCount = (h) => h.claude.length + h.codex.length + h.pi.length + (h.t3 ? 1 : 0);

function cursorDb(home, env, platform = process.platform) {
  if (platform === "win32") {
    const appData = (env.APPDATA ?? "").trim() || join(home, "AppData", "Roaming");
    return join(appData, "Cursor", "User", "globalStorage", "state.vscdb");
  }
  if (platform === "darwin") {
    return join(home, "Library", "Application Support", "Cursor", "User", "globalStorage", "state.vscdb");
  }
  return join(home, ".config", "Cursor", "User", "globalStorage", "state.vscdb");
}

function opencodeDb(home, env) {
  const xdg = (env.XDG_DATA_HOME ?? "").trim();
  return xdg
    ? join(xdg, "opencode", "opencode.db")
    : join(home, ".local", "share", "opencode", "opencode.db");
}

export function searchedPaths(o, found, home, env = process.env) {
  const pi = findPi(o, home, env).searched;
  if (o.onlyDirs) return [...new Set([...found.claude, ...found.codex, ...pi])];
  const t3 = t3Home(env.T3CODE_HOME, home);
  const omp = env.PI_CODING_AGENT_DIR ? null : join(home, ".omp", "agent");
  return [...new Set([
    ...found.claude, env.CLAUDE_CONFIG_DIR, join(home, ".claude"), join(home, ".claude-*"),
    ...found.codex, env.CODEX_HOME, join(home, ".codex"), join(home, ".codex-*"),
    ...pi, omp,
    t3 && join(t3, "userdata", "statev2.sqlite"), join(home, ".t3", "userdata", "statev2.sqlite"),
    cursorDb(home, env),
    join(home, ".gemini", "tmp"),
    opencodeDb(home, env),
    join(home, ".gemini", "antigravity*"),
    t3 && join(t3, "userdata", "providers", "antigravity"),
    join(home, ".t3", "userdata", "providers", "antigravity"),
  ].filter(Boolean))];
}
