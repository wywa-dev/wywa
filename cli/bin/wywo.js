#!/usr/bin/env node
import { randomBytes, randomUUID } from "node:crypto";
import { closeSync, existsSync, fstatSync, lstatSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { homedir, hostname, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { smarterMode } from "../lib/agent/mode.js";
import { agentHome } from "../lib/agent/service.js";
import { HELP, HELP_ALL, parseArgs, UsageError } from "../lib/args.js";
import { bin, binDir, PLATFORM, platformName, platformPackage, SUPPORTED, supportedNames } from "../lib/bins.js";
import { evidenceScan, exportScan, scan, startScan } from "../lib/engine.js";
import { composeUrls, facts, postHeadline, postText, shortDateWithYear, sourceNamesOf } from "../lib/facts.js";
import { findHomes, homeCount, searchedPaths } from "../lib/homes.js";
import { detectLocalTimezone, enginePeriodMs, fetchAllHosts, matchSshAliasesToPeers, sanitizeHostHint, sanitizeHostReason, validateHostPackage } from "../lib/hosts.js";
import { linkHost, LINKS_OFF, linksEnabled, makeLink, postLinks, removeLink } from "../lib/link.js";
import { buildJsonError, buildJsonResult, formatRelayOutput, JSON_SCHEMA } from "../lib/output.js";
import { pidGone } from "../lib/output-owner.js";
import { canOpenBrowser, openFile, openReadingPage, pageKeys, readTemplate, writePage } from "../lib/page.js";
import { CISCO_NOTICE, openh264For, openh264Switch } from "../lib/openh264.js";
import { startPostHandoff } from "../lib/post-handoff.js";
import { childrenExited, interruptChildren, killAll, runHere } from "../lib/proc.js";
import { recapError } from "../lib/recap-validation.js";
import { CLIP_UNAVAILABLE, clearShareFiles, dropRenderTemps, dropStill, renderer, startShareRun, updateShareLock } from "../lib/render.js";
import { dropScore, dropScoreTemps, makeScore } from "../lib/score.js";
import { generateToken, startStoryServer } from "../lib/serve.js";
import { copyImage, openUrl, reveal } from "../lib/share.js";
import { removeTemporary, retrySharing } from "../lib/sharing.js";
import { findSshdAncestor, isStreamFd, startLinuxFifoWatch, stopLinuxFifoWatches } from "../lib/ssh-session.js";
import { confirmedTailnetPeer, detectTailscale, hasAutoPortForward, sanitizePeerField, sshFromTailnet, sshScpCommand, sshTunnelCommand } from "../lib/tailscale.js";
import { accent, afterPrompt, alert, askKey, bold, cool, copyOsc52, dim, fileLink, formatKeyMenu, formatLiveLine, formatLocalTime, hyperlink, interactive, key, keys, LABEL_COL, labelLines, muted, n, overSsh, plain, progress, saveStty, saveTerminal, say, sayBannerOnce, sayLabeled, secs, setJsonOutput, setNoColor, star, status, stripAnsi, tilde, tty, warm, withForegroundInput, withPrompt, withQuietInput, wrapLines, wrapSegments } from "../lib/term.js";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PKG_VERSION = JSON.parse(readFileSync(join(PKG, "package.json"), "utf8")).version;
const HOME = homedir();
const PROCESS_START = Date.now();
let jsonMode = process.argv.includes("--json");
if (jsonMode) setJsonOutput(true);
let jsonEmitted = false;
let storySavedOutDir = null;
let shareFilesFinished = false;
const SIGNAL_NAMES = { 130: "SIGINT", 143: "SIGTERM", 129: "SIGHUP", 141: "SIGPIPE" };
/** The story needs this long after the page is written to draw its first frame; the share render waits for it. */
const FIRST_FRAME_GRACE_MS = 1500;
/** The reading page treats a command that has not rewritten it for 20 s as stopped. */
const READING_HEARTBEAT_MS = 2000;
const READING_RESULT_GRACE_MS = 3000;
const TERMINAL_HEARTBEAT_MS = 20_000;

/** The page already open in the browser while the engine reads, so it can be told how the read ended. */
let readingPage = null;
let readingGrace;
let stopping = false;
let cleanInterrupt = null;
let playingHere = null;
let restorePlayerTerminal = null;
let restoreHostTerminal = null;
let stopChildren = null;
let stopAgent = null;
let stopCodec = null;
let postHandoff = null;
let storyServer = null;
let hostTempDir = null;
let stopCode = 130;
let shareWorkComplete = false;

function cleanupHostTempDir() {
  if (!hostTempDir) return;
  const dir = hostTempDir;
  try {
    rmSync(dir, { recursive: true, force: true });
    if (!existsSync(dir)) hostTempDir = null;
  } catch {}
}

function finishReading(state) {
  if (readingPage) {
    try {
      readingPage.stop(state);
      if (readingPage.handoff) readingGrace = delay(READING_RESULT_GRACE_MS);
    } catch {}
    readingPage = null;
  }
  return readingGrace;
}

function fail(msg, code = 1, { errorCode = null, next = [] } = {}) {
  if (stopping) return;
  stopLinuxFifoWatches();
  const grace = finishReading(code >= 128 ? "stopped" : "failed");
  status.clear();
  storyServer?.close();
  storyServer = null;
  if (jsonMode) {
    const resolvedCode = errorCode ?? (code === 2 ? "bad_flags" : code === 3 ? "no_history" : code === 4 ? "output_locked" : "failed");
    const resolvedNext = next.length
      ? next
      : resolvedCode === "output_locked"
        ? [{ say: "Choose a different output folder.", command: "npx wywa --out-dir <folder>" }]
        : [];
    jsonEmitted = true;
    process.stdout.write(JSON.stringify(buildJsonError({
      version: PKG_VERSION,
      elapsedMs: Date.now() - PROCESS_START,
      code: resolvedCode,
      message: msg,
      next: resolvedNext,
    }), null, 2) + "\n");
  } else {
    process.stderr.write(`wywa: ${msg}\n`);
  }
  killAll();
  // On Windows a child still exiting can hold the host exports open, so wait for it (briefly) before removing them.
  const exited = hostTempDir ? childrenExited(2000) : null;
  if (grace || exited) {
    return Promise.all([grace, exited]).then(() => { cleanupHostTempDir(); if (!stopping) process.exit(code); });
  }
  cleanupHostTempDir();
  process.exit(code);
}

async function interrupt(code = 130) {
  if (stopping) {
    if (code === 130) {
      stopCode = code;
      stopChildren.force();
    }
    return;
  }
  stopping = true;
  stopLinuxFifoWatches();
  postHandoff?.close();
  const activeServer = storyServer;
  storyServer = null;
  const closingServer = activeServer ? activeServer.close().catch(() => {}) : null;
  stopCode = code;
  const grace = finishReading("stopped");
  status.clear();
  const restore = restorePlayerTerminal;
  const restoreHost = restoreHostTerminal;
  restoreHostTerminal = null;
  stopChildren = interruptChildren();
  try { stopAgent?.(); } catch {}
  try { stopCodec?.(); } catch {}
  const [{ value: forced }] = await Promise.allSettled([stopChildren.done, playingHere, closingServer]);
  cleanupHostTempDir();
  try {
    if (process.stdin.isRaw) process.stdin.setRawMode(false);
    restoreHost?.();
    if (forced) restore?.();
    cleanInterrupt?.();
  } finally {
    if (activeServer) {
      try {
        if (tty && !jsonMode) say(`  ${muted("Stopped sharing the story.")}`);
        else if (!jsonMode) process.stdout.write("Stopped sharing the story.\n");
      } catch {}
    }
    if (stopCode) {
      try {
        const cols = process.stderr.columns || process.stdout.columns || 80;
        const pathLine = (prefix, dir) => {
          const shown = `${tilde(dir)}/`;
          return prefix.length + shown.length + 2 <= cols ? `${prefix}${shown}` : `${prefix.trimEnd()}\n${shown}`;
        };
        const msg = !storySavedOutDir
          ? (grace ? "Stopped before the scan finished. No story was made and nothing was sent." : "Stopped before the scan finished. Nothing was written or sent.")
          : !shareFilesFinished
            ? `${pathLine("Stopped. Your story is saved in ", storySavedOutDir)}\nThe clip wasn't finished; run npx wywa again to make it.`
            : pathLine("Stopped. Your files stay in ", storySavedOutDir);
        if (jsonMode) {
          if (!jsonEmitted && stopCode !== 141) {
            const doc = buildJsonError({
              version: PKG_VERSION,
              elapsedMs: Date.now() - PROCESS_START,
              code: "stopped",
              message: msg.replace(/\n/g, " "),
            });
            doc.signal = SIGNAL_NAMES[stopCode] ?? null;
            if (storySavedOutDir) doc.files = { folder: storySavedOutDir };
            jsonEmitted = true;
            process.stdout.write(JSON.stringify(doc, null, 2) + "\n");
          }
        } else {
          const pad = process.stderr.isTTY ? "  " : "";
          const formatted = msg.split("\n").map((l) => `${pad}${l}`).join("\n");
          process.stderr.write(`${formatted}\n`);
        }
      } catch {}
    }
    if (grace) await grace;
    process.exit(stopCode);
  }
}

/** ~/Downloads/while-you-were-away-<year>, or the XDG download folder, or the home folder when there is none. */
function defaultOutDir(year) {
  let downloads = join(HOME, "Downloads");
  try {
    const m = readFileSync(join(HOME, ".config", "user-dirs.dirs"), "utf8").match(/^XDG_DOWNLOAD_DIR="?([^"\n]+)"?/m);
    if (m) downloads = m[1].replace(/^\$HOME/, HOME);
  } catch {}
  return join(existsSync(downloads) ? downloads : HOME, `while-you-were-away-${year}`);
}

function readRecap(file) {
  let recap;
  try {
    recap = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    fail(`could not read the recap ${tilde(file)}: ${e.message}`);
  }
  const invalid = recapError(recap);
  if (invalid) fail(`${tilde(file)}: ${invalid}`);
  return recap;
}

function writeRecap(file, json) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  const fd = openSync(tmp, "wx", 0o600);
  try {
    try { writeFileSync(fd, json); }
    finally { closeSync(fd); }
    retrySharing(() => renameSync(tmp, file));
  } finally {
    removeTemporary(tmp);
  }
}

