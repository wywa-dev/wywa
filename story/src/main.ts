import "./style.css";
import type { Recap } from "../../schema/recap";
import sample from "../../fixtures/recap.sample.json";
import { Sound } from "./audio";
import { CHIP, FRAMES, type Shape } from "./beats";
import { composeUrls } from "../../share-link/shared/post.mjs";
import { CARD_SHAPES, CARD_SPECS, type CardShape } from "./card";
import { FOOT, HINT_MS, HINT_FADE_MS, HINT_REDUCED_FADE_MS, WORDS_TOP } from "./column";
import { Fullscreen } from "./fullscreen";
import { FULLSCREEN_LABELS, SOUND_LABELS, type SoundLabel } from "./labels";
import { detailCardBadge, detailOf, detailPortraitNote, detailProjectsBadge, detailSceneBadge, notesFor, slotOf, type AgentInsights, type InsightsSlot } from "./insights";
import { Renderer, WEBGL_FAILED } from "./gl";
import { PLAY_STILL_MS, PlayScreen } from "./play-screen";
import { ReadingScreen, type Reading } from "./reading";
import { SCENE_TITLES, createStory, loadFonts, storyWords, type Cue, type Story } from "./story";
import { canvasName, Narrator, textOf, Transcript, writeText, type Told } from "./access";
import { LOOK } from "./palette";
import { audit, measure } from "./type";
import { recapError } from "./valid";
import { commandAt } from "./scenes/card";

declare const __SCORE__: string;
declare global {
  interface Window {
    story?: Story & {
      firstFrameMs: number;
      buildMs: number;
      recap: Recap;
      audit: typeof audit;
      position: () => number;
      playing: () => boolean;
      sound: () => { state: string; error: string; unlocked: boolean; muted: boolean; renderMs: number; score: string };
      fullscreen: () => { supported: boolean; active: boolean };
      cardShape: () => CardShape;
      cardPreview: () => boolean;
    };
    __recap?: Recap;
    __recapIdentity?: { generatedAt?: string; hash?: string };
    __insights?: unknown;
    reading?: { firstFrameAt: number; probes: number; storyAt: number; state: () => string };
  }
}

/**
 * What the command writes into the `wywo-share` slot. `clip` is "pending" until the clip is made or cannot be; `cards`
 * is "none" when the cards could not be written, and a slot without it is read as cards made.
 */
interface Share {
  dir?: string;
  clip?: "pending" | "made" | "none";
  cards?: "made" | "none";
  linksEnabled?: boolean;
  interactive?: boolean;
  terminalRun?: string;
  terminalUntil?: number;
  postPort?: number;
  previewConsent?: boolean | null;
}

const q = new URLSearchParams(location.search);
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("story");
const stage = $<HTMLDivElement>("stage");
const frameEl = $<HTMLDivElement>("frame");
const progress = $<HTMLDivElement>("progress");
const playScreenEl = $<HTMLDivElement>("play-screen");
const playLineEl = $<HTMLParagraphElement>("play-line");
const playStartBtn = $<HTMLButtonElement>("play-start");
const hideBox = $<HTMLInputElement>("hide");
const muteBtn = $<HTMLButtonElement>("mute");
const fsBtn = $<HTMLButtonElement>("fullscreen");
const playmark = $<HTMLButtonElement>("playmark");
const playStatus = $<HTMLDivElement>("play-status");
const replayBtn = $<HTMLButtonElement>("replay");
const dropEl = $<HTMLDivElement>("drop");
const hintEl = $<HTMLDivElement>("hint");
const sampleEl = $<HTMLDivElement>("sample");
const chromeEl = document.querySelector<HTMLElement>(".chrome")!;
// The top row keeps room for the tag behind an unseen copy of its words (style.css .chrome::before), taken from here.
chromeEl.dataset.sample = sampleEl.textContent ?? "";
const endControlsEl = $<HTMLDivElement>("end-controls");
const shareEl = $<HTMLDivElement>("share");
const cardPreviewEl = $<HTMLDialogElement>("card-preview");
const cardPreviewHead = $<HTMLDivElement>("card-preview-head");
const cardPreviewClose = $<HTMLButtonElement>("card-preview-close");
const cardFrameEl = $<HTMLDivElement>("card-frame");
const cardPreviewImg = $<HTMLImageElement>("card-preview-img");
const cardPreviewControls = $<HTMLDivElement>("card-preview-controls");
const cardShapeGroup = $<HTMLDivElement>("card-shape");
const cardShapeButtons = [...cardShapeGroup.querySelectorAll<HTMLButtonElement>("[data-card-shape]")];
const cardShapeStatus = $<HTMLDivElement>("card-shape-status");
const statusEl = $<HTMLParagraphElement>("share-status");
const folderEl = $<HTMLParagraphElement>("folder");
const linkNote = $<HTMLParagraphElement>("link-note");
const linkCommand = document.createElement("code");
linkCommand.textContent = `${LOOK.brand.command} --link`;
const linkKey = document.createElement("kbd");
linkKey.textContent = "l";
const cmdBtn = $<HTMLButtonElement>("cmd");
const cmdState = $<HTMLSpanElement>("cmd-state");
const notesBtn = $<HTMLButtonElement>("notes-btn");
const notesSheet = $<HTMLDialogElement>("notes-sheet");
const notesHide = $<HTMLInputElement>("notes-hide");
const notesList = $<HTMLDivElement>("notes-list");
const notesClose = $<HTMLButtonElement>("notes-close");
const wordsEl = $<HTMLElement>("story-words");
const liveEl = $<HTMLDivElement>("story-live");
const readBtn = $<HTMLButtonElement>("read-btn");
const textView = $<HTMLDialogElement>("text-view");
const textBody = $<HTMLDivElement>("text-view-body");
const textClose = $<HTMLButtonElement>("text-view-close");

const motionQuery = matchMedia("(prefers-reduced-motion: reduce)");
const reduced = () => (q.has("rm") ? q.get("rm") !== "0" : motionQuery.matches);
stage.dataset.reducedMotion = String(reduced());
const sound = new Sound();
const playScreen = new PlayScreen(playScreenEl, playLineEl, playStartBtn);
const fullscreen = new Fullscreen(stage, fsBtn, () => {
  // Entering or leaving fullscreen is the one moment the frame may move: the row's Fullscreen toggle changes its words.
  clearTopRow();
  measureStage();
  fit();
  if (!FIXED_FRAME) void reshape();
  if (notesOpen()) placeNotes();
  if (cardPreviewOpen()) placeCardPreview();
});
const seekParam = (): number | null => {
  const raw = q.get("t");
  if (raw === null || !raw.trim()) return null;
  const v = Number(raw);
  return Number.isFinite(v) ? v : null;
};
const openOnPlayScreen = () => !q.has("paused") && seekParam() === null;
const frameTime = () => (playScreen.active ? PLAY_STILL_MS : pos);

let story: Story | null = null;
let pos = 0;
let playing = !q.has("paused") && !openOnPlayScreen();
let held = false;
let dirty = true;
let last = 0;
/**
 * The page's poll for its own file (whether the clip is made, or the story has arrived) runs on the main thread between
 * frames. Where frames are slow, as on a machine drawing in software, that time runs out and the poll is answered late
 * or never. So after two drawn frames in a row slower than SLOW_FRAME_MS, the story draws no frame that would still be
 * running when the poll is due, and none while the poll waits for its file, for up to HOLD_MAX_MS. Its position keeps
 * time, and the next frame drawn is the frame for it. A machine whose frames are fast never holds one.
 */
const SLOW_FRAME_MS = 50;
const HOLD_MAX_MS = 1000;
let drewAt = 0;
let frameMs = 0;
let slowFrames = 0;
/** When the poll next loads the page's file, and when it loaded it and is waiting for the answer (performance.now(), 0 when not). */
let pollDue = 0;
let pollSince = 0;

function holdForPoll(now = performance.now()): boolean {
  if (slowFrames < 2) return false;
  if (pollSince) return now - pollSince < HOLD_MAX_MS;
  return pollDue > 0 && pollDue - now < frameMs;
}

let fills: HTMLElement[] = [];

/**
 * The canvas's backing store is the stage's safe area in device pixels, so points and type are drawn at the screen's real
 * density, up to twice the frame's own size (a 4K screen's) and the GPU's largest. The device-pixel box a ResizeObserver
 * gives is exact where it agrees with the CSS size times devicePixelRatio; an emulated ratio, as in headless captures,
 * leaves it at the CSS size, so then the product is used. With `?frame=`, it stays at the frame's
 * own size, 1080 × 1920, or 1920 × 1080 with `?frame=wide`, whatever the window: the checks, the determinism script and the
 * contact sheet compare those frames.
 */
