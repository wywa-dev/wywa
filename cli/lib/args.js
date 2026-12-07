import { resolve } from "node:path";
import { isCalendarDate } from "./date.js";

export const HELP = `while you were away: what your coding agents ran while you were AFK

Usage: npx wywa [options]

  --from YYYY-MM-DD     start of the period (default: 1 January of the end date's year)
  --to YYYY-MM-DD       end of the period (default: today)
  --claude-dir DIR      also read this Claude Code home (repeatable)
  --codex-dir DIR       also read this Codex home (repeatable)
  --pi-dir DIR          also read this Pi home (repeatable)
  --session-dir DIR     use this Pi session directory
  --only-dirs           read only the homes given above
  --here                play it in this terminal instead of a browser tab; with no browser
                        to open, as over SSH, it plays here anyway when the terminal
                        answers that it draws images
  --link                make a share link: lists what would upload and asks first
  --delete LINK-OR-ID CODE
                        delete a share link using its delete code
  --no-open             write the story but leave the browser alone
  --out-dir DIR         where the files go (default ~/Downloads/while-you-were-away-<year>)
  --recap FILE          play this recap instead of reading your history
  --agent MODE         use your signed-in claude or codex for notes, or turn it off
  --facts-out          write the facts and JSON schema for the calling agent
  --insights FILE      add grounded notes from a calling agent
  --pi-route MODE       where smarter mode sends Pi sessions: direct (default), family or off
  --numbers             also print the numbers when output is not a terminal
  --no-download         Linux: skip downloads and use a verified cached copy if available
  --yes-download        Linux, in a terminal: download it without asking
  --openh264 off        Linux: disable Cisco's OpenH264 so wywa makes no clips
  --openh264 on         Linux: use it again, asking before any download
  --openh264 status     Linux: whether it is on, and what is downloaded
  --openh264 remove     Linux: turn it off and delete the downloaded copy
  --verbose             also print the renderer's own reasons
  -h, --help            this text
  -v, --version         the version

It reads the history Claude Code, Codex, Pi and T3 Code keep on this machine.
No recap data leaves it by default. Opening a post uploads only the wide card, the post numbers, the year and the constellation.
A full share link and smarter mode ask before sending anything.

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

/** What `--openh264` does: switch Cisco's OpenH264 on or off, say which it is, or turn it off and delete the copy. */
const OPENH264_ACTIONS = ["on", "off", "status", "remove"];

export function parseArgs(argv) {
  const o = { claude: [], codex: [], pi: [], onlyDirs: false, here: false, link: false, open: true, numbers: false, noDownload: false, yesDownload: false, verbose: false };
  const value = (i, flag) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw new UsageError(`${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case "--from": o.from = date(value(i++, a), a); break;
      case "--to": o.to = date(value(i++, a), a); break;
      case "--claude-dir": o.claude.push(resolve(value(i++, a))); break;
      case "--codex-dir": o.codex.push(resolve(value(i++, a))); break;
      case "--pi-dir": o.pi.push(resolve(value(i++, a))); break;
      case "--session-dir": o.sessionDir = value(i++, a); break;
      case "--only-dirs": o.onlyDirs = true; break;
      case "--here": o.here = true; break;
      case "--link": o.link = true; break;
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
  if (o.onlyDirs && !o.claude.length && !o.codex.length && !o.pi.length && !o.sessionDir) throw new UsageError("--only-dirs needs --claude-dir, --codex-dir, --pi-dir or --session-dir");
  if (o.noDownload && o.yesDownload) throw new UsageError("--no-download and --yes-download contradict each other");
  return o;
}
