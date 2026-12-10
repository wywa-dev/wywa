import { isIPv6 } from "node:net";
import { resolve } from "node:path";
import { isCalendarDate } from "./date.js";
import { validateExportSalt, validateTimezone } from "./hosts.js";
import { DEFAULT_SERVE_TIMEOUT_S } from "./serve.js";

export const HELP = `while you were away: a short story of what your coding agents did this year

  npx wywa                    read this machine, play the story, make files
  npx wywa --host devbox      add a machine you can reach over SSH
  npx wywa --json             for scripts and agents: no questions, JSON out

It reads the history Claude Code, Codex, Pi, Oh My Pi, T3 Code, Cursor,
Gemini CLI, OpenCode and Antigravity keep on this machine, read-only.
Nothing leaves it unless you share, pass --link or turn on agent notes.

Choose what to read
  --from DATE --to DATE      period (default: this year so far), YYYY-MM-DD
  --tz ZONE                  time zone for days, like Europe/London
  --claude-dir FOLDER        also read history kept elsewhere; also
  --codex-dir, --pi-dir        repeatable
  --host NAME                also read a machine over SSH (repeatable)
  --list-hosts               suggest names for --host; connects to nothing

Where it goes
  --out-dir FOLDER           default ~/Downloads/while-you-were-away-<year>
  --no-open                  make the files; don't open or share the story
  --here                     play in this terminal, if it can draw images
  --serve tailnet            share with your Tailscale devices (over SSH)

Sharing (always asks first)
  --link                     upload the clip and cards and make a link
  --delete LINK CODE         delete a link you made

Agent notes (off unless you say yes)
  --agent claude|codex|off   who writes them, or turn them off

Scripts and agents
  --json                     one JSON result on stdout; never asks
  --numbers                  include your numbers in the output
  --no-color, NO_COLOR       plain text

More options: npx wywa --help all
Privacy, Linux video and every flag: https://github.com/wywa-dev/wywa`;

export const HELP_ALL = `while you were away: a short story of what your coding agents did this year

  npx wywa                    read this machine, play the story, make files
  npx wywa --host devbox      add a machine you can reach over SSH
  npx wywa --json             for scripts and agents: no questions, JSON out

It reads the history Claude Code, Codex, Pi, Oh My Pi, T3 Code, Cursor,
Gemini CLI, OpenCode and Antigravity keep on this machine, read-only.
Nothing leaves it unless you share, pass --link or turn on agent notes.

Choose what to read
  --from YYYY-MM-DD          start of the period (default: 1 Jan of end year)
  --to YYYY-MM-DD            end of the period (default: today)
  --tz IANA                  time zone for day boundaries (default: local)
  --claude-dir DIR           also read this Claude Code folder (repeatable)
  --codex-dir DIR            also read this Codex folder (repeatable)
  --pi-dir DIR               also read this Pi folder (repeatable)
  --session-dir DIR          use this Pi session folder
  --only-dirs                read only the folders given above
  --host DEST                also read a machine over SSH (repeatable; never
                               connects to unnamed hosts)
  --list-hosts               suggest Tailscale peers for --host; no SSH
  --export FILE|-            write a private session export for merging
  --export-salt HEX32        shared 32-hex salt for manual --export/--import
  --import FILE              merge a session export into this scan (repeatable)
  --recap FILE               play this saved data file instead of scanning

Where it goes
  --out-dir DIR              where files go (default
                               ~/Downloads/while-you-were-away-<year>)
  --no-open                  write files without opening a browser or serving
  --open                     open the browser even with --json
  --here                     play in this terminal instead of a browser tab
  --serve[=MODE]             serve with a one-time link: loopback or tailnet
  --serve-timeout SECS       seconds to keep serving without a TTY (default ${DEFAULT_SERVE_TIMEOUT_S})

Sharing (always asks first)
  --link                     make a share link: lists what uploads, asks first
  --yes                      with --link, upload without asking
  --delete LINK-OR-ID CODE   delete a share link using its delete code

Agent notes (off unless you say yes)
  --agent MODE               use signed-in claude or codex, or turn off
  --pi-route MODE            where agent notes send Pi sessions: direct,
                               family or off
  --facts-out                write facts and JSON schema for a calling agent
  --insights FILE            attach grounded notes from a calling agent

Linux video (Cisco OpenH264)
  --no-download              skip downloads; use a verified cached copy if any
  --yes-download             download Cisco's OpenH264 without asking
  --openh264 on              use it again, asking before any download
  --openh264 off             disable Cisco's OpenH264 so wywa makes no clips
  --openh264 status          show whether it is on and what is downloaded
  --openh264 remove          turn it off and delete the downloaded copy

Scripts and agents
  --json                     one JSON result (wywa.result/2) on stdout
  --numbers                  include your numbers in non-TTY / JSON output
  --no-color, NO_COLOR       plain text (no ANSI colour)
  WYWA_NO_PROGRESS=1         silence progress lines on stderr
  --verbose                  show raw SSH errors and renderer reasons
  -h, --help [all]           short help, or all options
  -v, --version              print the version

Exit codes
  0   story made (skipped machines and a missing clip are warnings)
  1   failed: no story
  2   bad flags or arguments
  3   no coding-agent history in the period
  4   another wywa run holds the output folder
  130 / 143 / 129  stopped by Ctrl-C / SIGTERM / SIGHUP

When no browser can open (over SSH, Linux without a display, containers or
Codespaces), wywa serves the story on this machine with a one-time link and
prints the SSH port-forward command, or serves directly on your Tailscale
network when the SSH client is confirmed on the same one.

On Linux the clips are encoded by Cisco's OpenH264, which wywa downloads once
from Cisco after you say yes, and keeps in ~/.cache/wywo/openh264.
npx wywa --openh264 off turns it off, and --openh264 on turns it back on;
the setting is kept in ~/.config/wywo/settings.json. Its licence is in wywa's
README and beside the library.
OpenH264 Video Codec provided by Cisco Systems, Inc.`;