const FIXED_FRAME = q.has("frame");
if (FIXED_FRAME) stage.dataset.fixed = "true";
/** Windows wider than tall get the wide 16:9 stage; phones and narrow windows keep portrait. `?frame=` pins one. */
const shapeOfWindow = (): Shape => (FIXED_FRAME ? (q.get("frame") === "wide" ? "wide" : "portrait") : innerWidth > innerHeight ? "wide" : "portrait");
let shape: Shape = shapeOfWindow();
stage.dataset.shape = shape;
const MAX_DENSITY = 2;
let device: [number, number] = [0, 0];
let readingScreen: ReadingScreen | null = null;
/** What the reading screen last showed, for a screen built again at a new shape. */
let lastReading: Reading | null = null;
/** The GPU's largest backing store, asked before the first canvas is sized. */
const gpuMax = FIXED_FRAME ? 4096 : Renderer.limit();

/** The safe area's box in the stage: the story's canvases fill it, so it is what their backing stores are sized to. */
const safeBox = document.createElement("div");
safeBox.className = "safe-box";
safeBox.setAttribute("aria-hidden", "true");
stage.prepend(safeBox);

function measureStage() {
  const r = safeBox.getBoundingClientRect();
  device = [Math.round(r.width * devicePixelRatio), Math.round(r.height * devicePixelRatio)];
}

function backingFor(frame: [number, number], max = gpuMax): [number, number] {
  const [w, h] = device;
  if (FIXED_FRAME || !w || !h) return [frame[0], frame[1]];
  const scale = Math.min(w / frame[0], h / frame[1]);
  const k = Math.min(1, MAX_DENSITY / Math.max(scale, 1e-6), max / Math.max(w, h));
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
}

/**
 * Sizes the canvases to the stage and draws at once: a canvas given a new size is cleared until it is drawn again.
 * While the stage changes shape the old story is left alone, so it never draws at the new shape's aspect.
 */
function fit() {
  if (reshaping) return;
  if (story) {
    const [w, h] = backingFor(story.frame, story.maxBacking);
    if (w !== story.canvas.width || h !== story.canvas.height) {
      story.resize(w, h);
      story.renderAt(frameTime());
    }
  }
  if (readingScreen) readingScreen.resize(...backingFor(FRAMES[readingScreen.shape]));
}

/**
 * A window that turns wider than tall, or narrower, gets the other stage. The story is built again at that shape on a
 * fresh canvas, its clock held meanwhile, so it goes on from the very moment it left, playing or paused as it was; the
 * old canvas is hidden as the stage changes shape, then gives its place to the new story's canvas and lets its context
 * go. Before the story, the reading screen is built again the same way.
 */
let reshaping = false;
/** A shape that could not be built (no WebGL2 for a new canvas): not tried again until the window turns back. */
let unbuildable: Shape | null = null;
async function reshape() {
  const want = shapeOfWindow();
  if (want !== unbuildable) unbuildable = null;
  if (reshaping || unbuildable || (want === shape && (!story || story.shape === want))) return;
  reshaping = true;
  const before = shape;
  const old = story;
  const generation = loadGeneration;
  try {
    shape = want;
    stage.dataset.shape = shape;
    measureStage();
    if (old) {
      const fresh = old.canvas.cloneNode(false) as HTMLCanvasElement;
      old.canvas.style.visibility = "hidden";
      await load(window.story!.recap, isSample, { at: pos, canvas: fresh, notes: old.notesAt(pos), film: old.film() });
    } else if (readingScreen && lastReading) {
      const gone = readingScreen;
      const next = new ReadingScreen(lastReading, reduced, backingFor(FRAMES[shape]), shape);
      gone.canvas.replaceWith(next.canvas);
      readingScreen = next;
      next.start(checkRatio);
      gone.dispose();
    }
  } catch {
    if (generation === loadGeneration) {
      unbuildable = want;
      shape = before;
      stage.dataset.shape = before;
      measureStage();
      if (old) {
        story = old;
        old.canvas.style.visibility = "";
      }
    }
  } finally {
    reshaping = false;
  }
  dirty = true;
  fit();
  if (!unbuildable && shapeOfWindow() !== shape) void reshape();
}
/**
 * A window moved to a screen of another density, fractional ones included, or zoomed: no event says so everywhere (a
 * media query on the exact ratio misses some, and a resize is not always sent), so the ratio is compared every frame.
 */
let ratio = devicePixelRatio;
function checkRatio() {
  if (FIXED_FRAME || devicePixelRatio === ratio) return;
  ratio = devicePixelRatio;
  measureStage();
  fit();
}
if (!FIXED_FRAME) window.addEventListener("resize", () => void reshape());

if (!FIXED_FRAME) {
  const observer = new ResizeObserver((entries) => {
    const box = entries[entries.length - 1].devicePixelContentBoxSize?.[0];
    measureStage();
    if (box && Math.abs(box.inlineSize - device[0]) <= 2 && Math.abs(box.blockSize - device[1]) <= 2) device = [box.inlineSize, box.blockSize];
    fit();
  });
  try {
    observer.observe(safeBox, { box: "device-pixel-content-box" });
  } catch {
    observer.observe(safeBox);
  }
}

/**
 * On a short phone the top row of toggles sits over the frame's highest words: in portrait it wraps onto a second line,
 * or a third, over the title; turned sideways, where the frame fills the screen's height, even one line covers the
 * figure's top labels. There the frame and its canvases shrink from the top, just far enough for those words to clear
 * the row, about the line where the frame's foot begins (column.ts FOOT), so the end screen's actions, the Paused
 * control and the hint keep their place on the screen (style.css --room-t and --room-b). Wherever the row already
 * clears the words nothing moves.
 *
 * The room is kept for the row at its widest as it can look in the page's fullscreen state: every label Sound can show,
 * Fullscreen's label for that state, the notes button, and the sample tag as the story will have it. So the frame stays
 * put while Sound changes its words, and moves only when the stage changes size, the story is built (before the
 * canvases are measured), or fullscreen starts or ends, even where that leaves the window's size as it was.
 */
/** How far the frame's words keep below the row, in CSS pixels. */
const ROW_GAP = 4;
let room = { t: 0, b: 0 };
/** Whether the story being built or shown carries the sample tag: load() sets it before the tag itself shows. */
let tagged = false;
/** The row's lowest edge at its widest in this fullscreen state, in CSS pixels: each Sound label set in turn, then put back before the next paint. */
function widestRowBottom(tag: boolean): number {
  const mute = muteBtn.lastChild!;
  const fs = fsBtn.lastChild!;
  const was = { chrome: chromeEl.hidden, tag: sampleEl.hidden, notes: notesBtn.hidden, mute: mute.textContent, fs: fs.textContent };
  chromeEl.hidden = false;
  sampleEl.hidden = !tag;
  notesBtn.hidden = false;
  // The label Fullscreen shows in this state (fullscreen.ts sync), whether the browser entered, refused or left it.
  if (fullscreen.available) fs.textContent = fullscreen.active ? FULLSCREEN_LABELS.on : FULLSCREEN_LABELS.off;
  let bottom = 0;
  for (const s of SOUND_LABELS) {
    mute.textContent = s;
    bottom = Math.max(bottom, chromeEl.getBoundingClientRect().bottom);
  }
  chromeEl.hidden = was.chrome;
  sampleEl.hidden = was.tag;
  notesBtn.hidden = was.notes;
  mute.textContent = was.mute;
  fs.textContent = was.fs;
  return bottom;
}
/** Works out the room for the stage's shape and size and the story's tag; true when it changed. */
function clearTopRow(): boolean {
  let next = { t: 0, b: 0 };
  if (!FIXED_FRAME) {
    const safe = safeBox.getBoundingClientRect();
    const shape = stage.dataset.shape === "wide" ? "wide" : "portrait";
    const [FW, FH] = FRAMES[shape];
    const [reach, foot] = [WORDS_TOP[shape], FOOT[shape]];
    const top = safe.top - room.t;
    const h = safe.height + room.t + room.b;
    const k0 = Math.min(safe.width / FW, h / FH);
    const top0 = top + (h - FH * k0) / 2;
    const need = widestRowBottom(tagged) + ROW_GAP;
    const k = (top0 + foot * k0 - need) / (foot - reach);
    // A window so short the row reaches the foot's line leaves no frame to shrink into: it keeps its place.
    if (top0 + reach * k0 < need && k > 0) {
      const t = need - reach * k;
      next = { t: t - top, b: top + h - (t + FH * k) };
    }
  }
  if (Math.abs(next.t - room.t) < 0.5 && Math.abs(next.b - room.b) < 0.5) return false;
  room = next;
  stage.style.setProperty("--room-t", `${room.t}px`);
  stage.style.setProperty("--room-b", `${room.b}px`);
  return true;
}
// An open notes sheet was placed on the frame as it stood; when the room moves the frame, place it again.
if (!FIXED_FRAME) new ResizeObserver(() => { if (clearTopRow() && notesOpen()) placeNotes(); }).observe(stage);

