import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { localHost, pidGone } from "./output-owner.js";
import { removeTemporary } from "./sharing.js";

const hostId = createHash("sha256").update(localHost).digest("hex").slice(0, 16);
const localOwner = `${hostId}-([1-9]\\d*)`;
const uuid = "[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}";
const reading = new RegExp(`^\\.wywo-reading-${localOwner}-${uuid}\\.html(?:\\.${uuid}\\.tmp)?$`);
const staging = new RegExp(`^\\.score-${localOwner}-[A-Za-z0-9]{6}$`);
const lockStaging = new RegExp(`^\\.wywo-lock\\.new-${localOwner}-[A-Za-z0-9]{6}$`);

export const ownedPrefix = (prefix) => `${prefix}${hostId}-${process.pid}-`;

// The output lock excludes other writers before hostname-based output scratch is swept.
export function sweepOutputTemps(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    const page = entry.isFile() && reading.exec(entry.name);
    if (page && pidGone(Number(page[1]))) removeTemporary(path);
    const lock = entry.isDirectory() && lockStaging.exec(entry.name);
    if (lock && pidGone(Number(lock[1]))) sweepLockStaging(path, Number(lock[1]));
    const staged = entry.isDirectory() && staging.exec(entry.name);
    if (staged && pidGone(Number(staged[1]))) {
      try {
        const files = readdirSync(path, { withFileTypes: true });
        if (files.every((file) => file.isFile() && ["cues.json", "score.wav"].includes(file.name))) removeTemporary(path, { recursive: true });
      } catch {}
    }
  }
}

function sweepLockStaging(path, pid) {
  try {
    const files = readdirSync(path, { withFileTypes: true });
    if (files.length) {
      if (files.length !== 1 || !files[0].isFile() || files[0].name !== "owner.json") return;
      const owner = JSON.parse(readFileSync(join(path, "owner.json"), "utf8"));
      if (owner?.host !== localHost || owner.pid !== pid || owner.machine) return;
    }
    removeTemporary(path, { recursive: true });
  } catch {}
}
