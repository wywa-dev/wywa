import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmSync, statSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, sep } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { stripVTControlCharacters } from "node:util";
import { isCalendarDate } from "./date.js";
import { isInterrupted, run, trackChild } from "./proc.js";

export const EXPORT_SCHEMA_VERSION = 1;
export const DEFAULT_HOST_TIMEOUT_MS = 300_000;
const MAX_EXPORT_BYTES = 512 << 20;
const MAX_STDERR_BYTES = 64 << 10;
const MAX_ERROR_CHARS = 160;
const MAX_HINT_CHARS = 260;
const DEFAULT_SSH_CONFIG_BUDGET_MS = 2000;
const DEFAULT_SSH_CONFIG_CONCURRENCY = 6;
const MAX_SSH_CONFIG_FILES = 64;
const MAX_SSH_CONFIG_ALIASES = 64;
const MAX_SSH_INCLUDE_DEPTH = 5;

const BASE_SSH_OPTS = [
  "-C",
  "-o", "ClearAllForwardings=yes",
  "-o", "RemoteCommand=none",
  "-o", "RequestTTY=no",
  "-o", "ForwardX11=no",
  "-o", "ConnectTimeout=15",
];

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

/** Sanitizes and caps a host fix hint to a single safe line without truncating normal hints. */
export function sanitizeHostHint(raw) {
  const oneLine = sanitizeRemoteText(raw).replace(/\s+/g, " ").trim();
  if (oneLine.length <= MAX_HINT_CHARS) return oneLine;
  return oneLine.slice(0, MAX_HINT_CHARS - 3) + "...";
}

function cleanSingleLine(raw) {
  return sanitizeHostReason(raw);
}

/**
 * Streaming sanitizer for interactive SSH stderr: strips ANSI/OSC/DCS/CSI escape sequences
 * (including sequences split across chunks) and non-printable control characters while keeping
 * printable text, tabs, and newlines.
 */
