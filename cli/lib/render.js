import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { bin } from "./bins.js";
import { decodePng, encodeJpeg } from "./jpeg.js";
import { lockOutput, updateLockState } from "./output-lock.js";
import { localOwner, ownerScope, pidGone } from "./output-owner.js";
import { sweepOutputTemps } from "./output-temps.js";
import { run } from "./proc.js";
import { removeTemporary, retrySharing } from "./sharing.js";

const CLIP_SHAPES = ["feed", "vertical"];
const CARDS = { wide: "card-1200x675.png", story: "card-1080x1920.png", feed: "card-1080x1350.png" };
const THEN_AND_NOW = { wide: "then-and-now-1200x675.png", story: "then-and-now-1080x1920.png", feed: "then-and-now-1080x1350.png" };
const TEMP_OWNER = ".wywo-render-owner";
const TEMP_MAX_AGE = 24 * 60 * 60_000;

export const shareFiles = (dir, year) => ({
  clips: CLIP_SHAPES.map((shape) => ({
    shape,
    path: join(dir, `while-you-were-away-${year}${shape === "vertical" ? "-vertical" : ""}.mp4`),
  })),
  wide: join(dir, `while-you-were-away-${year}-wide.png`),
  story: join(dir, `while-you-were-away-${year}-story.png`),
  feed: join(dir, `while-you-were-away-${year}-feed.png`),
  /** "How your year changed" as a card, first month against last: written beside the others, never uploaded. */
  thenAndNow: {
    wide: join(dir, `while-you-were-away-${year}-then-and-now-wide.png`),
    story: join(dir, `while-you-were-away-${year}-then-and-now-story.png`),
    feed: join(dir, `while-you-were-away-${year}-then-and-now-feed.png`),
  },
});

export async function startShareRun(dir, year) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  await lockOutput(join(dir, ".wywo-lock"));
  sweepOutputTemps(dir);
  return shareFiles(dir, year);
}

export function updateShareLock(dir, state) {
  updateLockState(join(dir, ".wywo-lock"), state);
}

export async function clearShareFiles(dir, files) {
  const clips = files.clips.flatMap(({ path }) => [basename(path), `${basename(path)}.part`]);
  const still = stillName(files);
  const media = new Set([
    ...clips,
    ...[files.wide, files.story, files.feed, ...Object.values(files.thenAndNow)].map((path) => basename(path)),
    still,
  ]);
  const cards = [...Object.values(CARDS), ...Object.values(THEN_AND_NOW)];
  const staging = {
    cards: cards.flatMap((name) => [name, `${name}.part`]),
    clip: clips,
    still: [still, "frame.png", "frame.png.part"],
  };
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (!entry.isDirectory() && media.has(entry.name)) retrySharing(() => rmSync(path, { force: true }));
    const match = entry.isDirectory() && /^\.(cards|clip|still)-([1-9]\d*)-[A-Za-z0-9]{6}$/.exec(entry.name);
    if (match && await abandonedTemp(path, Number(match[2]), staging[match[1]])) dropTemp(path);
  }
}

async function abandonedTemp(dir, pid, names) {
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    if (!entries.some((entry) => entry.isFile() && entry.name === TEMP_OWNER)) return false;
    if (!entries.every((entry) => entry.isFile() && (entry.name === TEMP_OWNER || names.includes(entry.name)))) return false;
    const file = join(dir, TEMP_OWNER);
    const owner = JSON.parse(readFileSync(file, "utf8"));
    if (!Number.isSafeInteger(pid) || owner?.pid !== pid) return false;
    const age = Date.now() - lstatSync(file).mtimeMs;
    const scope = ownerScope(owner, await localOwner(), age);
    if (scope === "local") return pidGone(pid);
    return scope === "previous-boot" || age > TEMP_MAX_AGE;
  } catch {
    return false;
  }
}

const stillName = (files) => basename(files.wide).replace(/-wide\.png$/, "-first-frame.jpg");

