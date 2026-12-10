import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { isAbsolute, relative, sep } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";

export const tty = Boolean(process.stdout.isTTY) && !process.env.CI;
export const interactive = tty && Boolean(process.stdin.isTTY) && !process.env.WYWA_NO_INPUT;
export const overSsh = (env = process.env) => env.SSH_CONNECTION !== undefined || env.SSH_TTY !== undefined;
export const noProgress = (env = process.env) => Boolean(env.WYWA_NO_PROGRESS && env.WYWA_NO_PROGRESS !== "0");

let noColorFlag = false;
export function setNoColor(value = true) {
  noColorFlag = Boolean(value);
}
let jsonOutputFlag = false;
export function setJsonOutput(value = true) {
  jsonOutputFlag = Boolean(value);
}
export function isColorEnabled(env = process.env) {
  if (noColorFlag || env.NO_COLOR || env.TERM === "dumb") return false;
  if (env.CLICOLOR_FORCE && env.CLICOLOR_FORCE !== "0") return true;
  return tty;
}
export function isRichTerm(env = process.env) {
  return tty && isColorEnabled(env);
}
export const richTerm = isRichTerm();

const rgb = (r, g, b) => (s) => (isColorEnabled() ? `\x1b[38;2;${r};${g};${b}m${s}\x1b[39m` : String(s));
export const star = rgb(255, 241, 222);
export const warm = rgb(255, 179, 92);
export const cool = rgb(143, 186, 255);
export const dim = rgb(120, 128, 150);
export const accent = warm;
export const key = star;
export const muted = dim;
export const alert = rgb(240, 128, 112);
export const plain = (s) => String(s);
export const bold = (s) => (isColorEnabled() ? `\x1b[1m${s}\x1b[22m` : String(s));

export const LABEL_COL = 9;

let headerPrinted = false;
export function bannerShown() {
  return headerPrinted;
}
export function sayBannerOnce() {
  if (headerPrinted) return;
  headerPrinted = true;
  say(`  ${accent("while you were away")}`);
  say("");
}

/** Word-wraps plain text to at most `width` columns without breaking long tokens like URLs or paths. */
export function wrapLines(text, width = 67) {
  const limit = Math.max(20, width);
  const out = [];
  for (const para of String(text ?? "").split("\n")) {
    if (!para) {
      out.push("");
      continue;
    }
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if (!line) {
        line = word;
      } else if (line.length + 1 + word.length <= limit) {
        line += ` ${word}`;
      } else {
        out.push(line);
        line = word;
      }
    }
    if (line) out.push(line);
  }
  return out;
}

/**
 * Packs styled segments separated by `sep` (default ` · `) into lines that fit `cols`,
 * wrapping at segment boundaries (and `, ` boundaries for `list` segments) with a hanging indent.
 */