export function createInteractiveStderrSanitizer() {
  const decoder = new StringDecoder("utf8");
  let pendingEsc = "";
  const MAX_PENDING_ESC = 512;

  const stripControls = (text) => stripVTControlCharacters(text)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b[PX^_][\s\S]*?\x1b\\/g, "")
    .replace(/\x1b[@-Z\\-_]|\x1b/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");

  const process = (text, final = false) => {
    const combined = pendingEsc + text;
    pendingEsc = "";
    if (!final) {
      const escIdx = combined.lastIndexOf("\x1b");
      if (escIdx >= 0) {
        const tail = combined.slice(escIdx);
        const complete =
          /^\x1b\[[0-?]*[ -/]*[@-~]/.test(tail)
          || /^\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/.test(tail)
          || /^\x1b[PX^_][\s\S]*?\x1b\\/.test(tail)
          || (/^\x1b[^[\]PX^_]/.test(tail) && tail.length >= 2);
        if (!complete && tail.length < MAX_PENDING_ESC) {
          pendingEsc = tail;
          return stripControls(combined.slice(0, escIdx));
        }
      }
    }
    return stripControls(combined);
  };

  return {
    push(chunk) {
      return process(decoder.write(chunk), false);
    },
    flush() {
      return process(decoder.end(), true);
    },
  };
}

/** Builds SSH arguments for remote export without inheriting user port forwards, TTY requests, RemoteCommand or remote stdin. */
export function buildSshExportArgs({ host, cmd, batch = true }) {
  return [
    ...BASE_SSH_OPTS,
    "-n",
    "-o",
    batch ? "BatchMode=yes" : "BatchMode=no",
    "--",
    host,
    cmd,
  ];
}

// Avoid `!` anywhere in the remote command because csh/tcsh expand `!` even inside single quotes.
// `ok` accepts only paths the remote user owns that neither the group nor others can write (mode & 0o022, written 18).
const CACHE_FINDER_JS = [
  'const fs=require("node:fs"),p=require("node:path"),[c,v]=process.argv.slice(1),h=process.env.HOME;',
  'if(h){',
  'const u=process.getuid&&process.getuid(),rh=fs.realpathSync(h);',
  'if(rh===p.sep)process.exit(1);',
  'const hp=rh.endsWith(p.sep)?rh:rh+p.sep;',
  'const inH=x=>x.startsWith(hp);',
  'const ok=x=>{const s=fs.statSync(x);return u===undefined||(s.uid===u&&(s.mode&18)===0)};',
  'const rc=fs.realpathSync(c);',
  'if(inH(rc)&&ok(rc)){',
  'const plat=process.platform+"-"+process.arch,exe=process.platform==="win32"?"wrapped.exe":"wrapped";',
  'for(const d of fs.readdirSync(rc)){',
  'try{',
  'const rhd=fs.realpathSync(p.join(rc,d)),rm=fs.realpathSync(p.join(rhd,"node_modules")),lk=fs.realpathSync(p.join(rm,".package-lock.json")),w=fs.realpathSync(p.join(rm,"wywa"));',
  'if(inH(rhd)&&ok(rhd)&&inH(rm)&&ok(rm)&&inH(lk)&&ok(lk)&&fs.statSync(lk).isFile()&&inH(w)&&ok(w)){',
  'const pj=fs.realpathSync(p.join(w,"package.json"));',
  'if(inH(pj)&&ok(pj)){',
  'const meta=JSON.parse(fs.readFileSync(pj,"utf8"));',
  'if(meta.name==="wywa"&&meta.version===v){',
  'const e=fs.realpathSync(p.join(w,"bin","wywo.js"));',
  'if(e.startsWith(w+p.sep)&&ok(e)&&fs.statSync(e).isFile()){',
  'try{const pp=fs.realpathSync(p.join(rm,"wywa-"+plat)),ppj=fs.realpathSync(p.join(pp,"package.json")),rb=fs.realpathSync(p.join(pp,"bin",exe));if(inH(pp)&&ok(pp)&&inH(ppj)&&ok(ppj)&&inH(rb)&&ok(rb)){const pm=JSON.parse(fs.readFileSync(ppj,"utf8"));if(pm.name==="wywa-"+plat&&pm.version===v){fs.accessSync(rb,fs.constants.X_OK);process.stdout.write(e);process.exit(0)}}}catch{}',
  'try{const rb=fs.realpathSync(p.join(w,"vendor",plat,exe));if(rb.startsWith(w+p.sep)&&ok(rb)){fs.accessSync(rb,fs.constants.X_OK);process.stdout.write(e);process.exit(0)}}catch{}',
  '}',
  '}',
  '}',
  '}',
  '}catch{}',
  '}',
  '}',
  '}',
  'process.exit(1);',
].join("");

/** The hidden test-only remote package spec, trimmed, or null when unset or empty; throws on a value the remote command cannot carry. */
export function validateHostPackage(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // `'` and `\` would need escapes inside the single-quoted remote command, which fish reads differently from sh.
  if (trimmed.length > 512 || /[\x00-\x1f\x7f!'\\]/.test(trimmed)) {
    throw new Error("WYWO_HOST_PACKAGE must be a single-line package spec or path without control characters, !, ' or \\");
  }
  return trimmed;
}

/** Builds a shell-portable (`sh -c '...'`) remote command run over SSH on a user-named host. */
export function remoteExportCommand({ version, from, to, fromMs, toMs, tz, salt, remoteCmd, hostPackage, exactWindow = null }) {
  if (!isCalendarDate(from) || !isCalendarDate(to)) {
    throw new Error("remoteExportCommand requires valid YYYY-MM-DD calendar dates");
  }
  const safeHostPkg = hostPackage ? validateHostPackage(hostPackage) : null;
  if (!remoteCmd && !safeHostPkg && (typeof version !== "string" || !SEMVER_RE.test(version))) {
    throw new Error(`remoteExportCommand requires a valid semver version, got ${JSON.stringify(version)}`);
  }
  const hasMs = Number.isSafeInteger(fromMs) && Number.isSafeInteger(toMs);
  const useExactWindow = exactWindow ?? hasMs;
  const safeTz = !hasMs && tz ? validateTimezone(tz) : null;
  const safeSalt = salt ? validateExportSalt(salt) : null;
  const msPart = hasMs ? ` --from-ms ${fromMs} --to-ms ${toMs}` : "";
  const tzPart = safeTz ? ` --tz ${shellQuote(safeTz)}` : "";
  const saltPart = safeSalt ? ` --export-salt ${shellQuote(safeSalt)}` : "";
  const exactPart = useExactWindow ? " --exact-window" : "";
  const tzEnv = safeTz ? `TZ=${shellQuote(safeTz)} ` : "";
  const args = `--export - --from ${shellQuote(from)} --to ${shellQuote(to)}${msPart}${tzPart}${saltPart}${exactPart}`;
  let inner;
  if (remoteCmd) {
    inner = `PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"; ${tzEnv}${remoteCmd} ${args}`;
  } else if (safeHostPkg) {
    const pkgExpr = safeHostPkg.startsWith("~/")
      ? `"$HOME/"${shellQuote(safeHostPkg.slice(2))}`
      : shellQuote(safeHostPkg);
    inner = [
      'PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"',
      'command -v node >/dev/null 2>&1 || { echo "wywa-remote:no-node" >&2; exit 127; }',
      `${tzEnv}exec npx -y -p ${pkgExpr} wywa ${args}`,
    ].join("; ");
  } else {
    const v = shellQuote(version);
    inner = [
      'PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"',
      'command -v node >/dev/null 2>&1 || { echo "wywa-remote:no-node" >&2; exit 127; }',
      `if command -v wywa >/dev/null 2>&1 && [ "$(wywa --version 2>/dev/null)" = ${v} ]; then ${tzEnv}exec wywa ${args}; fi`,
      'c="${npm_config_cache:-$HOME/.npm}/_npx"',
      `if [ -d "$c" ]; then w=$(node -e ${shellQuote(CACHE_FINDER_JS)} "$c" ${v} 2>/dev/null) || w=""; if [ -n "$w" ]; then ${tzEnv}exec node "$w" ${args}; fi; fi`,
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

function hostWithoutUser(host) {
  const clean = sanitizeHostReason(host || "host");
  if (!clean) return "host";
  if (/^ssh:\/\//i.test(clean)) {
    const rest = clean.slice(6);
    const at = rest.indexOf("@");
    return at >= 0 ? rest.slice(at + 1) : rest;
  }
  const at = clean.indexOf("@");
  return at >= 0 ? clean.slice(at + 1) : clean;
}

function normalizeSshHost(raw) {
  if (typeof raw !== "string") return "";
  return sanitizeRemoteText(raw).trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
}

/** Classifies a host export failure into a structured kind, plain reason, optional raw reason, retryability and next-step hint. */
export function diagnoseHostFailure({ code, err, timedOut, parseError, timeoutMs, host = "host", sshUser = null }) {
  const cleanHost = sanitizeHostReason(host || "host").slice(0, 80) || "host";
  if (timedOut) {
    const secs = Math.round(timeoutMs / 1000);
    return {
      kind: "timeout",
      retryable: false,
      reason: `no answer in ${secs} s`,
      rawReason: `timed out after ${secs} s`,
      hint: sanitizeHostHint(`Check it's awake: ssh ${cleanHost}`),
    };
  }
  if (parseError) {
    return { kind: "parse", retryable: false, reason: cleanSingleLine(parseError), rawReason: null, hint: null };
  }
  const text = sanitizeRemoteText(err).trim();
  if (
    /wywa-remote:no-node|(?:node|npx):\s*(?:command\s+)?not found/i.test(text)
    || (code === 127 && (!text || /\b(?:node|npx)\b|not found/i.test(text)))
  ) {
    return {
      kind: "no-node",
      retryable: false,
      reason: "Node.js 18+ isn't installed there",
      rawReason: text ? cleanSingleLine(text) : null,
      hint: "Install Node.js 18+ on that machine.",
    };
  }
  if (/(?:unknown option (?::\s*)?--export\b|--export isn't an option)/i.test(text)) {
    return {
      kind: "no-export",
      retryable: false,
      reason: "it runs an older wywa",
      rawReason: "wywa on this host does not support --export",
      hint: null,
    };
  }
  if (/(?:unknown option (?::\s*)?--exact-window\b|--exact-window isn't an option)/i.test(text)) {
    return {
      kind: "no-export",
      retryable: false,
      reason: "it runs an older wywa",
      rawReason: "wywa on this host does not support --exact-window",
      hint: null,
    };
  }
  if (/export schema version/i.test(text)) {
    const line = text.split("\n").find((l) => /export schema version/i.test(l));
    return {
      kind: "schema",
      retryable: false,
      reason: "it runs a different wywa version",
      rawReason: line ? cleanSingleLine(line.replace(/^wywa:\s*/i, "")) : "incompatible export schema version",
      hint: null,
    };
  }
  if (/remote host identification has changed|host key for .+ has changed|offending [a-z0-9_-]+ key in/i.test(text)) {
    return {
      kind: "host-key-changed",
      retryable: false,
      reason: "this machine's SSH key changed",
      rawReason: "remote host identification has changed",
      hint: "Check the machine before trusting it or updating ~/.ssh/known_hosts.",
    };
  }
  if (code === 255) {
    const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
    if (/bad configuration option/i.test(text)) {
      const optLine = lines.find((l) => /bad configuration option/i.test(l)) || "Bad configuration option";
      const detail = cleanSingleLine(optLine.replace(/^command-line line \d+:\s*/i, ""));
      return {
        kind: "ssh-config",
        retryable: false,
        reason: "local SSH rejected an option",
        rawReason: detail,
        hint: /remotecommand/i.test(text)
          ? "Your local ssh client may be older than OpenSSH 7.6 (required for RemoteCommand=none)."
          : "Check your local ssh client version and ~/.ssh/config options.",
      };
    }
    if (/host key verification failed/i.test(text)) {
      return {
        kind: "host-key-unknown",
        retryable: true,
        reason: "SSH hasn't met this machine yet",
        rawReason: "host key verification failed",
        hint: sanitizeHostHint(`Run ssh ${cleanHost} once and accept it.`),
      };
    }
    if (/permission denied|authentication failed/i.test(text)) {
      const authLine = lines.find((l) => /permission denied|authentication failed/i.test(l)) || "Permission denied";
      const core = authLine.match(/(permission denied.*|authentication failed.*)/i)?.[1] ?? authLine;
      const detail = cleanSingleLine(core.replace(/^ssh:\s*/i, ""));
      const bare = hostWithoutUser(cleanHost);
      const userDest = /^ssh:\/\//i.test(cleanHost) ? `ssh://you@${bare}` : `you@${bare}`;
      const cleanUser = sshUser ? sanitizeHostReason(sshUser).slice(0, 64) : "";
      const userPrefix = cleanUser ? `SSH tried user ${cleanUser}. ` : "";
      return {
        kind: "auth-denied",
        retryable: true,
        reason: "SSH didn't accept your key",
        rawReason: detail,
        hint: sanitizeHostHint(
          `${userPrefix}Try ssh ${cleanHost} once. If it asks for a passphrase, run ssh-add first, or use npx wywa --host ${userDest}.`,
        ),
      };
    }
    if (/could not resolve hostname|nodename nor servname provided|name or service not known|temporary failure in name resolution|no address associated with hostname/i.test(text)) {
      const resLine = lines.find((l) => /could not resolve|nodename nor servname|name or service not known|temporary failure in name resolution|no address associated/i.test(l)) || lines[0] || "Could not resolve hostname";
      const detail = cleanSingleLine(resLine.replace(/^ssh:\s*/i, "").replace(/^connect to host [^:]+:\s*/i, ""));
      return {
        kind: "unresolved",
        retryable: false,
        reason: "no machine answers to that name",
        rawReason: detail,
        hint: sanitizeHostHint(`Check it with ssh ${cleanHost}, or list your Tailscale machines: npx wywa --list-hosts`),
      };
    }
    const sshLine = lines.find((l) => /could not resolve|connection refused|timed out|permission denied|no route to host|host key verification|unreachable|operation timed out/i.test(l));
    if (sshLine) {
      const detail = cleanSingleLine(sshLine.replace(/^ssh:\s*/i, "").replace(/^connect to host [^:]+:\s*/i, ""));
      return { kind: "unreachable", retryable: false, reason: "could not reach this machine over SSH", rawReason: detail, hint: null };
    }
    return { kind: "unreachable", retryable: false, reason: "could not reach this machine over SSH", rawReason: null, hint: null };
  }
  const tailLines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const meaningful = tailLines.filter((l) => !/^(?:Run )?npx wywa --help\b/i.test(l));
  const tail = (meaningful.length ? meaningful : tailLines).at(-1);
  return {
    kind: "remote",
    retryable: false,
    reason: tail ? cleanSingleLine(tail.replace(/^wywa:\s*/i, "")) : `export failed (exit ${code})`,
    rawReason: null,
    hint: null,
  };
}

export function classifyHostFailure(opts) {
  return diagnoseHostFailure(opts).reason;
}

function formatLimit(bytes) {
  return bytes >= (1 << 20)
    ? `${Math.round(bytes / (1 << 20))} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Fast O(1) framing check on a streamed export file; full validation runs once inside `wrapped scan`. */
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

function killSingleChild(child) {
  if (!child?.pid) return;
  try { child.kill("SIGKILL"); } catch {}
}

function wildcardToRegExp(segment) {
  const escaped = segment.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`);
}

function expandIncludeGlob(pattern, home, sshDir) {
  if (!pattern) return [];
  let p = pattern;
  if (p === "~" || p.startsWith("~/") || p.startsWith("~\\")) {
    p = join(home, p.slice(2));
  } else if (!isAbsolute(p)) {
    p = join(sshDir, p);
  }
  if (!/[*?]/.test(p)) return existsSync(p) ? [p] : [];

  const parts = p.split(/[\\/]/);
  let roots;
  let startIdx;
  if (p.startsWith("/") || p.startsWith("\\")) {
    roots = [sep];
    startIdx = 1;
  } else if (/^[A-Za-z]:/.test(parts[0])) {
    roots = [parts[0] + sep];
    startIdx = 1;
  } else {
    roots = ["."];
    startIdx = 0;
  }

  let current = roots;
  for (let i = startIdx; i < parts.length; i++) {
    const seg = parts[i];
    if (!seg) continue;
    const next = [];
    if (/[*?]/.test(seg)) {
      const re = wildcardToRegExp(seg);
      for (const dir of current) {
        let entries;
        try {
          entries = readdirSync(dir);
        } catch {
          continue;
        }
        entries.sort();
        for (const name of entries) {
          if (re.test(name)) next.push(join(dir, name));
        }
      }
    } else {
      for (const dir of current) {
        const candidate = join(dir, seg);
        if (existsSync(candidate)) next.push(candidate);
      }
    }
    current = next;
    if (!current.length) break;
  }
  return current;
}

const SSH_ALIAS_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;

function explicitSshUser(host) {
  if (typeof host !== "string") return null;
  const rest = host.startsWith("ssh://") ? host.slice(6) : host;
  const at = rest.indexOf("@");
  if (at <= 0) return null;
  const user = sanitizeRemoteText(rest.slice(0, at)).replace(/\s+/g, "").slice(0, 64);
  return user || null;
}

/** Reads non-wildcard `Host` aliases from `~/.ssh/config` and any `Include`d files (read-only). */
export function readSshConfigAliases(home, { maxFiles = MAX_SSH_CONFIG_FILES, maxAliases = MAX_SSH_CONFIG_ALIASES } = {}) {
  const effectiveHome = home || homedir();
  const sshDir = join(effectiveHome, ".ssh");
  const visited = new Set();
  const aliases = [];
  const seen = new Set();

  function visit(file, depth) {
    if (depth > MAX_SSH_INCLUDE_DEPTH || visited.size >= maxFiles || aliases.length >= maxAliases) return;
    let real;
    try {
      real = realpathSync(file);
      if (!statSync(real).isFile()) return;
    } catch {
      return;
    }
    if (visited.has(real)) return;
    visited.add(real);
    let text;
    try {
      text = readFileSync(real, "utf8");
    } catch {
      return;
    }
    for (const raw of text.split(/\r?\n/)) {
      if (aliases.length >= maxAliases) return;
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const m = /^([A-Za-z0-9]+)(?:\s*=\s*|\s+)(.+)$/.exec(line);
      if (!m) continue;
      const kw = m[1].toLowerCase();
      const rest = m[2].trim();
      const tokens = [];
      for (const tm of rest.matchAll(/"([^"]*)"|(\S+)/g)) {
        const tok = tm[1] ?? tm[2];
        if (tok) tokens.push(tok);
      }
      if (kw === "include") {
        for (const tok of tokens) {
          if (tok.startsWith("#")) break;
          for (const target of expandIncludeGlob(tok, effectiveHome, sshDir)) {
            visit(target, depth + 1);
            if (visited.size >= maxFiles || aliases.length >= maxAliases) return;
          }
        }
      } else if (kw === "host") {
        for (const tok of tokens) {
          if (tok.startsWith("#")) break;
          if (aliases.length >= maxAliases) return;
          if (!tok || tok.startsWith("!") || tok.startsWith("-") || !SSH_ALIAS_RE.test(tok)) continue;
          if (!seen.has(tok)) {
            seen.add(tok);
            aliases.push(tok);
          }
        }
      }
    }
  }

  visit(join(sshDir, "config"), 0);
  return aliases;
}

/** Runs `ssh -G -- <target>` to resolve effective `user` and `hostname` from local SSH config without connecting. */
export function querySshConfig(target, { env = process.env, timeoutMs = 1500, signal = null } = {}) {
  if (!target || signal?.aborted) return Promise.resolve(null);
  const sshBin = env.WYWO_SSH_CMD || "ssh";
  return new Promise((resolve) => {
    let settled = false;
    let outBytes = 0;
    const chunks = [];
    let child;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(val);
    };
    const onAbort = () => {
      killProcessGroup(child);
      finish(null);
    };
    try {
      child = spawn(sshBin, ["-G", "--", target], {
        stdio: ["ignore", "pipe", "ignore"],
        env,
        detached: process.platform !== "win32",
        windowsHide: true,
      });
    } catch {
      return resolve(null);
    }
    const timer = setTimeout(onAbort, Math.max(50, timeoutMs));
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk) => {
      if (outBytes >= MAX_STDERR_BYTES) return;
      const take = chunk.subarray(0, MAX_STDERR_BYTES - outBytes);
      chunks.push(take);
      outBytes += take.length;
    });
    child.on("error", () => finish(null));
    child.on("close", (code) => {
      if (code !== 0) return finish(null);
      const text = Buffer.concat(chunks).toString("utf8");
      const userMatch = /^user\s+(\S+)$/mi.exec(text);
      const hostMatch = /^hostname\s+(\S+)$/mi.exec(text);
      const rawUser = userMatch ? sanitizeRemoteText(userMatch[1]).replace(/\s+/g, "").slice(0, 64) : "";
      const hostname = hostMatch ? normalizeSshHost(hostMatch[1]) : "";
      finish({ user: rawUser || null, hostname: hostname || null });
    });
  });
}

/**
 * Matches Tailscale peers against non-wildcard `~/.ssh/config` aliases via bounded parallel `ssh -G`.
 * Returns a Map from peer index to matched alias. Falls back cleanly on timeout or missing config.
 */
export async function matchSshAliasesToPeers(
  peers,
  { home, env = process.env, budgetMs = DEFAULT_SSH_CONFIG_BUDGET_MS, concurrency = DEFAULT_SSH_CONFIG_CONCURRENCY } = {},
) {
  const matches = new Map();
  if (!Array.isArray(peers) || !peers.length) return matches;
  const effectiveHome = home || env.HOME || env.USERPROFILE || homedir();
  const aliases = readSshConfigAliases(effectiveHome);
  if (!aliases.length) return matches;

  const deadline = Date.now() + Math.max(50, budgetMs);
  const ac = new AbortController();
  const budgetTimer = setTimeout(() => ac.abort(), Math.max(50, budgetMs));
  const resolved = new Array(aliases.length).fill(null);
  let cursor = 0;

  try {
    const workerCount = Math.min(Math.max(1, concurrency), aliases.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (!ac.signal.aborted && cursor < aliases.length) {
          const idx = cursor++;
          const remaining = deadline - Date.now();
          if (remaining <= 20) break;
          const cfg = await querySshConfig(aliases[idx], {
            env,
            timeoutMs: Math.min(1000, remaining),
            signal: ac.signal,
          });
          if (cfg?.hostname) resolved[idx] = { alias: aliases[idx], hostname: cfg.hostname, user: cfg.user };
        }
      }),
    );
  } finally {
    clearTimeout(budgetTimer);
  }

  const byHost = new Map();
  for (const entry of resolved) {
    if (!entry) continue;
    if (!byHost.has(entry.hostname)) byHost.set(entry.hostname, entry.alias);
  }

  for (let i = 0; i < peers.length; i++) {
    const peer = peers[i];
    if (!peer) continue;
    const dns = normalizeSshHost(peer.dnsName || "");
    const ips = Array.isArray(peer.ips) ? peer.ips.map(normalizeSshHost).filter(Boolean) : [];
    const shorts = [...new Set([
      normalizeSshHost(peer.hostName || ""),
      dns ? dns.split(".")[0] : "",
    ].filter(Boolean))];

    let matched = dns ? byHost.get(dns) : null;
    if (!matched) {
      for (const ip of ips) {
        matched = byHost.get(ip);
        if (matched) break;
      }
    }
    if (!matched) {
      for (const short of shorts) {
        matched = byHost.get(short);
        if (matched) break;
      }
    }
    if (matched) matches.set(i, matched);
  }
  return matches;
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
  interactiveRetry = false,
  skipHintLookup = false,
  stderrStream = process.stderr,
  signal = null,
}) {
  if (isInterrupted()) {
    return {
      host,
      ok: false,
      interrupted: true,
      kind: "interrupted",
      retryable: false,
      reason: "interrupted",
      hint: null,
    };
  }
  if (signal?.aborted) {
    return {
      host,
      ok: false,
      aborted: true,
      kind: "aborted",
      retryable: false,
      reason: "aborted",
      hint: null,
    };
  }
  const sshBin = env.WYWO_SSH_CMD || "ssh";
  const effectiveTimeout = timeoutMs ?? (Number(env.WYWO_HOST_TIMEOUT_MS) || DEFAULT_HOST_TIMEOUT_MS);
  const cmd = remoteExportCommand({
    version,
    from,
    to,
    fromMs,
    toMs,
    tz,
    salt,
    remoteCmd: env.WYWO_REMOTE_CMD,
    hostPackage: env.WYWO_HOST_PACKAGE,
  });
  const startedAt = Date.now();
  const batch = !interactiveRetry;
  const args = buildSshExportArgs({ host, cmd, batch });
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
    let untrack = () => {};
    let onAbort = null;
    const finish = (code, sig, err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (onAbort) signal?.removeEventListener("abort", onAbort);
      untrack();
      closeFd();
      resolve({ code, signal: sig, err });
    };

    const child = spawn(sshBin, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env,
      detached: batch && process.platform !== "win32",
      windowsHide: batch,
    });

    const stopChild = () => (batch ? killProcessGroup(child) : killSingleChild(child));
    untrack = batch
      ? trackChild(child, { group: { stop: stopChild, force: stopChild } })
      : trackChild(child, { onTerminal: true });

    const abortSignal = signal;
    if (abortSignal) {
      onAbort = () => stopChild();
      if (abortSignal.aborted) stopChild();
      else abortSignal.addEventListener("abort", onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      timedOut = true;
      stopChild();
    }, effectiveTimeout);

    const stderrSanitizer = interactiveRetry && stderrStream ? createInteractiveStderrSanitizer() : null;

    child.stdout.on("data", (chunk) => {
      if (oversize || timedOut || writeError) return;
      received += chunk.length;
      if (received > maxBytes) {
        oversize = true;
        closeFd();
        stopChild();
        return;
      }
      try {
        writeSync(fd, chunk);
      } catch (e) {
        writeError = e.message;
        closeFd();
        stopChild();
      }
    });

    child.stderr.on("data", (chunk) => {
      if (stderrSanitizer) {
        const safe = stderrSanitizer.push(chunk);
        if (safe) {
          try { stderrStream.write(safe); } catch {}
        }
      }
      if (errBytes >= MAX_STDERR_BYTES) return;
      const take = chunk.subarray(0, MAX_STDERR_BYTES - errBytes);
      errChunks.push(take);
      errBytes += take.length;
    });

    child.on("error", (e) => finish(-1, null, e.message));
    child.on("close", (code, signal) => {
      if (stderrSanitizer) {
        const tail = stderrSanitizer.flush();
        if (tail) {
          try { stderrStream.write(tail); } catch {}
        }
      }
      finish(code ?? -1, signal ?? null, Buffer.concat(errChunks).toString("utf8"));
    });
  });

  if (outcome.signal === "SIGINT" || outcome.code === 130 || isInterrupted()) {
    try { rmSync(outFile, { force: true }); } catch {}
    return {
      host,
      ok: false,
      interrupted: true,
      kind: "interrupted",
      retryable: false,
      reason: "interrupted",
      hint: null,
    };
  }
  if (signal?.aborted) {
    try { rmSync(outFile, { force: true }); } catch {}
    return {
      host,
      ok: false,
      aborted: true,
      kind: "aborted",
      retryable: false,
      reason: "aborted",
      hint: null,
    };
  }
  if (oversize) {
    try { rmSync(outFile, { force: true }); } catch {}
    return {
      host,
      ok: false,
      kind: "oversize",
      retryable: false,
      reason: sanitizeHostReason(`export exceeded ${formatLimit(maxBytes)} limit`),
      hint: null,
    };
  }
  if (writeError) {
    try { rmSync(outFile, { force: true }); } catch {}
    return {
      host,
      ok: false,
      kind: "write",
      retryable: false,
      reason: sanitizeHostReason(`failed to write export (${writeError})`),
      hint: null,
    };
  }
  if (outcome.code !== 0 || timedOut) {
    try { rmSync(outFile, { force: true }); } catch {}
    let diag = diagnoseHostFailure({ code: outcome.code, err: outcome.err, timedOut, timeoutMs: effectiveTimeout, host });
    if (diag.kind === "auth-denied" && !skipHintLookup) {
      const cfg = await querySshConfig(host, { env });
      const resolvedUser = cfg?.user || explicitSshUser(host);
      if (resolvedUser) {
        diag = diagnoseHostFailure({
          code: outcome.code,
          err: outcome.err,
          timedOut,
          timeoutMs: effectiveTimeout,
          host,
          sshUser: resolvedUser,
        });
      }
    }
    return {
      host,
      ok: false,
      kind: diag.kind,
      retryable: diag.retryable,
      reason: sanitizeHostReason(diag.reason),
      rawReason: diag.rawReason ? sanitizeHostReason(diag.rawReason) : null,
      hint: diag.hint ? sanitizeHostHint(diag.hint) : null,
      elapsedMs: Date.now() - startedAt,
    };
  }
  const checked = validateExportFile(outFile, maxBytes);
  if (!checked.ok) {
    try { rmSync(outFile, { force: true }); } catch {}
    const raw = sanitizeHostReason(checked.reason);
    const reason = /export schema version \d+ is not supported/i.test(raw)
      ? "it runs a different wywa version"
      : raw;
    return { host, ok: false, kind: "invalid-export", retryable: false, reason, rawReason: reason !== raw ? raw : null, hint: null, elapsedMs: Date.now() - startedAt };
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
      return { host, ok: false, kind: "invalid-export", retryable: false, reason: sanitizeHostReason(trimmed), rawReason: null, hint: null, elapsedMs: Date.now() - startedAt };
    }
  }
  return {
    host,
    ok: true,
    file: outFile,
    elapsedMs: Date.now() - startedAt,
    interactiveRetry,
  };
}