/** Temporary folders that exist right now. An exit skips every finally, so whatever is left goes when the process does. */
const temps = new Set();
process.on("exit", () => {
  for (const dir of temps) dropTemp(dir);
});
async function makeTemp(file, kind) {
  const identity = await localOwner();
  const parent = dirname(file);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(parent, `.${kind}-${process.pid}-`));
  temps.add(dir);
  try {
    writeFileSync(join(dir, TEMP_OWNER), JSON.stringify({ pid: process.pid, ...identity }), { flag: "wx", mode: 0o600 });
    return dir;
  } catch (error) {
    dropTemp(dir);
    throw error;
  }
}
function dropTemp(dir) {
  if (removeTemporary(dir, { recursive: true })) temps.delete(dir);
}

const promote = (from, to) => retrySharing(() => renameSync(from, to));

/** The link's still is made only when the person asks for a link, and removed once the link is made or refused. */
export function dropStill(path) {
  if (path && temps.has(dirname(path))) dropTemp(dirname(path));
}

/** Quality 90 keeps the sky's points crisp: the sample year's first frame is about 100 KB in either shape. */
const STILL_QUALITY = 90;

export function dropRenderTemps(files) {
  for (const dir of temps) if (dirname(dir) === dirname(files.wide)) dropTemp(dir);
}

/** `wywo-render clip` exits with this when the machine cannot make a clip, and says why in one line on stderr. */
export const CLIP_UNAVAILABLE = 4;

const must = async (p) => {
  const r = await p;
  if (r.code !== 0) throw Object.assign(new Error(r.err.trim().split("\n").pop() || `exit ${r.code}`), { code: r.code });
  return r;
};

/** render-native's wywo-render: the clip, its first frame, its cues, the three cards and the terminal player. It hides personal text itself. */
export function renderer(dir) {
  const exe = bin(dir, "wywo-render");
  return {
    async cues() {
      return JSON.parse((await must(run(exe, ["cues"], { stdout: "pipe" }))).out);
    },
    async cards(recap, files) {
      const tmp = await makeTemp(files.wide, "cards");
      try {
        await must(run(exe, ["cards", recap, "--out-dir", tmp], { background: true }));
        const made = [];
        for (const [size, name] of Object.entries(CARDS)) {
          promote(join(tmp, name), files[size]);
          made.push(files[size]);
        }
        for (const [size, name] of Object.entries(THEN_AND_NOW)) {
          const path = files.thenAndNow?.[size];
          if (!path) continue;
          if (!existsSync(join(tmp, name))) continue;
          promote(join(tmp, name), path);
          made.push(path);
        }
        return made;
      } finally {
        dropTemp(tmp);
      }
    },
    /** The clip's first frame as a small JPEG, for the link page to show until the clip plays. */
    async still(recap, files, shape) {
      const dir = await makeTemp(files.wide, "still");
      try {
        const png = join(dir, "frame.png");
        await must(run(exe, ["frame", recap, "--at", "0", "--shape", shape, "--out", png], { background: true }));
        const path = join(dir, stillName(files));
        writeFileSync(path, encodeJpeg(decodePng(readFileSync(png)), STILL_QUALITY));
        removeTemporary(png);
        return path;
      } catch (e) {
        dropTemp(dir);
        throw e;
      }
    },
    async clip(recap, score, { shape, path }, openh264) {
      const dir = await makeTemp(path, "clip");
      const output = join(dir, basename(path));
      try {
        const a = ["clip", recap, "--out", output, "--shape", shape];
        if (score) a.push("--audio", score.wav, "--cues", score.cues);
        if (openh264) a.push("--openh264", openh264);
        await must(run(exe, a, { background: true }));
        if (!existsSync(output)) throw new Error(`the renderer did not write ${path}`);
        promote(output, path);
      } finally {
        dropTemp(dir);
      }
    },
    /** Linux: Cisco's library the clip accepts here, { file, sha256, url, bytes }, from the hash list built into wywo-render. */
    async openh264() {
      return JSON.parse((await must(run(exe, ["openh264"], { stdout: "pipe" }))).out);
    },
    player: (score) => exe && { cmd: exe, args: (recap) => ["play", recap, ...(score ? ["--audio", score.wav] : [])] },
    probe: () => exe && { cmd: exe, args: (out) => ["probe", "--out", out] },
  };
}
