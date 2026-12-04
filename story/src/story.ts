import type { Recap } from "../../schema/recap";
import { leadValues } from "../../share-link/shared/lead.mjs";
import { archetypeOf, knownArchetype } from "./archetypes";
import { brandAndYear, cardNumbers, FRAMES, hoursOf, makeBuf, sparseBoost, type Buf, type Context, type Env, type Light, type Shape } from "./beats";
import { planStory, planStoryLazy } from "./scenes";
import { yearRing } from "./ring";

import * as F from "./format";
import { derive } from "./data";
import { buildFigure, buildFleet, placeFigure } from "./fleet";
import { FLOATS_PER_POINT, Renderer } from "./gl";
import { TextLayer } from "./textlayer";
import { shown, type AgentInsights, type NoteScene } from "./insights";
import { BG, C_DIM, C_INK, C_WARM, COOL_A, COOL_B, css, DUST, hex, LOOK, mix, ROLE, type RGB } from "./palette";
import * as T from "./type";
import { FAMILY, audit } from "./type";
import { clamp, easeInOutSine, ramp, rng } from "./util";
import { settleMs, settledAt, wordsAt } from "./words";
import type { Told } from "./access";
import type { PlannedBeat } from "./scenes/plan";

export interface SceneBoundary {
  id: string;
  title: string;
  startMs: number;
  endMs: number;
}

export interface Cue {
  scene: string;
  startMs: number;
  endMs: number;
}

export interface StoryOptions {
  hidePersonal?: boolean;
  reducedMotion?: boolean;
}

export interface StoryShape {
  /** Portrait, 1080 × 1920, or wide, 1920 × 1080: the frame every position is given in. Portrait when not given. */
  shape?: Shape;
  /** The canvas's backing store in device pixels; the frame's own size when not given. */
  backing?: [number, number];
}

export interface Story extends Told {
  readonly timings: Record<string, number>;
  badPoints(): number;
  readonly canvas: HTMLCanvasElement;
  readonly durationMs: number;
  readonly scenes: SceneBoundary[];
  readonly beats: TimedBeat[];
  readonly pointCount: number;
  /** Signature of the constellation mark; two different fleets must never share one. */
  readonly markSignature: string;
  readonly markFrom: string;
  renderAt(ms: number): void;
  /** Runs only the beat's text layout into `audit` at `ms`, without rendering WebGL: for text-only checks. */
  auditTextAt(ms: number): void;
  /** The exposure and bloom the frame at `ms` is drawn with: for the checks, which hold each scene to one bloom peak. */
  lightAt(ms: number): Light;
  /** Lets go of the GL context for good, as when the stage changes shape and a new story takes the canvas's place. */
  dispose(): void;
  /** Draws from the next renderAt at a new backing store size, in device pixels; the frame and its layout stay. */
  resize(width: number, height: number): void;
  readonly shape: Shape;
  /** The frame's own size, in the units every position is given in. */
  readonly frame: [number, number];
  readonly maxBacking: number;
  /**
   * The smarter mode's notes, or null for the rules' lines alone, for every beat that starts after `afterMs`: a beat
   * already entered keeps what it had, so no text appears in a beat as it plays. -1 sets every beat.
   */
  setNotes(notes: AgentInsights | null, afterMs: number): void;
  /** The notes the beat at `ms` draws with. */
  notesAt(ms: number): AgentInsights | null;
  readPixels(): Uint8Array;
  /** Bands of the type layer the last frame uploaded, -1 for all of it: for the checks. */
  bandsUploaded(): number;
  /** The last frame's marks on the type layer other than text (strokes, filled paths, rectangles), by call: for the checks. */
  marksDrawn(): string[];
  setOptions(o: StoryOptions): void;
  cues(): Cue[];
  /** The 1200 × 675 share card as a PNG, always with personal text hidden. */
  wideCard(): Promise<Blob>;
  /** The ready post for X or Bluesky. */
  post(): string;
}

export const SCENE_TITLES: Record<string, string> = {
  sky: "Your sky",
  clock: "Your clock",
  out: "While you were away",
  fleet: "The fleet",
  year: "How your year changed",
  trust: "Trust",
  built: "What it built",
  constellation: "Your constellation",
  card: "The card",
};