/** Probes whether this terminal answers Kitty/iTerm2 graphics queries without playing anything. */
async function probeImages(probe) {
  if (!probe?.cmd || !interactive || jsonMode) return false;
  if (process.env.TERM === "dumb" || process.env.TMUX) return false;
  return withPrompt(async () => {
    if (stopping) return false;
    status.clear();
    const outFile = join(tmpdir(), `wywo-probe-${process.pid}-${randomUUID()}.json`);
    restorePlayerTerminal = saveTerminal();
    playingHere = withQuietInput(() => runHere(probe.cmd, probe.args(outFile), { timeoutMs: 1500 }), interrupt);
    const { code } = await playingHere.finally(() => {
      playingHere = null;
      if (!stopping) restorePlayerTerminal = null;
      try { rmSync(outFile, { force: true }); } catch {}
    });
    if (stopping) return false;
    if (code === 130 || code === 143 || code === 129) {
      await interrupt(code);
      return false;
    }
    return code === 0;
  });
}

/** Plays the clip in this terminal. "played", "cannot" when the terminal draws no images, or "failed". */
async function playHere(player, recapFile) {
  if (!player?.cmd || !interactive || jsonMode) return "cannot";
  status.clear();
  restorePlayerTerminal = saveTerminal();
  playingHere = withQuietInput(() => runHere(player.cmd, player.args(recapFile)), interrupt);
  const { code, err } = await playingHere.finally(() => {
    playingHere = null;
    if (!stopping) restorePlayerTerminal = null;
  });
  if (stopping) return;
  if (code === 130 || code === 143 || code === 129) return interrupt(code);
  if (code !== 0 && code !== 3 && err.trim()) say(`  ${dim(`The terminal player stopped: ${err.trim().split("\n").pop()}`)}`);
  return code === 0 ? "played" : code === 3 ? "cannot" : "failed";
}