function readSlot<T>(id: string): T | null {
  const text = document.getElementById(id)?.textContent?.trim();
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

const duration = () => story?.durationMs ?? 0;
const clampTime = (ms: number, end = duration()) => Math.min(end, Math.max(0, Number.isFinite(ms) ? ms : 0));

function sceneIndex(ms: number) {
  const scenes = story?.scenes ?? [];
  let k = 0;
  for (let i = 0; i < scenes.length; i++) if (ms >= scenes[i].startMs) k = i;
  return k;
}

function seek(ms: number) {
  const to = clampTime(ms);
  if (story && to < pos) {
    story.setNotes(latestNotes, to - 1);
    if (to === 0) story.setFilm(latestNotes);
    showNotes();
    retell();
    speak("");
  }
  pos = to;
  dirty = true;
}

/**
 * The smarter mode's notes reach the page in its `wywo-insights` slot, for the recap named in its `wywo-recap` slot,
 * and again whenever the command rewrites the page: first the notes, then the sampled voices, or a refreshed cache.
 * The film takes its scene notes whole, at its first frame: notes that arrive while it plays reach the Detail View at
 * once and the stage on the next play-through, so no beat on screen changes its note. The sampled ranges reach beats
 * not yet entered. A well-formed `none` clears the agent's words from every beat at once, and each scene's note from
 * the rules is there in the same frame. A half-written slot, `pending` or notes for another recap change nothing.
 * A file rewritten for another recap leaves this tab's notes alone.
 */
const initialSlot = slotOf(document.getElementById("wywo-insights")?.textContent ?? "");
let insightsSlot: InsightsSlot | null = initialSlot !== "ignore" ? initialSlot : ((window.__insights as InsightsSlot | undefined) ?? null);
let identity = readSlot<{ hash?: string }>("wywo-recap") ?? window.__recapIdentity ?? null;
let latestNotes: AgentInsights | null = notesFor(insightsSlot, identity?.hash);

function takeInsights(slot: InsightsSlot, id: { hash?: string } | null) {
  if (id?.hash !== identity?.hash) return;
  insightsSlot = slot;
  if (slot.state === "none") latestNotes = null;
  else if (slot.state === "ready") latestNotes = notesFor(slot, id?.hash) ?? latestNotes;
  else return;
  story?.setNotes(latestNotes, pos);
  if (story && (pos === 0 || !latestNotes)) story.setFilm(latestNotes);
  fallback?.setNotes(latestNotes);
  showNotes();
  retell();
}


/**
 * The Detail View, "How you worked", offered from the first frame: the portrait, the habits behind it, each scene's
 * note and the projects. The rules write it from the recap; the smarter mode's notes, as they arrive, put each agent's
 * words in place of the rules' and add what it read in its own sessions. Personal entries go with Hide. Its list is
 * built again only when what it shows changes, so a poll never clears a selection or a scroll in it.
 */
let notesShown = "";
function showNotes() {
  const base = story?.synthesis ?? fallback?.synthesis;
  notesBtn.hidden = !base;
  if (!base) return setNotesOpen(false);
  const machines = (window.story?.recap ?? fallbackRecap)?.engine?.machines;
  const multiMachine = typeof machines === "number" && Number.isInteger(machines) && machines > 1;
  const d = detailOf(base, latestNotes, hideBox.checked, multiMachine);
  const key = JSON.stringify(d);
  if (key === notesShown) return;
  notesShown = key;
  const item = (title: string, body: string, badge = "") => {
    const el = document.createElement("div");
    el.className = "notes-item";
    const h = document.createElement("h3");
    h.textContent = title;
    if (badge) {
      const b = document.createElement("span");
      b.className = "notes-badge";
      b.textContent = badge;
      h.append(b);
    }
    const p = document.createElement("p");
    p.textContent = body;
    el.append(h, p);
    return el;
  };
  const portrait = document.createElement("p");
  portrait.className = "notes-portrait";
  portrait.textContent = d.portrait;
  const by = document.createElement("p");
  by.className = "notes-by";
  by.textContent = detailPortraitNote(d);
  notesList.replaceChildren(
    portrait,
    by,
    ...d.cards.map((x) => item(x.title, x.body, detailCardBadge(x, d.multiMachine))),
    ...d.scenes.map((x) => item(SCENE_TITLES[x.scene], x.text, detailSceneBadge(x, d.multiMachine))),
    ...(d.projects.length ? [item("What you built", d.projects.map((p) => `${p.label}: ${p.summary}`).join(" · "), detailProjectsBadge(d.multiMachine))] : []),
  );
}

/**
 * The drawer is a modal dialog, as the text version is: the page behind it is inert, it takes focus as it opens, keeps
 * Tab inside it, and closes on Escape or Close, giving focus back to its button. Hide personal text, out of reach behind
 * it, has a twin in its head. While it is open the story's keys do nothing, so Space scrolls it.
 */
const notesOpen = () => notesSheet.open;
function setNotesOpen(open: boolean) {
  if (open === notesOpen()) return;
  if (!open) return notesSheet.close();
  notesHide.checked = hideBox.checked;
  placeNotes();
  notesSheet.showModal();
  notesBtn.setAttribute("aria-expanded", "true");
  notesSheet.focus();
}
notesSheet.addEventListener("close", () => {
  notesBtn.setAttribute("aria-expanded", "false");
  if (!notesBtn.hidden) notesBtn.focus();
});
/** The top layer sits on the window, so the drawer is set on the frame: a sheet at its foot, or on the wide stage its right half. */
function placeNotes() {
  const r = frameEl.getBoundingClientRect();
  const [vw, vh] = [document.documentElement.clientWidth, document.documentElement.clientHeight];
  const px = (v: number) => `${Math.round(v)}px`;
  const wide = stage.dataset.shape === "wide";
  Object.assign(notesSheet.style, wide
    ? { top: px(r.top + r.height * 0.11), bottom: "auto", left: px(r.left + r.width * 0.52), right: px(vw - r.right + r.width * 0.04), maxHeight: px(r.height * 0.63) }
    : { top: "auto", bottom: px(vh - r.bottom + r.height * 0.045), left: px(r.left + r.width * 0.055), right: px(vw - r.right + r.width * 0.055), maxHeight: px(r.height * 0.62) });
}
window.addEventListener("resize", () => {
  if (notesOpen()) placeNotes();
  if (cardPreviewOpen()) placeCardPreview();
});
/** A dialog's keys: Escape closes it, and Tab and Shift+Tab go round its own focusable controls. */
function trapKeys(sheet: HTMLElement, close: () => void) {
  sheet.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      const stops = [...sheet.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter(
        (el) => !el.hidden && !(el as HTMLButtonElement).disabled && el.tabIndex >= 0 && el.getClientRects().length > 0,
      );
      if (!stops.length) return sheet.focus();
      const k = stops.indexOf(document.activeElement as HTMLElement);
      const to = e.shiftKey ? (k <= 0 ? stops.length - 1 : k - 1) : k < 0 || k === stops.length - 1 ? 0 : k + 1;
      stops[to].focus();
    }
  });
}
trapKeys(notesSheet, () => setNotesOpen(false));

/**
 * The story as text: every scene's settled words, in order, in a modal dialog that opens from the page's first Tab
 * stop. The page behind it is inert; it pauses the story, puts focus on its body, which the keyboard scrolls, keeps
 * Tab inside, and closes on Escape or Close, giving focus back. Where the story cannot be drawn, the same words come
 * from scenes planned without WebGL. It is written again whenever personal text is shown or hidden or notes arrive.
 */
let fallback: Awaited<ReturnType<typeof storyWords>> | null = null;
let fallbackRecap: Recap | null = null;
const told = (): Told | null => story ?? fallback;
const textOpen = () => textView.open;
function showText() {
  const t = told();
  if (t) writeText(textBody, textOf(t), 3);
}
function setTextOpen(open: boolean) {
  if (open === textOpen()) return;
  if (!open) return textView.close();
  if (!told()) return;
  showText();
  if (story) {
    playing = false;
    dirty = true;
  }
  textView.showModal();
  readBtn.setAttribute("aria-expanded", "true");
  textBody.scrollTop = 0;
  textBody.focus();
}
textView.addEventListener("close", () => {
  readBtn.setAttribute("aria-expanded", "false");
  readBtn.focus();
});
trapKeys(textView, () => setTextOpen(false));
/** ↑ and ↓ scroll the body a line, as Page Up, Page Down and Space scroll it a page: WebKit leaves the arrows to the page. */
textBody.addEventListener("keydown", (e) => {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  e.preventDefault();
  textBody.scrollBy({ top: e.key === "ArrowDown" ? 40 : -40 });
});
readBtn.addEventListener("click", () => setTextOpen(true));
textClose.addEventListener("click", () => setTextOpen(false));

