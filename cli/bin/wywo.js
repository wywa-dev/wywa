#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, lstatSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { smarterMode } from "../lib/agent/mode.js";
import { agentHome } from "../lib/agent/service.js";
import { HELP, parseArgs, UsageError } from "../lib/args.js";
import { bin, binDir, PLATFORM, platformName, platformPackage, SUPPORTED, supportedNames } from "../lib/bins.js";
import { evidenceScan, scan } from "../lib/engine.js";
import { composeUrls, facts, POST_UPLOAD_PROMISE, postText } from "../lib/facts.js";
import { findHomes, homeCount, searchedPaths } from "../lib/homes.js";
import { LINKS_OFF, linksEnabled, makeLink, postLinks, removeLink } from "../lib/link.js";
import { canOpenBrowser, openFile, openReadingPage, pageKeys, readTemplate, writePage } from "../lib/page.js";
import { openh264For, openh264Switch } from "../lib/openh264.js";
import { startPostHandoff } from "../lib/post-handoff.js";
import { interruptChildren, killAll, runHere } from "../lib/proc.js";
import { recapError } from "../lib/recap-validation.js";
import { CLIP_UNAVAILABLE, clearShareFiles, dropRenderTemps, dropStill, renderer, startShareRun } from "../lib/render.js";
import { dropScore, dropScoreTemps, makeScore } from "../lib/score.js";
import { copyImage, openUrl, reveal } from "../lib/share.js";
import { removeTemporary, retrySharing } from "../lib/sharing.js";
import { bold, cool, dim, interactive, keys, n, overSsh, saveTerminal, say, secs, star, status, tilde, tty, warm, withQuietInput } from "../lib/term.js";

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
let stopChildren = null;
let stopAgent = null;
let postHandoff = null;
let stopCode = 130;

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
  const grace = finishReading(code >= 128 ? "stopped" : "failed");
  status.clear();
  process.stderr.write(`wywa: ${msg}\n`);
  killAll();
  if (grace) return grace.then(() => { if (!stopping) process.exit(code); });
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
  postHandoff?.close();
  stopCode = code;
  const grace = finishReading("stopped");
  status.clear();
  const restore = restorePlayerTerminal;
  stopChildren = interruptChildren();
  try { stopAgent?.(); } catch {}
  const [{ value: forced }] = await Promise.allSettled([stopChildren.done, playingHere]);
  try {
    if (process.stdin.isRaw) process.stdin.setRawMode(false);
    if (forced) restore?.();
    cleanInterrupt?.();
  } finally {
    if (stopCode) process.stderr.write("Stopped. Run npx wywa again to make your share files.\n");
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
  if (o.version) return void console.log(JSON.parse(readFileSync(join(PKG, "package.json"), "utf8")).version);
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
  const plain = !tty;
  const out = (line) => plain && process.stdout.write(line + "\n");

  let recapFile = o.recap;
  let recap = recapFile ? readRecap(recapFile) : null;
  let homes = null;
  const year = Number((recap?.period?.to ?? o.to).slice(0, 4));
  const outDir = o.outDir ?? (o.insights && o.recap ? dirname(o.recap) : defaultOutDir(year));
  const pageFile = join(outDir, "story.html");
  const templateFile = join(PKG, "page", "story.html");
  const browser = o.open && canOpenBrowser();
  let output;
  const startOutput = () => output ??= startShareRun(outDir, year).catch((e) => fail(e.message));
  if (existsSync(outDir)) startOutput();
  const shareSlot = {
    dir: tilde(outDir), clip: "pending", linksEnabled, interactive,
    terminalRun: linksEnabled && interactive ? randomUUID() : undefined,
  };
  let template, scanned;
  let evidenceFor;
  let pageReady = false;
  let summaryShown = false;
  let smarterSaid = false;
  /** The smarter mode's one line in the summary: said once its agents are done, or at quit with what they left. */
  function saySmarter(quitting = false) {
    const line = summaryShown && !smarterSaid ? agent.summary(quitting) : null;
    if (!line || (!line.final && !quitting)) return;
    smarterSaid = true;
    say(`  ${dim("Smarter mode")}  ${line.text}`);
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
    status.set(() => `  ${cool("✧")} ${dim("Reading your agents' history")}  ${dim(secs(Date.now() - t0))}`);
    const engine = bin(dir, "wrapped");
    try {
      ({ recap, json: scanned } = await scan(engine, o, { yieldToBrowser: Boolean(readingPage) }));
    } catch (e) {
      return fail(e.message);
    }
    if (stopping) return;
    status.clear();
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
  const homesN = f.homes ?? (homes ? homeCount(homes) : null);
  const count = [
    `${n(f.prompts)} prompts`,
    `${n(f.sessions)} sessions`,
    homesN !== null ? `${homesN} ${homesN === 1 ? "home" : "homes"}` : null,
    `read in ${f.scanMs < 1000 ? `${Math.round(f.scanMs)} ms` : secs(f.scanMs)}`,
  ].filter(Boolean);
  say(`  ${warm("✦")} ${count.map((c) => star(c)).join(dim(" · "))}`);
  if (plain && o.numbers) out(count.join(" · "));

  const r = renderer(dir);
  let score = null;
  let settleInterruptedShare = writeStory;
  cleanInterrupt = () => {
    dropScoreTemps(outDir);
    dropRenderTemps(files);
    shareSlot.interactive = false;
    delete shareSlot.postPort;
    try { settleInterruptedShare(); } catch {}
  };
  const scoreFor = async (cues) => {
    if (!score) {
      const timings = await cues();
      if (!stopping) score = await makeScore(PKG, recapFile, timings, outDir);
    }
    return score;
  };
  const playHereWithScore = async () => {
    agent.skipOffer();
    const wav = await scoreFor(() => r.cues().catch(() => []));
    if (!stopping) return playHere(r.player(wav), recapFile);
  };
  let where = "written";
  if (o.here && interactive) {
    const played = await playHereWithScore();
    if (stopping) return;
    if (played === "played") where = "played";
    else if (played === "cannot") say(`  ${dim(`This terminal cannot draw images${browser ? ", so the story opens in your browser" : ""}.`)}`);
  }
  if (where !== "played" && o.open) {
    const opened = opening ? await opening : browser && (await openFile(pageFile));
    if (stopping) return;
    if (opened) where = "opened";
    else if (!o.here && interactive && (await playHereWithScore()) === "played") where = "played";
  }
  if (stopping) return;
  const note = { opened: "opened in your browser", played: "played here", written: o.open ? (overSsh() ? "copy it locally to open in a browser" : "open it in a browser") : "" }[where];
  say(`  ${dim("Story")}  ${tilde(pageFile)}${note ? dim(`  (${note})`) : ""}`);
  say(`  ${dim("Recap")}  ${tilde(recapFile)} ${dim("(private: holds your project names)")}`);
  out(pageFile);
  for (const file of factsFiles) {
    say(`  ${dim("Agent notes")}  ${tilde(file)}`);
    out(file);
  }
  summaryShown = true;
  saySmarter();
  if (f.claudeKeepsDays) {
    const since = f.agentWorkSince ? `Agent work starts ${f.agentWorkSince}: ` : "";
    say(`  ${dim(`${since}Claude Code keeps ${f.claudeKeepsDays} days of it. Set "cleanupPeriodDays": 365 in ~/.claude/settings.json to keep next year whole.`)}`);
  }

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
      dropScore(score);
    }
    if (stopping) return;
    share.done = true;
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
    for (const c of share.cards ?? []) out(c);
    for (const path of share.clips.values()) out(path);
    if (o.numbers) out(`\n${post}`);
    if (share.clipNone) process.stderr.write(`wywa: no clip: ${share.clipNone}\n`);
    if (o.verbose) {
      for (const reason of rendererReasons(share)) process.stderr.write(`wywa: the renderer said: ${reason}\n`);
    }
    for (const error of [share.cardsError, ...share.clipErrors].filter(Boolean)) {
      process.stderr.write(`wywa: some share files failed: ${error}\n`);
      process.exitCode = 1;
    }
    if (o.link) {
      const why = linksEnabled ? "--link lists what would upload and asks first, so it needs a terminal." : LINKS_OFF;
      process.stderr.write(`wywa: ${why} Nothing was uploaded.\n`);
      process.exitCode = 1;
    }
    if (tty) {
      sayClipFiles(share, o.verbose);
      for (const c of share.cards ?? []) say(`  ${dim("Card")}   ${tilde(c)}`);
    }
    await agent.done();
    saySmarter();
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
  try {
    await terminalLoop({ o, files, share, rendering, post, compose, links, recap, agent, saySmarter, makeStill: (shape) => r.still(recapFile, files, shape) });
  } finally {
    clearInterval(heartbeat);
    postHandoff?.close();
  }
}