async function main() {
  const runStart = Date.now();
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    if (e instanceof UsageError) fail(e.message, 2);
    throw e;
  }
  if (o.noColor) setNoColor(true);
  jsonMode = o.json;
  setJsonOutput(o.json);
  if (o.help) return void console.log(o.help === "all" ? HELP_ALL : HELP);
  const pkgVersion = PKG_VERSION;
  const emitJson = (fields) => {
    jsonEmitted = true;
    process.stdout.write(JSON.stringify({
      schema: JSON_SCHEMA,
      ok: true,
      version: pkgVersion,
      elapsed_ms: Math.max(0, Date.now() - PROCESS_START),
      ...fields,
    }, null, 2) + "\n");
  };
  if (o.version) return void console.log(pkgVersion);
  if (o.listHosts) {
    const ts = detectTailscale();
    if (!ts) {
      if (o.json) {
        return emitJson({
          command: "list-hosts",
          tailscale: false,
          hosts: [],
          message: "Tailscale was not found or is not running on this machine.",
        });
      }
      console.log("Tailscale was not found or is not running on this machine.");
      console.log("Pass any SSH destination explicitly with: npx wywa --host you@host");
      return;
    }
    const aliases = await matchSshAliasesToPeers(ts.peers, { home: HOME });
    const rows = [];
    for (let i = 0; i < ts.peers.length; i++) {
      const peer = ts.peers[i];
      const cleanOs = sanitizePeerField(peer.os);
      if (/^(?:ios|android)$/i.test(cleanOs)) continue;
      const target = sanitizePeerField(peer.dnsName || peer.hostName);
      const shortName = sanitizePeerField(peer.hostName || peer.dnsName);
      const alias = sanitizePeerField(aliases.get(i) ?? "");
      if (!target && !alias) continue;
      const osLabel = /^darwin$/i.test(cleanOs) ? "macOS"
        : /^linux$/i.test(cleanOs) ? "Linux"
          : /^windows$/i.test(cleanOs) ? "Windows"
            : cleanOs;
      rows.push({
        online: Boolean(peer.online),
        name: alias || shortName || target,
        dest: alias || `you@${target}`,
        usesPlaceholder: !alias,
        hasAlias: Boolean(alias),
        os: osLabel,
      });
    }
    if (o.json) {
      const ordered = [...rows.filter((r) => r.online), ...rows.filter((r) => !r.online)];
      return emitJson({
        command: "list-hosts",
        tailscale: true,
        hosts: ordered.map(({ name, dest, os, online, hasAlias }) => ({ name, dest, os, online, from_ssh_config: hasAlias })),
      });
    }
    if (!rows.length) {
      console.log("No other computers found on your Tailscale network.");
      return;
    }
    const online = rows.filter((r) => r.online);
    const offline = rows.filter((r) => !r.online);
    const ordered = [...online, ...offline];
    const nameWidth = Math.max(8, ...ordered.map((r) => r.name.length));
    const osWidth = Math.max(5, ...ordered.map((r) => r.os.length));
    console.log("Machines on your Tailscale network (wywa doesn't connect to any of them now):");
    console.log("");
    const printGroup = (label, list, showCmd) => {
      list.forEach((r, idx) => {
        const lead = (idx === 0 ? label : "").padEnd(10);
        const nameCol = r.name.padEnd(nameWidth + 2);
        const osCol = showCmd ? r.os.padEnd(osWidth + 3) : r.os;
        const cmd = showCmd ? `npx wywa --host ${r.dest}` : "";
        console.log(`  ${lead}${nameCol}${osCol}${cmd}`.trimEnd());
      });
    };
    if (online.length) printGroup("online", online, true);
    if (offline.length) printGroup("offline", offline, false);
    console.log("");
    const sample = online.length >= 2 ? online.slice(0, 2) : ordered.slice(0, 2);
    if (sample.length >= 2) {
      console.log("For several at once:");
      console.log(`  npx wywa --host ${sample[0].dest} --host ${sample[1].dest}`);
    }
    if (ordered.some((r) => r.hasAlias)) {
      console.log("Names from ~/.ssh/config are used where one matches.");
    }
    if (online.some((r) => r.usesPlaceholder)) {
      console.log("Replace you with your account name on that machine.");
    }
    return;
  }
  if (o.deleteLink) {
    try {
      await removeLink(o.deleteLink);
      if (o.json) return emitJson({ command: "delete", deleted: true });
      return void console.log("Link deleted.");
    } catch (e) {
      fail(`could not delete the link: ${e.message.replace(/[\r\n]+/g, " ").replace(/\bdelete token\b/g, "delete code")}`);
    }
  }

  const dir = binDir(PKG);
  if (o.openh264) {
    try {
      const lines = await openh264Switch(o.openh264, { env: process.env, home: HOME, renderer: dir ? renderer(dir) : null });
      if (o.json) {
        return emitJson({
          command: "openh264",
          action: o.openh264,
          lines,
          notice: lines.includes(CISCO_NOTICE) ? CISCO_NOTICE : null,
        });
      }
      return void console.log(lines.join("\n"));
    } catch (e) {
      fail(`could not switch Cisco's OpenH264 ${o.openh264}: ${e.message}`);
    }
  }
  if (!dir && !SUPPORTED.includes(PLATFORM)) fail(`while you were away doesn't run on ${platformName(PLATFORM)} yet. It runs on ${supportedNames()}.`);
  if (!dir) fail(`the binaries for ${platformName(PLATFORM)} are missing: npm left out ${platformPackage(PLATFORM)}, an optional dependency. Run npx wywa again with optional dependencies allowed (no omit=optional in npm's config).`);
  if (o.exportPath) {
    const engine = bin(dir, "wrapped");
    try {
      await exportScan(engine, o, o.exportPath);
      if (o.exportPath !== "-") {
        let bytes = null;
        let sizeNote = "";
        try {
          bytes = statSync(o.exportPath).size;
          const sizeStr = bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
          sizeNote = `${sizeStr}, `;
        } catch {}
        if (o.json) {
          return emitJson({
            command: "export",
            export: { path: resolve(o.exportPath), bytes, private: true },
          });
        }
        const shown = tilde(o.exportPath);
        console.log(`Wrote ${shown} (${sizeNote}private: keep it like your data file).`);
        console.log(`Merge it on another machine with --import ${shown} --export-salt <hex>.`);
      }
      return;
    } catch (e) {
      return fail(e.message, e.exitCode || 1);
    }
  }
  const runTty = tty && !o.json;
  const runInteractive = interactive && !o.json;

  let recapFile = o.recap;
  let recap = recapFile ? readRecap(recapFile) : null;
  let homes = !recapFile ? findHomes(o, HOME) : null;
  const hasPi = Boolean(homes?.pi?.length || recap?.sources?.some((s) => s.id === "pi"));
  const r = renderer(dir);
  const year = Number((recap?.period?.to ?? o.to).slice(0, 4));
  const outDir = o.outDir ?? (o.insights && o.recap ? dirname(o.recap) : defaultOutDir(year));
  const pageFile = join(outDir, "story.html");
  const templateFile = join(PKG, "page", "story.html");
  const browser = !o.serve && o.open && canOpenBrowser();
  let output;
  const startOutput = () => output ??= startShareRun(outDir, year).catch((e) => fail(e.message, e.exitCode || 1, { errorCode: e.code }));
  if (existsSync(outDir)) startOutput();
  const shareSlot = {
    dir: tilde(outDir), clip: "pending", linksEnabled, interactive: runInteractive,
    terminalRun: linksEnabled && runInteractive ? randomUUID() : undefined,
  };
  let template, scanned;
  let evidenceFor;
  let hostSummary = null;
  let hostFetchMs = null;
  /** True once a host was retried in the foreground: its time then includes the person answering ssh. */
  let hostPrompted = false;
  let localScanMs = null;
  let readWallMs = null;
  let pageReady = false;
  let summaryShown = false;
  let smarterSaid = false;
  /** Agent notes' one line in the summary: said once the agents are done, or at quit with what they left. */
  function saySmarter(quitting = false) {
    const line = summaryShown && !smarterSaid ? agent.summary(quitting) : null;
    if (!line || (!line.final && !quitting)) return;
    smarterSaid = true;
    if (quitting) say(`  ${muted("Agent notes")}  ${line.text}`);
    else afterPrompt(() => {
      if (stopping) return;
      say("");
      say(`  ${muted("Agent notes")}  ${line.text}`);
    });
  }
  let readingHandoff;
  let syncLiveStatus = () => {};
  const agent = smarterMode(o, HOME, () => {
    if (pageReady) writeStory();
    saySmarter();
    syncLiveStatus();
  }, interrupt, { hasPi });
  stopAgent = agent.discard;
  const codecAbort = new AbortController();
  stopCodec = () => codecAbort.abort();
  let resolveCodecGate;
  const deferCodec = Boolean(o.hosts.length || (o.here && runInteractive && !o.serve));
  const codecGate = deferCodec ? new Promise((res) => { resolveCodecGate = res; }) : Promise.resolve();
  let resolveCodecReady;
  const codecReady = process.platform === "linux" && !deferCodec && runInteractive
    ? new Promise((res) => { resolveCodecReady = res; })
    : Promise.resolve();
  const codec = process.platform === "linux"
    ? Promise.all([codecGate, agent.offerReady]).then(() => {
        if (stopping || codecAbort.signal.aborted) {
          resolveCodecReady?.();
          return { path: null, why: null };
        }
        return openh264For({
          o,
          renderer: r,
          tty: runTty,
          interactive: runInteractive,
          env: process.env,
          home: HOME,
          pkgRoot: PKG,
          second: () => agent.askedFirstQuestion(),
          interrupt,
          signal: codecAbort.signal,
          onReady: () => resolveCodecReady?.(),
        });
      }).catch((e) => {
        resolveCodecReady?.();
        return { path: null, why: `Cisco's OpenH264 could not be set up: ${e.message}.` };
      })
    : null;
  const promptsReady = Promise.all([agent.offerReady, codecReady]);
  function writeStory() {
    writePage(template, { recap, recapIdentity: agent.recapIdentity(), share: shareSlot, reading: readingHandoff, insights: agent.slot() }, pageFile);
  }

  const elapsedSecs = (ms) => `${Math.max(0, Math.round((Number(ms) || 0) / 1000))} s`;
  if (!recapFile) {
    if (homeCount(homes) && browser && !(o.here && interactive)) {
      template = readTemplate(templateFile);
      const counts = { claude: homes.claude.length, codex: homes.codex.length, pi: homes.pi.length, t3: homes.t3 ? 1 : 0 };
      await startOutput();
      readingPage = openReadingPage(template, pageFile, counts, READING_HEARTBEAT_MS);
    }
    await output;
    const t0 = Date.now();
    const runSalt = o.hosts.length ? (o.exportSalt ?? randomBytes(16).toString("hex")) : o.exportSalt;
    const engine = bin(dir, "wrapped");
    if (o.hosts.length) {
      try {
        validateHostPackage(process.env.WYWO_HOST_PACKAGE);
      } catch (e) {
        return fail(e.message, 2);
      }
      const readStart = Date.now();
      const { fromMs, toMs } = o.fromMs !== null ? { fromMs: o.fromMs, toMs: o.toMs } : enginePeriodMs(engine, o.from, o.to, o.tz);
      hostTempDir = mkdtempSync(join(tmpdir(), "wywo-hosts-"));
      const hostLabel = o.hosts.length === 1 ? o.hosts[0] : `${o.hosts.length} machines`;
      if (!runTty) progress(`reading this machine and ${hostLabel} over SSH…`);
      if (runTty) status.set(() => formatLiveLine(muted(`Reading this machine and ${hostLabel} over SSH · ${elapsedSecs(Date.now() - readStart)}`)));
      // The same resolved window the hosts get, so an exact-window export always matches the scan it merges into.
      const activeScan = startScan(engine, { ...o, fromMs, toMs }, {
        yieldToBrowser: false,
        imports: o.imports,
        importsStdin: true,
        salt: runSalt,
      });
      const hostStart = Date.now();
      const hostAbort = new AbortController();
      activeScan.done.then((r) => {
        if (!r.ok && !stopping) hostAbort.abort();
      });
      let fetched;
      try {
        fetched = await fetchAllHosts({
          hosts: o.hosts,
          version: pkgVersion,
          from: o.from,
          to: o.to,
          fromMs,
          toMs,
          salt: runSalt,
          tempDir: hostTempDir,
          engineBin: null,
          interactive: runInteractive,
          onHostReady: (seq, file) => activeScan.addImport(seq, file),
          runInteractive: (fn) => withPrompt(() => withForegroundInput(async () => {
            hostPrompted = true;
            status.clear();
            const restore = saveStty();
            restoreHostTerminal = restore;
            try {
              return await fn();
            } finally {
              restore();
              if (!stopping) restoreHostTerminal = null;
            }
          })),
          onInteractiveHost: (host) => {
            sayBannerOnce();
            const cleanHost = sanitizeHostReason(host);
            say(`  ${plain(cleanHost.padEnd(10))} ${muted("SSH needs you to answer a question (one host at a time):")}`);
          },
          shouldStop: () => stopping,
          signal: hostAbort.signal,
        });
      } catch (e) {
        activeScan.endImports();
        cleanupHostTempDir();
        return fail(e.message, e.exitCode || 1);
      }
      hostFetchMs = Date.now() - hostStart;
      activeScan.endImports();
      if (stopping) {
        cleanupHostTempDir();
        return;
      }
      if (fetched.interrupted) {
        await interrupt(130);
        return;
      }
      if (runTty) status.set(() => formatLiveLine(muted(`Reading your agents' history · ${elapsedSecs(Date.now() - readStart)}`)));
      let scanRes;
      try {
        scanRes = await activeScan.done;
      } finally {
        cleanupHostTempDir();
      }
      readWallMs = Date.now() - readStart;
      if (stopping) return;
      status.clear();
      const skippedMap = scanRes.skippedImports ?? new Map();
      const finalResults = fetched.results.map((res) => {
        if (res.ok && skippedMap.has(res.file)) {
          const raw = sanitizeHostReason(skippedMap.get(res.file));
          const plainMsg = /export schema version \d+ is not supported/i.test(raw)
            ? "it runs a different wywa version"
            : raw;
          return {
            host: res.host,
            ok: false,
            kind: "invalid-export",
            retryable: false,
            reason: plainMsg,
            rawReason: raw,
            hint: null,
          };
        }
        return res;
      });
      const finalFailed = finalResults.filter((r) => !r.ok && r.kind !== "aborted");
      const visibleHosts = finalResults.filter((r) => r.kind !== "aborted");
      const hostCol = Math.max(10, ...visibleHosts.map((r) => sanitizeHostReason(r.host).length + 1));
      const hostIndent = " ".repeat(2 + hostCol);
      const hostBodyWidth = Math.max(30, (process.stdout.columns || 80) - (2 + hostCol));
      if (runTty && visibleHosts.length) sayBannerOnce();
      for (const res of visibleHosts) {
        const cleanHost = sanitizeHostReason(res.host);
        if (res.ok) {
          if (runTty) {
            const elapsed = Number.isFinite(res.elapsedMs) ? secs(res.elapsedMs) : null;
            const note = !res.interactiveRetry && res.elapsedMs >= 10_000
              ? `${elapsed}; first time there fetches wywa`
              : elapsed;
            const noteLines = wrapLines(note ? `read (${note})` : "read", hostBodyWidth);
            say(`  ${plain(cleanHost.padEnd(hostCol))}${muted(noteLines[0])}`);
            for (const extra of noteLines.slice(1)) say(`${hostIndent}${muted(extra)}`);
          }
          continue;
        }
        const cleanReason = sanitizeHostReason(res.reason);
        const cleanRaw = res.rawReason ? sanitizeHostReason(res.rawReason) : "";
        const cleanHint = res.hint ? sanitizeHostHint(res.hint) : "";
        if (runTty) {
          const reasonLines = wrapLines(`skipped: ${cleanReason}`, hostBodyWidth);
          const firstReason = reasonLines[0].startsWith("skipped: ")
            ? `${alert("skipped:")} ${plain(reasonLines[0].slice("skipped: ".length))}`
            : plain(reasonLines[0]);
          say(`  ${plain(cleanHost.padEnd(hostCol))}${firstReason}`);
          for (const extra of reasonLines.slice(1)) say(`${hostIndent}${plain(extra)}`);
          if (o.verbose && cleanRaw && cleanRaw !== cleanReason) {
            for (const l of wrapLines(cleanRaw, hostBodyWidth)) say(`${hostIndent}${muted(l)}`);
          }
          if (cleanHint) {
            const cmdSplit = cleanHint.match(/^(.*:\s+)(npx wywa\b.*)$/);
            const hintParts = cmdSplit && cleanHint.length > hostBodyWidth
              ? [...wrapLines(cmdSplit[1].trimEnd(), hostBodyWidth), cmdSplit[2]]
              : wrapLines(cleanHint, hostBodyWidth);
            for (const l of hintParts) say(`${hostIndent}${muted(l)}`);
          }
        } else if (!o.json) {
          process.stderr.write(`wywa: ${cleanHost} skipped: ${cleanReason}\n`);
          if (o.verbose && cleanRaw && cleanRaw !== cleanReason) {
            process.stderr.write(`      ${cleanRaw}\n`);
          }
          if (cleanHint) process.stderr.write(`      ${cleanHint}\n`);
        }
      }
      if (!scanRes.ok) {
        return fail(scanRes.error.message, scanRes.error.exitCode || 1);
      }
      ({ recap, json: scanned } = scanRes);
      localScanMs = Math.min(scanRes.localScanMs ?? recap.engine?.scanMs ?? recap.engine?.scan_ms ?? readWallMs, readWallMs);
      hostSummary = {
        requested: finalResults.length,
        succeeded: finalResults.length - finalFailed.length,
        failed: finalFailed.length,
        results: finalResults,
      };
      agent.allowOffer();
      resolveCodecGate?.();
    } else {
      agent.allowOffer();
      resolveCodecGate?.();
      if (!runTty) progress("reading history…");
      let scanDone = false;
      if (runTty) {
        promptsReady.then(() => {
          if (!scanDone && !stopping) status.set(() => formatLiveLine(muted(`Reading your agents' history · ${elapsedSecs(Date.now() - t0)}`)));
        });
      }
      try {
        ({ recap, json: scanned } = await scan(engine, o, { yieldToBrowser: false, imports: o.imports, salt: runSalt }));
      } catch (e) {
        scanDone = true;
        return fail(e.message, e.exitCode || 1);
      }
      scanDone = true;
      if (stopping) return;
      status.clear();
    }
    // Each agent reads only sessions recorded under the home its own call uses, scanned apart from the recap's.
    const own = { claude: agentHome("claude", process.env, HOME), codex: agentHome("codex", process.env, HOME) };
    const samples = new Map();
    evidenceFor = async (agents) => {
      const key = [...agents].sort().join(",");
      if (!samples.has(key)) {
        samples.set(key, evidenceScan(engine, o, agents, own, { piRoute: agent.piRoute(), pi: homes.pi }).then((data) => ({ sample: data.sample, dossiers: data.dossiers }), () => ({ sample: [], dossiers: {} })));
      }
      return samples.get(key);
    };
  }
  const f = facts(recap);
  if (f.prompts === 0 && f.sessions === 0) {
    agent.discard();
    codecAbort.abort();
    const grace = finishReading("failed");
    const periodLabel = `${o.from} to ${o.to}`;
    const prevYear = Number(o.to.slice(0, 4)) - 1;
    const noHistoryNext = o.customPeriod
      ? [
          { say: "Try the default period (this year so far) without --from or --to.", command: "npx wywa" },
          { say: "Or point to another agent folder if yours is kept elsewhere.", command: "npx wywa --claude-dir <folder>" },
        ]
      : [
          { say: "Point to another agent folder if yours is kept elsewhere.", command: "npx wywa --claude-dir <folder>" },
          { say: "Or try last year.", command: `npx wywa --from ${prevYear}-01-01` },
        ];
    if (recapFile) return fail("the recap has no coding-agent activity", 3, { errorCode: "no_history", next: noHistoryNext });
    if (o.json) {
      return fail(`no coding-agent history found for ${periodLabel}`, 3, { errorCode: "no_history", next: noHistoryNext });
    }
    if (runTty) {
      say(`  No coding-agent history found for ${periodLabel}.`);
      say("");
      for (const line of wrapLines(`wywa looked in ${searchedPaths(o, homes, HOME).map(tilde).join(", ")}.`, 76)) {
        say(`  ${muted(line)}`);
      }
      if (o.customPeriod) {
        say(`  ${muted("Try this year so far:")}        ${key("npx wywa")}`);
        say(`  ${muted("If yours is kept elsewhere:")}  ${key("npx wywa --claude-dir <folder>")}`);
      } else {
        say(`  ${muted("If yours is kept elsewhere:")}  ${key("npx wywa --claude-dir <folder>")}`);
        say(`  ${muted("Or try last year:")}            ${key(`npx wywa --from ${prevYear}-01-01`)}`);
      }
    } else {
      process.stderr.write(`wywa: no coding-agent history found for ${periodLabel}\n`);
      if (o.customPeriod) {
        process.stderr.write("      Drop --from/--to to try the default period, or pass --claude-dir <folder> if yours is kept elsewhere.\n");
      } else {
        process.stderr.write(`      Try --from ${prevYear}-01-01 for last year, or --claude-dir <folder> if yours is kept elsewhere.\n`);
      }
    }
    if (grace) await grace;
    process.exitCode = 3;
    return;
  }
  readingPage?.stop();
  const files = await startOutput();
  template ??= readTemplate(templateFile);
  const factsFiles = agent.attach(recap, { sample: [], dossiers: {} }, outDir, evidenceFor);
  const storedRecap = join(outDir, "recap.json");
  if (!recapFile || (resolve(recapFile) !== resolve(storedRecap) && lstatSync(storedRecap, { throwIfNoEntry: false }))) {
    writeRecap(storedRecap, scanned ?? JSON.stringify(recap, null, 2) + "\n");
    recapFile = storedRecap;
  }
  await clearShareFiles(outDir, files);
  const share = {
    cards: null,
    cardsOk: false,
    clips: new Map(),
    get clip() { return this.clips.get("feed") ?? this.clips.get("vertical"); },
    unavailableClips: new Map(),
    get clipNone() {
      if (!this.unavailableClips.size) return null;
      const reasons = new Set(Array.from(this.unavailableClips.values(), ({ detail }) => detail));
      if (!this.clips.size && !this.clipErrors.length && reasons.size === 1) return reasons.values().next().value;
      return Array.from(this.unavailableClips, ([label, { detail }]) => `${label}: ${detail}`).join(" / ");
    },
    clipErrors: [],
    startedAt: 0,
    done: false,
  };
  const post = postText(f);
  const links = postLinks(recap, files.wide);
  let previewConsent = null;
  const setPreviewConsent = (val) => {
    previewConsent = val;
    shareSlot.previewConsent = val;
    if (pageReady) {
      try { writeStory(); } catch {}
    }
  };
  const compose = async (to, { allowPreview = true } = {}) => {
    const url = share.cardsOk ? await links.url({ allowPreview }) : null;
    const text = url ? `${post}\n${url}` : post;
    return { url, text, target: composeUrls(text)[to] };
  };
  if (shareSlot.terminalRun) {
    postHandoff = await startPostHandoff(pageKeys.postToken, async (to, { preview } = {}) => {
      let allowPreview = false;
      if (previewConsent === false) {
        allowPreview = false;
      } else if (preview === "0") {
        setPreviewConsent(false);
        allowPreview = false;
      } else if (preview === "1") {
        setPreviewConsent(true);
        allowPreview = true;
      } else {
        allowPreview = previewConsent === true;
      }
      const { url, target } = await compose(to, { allowPreview });
      if (!stopping && !url && share.cardsOk && await copyImage(files.wide)) say(`  ${dim("Card copied. Paste it into the post.")}`);
      return target;
    }).catch(() => null);
    if (stopping) return postHandoff?.close();
    shareSlot.postPort = postHandoff?.port;
    shareSlot.terminalUntil = Date.now() + 3 * TERMINAL_HEARTBEAT_MS;
  }
  readingHandoff = readingPage?.handoff;
  writeStory();
  pageReady = true;
  storySavedOutDir = outDir;
  const opening = readingPage?.opening;
  readingPage = null;

  let score = null;
  let scorePromise = null;
  let settleInterruptedShare = writeStory;
  cleanInterrupt = () => {
    dropScore(score);
    score = null;
    dropScoreTemps(outDir);
    dropRenderTemps(files);
    shareSlot.interactive = false;
    delete shareSlot.postPort;
    try { settleInterruptedShare(); } catch {}
  };
  const scoreFor = (cues) => {
    if (score) return Promise.resolve(score);
    if (!scorePromise) {
      scorePromise = (async () => {
        const timings = await cues();
        if (stopping) return null;
        const built = await makeScore(PKG, recapFile, timings, outDir);
        if (stopping) {
          dropScore(built);
          return null;
        }
        score = built;
        return built;
      })().finally(() => {
        scorePromise = null;
      });
    }
    return scorePromise;
  };
  const playHereWithScore = async () => {
    agent.skipOffer();
    const wav = await scoreFor(() => r.cues().catch(() => []));
    if (!stopping) return playHere(r.player(wav), recapFile);
  };
  let tsInfo = null;
  let tsChecked = false;
  const getTailscale = () => {
    if (!tsChecked) {
      tsChecked = true;
      tsInfo = detectTailscale();
    }
    return tsInfo;
  };
  const serveToken = generateToken();
  const startServing = async (mode) => {
    if (mode === "tailnet") {
      const ts = getTailscale();
      if (!ts) throw new Error("Tailscale is not running or has no tailnet IP on this machine.");
      return startStoryServer({
        bind: ts.ip,
        displayHost: ts.dnsName || ts.ip,
        token: serveToken,
        getPage: () => readFileSync(pageFile, "utf8"),
      });
    }
    return startStoryServer({
      bind: "127.0.0.1",
      token: serveToken,
      getPage: () => readFileSync(pageFile, "utf8"),
    });
  };
  let where = "written";
  let canPlayHere = false;
  if (o.here && runInteractive && !o.serve) {
    const played = await playHereWithScore();
    resolveCodecGate?.();
    if (stopping) return;
    if (played === "played") where = "played";
    else if (played === "cannot") say(`  ${dim(`This terminal cannot draw images${browser ? ", so the story opens in your browser" : o.open ? ", so wywa serves the story locally" : ""}.`)}`);
  }
  const machinesN = recap.engine?.machines ?? 1;
  const fmtDur = (ms) => (ms < 1000 ? `${Math.round(ms)} ms` : secs(ms));
  const scanWallMs = readWallMs ?? Math.max(0, Date.now() - runStart);
  const hasHostSplit = !o.recap && readWallMs !== null && hostFetchMs !== null && localScanMs !== null && (hostSummary?.succeeded ?? 0) > 0;
  const hostSucceededPrompted = Boolean(hostSummary?.results?.some((r) => r.ok && r.interactiveRetry));
  const readSummary = o.recap
    ? `from your saved data file${shortDateWithYear(recap.generatedAt) ? `, ${shortDateWithYear(recap.generatedAt)}` : ""}`
    : hasHostSplit
      ? `read in ${fmtDur(readWallMs)} (this machine ${fmtDur(localScanMs)}, other ${hostSummary.succeeded === 1 ? "machine" : "machines"} ${fmtDur(hostFetchMs)}${hostSucceededPrompted ? " incl. SSH sign-in" : ""})`
      : `read in ${fmtDur(scanWallMs)}`;
  const sources = sourceNamesOf(recap);
  const count = [
    `${n(f.prompts)} prompts`,
    `${n(f.sessions)} sessions`,
    machinesN > 1 ? `${machinesN} machines` : null,
    sources.length ? sources.join(", ") : null,
    readSummary,
  ].filter(Boolean);
  if (!runTty && !o.recap) progress(`read ${n(f.sessions)} ${f.sessions === 1 ? "session" : "sessions"} in ${fmtDur(scanWallMs)}`);

  let resolveProbeDone;
  const probeDone = new Promise((res) => (resolveProbeDone = res));
  const settleShare = () => {
    try {
      shareSlot.clip = share.clip ? "made" : "none";
      shareSlot.cards = share.cardsOk ? "made" : "none";
      writeStory();
    } catch {}
  };
  settleInterruptedShare = settleShare;

  async function renderClip(target, lib) {
    try {
      await r.clip(recapFile, score, target, lib?.path);
      share.clips.set(target.shape, target.path);
    } catch (e) {
      if (stopping) return;
      const label = target.shape === "feed" ? "4:5" : "vertical";
      if (e.code === CLIP_UNAVAILABLE) {
        const why = lib?.path ? `Cisco's OpenH264 in ${tilde(dirname(lib.path))} could not make the clip on this machine. --verbose shows the renderer's reason.` : lib?.why;
        share.unavailableClips.set(label, { detail: why ?? e.message, rendererReason: why ? e.message : null });
      } else share.clipErrors.push(`${label}: ${e.message}`);
    }
  }

  async function renderShare(codec) {
    if (where === "opened") await new Promise((res) => setTimeout(res, FIRST_FRAME_GRACE_MS));
    if (stopping) return;
    share.startedAt = Date.now();
    try {
      share.cards = await r.cards(recapFile, files);
      share.cardsOk = true;
    } catch (e) {
      share.cardsError = e.message;
    }
    if (stopping) return;
    try {
      await scoreFor(() => r.cues());
      if (stopping) return;
      const lib = await codec;
      const clips = lib?.why && !lib.path ? files.clips.slice(0, 1) : files.clips;
      for (const target of clips) {
        if (stopping) return;
        await renderClip(target, lib);
      }
    } catch (e) {
      if (!stopping) share.clipErrors.push(e.message);
    } finally {
      await probeDone;
      if (!canPlayHere) {
        dropScore(score);
        score = null;
      }
    }
    if (stopping) return;
    share.done = true;
    shareFilesFinished = true;
    shareWorkComplete = true;
    settleShare();
  }

  const wantServe = Boolean(o.serve) || (where !== "played" && !browser && runInteractive && o.open);
  let confirmedPeer = null;
  if (where !== "played" && wantServe) {
    try {
      const ts = overSsh() ? getTailscale() : null;
      confirmedPeer = overSsh() ? confirmedTailnetPeer(ts) : null;
      if (o.serve) {
        storyServer = await startServing(o.serve);
      } else if (confirmedPeer) {
        try {
          storyServer = await startServing("tailnet");
        } catch {
          storyServer = await startServing("loopback");
        }
      } else {
        storyServer = await startServing("loopback");
      }
      updateShareLock(outDir, { servingMode: storyServer.mode, servingUntil: null });
      where = "served";
    } catch (e) {
      return fail(e.message);
    }
    if (stopping) return;
  } else if (where !== "played" && o.open) {
    const opened = opening ? await opening : browser && (await openFile(pageFile));
    if (stopping) return;
    if (opened) where = "opened";
    else if (!o.here && runInteractive && (await playHereWithScore()) === "played") where = "played";
  }
  if (stopping) return;
  if (!runTty) progress("making clip and cards…");
  const rendering = renderShare(codec);

  const mergedRemote = machinesN > 1 || Boolean(hostSummary?.failed);
  if (runInteractive) await promptsReady;
  if (stopping) {
    resolveProbeDone();
    return;
  }
  if (where === "served" && overSsh() && runInteractive && !o.here) {
    canPlayHere = await probeImages(r.probe());
  }
  resolveProbeDone();
  if (stopping) return;
  const wrapHeadline = (text) => {
    if (text.length <= 62) return [text];
    const idx = text.lastIndexOf(", ", 62);
    if (idx > 20) return [text.slice(0, idx + 1), text.slice(idx + 2)];
    return [text];
  };
  const scpPath = (absPath) => {
    if (!HOME || !isAbsolute(absPath)) return absPath;
    const rel = relative(HOME, absPath);
    if (!rel || isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) return absPath;
    return rel.split(sep).join("/");
  };
  const sshCopyTarget = confirmedPeer ? confirmedPeer.selfName : null;
  const scpFor = (absPath) => sshScpCommand({ host: sshCopyTarget, path: scpPath(absPath) });
  if (runTty) afterPrompt(() => {
    if (stopping) return;
    say("");
    const headline = postHeadline(f, f.lead);
    const headlineLines = wrapHeadline(headline);
    say(`  ${accent(`✦ ${headlineLines[0]}`)}`);
    for (const extra of headlineLines.slice(1)) say(`    ${accent(extra)}`);
    if (f.archetype) say(`    ${plain(`Constellation: ${f.archetype}`)}`);
    say("");
    const countSegments = [
      { text: `${n(f.prompts)} prompts`, rendered: `${plain(n(f.prompts))} ${muted("prompts")}` },
      { text: `${n(f.sessions)} sessions`, rendered: `${plain(n(f.sessions))} ${muted("sessions")}` },
      machinesN > 1 ? { text: `${machinesN} machines`, rendered: plain(`${machinesN} machines`) } : null,
      sources.length ? { list: sources.map((s) => ({ text: s, rendered: muted(s) })) } : null,
      !hasHostSplit ? { text: readSummary, rendered: muted(readSummary) } : null,
    ].filter(Boolean);
    for (const line of wrapSegments(countSegments)) say(line);
    if (hasHostSplit) {
      const splitCols = Math.max(40, (process.stdout.columns || 80) - 4);
      const splitLines = wrapLines(readSummary, splitCols);
      for (const l of splitLines) say(`    ${muted(l)}`);
    }
    if (mergedRemote && hostSummary?.failed && hostSummary.succeeded === 0) {
      const who = hostSummary.requested === 1 ? "That machine could not be read" : hostSummary.requested === 2 ? "Neither machine could be read" : "None of those machines could be read";
      say(`  ${muted(`${who}, so this story covers this machine only.`)}`);
    }
    say("");
    if (where === "opened") {
      say(`  ${plain("Your story is open in your browser.")}`);
    } else if (where === "played") {
      say(`  ${plain("Your story played in this terminal.")}`);
    } else if (storyServer && tty) {
      if (storyServer.mode === "tailnet") {
        say(`  ${muted("Shared with your Tailscale devices only. Open on your laptop:")}`);
        say(`  ${hyperlink(storyServer.url, key(storyServer.url))}`);
        say(`  ${muted("It stops when you press q.")}`);
        if (overSsh() && !hasAutoPortForward()) {
          const sshTarget = confirmedPeer ? confirmedPeer.selfName : null;
          const fallbackTunnel = sshTunnelCommand({
            port: storyServer.port,
            host: sshTarget,
            targetIp: storyServer.bind,
          });
          const localUrl = `http://127.0.0.1:${storyServer.port}/?t=${storyServer.token}`;
          say("");
          say(`  ${muted("Or, if your laptop isn't on Tailscale:")}`);
          sayLabeled("SSH", [
            key(fallbackTunnel),
            muted("(or use the name you normally SSH here with), then open"),
            hyperlink(localUrl, key(localUrl)),
          ], { width: 11 });
          sayLabeled("Copy", [
            key(scpFor(pageFile)),
            muted("then open story.html (it works offline)"),
          ], { width: 11 });
        }
      } else if (overSsh() && !hasAutoPortForward()) {
        const ts = interactive || sshFromTailnet() ? getTailscale() : null;
        const machineName = sanitizePeerField(ts?.hostName || hostname() || "this machine") || "this machine";
        const ways = ts ? "Three" : "Two";
        say(`  ${plain(`Your story is ready on ${machineName}. ${ways} ways to watch it from your laptop:`)}`);
        say("");
        if (ts) {
          sayLabeled("Tailscale", muted("press t to share it with your Tailscale devices only"), { width: 11 });
          say("");
        }
        const sshTarget = confirmedPeer ? confirmedPeer.selfName : null;
        const tunnelCmd = sshTunnelCommand({ port: storyServer.port, host: sshTarget });
        const sshLines = [
          muted("run this on your laptop and leave it open"),
          muted("(or use the name you normally SSH here with):"),
          key(tunnelCmd),
          muted("then open"),
          hyperlink(storyServer.url, key(storyServer.url)),
        ];
        sayLabeled("SSH", sshLines, { width: 11 });
        say("");
        sayLabeled("Copy", [
          key(sshScpCommand({ host: sshTarget, path: scpPath(pageFile) })),
          muted("then open story.html (it works offline)"),
        ], { width: 11 });
      } else {
        say(`  ${plain("Your story is ready. Open in your browser:")}`);
        say(`  ${hyperlink(storyServer.url, key(storyServer.url))}`);
      }
      if (canPlayHere) {
        say("");
        sayLabeled("Here", muted("press p to play the clip in this terminal instead"), { width: 11 });
      }
    } else {
      say(`  ${muted("Your story is ready:")} ${fileLink(pageFile, key(tilde(pageFile)))}`);
    }
    for (const file of factsFiles) sayLabeled("Facts", fileLink(file, key(tilde(file))));
    summaryShown = true;
    saySmarter();
    if (f.claudeKeepsDays) {
      const since = f.agentWorkSince ? `Agent work starts ${f.agentWorkSince}: ` : "";
      say("");
      say(`  ${dim(`${since}Claude Code keeps ${f.claudeKeepsDays} days of it. Set "cleanupPeriodDays": 365 in ~/.claude/settings.json to keep next year whole.`)}`);
    }
  });

  if (!runInteractive) {
    await rendering;
    if (stopping) return;
    await agent.done();
    const serveStopsAt = storyServer ? Date.now() + o.serveTimeout * 1000 : null;
    if (storyServer) updateShareLock(outDir, { servingMode: storyServer.mode, servingUntil: serveStopsAt });
    const ts = storyServer || overSsh() ? getTailscale() : null;
    const confirmed = overSsh() ? (confirmedPeer ?? confirmedTailnetPeer(ts)) : null;
    const sshTarget = confirmed ? confirmed.selfName : null;
    const needsTunnel = Boolean(storyServer && storyServer.mode === "loopback" && overSsh() && !hasAutoPortForward());
    const tunnelCmd = needsTunnel ? sshTunnelCommand({ port: storyServer.port, host: sshTarget }) : null;
    let linkResult = null;
    let linkFailed = null;
    if (o.link && !o.yes) {
      const why = linksEnabled ? "--link lists what would upload and asks first, so it needs a terminal (or pass --link --yes)." : LINKS_OFF;
      linkFailed = `${why} Nothing was uploaded.`;
      if (!o.json) process.stderr.write(`wywa: ${linkFailed}\n`);
      process.exitCode = 1;
    } else if (o.link && o.yes) {
      if (!linksEnabled) {
        linkFailed = `${LINKS_OFF} Nothing was uploaded.`;
        if (!o.json) process.stderr.write(`wywa: ${linkFailed}\n`);
        process.exitCode = 1;
      } else if (!share.clip && share.clipNone) {
        linkFailed = "A link needs the clip, and this machine made none. Nothing was uploaded.";
        if (!o.json) process.stderr.write(`wywa: ${linkFailed}\n`);
        process.exitCode = 1;
      } else if (!share.clip || !share.cardsOk) {
        linkFailed = "The share files are incomplete, so there is nothing to link.";
        if (!o.json) process.stderr.write(`wywa: ${linkFailed}\n`);
        process.exitCode = 1;
      } else {
        let still;
        let pendingDeleteCmd = null;
        try {
          const shape = files.clips.find((c) => c.path === share.clip).shape;
          still = await r.still(recapFile, files, shape).catch((e) => {
            throw new Error(`the clip's first frame could not be made (${e.message}). Nothing was uploaded`);
          });
          const created = await makeLink(
            { clip: share.clip, still, wide: files.wide, story: files.story, feed: files.feed },
            recap,
            {
              yes: true,
              plain: !runTty,
              quiet: o.json || !runTty,
              onRefused: (reason) => {
                linkFailed = reason;
                if (!o.json && !runTty) process.stderr.write(`wywa: ${reason}\n`);
              },
              onBeforeCommit: ({ url, deleteToken }) => {
                pendingDeleteCmd = `npx wywa --delete ${url} ${deleteToken}`;
              },
            },
          );
          if (created) linkResult = { url: created.url, delete_command: `npx wywa --delete ${created.url} ${created.deleteToken}` };
          else process.exitCode = 1;
        } catch (e) {
          linkFailed = `The link failed: ${e.message}`;
          if (!o.json) {
            process.stderr.write(`wywa: ${linkFailed}\n`);
            if (e.stage === "commit") {
              const outcome = e.cleanup === "deleted"
                ? "The link was removed."
                : e.commitRejected || e.cleanup === "absent"
                  ? "No link was published."
                  : pendingDeleteCmd
                    ? `Cleanup could not be confirmed; if the link went live, run ${pendingDeleteCmd} once you're back online.`
                    : "Cleanup could not be confirmed; if the link went live, run the delete command above once you're back online.";
              process.stderr.write(`wywa: ${outcome}\n`);
            }
          }
          process.exitCode = 1;
        } finally {
          dropStill(still);
        }
      }
    }
    const agentSummary = agent.summary();
    const agentNotesStatus = agentSummary?.text ?? "off";
    if (o.json) {
      const shareErrors = [share.cardsError, ...share.clipErrors].filter(Boolean);
      if (shareErrors.length || linkFailed) process.exitCode = 1;
      const doc = buildJsonResult({
        version: pkgVersion,
        elapsedMs: Date.now() - runStart,
        period: { from: recap.period?.from ?? o.from, to: recap.period?.to ?? o.to, tz: o.tz ?? detectLocalTimezone() ?? null },
        outDir,
        pageFile,
        recapFile,
        factsFiles,
        where,
        storyServer,
        serveStopsAt,
        serveTimeout: o.serveTimeout,
        tunnelCmd,
        overSsh: overSsh(),
        sshTarget,
        scpRelPath: scpPath(pageFile),
        ts,
        share,
        hostSummary,
        agentNotesStatus,
        facts: f,
        sources,
        post,
        includeNumbers: o.numbers,
        linkResult,
      });
      if (linkFailed) doc.warnings.push({ code: "link_failed", message: linkFailed });
      if (linkFailed || shareErrors.length) {
        const errorNext = o.link && !o.yes && linksEnabled
          ? [{ say: "Run with --yes to upload without a terminal.", command: "npx wywa --link --yes" }]
          : [];
        doc.ok = false;
        doc.error = {
          code: linkFailed ? "link_failed" : "share_files_failed",
          message: linkFailed || shareErrors.join("; "),
          next: errorNext,
        };
      }
      jsonEmitted = true;
      process.stdout.write(JSON.stringify(doc, null, 2) + "\n");
    } else if (!runTty) {
      process.stdout.write(formatRelayOutput({
        elapsedMs: Date.now() - runStart,
        outDir,
        pageFile,
        recapFile,
        factsFiles,
        where,
        storyServer,
        serveStopsAt,
        serveTimeout: o.serveTimeout,
        tunnelCmd,
        overSsh: overSsh(),
        sshTarget,
        scpRelPath: scpPath(pageFile),
        ts,
        share,
        hostSummary,
        facts: f,
        countLine: count.join(" · "),
        post,
        includeNumbers: o.numbers,
        linkResult,
      }));
      if (share.clipNone) process.stderr.write(`wywa: no clip: ${share.clipNone}\n`);
      if (o.verbose) {
        for (const reason of rendererReasons(share)) process.stderr.write(`wywa: the renderer said: ${reason}\n`);
      }
      for (const error of [share.cardsError, ...share.clipErrors].filter(Boolean)) {
        process.stderr.write(`wywa: some share files failed: ${error}\n`);
        process.exitCode = 1;
      }
    } else {
      say("");
      sayFilesBlock(outDir, share, o.verbose);
      if (storyServer && serveStopsAt) {
        say(`  ${muted("Serve")}    ${muted(`serving until ${formatLocalTime(serveStopsAt)} (change with --serve-timeout SECS)`)}`);
      }
      saySmarter();
    }
    if (storyServer && !stopping) {
      const { clientGone } = await waitForServeEnd(serveStopsAt ?? Date.now() + o.serveTimeout * 1000);
      if (!stopping && storyServer) {
        const active = storyServer;
        storyServer = null;
        await active.close().catch(() => {});
        updateShareLock(outDir, null);
        if (!clientGone && !o.json) {
          try {
            if (runTty) say(`  ${muted("Stopped sharing the story.")}`);
            else process.stdout.write("Stopped sharing the story.\n");
          } catch {}
        }
      }
    }
    return;
  }

  if (stopping) return;
  const renewTerminal = () => {
    shareSlot.terminalUntil = Date.now() + 3 * TERMINAL_HEARTBEAT_MS;
    try { writeStory(); } catch {}
  };
  const heartbeat = shareSlot.terminalRun ? setInterval(renewTerminal, TERMINAL_HEARTBEAT_MS).unref() : null;
  if (heartbeat) renewTerminal();
  const serveControl = {
    canTailnet: () => Boolean(storyServer && storyServer.mode === "loopback" && tsInfo),
    async switchToTailnet() {
      if (!storyServer || storyServer.mode === "tailnet" || !tsInfo) return;
      try {
        const next = await startServing("tailnet");
        const prev = storyServer;
        storyServer = next;
        updateShareLock(outDir, { servingMode: storyServer.mode, servingUntil: null });
        await prev.close().catch(() => {});
        say(`  ${muted("Shared with your Tailscale devices only. Open on your laptop:")}`);
        say(`  ${hyperlink(storyServer.url, key(storyServer.url))}`);
        say(`  ${muted("It stops when you press q.")}`);
      } catch (e) {
        say(`  ${muted(`Could not serve on Tailscale: ${e.message}`)}`);
      }
    },
  };
  const openControl = {
    label: () => (overSsh() ? (storyServer ? "copy url" : "copy path") : "open the story"),
    async open() {
      if (overSsh()) {
        const target = storyServer?.url ?? pageFile;
        copyOsc52(target);
        const oscNote = "Sent to your terminal's clipboard (works if your terminal allows it).";
        if (storyServer?.mode === "tailnet") {
          say(`  ${muted(oscNote)}`);
          say(`  ${hyperlink(storyServer.url, key(storyServer.url))}`);
          say(`  ${muted("Paste it into your browser.")}`);
        } else if (storyServer?.mode === "loopback") {
          const hint = hasAutoPortForward()
            ? "Paste it into your browser."
            : "Run the SSH command above on your laptop, then paste the URL.";
          say(`  ${muted(oscNote)}`);
          say(`  ${hyperlink(storyServer.url, key(storyServer.url))}`);
          say(`  ${muted(hint)}`);
        } else {
          say(`  ${muted(oscNote)}`);
          say(`  ${key(tilde(pageFile))}`);
          say(`  ${muted("Copy that file to your computer to open it in a browser.")}`);
        }
        return;
      }
      const ok = storyServer ? await openUrl(storyServer.url) : await openFile(pageFile);
      if (ok) say(`  ${muted("Story opened in your browser.")}`);
      else say(`  ${muted("Could not open a browser. Open")} ${storyServer ? hyperlink(storyServer.url, key(storyServer.url)) : fileLink(pageFile, key(tilde(pageFile)))}`);
    },
  };
  const playHereControl = {
    canPlay: () => canPlayHere,
    play: () => playHereWithScore(),
  };
  try {
    await terminalLoop({ o, outDir, files, share, rendering, post, compose, links, recap, agent, saySmarter, openControl, serveControl, playHereControl, scpFor, getPreviewConsent: () => previewConsent, setPreviewConsent, makeStill: (shape) => r.still(recapFile, files, shape), setSyncLive: (fn) => { syncLiveStatus = fn; } });
  } finally {
    clearInterval(heartbeat);
    postHandoff?.close();
  }
}

