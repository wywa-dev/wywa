// Paths to the synthetic upload files made by scripts/link-media.mjs at the repo's top, and
// a share document from the v1 sample recap in fixtures/.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { shareFromRecap } from "../shared/safe-json.mjs";

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const SYNTHETIC = process.env.SHARE_LINK_SYNTHETIC ?? join(homedir(), ".cache/agent-wrapped/share-link/synthetic");

export function syntheticFiles(dir = SYNTHETIC) {
  const files = { clip: join(dir, "clip.mp4"), still: join(dir, "still.jpg"), wide: join(dir, "card-wide.png"), story: join(dir, "card-story.png"), feed: join(dir, "card-feed.png") };
  for (const f of Object.values(files)) if (!existsSync(f)) throw new Error(`missing ${f}; run node scripts/link-media.mjs ${dir}`);
  return files;
}

export const sampleRecap = () => JSON.parse(readFileSync(join(REPO, "fixtures/recap.sample.json"), "utf8"));
export const syntheticShare = () => shareFromRecap(sampleRecap());