export function wrapSegments(segments, { cols = process.stdout.columns || 80, margin = 2, continuation = 4, sep = " · ", sepStyle = muted } = {}) {
  const limit = Number.isFinite(cols) && cols > 20 ? cols : 80;
  const firstPad = " ".repeat(margin);
  const contPad = " ".repeat(continuation);
  const sepRendered = sepStyle(sep);
  const lines = [];
  let cur = "";
  let curLen = 0;

  const startLine = (isFirst) => {
    cur = isFirst ? firstPad : contPad;
    curLen = isFirst ? margin : continuation;
  };
  const flush = () => {
    if (curLen > (lines.length === 0 ? margin : continuation)) lines.push(cur);
    cur = "";
    curLen = 0;
  };
  const isLineEmpty = () => curLen <= (lines.length === 0 ? margin : continuation);

  startLine(true);
  for (const seg of segments) {
    if (!seg) continue;
    if (Array.isArray(seg.list) && seg.list.length > 0) {
      const fullText = seg.list.map((x) => x.text).join(", ");
      const fullRendered = seg.list.map((x) => x.rendered).join(seg.joiner ?? muted(", "));
      const prefixLen = isLineEmpty() ? 0 : sep.length;
      if (curLen + prefixLen + fullText.length <= limit) {
        if (!isLineEmpty()) {
          cur += sepRendered;
          curLen += sep.length;
        }
        cur += fullRendered;
        curLen += fullText.length;
        continue;
      }
      if (!isLineEmpty()) {
        flush();
        startLine(false);
      }
      for (let i = 0; i < seg.list.length; i++) {
        const item = seg.list[i];
        const comma = i < seg.list.length - 1 ? "," : "";
        const commaRendered = i < seg.list.length - 1 ? (seg.comma ?? muted(",")) : "";
        const space = isLineEmpty() ? "" : " ";
        const addLen = space.length + item.text.length + comma.length;
        if (!isLineEmpty() && curLen + addLen > limit) {
          flush();
          startLine(false);
        }
        if (!isLineEmpty()) {
          cur += " ";
          curLen += 1;
        }
        cur += item.rendered + commaRendered;
        curLen += item.text.length + comma.length;
      }
      continue;
    }
    const prefixLen = isLineEmpty() ? 0 : sep.length;
    if (!isLineEmpty() && curLen + prefixLen + seg.text.length > limit) {
      flush();
      startLine(false);
    }
    if (!isLineEmpty()) {
      cur += sepRendered;
      curLen += sep.length;
    }
    cur += seg.rendered;
    curLen += seg.text.length;
  }
  flush();
  return lines;
}

/** Formats a labeled block with a 2-space margin and aligned continuations. Blank lines stay empty. */
export function labelLines(label, lines, { width = LABEL_COL, labelStyle = muted } = {}) {
  const list = Array.isArray(lines) ? lines : [lines];
  const col = Math.max(width, stripAnsi(label).length + 2);
  const pad = " ".repeat(col);
  return list.map((line, i) => {
    const text = String(line ?? "");
    if (i === 0) return `  ${labelStyle(label.padEnd(col))}${text}`;
    return text === "" ? "" : `  ${pad}${text}`;
  });
}

export function sayLabeled(label, lines, opts) {
  for (const line of labelLines(label, lines, opts)) say(line);
}

/** Formats a static key menu in 3, 2 or 1 aligned columns depending on width without ever dropping or renaming a key. */
export function formatKeyMenu(items, { cols = process.stdout.columns || 80, label = "Next", width = LABEL_COL } = {}) {
  if (!items.length) return [];
  const col = Math.max(width, label.length + 2);
  const indent = 2 + col;
  const cells = items.map((item) => ({
    rendered: `${key(item.k)}  ${muted(item.label)}`,
    len: item.k.length + 2 + item.label.length,
  }));
  const maxCols = Number.isFinite(cols) && cols > 0 ? cols : 80;
  const candidates = maxCols >= 72 ? [3, 2, 1] : [2, 1];
  for (const nCols of candidates) {
    const rows = [];
    for (let i = 0; i < cells.length; i += nCols) rows.push(cells.slice(i, i + nCols));
    const colWidths = Array.from({ length: nCols }, (_, c) =>
      rows.reduce((max, row) => Math.max(max, row[c]?.len ?? 0), 0),
    );
    const gutters = nCols === 1 ? [0] : [4, 2];
    for (const gutter of gutters) {
      const total = indent + colWidths.reduce((sum, w, c) => sum + w + (c < nCols - 1 ? gutter : 0), 0);
      if (total <= maxCols || nCols === 1) {
        const lines = rows.map((row) =>
          row.map((cell, c) => (c < row.length - 1 ? cell.rendered + " ".repeat(colWidths[c] - cell.len + gutter) : cell.rendered)).join(""),
        );
        return labelLines(label, lines, { width });
      }
    }
  }
  return labelLines(label, cells.map((c) => c.rendered), { width });
}

/** Formats a single live progress line that never exceeds cols - 1. */
export function formatLiveLine(text, { cols = process.stdout.columns || 80 } = {}) {
  const line = `  ${text}`;
  if (Number.isFinite(cols) && cols > 1 && stripAnsi(line).length >= cols) {
    return clipAnsi(line, cols - 1);
  }
  return line;
}