export interface TimedBeat {
  id: string;
  scene: string;
  start: number;
  end: number;
}

function scenesOf(timeline: TimedBeat[]): SceneBoundary[] {
  const out: SceneBoundary[] = [];
  for (const b of timeline) {
    const last = out[out.length - 1];
    if (last && last.id === b.scene) last.endMs = b.end;
    else out.push({ id: b.scene, title: SCENE_TITLES[b.scene], startMs: b.start, endMs: b.end });
  }
  return out;
}

const TEXT_FADE = LOOK.motion.textFadeMs;
const DEFAULT_LIGHT = { exposure: LOOK.bloom.exposure, bloom: LOOK.bloom.strength };

export async function loadFonts(): Promise<void> {
  if (!("fonts" in document)) return;
  await Promise.all([260, 280, 300, 400, 500].map((w) => document.fonts.load(`${w} 40px ${FAMILY.split(",")[0]}`, "0123456789,.:–%abc"))).catch(() => undefined);
  await document.fonts.ready;
}

export function contextOf(recap: Recap): Context {
  const d = derive(recap);
  const fleet = buildFleet(recap);
  const fig = buildFigure(recap);
  return { d, fleet, fig };
}

/**
 * The post a person can send with one tap, leading with what every share surface leads with, word for word the
 * command's (cli/lib/facts.js `postText`). Numbers only; nothing personal.
 */
export function postText(c: Context): string {
  const [a, b] = leadValues(c.d.recap);
  const id = c.d.recap.archetype?.id;
  let first: string;
  if (a.key === "aloneMinutes") {
    const h = hoursOf(a.value);
    first = b?.key === "peakParallel" ? `While I was AFK, my agents worked ${h.v} ${h.unit} without me, ${F.int(b.value)} at once at their peak.` : `While I was AFK, my agents worked ${h.v} ${h.unit} without me.`;
  } else if (a.key === "peakParallel" && b?.key === "agentMinutes") {
    const h = hoursOf(b.value);
    first = `My agents ran ${F.int(a.value)} at once and worked ${h.v} ${h.unit}.`;
  } else if (a.key === "peakParallel") first = `My agents ran ${F.int(a.value)} at once.`;
  else first = `${F.int(a.value)} prompts to my coding agents.`;
  return `${first}${knownArchetype(id) ? `\nMy constellation: ${archetypeOf(id).name}.` : ""}\n\nWhat did yours run while you were away? npx wywa`;
}

/** The archetype's name and tagline; with no tagline, the first evidence that repeats no number on the card (card.rs `name_and_tag`). */
export function nameAndTag(recap: Recap, shown: string[]): { name: string; tag: string } {
  const arch = archetypeOf(recap.archetype?.id);
  if (arch.tagline) return { name: arch.name, tag: arch.tagline };
  const ev = (Array.isArray(recap.archetype?.evidence) ? recap.archetype.evidence : []).find((e) => e?.label && e?.value && !shown.includes(e.value));
  return { name: arch.name, tag: ev ? `${ev.label}: ${ev.value}` : "" };
}

/**
 * What each beat's text is drawn with: personal text shown or hidden, reduced motion, and the smarter mode's notes, each
 * scene's note on its last beat only, so it arrives as the scene settles and is read once.
 */
export function textsOf(timeline: TimedBeat[]) {
  const hosts = new Set(timeline.map((b, bi) => (timeline.slice(bi + 1).some((x) => x.scene === b.scene) ? -1 : bi)).filter((bi) => bi >= 0));
  const notesBy: (AgentInsights | null)[] = timeline.map(() => null);
  const envOf = (bi: number, ctx: CanvasRenderingContext2D, o: Required<StoryOptions>): Env => {
    const notes = notesBy[bi];
    const { scene, id } = timeline[bi];
    const hide = o.hidePersonal;
    const extra = notes
      ? {
          note: hosts.has(bi) && scene in notes.scenes ? shown(notes.scenes[scene as NoteScene], hide) : null,
          tagline: id === "name" ? shown(notes.tagline, hide) : null,
          voices: scene === "fleet" ? notes.voices : null,
          corrections: scene === "trust" ? notes.corrections : null,
        }
      : {};
    return { ctx, hide, rm: o.reducedMotion, ...extra };
  };
  return { notesBy, envOf };
}

