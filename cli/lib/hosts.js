import { execFileSync, spawn } from "node:child_process";
import { closeSync, openSync, readFileSync, readSync, rmSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { isCalendarDate } from "./date.js";
import { run } from "./proc.js";

export const EXPORT_SCHEMA_VERSION = 1;
export const DEFAULT_HOST_TIMEOUT_MS = 300_000;
const MAX_EXPORT_BYTES = 512 << 20;
const FULL_PARSE_CAP_BYTES = 16 << 20;
const MAX_STDERR_BYTES = 64 << 10;
const MAX_ERROR_CHARS = 160;

const IANA_TZ_RE = /^[A-Za-z0-9_+.-]+(\/[A-Za-z0-9_+.-]+){0,2}$/;
const SALT_HEX_RE = /^[0-9a-fA-F]{32}$/;
const SALT_CHECK_RE = /^[0-9a-fA-F]{16}$/;
const SEMVER_RE = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/;

const shellQuote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

const WALL_FMT_CACHE = new Map();
const DATE_FMT_CACHE = new Map();

function wallFormatter(tz) {
  let fmt = WALL_FMT_CACHE.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    WALL_FMT_CACHE.set(tz, fmt);
  }
  return fmt;
}

function dateFormatter(tz) {
  let fmt = DATE_FMT_CACHE.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    DATE_FMT_CACHE.set(tz, fmt);
  }
  return fmt;
}

function zonedWallUtcMs(ts, fmt) {
  const parts = fmt.formatToParts(new Date(ts));
  let y = 0; let m = 1; let d = 1; let h = 0; let min = 0; let s = 0;
  for (const p of parts) {
    if (p.type === "year") y = Number(p.value);
    else if (p.type === "month") m = Number(p.value);
    else if (p.type === "day") d = Number(p.value);
    else if (p.type === "hour") h = Number(p.value) % 24;
    else if (p.type === "minute") min = Number(p.value);
    else if (p.type === "second") s = Number(p.value);
  }
  return Date.UTC(y, m - 1, d, h, min, s);
}

function zonedYmdInt(ts, fmt) {
  const parts = fmt.formatToParts(new Date(ts));
  let y = 0; let m = 1; let d = 1;
  for (const p of parts) {
    if (p.type === "year") y = Number(p.value);
    else if (p.type === "month") m = Number(p.value);
    else if (p.type === "day") d = Number(p.value);
  }
  return y * 10000 + m * 100 + d;
}

/**
 * Earliest UTC epoch ms whose local calendar date in `tz` is on or after `(year, month, day)`.
 * Matches Rust's `first_local_minute` across midnight DST spring-forwards and fall-backs.
 */
function zonedStartOfDayMs(year, month, day, tz) {
  const wFmt = wallFormatter(tz);
  const dFmt = dateFormatter(tz);
  const targetYmd = year * 10000 + month * 100 + day;
  const utcMid = Date.UTC(year, month - 1, day, 0, 0, 0, 0);
  const est = utcMid - (zonedWallUtcMs(utcMid, wFmt) - utcMid);
  if (
    zonedYmdInt(est, dFmt) === targetYmd
    && zonedYmdInt(est - 1000, dFmt) < targetYmd
    && zonedYmdInt(est - 1800_000, dFmt) < targetYmd
    && zonedYmdInt(est - 3600_000, dFmt) < targetYmd
  ) {
    return est;
  }
  const stepMs = 900_000;
  let lo = est - 3 * 3600_000;
  while (zonedYmdInt(lo, dFmt) >= targetYmd) lo -= 3600_000;
  let hi = lo + stepMs;
  while (zonedYmdInt(hi, dFmt) < targetYmd) {
    lo = hi;
    hi += stepMs;
  }
  let loSec = Math.floor(lo / 1000);
  let hiSec = Math.ceil(hi / 1000);
  while (loSec + 1 < hiSec) {
    const mid = Math.floor((loSec + hiSec) / 2);
    if (zonedYmdInt(mid * 1000, dFmt) >= targetYmd) hiSec = mid;
    else loSec = mid;
  }
  return hiSec * 1000;
}

