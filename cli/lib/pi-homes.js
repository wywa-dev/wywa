import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";

function inside(root, path) {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function directory(path, root) {
  if (!path) return null;
  try {
    // The native call resolves on the file system, a symlink before it meets a later "..", as the engine does; Node's
    // own realpathSync before 26 drops "a/.." by name first.
    const dir = realpathSync.native(path);
    return (!root || inside(root, dir)) && statSync(dir).isDirectory() ? dir : null;
  } catch {
    return null;
  }
}

function setting(dir) {
  try {
    const file = join(dir, "settings.json");
    if (!lstatSync(file).isFile()) return null;
    const value = JSON.parse(readFileSync(file, "utf8")).sessionDir;
    return typeof value === "string" && value ? value : null;
  } catch {
    return null;
  }
}

/**
 * The session folders of every Pi extension that keeps subagents under `state/<extension>/subagents`: `sessions/`, and
 * `v2/tasks/<task>/session/` for retained workers, as the engine reads them (engine/src/homes/pi.rs). A folder laid out
 * any other way adds nothing.
 */
function workers(agent) {
  const state = directory(join(agent, "state"), agent);
  if (!state) return [];
  let extensions = [];
  try {
    // Names are read as UTF-8; one that is not becomes a path that is not there and adds nothing, which is the
    // engine's rule too (engine/src/homes/pi.rs skips names that are not UTF-8).
    extensions = readdirSync(state).sort();
  } catch {}
  const dirs = [];
  for (const name of extensions) {
    const root = directory(join(state, name, "subagents"), state);
    if (!root) continue;
    dirs.push(directory(join(root, "sessions")));
    const v2 = directory(join(root, "v2"), root);
    const tasks = v2 && directory(join(v2, "tasks"));
    if (!tasks) continue;
    try {
      for (const entry of readdirSync(tasks, { withFileTypes: true })) {
        const task = join(tasks, entry.name);
        if (entry.isDirectory() || (entry.isSymbolicLink() && entry.name.startsWith("sa-"))) dirs.push(directory(join(task, "session")));
      }
    } catch {}
  }
  return dirs.filter(Boolean);
}

export function findPi(o, home, env) {
  // The rest of a ~ path is kept as written, .. included, so directory() resolves it on the file system, through any
  // symlink before the .., as the engine does (engine/src/homes/pi.rs, expand); join() would drop the .. by name.
  const expand = (p) => {
    if (p === "~") return home;
    return p?.startsWith("~/") || (sep === "\\" && p?.startsWith("~\\")) ? `${home}${sep}${p.slice(2)}` : p;
  };
  const searched = new Set(o.pi ?? []);
  let homes = [];
  function add(dir, roots) {
    const keys = new Set(roots.filter(Boolean));
    if (!keys.size) return;
    homes = homes.filter((h) => {
      if (![...h.keys].some((k) => keys.has(k))) return true;
      for (const k of h.keys) keys.add(k);
      return false;
    });
    homes.push({ dir, keys });
  }
  function archives(agent) {
    try {
      return readdirSync(agent).sort()
        .filter((n) => n.startsWith("sessions-archive-"))
        .map((n) => directory(join(agent, n)))
        .filter(Boolean);
    } catch {
      return [];
    }
  }
  function roots(agent, allowRaw) {
    const primary = join(agent, "sessions");
    const children = workers(agent);
    const archived = archives(agent);
    if (allowRaw && !children.length && !archived.length && !existsSync(primary) && !existsSync(join(agent, "settings.json"))) return [agent];
    return [directory(primary), ...archived, ...children];
  }
  for (const dir of o.pi ?? []) {
    const base = directory(dir);
    if (!base) continue;
    const nested = directory(join(base, "agent"));
    add(dir, roots(nested ?? base, !nested));
  }
  if (o.onlyDirs) {
    if (o.sessionDir) searched.add(expand(o.sessionDir));
    add(o.sessionDir, [directory(expand(o.sessionDir))]);
  } else {
    const agentDir = expand(env.PI_CODING_AGENT_DIR) || join(home, ".pi/agent");
    searched.add(agentDir);
    const agent = directory(agentDir);
    const configured = expand(o.sessionDir || env.PI_CODING_AGENT_SESSION_DIR || (agent && setting(agent)));
    if (configured) searched.add(configured);
    add(agent ?? configured, [directory(configured), ...(agent ? roots(agent, false) : [])]);
  }
  return { homes: homes.map((h) => h.dir), searched: [...searched] };
}