export const timelineOf = (plan: PlannedBeat[]): TimedBeat[] => {
  let at = 0;
  return plan.map((p) => ({ id: p.id, scene: p.scene, start: at, end: (at += p.ms) }));
};

/**
 * The story's words as its readers get them (`access.ts`): each beat's settled words and when they land, drawn by the
 * same code as the frames, on a context of their own. Words are kept until personal text is shown or hidden or the
 * beat's notes change; when they land, until reduced motion changes too. Needs no GPU, so the text version reads it
 * where WebGL2 fails.
 */
export function tellerOf(plan: PlannedBeat[], ctx: CanvasRenderingContext2D, opts: () => Required<StoryOptions>, timeline = timelineOf(plan), drawn = textsOf(timeline)): Told {
  const { notesBy, envOf } = drawn;
  type Entry = { hide: boolean; notes: AgentInsights | null; words: string[]; rm: boolean; settle: number };
  const entries: (Entry | undefined)[] = [];
  const entry = (bi: number, o: Required<StoryOptions>) => {
    let e = entries[bi];
    if (!e || e.hide !== o.hidePersonal || e.notes !== notesBy[bi]) {
      e = { hide: o.hidePersonal, notes: notesBy[bi], words: wordsAt(plan[bi].beat, envOf(bi, ctx, { ...o, reducedMotion: false }), settledAt(plan[bi].ms)), rm: o.reducedMotion, settle: -1 };
      entries[bi] = e;
    }
    return e;
  };
  const end = timeline.length ? timeline[timeline.length - 1].end : 0;
  return {
    beats: timeline,
    scenes: scenesOf(timeline),
    beatAt(ms) {
      const t = clamp(Number.isFinite(ms) ? ms : 0, 0, end);
      let bi = timeline.length - 1;
      while (bi > 0 && t < timeline[bi].start) bi--;
      return bi;
    },
    words: (bi) => entry(bi, opts()).words,
    settleMs(bi) {
      const o = opts();
      const e = entry(bi, o);
      if (e.settle < 0 || e.rm !== o.reducedMotion) {
        e.rm = o.reducedMotion;
        e.settle = settleMs(plan[bi].beat, envOf(bi, ctx, o), plan[bi].ms, e.words);
      }
      return e.settle;
    },
  };
}

/**
 * The story's words beat by beat, built without WebGL: the text version where the story cannot be drawn. It follows
 * `opts` as they change, and `setNotes` as notes arrive.
 */
export async function storyWords(recap: Recap, shape: Shape, opts: () => Required<StoryOptions>): Promise<Told & { setNotes(notes: AgentInsights | null): void }> {
  await loadFonts();
  const plan = planStory(contextOf(recap), shape);
  const timeline = timelineOf(plan);
  const drawn = textsOf(timeline);
  return { ...tellerOf(plan, document.createElement("canvas").getContext("2d")!, opts, timeline, drawn), setNotes: (n) => drawn.notesBy.fill(n) };
}

/**
 * Build a story for one recap. Every frame is a pure function of (recap, options, ms):
 * nothing here reads the clock or keeps state between frames.
 */
