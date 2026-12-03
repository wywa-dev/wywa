import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { checkSlot, checkStill } from "../shared/media.mjs";
import { FILE_SLOTS, validateShare } from "../shared/safe-json.mjs";

export class LinkError extends Error {
  constructor(message, { status, details, stage, bytes } = {}) {
    super(message);
    this.name = "LinkError";
    this.status = status;
    this.details = details ?? [];
    this.stage = stage;
    this.bytes = bytes;
  }
}

function checkedShare(share) {
  const checked = validateShare(share);
  if (!checked.ok) throw new LinkError("the share document was refused on this machine", { details: checked.errors, stage: "check" });
  return checked.share;
}

function checkMedia(files) {
  const infos = {};
  for (const { slot, bytes } of files) {
    const info = checkSlot(slot, bytes);
    if (!info.ok) throw new LinkError(info.error, { stage: "check", bytes: bytes.length });
    infos[slot] = info;
  }
  const still = checkStill(infos.still, infos.clip);
  if (!still.ok) throw new LinkError(still.error, { stage: "check" });
  return files;
}

export function checkSnapshot(snapshot) {
  return { share: checkedShare(snapshot.share), files: checkMedia(snapshot.files) };
}

export async function snapshotUpload({ files, share }) {
  const safe = checkedShare(share);
  const snapshot = [];
  for (const [slot, spec] of Object.entries(FILE_SLOTS)) {
    const path = files?.[slot];
    if (typeof path !== "string") throw new LinkError(`no file given for ${slot}`, { stage: "check" });
    const bytes = await readCapped(path, spec.maxBytes, slot);
    snapshot.push({ slot, path, bytes, type: spec.type, sha256: createHash("sha256").update(bytes).digest("hex") });
  }
  return { share: safe, files: checkMedia(snapshot) };
}

async function readCapped(path, cap, slot) {
  const fh = await open(path, "r");
  try {
    const stat = await fh.stat();
    if (!stat.isFile()) throw new LinkError(`${slot} is not a file`, { stage: "check" });
    if (stat.size > cap) throw new LinkError(`${slot} is ${stat.size} bytes; the limit is ${cap}`, { stage: "check" });
    const bytes = new Uint8Array(stat.size);
    for (let offset = 0; offset < bytes.length; ) {
      const { bytesRead } = await fh.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new LinkError(`${slot} changed while reading it`, { stage: "check" });
      offset += bytesRead;
    }
    const after = await fh.stat();
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) throw new LinkError(`${slot} changed while reading it`, { stage: "check" });
    return bytes;
  } finally {
    await fh.close();
  }
}
