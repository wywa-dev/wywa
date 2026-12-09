import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { isAbsolute, relative, sep } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";

export const tty = Boolean(process.stdout.isTTY) && !process.env.CI;
export const interactive = tty && Boolean(process.stdin.isTTY);
export const overSsh = (env = process.env) => env.SSH_CONNECTION !== undefined || env.SSH_TTY !== undefined;
const color = tty && !process.env.NO_COLOR && process.env.TERM !== "dumb";
export const richTerm = color;

const rgb = (r, g, b) => (s) => (color ? `\x1b[38;2;${r};${g};${b}m${s}\x1b[39m` : String(s));
export const star = rgb(255, 241, 222);
export const warm = rgb(255, 179, 92);
export const cool = rgb(143, 186, 255);
export const dim = rgb(120, 128, 150);
export const bold = (s) => (color ? `\x1b[1m${s}\x1b[22m` : String(s));

const OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const ANSI_TOKEN_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

export function stripAnsi(str) {
  return stripVTControlCharacters(String(str ?? "")).replace(OSC_RE, "");
}

/** Truncates a string to at most `maxCols` visible characters while preserving ANSI/OSC sequences and closing open styles. */
export function clipAnsi(str, maxCols) {
  const s = String(str ?? "");
  if (!Number.isFinite(maxCols) || maxCols <= 0) return "";
  if (stripAnsi(s).length <= maxCols) return s;
  let out = "";
  let visible = 0;
  let idx = 0;
  let hasSgr = false;
  let inOsc8 = false;
  for (const m of s.matchAll(ANSI_TOKEN_RE)) {
    const start = m.index;
    if (start > idx) {
      for (const ch of s.slice(idx, start)) {
        if (visible >= maxCols) break;
        out += ch;
        visible++;
      }
      if (visible >= maxCols) break;
    }
    const seq = m[0];
    if (seq.startsWith("\x1b[") && seq.endsWith("m")) hasSgr = true;
    if (seq.startsWith("\x1b]8;;")) inOsc8 = seq !== "\x1b]8;;\x1b\\" && seq !== "\x1b]8;;\x07";
    out += seq;
    idx = start + seq.length;
  }
  if (visible < maxCols && idx < s.length) {
    for (const ch of s.slice(idx)) {
      if (visible >= maxCols) break;
      out += ch;
      visible++;
    }
  }
  if (inOsc8) out += "\x1b]8;;\x1b\\";
  if (hasSgr) out += "\x1b[0m";
  return out;
}

/** Wraps text in an OSC 8 hyperlink when stdout is a rich TTY; returns plain text when piped, NO_COLOR, CI, or TERM=dumb. */
export function hyperlink(url, label = url) {
  if (!richTerm || !url) return String(label);
  const safe = String(url).replace(/[\x00-\x1f\x7f-\x9f]/g, "");
  if (!safe) return String(label);
  return `\x1b]8;;${safe}\x1b\\${label}\x1b]8;;\x1b\\`;
}

/** Wraps a local file path in an OSC 8 file:// hyperlink when stdout is a rich local TTY (plain text over SSH). */
export function fileLink(absPath, label = tilde(absPath)) {
  if (!richTerm || !absPath || overSsh()) return String(label);
  try {
    return hyperlink(pathToFileURL(absPath).href, label);
  } catch {
    return String(label);
  }
}

/** Copies text to the user's terminal clipboard via OSC 52. */
export function copyOsc52(text, stream = process.stdout) {
  if (!tty || !text) return false;
  const b64 = Buffer.from(String(text), "utf8").toString("base64");
  stream.write(`\x1b]52;c;${b64}\x1b\\`);
  return true;
}

/** Formats an epoch timestamp in local wall-clock time with timezone abbreviation. */
export function formatLocalTime(ms) {
  const d = new Date(ms);
  const pad = (x) => String(x).padStart(2, "0");
  const base = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  try {
    const tz = new Intl.DateTimeFormat("en-US", { timeZoneName: "short" })
      .formatToParts(d)
      .find((p) => p.type === "timeZoneName")?.value;
    return tz ? `${base} ${tz}` : base;
  } catch {
    return base;
  }
}

export const n = (x) => Math.round(Number(x) || 0).toLocaleString("en-US");
export const secs = (ms) => `${((Number(ms) || 0) / 1000).toFixed(1)} s`;
export const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;

const HOME = homedir();
export function tilde(path) {
  if (!HOME || !isAbsolute(path)) return path;
  const within = relative(HOME, path);
  if (!within) return "~";
  return isAbsolute(within) || within === ".." || within.startsWith(`..${sep}`) ? path : `~/${within.split(sep).join("/")}`;
}

/** Saves the tty settings so the CLI can reset them if the player has to be killed. */
export function saveTerminal() {
  const stty = (arg) => spawnSync("stty", [arg], { stdio: ["inherit", "pipe", "ignore"], encoding: "utf8", timeout: 250 });
  const mode = process.platform === "win32" ? "" : stty("-g").stdout?.trim();
  return () => {
    if (mode) stty(mode);
    process.stdout.write("\x1b_Ga=d,d=I,i=1,q=2\x1b\\\x1b[?2026l\x1b[?25h\x1b[?1049l");
  };
}

/** Saves and restores tty flags via `stty -g` without emitting graphics escape sequences. */
export function saveStty() {
  const stty = (arg) => spawnSync("stty", [arg], { stdio: ["inherit", "pipe", "ignore"], encoding: "utf8", timeout: 250 });
  const mode = process.platform === "win32" || !process.stdin.isTTY ? "" : stty("-g").stdout?.trim();
  return () => {
    if (mode) stty(mode);
  };
}

let statusSuspended = 0;