export async function createStory(canvas: HTMLCanvasElement, recap: Recap, options: StoryOptions & StoryShape = {}): Promise<Story> {
  const t0 = performance.now();
  await loadFonts();
  const tFonts = performance.now();
  const shape = options.shape ?? "portrait";
  const [W, H] = FRAMES[shape];
  /** Type is drawn in the frame's units onto a layer the size of the backing store, so it is rasterised at the screen's density. */
  const layer = new TextLayer([W, H]);
  const backing = options.backing ?? [W, H];
  const c = contextOf(recap);
  const d = c.d;
  const tDerive = performance.now();
  const n = d.n;
  const lazy = planStoryLazy(c, shape);
  const plan = lazy.plan;
  const tBeats = performance.now();
  const timeline = timelineOf(plan);
  const duration = timeline.length ? timeline[timeline.length - 1].end : 0;
  const MARGIN_DUST = 240;
  const renderer = new Renderer(canvas, W, H, n + MARGIN_DUST, BG, backing);
  layer.resize(...renderer.textSize);
  const drawn = textsOf(timeline);
  const { notesBy, envOf } = drawn;
  const beatAt = (t: number) => {
    let bi = timeline.length - 1;
    while (bi > 0 && t < timeline[bi].start) bi--;
    return bi;
  };
  let warmTimer: number | null = null;
  let warmIdle: number | null = null;
  let disposed = false;
  const scheduleWarm = () => {
    if (disposed) return;
    const step = () => {
      warmTimer = null;
      warmIdle = null;
      if (disposed) return;
      if (lazy.warmNext()) scheduleWarm();
    };
    const ric = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    if (ric) warmIdle = ric(step, { timeout: 250 });
    else warmTimer = globalThis.setTimeout(step, 30) as unknown as number;
  };
  scheduleWarm();
  const tGl = performance.now();
  const timings = { fonts: tFonts - t0, derive: tDerive - tFonts, beats: tBeats - tDerive, gl: tGl - tBeats };
  const frame: Buf = makeBuf(n);
  const packed = new Float32Array((n + MARGIN_DUST) * FLOATS_PER_POINT);
  const marginRand = rng(d.seed ^ 0x5c1e);
  const marginStars = Array.from({ length: MARGIN_DUST }, () => ({
    u: marginRand(),
    v: marginRand(),
    side: marginRand() < 0.5 ? -1 : 1,
    size: 1.8 + 3.6 * marginRand(),
    alpha: 0.13 + 0.36 * marginRand(),
    p0: marginRand() * 6,
    p1: marginRand() * 6,
  }));
  const nData = d.nWarm + d.nCool;
  const { size: sizeBoost, alpha: alphaBoost } = sparseBoost(nData);
  let opts: Required<StoryOptions> = { hidePersonal: !!options.hidePersonal, reducedMotion: !!options.reducedMotion };
  const textCtx = document.createElement("canvas").getContext("2d")!;
  const told = tellerOf(plan, textCtx, () => opts, timeline, drawn);
  let lastBadPoints = 0;

  function pack(buf: Buf, t: number): number {
    const [minX, minY, maxX, maxY] = renderer.viewportBounds;
    let count = 0;
    let bad = 0;
    const bx = buf.x;
    const by = buf.y;
    const bs = buf.s;
    const ba = buf.a;
    const br = buf.r;
    const bg = buf.g;
    const bb = buf.b;
    for (let i = 0; i < n; i++) {
      // Check finiteness at packed Float32 precision, matching the Float32Array upload buffer.
      const x = Math.fround(bx[i]);
      const y = Math.fround(by[i]);
      const s = Math.fround(bs[i] * sizeBoost);
      const a = Math.max(0, ba[i]) * alphaBoost;
      const cr = Math.fround(br[i] * a);
      const cg = Math.fround(bg[i] * a);
      const cb = Math.fround(bb[i] * a);
      if (!Number.isFinite(x + y + s + cr + cg + cb)) {
        if (!Number.isFinite(x)) bad++;
        if (!Number.isFinite(y)) bad++;
        if (!Number.isFinite(s)) bad++;
        if (!Number.isFinite(cr)) bad++;
        if (!Number.isFinite(cg)) bad++;
        if (!Number.isFinite(cb)) bad++;
      }
      if (cr === 0 && cg === 0 && cb === 0) continue;
      const k = count++ * FLOATS_PER_POINT;
      packed[k] = x;
      packed[k + 1] = y;
      packed[k + 2] = s;
      packed[k + 3] = cr;
      packed[k + 4] = cg;
      packed[k + 5] = cb;
    }
    const mx = -minX;
    const my = -minY;
    const pad = 16;
    if (mx < pad + 2 && my < pad + 2) {
      lastBadPoints = bad;
      return count;
    }
    const rm = opts.reducedMotion;
    for (let i = 0; i < MARGIN_DUST; i++) {
      const m = marginStars[i];
      let x: number;
      let y: number;
      if (mx >= my) {
        x = m.side < 0 ? minX + m.u * (mx - pad) : W + pad + m.u * (maxX - W - pad);
        y = minY + m.v * (maxY - minY);
      } else {
        x = minX + m.u * (maxX - minX);
        y = m.side < 0 ? minY + m.v * (my - pad) : H + pad + m.v * (maxY - H - pad);
      }
      const dx = rm ? 0 : 12 * Math.sin(0.00019 * t + m.p0);
      const dy = rm ? 0 : 8 * Math.cos(0.00024 * t + m.p1);
      const px = Math.fround(x + dx);
      const py = Math.fround(y + dy);
      const ps = Math.fround(m.size);
      const pr = Math.fround(DUST[0] * m.alpha);
      const pg = Math.fround(DUST[1] * m.alpha);
      const pb = Math.fround(DUST[2] * m.alpha);
      if (!Number.isFinite(px + py + ps + pr + pg + pb)) {
        if (!Number.isFinite(px)) bad++;
        if (!Number.isFinite(py)) bad++;
        if (!Number.isFinite(ps)) bad++;
        if (!Number.isFinite(pr)) bad++;
        if (!Number.isFinite(pg)) bad++;
        if (!Number.isFinite(pb)) bad++;
      }
      if (pr === 0 && pg === 0 && pb === 0) continue;
      const k = count++ * FLOATS_PER_POINT;
      packed[k] = px;
      packed[k + 1] = py;
      packed[k + 2] = ps;
      packed[k + 3] = pr;
      packed[k + 4] = pg;
      packed[k + 5] = pb;
    }
    lastBadPoints = bad;
    return count;
  }

  function lightAt(ms: number): Light {
    const t = clamp(Number.isFinite(ms) ? ms : 0, 0, duration);
    const bi = beatAt(t);
    const cur = timeline[bi];
    const beat = plan[bi].beat;
    const local = t - cur.start;
    const light = beat.light ? beat.light(local, opts.reducedMotion) : DEFAULT_LIGHT;
    if (bi > 0 && local < 500 && plan[bi - 1].beat.light && !beat.light) {
      const prev = plan[bi - 1].beat.light!(t - timeline[bi - 1].start, opts.reducedMotion);
      const f = easeInOutSine(local / 500);
      return { exposure: prev.exposure + (light.exposure - prev.exposure) * f, bloom: prev.bloom + (light.bloom - prev.bloom) * f };
    }
    return light;
  }

  function beatFrame(ms: number) {
    const t = clamp(Number.isFinite(ms) ? ms : 0, 0, duration);
    const bi = beatAt(t);
    const cur = timeline[bi];
    const local = t - cur.start;
    const last = bi === timeline.length - 1;
    const tf = plan[bi].beat.textFadeMs ?? TEXT_FADE;
    const fade = last ? 1 : 1 - ramp(local, cur.end - cur.start - tf, tf, easeInOutSine);
    return { t, bi, local, fade };
  }

  function renderAt(ms: number): void {
    const { t, bi, local, fade } = beatFrame(ms);
    plan[bi].beat.fill(local, frame, opts.reducedMotion);
    const total = pack(frame, t);
    const light = lightAt(t);
    renderer.ensure();
    const [tw, th] = renderer.textSize;
    if (tw !== layer.canvas.width || th !== layer.canvas.height) layer.resize(tw, th);
    audit.draws.length = 0;
    audit.wraps.length = 0;
    const rows = layer.draw((ctx) => plan[bi].beat.text(envOf(bi, ctx, opts), local, fade));
    renderer.uploadText(layer.canvas, rows);
    renderer.draw(packed, total, light);
  }

  function auditTextAt(ms: number): void {
    const { bi, local, fade } = beatFrame(ms);
    audit.draws.length = 0;
    audit.wraps.length = 0;
    textCtx.save();
    plan[bi].beat.text(envOf(bi, textCtx, opts), local, fade);
    textCtx.restore();
  }

  /**
   * The 1200 × 675 card the page copies: render-native's wide card (card.rs, `Shape::Wide`) with the same words,
   * positions and colour roles, so Copy card pastes the card the command writes and the link unfurls.
   */
  async function wideCard(): Promise<Blob> {
    const CW = 1200;
    const CH = 675;
    const fig = c.fig;
    const MC: [number, number] = [310, 337];
    const MR = 185;
    const rnd = rng(d.seed ^ 0xca4d);
    const P = placeFigure(fig, MC[0], MC[1], MR * 2, 0, d.seed ^ 0x51de);
    const edgePx = fig.edges.reduce((a, [p, q]) => a + Math.hypot(P.vx[q][0] - P.vx[p][0], P.vx[q][1] - P.vx[p][1]), 0);
    const EDGE = Math.round(edgePx * 1.6);
    const edges = placeFigure(fig, MC[0], MC[1], MR * 2, EDGE, d.seed ^ 0x51de);
    const ring = yearRing(recap, MR * 1.18);
    const total = ring.length + EDGE + fig.verts.length * 2;
    const r = new Renderer(document.createElement("canvas"), CW, CH, total, BG);
    const data = new Float32Array(total * FLOATS_PER_POINT);
    let k = 0;
    const put = (x: number, y: number, s: number, col: RGB, a: number) => {
      const j = k++ * FLOATS_PER_POINT;
      data[j] = x;
      data[j + 1] = y;
      data[j + 2] = s;
      data[j + 3] = col[0] * a;
      data[j + 4] = col[1] * a;
      data[j + 5] = col[2] * a;
    };
    const kind = (p: typeof LOOK.points.warm, t: number): RGB => mix(hex(p.from), hex(p.to), t);
    const size = (p: typeof LOOK.points.warm, t: number) => p.size[0] + (p.size[1] - p.size[0]) * t;
    const sk = MR / 300;
    const ek = MR / 320;
    for (const q of ring) {
      const p = q.warm ? LOOK.points.warm : LOOK.points.cool;
      put(MC[0] + q.r * Math.cos(q.a), MC[1] + q.r * Math.sin(q.a), size(p, rnd()) * Math.max(sk, 0.75), kind(p, rnd()), (q.warm ? 0.8 : 0.4) * (0.5 + 0.5 * rnd()));
    }
    const worked = (recap.agentWork?.minutes ?? 0) > 0;
    for (let j = 0; j < EDGE; j++) put(edges.px[j], edges.py[j], size(LOOK.points.cool, rnd()) * Math.max(ek, 0.7), kind(worked ? LOOK.points.cool : LOOK.points.warm, rnd()), 0.55);
    const coolStar = mix(COOL_A, COOL_B, 0.6);
    const star = worked ? coolStar : hex(LOOK.color.ink);
    const lineC = worked ? coolStar : kind(LOOK.points.warm, 0.6);
    fig.verts.forEach((_, v) => {
      const root = v === fig.root;
      const dia = LOOK.points.hero * (0.65 + 0.35 * (fig.weight[v] ?? 1)) * Math.max(ek, 0.75) * (root ? 1.25 : 1);
      const col = root ? ROLE.you : star;
      put(P.vx[v][0], P.vx[v][1], dia, col, root ? 2.6 : 2.0);
      put(P.vx[v][0], P.vx[v][1], dia * 3.2, col, 0.32);
    });
    const tc = document.createElement("canvas");
    tc.width = CW;
    tc.height = CH;
    const tctx = tc.getContext("2d")!;
    fig.edges.forEach(([a, b]) => T.hairline(tctx, [P.vx[a], P.vx[b]], 0.22, 2 * Math.max(ek, 0.7), css(lineC), 1));
    const X = 600;
    const WIDTH = 1150 - X;
    const stats = cardNumbers(c);
    const { name, tag } = nameAndTag(recap, stats.map((x) => x.v));
    const ns = T.fitSize(tctx, name, 76, WIDTH, LOOK.type.weight.hero);
    T.text(tctx, name, X, 120, { size: ns, weight: LOOK.type.weight.hero, color: ROLE.name, align: "left" });
    if (tag) T.wrapBalanced(tctx, tag, 24, LOOK.type.weight.body, WIDTH).slice(0, 2).forEach((l, j) => T.text(tctx, l, X, 160 + j * 30, { size: 24, weight: LOOK.type.weight.body, color: C_DIM, align: "left" }));
    stats.forEach((x, i) => {
      const cx = X + i * 285;
      const s = T.fitSize(tctx, x.v, 116, 260, LOOK.type.weight.number);
      T.number(tctx, x.v, cx, 330, { size: s, weight: LOOK.type.weight.number, align: "left", color: ROLE.number(x.key) });
      T.wrap(tctx, x.label, 22, LOOK.type.weight.label, stats.length === 1 ? WIDTH : 260)
        .slice(0, 2)
        .forEach((l, j) => T.text(tctx, l, cx, 366 + j * 28, { size: 22, weight: LOOK.type.weight.label, color: C_DIM, align: "left" }));
    });
    if (d.coverage.partial && !d.coverage.none && recap.coverage?.agentWorkFrom) T.text(tctx, d.coverage.label, X, 404, { size: 22, weight: LOOK.type.weight.label, color: C_DIM, align: "left" });
    tctx.fillStyle = `rgba(${C_INK}, 0.14)`;
    tctx.fillRect(X, 438, WIDTH, 1);
    const tracking = LOOK.type.tracking.brand;
    const brand = brandAndYear(recap);
    const bs = T.fitSize(tctx, brand, 60, WIDTH, 300);
    T.text(tctx, brand, X, 516, { size: bs, weight: 300, align: "left", tracking });
    const cmd = { size: 46, weight: LOOK.type.weight.title, color: C_WARM, tracking };
    T.chip(tctx, LOOK.brand.command, X + T.measure(tctx, LOOK.brand.command, cmd.size, cmd.weight, tracking) / 2 + cmd.size * 0.62, 600, cmd);
    r.uploadText(tc);
    r.draw(data, total, DEFAULT_LIGHT);
    const blob = await new Promise<Blob>((res, rej) => r.canvas.toBlob((b) => (b ? res(b) : rej(new Error("The card could not be drawn."))), "image/png"));
    r.dispose();
    return blob;
  }

  return {
    timings,
    get canvas() {
      return renderer.canvas;
    },
    durationMs: duration,
    scenes: scenesOf(timeline),
    beats: timeline,
    pointCount: n,
    markSignature: c.fig.signature,
    markFrom: c.fig.from,
    renderAt,
    auditTextAt,
    lightAt,
    resize(w, h) {
      renderer.resize(w, h);
      layer.resize(...renderer.textSize);
    },
    shape,
    setNotes(notes, afterMs) {
      timeline.forEach((b, bi) => {
        if (!notes || b.start > afterMs) notesBy[bi] = notes;
      });
    },
    notesAt: (ms) => notesBy[beatAt(clamp(ms, 0, duration))],
    dispose: () => {
      disposed = true;
      if (warmTimer !== null) clearTimeout(warmTimer);
      const cic = (globalThis as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
      if (warmIdle !== null && cic) cic(warmIdle);
      renderer.dispose();
    },
    frame: [W, H],
    get maxBacking() {
      return renderer.maxSize;
    },
    readPixels: () => renderer.readPixels(),
    bandsUploaded: () => layer.lastUploaded,
    marksDrawn: () => [...layer.lastMarks],
    badPoints: () => lastBadPoints,
    setOptions(o) {
      opts = { hidePersonal: o.hidePersonal ?? opts.hidePersonal, reducedMotion: o.reducedMotion ?? opts.reducedMotion };
    },
    cues: () => scenesOf(timeline).map((s) => ({ scene: s.id, startMs: s.startMs, endMs: s.endMs })),
    wideCard,
    post: () => postText(c),
    beatAt: (ms) => beatAt(clamp(Number.isFinite(ms) ? ms : 0, 0, duration)),
    words: told.words,
    settleMs: told.settleMs,
  };
}