/**
 * The words for a screen reader. The canvas is named for its scene; a hidden region holds the story so far as text,
 * scene by scene, up to the beat on screen, whose words are always all there, paused or stepped to; and while it plays,
 * each beat is said once, politely, as its words settle, so counts are heard at their final values. Framed in another
 * page (the home page's sample) or with `?quiet`, nothing is said aloud; the region and the text version stay.
 */
const QUIET = q.has("quiet") || window.parent !== window;
let narrator: Narrator | null = null;
const transcript = new Transcript(wordsEl);
/** Bumped when the words change for the same beat: personal text shown or hidden, reduced motion, notes, a new story. */
let toldVersion = 0;
let namedBeat = -1;
let namedVersion = -1;

const idle = (f: (d?: IdleDeadline) => void) => ("requestIdleCallback" in window ? requestIdleCallback(f, { timeout: 1000 }) : setTimeout(f, 50));
/** Works out, in idle time, when each beat's words settle, so no frame waits for it; again whenever the words change. */
function prepareNarration(s: Told) {
  const version = toldVersion;
  let bi = 0;
  const step = (deadline?: IdleDeadline) => {
    const current = () => told() === s && toldVersion === version;
    do s.settleMs(bi++);
    while (current() && bi < s.beats.length && deadline && deadline.timeRemaining() > 2);
    if (current() && bi < s.beats.length) idle(step);
  };
  idle(step);
}

/**
 * The words changed (personal text shown or hidden, reduced motion, notes, a step back, a new story): every view of
 * them follows, and a line already said that no longer holds, a project's name after Hide or a note turned off, is
 * taken back at once, with anything still waiting to be said.
 */
function retell() {
  toldVersion++;
  dirty = true;
  if (narrator?.stale()) speak("");
  const t = told();
  if (!t) return;
  prepareNarration(t);
  if (textOpen()) showText();
  if (story) name();
  else transcript.show(t, t.beats.length - 1, toldVersion);
}

let saying = 0;
function speak(text: string) {
  cancelAnimationFrame(saying);
  liveEl.textContent = "";
  if (text) saying = requestAnimationFrame(() => (liveEl.textContent = text));
}

/** The canvas's name and the region, for the beat at `pos` and the words as they are now. */
function name() {
  if (!story) return;
  const bi = story.beatAt(pos);
  if (bi === namedBeat && toldVersion === namedVersion) return;
  namedBeat = bi;
  namedVersion = toldVersion;
  story.canvas.setAttribute("aria-label", canvasName(story, pos));
  transcript.show(story, bi, toldVersion);
}

function tell(live: boolean) {
  if (!story) return;
  name();
  const words = narrator?.tick(pos, live && !QUIET);
  if (words) speak(words);
}

function next() {
  const scenes = story?.scenes ?? [];
  const k = sceneIndex(pos);
  seek(k + 1 < scenes.length ? scenes[k + 1].startMs : duration());
  playing = true;
}

function prev() {
  const scenes = story?.scenes ?? [];
  if (!scenes.length) return;
  const k = sceneIndex(pos);
  seek(pos - scenes[k].startMs > 900 || k === 0 ? scenes[k].startMs : scenes[k - 1].startMs);
  playing = true;
}

function replay(fromKeyboard = false) {
  if (cardPreviewOpen()) setCardPreview(false, { restoreFocus: false });
  seek(0);
  playing = true;
  updateChrome();
  if (fromKeyboard && !playmark.hidden) playmark.focus({ preventScroll: true });
}

function togglePlay() {
  if (pos >= duration()) replay();
  else playing = !playing;
  dirty = true;
}

function buildProgress() {
  progress.replaceChildren();
  fills = (story?.scenes ?? []).map(() => {
    const span = document.createElement("span");
    const i = document.createElement("i");
    span.append(i);
    progress.append(span);
    return i;
  });
}

function updateChrome() {
  const scenes = story?.scenes ?? [];
  scenes.forEach((s, i) => {
    fills[i].style.transform = `scaleX(${Math.min(1, Math.max(0, (pos - s.startMs) / (s.endMs - s.startMs)))})`;
  });
  progress.hidden = playScreen.active;
  if (playScreen.active) {
    playmark.hidden = true;
  } else {
    const paused = held || !playing;
    const state = paused ? "paused" : "playing";
    if (playmark.dataset.state !== state) {
      const announce = !!playmark.dataset.state;
      playmark.dataset.state = state;
      playmark.setAttribute("aria-pressed", String(paused));
      if (announce) playStatus.textContent = paused ? "Paused" : "Playing";
    }
    playmark.hidden = pos >= duration();
  }
  replayBtn.hidden = playScreen.active || pos < duration();
  const card = scenes.length && scenes[scenes.length - 1].id === "card" ? scenes[scenes.length - 1] : null;
  // With reduced motion the card's words are all there from commandAt(true), so the share actions come with them.
  const showShare = !playScreen.active && !!card && pos >= card.startMs + (reduced() ? commandAt(true) : 1200);
  if (shareEl.hidden === showShare) shareEl.hidden = !showShare;
  if (showShare) fadeHint();
  if (!showShare && cardPreviewOpen()) setCardPreview(false, { restoreFocus: false });
  const showCmd = !playScreen.active && !cardPreviewOpen() && !!card && pos > card.startMs + commandAt(reduced());
  if (cmdBtn.hidden === showCmd) cmdBtn.hidden = !showCmd;
}

function frame(now: number) {
  const dt = last ? Math.min(100, now - last) : 0;
  last = now;
  const live = !!story && playing && !held && !reshaping && pos < duration();
  if (live) {
    pos = clampTime(pos + dt);
    dirty = true;
  }
  if (drewAt) {
    frameMs = now - drewAt;
    slowFrames = frameMs > SLOW_FRAME_MS ? slowFrames + 1 : 0;
    drewAt = 0;
  }
  if (story && dirty && !reshaping && !holdForPoll()) {
    story.renderAt(frameTime());
    updateChrome();
    dirty = false;
    drewAt = now;
  }
  tell(live);
  showSound();
  sound.sync(pos, live);
  checkRatio();
  requestAnimationFrame(frame);
}

/** The page's one animation loop, started once, by the first story to play. */
let framing = false;
function startFrames() {
  if (framing) return;
  framing = true;
  requestAnimationFrame(frame);
}

let isSample = false;
let loadGeneration = 0;
let dropRequest = 0;
/**
 * Builds and draws the next story before replacing the current one. A shape change keeps its place and score.
 */
async function load(recap: Recap, fromSample: boolean, again?: { at: number; canvas: HTMLCanvasElement; notes: AgentInsights | null; film?: AgentInsights | null; drop?: number }) {
  const invalid = recapError(recap);
  if (invalid) throw new Error(invalid);
  const t0 = performance.now();
  const generation = loadGeneration;
  const drop = again?.drop;
  // The row is measured in the page's own type, which the story waits for anyway: in a fallback font it wraps otherwise.
  await loadFonts();
  tagged = fromSample;
  if (clearTopRow() || !device[0]) measureStage();
  const built = await createStory(again?.canvas ?? story?.canvas ?? canvas, recap, { hidePersonal: hideBox.checked, reducedMotion: reduced(), shape, backing: backingFor(FRAMES[shape]) });
  if (drop === undefined ? generation !== loadGeneration : drop !== dropRequest) {
    built.dispose();
    return false;
  }
  const startAt = clampTime(again?.at ?? seekParam() ?? 0, built.durationMs);
  const showPlay =
    drop !== undefined
      ? !q.has("paused") && (playScreen.active || !sound.unlocked)
      : !again
        ? openOnPlayScreen()
        : playScreen.active;
  try {
    built.setNotes(again ? again.notes : latestNotes, -1);
    if (again && drop === undefined) built.setNotes(latestNotes, startAt);
    built.setFilm(again && drop === undefined ? again.film ?? null : latestNotes);
    built.renderAt(showPlay ? PLAY_STILL_MS : startAt);
  } catch (error) {
    built.dispose();
    throw error;
  }
  if (drop !== undefined) {
    loadGeneration++;
    q.delete("t");
    stopFollow?.();
    stopFollow = null;
    stopReading?.();
    stopReading = null;
    readingScreen?.dispose();
    readingScreen = null;
    insightsSlot = identity = latestNotes = share = null;
    clearCardCache();
    setCardPreview(false, { restoreFocus: false });
    clearShareFeedback();
  }
  if (showPlay) {
    playing = false;
    playScreen.show(built.durationMs);
  } else {
    playScreen.hide();
    if (drop !== undefined) playing = true;
  }
  if (again) {
    (story?.canvas ?? canvas).replaceWith(built.canvas);
    story?.dispose();
  }
  story = built;
  if (again && drop === undefined && narrator) narrator.rebind(built, startAt);
  else {
    narrator = new Narrator(built);
    speak("");
  }
  readBtn.hidden = false;
  isSample = fromSample;
  sampleEl.hidden = !fromSample;
  placeCommand();
  buildProgress();
  pos = showPlay ? 0 : startAt;
  const firstFrameMs = performance.now();
  document.documentElement.dataset.storyFrameAt = String(Date.now());
  window.story = Object.assign(story, {
    audit,
    firstFrameMs,
    buildMs: firstFrameMs - t0,
    recap,
    position: () => pos,
    playing: () => playing && !held,
    sound: () => ({ state: sound.state, error: sound.error, unlocked: sound.unlocked, muted: sound.muted, renderMs: sound.renderMs, score: __SCORE__ }),
    fullscreen: () => fullscreen.state(),
    cardShape: () => selectedCardShape,
    cardPreview: () => cardPreviewOpen(),
  });
  updateChrome();
  showSound();
  showNotes();
  retell();
  dirty = false;
  if (!reshaping && story.shape !== shapeOfWindow()) void reshape();
  if (again && drop === undefined) return true;
  if (!q.has("nosound")) {
    const cues: Cue[] = story.cues();
    const scoreGeneration = loadGeneration;
    const start = () => { if (scoreGeneration === loadGeneration) sound.render(recap, cues); };
    if ("requestIdleCallback" in window) requestIdleCallback(start, { timeout: 1500 });
    else setTimeout(start, 300);
  }
  if (!playScreen.active && pos < duration()) showHint();
  return true;
}

