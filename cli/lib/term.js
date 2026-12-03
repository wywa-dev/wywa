import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { isAbsolute, relative, sep } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

export const tty = Boolean(process.stdout.isTTY) && !process.env.CI;
export const interactive = tty && Boolean(process.stdin.isTTY);
export const overSsh = (env = process.env) => env.SSH_CONNECTION !== undefined || env.SSH_TTY !== undefined;
const color = tty && !process.env.NO_COLOR && process.env.TERM !== "dumb";

const rgb = (r, g, b) => (s) => (color ? `\x1b[38;2;${r};${g};${b}m${s}\x1b[39m` : String(s));
export const star = rgb(255, 241, 222);
export const warm = rgb(255, 179, 92);
export const cool = rgb(143, 186, 255);
export const dim = rgb(120, 128, 150);
export const bold = (s) => (color ? `\x1b[1m${s}\x1b[22m` : String(s));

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

/** One status line redrawn in place under everything already printed; nothing at all when output is not a terminal. */
export const status = {
  text: null,
  timer: null,
  set(fn) {
    if (!tty) return;
    this.text = fn;
    if (!this.timer) this.timer = setInterval(() => this.draw(), 100);
    this.draw();
  },
  draw() {
    if (this.text) process.stdout.write(`\r\x1b[2K${this.text()}`);
  },
  clear() {
    if (!tty) return;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.text) process.stdout.write("\r\x1b[2K");
    this.text = null;
  },
};

export function say(line = "") {
  if (!tty) return;
  const live = status.text;
  if (live) process.stdout.write("\r\x1b[2K");
  process.stdout.write(line + "\n");
  if (live) status.draw();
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
    foregroundActive = true;
    stdin.pause();
    stdin.setRawMode(false);
    try {
      return await action(stdin);
    } finally {
      foregroundActive = false;
      if (keyHandlers.length) {
        stdin.setRawMode(true);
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
  }));
}
