import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ownedPrefix } from "./output-temps.js";
import { run } from "./proc.js";
import { removeTemporary } from "./sharing.js";

const temps = new Set();
process.on("exit", () => { for (const dir of temps) dropTemp(dir); });

function dropTemp(dir) {
  if (removeTemporary(dir, { recursive: true })) temps.delete(dir);
}

/**
 * The score, bundled from score/src/cli.ts for Node at build time: the recap and the
 * clip's cues in, a WAV out. Returns the WAV and the cues file it was scored to, or
 * null when it could not be made; the clip is then silent.
 */
export async function makeScore(pkgRoot, recapFile, cues, dir) {
  const script = join(pkgRoot, "score", "score.mjs");
  if (!existsSync(script)) return null;
  const temp = mkdtempSync(ownedPrefix(join(dir, ".score-")));
  temps.add(temp);
  const files = { cues: join(temp, "cues.json"), wav: join(temp, "score.wav") };
  let made = false;
  try {
    writeFileSync(files.cues, JSON.stringify(cues), { flag: "wx", mode: 0o600 });
    const r = await run(process.execPath, [script, "--recap", recapFile, "--cues", files.cues, "--out", files.wav, "--exclusive"], { background: true });
    made = r.code === 0 && existsSync(files.wav);
    return made ? files : null;
  } finally {
    if (!made) dropTemp(temp);
  }
}

export function dropScore(files) {
  if (!files) return;
  const dir = dirname(files.wav);
  if (temps.has(dir)) dropTemp(dir);
}

export function dropScoreTemps(outDir) {
  for (const dir of temps) if (dirname(dir) === outDir) dropTemp(dir);
}