/** How to steer the story, once, as it starts; it fades after a few seconds, or at the first tap or key. */
let hintShown = false;
function showHint() {
  if (hintShown) return;
  hintShown = true;
  hintEl.hidden = false;
  window.setTimeout(fadeHint, HINT_MS);
}
function fadeHint() {
  if (hintEl.hidden || hintEl.classList.contains("gone")) return;
  const fadeMs = reduced() ? HINT_REDUCED_FADE_MS : HINT_FADE_MS;
  hintEl.style.setProperty("--hint-fade", `${fadeMs}ms`);
  hintEl.classList.add("gone");
  window.setTimeout(() => (hintEl.hidden = true), fadeMs);
}

function startSound() {
  if (sound.unlocked) return false;
  sound.unlock();
  dirty = true;
  return true;
}

function setMuted(m: boolean) {
  sound.setMuted(m);
  showSound();
}

/**
 * The Sound button says what is true: on the Play screen it shows "Sound on" or "Sound off" without unlocking audio yet;
 * elsewhere "Tap for sound" until a gesture lets the page play sound, then "Sound on" once the score is ready and not muted.
 */
let soundShown = "";
function showSound() {
  let key: SoundLabel;
  if (sound.state === "failed" || (sound.state === "idle" && q.has("nosound"))) key = "No sound";
  else if (playScreen.active && !sound.unlocked) key = sound.muted ? "Sound off" : "Sound on";
  else if (!sound.unlocked) key = "Tap for sound";
  else if (sound.muted) key = "Sound off";
  else key = sound.state === "ready" ? "Sound on" : "Sound loading";
  if (key === soundShown) return;
  soundShown = key;
  muteBtn.setAttribute("aria-pressed", String(key === "Sound on"));
  muteBtn.lastChild!.textContent = key;
}

hideBox.checked = q.get("hide") === "1";
hideBox.addEventListener("change", () => {
  story?.setOptions({ hidePersonal: hideBox.checked });
  showNotes();
  retell();
});
notesBtn.addEventListener("click", () => setNotesOpen(!notesOpen()));
notesClose.addEventListener("click", () => setNotesOpen(false));
notesHide.addEventListener("change", () => {
  hideBox.checked = notesHide.checked;
  hideBox.dispatchEvent(new Event("change"));
});
motionQuery.addEventListener("change", () => {
  stage.dataset.reducedMotion = String(reduced());
  story?.setOptions({ reducedMotion: reduced() });
  retell();
});
muteBtn.addEventListener("click", () => {
  if (playScreen.active && !sound.unlocked) setMuted(!sound.muted);
  else if (!startSound()) setMuted(!sound.muted);
  showSound();
});
fsBtn.addEventListener("click", () => {
  void fullscreen.toggle();
});
let startedPlayAt = -Infinity;
function startFromPlay(fromKeyboard = false) {
  if (!playScreen.active || !story) return;
  startedPlayAt = performance.now();
  playScreen.dismiss(reduced(), fromKeyboard);
  pos = 0;
  playing = true;
  dirty = true;
  startSound();
  showSound();
  void fullscreen.enter();
  showHint();
  updateChrome();
  if (fromKeyboard && !playmark.hidden) playmark.focus({ preventScroll: true });
}
playScreenEl.addEventListener("click", (e) => startFromPlay(e.detail === 0));
playmark.addEventListener("click", () => {
  startSound();
  fadeHint();
  togglePlay();
});

/**
 * One press at a time, of the primary button, that starts on the story itself: the stage captures it, so its release
 * is heard wherever it happens, over a control or outside the window. Holding pauses while held; a release always lets
 * go. A short press is a tap, judged by where it went down.
 */
const interactive = (e: Event) => !!(e.target as HTMLElement).closest(".chrome, .play-screen, .replay, .share, .card-preview, .cmd, .playmark, .notes-sheet, .read-skip, .text-view");
let press: { id: number; x: number } | null = null;
let holdTimer = 0;
stage.addEventListener("pointerdown", (e) => {
  if (press || e.button !== 0 || !e.isPrimary || interactive(e) || playScreen.active || performance.now() - startedPlayAt < 450) return;
  window.clearTimeout(holdTimer);
  press = { id: e.pointerId, x: e.clientX };
  try {
    stage.setPointerCapture(e.pointerId);
  } catch {
    /* a pointer the browser no longer tracks; its release still reaches the stage */
  }
  holdTimer = window.setTimeout(() => {
    held = true;
    dirty = true;
  }, 220);
});
const release = (e: PointerEvent, tap: boolean) => {
  if (!press || e.pointerId !== press.id) return;
  const at = press.x;
  press = null;
  window.clearTimeout(holdTimer);
  const wasHeld = held;
  if (held) {
    held = false;
    dirty = true;
  }
  if (stage.hasPointerCapture?.(e.pointerId)) stage.releasePointerCapture(e.pointerId);
  if (wasHeld || !tap) return;
  startSound();
  fadeHint();
  const fr = frameEl.getBoundingClientRect();
  const r = fr.width > 0 ? fr : stage.getBoundingClientRect();
  const x = (at - r.left) / r.width;
  if (x < 1 / 3) prev();
  else if (x > 2 / 3) next();
  else togglePlay();
};
stage.addEventListener("pointerup", (e) => release(e, true));
stage.addEventListener("pointercancel", (e) => release(e, false));
stage.addEventListener("lostpointercapture", (e) => release(e, false));
replayBtn.addEventListener("click", (e) => {
  startSound();
  replay(e.detail === 0);
});

window.addEventListener("keydown", (e) => {
  if (notesOpen() || textOpen()) {
    if (e.key === "Escape") {
      setNotesOpen(false);
      setTextOpen(false);
    }
    return;
  }
  if (cardPreviewOpen()) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Escape") {
      e.preventDefault();
      setCardPreview(false);
    } else if (e.key === "f" || e.key === "F") {
      if (!e.repeat) void fullscreen.toggle();
    }
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if ((e.target as HTMLElement).closest?.('[role="radiogroup"]')) {
    if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", " ", "Enter"].includes(e.key)) return;
  }
  if ((e.target as HTMLElement).closest?.("button, input")) {
    if (e.key === " " || e.key === "Enter") return;
  }
  if (e.key === "f" || e.key === "F") {
    if (!e.repeat) void fullscreen.toggle();
    return;
  }
  if (playScreen.active) {
    if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      if (!e.repeat) startFromPlay(true);
    } else if (e.key === "m" || e.key === "M") {
      setMuted(!sound.muted);
    } else if (e.key === "h" || e.key === "H") {
      hideBox.checked = !hideBox.checked;
      hideBox.dispatchEvent(new Event("change"));
    }
    return;
  }
  if (e.key === " " && e.repeat) {
    e.preventDefault();
    return;
  }
  const started = startSound();
  if (story) fadeHint();
  if (e.key === "ArrowRight") next();
  else if (e.key === "ArrowLeft") prev();
  else if (e.key === " ") {
    e.preventDefault();
    togglePlay();
  } else if (e.key === "r" || e.key === "R") replay();
  else if ((e.key === "m" || e.key === "M") && !started) setMuted(!sound.muted);
  else if (e.key === "h" || e.key === "H") {
    hideBox.checked = !hideBox.checked;
    hideBox.dispatchEvent(new Event("change"));
  }
});

const pageKeys = readSlot<{ challenge: string; postToken: string }>("wywo-keys");
let share = readSlot<Share>("wywo-share");
let pagePreviewConsent: boolean | null = null;
const effectivePreviewConsent = (): boolean | null =>
  typeof share?.previewConsent === "boolean" ? share.previewConsent : pagePreviewConsent;