function pipeClosed(fd) {
  try {
    const st = fstatSync(fd);
    // On Linux, a zero-byte write to a closed FIFO returns 0; FIFOs there are watched via select.poll() instead.
    if (process.platform === "linux" ? !st.isSocket() : (!st.isFIFO() && !st.isSocket())) return false;
    writeSync(fd, Buffer.alloc(0));
    return false;
  } catch (e) {
    return e?.code === "EPIPE" || e?.code === "EBADF" || e?.code === "ECONNRESET";
  }
}

/**
 * Waits until the serve timeout expires or, when attached to an SSH session, the SSH client / pipe disappears.
 * Local runs and detached runs (e.g. `nohup npx wywa --serve &`) stay up until the timeout.
 */
function waitForServeEnd(stopAtMs) {
  const watchSsh = overSsh() && (isStreamFd(1) || isStreamFd(2));
  const sshdPid = watchSsh ? findSshdAncestor() : null;
  return new Promise((resolve) => {
    let settled = false;
    let stopFifoWatch = () => {};
    const done = (clientGone) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      clearInterval(watchTimer);
      stopFifoWatch();
      process.stdout.off("close", onGone);
      process.stdout.off("error", onGone);
      process.stderr.off("close", onGone);
      process.stderr.off("error", onGone);
      resolve({ clientGone });
    };
    const onGone = () => done(true);
    const check = () => {
      if (stopping) return done(true);
      if (!watchSsh) return;
      if ((sshdPid && pidGone(sshdPid)) || pipeClosed(1) || pipeClosed(2)) return done(true);
    };
    const remaining = Math.max(0, stopAtMs - Date.now());
    const timeoutTimer = setTimeout(() => done(false), remaining);
    const watchTimer = watchSsh ? setInterval(check, 250).unref() : null;
    if (watchSsh) {
      stopFifoWatch = startLinuxFifoWatch([1, 2], onGone);
      process.stdout.on("close", onGone);
      process.stdout.on("error", onGone);
      process.stderr.on("close", onGone);
      process.stderr.on("error", onGone);
      check();
    }
  });
}

