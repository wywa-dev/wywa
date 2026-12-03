import { FILE_SLOTS } from "../shared/safe-json.mjs";

/** Everything a live link holds except its token hash: the numbers, the file list, the dates. */
export function publicRecord(meta) {
  return {
    share: meta.share,
    files: Object.fromEntries(Object.keys(FILE_SLOTS).filter((s) => meta.files[s]).map((s) => [s, meta.files[s]])),
    createdAt: new Date(meta.createdAt).toISOString(),
    expiresAt: new Date(meta.expiresAt).toISOString(),
  };
}