/** One status line redrawn in place under everything already printed; nothing at all when output is not a terminal. */
export const status = {
  text: null,
  timer: null,
  last: null,
  set(fn) {
    if (!tty) return;
    this.text = fn;
    if (statusSuspended > 0) return;
    if (!this.timer) this.timer = setInterval(() => this.draw(), 100);
    this.draw();
  },
  draw(force = false) {
    if (!tty || statusSuspended > 0 || !this.text) return;
    let rendered = String(this.text());
    const cols = process.stdout.columns;
    if (cols && cols > 1 && stripAnsi(rendered).length >= cols) {
      rendered = clipAnsi(rendered, cols - 1);
    }
    if (!force && rendered === this.last) return;
    this.last = rendered;
    process.stdout.write(`\r\x1b[2K${rendered}`);
  },
  clear() {
    if (!tty) return;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (statusSuspended === 0 && (this.text !== null || this.last !== null)) process.stdout.write("\r\x1b[2K");
    this.text = null;
    this.last = null;
  },
  suspend() {
    statusSuspended++;
    if (statusSuspended === 1 && tty) {
      if (this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
      if (this.text !== null || this.last !== null) {
        process.stdout.write("\r\x1b[2K");
        this.last = null;
      }
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      statusSuspended = Math.max(0, statusSuspended - 1);
      if (statusSuspended === 0 && tty && this.text) {
        if (!this.timer) this.timer = setInterval(() => this.draw(), 100);
        this.draw(true);
      }
    };
  },
};

if (tty) {
  process.stdout.on("resize", () => {
    status.last = null;
    status.draw(true);
  });
}

export function say(line = "") {
  if (!tty) return;
  const live = statusSuspended === 0 && status.text;
  if (live) {
    process.stdout.write("\r\x1b[2K");
    status.last = null;
  }
  process.stdout.write(line + "\n");
  if (live) status.draw(true);
}

let promptQueue = Promise.resolve();
let promptDepth = 0;
const afterPromptQueue = [];

/** Runs `fn` now if no interactive prompt owns the screen, or right after queued prompts finish (before the status bar redraws). */
export function afterPrompt(fn) {
  if (promptDepth === 0) {
    fn();
    return;
  }
  afterPromptQueue.push(fn);
}

/** Gives one prompt exclusive ownership of the terminal: suspends the live status line and serializes concurrent prompts. */
export function withPrompt(action) {
  promptDepth++;
  const current = promptQueue.then(async () => {
    const resume = status.suspend();
    try {
      return await action();
    } finally {
      promptDepth = Math.max(0, promptDepth - 1);
      if (promptDepth === 0) {
        const queued = afterPromptQueue.splice(0);
        for (const fn of queued) fn();
      }
      resume();
    }
  });
  promptQueue = current.catch(() => {});
  return current;
}

const keyHandlers = [];
let foregroundActive = false;
let foreground = Promise.resolve();

function dispatchKeys(input) {
  if (foregroundActive) return;
  for (const handler of [...keyHandlers].reverse()) {
    if (handler(input) !== false) return;
  }
}

/** Gives a prompt first refusal on keys while the background key bar is active. */
export function keys(handler, { background = false } = {}) {
  const stdin = process.stdin;
  if (!keyHandlers.length) {
    if (!foregroundActive) {
      stdin.setRawMode(true);
      stdin.resume();
    }
    stdin.setEncoding("utf8");
    stdin.on("data", dispatchKeys);
  }
  if (background) keyHandlers.unshift(handler);
  else keyHandlers.push(handler);
  return () => {
    const index = keyHandlers.indexOf(handler);
    if (index < 0) return;
    keyHandlers.splice(index, 1);
    if (!keyHandlers.length) {
      stdin.off("data", dispatchKeys);
      if (!foregroundActive) {
        stdin.setRawMode(false);
        stdin.pause();
      }
    }
  };
}

export function withForegroundInput(action) {
  const current = foreground.then(async () => {
    const stdin = process.stdin;
    const wasRaw = Boolean(stdin.isTTY && stdin.isRaw);
    foregroundActive = true;
    stdin.pause();
    if (stdin.isTTY) stdin.setRawMode(false);
    try {
      return await action(stdin);
    } finally {
      foregroundActive = false;
      if (keyHandlers.length || wasRaw) {
        if (stdin.isTTY) stdin.setRawMode(true);
        stdin.resume();
      } else stdin.pause();
    }
  });
  foreground = current.catch(() => {});
  return current;
}

/** Keeps replies from echoing while the player reads and while late replies drain after it exits. */
export async function withQuietInput(play, onInterrupt) {
  const stdin = process.stdin;
  const wasRaw = stdin.isRaw;
  stdin.setRawMode(true);
  try {
    return await play();
  } finally {
    const inspect = (chunk) => {
      for (const key of String(chunk)) if (key === "\u0003") onInterrupt();
    };
    stdin.on("data", inspect);
    stdin.resume();
    await wait(800);
    stdin.pause();
    stdin.off("data", inspect);
    let chunk;
    while ((chunk = stdin.read()) !== null) inspect(chunk);
    stdin.setRawMode(wasRaw);
  }
}

/** Reads one line from the terminal with the cursor shown. Ctrl-D (end of input) answers with an empty line, which every question takes as no. */
export function ask(question) {
  const resume = status.suspend();
  return withForegroundInput((stdin) => new Promise((resolve) => {
    const answer = (text) => {
      stdin.off("data", onData);
      stdin.off("end", onEnd);
      resolve(text);
    };
    const onData = (d) => answer(String(d).trim());
    const onEnd = () => answer("");
    process.stdout.write(question);
    stdin.setEncoding("utf8");
    stdin.on("data", onData);
    stdin.on("end", onEnd);
    stdin.resume();
  })).finally(resume);
}
