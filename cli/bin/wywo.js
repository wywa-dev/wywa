#!/usr/bin/env node
import { randomBytes, randomUUID } from "node:crypto";
import { closeSync, existsSync, fstatSync, lstatSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { smarterMode } from "../lib/agent/mode.js";
import { agentHome } from "../lib/agent/service.js";
import { HELP, parseArgs, UsageError } from "../lib/args.js";
import { bin, binDir, PLATFORM, platformName, platformPackage, SUPPORTED, supportedNames } from "../lib/bins.js";
import { evidenceScan, exportScan, scan, startScan } from "../lib/engine.js";
import { composeUrls, facts, POST_UPLOAD_PROMISE, postText } from "../lib/facts.js";
import { findHomes, homeCount, searchedPaths } from "../lib/homes.js";
import { enginePeriodMs, fetchAllHosts, matchSshAliasesToPeers, sanitizeHostHint, sanitizeHostReason, validateHostPackage } from "../lib/hosts.js";
import { LINKS_OFF, linksEnabled, makeLink, postLinks, removeLink } from "../lib/link.js";
import { pidGone } from "../lib/output-owner.js";
import { canOpenBrowser, openFile, openReadingPage, pageKeys, readTemplate, writePage } from "../lib/page.js";
import { openh264For, openh264Switch } from "../lib/openh264.js";
import { startPostHandoff } from "../lib/post-handoff.js";
import { childrenExited, interruptChildren, killAll, runHere } from "../lib/proc.js";
import { recapError } from "../lib/recap-validation.js";
import { CLIP_UNAVAILABLE, clearShareFiles, dropRenderTemps, dropStill, renderer, startShareRun, updateShareLock } from "../lib/render.js";
import { dropScore, dropScoreTemps, makeScore } from "../lib/score.js";
import { generateToken, startStoryServer } from "../lib/serve.js";
import { copyImage, openUrl, reveal } from "../lib/share.js";
import { removeTemporary, retrySharing } from "../lib/sharing.js";
import { findSshdAncestor, isStreamFd, startLinuxFifoWatch, stopLinuxFifoWatches } from "../lib/ssh-session.js";
import { detectTailscale, hasAutoPortForward, sanitizePeerField, sshFromTailnet, sshTunnelCommand } from "../lib/tailscale.js";
import { afterPrompt, bold, cool, copyOsc52, dim, fileLink, formatLocalTime, hyperlink, interactive, keys, n, overSsh, saveStty, saveTerminal, say, secs, star, status, stripAnsi, tilde, tty, warm, withForegroundInput, withPrompt, withQuietInput } from "../lib/term.js";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HOME = homedir();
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

function fail(msg, code = 1) {
  if (stopping) return;
  stopLinuxFifoWatches();
  const grace = finishReading(code >= 128 ? "stopped" : "failed");
  status.clear();
  storyServer?.close();
  storyServer = null;
  process.stderr.write(`wywa: ${msg}\n`);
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
        if (tty) say(`  ${dim("Story server stopped.")}`);
        else process.stdout.write("serve_status: stopped\n");
      } catch {}
    }
    if (stopCode) {
      try { process.stderr.write("Stopped. Run npx wywa again to make your share files.\n"); } catch {}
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
  if (!probe?.cmd || !interactive) return false;
  status.clear();
  const outFile = join(tmpdir(), `wywo-probe-${process.pid}-${randomUUID()}.json`);
  restorePlayerTerminal = saveTerminal();
  playingHere = withQuietInput(() => runHere(probe.cmd, probe.args(outFile)), interrupt);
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
}

