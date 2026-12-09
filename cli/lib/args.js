import { isIPv6 } from "node:net";
import { resolve } from "node:path";
import { isCalendarDate } from "./date.js";
import { validateExportSalt, validateTimezone } from "./hosts.js";
import { DEFAULT_SERVE_TIMEOUT_S } from "./serve.js";

export const HELP = `while you were away: what your coding agents ran while you were AFK

Usage: npx wywa [options]

  --from YYYY-MM-DD     start of the period (default: 1 January of the end date's year)
  --to YYYY-MM-DD       end of the period (default: today)
  --tz IANA             time zone for day boundaries (default: this machine's time zone)
  --claude-dir DIR      also read this Claude Code home (repeatable)
  --codex-dir DIR       also read this Codex home (repeatable)
  --pi-dir DIR          also read this Pi home (repeatable)
  --session-dir DIR     use this Pi session directory
  --only-dirs           read only the homes given above
  --host DEST           also read this remote machine over SSH (repeatable; never connects to unnamed hosts)
  --list-hosts          list Tailscale peers as --host suggestions without connecting to them
  --export FILE|-       write a private session export (like recap.json) for merging across your own machines
  --export-salt HEX32   shared 32-hex salt when manually exporting and importing files across machines
  --import FILE         merge a session export file into this scan (repeatable; needs matching --export-salt)
  --serve[=MODE]        serve the story with a fresh token URL: loopback (default) or tailnet
  --serve-timeout SECS  seconds to keep serving with no terminal (default ${DEFAULT_SERVE_TIMEOUT_S})
  --here                play it in this terminal instead of a browser tab
  --link                make a share link: lists what would upload and asks first
  --yes                 with --link, upload without asking (works without a terminal too)
  --delete LINK-OR-ID CODE
                        delete a share link using its delete code
  --no-open             write the story without opening a browser or starting a server
  --out-dir DIR         where the files go (default ~/Downloads/while-you-were-away-<year>)
  --recap FILE          play this recap instead of reading your history
  --agent MODE          use your signed-in claude or codex for notes, or turn it off
  --facts-out           write the facts and JSON schema for the calling agent
  --insights FILE       add grounded notes from a calling agent
  --pi-route MODE       where smarter mode sends Pi sessions: direct (default), family or off
  --numbers             also print the numbers when output is not a terminal
  --no-download         Linux: skip downloads and use a verified cached copy if available
  --yes-download        Linux: download Cisco's OpenH264 without asking (works without a terminal too)
  --openh264 off        Linux: disable Cisco's OpenH264 so wywa makes no clips
  --openh264 on         Linux: use it again, asking before any download
  --openh264 status     Linux: whether it is on, and what is downloaded
  --openh264 remove     Linux: turn it off and delete the downloaded copy
  --verbose             also print the renderer's own reasons
  -h, --help            this text
  -v, --version         the version

It reads the history Claude Code, Codex, Pi and T3 Code keep on this machine.
When no browser can open (over SSH, Linux without a display, containers or Codespaces),
wywa serves the story locally on loopback with a fresh token URL and prints the SSH tunnel command.
Use --serve=tailnet (or press t in the terminal) to bind to your Tailscale address instead.
No recap data leaves it by default. Opening a post uploads only the wide card, the post numbers, the year and the constellation.
A full share link is made only after a keypress in a terminal or an explicit --link --yes (uploading the same files and numbers). Smarter mode asks before sending anything.

On Linux the clips are encoded by Cisco's OpenH264, which wywa downloads once from
Cisco after you say yes, and keeps in ~/.cache/wywo/openh264. npx wywa --openh264 off
turns it off, and --openh264 on turns it back on; the setting is kept in
~/.config/wywo/settings.json. Its licence is in wywa's README and beside the library.
OpenH264 Video Codec provided by Cisco Systems, Inc.`;

export class UsageError extends Error {}

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function date(value, flag) {
  if (isCalendarDate(value)) return value;
  throw new UsageError(`${flag} needs a real date in YYYY-MM-DD format.`);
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
  const usage = "--host needs a valid SSH destination (user@host, IPv4, IPv6, or ssh://user@[IPv6]:port)";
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
    onlyDirs: false, here: false, link: false, yes: false, open: true,
    serve: null, serveTimeout: DEFAULT_SERVE_TIMEOUT_S,
    listHosts: false, exportPath: null, exactWindow: false, tz: null, exportSalt: null, fromMs: null, toMs: null,
    numbers: false, noDownload: false, yesDownload: false, verbose: false,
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
        if (!link || !code) throw new UsageError("--delete needs a link or ID and its delete code");
        o.deleteLink = { link, code };
        break;
      }
      case "--no-open": o.open = false; break;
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
      case "--verbose": o.verbose = true; break;
      case "-h": case "--help": o.help = true; break;
      case "-v": case "--version": o.version = true; break;
      default: throw new UsageError(`unknown option ${a.replace(/[\r\n]+/g, " ")}\nRun npx wywa --help to see the options.`);
    }
  }
  o.to ??= today();
  o.from ??= `${o.to.slice(0, 4)}-01-01`;
  if (o.from > o.to) throw new UsageError("--from is after --to");
  if ((o.fromMs !== null) !== (o.toMs !== null)) throw new UsageError("--from-ms and --to-ms must be given together");
  if (o.fromMs !== null && o.fromMs > o.toMs) throw new UsageError("--from-ms is after --to-ms");
  if (o.onlyDirs && !o.claude.length && !o.codex.length && !o.pi.length && !o.sessionDir) throw new UsageError("--only-dirs needs --claude-dir, --codex-dir, --pi-dir or --session-dir");
  if (o.noDownload && o.yesDownload) throw new UsageError("--no-download and --yes-download contradict each other");
  if (o.yes && !o.link) throw new UsageError("--yes can only be used with --link");
  if (o.recap && (o.hosts.length || o.imports.length)) throw new UsageError("--host and --import cannot be used with --recap");
  if (o.exactWindow && (!o.exportPath || o.fromMs === null || o.toMs === null)) {
    throw new UsageError("--exact-window can only be used with --export, --from-ms and --to-ms");
  }
  if (o.exportPath && (o.recap || o.hosts.length || o.imports.length || o.serve || o.link)) {
    throw new UsageError("--export cannot be combined with --recap, --host, --import, --serve or --link");
  }
  return o;
}