/** Computes exact UTC epoch ms bounds `[fromMs, toMs]` for calendar dates `YYYY-MM-DD` in `tz` (or local timezone). */
export function localPeriodMs(from, to, tz = null) {
  if (!isCalendarDate(from) || !isCalendarDate(to)) {
    throw new Error("localPeriodMs needs real calendar dates in YYYY-MM-DD format");
  }
  const [fy, fm, fd] = from.split("-").map(Number);
  const [ty, tm, td] = to.split("-").map(Number);
  let safeTz = null;
  if (tz) {
    safeTz = validateTimezone(tz);
    if (!safeTz) throw new Error(`invalid or unloadable timezone ${JSON.stringify(tz)}`);
  } else {
    safeTz = detectLocalTimezone();
  }
  if (safeTz) {
    const next = new Date(Date.UTC(ty, tm - 1, td + 1));
    const fromMs = zonedStartOfDayMs(fy, fm, fd, safeTz);
    const toMs = zonedStartOfDayMs(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), safeTz) - 1;
    return { fromMs, toMs };
  }
  const fromMs = new Date(fy, fm - 1, fd, 0, 0, 0, 0).getTime();
  const toMs = new Date(ty, tm - 1, td + 1, 0, 0, 0, 0).getTime() - 1;
  return { fromMs, toMs };
}

/** Computes exact UTC epoch ms bounds via the engine's system zoneinfo (`wrapped bounds`), falling back to JS `localPeriodMs`. */
export function enginePeriodMs(engineBin, from, to, tz = null) {
  if (!isCalendarDate(from) || !isCalendarDate(to)) {
    throw new Error("enginePeriodMs needs real calendar dates in YYYY-MM-DD format");
  }
  if (engineBin) {
    const args = ["bounds", "--from", from, "--to", to];
    if (tz) {
      const safeTz = validateTimezone(tz);
      if (!safeTz) throw new Error(`invalid or unloadable timezone ${JSON.stringify(tz)}`);
      args.push("--tz", safeTz);
    }
    try {
      const out = execFileSync(engineBin, args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 10_000,
      });
      const parsed = JSON.parse(out);
      if (Number.isSafeInteger(parsed?.fromMs) && Number.isSafeInteger(parsed?.toMs)) {
        return { fromMs: parsed.fromMs, toMs: parsed.toMs };
      }
    } catch {
      // Fall back to JS Intl calculation when the binary is a stub or unavailable.
    }
  }
  return localPeriodMs(from, to, tz);
}

/** Strictly validates an IANA timezone name (syntax + Intl availability). */
export function validateTimezone(tz) {
  if (typeof tz !== "string" || !tz || tz.length > 64 || tz.includes("..") || !IANA_TZ_RE.test(tz)) {
    return null;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    return null;
  }
  return tz;
}

/** Detects this machine's local IANA timezone (respecting `TZ` when set to a valid IANA name). */
export function detectLocalTimezone(env = process.env) {
  const fromEnv = env.TZ ? validateTimezone(env.TZ.trim()) : null;
  if (fromEnv) return fromEnv;
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return validateTimezone(resolved);
  } catch {
    return null;
  }
}

export function validateExportSalt(salt) {
  if (typeof salt !== "string" || !SALT_HEX_RE.test(salt)) return null;
  return salt.toLowerCase();
}

/** Strips ANSI/OSC escapes and control characters from untrusted remote text. */
export function sanitizeRemoteText(raw) {
  const stripped = stripVTControlCharacters(String(raw ?? ""))
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, " ")
    .replace(/\r/g, "\n");
  return stripped;
}

/** Sanitizes and length-caps any untrusted host diagnostic to a single safe line. */
export function sanitizeHostReason(raw) {
  const oneLine = sanitizeRemoteText(raw).replace(/\s+/g, " ").trim();
  if (oneLine.length <= MAX_ERROR_CHARS) return oneLine;
  return oneLine.slice(0, MAX_ERROR_CHARS - 3) + "...";
}