/** Writes plain progress lines to stderr when not in a TTY (or under --json), unless WYWA_NO_PROGRESS is set. */
export function progress(line) {
  if ((tty && !jsonOutputFlag) || noProgress()) return;
  try { process.stderr.write(`${line}\n`); } catch {}
}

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

/** Wraps text in an OSC 8 hyperlink when stdout is a rich TTY; returns plain text when piped, NO_COLOR, --no-color, CI, or TERM=dumb. */
export function hyperlink(url, label = url) {
  if (!isRichTerm() || !url) return String(label);
  const safe = String(url).replace(/[\x00-\x1f\x7f-\x9f]/g, "");
  if (!safe) return String(label);
  return `\x1b]8;;${safe}\x1b\\${label}\x1b]8;;\x1b\\`;
}

/** Wraps a local file path in an OSC 8 file:// hyperlink when stdout is a rich local TTY (plain text over SSH). */
export function fileLink(absPath, label = tilde(absPath)) {
  if (!isRichTerm() || !absPath || overSsh()) return String(label);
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
let promptDepth = 0;

/** One status line redrawn in place under everything already printed; nothing at all when output is not a terminal, progress is disabled, or a prompt is active. */
export const status = {
  text: null,
  timer: null,
  last: null,
  set(fn) {
    if (!tty || jsonOutputFlag || noProgress()) return;
    this.text = fn;
    if (statusSuspended > 0 || promptDepth > 0) return;
    if (!this.timer) this.timer = setInterval(() => this.draw(), 100);
    this.draw();
  },
  draw(force = false) {
    if (!tty || jsonOutputFlag || noProgress() || statusSuspended > 0 || promptDepth > 0 || !this.text) return;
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
      if (statusSuspended === 0 && promptDepth === 0 && tty && !noProgress() && this.text) {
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
  if (!tty || jsonOutputFlag) return;
  const live = statusSuspended === 0 && promptDepth === 0 && status.text;
  if (live) {
    process.stdout.write("\r\x1b[2K");
    status.last = null;
  }
  process.stdout.write(line + "\n");
  if (live) status.draw(true);
}

let promptQueue = Promise.resolve();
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
export async function withQuietInput(play, onInterrupt, { settleMs = 800 } = {}) {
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
    if (settleMs > 0) await wait(settleMs);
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

/**
 * Reads a single key choice in raw mode. Enter and Ctrl-D return `defaultChoice`.
 * Optional `timeoutMs` resolves with `{ key: defaultChoice, timedOut: true }`.
 */
export function askKey({ prompt = "", choices, defaultChoice = "n", timeoutMs = 0, interrupt = null, signal = null, escapeValue = undefined } = {}) {
  if (signal?.aborted) return Promise.resolve({ key: undefined, timedOut: false, aborted: true });
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    const finish = (result) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      stop();
      process.stdin.off("end", onEnd);
      signal?.removeEventListener("abort", onAbort);
      if (prompt) process.stdout.write("\n");
      resolve(result);
    };
    const onAbort = () => finish({ key: undefined, timedOut: false, aborted: true });
    const onEnd = () => finish({ key: defaultChoice, timedOut: false, eof: true });
    const stop = keys((input) => {
      if (input.includes("\x03")) {
        finish({ key: undefined, timedOut: false, interrupted: true });
        for (const k of input) if (k === "\x03") void interrupt?.();
        return;
      }
      const ch = input[0]?.toLowerCase();
      if (ch === "\r" || ch === "\n" || ch === "\x04") {
        finish({ key: defaultChoice, timedOut: false });
      } else if (ch === "\x1b") {
        finish({ key: escapeValue, timedOut: false });
      } else if (choices.includes(ch)) {
        finish({ key: ch, timedOut: false });
      } else {
        return false;
      }
    });
    if (prompt) process.stdout.write(prompt);
    process.stdin.on("end", onEnd);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (timeoutMs > 0) {
      timer = setTimeout(() => finish({ key: defaultChoice, timedOut: true }), timeoutMs);
    }
  });
}
