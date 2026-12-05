import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { checkSlot, checkStill } from "../shared/media.mjs";
import { FILE_SLOTS, slotsFor, validateShare } from "../shared/safe-json.mjs";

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

function checkedShare(share, kind) {
  const checked = validateShare(share, kind);
  if (!checked.ok) throw new LinkError("the share document was refused on this machine", { details: checked.errors, stage: "check" });
  return checked.share;
}

function checkMedia(files, kind) {
  const slots = slotsFor(kind);
  if (!slots || files.length !== slots.length || !slots.every((slot) => files.some((f) => f.slot === slot))) {
    throw new LinkError("unexpected files for this link", { stage: "check" });
  }
  const infos = {};
  for (const { slot, bytes } of files) {
    const info = checkSlot(slot, bytes);
    if (!info.ok) throw new LinkError(info.error, { stage: "check", bytes: bytes.length });
    infos[slot] = info;
  }
  if (infos.clip) {
    const still = checkStill(infos.still, infos.clip);
    if (!still.ok) throw new LinkError(still.error, { stage: "check" });
  }
  return files;
}

export function checkSnapshot(snapshot) {
  const { kind, share, files } = snapshot;
  return { kind, share: checkedShare(share, kind), files: checkMedia(files, kind) };
}

export async function snapshotUpload({ files, share, kind }) {
  const slots = slotsFor(kind);
  if (!slots) throw new LinkError("unknown link kind", { stage: "check" });
  const safe = checkedShare(share, kind);
  const snapshot = [];
  for (const slot of slots) {
    const spec = FILE_SLOTS[slot];
    const path = files?.[slot];
    if (typeof path !== "string") throw new LinkError(`no file given for ${slot}`, { stage: "check" });
    const bytes = await readCapped(path, spec.maxBytes, slot);
    snapshot.push({ slot, path, bytes, type: spec.type, sha256: createHash("sha256").update(bytes).digest("hex") });
  }
  return { kind, share: safe, files: checkMedia(snapshot, kind) };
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