function cleanSingleLine(raw) {
  return sanitizeHostReason(raw);
}

/** Builds a shell-portable (`sh -c '...'`) remote command run over SSH on a user-named host. */
export function remoteExportCommand({ version, from, to, fromMs, toMs, tz, salt, remoteCmd }) {
  if (!isCalendarDate(from) || !isCalendarDate(to)) {
    throw new Error("remoteExportCommand requires valid YYYY-MM-DD calendar dates");
  }
  if (!remoteCmd && (typeof version !== "string" || !SEMVER_RE.test(version))) {
    throw new Error(`remoteExportCommand requires a valid semver version, got ${JSON.stringify(version)}`);
  }
  const hasMs = Number.isSafeInteger(fromMs) && Number.isSafeInteger(toMs);
  const safeTz = !hasMs && tz ? validateTimezone(tz) : null;
  const safeSalt = salt ? validateExportSalt(salt) : null;
  const msPart = hasMs ? ` --from-ms ${fromMs} --to-ms ${toMs}` : "";
  const tzPart = safeTz ? ` --tz ${shellQuote(safeTz)}` : "";
  const saltPart = safeSalt ? ` --export-salt ${shellQuote(safeSalt)}` : "";
  const tzEnv = safeTz ? `TZ=${shellQuote(safeTz)} ` : "";
  const args = `--export - --from ${shellQuote(from)} --to ${shellQuote(to)}${msPart}${tzPart}${saltPart}`;
  let inner;
  if (remoteCmd) {
    inner = `PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"; ${tzEnv}${remoteCmd} ${args}`;
  } else {
    const v = shellQuote(version);
    inner = [
      'PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"',
      'command -v node >/dev/null 2>&1 || { echo "wywa-remote:no-node" >&2; exit 127; }',
      `if command -v wywa >/dev/null 2>&1 && [ "$(wywa --version 2>/dev/null)" = ${v} ]; then ${tzEnv}exec wywa ${args}; fi`,
      `${tzEnv}exec npx -y ${shellQuote(`wywa@${version}`)} ${args}`,
    ].join("; ");
  }
  return `sh -c ${shellQuote(inner)}`;
}

function schemaErrorReason(schema) {
  if (typeof schema === "number" && Number.isInteger(schema) && schema >= 0 && schema <= 999_999) {
    return `export schema version ${schema} is not supported (expected ${EXPORT_SCHEMA_VERSION})`;
  }
  return `export schema version is missing or invalid (expected ${EXPORT_SCHEMA_VERSION})`;
}

/** Validates the top-level export envelope before passing it to the engine for full validation. */
export function validateExportEnvelope(text) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    return { ok: false, reason: "did not return valid export JSON" };
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    return { ok: false, reason: "export is not a JSON object" };
  }
  if (doc.schema !== EXPORT_SCHEMA_VERSION) {
    return {
      ok: false,
      reason: schemaErrorReason(doc.schema),
    };
  }
  if (typeof doc.saltCheck !== "string" || !SALT_CHECK_RE.test(doc.saltCheck)) {
    return { ok: false, reason: "export is missing saltCheck (incompatible version)" };
  }
  if (!Array.isArray(doc.sessions) || !Array.isArray(doc.history)) {
    return { ok: false, reason: "export is missing sessions or history arrays" };
  }
  return { ok: true, doc };
}