function rendererReasons(share) {
  return Array.from(share.unavailableClips, ([label, { rendererReason }]) => rendererReason && `${label}: ${rendererReason}`).filter(Boolean);
}

function sayClipFiles(share, verbose) {
  for (const path of share.clips.values()) say(`  ${dim("Clip")}   ${tilde(path)}`);
  if (share.clipNone) say(`  ${dim("Clip")}   ${dim(share.clipNone)}`);
  for (const error of share.clipErrors) say(`  ${dim("Clip")}   ${dim(`not made: ${error}`)}`);
  if (verbose) {
    for (const reason of rendererReasons(share)) say(`         ${dim(`The renderer said: ${reason}`)}`);
  }
}

async function terminalLoop({ o, files, share, rendering, post, compose, links, recap, agent, saySmarter, makeStill }) {
  const keyLine = () => {
    const canLink = linksEnabled && (!share.done || Boolean(share.clip));
    const canShowClip = !share.done || share.clips.size > 0;
    return [
      `${star("c")} ${dim("copy card")}`,
      `${star("f")} ${dim(canShowClip ? "show clip" : "show cards")}`,
      `${star("x")} ${dim("post on X")}`,
      `${star("b")} ${dim("Bluesky")}`,
      canLink ? `${star("l")} ${dim("link")}` : null,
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
    if (!width || stripVTControlCharacters(line).length < width) return line;
    const compact = share.done ? "q quit  c copy card  f show files" : "q quit  making share files";
    // Narrower, the smarter mode's key and its writing status outlast the post keys, then go too.
    const smarter = `${compact}${agent.canChange() ? "  a smarter mode" : ""}${writing() ? "  smarter mode writing" : ""}`;
    return (smarter.length < width ? smarter : compact).slice(0, width - 1);
  };
  status.set(shareStatus);

  let quitAsked = false;
  let busy = false;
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
      say(`  ${dim("Still making the clip. Press q again to leave without it.")}`);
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

  async function link() {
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
      links.useFullLink(await makeLink({ clip: share.clip, still, wide: files.wide, story: files.story, feed: files.feed }, recap));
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

  rendering.then(() => {
    if (stopping) return;
    status.clear();
    say("");
    sayClipFiles(share, o.verbose);
    for (const c of share.cards ?? []) say(`  ${dim("Card")}   ${tilde(c)}`);
    if (!share.cardsOk) say(`  ${dim(`Cards not made: ${share.cardsError}`)}`);
    say("");
    for (const l of post.split("\n")) say(`  ${l}`);
    say("");
    if (quitAsked) say(`  ${dim("Done. Press q to leave.")}`);
    status.set(shareStatus);
    if (o.link) link();
  });

  await finished;
  stop();
  saySmarter(true);
  if (!share.done) {
    status.clear();
    sayClipFiles(share, o.verbose);
    for (const { shape } of files.clips) {
      if (!share.clips.has(shape)) say(`  ${dim("Clip")}   ${dim(`not made: quit before the ${shape === "feed" ? "4:5" : "vertical"} clip finished`)}`);
    }
    for (const c of share.cards ?? []) say(`  ${dim("Card")}   ${tilde(c)}`);
  }
  say(`  ${bold(star("while you were away"))} ${dim("· npx wywa")}`);
  await interrupt(0);
}

process.on("SIGINT", () => void interrupt());
process.on("SIGTERM", () => void interrupt(143));
process.on("SIGHUP", () => void interrupt(129));
process.on("exit", () => tty && process.stdout.write("\x1b[?25h"));

main().catch((e) => fail(e?.stack ?? String(e)));
