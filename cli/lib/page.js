import { randomBytes, randomUUID } from "node:crypto";
import { closeSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ownedPrefix } from "./output-temps.js";
import { launch, which } from "./proc.js";
import { removeTemporary, retrySharing, sharingViolation } from "./sharing.js";
import { isCodespacesOrRemote } from "./tailscale.js";
import { overSsh } from "./term.js";

export const pageKeys = Object.freeze({
  challenge: randomBytes(24).toString("base64url"),
  postToken: randomBytes(24).toString("base64url"),
});

const json = (v) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

const slot = (id) => new RegExp(`<script\\b(?=[^>]*\\bid="${id}")(?=[^>]*\\btype="application\\/json")[^>]*>[\\s\\S]*?<\\/script>`);

/**
 * Fills the story page's data slots: `recap` plays the story; `reading` makes the page the reading
 * screen, which waits for the command to write the recap into the same file; `share` names the folder
 * and says whether the clip was made.
 */
export function fillPage(template, slots) {
  let page = template;
  for (const [key, id] of [["recap", "recap"], ["share", "wywo-share"], ["reading", "wywo-reading"],
    ["recapIdentity", "wywo-recap"], ["insights", "wywo-insights"]]) {
    const re = slot(id);
    const value = slots[key];
    if (!re.test(page)) {
      if (key === "recap") throw new Error("the story page has no recap slot");
      if (value === undefined) continue;
      if (key !== "insights" && key !== "recapIdentity") throw new Error(`the story page has no ${id} slot`);
      const data = script(id, value);
      page = /<\/body>/i.test(page) ? page.replace(/<\/body>/i, () => `${data}</body>`) : page + data;
      continue;
    }
    if (value !== undefined) page = page.replace(re, () => script(id, value));
  }
  return page.replace(slot("wywo-keys"), () => script("wywo-keys", pageKeys));
}

function script(id, value) {
  return `<script id="${id}" type="application/json">${json(value)}</script>`;
}

/** Writes beside the target and renames over it, so a browser reading the file never sees half of it. */
export function writePage(template, slots, out) {
  const tmp = `${out}.${randomUUID()}.tmp`;
  const page = fillPage(template, slots);
  const fd = openSync(tmp, "wx", 0o600);
  try {
    try { writeFileSync(fd, page); }
    finally { closeSync(fd); }
    renameOver(tmp, out, page);
  } finally {
    removeTemporary(tmp);
  }
}

function renameOver(tmp, out, page) {
  const firstWriteInPlace = 50;
  const lastTry = 100;
  retrySharing((attempt) => {
    try {
      return renameSync(tmp, out);
    } catch (e) {
      if (attempt < firstWriteInPlace || !sharingViolation(e)) throw e;
      // Chrome shares writes while it reads the page, but keeps its file open.
      return updateOpenPage(out, page);
    }
  }, lastTry);
}

function updateOpenPage(out, page) {
  const stat = lstatSync(out, { bigint: true });
  const changed = () => new Error(`cannot update ${out} in place unless it is the same regular file`);
  if (!stat.isFile()) throw changed();
  const fd = openSync(out, "r+");
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino) throw changed();
    ftruncateSync(fd, 0);
    writeFileSync(fd, page);
  } finally {
    closeSync(fd);
  }
}

export const readTemplate = (file) => readFileSync(file, "utf8");

export function openReadingPage(template, file, homes, heartbeatMs) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const separate = lstatSync(file, { throwIfNoEntry: false }) !== undefined;
  const runId = separate ? randomUUID() : undefined;
  if (separate) file = join(dirname(file), `${ownedPrefix(".wywo-reading-")}${runId}.html`);
  const slots = (state) => ({ reading: { state, writtenAt: Date.now(), homes, runId } });
  writePage(template, slots("reading"), file);
  const inode = () => lstatSync(file, { throwIfNoEntry: false, bigint: true })?.ino;
  let owned = inode();
  const isOurs = () => owned !== undefined && inode() === owned;
  const write = (state = "reading") => {
    if (!isOurs()) return;
    writePage(template, slots(state), file);
    owned = inode();
  };
  if (separate) process.once("exit", () => {
    try { if (isOurs()) removeTemporary(file); } catch {}
  });
  const timer = setInterval(() => { try { write(); } catch {} }, heartbeatMs);
  return {
    opening: openFile(file),
    handoff: runId ? { state: "ready", runId } : undefined,
    stop(state) {
      clearInterval(timer);
      if (state) write(state);
    },
  };
}

/** False when no browser can be shown to the person: over SSH, in Codespaces/containers, or on Linux with no display. */
export function canOpenBrowser(env = process.env, platform = process.platform) {
  if (overSsh(env) || isCodespacesOrRemote(env)) return false;
  if (platform === "darwin" || platform === "win32") return true;
  return Boolean((env.DISPLAY || env.WAYLAND_DISPLAY) && which("xdg-open"));
}

export function openFile(file) {
  if (process.platform === "darwin") return launch("open", [file]);
  if (process.platform === "win32") return launch("cmd", ["/c", "start", "", file]);
  return launch("xdg-open", [file]);
}