/**
 * Fetches session exports in parallel in BatchMode from explicitly named hosts.
 * When `interactive` is true, hosts that failed with an auth or unknown host-key error are
 * retried sequentially once in the foreground without BatchMode so SSH can prompt.
 */
export async function fetchAllHosts({
  hosts,
  version,
  from,
  to,
  fromMs,
  toMs,
  tz,
  salt,
  tempDir,
  engineBin = null,
  env = process.env,
  timeoutMs,
  maxBytes,
  interactive = false,
  runInteractive = null,
  onInteractiveHost = null,
  onHostReady = null,
  shouldStop = null,
  stderrStream = process.stderr,
  signal = null,
}) {
  const unique = [...new Set(hosts)];
  const results = await Promise.all(
    unique.map(async (host, i) => {
      const res = await fetchHostExport({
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
        interactiveRetry: false,
        skipHintLookup: interactive,
        signal,
      });
      if (res.ok && !shouldStop?.() && !isInterrupted() && !signal?.aborted) {
        onHostReady?.(i, res.file, res.host);
      }
      return res;
    }),
  );

  let interrupted = results.some((r) => r.interrupted) || Boolean(shouldStop?.()) || isInterrupted();
  const retryIndices = interactive && !interrupted && !signal?.aborted
    ? results.map((r, i) => (!r.ok && r.retryable ? i : -1)).filter((i) => i >= 0)
    : [];

  if (retryIndices.length) {
    const runRetries = async () => {
      for (const i of retryIndices) {
        if (shouldStop?.() || isInterrupted() || signal?.aborted) {
          if (!signal?.aborted) interrupted = true;
          break;
        }
        await onInteractiveHost?.(unique[i], results[i]);
        const retried = await fetchHostExport({
          host: unique[i],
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
          interactiveRetry: true,
          skipHintLookup: false,
          stderrStream,
          signal,
        });
        results[i] = retried;
        if (retried.ok && !shouldStop?.() && !isInterrupted() && !signal?.aborted) {
          onHostReady?.(i, retried.file, retried.host);
        }
        if (retried.interrupted || shouldStop?.() || isInterrupted()) {
          interrupted = true;
          break;
        }
        if (signal?.aborted) break;
      }
    };
    if (runInteractive) await runInteractive(runRetries);
    else await runRetries();
  }

  const importFiles = [];
  const failed = [];
  for (const res of results) {
    if (res.ok) importFiles.push(res.file);
    else failed.push(res);
  }
  return { results, importFiles, failed, interrupted };
}