const terminalRemaining = () => (share?.terminalUntil ?? 0) - Date.now();
const terminalActive = () => share?.interactive === true && terminalRemaining() > 0;
const year = () => (story ? Number((window.story?.recap.period.to ?? "").slice(0, 4)) || new Date().getFullYear() : new Date().getFullYear());
function showShare() {
  const clip = share?.clip === "made";
  const cards = share?.cards !== "none";
  const lost = [share?.clip === "none" ? "clip" : "", cards ? "" : "cards"].filter(Boolean);
  const missing = lost.length ? `The ${lost.join(" and ")} ${lost.length > 1 || !cards ? "weren’t" : "wasn’t"} made.` : "";
  const what = clip && cards ? "Your clip and cards are" : clip ? "Your clip is" : cards ? "Your cards are" : "";
  folderEl.textContent = share?.dir ? (what ? `${what} in ${share.dir}${missing ? `. ${missing}` : ""}` : missing) : "";
  folderEl.title = folderEl.textContent;
  const fullLink = share?.linksEnabled && clip && cards;
  linkNote.hidden = !fullLink;
  linkNote.replaceChildren();
  for (const id of ["post-x", "post-bsky"]) {
    $(id).removeAttribute("aria-describedby");
  }
  if (fullLink) {
    if (terminalActive()) linkNote.append("For a full share link, press ", linkKey, " in your terminal.");
    else if (share?.interactive) linkNote.append("If wywa is still open in your terminal, press ", linkKey, " there for a full share link. Otherwise run ", linkCommand, ".");
    else linkNote.append("For a full share link, run ", linkCommand, ".");
  }
  linkNote.title = linkNote.hidden ? "" : linkNote.textContent ?? "";
}

function setStatus(...nodes: (string | Node)[]) {
  if (nodes.length === 0 || (nodes.length === 1 && nodes[0] === "")) statusEl.replaceChildren();
  else statusEl.replaceChildren(...nodes);
}

function say(msg: string) {
  setStatus(msg);
}

let selectedCardShape: CardShape = "wide";
const cardPreviewOpen = () => cardPreviewEl.open;
let restorePreviewFocus = true;
let cardCacheGen = -1;
const cardCache = new Map<CardShape, Promise<{ blob: Blob; url: string }>>();
const cardUrls: string[] = [];
let cardRenderSeq = 0;
let shapeAnnounceFrame = 0;

const selectedCardRadio = () => cardShapeButtons.find((b) => b.dataset.cardShape === selectedCardShape) ?? cardShapeButtons[0];

function clearCardCache() {
  cardCache.clear();
  cardCacheGen = -1;
  while (cardUrls.length) URL.revokeObjectURL(cardUrls.pop()!);
  cardPreviewImg.removeAttribute("src");
  cardPreviewImg.alt = "";
  cardPreviewImg.hidden = true;
  delete cardPreviewImg.dataset.previewShape;
}

function getCardAsset(current: Story, s: CardShape, generation: number): Promise<{ blob: Blob; url: string }> {
  if (cardCacheGen !== generation) {
    clearCardCache();
    cardCacheGen = generation;
  }
  const existing = cardCache.get(s);
  if (existing) return existing;
  const pending = current.card(s).then((blob) => {
    if (cardCacheGen !== generation) return { blob, url: "" };
    const url = URL.createObjectURL(blob);
    cardUrls.push(url);
    return { blob, url };
  });
  pending.catch(() => {
    if (cardCache.get(s) === pending) cardCache.delete(s);
  });
  cardCache.set(s, pending);
  return pending;
}

function syncCardRadios() {
  for (const btn of cardShapeButtons) {
    const active = btn.dataset.cardShape === selectedCardShape;
    btn.setAttribute("aria-checked", String(active));
    btn.tabIndex = active ? 0 : -1;
  }
}

/** Sets the card-preview modal dialog over the stage, matching how `placeNotes` positions the notes sheet. */
function placeCardPreview() {
  const r = stage.getBoundingClientRect();
  Object.assign(cardPreviewEl.style, {
    top: `${Math.round(r.top)}px`,
    left: `${Math.round(r.left)}px`,
    width: `${Math.round(r.width)}px`,
    height: `${Math.round(r.height)}px`,
  });
}

async function renderCardPreview(s: CardShape) {
  const current = story;
  if (!current) return;
  const seq = ++cardRenderSeq;
  const generation = loadGeneration;
  try {
    const { url } = await getCardAsset(current, s, generation);
    if (!url || seq !== cardRenderSeq || generation !== loadGeneration || !cardPreviewOpen()) return;
    cardPreviewImg.alt = current.cardAlt(s);
    cardPreviewImg.dataset.previewShape = s;
    cardPreviewImg.hidden = false;
    cardPreviewImg.src = url;
  } catch {
    if (seq === cardRenderSeq && generation === loadGeneration) {
      cardPreviewImg.removeAttribute("src");
      cardPreviewImg.alt = "";
      cardPreviewImg.hidden = true;
      delete cardPreviewImg.dataset.previewShape;
      say("The card preview could not be drawn.");
    }
  }
}

function finishCardPreviewClose() {
  if (cardPreviewEl.open) return;
  if (endControlsEl.parentElement !== frameEl) frameEl.append(endControlsEl);
  if (stage.dataset.cardPreview !== "false") {
    stage.dataset.cardPreview = "false";
    updateChrome();
  }
  const shouldRestore = restorePreviewFocus;
  restorePreviewFocus = false;
  if (shouldRestore && !shareEl.hidden && !notesOpen() && !textOpen()) {
    selectedCardRadio()?.focus({ preventScroll: true });
  }
}

function setCardPreview(open: boolean, opts: { restoreFocus?: boolean } = {}) {
  if (open === cardPreviewOpen()) return;
  if (!open) {
    restorePreviewFocus = opts.restoreFocus ?? true;
    cardPreviewEl.close();
    finishCardPreviewClose();
    return;
  }
  restorePreviewFocus = true;
  cardPreviewControls.append(endControlsEl);
  placeCardPreview();
  stage.dataset.cardPreview = "true";
  cardPreviewEl.showModal();
  updateChrome();
  selectedCardRadio()?.focus({ preventScroll: true });
  void renderCardPreview(selectedCardShape);
}

cardPreviewEl.addEventListener("cancel", (e) => {
  e.preventDefault();
  setCardPreview(false);
});

cardPreviewEl.addEventListener("close", () => {
  if (cardPreviewEl.open) return;
  finishCardPreviewClose();
});

cardPreviewClose.addEventListener("click", () => setCardPreview(false));

trapKeys(cardPreviewEl, () => setCardPreview(false));

function selectCardShape(nextShape: CardShape, opts: { preview?: boolean; focus?: boolean; announce?: boolean } = {}) {
  selectedCardShape = nextShape;
  syncCardRadios();
  if (opts.focus) selectedCardRadio()?.focus({ preventScroll: true });
  if (opts.announce) {
    cancelAnimationFrame(shapeAnnounceFrame);
    cardShapeStatus.textContent = "";
    shapeAnnounceFrame = requestAnimationFrame(() => {
      cardShapeStatus.textContent = `Card shape: ${CARD_SPECS[nextShape].label}`;
    });
  }
  if (opts.preview) {
    if (!cardPreviewOpen()) setCardPreview(true);
    else void renderCardPreview(nextShape);
  }
}

for (const btn of cardShapeButtons) {
  btn.addEventListener("click", () => {
    const next = btn.dataset.cardShape as CardShape;
    if (!CARD_SHAPES.includes(next)) return;
    selectCardShape(next, { preview: true, announce: true });
  });
}

cardShapeGroup.addEventListener("keydown", (e) => {
  const cur = CARD_SHAPES.indexOf(selectedCardShape);
  let nextIdx = -1;
  if (e.key === "ArrowRight" || e.key === "ArrowDown") nextIdx = (cur + 1) % CARD_SHAPES.length;
  else if (e.key === "ArrowLeft" || e.key === "ArrowUp") nextIdx = (cur - 1 + CARD_SHAPES.length) % CARD_SHAPES.length;
  else if (e.key === "Home") nextIdx = 0;
  else if (e.key === "End") nextIdx = CARD_SHAPES.length - 1;
  else if (e.key === " " || e.key === "Enter") {
    const focused = (document.activeElement as HTMLElement | null)?.dataset.cardShape as CardShape | undefined;
    nextIdx = focused && CARD_SHAPES.includes(focused) ? CARD_SHAPES.indexOf(focused) : cur;
  } else return;
  e.preventDefault();
  e.stopPropagation();
  selectCardShape(CARD_SHAPES[nextIdx], { preview: true, focus: true, announce: true });
});

cardPreviewEl.addEventListener("click", (e) => {
  if (e.target === cardPreviewEl || e.target === cardFrameEl || e.target === cardPreviewHead) setCardPreview(false);
});

