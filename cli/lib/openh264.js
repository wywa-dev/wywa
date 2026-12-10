import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { isAbsolute, join } from "node:path";
import { promptTimeoutMs } from "./agent/consent.js";
import { readSettings, saveSetting, settingsFile } from "./settings.js";
import { accent, askKey, bannerShown, dim, key, mb, muted, plain, say, sayBannerOnce, tilde, warm, withPrompt, wrapLines } from "./term.js";

/** The text Cisco's licence requires wherever the person controls the use of its binary. */
export const CISCO_NOTICE = "OpenH264 Video Codec provided by Cisco Systems, Inc.";

/** The switch Cisco's licence asks for, as the person types it. */
export const SWITCH = { on: "npx wywa --openh264 on", off: "npx wywa --openh264 off", remove: "npx wywa --openh264 remove" };

/** $XDG_CACHE_HOME/wywo/openh264, or ~/.cache/wywo/openh264. */
export function cacheDir(env, home) {
  const xdg = env.XDG_CACHE_HOME;
  return join(xdg && isAbsolute(xdg) ? xdg : join(home, ".cache"), "wywo", "openh264");
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** The cached library, left as it is: "ok" with its path, "missing", or "mismatch" when the file there is not Cisco's. */
export function inspect(want, dir) {
  const path = join(dir, want.file);
  if (!existsSync(path)) return { state: "missing", path };
  let got = null;
  try {
    got = sha256(readFileSync(path));
  } catch {}
  return { state: got === want.sha256 ? "ok" : "mismatch", path };
}

/** The cached library: "ok" with its path, "missing", or "mismatch" once a file that is not Cisco's has been deleted. */
export function cached(want, dir) {
  const have = inspect(want, dir);
  if (have.state === "mismatch") rmSync(have.path, { force: true });
  return have;
}

/**
 * Whether the person has Cisco's OpenH264 switched on: { on, file, saved } or { on: false, file, error }. It is on until
 * they turn it off. A settings file that cannot be read leaves it off, so a damaged file never undoes an off.
 */
export function openh264Setting(env, home) {
  const file = settingsFile(env, home);
  const { values, error } = readSettings(file);
  if (error) return { on: false, file, error };
  const v = values.openh264;
  if (v === undefined || v === "on") return { on: true, file, saved: v === "on" };
  if (v === "off") return { on: false, file, saved: true };
  return { on: false, file, error: `its openh264 is ${JSON.stringify(v)}, not "on" or "off"` };
}

const offWhy = (s) =>
  s.error
    ? `Cisco's OpenH264 is off because ${tilde(s.file)} could not be read (${s.error}). Turn it on with ${SWITCH.on}.`
    : `Cisco's OpenH264 is off. Turn it on with ${SWITCH.on}.`;

/** False when this machine has no address beyond loopback and link-local, so a download cannot work. */
export function online(interfaces = networkInterfaces()) {
  return Object.values(interfaces)
    .flat()
    .some((a) => a && !a.internal && !/^(fe80:|169\.254\.)/i.test(a.address));
}

/** What the person reads before saying yes, no, or never ask again. Fits 80 columns. */
export function question(want, dir, { second = false, skipBanner = false, consented = false } = {}) {
  const host = new URL(want.url).host;
  const body = `Linux has no video encoder wywa is allowed to ship. Cisco gives one away: OpenH264, ${mb(want.bytes)} from ${host}, checked before use and kept in ${tilde(dir)}. Without it you still get the story and the cards, just no clip.`;
  if (consented) {
    return [
      ...(skipBanner ? [] : [`  ${accent("while you were away")}`, ""]),
      ...wrapLines(body, 76).map((l) => `  ${muted(l)}`),
      "",
      `  ${muted("Downloading it now (you passed --yes-download).")}`,
      "",
      `  ${muted(CISCO_NOTICE)}`,
    ];
  }
  const header = second
    ? [
        `  ${plain("One more, for the video clip (Linux only, asked once):")}`,
        "",
      ]
    : [
        ...(skipBanner ? [] : [`  ${accent("while you were away")}`, ""]),
        `  ${plain("One question before your story (Linux only, asked once):")}`,
        "",
      ];
  return [
    ...header,
    ...wrapLines(body, 76).map((l) => `  ${muted(l)}`),
    "",
    `    ${key("y")}  ${muted("download it")}`,
    `    ${key("n")}  ${muted("not this time")}`,
    `    ${key("o")}  ${muted(`never ask again (${SWITCH.on} brings it back)`)}`,
    "",
    `  ${muted(CISCO_NOTICE)}`,
  ];
}

function fixCommand(o, tty) {
  if (o?.link) return !tty || o.yes ? "npx wywa --yes-download --link --yes" : "npx wywa --yes-download --link";
  return "npx wywa --yes-download";
}

/**
 * Cisco's OpenH264 for the clip on Linux: { path } for the verified copy in the cache or one downloaded after explicit
 * consent (an interactive yes or `--yes-download`, including without a terminal), else { path: null, why } naming the
 * exact command that fixes it (null when the renderer names no library for this machine). Switched off, it reads
 * nothing and asks nothing. Never downloads without `--yes-download` when stdout is not a terminal, offline, after a
 * no, or with `--no-download`. The download module is loaded only after consent.
 */
export async function openh264For({ o, renderer, tty, interactive, env, home, pkgRoot, second = false, interrupt = null, signal = null, onReady = null }) {
  let readyCalled = false;
  const markReady = () => {
    if (!readyCalled) {
      readyCalled = true;
      onReady?.();
    }
  };
  const none = (why) => {
    markReady();
    return { path: null, why };
  };
  const fixCmd = fixCommand(o, tty);
  const setting = openh264Setting(env, home);
  if (!setting.on) return none(offWhy(setting), "openh264_off");
  let want;
  try {
    want = await renderer.openh264();
  } catch {
    return none(null);
  }
  const dir = cacheDir(env, home);
  const have = cached(want, dir);
  if (have.state === "ok") {
    markReady();
    return { path: have.path };
  }
  if (have.state === "mismatch") return none(`The OpenH264 library in ${tilde(dir)} was not Cisco's (its SHA-256 did not match), so it was deleted. Run ${fixCmd} to download it again.`, "openh264_mismatch");
  if (o.noDownload) return none(`--no-download left out Cisco's OpenH264, which the clip needs on Linux. Run ${fixCmd} to download it.`, "openh264_no_download");
  if (!o.yesDownload && !tty) return none(`On Linux the clip needs Cisco's OpenH264, which wywa downloads only with your consent. Run ${fixCmd} to download it without asking, or run npx wywa in a terminal.`, "openh264_non_tty");
  if (!online()) return none(`The clip needs Cisco's OpenH264, and this machine is offline. Run ${fixCmd} once this machine is online.`, "openh264_offline");
  if (!o.yesDownload && !interactive) return none(`The clip needs Cisco's OpenH264, and wywa cannot ask about it because stdin is not a terminal. Run ${fixCmd} to download it without asking.`, "openh264_non_interactive");
  if (signal?.aborted) return none(null, "aborted");
  const host = new URL(want.url).host;
  if (!o.yesDownload) {
    const promptPromise = withPrompt(async () => {
      if (signal?.aborted) return { choice: "aborted", timedOut: false };
      const isSecond = typeof second === "function" ? second() : Boolean(second);
      const hadBanner = bannerShown();
      if (!isSecond && !hadBanner) sayBannerOnce();
      else say("");
      for (const l of question(want, dir, { second: isSecond, skipBanner: true })) say(l);
      say("");
      const timeoutMs = promptTimeoutMs(env);
      const { key: answer, timedOut, aborted, interrupted } = await askKey({
        prompt: `  ${plain("Choose y, n or o. Enter means no.")}  `,
        choices: ["y", "n", "o"],
        defaultChoice: "n",
        timeoutMs,
        interrupt,
        signal,
        escapeValue: "n",
      });
      if (aborted || interrupted) return { choice: "aborted", timedOut: false };
      if (answer === "o") {
        try { saveSetting(setting.file, "openh264", "off"); } catch {}
        say(`  ${muted(`OpenH264 turned off. Run ${SWITCH.on} to bring it back.`)}`);
        return { choice: "off", timedOut: false };
      }
      if (answer !== "y") {
        const timeoutSecs = Math.max(1, Math.round(timeoutMs / 1000));
        say(`  ${muted(timedOut ? `No answer after ${timeoutSecs} s; nothing downloaded.` : "Nothing downloaded.")}`);
        return { choice: "no", timedOut };
      }
      return { choice: "yes", timedOut: false };
    });
    markReady();
    const { choice } = await promptPromise;
    if (choice === "aborted") return none(null, "aborted");
    if (choice === "off") return none(offWhy({ on: false, file: setting.file }), "openh264_off");
    if (choice !== "yes") {
      return none(`You said no to Cisco's OpenH264, which the clip needs on Linux. Run ${fixCmd} next time; ${SWITCH.off} stops the question.`, "openh264_declined");
    }
  } else if (tty) {
    markReady();
    const isSecond = typeof second === "function" ? second() : Boolean(second);
    if (!isSecond && !bannerShown()) sayBannerOnce();
    else say("");
    for (const l of question(want, dir, { second: isSecond, skipBanner: true, consented: true })) say(l);
  } else {
    markReady();
    process.stderr.write(`wywa: Downloading Cisco's OpenH264 2.7.0 for Linux ${process.arch} (about ${mb(want.bytes)}) from ${host}, checked against its SHA-256, into ${tilde(dir)}.\n`);
    process.stderr.write(`wywa: ${CISCO_NOTICE}\n`);
  }
  if (tty) say(`  ${muted(`Downloading from ${host}…`)}`);
  const { download } = await import("./openh264-fetch.js");
  const got = await download(want, dir, join(pkgRoot, "OPENH264-LICENSE.txt"));
  if (got.path) {
    if (tty) say(`  ${muted(`Cisco's OpenH264 2.7.0 is in ${tilde(dir)}, checked against its SHA-256. Its licence is beside it.`)}`);
    else process.stderr.write(`wywa: Cisco's OpenH264 2.7.0 is in ${tilde(dir)}, checked against its SHA-256.\n`);
    return { path: got.path };
  }
  const failMsg = got.mismatch ? "The download did not match Cisco's SHA-256, so it was thrown away." : `Could not download it: ${got.error}.`;
  if (tty) say(`  ${muted(failMsg)}`);
  else process.stderr.write(`wywa: ${failMsg}\n`);
  return none(`Cisco's OpenH264 ${got.mismatch ? "did not arrive intact" : "could not be downloaded"}, so there is no clip. Run ${fixCmd} to try again.`, "openh264_download_failed");
}

/**
 * `wywa --openh264 on|off|status|remove`: the person turns Cisco's OpenH264 off, back on, or off with its downloaded
 * copy deleted, as Cisco's licence asks. Off keeps the copy. Returns the lines to print, ending with Cisco's text.
 */
export async function openh264Switch(action, { env, home, platform = process.platform, renderer }) {
  if (platform !== "linux") {
    const os = { darwin: "macOS", win32: "Windows" }[platform] ?? platform;
    return [`Not needed on ${os}: the clip uses the system's own video encoder.`];
  }
  const file = settingsFile(env, home);
  const dir = cacheDir(env, home);
  const lines = [];
  if (action === "remove") {
    saveSetting(file, "openh264", "off");
    const had = existsSync(dir);
    rmSync(dir, { recursive: true, force: true });
    lines.push(had ? `Cisco's OpenH264 is off, and its downloaded copy in ${tilde(dir)} is deleted.` : "Cisco's OpenH264 is off. There was no downloaded copy to delete.");
    lines.push(`Turn it back on with ${SWITCH.on}; wywa then asks before downloading it again.`);
    return [...lines, CISCO_NOTICE];
  }
  if (action === "on" || action === "off") saveSetting(file, "openh264", action);
  const copy = await copyIn(dir, renderer);
  const hasCopy = copy.state !== "missing";
  if (action === "on") {
    lines.push(copy.state === "ok" ? `Cisco's OpenH264 is on. wywa makes the clip with the checked copy in ${tilde(dir)}.` : "Cisco's OpenH264 is on. wywa asks before downloading it from Cisco the next time it makes a clip.");
    lines.push(`Turn it off with ${SWITCH.off}.`);
  } else if (action === "off") {
    lines.push("Cisco's OpenH264 is off. wywa will not use it or ask to download it, so it makes no clip.");
    if (hasCopy) lines.push(`Its downloaded copy stays in ${tilde(dir)}; ${SWITCH.remove} deletes it.`);
    lines.push(`Turn it back on with ${SWITCH.on}.`);
  } else {
    const setting = openh264Setting(env, home);
    const where = tilde(copy.path ?? "");
    if (setting.error) lines.push(`Cisco's OpenH264 is off: ${tilde(file)} could not be read (${setting.error}).`);
    else lines.push(`Cisco's OpenH264 is ${setting.on ? "on" : "off"}${setting.saved ? `, saved in ${tilde(file)}` : " (the default)"}.`);
    lines.push(
      {
        ok: `Downloaded copy: ${where}, checked against Cisco's SHA-256.`,
        mismatch: `Downloaded copy: ${where} is not Cisco's: its SHA-256 does not match.`,
        unchecked: `Downloaded copy: ${where}, not checked.`,
        missing: "Downloaded copy: none.",
      }[copy.state],
    );
    lines.push(setting.on ? `Turn it off with ${SWITCH.off}.` : `Turn it on with ${SWITCH.on}.`);
    if (hasCopy) lines.push(`${SWITCH.remove} turns it off and deletes the copy.`);
  }
  return [...lines, CISCO_NOTICE];
}

/** The copy in the cache, checked against the renderer's hash when it can say which file is Cisco's. */
async function copyIn(dir, renderer) {
  let want = null;
  try {
    want = await renderer?.openh264();
  } catch {}
  if (want) return inspect(want, dir);
  const file = existsSync(dir) ? readdirSync(dir).find((f) => f.startsWith("libopenh264")) : undefined;
  return file ? { state: "unchecked", path: join(dir, file) } : { state: "missing" };
}