export function classifyHostFailure({ code, err, timedOut, parseError, timeoutMs }) {
  if (timedOut) return `timed out after ${Math.round(timeoutMs / 1000)} s`;
  if (parseError) return cleanSingleLine(parseError);
  const text = sanitizeRemoteText(err).trim();
  if (/wywa-remote:no-node|node: command not found|npx: command not found/i.test(text)) {
    return "Node.js is not installed on this host";
  }
  if (/unknown option --export/i.test(text)) {
    return "wywa on this host does not support --export (wrong version)";
  }
  if (/export schema version/i.test(text)) {
    const line = text.split("\n").find((l) => /export schema version/i.test(l));
    return line ? cleanSingleLine(line.replace(/^wywa:\s*/i, "")) : "incompatible export schema version";
  }
  if (code === 255) {
    const sshLine = text
      .split("\n")
      .map((l) => l.trim())
      .find((l) => /could not resolve|connection refused|timed out|permission denied|no route to host|host key verification|unreachable|operation timed out/i.test(l));
    if (sshLine) {
      const detail = cleanSingleLine(sshLine.replace(/^ssh:\s*/i, "").replace(/^connect to host [^:]+:\s*/i, ""));
      return `unreachable (${detail})`;
    }
    return "unreachable over SSH";
  }
  const tail = text.split("\n").map((l) => l.trim()).filter(Boolean).at(-1);
  return tail ? cleanSingleLine(tail.replace(/^wywa:\s*/i, "")) : `export failed (exit ${code})`;
}