syncCardRadios();

$<HTMLButtonElement>("copy").addEventListener("click", async () => {
  const current = story;
  if (!current) return;
  const generation = loadGeneration;
  const chosen = selectedCardShape;
  let blob: Blob;
  try {
    blob = (await getCardAsset(current, chosen, generation)).blob;
  } catch {
    if (generation === loadGeneration) say("The card could not be drawn.");
    return;
  }
  if (generation !== loadGeneration) return;
  try {
    if (!navigator.clipboard || !("ClipboardItem" in window)) throw new Error("no clipboard");
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    if (generation !== loadGeneration) {
      statusEl.append(statusEl.textContent ? " Copied the previous card." : "Copied the previous card.");
      return;
    }
    say(isSample ? "Copied the card. It shows sample data." : "Copied. Paste it into your post.");
  } catch {
    if (generation !== loadGeneration) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `while-you-were-away-${year()}${CARD_SPECS[chosen].suffix}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    say("This browser would not copy an image, so the card was saved instead.");
  }
});

/** Puts the copy button over the npx wywa the card scene draws (beats.ts, the card: T.chip at CHIP's place for the shape). */
function placeCommand() {
  const ctx = document.createElement("canvas").getContext("2d")!;
  const chip = CHIP[shape];
  const [fw, fh] = FRAMES[shape];
  const size = chip.size;
  const pad = size * 0.62;
  const w = measure(ctx, LOOK.brand.command, size, LOOK.type.weight.title, LOOK.type.tracking.brand) + 2 * pad;
  const h = size * 1.6;
  const left = chip.left ? chip.x : chip.x - w / 2;
  const pct = (v: number, of: number) => `${((v / of) * 100).toFixed(3)}%`;
  stage.style.setProperty("--cmd-left", pct(left, fw));
  stage.style.setProperty("--cmd-width", pct(w, fw));
  stage.style.setProperty("--cmd-top", pct(chip.y - size * 1.12, fh));
  stage.style.setProperty("--cmd-height", pct(h, fh));
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.cssText = "position:fixed;opacity:0;pointer-events:none";
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  }
}

/** Where the browser copies nothing, the command as text to select, selected already, under the share actions. */
function offerCommand() {
  const code = document.createElement("code");
  code.className = "selectable";
  code.textContent = LOOK.brand.command;
  setStatus("This browser wouldn’t copy. Select ", code, " and copy it.");
  getSelection()?.selectAllChildren(code);
}

let copiedTimer = 0;
function clearShareFeedback() {
  say("");
  cmdState.textContent = "";
  cardShapeStatus.textContent = "";
  cmdBtn.classList.remove("copied");
  window.clearTimeout(copiedTimer);
}

cmdBtn.addEventListener("click", async () => {
  const generation = loadGeneration;
  const ok = await copyText(LOOK.brand.command);
  if (generation !== loadGeneration) return;
  cmdState.textContent = ok ? "copied" : "not copied";
  if (!ok) offerCommand();
  cmdBtn.classList.add("copied");
  window.clearTimeout(copiedTimer);
  copiedTimer = window.setTimeout(() => cmdBtn.classList.remove("copied"), 1800);
});

type PostTarget = "x" | "bluesky";

function handoffUrl(to: PostTarget, preview?: boolean) {
  const port = share?.postPort;
  if (location.protocol !== "file:" || window.parent !== window || !terminalActive() || share?.cards === "none" ||
      port === undefined || !Number.isInteger(port) || port < 1 || port > 65535 || !pageKeys) return null;
  const qs = preview === undefined ? "" : `&preview=${preview ? "1" : "0"}`;
  return `http://127.0.0.1:${port}/post?token=${pageKeys.postToken}&to=${to}${qs}`;
}

function openPost(url: string) {
  const tab = window.open(url, "_blank");
  try { if (tab) tab.opener = null; } catch {}
  return Boolean(tab);
}

async function composeLocally(to: PostTarget) {
  if (!story) return;
  const generation = loadGeneration;
  const url = composeUrls(story.post())[to];
  let copying: Promise<void> | undefined;
  try {
    if (navigator.clipboard && "ClipboardItem" in window) {
      const png = getCardAsset(story, selectedCardShape, generation).then(({ blob }) => blob);
      void png.catch(() => {});
      copying = navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    }
  } catch {}
  const opened = openPost(url);
  const feedback = document.createTextNode("");
  if (opened) setStatus(feedback);
  else {
    const a = document.createElement("a");
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = "Open the post";
    setStatus(a, ". ", feedback);
  }
  const copied = await copying?.then(() => true, () => false);
  if (generation !== loadGeneration) return;
  feedback.data = copied ? "Card copied. Press ⌘V / Ctrl+V in the post to add it." : "Use Copy card to save the card for your post.";
}

function openThroughHandoff(to: PostTarget, preview: boolean) {
  const url = handoffUrl(to, preview);
  if (!url || !openPost(url)) return void composeLocally(to);
  const local = document.createElement("button");
  local.type = "button";
  local.textContent = "Copy card and open post";
  local.addEventListener("click", () => void composeLocally(to));
  const [site, key] = to === "x" ? ["X", "x"] : ["Bluesky", "b"];
  setStatus(`If ${site} didn't open, press ${key} in the terminal. `, local);
}

function compose(to: PostTarget) {
  if (!story) return;
  if (!handoffUrl(to)) return void composeLocally(to);
  const consent = effectivePreviewConsent();
  if (consent === false) return void composeLocally(to);
  if (consent === true) return void openThroughHandoff(to, true);
  const yes = document.createElement("button");
  yes.type = "button";
  yes.textContent = "Yes, with preview";
  yes.addEventListener("click", () => {
    pagePreviewConsent = true;
    showShare();
    openThroughHandoff(to, true);
  });
  const no = document.createElement("button");
  no.type = "button";
  no.textContent = "No, I'll attach it myself";
  no.addEventListener("click", () => {
    pagePreviewConsent = false;
    showShare();
    void composeLocally(to);
  });
  setStatus("Post with a preview card? This uploads the wide card and the 3 numbers in your post. ", yes, " ", no);
}
$<HTMLButtonElement>("post-x").addEventListener("click", () => compose("x"));
$<HTMLButtonElement>("post-bsky").addEventListener("click", () => compose("bluesky"));

window.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropEl.hidden = false;
});
window.addEventListener("dragleave", () => (dropEl.hidden = true));
window.addEventListener("drop", async (e) => {
  e.preventDefault();
  dropEl.hidden = true;
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  const drop = ++dropRequest;
  try {
    const recap = JSON.parse(await file.text()) as Recap;
    // A file the story refuses changes nothing: the reading, the poll and the notes go on as they were.
    const invalid = recapError(recap);
    if (invalid) throw new Error(invalid);
    if (drop !== dropRequest) return;
    const fresh = (story?.canvas ?? canvas).cloneNode(false) as HTMLCanvasElement;
    fresh.style.visibility = "";
    if (!await load(recap, false, { at: 0, canvas: fresh, notes: null, drop })) return;
    showShare();
    startFrames();
    clearErrors();
  } catch (err) {
    if (drop === dropRequest) showError(`Could not read that file as a recap: ${(err as Error).message}`, "drop");
  }
});

/** One error line at a time from each cause: a file dropped on the page says only what went wrong with the last one. */
function showError(msg: string, from = "story") {
  const el = stage.querySelector<HTMLDivElement>(`.error[data-from="${from}"]`) ?? document.createElement("div");
  el.className = "error";
  el.dataset.from = from;
  el.textContent = msg;
  stage.append(el);
}

/** A story that starts from a dropped file clears what an earlier file, or the story it replaced, said went wrong. */
function clearErrors() {
  for (const el of stage.querySelectorAll(".error")) el.remove();
}

stage.addEventListener(WEBGL_FAILED, (e) => {
  showError(`This story stopped: ${(e as CustomEvent<string>).detail}`);
  readBtn.classList.add("shown");
});

/**
 * Where the story cannot be drawn (no WebGL2), its words still can: the same scenes are planned without a GPU, and
 * the text version shows its button.
 */
async function offerText(recap: Recap, generation: number) {
  if (recapError(recap)) return;
  try {
    const words = await storyWords(recap, shape, () => ({ hidePersonal: hideBox.checked, reducedMotion: reduced() }));
    if (generation !== loadGeneration) return;
    fallback = words;
    fallbackRecap = recap;
    fallback.setNotes(latestNotes);
    readBtn.hidden = false;
    readBtn.classList.add("shown");
    retell();
    follow();
  } catch {
    /* the error already shown says what failed */
  }
}

interface ProbeReply {
  recap?: string;
  share?: string;
  reading?: string;
  identity?: string;
  insights?: string;
}

const parse = <T>(text: string | undefined): T | null => {
  try {
    return text?.trim() ? (JSON.parse(text) as T) : null;
  } catch {
    return null;
  }
};

