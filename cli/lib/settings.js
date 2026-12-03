import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

/** $XDG_CONFIG_HOME/wywo/settings.json, or ~/.config/wywo/settings.json. */
export function settingsFile(env, home) {
  const xdg = env.XDG_CONFIG_HOME;
  return join(xdg && isAbsolute(xdg) ? xdg : join(home, ".config"), "wywo", "settings.json");
}

/** The saved settings as { values }, with no file meaning none saved, or { error } when the file is there but unreadable. */
export function readSettings(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    return e.code === "ENOENT" ? { values: {} } : { error: e.code ?? e.message };
  }
  try {
    const values = JSON.parse(text);
    if (values && typeof values === "object" && !Array.isArray(values)) return { values };
  } catch {}
  return { error: "it is not a JSON object" };
}

/** Saves one setting and keeps the others, writing beside the file and renaming over it so it is never half written. */
export function saveSetting(file, key, value) {
  const { values, error } = readSettings(file);
  if (error) throw new Error(error);
  const part = `${file}.${process.pid}.tmp`;
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(part, JSON.stringify({ ...values, [key]: value }, null, 2) + "\n", { mode: 0o600 });
    renameSync(part, file);
  } catch (e) {
    rmSync(part, { force: true });
    throw e;
  }
}
