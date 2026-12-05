/**
 * The memory guard of scripts/unit-tests.ts, apart from its processes so it can be tested on readings stubbed in.
 *
 * Bun gives a finished subprocess's peak resident memory as `resourceUsage().maxRSS`, in bytes on every platform: it
 * converts Linux's getrusage kilobytes itself (https://bun.sh/reference/bun/Subprocess/resourceUsage; measured on Linux
 * against /proc VmHWM, and on macOS against /usr/bin/time -l). So the reading is taken as bytes, never scaled again.
 */
export const peakGb = (maxRSS: unknown): number => (typeof maxRSS === "number" && Number.isFinite(maxRSS) && maxRSS > 0 ? maxRSS / 1e9 : 0);

/** Why each process fails the guard: no reading at all, or a peak over the limit. Empty when every process is within it. */
export function overLimit(rows: { files: string; gb: number }[], limitGb: number): string[] {
  return rows.flatMap((r) => (r.gb === 0 ? [`${r.files} reported no peak memory`] : r.gb > limitGb ? [`${r.files} peaked at ${r.gb.toFixed(2)} GB, over ${limitGb} GB`] : []));
}