/**
 * Loads this page's own file in a hidden frame, again and again, so a page that is still reading learns
 * when the command has written the story into it. The copy in the frame answers from the head and stops.
 */
function probe(mode: "read" | "follow", intervalMs: () => number, onReply: (r: ProbeReply) => boolean | void, {
  pauseWhenHidden = false,
  alternate,
  onMiss,
}: { pauseWhenHidden?: boolean; alternate?: string; onMiss?: () => boolean } = {}): () => void {
  if (!pageKeys || location.protocol !== "file:" || window.parent !== window) return () => {};
  const { challenge } = pageKeys;
  const frame = document.createElement("iframe");
  frame.className = "probe";
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  const base = location.href.replace(/[?#].*$/, "");
  let n = 0;
  let timer = 0;
  let stopped = false;
  const hidden = () => pauseWhenHidden && document.hidden;
  const pause = () => {
    pollSince = pollDue = 0;
    clearTimeout(timer);
  };
  const stop = () => {
    stopped = true;
    pause();
    window.removeEventListener("message", onMessage);
    document.removeEventListener("visibilitychange", onVisibility);
    frame.remove();
  };
  const next = (ms: number, missed?: () => boolean) => {
    clearTimeout(timer);
    if (stopped || hidden()) return;
    pollDue = performance.now() + ms;
    timer = window.setTimeout(() => {
      if (stopped || hidden()) return;
      if (missed?.() === false) return stop();
      pollSince = performance.now();
      n++;
      const target = alternate && n % 2 === 0 ? alternate : base;
      frame.src = `${target}?wywo-probe=${mode}:${n}#${challenge}`;
      next(Math.max(2000, intervalMs() * (onMiss ? 1 : 4)), onMiss);
    }, ms);
  };
  function onVisibility() {
    if (hidden()) pause();
    else next(0);
  }
  function onMessage(e: MessageEvent) {
    if (e.source !== frame.contentWindow || e.data?.wywo !== "probe") return;
    const port = e.ports[0];
    if (!port) return;
    const id = `${mode}:${n}`;
    if (hidden() || e.data.id !== id || e.data.challenge !== challenge) {
      port.close();
      return;
    }
    port.onmessage = ({ data }: MessageEvent<ProbeReply>) => {
      port.close();
      if (stopped || hidden() || id !== `${mode}:${n}`) return;
      pollSince = 0;
      if (window.reading) window.reading.probes = n;
      if (onReply(data) === false) stop();
      else next(intervalMs());
    };
  }
  window.addEventListener("message", onMessage);
  if (pauseWhenHidden) document.addEventListener("visibilitychange", onVisibility);
  document.body.append(frame);
  next(0);
  return stop;
}

/**
 * Poll for share files and notes as they arrive. While notes are on screen, keep polling so the terminal can clear them.
 */
let stopFollow: (() => void) | null = null;
/** Stops the reading screen's poll for the story, as when a recap is dropped on it. */
let stopReading: (() => void) | null = null;
function follow() {
  stopFollow?.();
  const fastNotesUntil = Date.now() + 5 * 60_000;
  const terminalHint = () => share?.interactive && (Boolean(share.postPort) || (share.linksEnabled && share.clip === "made" && share.cards !== "none"));
  const pendingClip = () => share?.clip === "pending";
  // Terminal playback can run before the key loop writes its first heartbeat.
  const clipWithHeartbeat = () => pendingClip() && share?.terminalRun && share.terminalUntil !== undefined;
  const clipUpdates = () => pendingClip() && (!clipWithHeartbeat() || terminalActive());
  const terminalUpdates = () => terminalHint() || clipWithHeartbeat();
  const fastPoll = () => Date.now() < fastNotesUntil;
  const notesUpdates = () => insightsSlot !== null && (insightsSlot.state === "pending" || latestNotes !== null || fastPoll());
  const keepPolling = () => clipUpdates() || (terminalHint() && terminalActive()) || notesUpdates();
  if (!terminalUpdates() && !keepPolling()) return;
  const terminalInterval = 20_000;
  let renewBy = 0;
  const interval = () => {
    const updates = fastPoll() ? 1500 : 15_000;
    if (!terminalUpdates()) return updates;
    const terminal = terminalActive() ? Math.min(terminalInterval, terminalRemaining()) : terminalInterval;
    return notesUpdates() || clipUpdates() ? Math.min(updates, terminal) : terminal;
  };
  const update = () => {
    // After wake the browser can read the file before the terminal gets its next heartbeat.
    if (terminalUpdates() && !terminalActive()) renewBy ||= Date.now() + terminalInterval;
    else renewBy = 0;
    showShare();
    return keepPolling() || Date.now() < renewBy;
  };
  stopFollow = probe("follow", interval, (r) => {
    const s = parse<Share>(r.share);
    if (s) share = share?.terminalRun && s.terminalRun !== share.terminalRun ? { ...share, interactive: false } : s;
    const slot = slotOf(r.insights);
    if (slot !== "ignore") takeInsights(slot, parse<{ hash?: string }>(r.identity));
    return update();
  }, { pauseWhenHidden: true, onMiss: update });
}

async function play(recap: Recap, fromSample: boolean) {
  const generation = loadGeneration;
  try {
    if (!await load(recap, fromSample) || generation !== loadGeneration) return false;
  } catch (err) {
    if (generation === loadGeneration) {
      playScreen.hide();
      showError(`This story could not start: ${(err as Error).message}`);
      void offerText(recap, generation);
    }
    return false;
  }
  showShare();
  startFrames();
  clearErrors();
  follow();
  return true;
}

async function read(reading: Reading) {
  const storyUrl = new URL("story.html", location.href).href;
  const openStory = () => location.replace(storyUrl + location.search + location.hash);
  if (reading.state === "ready") return openStory();
  const generation = loadGeneration;
  await loadFonts();
  if (generation !== loadGeneration) return;
  if (!device[0]) measureStage();
  lastReading = reading;
  const first = new ReadingScreen(reading, reduced, backingFor(FRAMES[shape]), shape);
  readingScreen = first;
  stage.insertBefore(first.canvas, progress);
  first.start(checkRatio);
  const screen = () => readingScreen ?? first;
  let readingSaid = "";
  const sayReading = () => {
    const words = screen().words();
    if (words.join("\n") === readingSaid) return;
    readingSaid = words.join("\n");
    const p = words.map((w) => {
      const el = document.createElement("p");
      el.textContent = w;
      return el;
    });
    wordsEl.replaceChildren(...p);
    canvas.setAttribute("aria-label", words.join(". "));
  };
  sayReading();
  window.reading = { firstFrameAt: 0, probes: 0, storyAt: 0, state: () => screen().status() };
  requestAnimationFrame(() => {
    window.reading!.firstFrameAt = first.firstFrameAt;
    document.documentElement.dataset.readingFrameAt = String(first.firstFrameAt);
  });
  const keepReading = () => {
    sayReading();
    const active = screen().status() === "reading";
    if (!active) {
      if (!QUIET) liveEl.textContent = screen().words().slice(1).join(" ");
      chromeEl.hidden = true;
    }
    return active;
  };
  const begin = () => {
    if (generation !== loadGeneration) return;
    stopReading = probe("read", () => 200, (r) => {
      const next = parse<Reading>(r.reading);
      if (reading.runId && next?.runId !== reading.runId) return keepReading();
      if (next?.state === "ready") {
        openStory();
        return false;
      }
      const recap = parse<Recap>(r.recap);
      if (recap) {
        share = parse<Share>(r.share);
        const slot = slotOf(r.insights);
        insightsSlot = slot === "ignore" ? null : slot;
        identity = parse<{ hash?: string }>(r.identity);
        latestNotes = notesFor(insightsSlot, identity?.hash);
        if (!reshaping && shapeOfWindow() !== shape) {
          shape = shapeOfWindow();
          stage.dataset.shape = shape;
          measureStage();
        }
        play(recap, false)
          .then((loaded) => {
            if (!loaded || generation !== loadGeneration) return;
            window.reading!.storyAt = Date.now();
            const leaving = screen();
            return leaving.fadeOut(600).then(() => {
              if (readingScreen === leaving) readingScreen = null;
            });
          });
        return false;
      }
      if (next) {
        lastReading = next;
        screen().update(next);
      }
      return keepReading();
    }, { alternate: reading.runId ? storyUrl : undefined });
  };
  if (document.readyState === "complete") begin();
  else window.addEventListener("load", begin, { once: true });
}

function boot() {
  const injected = readSlot<Recap>("recap") ?? window.__recap ?? null;
  const reading = injected ? null : readSlot<Reading>("wywo-reading");
  if (reading) read(reading).catch((err) => showError(`This page could not start: ${(err as Error).message}`));
  else void play((injected ?? sample) as unknown as Recap, !injected);
}

const isProbe = q.has("wywo-probe") && window.parent !== window;
if (!isProbe) boot();