function rendererReasons(share) {
  return Array.from(share.unavailableClips, ([label, { rendererReason }]) => rendererReason && `${label}: ${rendererReason}`).filter(Boolean);
}

function labeledBodyWidth() {
  const cols = process.stdout.columns || 80;
  return Math.max(40, Math.min(67, cols - (2 + LABEL_COL)));
}

function wrapLabeledNotice(prefix, text, width) {
  const wrapped = wrapLines(`${prefix}: ${text}`, width);
  return wrapped.map((line, i) => {
    if (i === 0 && line.startsWith(`${prefix}: `)) {
      return `${alert(prefix)}: ${muted(line.slice(prefix.length + 2))}`;
    }
    if (i === 0 && line === `${prefix}:`) return `${alert(prefix)}:`;
    return muted(line);
  });
}

function sayFilesBlock(outDir, share, verbose) {
  const width = labeledBodyWidth();
  const lines = [fileLink(outDir, key(`${tilde(outDir)}/`))];
  const parts = ["story.html"];
  const nCards = share.cards?.length ?? 0;
  if (share.cardsOk && nCards > 0) parts.push(`${nCards} ${nCards === 1 ? "card" : "cards"}`);
  const nClips = share.clips.size;
  if (nClips > 0) parts.push(`${nClips} ${nClips === 1 ? "clip" : "clips"}`);
  lines.push(muted(parts.join(", ")));
  if (!share.cardsOk && share.cardsError) {
    lines.push(...wrapLabeledNotice("cards not made", share.cardsError, width));
  }
  if (share.clipNone) {
    lines.push(...wrapLabeledNotice("no clip", share.clipNone, width));
  }
  for (const error of share.clipErrors) {
    lines.push(...wrapLabeledNotice("clip not made", error, width));
  }
  if (verbose) {
    for (const reason of rendererReasons(share)) {
      lines.push(...wrapLines(`The renderer said: ${reason}`, width).map(muted));
    }
  }
  lines.push(muted("recap.json is private: it holds your project names"));
  sayLabeled("Files", lines);
}