function formatLimit(bytes) {
  return bytes >= (1 << 20)
    ? `${Math.round(bytes / (1 << 20))} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Validates a streamed export file without holding huge multi-hundred-MB exports in JS string memory. */
export function validateExportFile(file, maxBytes = MAX_EXPORT_BYTES) {
  let size;
  try {
    size = statSync(file).size;
  } catch {
    return { ok: false, reason: "did not produce an export file" };
  }
  if (size === 0) return { ok: false, reason: "did not return valid export JSON" };
  if (size > maxBytes) {
    return { ok: false, reason: `export exceeded ${formatLimit(maxBytes)} limit` };
  }
  if (size <= FULL_PARSE_CAP_BYTES) {
    return validateExportEnvelope(readFileSync(file, "utf8"));
  }
  const fd = openSync(file, "r");
  try {
    const headBuf = Buffer.alloc(Math.min(4096, size));
    readSync(fd, headBuf, 0, headBuf.length, 0);
    const tailLen = Math.min(256, size);
    const tailBuf = Buffer.alloc(tailLen);
    readSync(fd, tailBuf, 0, tailLen, size - tailLen);
    const head = headBuf.toString("utf8").trimStart();
    const tail = tailBuf.toString("utf8").trimEnd();
    if (!head.startsWith("{") || !tail.endsWith("}")) {
      return { ok: false, reason: "did not return valid export JSON" };
    }
    const schemaMatch = head.match(/"schema"\s*:\s*(\d+)/);
    const schema = schemaMatch ? Number(schemaMatch[1]) : null;
    if (schema !== EXPORT_SCHEMA_VERSION) {
      return {
        ok: false,
        reason: schemaErrorReason(schema),
      };
    }
    return { ok: true, doc: null };
  } finally {
    closeSync(fd);
  }
}

function killProcessGroup(child) {
  if (!child?.pid) return;
  try {
    if (process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
    else child.kill("SIGKILL");
  } catch {
    try { child.kill("SIGKILL"); } catch {}
  }
}

/**
 * Runs `wywa --export -` on one explicitly named SSH destination, streaming chunks directly
 * to `outFile` while enforcing `maxBytes` during transfer so oversized streams are killed immediately.
 */
export async function fetchHostExport({
  host,
  version,
  from,
  to,
  fromMs,
  toMs,
  tz,
  salt,
  outFile,
  engineBin = null,
  env = process.env,
  timeoutMs,
  maxBytes = MAX_EXPORT_BYTES,
}) {
  const sshBin = env.WYWO_SSH_CMD || "ssh";
  const effectiveTimeout = timeoutMs ?? (Number(env.WYWO_HOST_TIMEOUT_MS) || DEFAULT_HOST_TIMEOUT_MS);
  const cmd = remoteExportCommand({ version, from, to, fromMs, toMs, tz, salt, remoteCmd: env.WYWO_REMOTE_CMD });
  const args = ["-C", "-n", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "--", host, cmd];
  const fd = openSync(outFile, "wx", 0o600);
  let fdClosed = false;
  const closeFd = () => {
    if (!fdClosed) {
      fdClosed = true;
      try { closeSync(fd); } catch {}
    }
  };

  let received = 0;
  let oversize = false;
  let timedOut = false;
  let writeError = null;
  let errBytes = 0;
  const errChunks = [];

  const outcome = await new Promise((resolve) => {
    let settled = false;
    const finish = (code, err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      closeFd();
      resolve({ code, err });
    };

    const child = spawn(sshBin, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env,
      detached: process.platform !== "win32",
      windowsHide: true,
    });

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessGroup(child);
    }, effectiveTimeout);

    child.stdout.on("data", (chunk) => {
      if (oversize || timedOut || writeError) return;
      received += chunk.length;
      if (received > maxBytes) {
        oversize = true;
        closeFd();
        killProcessGroup(child);
        return;
      }
      try {
        writeSync(fd, chunk);
      } catch (e) {
        writeError = e.message;
        closeFd();
        killProcessGroup(child);
      }
    });

    child.stderr.on("data", (chunk) => {
      if (errBytes >= MAX_STDERR_BYTES) return;
      const take = chunk.subarray(0, MAX_STDERR_BYTES - errBytes);
      errChunks.push(take);
      errBytes += take.length;
    });

    child.on("error", (e) => finish(-1, e.message));
    child.on("close", (code) => {
      finish(code ?? -1, Buffer.concat(errChunks).toString("utf8"));
    });
  });

  if (oversize) {
    try { rmSync(outFile, { force: true }); } catch {}
    return {
      host,
      ok: false,
      reason: sanitizeHostReason(`export exceeded ${formatLimit(maxBytes)} limit`),
    };
  }
  if (writeError) {
    try { rmSync(outFile, { force: true }); } catch {}
    return {
      host,
      ok: false,
      reason: sanitizeHostReason(`failed to write export (${writeError})`),
    };
  }
  if (outcome.code !== 0 || timedOut) {
    try { rmSync(outFile, { force: true }); } catch {}
    return {
      host,
      ok: false,
      reason: sanitizeHostReason(classifyHostFailure({ code: outcome.code, err: outcome.err, timedOut, timeoutMs: effectiveTimeout })),
    };
  }
  const checked = validateExportFile(outFile, maxBytes);
  if (!checked.ok) {
    try { rmSync(outFile, { force: true }); } catch {}
    return { host, ok: false, reason: sanitizeHostReason(checked.reason) };
  }
  if (engineBin) {
    const valArgs = ["validate-export", outFile];
    if (salt) valArgs.push("--salt", salt);
    const vr = await run(engineBin, valArgs, { stdout: "ignore" });
    if (vr.code !== 0) {
      try { rmSync(outFile, { force: true }); } catch {}
      const rawLine = (vr.err || "").trim().split("\n").map((l) => l.trim()).filter(Boolean)[0] || `incompatible export (exit ${vr.code})`;
      const prefix = `${outFile}:`;
      const trimmed = rawLine.startsWith(prefix) ? rawLine.slice(prefix.length).trim() : rawLine;
      return { host, ok: false, reason: sanitizeHostReason(trimmed) };
    }
  }
  return {
    host,
    ok: true,
    file: outFile,
  };
}

/** Fetches session exports in parallel from the explicitly named hosts and writes them to private temp files. */
export async function fetchAllHosts({ hosts, version, from, to, fromMs, toMs, tz, salt, tempDir, engineBin = null, env = process.env, timeoutMs, maxBytes }) {
  const unique = [...new Set(hosts)];
  const results = await Promise.all(
    unique.map((host, i) => fetchHostExport({
      host,
      version,
      from,
      to,
      fromMs,
      toMs,
      tz,
      salt,
      outFile: join(tempDir, `host-${i + 1}.json`),
      engineBin,
      env,
      timeoutMs,
      maxBytes,
    })),
  );
  const importFiles = [];
  const failed = [];
  for (const res of results) {
    if (res.ok) importFiles.push(res.file);
    else failed.push(res);
  }
  return { results, importFiles, failed };
}