export class UsageError extends Error {}

const KNOWN_FLAGS = [
  "--from", "--to", "--tz",
  "--claude-dir", "--codex-dir", "--pi-dir", "--session-dir", "--only-dirs",
  "--host", "--list-hosts", "--export", "--export-salt", "--import",
  "--serve", "--serve-timeout", "--here",
  "--link", "--yes", "--delete",
  "--no-open", "--open", "--json", "--out-dir", "--recap",
  "--agent", "--pi-route", "--facts-out", "--insights", "--numbers",
  "--no-download", "--yes-download", "--openh264",
  "--no-color", "--verbose", "--help", "--version",
];

function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = best;
    }
  }
  return dp[m][n];
}

export function suggestFlag(unknown) {
  if (!unknown || !unknown.startsWith("-")) return null;
  const candidate = unknown.split("=")[0];
  let best = null;
  let bestDist = 3;
  for (const flag of KNOWN_FLAGS) {
    const d = editDistance(candidate, flag);
    if (d < bestDist) {
      bestDist = d;
      best = flag;
    }
  }
  return best;
}

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function date(value, flag) {
  if (isCalendarDate(value)) return value;
  const clean = String(value).replace(/[\r\n]+/g, " ");
  throw new UsageError(`${clean} isn't a date. Use YYYY-MM-DD, like ${flag} 2026-01-01.`);
}

const SSH_USER_RE = /^[A-Za-z0-9._][A-Za-z0-9._-]*$/;
const SSH_HOSTNAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;
const SSH_IPV6_ZONE_RE = /^[A-Za-z0-9._-]+$/;

function isBareIpv6(host) {
  if (!host || host.includes("[") || host.includes("]")) return false;
  const pct = host.indexOf("%");
  if (pct >= 0) {
    const addr = host.slice(0, pct);
    const zone = host.slice(pct + 1);
    return isIPv6(addr) && SSH_IPV6_ZONE_RE.test(zone);
  }
  return isIPv6(host);
}

function validateHost(dest) {
  const usage = "--host needs a valid SSH destination (you@host, IPv4, IPv6, or ssh://you@[IPv6]:port)";
  if (!dest || dest.length > 255 || dest.startsWith("-")) {
    throw new UsageError(usage);
  }
  let rest = dest;
  let isSshUri = false;
  if (rest.startsWith("ssh://")) {
    rest = rest.slice(6);
    isSshUri = true;
  }
  let hostPart = rest;
  const at = rest.indexOf("@");
  if (at >= 0) {
    const user = rest.slice(0, at);
    hostPart = rest.slice(at + 1);
    if (!SSH_USER_RE.test(user) || hostPart.includes("@")) {
      throw new UsageError(usage);
    }
  }
  if (isSshUri) {
    let portStr = null;
    let bracketed = false;
    if (hostPart.startsWith("[")) {
      const close = hostPart.indexOf("]");
      if (close < 0) throw new UsageError("--host has an unclosed IPv6 bracket");
      const tail = hostPart.slice(close + 1);
      if (tail) {
        if (!tail.startsWith(":")) throw new UsageError("--host has an invalid ssh:// destination");
        portStr = tail.slice(1);
      }
      hostPart = hostPart.slice(1, close);
      bracketed = true;
    } else if (hostPart.includes(":")) {
      const first = hostPart.indexOf(":");
      const last = hostPart.lastIndexOf(":");
      if (first !== last) throw new UsageError(usage);
      portStr = hostPart.slice(last + 1);
      hostPart = hostPart.slice(0, last);
    }
    if (portStr !== null) {
      if (!/^\d{1,5}$/.test(portStr)) throw new UsageError("--host port must be a number between 1 and 65535");
      const p = Number(portStr);
      if (p < 1 || p > 65535) throw new UsageError("--host port must be a number between 1 and 65535");
    }
    const okHost = bracketed ? isBareIpv6(hostPart) : SSH_HOSTNAME_RE.test(hostPart);
    if (!okHost) throw new UsageError(usage);
    return dest;
  }
  const okHost = SSH_HOSTNAME_RE.test(hostPart) || isBareIpv6(hostPart);
  if (!okHost) {
    throw new UsageError(usage);
  }
  return dest;
}