/** Plays the clip in this terminal. "played", "cannot" when the terminal draws no images, or "failed". */
async function playHere(player, recapFile) {
  if (!player?.cmd || !interactive) return "cannot";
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
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    if (e instanceof UsageError) fail(e.message, 2);
    throw e;
  }
  if (o.help) return void console.log(HELP);
  const pkgVersion = JSON.parse(readFileSync(join(PKG, "package.json"), "utf8")).version;
  if (o.version) return void console.log(pkgVersion);
  if (o.listHosts) {
    const ts = detectTailscale();
    if (!ts) {
      console.log("Tailscale was not found or is not running on this machine.");
      console.log("Pass any SSH destination explicitly with: npx wywa --host user@host");
      return;
    }
    if (!ts.peers.length) {
      console.log("No other Tailscale peers found on your tailnet.");
      return;
    }
    const aliases = await matchSshAliasesToPeers(ts.peers, { home: HOME });
    console.log("Tailscale peers (wywa never connects to a host unless you pass --host):");
    let usedPlaceholderUser = false;
    for (let i = 0; i < ts.peers.length; i++) {
      const peer = ts.peers[i];
      const target = sanitizePeerField(peer.dnsName || peer.hostName);
      const alias = sanitizePeerField(aliases.get(i) ?? "");
      if (!target && !alias) continue;
      const state = peer.online ? "online" : "offline";
      const cleanOs = sanitizePeerField(peer.os);
      const os = cleanOs ? `, ${cleanOs}` : "";
      if (alias) {
        console.log(`  --host ${alias}  (${state}${os}; ssh config)`);
      } else {
        usedPlaceholderUser = true;
        console.log(`  --host USER@${target}  (${state}${os})`);
      }
    }
    if (usedPlaceholderUser) {
      console.log("Replace USER with the account name on that machine.");
    }
    return;
  }
  if (o.deleteLink) {
    try {
      await removeLink(o.deleteLink);
      return void console.log("Link deleted.");
    } catch (e) {
      fail(`could not delete the link: ${e.message.replace(/[\r\n]+/g, " ").replace(/\bdelete token\b/g, "delete code")}`);
    }
  }

  const dir = binDir(PKG);
  if (o.openh264) {
    try {
      const lines = await openh264Switch(o.openh264, { env: process.env, home: HOME, renderer: dir ? renderer(dir) : null });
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
      return;
    } catch (e) {
      return fail(e.message, e.exitCode || 1);
    }
  }
  const plain = !tty;
  const out = (line) => plain && process.stdout.write(line + "\n");

  let recapFile = o.recap;
  let recap = recapFile ? readRecap(recapFile) : null;
  let homes = null;
  const year = Number((recap?.period?.to ?? o.to).slice(0, 4));
  const outDir = o.outDir ?? (o.insights && o.recap ? dirname(o.recap) : defaultOutDir(year));
  const pageFile = join(outDir, "story.html");
  const templateFile = join(PKG, "page", "story.html");
  const browser = !o.serve && o.open && canOpenBrowser();
  const structuredNonTty = !interactive && (Boolean(o.serve) || (!browser && o.open));
  let output;
  const startOutput = () => output ??= startShareRun(outDir, year).catch((e) => fail(e.message));
  if (existsSync(outDir)) startOutput();
  const shareSlot = {
    dir: tilde(outDir), clip: "pending", linksEnabled, interactive,
    terminalRun: linksEnabled && interactive ? randomUUID() : undefined,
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
  /** The smarter mode's one line in the summary: said once its agents are done, or at quit with what they left. */
  function saySmarter(quitting = false) {
    const line = summaryShown && !smarterSaid ? agent.summary(quitting) : null;
    if (!line || (!line.final && !quitting)) return;
    smarterSaid = true;
    if (quitting) say(`  ${dim("Smarter mode")}  ${line.text}`);
    else afterPrompt(() => { if (!stopping) say(`  ${dim("Smarter mode")}  ${line.text}`); });
  }
  let readingHandoff;
  const agent = smarterMode(o, HOME, () => {
    if (pageReady) writeStory();
    saySmarter();
  }, interrupt);
  stopAgent = agent.discard;
  function writeStory() {
    writePage(template, { recap, recapIdentity: agent.recapIdentity(), share: shareSlot, reading: readingHandoff, insights: agent.slot() }, pageFile);
  }

  if (!recapFile) {
    homes = findHomes(o, HOME);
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
      const hostLabel = o.hosts.length === 1 ? o.hosts[0] : `${o.hosts.length} remote hosts`;
      status.set(() => `  ${cool("✧")} ${dim(`Reading ${hostLabel} over SSH`)}  ${dim(secs(Date.now() - readStart))}`);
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
          interactive,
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
            say(`  ${dim("Host")}   ${sanitizeHostReason(host)}  ${dim("retrying interactively (SSH needs input)...")}`);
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
      status.set(() => `  ${cool("✧")} ${dim("Reading your agents' history")}  ${dim(secs(Date.now() - readStart))}`);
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
          return {
            host: res.host,
            ok: false,
            kind: "invalid-export",
            retryable: false,
            reason: sanitizeHostReason(skippedMap.get(res.file)),
            hint: null,
          };
        }
        return res;
      });
      const finalFailed = finalResults.filter((r) => !r.ok && r.kind !== "aborted");
      for (const bad of finalFailed) {
        const cleanHost = sanitizeHostReason(bad.host);
        const cleanReason = sanitizeHostReason(bad.reason);
        const cleanHint = bad.hint ? sanitizeHostHint(bad.hint) : "";
        if (tty) {
          say(`  ${dim("Host")}   ${cleanHost}  ${dim(`skipped: ${cleanReason}`)}`);
          if (cleanHint) say(`         ${dim(`hint: ${cleanHint}`)}`);
        } else {
          process.stderr.write(`wywa: host ${cleanHost} skipped: ${cleanReason}\n`);
          if (cleanHint) process.stderr.write(`wywa: hint (${cleanHost}): ${cleanHint}\n`);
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
    } else {
      agent.allowOffer();
      status.set(() => `  ${cool("✧")} ${dim("Reading your agents' history")}  ${dim(secs(Date.now() - t0))}`);
      try {
        ({ recap, json: scanned } = await scan(engine, o, { yieldToBrowser: false, imports: o.imports, salt: runSalt }));
      } catch (e) {
        return fail(e.message, e.exitCode || 1);
      }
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
    const grace = finishReading("failed");
    if (recapFile) return fail("the recap has no coding-agent activity");
    if (tty) {
      say(`Found no coding-agent activity between ${o.from} and ${o.to}.`);
      say(`Looked in ${searchedPaths(o, homes, HOME).map(tilde).join(", ")}.`);
      say("Use --claude-dir, --codex-dir or --pi-dir to point to another home, or adjust --from and --to.");
    } else {
      process.stderr.write("wywa: no agent history found\n");
    }
    return grace;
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
  const compose = async (to) => {
    const url = share.cardsOk ? await links.url() : null;
    const text = url ? `${post}\n${url}` : post;
    return { url, text, target: composeUrls(text)[to] };
  };
  if (shareSlot.terminalRun) {
    postHandoff = await startPostHandoff(pageKeys.postToken, async (to) => {
      const { url, target } = await compose(to);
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
  const opening = readingPage?.opening;
  readingPage = null;

  const r = renderer(dir);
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
  if (o.here && interactive && !o.serve) {
    const played = await playHereWithScore();
    if (stopping) return;
    if (played === "played") where = "played";
    else if (played === "cannot") say(`  ${dim(`This terminal cannot draw images${browser ? ", so the story opens in your browser" : o.open ? ", so wywa serves the story locally" : ""}.`)}`);
  }
  const homesN = f.homes ?? (homes ? homeCount(homes) : null);
  const machinesN = recap.engine?.machines ?? 1;
  const fmtDur = (ms) => (ms < 1000 ? `${Math.round(ms)} ms` : secs(ms));
  const readSummary = readWallMs !== null && hostFetchMs !== null && localScanMs !== null
    ? `read in ${fmtDur(readWallMs)} (this machine ${fmtDur(localScanMs)}, other ${o.hosts.length === 1 ? "machine" : "machines"} ${fmtDur(hostFetchMs)}${hostPrompted ? " incl. SSH sign-in" : ""})`
    : `read in ${fmtDur(f.scanMs)}`;
  const count = [
    `${n(f.prompts)} prompts`,
    `${n(f.sessions)} sessions`,
    machinesN > 1 ? `${machinesN} machines` : null,
    homesN !== null ? `${homesN} ${homesN === 1 ? "home" : "homes"}` : null,
    readSummary,
  ].filter(Boolean);
  if (plain && o.numbers && !structuredNonTty) out(count.join(" · "));

  const wantServe = Boolean(o.serve) || (where !== "played" && !browser && interactive && o.open);
  if (where !== "played" && wantServe) {
    try {
      storyServer = await startServing(o.serve ?? "loopback");
      updateShareLock(outDir, { servingMode: storyServer.mode, servingUntil: null });
      where = "served";
    } catch (e) {
      return fail(e.message);
    }
    if (stopping) return;
    if (overSsh() && interactive && !o.here) {
      canPlayHere = await probeImages(r.probe());
      if (stopping) return;
    }
  } else if (where !== "played" && o.open) {
    const opened = opening ? await opening : browser && (await openFile(pageFile));
    if (stopping) return;
    if (opened) where = "opened";
    else if (!o.here && interactive && (await playHereWithScore()) === "played") where = "played";
  }
  if (stopping) return;
  const note = {
    opened: "opened in your browser",
    played: "played here",
    served: storyServer?.mode === "tailnet" ? "served on your tailnet" : "served locally",
    written: o.open ? (overSsh() ? "copy it locally to open in a browser" : "open it in a browser") : "",
  }[where];
  if (!structuredNonTty) {
    out(pageFile);
    for (const file of factsFiles) out(file);
  }
  const mergedRemote = machinesN > 1 || Boolean(hostSummary?.failed);
  afterPrompt(() => {
    if (stopping) return;
    say(`  ${warm("✦")} ${count.map((c) => star(c)).join(dim(" · "))}`);
    if (mergedRemote) {
      if (hostSummary?.failed) {
        const okRemote = hostSummary.succeeded;
        say(`  ${dim("Hosts")}  ${machinesN} ${machinesN === 1 ? "machine" : "machines"} (this machine${okRemote ? ` + ${okRemote} remote` : ""}; ${hostSummary.failed} remote ${hostSummary.failed === 1 ? "host" : "hosts"} skipped)`);
      } else if (machinesN > 1) {
        say(`  ${dim("Hosts")}  ${machinesN} machines (this machine + ${machinesN - 1} remote)`);
      }
      if (machinesN > 1 && agent.isOn()) {
        say(`  ${dim("Note")}   ${dim("Smarter mode reads only this machine's history; remote hosts' sessions are included in the numbers only.")}`);
      }
    }
    say(`  ${dim("Story")}  ${fileLink(pageFile)}${note ? dim(`  (${note})`) : ""}`);
    say(`  ${dim("Recap")}  ${fileLink(recapFile)} ${dim("(private: holds your project names)")}`);
    if (storyServer && tty) {
      if (storyServer.mode === "loopback") {
        const ts = interactive || sshFromTailnet() ? getTailscale() : null;
        if (overSsh() && !hasAutoPortForward()) {
          const tunnelHost = sshFromTailnet() ? (ts?.dnsName || undefined) : undefined;
          say(`  ${dim("Tunnel")} ${star(sshTunnelCommand({ port: storyServer.port, host: tunnelHost }))}  ${dim("(or the name you SSH here with)")}`);
        }
        say(`  ${dim("Open")}   ${hyperlink(storyServer.url)}`);
        if (interactive && ts) {
          const target = ts.dnsName || ts.ip;
          const prefix = sshFromTailnet() ? "SSH came from your tailnet. " : "";
          say(`  ${dim("Tailnet")} ${dim(`${prefix}Press t to serve directly on ${target} (visible to devices on your tailnet).`)}`);
        }
      } else {
        say(`  ${dim("Tailnet")} ${hyperlink(storyServer.url)}`);
        say(`          ${dim(`Bound to ${storyServer.bind}:${storyServer.port} (your tailnet only). Press q to stop.`)}`);
      }
      if (canPlayHere) {
        say(`  ${dim("Here")}   ${dim("Press p to play the clip in this terminal instead.")}`);
      }
    }
    for (const file of factsFiles) say(`  ${dim("Agent notes")}  ${fileLink(file)}`);
    summaryShown = true;
    saySmarter();
    if (f.claudeKeepsDays) {
      const since = f.agentWorkSince ? `Agent work starts ${f.agentWorkSince}: ` : "";
      say(`  ${dim(`${since}Claude Code keeps ${f.claudeKeepsDays} days of it. Set "cleanupPeriodDays": 365 in ~/.claude/settings.json to keep next year whole.`)}`);
    }
  });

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
      if (!canPlayHere) {
        dropScore(score);
        score = null;
      }
    }
    if (stopping) return;
    share.done = true;
    shareWorkComplete = true;
    settleShare();
  }
  const codec =
    process.platform === "linux"
      ? openh264For({ o, renderer: r, tty, interactive, env: process.env, home: HOME, pkgRoot: PKG }).catch((e) => ({ path: null, why: `Cisco's OpenH264 could not be set up: ${e.message}.` }))
      : null;
  const rendering = renderShare(codec);

  if (!interactive) {
    await rendering;
    if (stopping) return;
    const serveStopsAt = storyServer ? Date.now() + o.serveTimeout * 1000 : null;
    if (storyServer) updateShareLock(outDir, { servingMode: storyServer.mode, servingUntil: serveStopsAt });
    if (structuredNonTty) {
      printMachineBlock({ pageFile, factsFiles, share, storyServer, serveStopsAt, o, machinesN, hostSummary, getTailscale });
      if (o.numbers) process.stdout.write(`\n${count.join(" · ")}\n\n${post}\n`);
    } else {
      for (const c of share.cards ?? []) out(c);
      for (const path of share.clips.values()) out(path);
      if (o.numbers) out(`\n${post}`);
    }
    if (share.clipNone) process.stderr.write(`wywa: no clip: ${share.clipNone}\n`);
    if (o.verbose) {
      for (const reason of rendererReasons(share)) process.stderr.write(`wywa: the renderer said: ${reason}\n`);
    }
    for (const error of [share.cardsError, ...share.clipErrors].filter(Boolean)) {
      process.stderr.write(`wywa: some share files failed: ${error}\n`);
      process.exitCode = 1;
    }
    if (o.link && !o.yes) {
      const why = linksEnabled ? "--link lists what would upload and asks first, so it needs a terminal (or pass --link --yes)." : LINKS_OFF;
      process.stderr.write(`wywa: ${why} Nothing was uploaded.\n`);
      process.exitCode = 1;
    } else if (o.link && o.yes) {
      if (!linksEnabled) {
        process.stderr.write(`wywa: ${LINKS_OFF} Nothing was uploaded.\n`);
        process.exitCode = 1;
      } else if (!share.clip && share.clipNone) {
        process.stderr.write("wywa: A link needs the clip, and this machine made none. Nothing was uploaded.\n");
        process.exitCode = 1;
      } else if (!share.clip || !share.cardsOk) {
        process.stderr.write("wywa: The share files are incomplete, so there is nothing to link.\n");
        process.exitCode = 1;
      } else {
        let still;
        try {
          const shape = files.clips.find((c) => c.path === share.clip).shape;
          still = await r.still(recapFile, files, shape).catch((e) => {
            throw new Error(`the clip's first frame could not be made (${e.message}). Nothing was uploaded`);
          });
          const created = await makeLink(
            { clip: share.clip, still, wide: files.wide, story: files.story, feed: files.feed },
            recap,
            { yes: true, plain: !tty },
          );
          if (!created) process.exitCode = 1;
        } catch (e) {
          process.stderr.write(`wywa: The link failed: ${e.message}\n`);
          if (e.stage === "commit") {
            const outcome = e.cleanup === "deleted"
              ? "The link was removed."
              : e.commitRejected || e.cleanup === "absent"
                ? "No link was published."
                : "Cleanup could not be confirmed; if the link went live, run the delete command above once you're back online.";
            process.stderr.write(`wywa: ${outcome}\n`);
          }
          process.exitCode = 1;
        } finally {
          dropStill(still);
        }
      }
    }
    if (tty) {
      sayClipFiles(share, o.verbose);
      for (const c of share.cards ?? []) say(`  ${dim("Card")}   ${fileLink(c)}`);
      if (storyServer && serveStopsAt) {
        say(`  ${dim("Serve")}  ${dim(`serving until ${formatLocalTime(serveStopsAt)} (change with --serve-timeout SECS)`)}`);
      }
    }
    await agent.done();
    saySmarter();
    if (storyServer && !stopping) {
      const { clientGone } = await waitForServeEnd(serveStopsAt ?? Date.now() + o.serveTimeout * 1000);
      if (!stopping && storyServer) {
        const active = storyServer;
        storyServer = null;
        await active.close().catch(() => {});
        updateShareLock(outDir, null);
        if (!clientGone) {
          try {
            if (tty) say(`  ${dim("Story server stopped.")}`);
            else process.stdout.write("serve_status: stopped\n");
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
  if (linksEnabled) say(`  ${dim(POST_UPLOAD_PROMISE)}`);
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
        say(`  ${dim("Tailnet")} ${hyperlink(storyServer.url)}`);
        say(`          ${dim(`Bound to ${storyServer.bind}:${storyServer.port} (your tailnet only). Press q to stop.`)}`);
      } catch (e) {
        say(`  ${dim(`Could not serve on Tailscale: ${e.message}`)}`);
      }
    },
  };
  const openControl = {
    label: () => (overSsh() ? (storyServer ? "copy url" : "copy path") : "open"),
    async open() {
      if (overSsh()) {
        const target = storyServer?.url ?? pageFile;
        copyOsc52(target);
        const oscNote = "Sent to your terminal's clipboard (works if your terminal allows it).";
        if (storyServer?.mode === "tailnet") {
          say(`  ${warm("✦")} ${dim(oscNote)} ${hyperlink(storyServer.url)} ${dim("Paste it into your browser.")}`);
        } else if (storyServer?.mode === "loopback") {
          const hint = hasAutoPortForward()
            ? "Paste it into your browser."
            : "Run the tunnel command above on your computer, then paste the URL into your browser.";
          say(`  ${warm("✦")} ${dim(oscNote)} ${hyperlink(storyServer.url)} ${dim(hint)}`);
        } else {
          say(`  ${warm("✦")} ${dim(`${oscNote} ${tilde(pageFile)} — copy that file to your computer to open it in a browser.`)}`);
        }
        return;
      }
      const ok = storyServer ? await openUrl(storyServer.url) : await openFile(pageFile);
      if (ok) say(`  ${dim("Story opened in your browser.")}`);
      else say(`  ${dim("Could not open a browser. Open")} ${storyServer ? hyperlink(storyServer.url) : fileLink(pageFile)}`);
    },
  };
  const playHereControl = {
    canPlay: () => canPlayHere,
    play: () => playHereWithScore(),
  };
  try {
    await terminalLoop({ o, files, share, rendering, post, compose, links, recap, agent, saySmarter, openControl, serveControl, playHereControl, makeStill: (shape) => r.still(recapFile, files, shape) });
  } finally {
    clearInterval(heartbeat);
    postHandoff?.close();
  }
}

function cardKey(path) {
  const name = basename(path);
  if (name.includes("-then-and-now-")) {
    if (name.endsWith("-wide.png")) return "card_then_now_wide";
    if (name.endsWith("-story.png")) return "card_then_now_story";
    if (name.endsWith("-feed.png")) return "card_then_now_feed";
    return "card_then_now";
  }
  if (name.endsWith("-wide.png")) return "card_wide";
  if (name.endsWith("-story.png")) return "card_story";
  if (name.endsWith("-feed.png")) return "card_feed";
  return "card";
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

function printMachineBlock({ pageFile, factsFiles, share, storyServer, serveStopsAt, o, machinesN, hostSummary, getTailscale }) {
  const lines = [
    "wywa-output-v1",
    `story: ${pageFile}`,
    "story_self_contained: true",
  ];
  if (machinesN > 1) lines.push(`machines: ${machinesN}`);
  if (hostSummary?.failed) lines.push(`hosts_skipped: ${hostSummary.failed}`);
  for (const file of factsFiles) lines.push(`agent_notes: ${file}`);
  for (const c of share.cards ?? []) lines.push(`${cardKey(c)}: ${c}`);
  for (const [shape, path] of share.clips.entries()) {
    lines.push(`${shape === "vertical" ? "clip_vertical" : "clip_feed"}: ${path}`);
  }
  const ts = storyServer || overSsh() ? (getTailscale?.() ?? null) : null;
  if (storyServer) {
    lines.push(`url: ${storyServer.url}`);
    lines.push(`bind: ${storyServer.bind}`);
    const needsTunnel = storyServer.mode === "loopback" && overSsh() && !hasAutoPortForward();
    if (needsTunnel) {
      const tunnelHost = sshFromTailnet() ? (ts?.dnsName || undefined) : undefined;
      lines.push(`tunnel: ${sshTunnelCommand({ port: storyServer.port, host: tunnelHost })}`);
    }
    lines.push(`serve_timeout_s: ${o.serveTimeout}`);
    lines.push(`stops_at: ${new Date(serveStopsAt ?? Date.now() + o.serveTimeout * 1000).toISOString()}`);
    const timeoutNote = " (change duration with --serve-timeout SECS)";
    if (storyServer.mode === "tailnet") {
      lines.push(`tailnet: ${storyServer.url}`);
      lines.push(`how_to_view: Open ${storyServer.url} in a browser on any device connected to your tailnet${timeoutNote}.`);
    } else {
      const tailnetAlt = ts ? ` Or rerun with --serve=tailnet (Tailscale is up: ${ts.dnsName || ts.ip}) to open directly over Tailscale.` : "";
      if (needsTunnel) {
        lines.push(`how_to_view: On your computer run the tunnel command above (using that destination or the name you SSH here with), then open ${storyServer.url} in a browser${timeoutNote}.${tailnetAlt}`);
      } else {
        lines.push(`how_to_view: Open ${storyServer.url} in your browser${timeoutNote}.${tailnetAlt}`);
      }
    }
  } else {
    const tailnetAlt = ts ? ` or npx wywa --serve=tailnet (Tailscale is up: ${ts.dnsName || ts.ip})` : "";
    if (overSsh() && !hasAutoPortForward()) {
      lines.push(`how_to_view: Run npx wywa --serve (then tunnel over SSH using the name you SSH here with)${tailnetAlt} to view in a browser, or copy ${pageFile} to your computer.`);
    } else {
      lines.push(`how_to_view: Open ${pageFile} in a browser, or run npx wywa --serve${tailnetAlt} to serve it over HTTP.`);
    }
  }
  process.stdout.write(lines.join("\n") + "\n");
}

function rendererReasons(share) {
  return Array.from(share.unavailableClips, ([label, { rendererReason }]) => rendererReason && `${label}: ${rendererReason}`).filter(Boolean);
}

function sayClipFiles(share, verbose) {
  for (const path of share.clips.values()) say(`  ${dim("Clip")}   ${fileLink(path)}`);
  if (share.clipNone) say(`  ${dim("Clip")}   ${dim(share.clipNone)}`);
  for (const error of share.clipErrors) say(`  ${dim("Clip")}   ${dim(`not made: ${error}`)}`);
  if (verbose) {
    for (const reason of rendererReasons(share)) say(`         ${dim(`The renderer said: ${reason}`)}`);
  }
}

async function terminalLoop({ o, files, share, rendering, post, compose, links, recap, agent, saySmarter, openControl, serveControl, playHereControl, makeStill }) {
  const keyLine = () => {
    const canLink = linksEnabled && (!share.done || Boolean(share.clip));
    const canShowClip = !share.done || share.clips.size > 0;
    return [
      openControl ? `${star("o")} ${dim(openControl.label())}` : null,
      `${star("c")} ${dim("copy card")}`,
      `${star("f")} ${dim(canShowClip ? "show clip" : "show cards")}`,
      `${star("x")} ${dim("post on X")}`,
      `${star("b")} ${dim("Bluesky")}`,
      canLink ? `${star("l")} ${dim("link")}` : null,
      playHereControl?.canPlay() ? `${star("p")} ${dim("play here")}` : null,
      serveControl?.canTailnet() ? `${star("t")} ${dim("tailnet")}` : null,
      agent.canChange() ? `${star("a")} ${dim("smarter mode")}` : null,
      `${star("q")} ${dim("quit")}`,
    ]
      .filter(Boolean)
      .join("  ");
  };
  const writing = () => share.done && agent.summary()?.final === false;
  const progress = () => {
    if (share.done) return writing() ? dim("  smarter mode writing") : "";
    if (!share.startedAt) return dim("  waiting for the first frame");
    return dim(`  ${share.cardsOk ? "making share files" : "drawing your cards"} ${secs(Date.now() - share.startedAt)}`);
  };
  const shareStatus = () => {
    const line = `  ${keyLine()}${progress()}`;
    const width = process.stdout.columns;
    if (!width || stripAnsi(line).length < width) return line;
    const compact = share.done ? "q quit  c copy card  f show files" : "q quit  making share files";
    // Narrower, the smarter mode's key and its writing status outlast the post keys, then go too.
    const smarter = `${compact}${agent.canChange() ? "  a smarter mode" : ""}${writing() ? "  smarter mode writing" : ""}`;
    return (smarter.length < width ? smarter : compact).slice(0, width - 1);
  };
  status.set(shareStatus);

  let quitAsked = false;
  let busy = false;
  let playingInTerminal = false;
  let deferredRenderSummary = false;
  let resolveQuit;
  const finished = new Promise((res) => (resolveQuit = res));
  const handle = async (k) => {
    if (k.includes("\u0003")) {
      for (const key of k) if (key === "\u0003") void interrupt();
      return;
    }
    if (stopping || busy) return;
    if (k === "q" || k === "Q" || k === "\u001b") {
      if (share.done || quitAsked) return resolveQuit();
      quitAsked = true;
      say(`  ${dim("Leaving once the clip is made. Press q again to leave now, without it.")}`);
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

  async function copyCard() {
    if (!share.cardsOk) return say(`  ${dim(share.done ? "The cards could not be drawn." : "The card is still being drawn.")}`), false;
    const tool = await copyImage(files.wide);
    say(`  ${tool ? `${warm("✦")} ${dim("The wide card is on your clipboard.")}` : dim(`No clipboard tool here. The card is ${tilde(files.wide)}`)}`);
    return Boolean(tool);
  }

  async function action(k) {
    if (k === "o" && openControl) return void (await openControl.open());
    if (k === "c") return void (await copyCard());
    if (k === "f") {
      const path = share.clip;
      if (!path && share.done && share.cardsOk) return say(`  ${(await reveal(files.wide)) ? dim("The cards are shown in their folder.") : dim(`The cards are in ${tilde(dirname(files.wide))}`)}`);
      if (!path) return say(`  ${dim(share.done ? "The clip could not be made." : "The clip is still rendering.")}`);
      return say(`  ${(await reveal(path)) ? dim("Shown in its folder.") : dim(`The clip is ${tilde(path)}`)}`);
    }
    if (k === "x" || k === "b") {
      const to = k === "x" ? "x" : "bluesky";
      const { url, text, target } = await compose(to);
      if (stopping) return;
      const copied = !url && await copyCard();
      const ok = await openUrl(target);
      const where = k === "x" ? "X" : "Bluesky";
      if (!ok) return say(`  ${dim(`Could not open a browser. Post on ${where} with this text:`)}\n\n${text}\n`);
      const path = k === "x" ? share.clips.get("vertical") : share.clip;
      const next = url ? " The card preview uses the link." : copied ? " Paste the card into it." : "";
      const attach = !url && path ? ` Attach ${tilde(path)} if you want to use the clip.` : "";
      return say(`  ${dim(`${where} is open with the post written.${next}${attach}`)}`);
    }
    if (k === "l") return link();
    if (k === "t" && serveControl?.canTailnet()) {
      await serveControl.switchToTailnet();
      status.draw(true);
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
            status.set(shareStatus);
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
          status.set(shareStatus);
        }
      }
    }
  }

  async function link({ yes = false } = {}) {
    if (!linksEnabled) return say(`  ${dim(`${LINKS_OFF} Nothing was uploaded.`)}`);
    if (!share.done) return say(`  ${dim("The link needs the clip and cards. Press l again once they are made.")}`);
    if (!share.clip && share.clipNone) return say(`  ${dim("A link needs the clip, and this machine made none. Nothing was uploaded.")}`);
    if (!share.clip || !share.cardsOk) return say(`  ${dim("The share files are incomplete, so there is nothing to link.")}`);
    stop();
    status.clear();
    let still;
    try {
      const shape = files.clips.find((c) => c.path === share.clip).shape;
      still = await makeStill(shape).catch((e) => {
        throw new Error(`the clip's first frame could not be made (${e.message}). Nothing was uploaded`);
      });
      links.useFullLink(await makeLink({ clip: share.clip, still, wide: files.wide, story: files.story, feed: files.feed }, recap, { yes }));
    } catch (e) {
      say(`  ${dim(`The link failed: ${e.message}`)}`);
      if (e.stage === "commit") {
        const outcome = e.cleanup === "deleted"
          ? "The link was removed."
          : e.commitRejected || e.cleanup === "absent"
            ? "No link was published."
            : "Cleanup could not be confirmed; if the link went live, run the delete command above once you're back online.";
        say(`  ${dim(outcome)}`);
      }
    } finally {
      dropStill(still);
    }
    if (stopping) return;
    if (process.stdin.readableEnded) return resolveQuit();
    stop = keys(handle, { background: true });
    status.set(shareStatus);
  }

  function showRenderSummary() {
    if (stopping) return;
    status.clear();
    say("");
    sayClipFiles(share, o.verbose);
    for (const c of share.cards ?? []) say(`  ${dim("Card")}   ${fileLink(c)}`);
    if (!share.cardsOk) say(`  ${dim(`Cards not made: ${share.cardsError}`)}`);
    say("");
    for (const l of post.split("\n")) say(`  ${l}`);
    say("");
    if (quitAsked) {
      resolveQuit();
      return;
    }
    status.set(shareStatus);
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
    sayClipFiles(share, o.verbose);
    for (const { shape } of files.clips) {
      if (!share.clips.has(shape)) say(`  ${dim("Clip")}   ${dim(`not made: quit before the ${shape === "feed" ? "4:5" : "vertical"} clip finished`)}`);
    }
    for (const c of share.cards ?? []) say(`  ${dim("Card")}   ${fileLink(c)}`);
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
  if (!tty) return;
  try { process.stdout.write("\x1b[?25h"); } catch {}
});

main().catch((e) => fail(e?.stack ?? String(e)));