async function terminalLoop({ o, outDir, files, share, rendering, post, compose, links, recap, agent, saySmarter, openControl, serveControl, playHereControl, scpFor, getPreviewConsent, setPreviewConsent, makeStill, setSyncLive }) {
  const elapsedSecs = (ms) => `${Math.max(0, Math.round((Number(ms) || 0) / 1000))} s`;
  const menuItems = () => {
    const canLink = linksEnabled && (!share.done || Boolean(share.clip));
    const items = [
      { k: "x", label: "post on X" },
      { k: "b", label: "post on Bluesky" },
    ];
    if (canLink) items.push({ k: "l", label: "make a link" });
    if (!overSsh()) {
      items.push({ k: "c", label: "copy the card" });
      items.push({ k: "f", label: "open the folder" });
    }
    if (openControl) items.push({ k: "o", label: openControl.label() });
    if (playHereControl?.canPlay()) items.push({ k: "p", label: "play here" });
    if (serveControl?.canTailnet()) items.push({ k: "t", label: "Tailscale" });
    if (agent.canChange()) items.push({ k: "a", label: "agent notes" });
    items.push({ k: "q", label: "quit" });
    return items;
  };
  const writing = () => share.done && agent.summary()?.final === false;
  const liveStatus = () => {
    const cols = process.stdout.columns || 80;
    if (!share.done) {
      const what = share.cardsOk ? "Making your clip" : "Making your clip and cards";
      const elapsed = share.startedAt ? elapsedSecs(Date.now() - share.startedAt) : "0 s";
      if (cols < 50) return formatLiveLine(muted(`${what} · ${elapsed}`), { cols });
      if (share.cardsOk || cols < 65) return formatLiveLine(muted(`${what} · ${elapsed} · q quits`), { cols });
      return formatLiveLine(muted(`${what} · ${elapsed} · keys work already, q quits`), { cols });
    }
    if (writing()) {
      if (cols < 40) return formatLiveLine(muted("Writing agent notes"), { cols });
      return formatLiveLine(muted("Writing agent notes · q quits"), { cols });
    }
    return "";
  };
  let summaryPrinted = false;
  let quitAsked = false;
  let busy = false;
  let playingInTerminal = false;
  let deferredRenderSummary = false;
  const syncLive = () => {
    if (stopping || playingInTerminal) return;
    if (!share.done || writing()) status.set(liveStatus);
    else status.clear();
  };
  setSyncLive?.(syncLive);
  syncLive();

  let resolveQuit;
  const finished = new Promise((res) => (resolveQuit = res));
  const handle = async (k) => {
    if (k.includes("\u0003")) {
      for (const ch of k) if (ch === "\u0003") void interrupt();
      return;
    }
    if (stopping || busy) return;
    if (k === "q" || k === "Q" || k === "\u001b") {
      if (share.done || quitAsked) return resolveQuit();
      quitAsked = true;
      say(`  ${muted("The clip isn't finished. Press q again to leave without it.")}`);
      return;
    }
    if (k === "?") {
      for (const l of formatKeyMenu(menuItems())) say(l);
      return;
    }
    busy = true;
    try {
      await action(k.toLowerCase());
    } finally {
      busy = false;
    }
  };
  let stop = keys(handle, { background: true });

  async function copyCard({ silent = false } = {}) {
    if (!share.cardsOk) {
      if (!silent) say(`  ${muted(share.done ? "The cards could not be drawn." : "The card is still being drawn.")}`);
      return false;
    }
    const tool = await copyImage(files.wide);
    if (!silent || !tool) {
      say(`  ${tool ? muted("The card is on your clipboard.") : `${muted("No clipboard here. The card is ")}${key(tilde(files.wide))}`}`);
    }
    return Boolean(tool);
  }

  async function action(k) {
    if (k === "o" && openControl) return void (await openControl.open());
    if (k === "c" && !overSsh()) return void (await copyCard());
    if (k === "f" && !overSsh()) {
      const path = share.clip ?? (share.done && share.cardsOk ? files.wide : null);
      if (!path) return say(`  ${muted(share.done ? "The folder has no share files." : "The clip is still rendering.")}`);
      return say(`  ${(await reveal(path)) ? muted("Opened the folder.") : `${muted("Your files are in ")}${key(`${tilde(outDir)}/`)}`}`);
    }
    if (k === "x" || k === "b") {
      if (!share.done && !share.cardsOk) {
        return say(`  ${muted(`Cards are still being drawn. Press ${k} again in a moment.`)}`);
      }
      const to = k === "x" ? "x" : "bluesky";
      const where = k === "x" ? "X" : "Bluesky";
      if (linksEnabled && share.cardsOk && !links.hasFullLink() && getPreviewConsent() === null) {
        stop();
        status.clear();
        try {
          const asked = await withPrompt(async () => {
            const host = linkHost();
            say("");
            say(`  ${plain("Post with a preview card? This uploads the wide card and the 3 numbers in")}`);
            say(`  ${plain(`your post to ${host}, so ${where} can show it. Nothing from your history.`)}`);
            say("");
            say(`    ${key("y")}  ${plain("yes, with the preview")}      ${key("n")}  ${plain("no, I'll attach the card myself")}`);
            say("");
            return askKey({
              prompt: `  ${muted("Choose ")}${key("y")}${muted(" or ")}${key("n")}${muted(". Enter means no.")}  `,
              choices: ["y", "n"],
              defaultChoice: "n",
              interrupt: () => void interrupt(),
            });
          });
          if (stopping || asked?.interrupted) return;
          setPreviewConsent(asked.key === "y");
        } finally {
          if (!stopping && !process.stdin.readableEnded) {
            stop = keys(handle, { background: true });
            syncLive();
          }
        }
      }
      const allowPreview = Boolean(getPreviewConsent());
      const previewRequested = allowPreview && linksEnabled && share.cardsOk && !links.hasFullLink();
      const { url, text, target } = await compose(to, { allowPreview });
      if (stopping) return;
      const bodyWidth = Math.max(40, (process.stdout.columns || 80) - 4);
      if (previewRequested && !url) {
        for (const l of wrapLines(`Couldn't upload the preview card; the post opens without it. Attach ${tilde(files.wide)} yourself.`, bodyWidth)) {
          say(`  ${muted(l)}`);
        }
      }
      const copied = !url && !overSsh() && await copyCard({ silent: true });
      const ok = !overSsh() && await openUrl(target);
      if (!ok) {
        if (overSsh()) {
          say(`  ${muted(`Open ${where} to post:`)}`);
          say(`  ${hyperlink(target, key(target))}`);
          if (!url && share.cardsOk) {
            say(`  ${muted(`The card is ${tilde(files.wide)} on this machine:`)}`);
            say(`  ${key(scpFor(files.wide))}`);
          }
          return;
        }
        return say(`  ${muted(`Could not open a browser. Post on ${where} with this text:`)}\n\n${text}\n`);
      }
      const path = k === "x" ? share.clips.get("vertical") : share.clip;
      const next = url ? " The card preview uses the link." : copied ? " Paste the card: it's on your clipboard." : "";
      const attach = !url && path ? ` Attach ${tilde(path)} if you want to use the clip.` : "";
      for (const l of wrapLines(`${where} is open with your post written.${next}${attach}`, bodyWidth)) {
        say(`  ${muted(l)}`);
      }
      return;
    }
    if (k === "l") return link();
    if (k === "t" && serveControl?.canTailnet()) {
      await serveControl.switchToTailnet();
      return;
    }
    if (k === "p" && playHereControl?.canPlay()) {
      stop();
      status.clear();
      playingInTerminal = true;
      try {
        await playHereControl.play();
      } finally {
        playingInTerminal = false;
        if (!stopping) {
          stop = keys(handle, { background: true });
          if (deferredRenderSummary) {
            deferredRenderSummary = false;
            showRenderSummary();
          } else {
            if (summaryPrinted) say(`  ${muted("Back. Press a key.")}`);
            syncLive();
          }
        }
      }
      return;
    }
    if (k === "a" && agent.canChange()) {
      stop();
      status.clear();
      try {
        await agent.change();
      } finally {
        if (!stopping) {
          stop = keys(handle, { background: true });
          syncLive();
        }
      }
    }
  }

  async function link({ yes = false } = {}) {
    if (!linksEnabled) return say(`  ${muted(`${LINKS_OFF} Nothing was uploaded.`)}`);
    if (!share.done) return say(`  ${muted("The link needs the clip and cards. Press l again once they are made.")}`);
    if (!share.clip && share.clipNone) return say(`  ${muted("A link needs the clip, and this machine made none. Nothing was uploaded.")}`);
    if (!share.clip || !share.cardsOk) return say(`  ${muted("The share files are incomplete, so there is nothing to link.")}`);
    stop();
    status.clear();
    let still;
    try {
      const shape = files.clips.find((c) => c.path === share.clip).shape;
      still = await makeStill(shape).catch((e) => {
        throw new Error(`the clip's first frame could not be made (${e.message}). Nothing was uploaded`);
      });
      links.useFullLink(await makeLink({ clip: share.clip, still, wide: files.wide, story: files.story, feed: files.feed }, recap, { yes, interrupt: () => void interrupt() }));
    } catch (e) {
      say(`  ${muted(`The link failed: ${e.message}`)}`);
      if (e.stage === "commit") {
        const outcome = e.cleanup === "deleted"
          ? "The link was removed."
          : e.commitRejected || e.cleanup === "absent"
            ? "No link was published."
            : "Cleanup could not be confirmed; if the link went live, run the delete command above once you're back online.";
        say(`  ${muted(outcome)}`);
      }
    } finally {
      dropStill(still);
    }
    if (stopping) return;
    if (process.stdin.readableEnded) return resolveQuit();
    stop = keys(handle, { background: true });
    syncLive();
  }

  function showRenderSummary() {
    if (stopping) return;
    status.clear();
    summaryPrinted = true;
    say("");
    sayFilesBlock(outDir, share, o.verbose);
    say("");
    sayLabeled("Post", wrapLines(post, labeledBodyWidth()).map((l) => (l ? plain(l) : "")));
    say("");
    if (quitAsked) {
      resolveQuit();
      return;
    }
    for (const l of formatKeyMenu(menuItems())) say(l);
    say("");
    say(`  ${muted("Press a key.")}`);
    syncLive();
    if (o.link) link({ yes: o.yes });
  }

  rendering.then(() => {
    if (stopping) return;
    if (playingInTerminal) {
      deferredRenderSummary = true;
      return;
    }
    afterPrompt(showRenderSummary);
  });

  await finished;
  stop();
  status.clear();
  saySmarter(true);
  if (!share.done) {
    sayFilesBlock(outDir, share, o.verbose);
    for (const { shape } of files.clips) {
      if (!share.clips.has(shape)) sayLabeled("Clip", `${alert("not made")}: ${muted(`quit before the ${shape === "feed" ? "4:5" : "vertical"} clip finished`)}`);
    }
  }
  if (storyServer) {
    const active = storyServer;
    storyServer = null;
    await active.close().catch(() => {});
    updateShareLock(outDir, null);
    say(`  ${muted("Stopped sharing the story.")}`);
  }
  const stayDir = `${tilde(outDir)}/`;
  if (`  Your files stay in ${stayDir}`.length <= (process.stdout.columns || 80)) {
    say(`  ${muted(`Your files stay in ${stayDir}`)}`);
  } else {
    say(`  ${muted("Your files stay in")}`);
    say(`  ${muted(stayDir)}`);
  }
  say(`  ${bold(star("while you were away"))} ${dim("· npx wywa")}`);
  await interrupt(0);
}

for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (err) => {
    if (err?.code === "EPIPE") void interrupt(shareWorkComplete ? 0 : 141);
    else fail(err?.message ?? String(err));
  });
}
process.on("SIGINT", () => void interrupt());
process.on("SIGTERM", () => void interrupt(143));
process.on("SIGHUP", () => void interrupt(129));
process.on("exit", () => {
  stopLinuxFifoWatches();
  cleanupHostTempDir();
  if (!tty || jsonMode) return;
  try { process.stdout.write("\x1b[?25h"); } catch {}
});

main().catch((e) => fail(e?.stack ?? String(e)));