function parseEpochMs(raw, flag) {
  if (!/^-?\d{1,16}$/.test(raw)) throw new UsageError(`${flag} needs an integer epoch millisecond timestamp`);
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) throw new UsageError(`${flag} needs an integer epoch millisecond timestamp`);
  return n;
}

function parseServeMode(mode) {
  if (mode === "loopback" || mode === "tailnet") return mode;
  throw new UsageError(`--serve wants loopback or tailnet, not ${mode}`);
}

function parseTimeout(raw) {
  if (!/^\d+$/.test(raw)) throw new UsageError("--serve-timeout needs a whole number of seconds");
  const secs = Number(raw);
  if (secs < 1 || secs > 86400) throw new UsageError("--serve-timeout must be between 1 and 86400 seconds");
  return secs;
}

/** What `--openh264` does: switch Cisco's OpenH264 on or off, say which it is, or turn it off and delete the copy. */
const OPENH264_ACTIONS = ["on", "off", "status", "remove"];

export function parseArgs(argv) {
  const o = {
    claude: [], codex: [], pi: [], hosts: [], imports: [],
    onlyDirs: false, here: false, link: false, yes: false, open: true, explicitOpen: false,
    serve: null, serveTimeout: DEFAULT_SERVE_TIMEOUT_S,
    listHosts: false, exportPath: null, exactWindow: false, tz: null, exportSalt: null, fromMs: null, toMs: null,
    numbers: false, noDownload: false, yesDownload: false, verbose: false, noColor: false, json: false,
  };
  const value = (i, flag) => {
    const v = argv[i + 1];
    if (v === undefined || (v.startsWith("--") && v !== "-")) throw new UsageError(`${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--serve=")) {
      o.serve = parseServeMode(a.slice("--serve=".length));
      continue;
    }
    if (a.startsWith("--serve-timeout=")) {
      o.serveTimeout = parseTimeout(a.slice("--serve-timeout=".length));
      continue;
    }
    if (a.startsWith("--host=")) {
      o.hosts.push(validateHost(a.slice("--host=".length)));
      continue;
    }
    if (a.startsWith("--export=")) {
      const target = a.slice("--export=".length);
      if (!target) throw new UsageError("--export needs a file path or -");
      o.exportPath = target === "-" ? "-" : resolve(target);
      continue;
    }
    if (a.startsWith("--import=")) {
      const target = a.slice("--import=".length);
      if (!target) throw new UsageError("--import needs a file path");
      o.imports.push(resolve(target));
      continue;
    }
    if (a.startsWith("--tz=")) {
      const tz = validateTimezone(a.slice("--tz=".length));
      if (!tz) throw new UsageError("--tz needs a valid IANA timezone name");
      o.tz = tz;
      continue;
    }
    if (a.startsWith("--export-salt=")) {
      const salt = validateExportSalt(a.slice("--export-salt=".length));
      if (!salt) throw new UsageError("--export-salt needs 32 hex characters");
      o.exportSalt = salt;
      continue;
    }
    switch (a) {
      case "--from": o.from = date(value(i++, a), a); break;
      case "--to": o.to = date(value(i++, a), a); break;
      case "--from-ms": o.fromMs = parseEpochMs(value(i++, a), a); break;
      case "--to-ms": o.toMs = parseEpochMs(value(i++, a), a); break;
      case "--exact-window": o.exactWindow = true; break;
      case "--tz": {
        const tz = validateTimezone(value(i++, a));
        if (!tz) throw new UsageError("--tz needs a valid IANA timezone name");
        o.tz = tz;
        break;
      }
      case "--export-salt": {
        const salt = validateExportSalt(value(i++, a));
        if (!salt) throw new UsageError("--export-salt needs 32 hex characters");
        o.exportSalt = salt;
        break;
      }
      case "--claude-dir": o.claude.push(resolve(value(i++, a))); break;
      case "--codex-dir": o.codex.push(resolve(value(i++, a))); break;
      case "--pi-dir": o.pi.push(resolve(value(i++, a))); break;
      case "--session-dir": o.sessionDir = value(i++, a); break;
      case "--only-dirs": o.onlyDirs = true; break;
      case "--host": o.hosts.push(validateHost(value(i++, a))); break;
      case "--list-hosts": case "--hosts?": o.listHosts = true; break;
      case "--export": {
        const target = value(i++, a);
        o.exportPath = target === "-" ? "-" : resolve(target);
        break;
      }
      case "--import": o.imports.push(resolve(value(i++, a))); break;
      case "--serve": {
        const next = argv[i + 1];
        if (next === "loopback" || next === "tailnet") {
          o.serve = parseServeMode(next);
          i++;
        } else {
          o.serve = "loopback";
        }
        break;
      }
      case "--serve-timeout": o.serveTimeout = parseTimeout(value(i++, a)); break;
      case "--here": o.here = true; break;
      case "--link": o.link = true; break;
      case "--yes": o.yes = true; break;
      case "--delete": {
        const link = argv[++i];
        const code = argv[++i];
        if (!link || !code) {
          throw new UsageError("--delete needs the link and its delete code:\n      npx wywa --delete https://<host>/<id> <code>");
        }
        o.deleteLink = { link, code };
        break;
      }
      case "--no-open": o.open = false; o.explicitOpen = false; break;
      case "--open": o.open = true; o.explicitOpen = true; break;
      case "--json": o.json = true; break;
      case "--out-dir": o.outDir = resolve(value(i++, a)); break;
      case "--recap": o.recap = resolve(value(i++, a)); break;
      case "--agent":
        o.agent = value(i++, a);
        if (!["claude", "codex", "off"].includes(o.agent)) throw new UsageError("--agent wants claude, codex or off");
        break;
      case "--pi-route":
        o.piRoute = value(i++, a);
        if (!["direct", "family", "off"].includes(o.piRoute)) throw new UsageError("--pi-route wants direct, family or off");
        break;
      case "--facts-out": o.factsOut = true; break;
      case "--insights": o.insights = resolve(value(i++, a)); break;
      case "--numbers": o.numbers = true; break;
      case "--no-download": o.noDownload = true; break;
      case "--yes-download": o.yesDownload = true; break;
      case "--openh264":
        o.openh264 = value(i++, a);
        if (!OPENH264_ACTIONS.includes(o.openh264)) throw new UsageError(`--openh264 wants on, off, status or remove, not ${o.openh264}`);
        break;
      case "--no-color": o.noColor = true; break;
      case "--verbose": o.verbose = true; break;
      case "-h": case "--help":
        if (argv[i + 1] === "all") {
          o.help = "all";
          i++;
        } else {
          o.help = true;
        }
        break;
      case "-v": case "--version": o.version = true; break;
      default: {
        const clean = a.replace(/[\r\n]+/g, " ");
        const suggestion = suggestFlag(clean);
        const hint = suggestion ? ` Did you mean ${suggestion}?` : "";
        throw new UsageError(`${clean} isn't an option.${hint}\n      npx wywa --help lists the options.`);
      }
    }
  }
  o.customPeriod = Boolean(o.from || o.to);
  o.to ??= today();
  o.from ??= `${o.to.slice(0, 4)}-01-01`;
  if (o.json && !o.explicitOpen) o.open = false;
  if (o.from > o.to) throw new UsageError("--from is after --to");
  if ((o.fromMs !== null) !== (o.toMs !== null)) throw new UsageError("--from-ms and --to-ms must be given together");
  if (o.fromMs !== null && o.fromMs > o.toMs) throw new UsageError("--from-ms is after --to-ms");
  if (o.onlyDirs && !o.claude.length && !o.codex.length && !o.pi.length && !o.sessionDir) throw new UsageError("--only-dirs needs --claude-dir, --codex-dir, --pi-dir or --session-dir");
  if (o.noDownload && o.yesDownload) throw new UsageError("--no-download and --yes-download contradict each other");
  if (o.yes && !o.link) throw new UsageError("--yes only works with --link, as in npx wywa --link --yes.");
  if (o.recap && (o.hosts.length || o.imports.length)) throw new UsageError("--host and --import cannot be used with --recap");
  if (o.exactWindow && (!o.exportPath || o.fromMs === null || o.toMs === null)) {
    throw new UsageError("--exact-window can only be used with --export, --from-ms and --to-ms");
  }
  if (o.exportPath && (o.recap || o.hosts.length || o.imports.length || o.serve || o.link)) {
    throw new UsageError("--export cannot be combined with --recap, --host, --import, --serve or --link");
  }
  return o;
}
