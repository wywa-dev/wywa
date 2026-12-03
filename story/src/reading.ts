import { COL, FIG, FRAMES, type Shape } from "./beats";
import { FLOATS_PER_POINT, Renderer } from "./gl";
import { BG, C_DIM, C_WARM, COOL_A, COOL_B, DUST, LOOK, mix, ROLE, type RGB } from "./palette";
import * as T from "./type";
import { clamp01, ramp, rng } from "./util";

/** What the command writes into the `wywo-reading` slot while the engine reads. Counts only. */
export interface Reading {
  state?: "reading" | "failed" | "stopped" | "ready";
  /** Epoch ms of the command's latest write; it rewrites the page every few seconds while it reads. */
  writtenAt?: number;
  runId?: string;
  homes?: { claude?: number; codex?: number; pi?: number; t3?: number };
}

const HOME_R = 400;
const MAX_HOMES = 24;
const DUST_N = 700;
const STREAM_POINTS = 2400;
/** The person's point: a warm core inside two layers of its deep warm halo, as the mark's star wears one. */
const YOU_LAYERS = 3;
const YOU = { core: 52, coreA: 1.6, halo: 150, haloA: 0.95, glow: 340, glowA: 0.42 };
const STREAM_A = 2.1;
/** A command that has not rewritten the page for this long has stopped without saying so. */
export const STALE_MS = 20_000;
/**
 * A drawn frame slower than this, from its draw to the next frame, is a machine drawing in software (a VM, a remote
 * desktop). There the screen leaves as long again, up to PAUSE_MAX_MS, before it draws the next, so the main thread is
 * free at least half the time for the page's timers: its poll for the story, and the command's rewrites it reads.
 */
const SLOW_FRAME_MS = 50;
const PAUSE_MAX_MS = 500;

const SOURCES: { key: "claude" | "codex" | "pi" | "t3"; name: string; color: RGB }[] = [
  { key: "claude", name: "Claude Code", color: COOL_A },
  { key: "codex", name: "Codex", color: mix(COOL_A, COOL_B, 0.55) },
  { key: "pi", name: "Pi", color: mix(COOL_A, COOL_B, 0.75) },
  { key: "t3", name: "T3 Code", color: COOL_B },
];

const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
const int = (v: number) => v.toLocaleString("en-US");

export function readingState(r: Reading, now: number): "reading" | "failed" | "stopped" {
  if (r.state === "failed" || r.state === "stopped") return r.state;
  if (typeof r.writtenAt === "number" && now - r.writtenAt > STALE_MS) return "stopped";
  return "reading";
}

function lines(r: Reading, state: ReturnType<typeof readingState>): [string, string, string] {
  if (state === "failed") return ["The read stopped.", "Your terminal says why.", "Run npx whileyouwereout to try again."];
  if (state === "stopped") return ["The read was stopped before it finished.", "", "Run npx whileyouwereout to start again."];
  const kinds = SOURCES.map((s) => ({ s, n: count(r.homes?.[s.key]) })).filter((x) => x.n > 0);
  const total = kinds.reduce((a, x) => a + x.n, 0);
  const head = total ? `Reading ${int(total)} agent ${total === 1 ? "home" : "homes"}` : "Reading your agents' history";
  const which = kinds.map((x) => (x.n > 1 ? `${x.s.name} ×${int(x.n)}` : x.s.name)).join("  ·  ");
  return [head, which, "Read here, on this machine. Nothing leaves it."];
}

/**
 * The first thing in the tab while the engine reads: the story's opening frame, its title and the
 * warm point that is you, with each agent home lighting up on a ring and its history streaming in.
 * It runs until the story arrives, then fades out over the story's own first frame.
 */
export class ReadingScreen {
  firstFrameAt = 0;
  private W: number;
  private H: number;
  /** The story's ring centre, where its first point waits before the sky ignites. */
  private CX: number;
  private CY: number;
  private wide: boolean;
  private renderer: Renderer;
  private text: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private data: Float32Array;
  private n = 0;
  private t0 = 0;
  private raf = 0;
  private textKey = "";
  private reading: Reading;
  private homes: { th: number; color: RGB; at: number }[] = [];
  private stream: { home: number; phase: number; period: number; jitter: number; size: number }[] = [];
  private dust: { x: number; y: number; at: number; size: number; a: number; drift: number; tw: number; wob: number }[] = [];

  constructor(
    reading: Reading,
    private reducedMotion: () => boolean,
    backing?: [number, number],
    readonly shape: Shape = "portrait",
  ) {
    this.wide = shape === "wide";
    [this.W, this.H] = FRAMES[shape];
    [this.CX, this.CY] = this.wide ? [FIG.cx, FIG.cy] : [540, 1080];
    backing ??= [this.W, this.H];
    this.reading = reading;
    const canvas = document.createElement("canvas");
    canvas.className = "reading";
    canvas.setAttribute("aria-hidden", "true");
    this.text = document.createElement("canvas");
    this.ctx = this.text.getContext("2d")!;
    this.layout();
    const capacity = YOU_LAYERS + 2 * MAX_HOMES + STREAM_POINTS + DUST_N;
    this.renderer = new Renderer(canvas, this.W, this.H, capacity, BG);
    this.data = new Float32Array(capacity * FLOATS_PER_POINT);
    this.resize(backing[0], backing[1]);
  }

  /**
   * Draws at the screen's density, in device pixels, except where the person's widest halo would be larger than the
   * largest point this GPU draws: there the screen keeps the density at which it still fits.
   */
  resize(width: number, height: number) {
    const fit = Math.min(1, this.renderer.maxPointSize / YOU.glow / (height / this.H));
    this.renderer.resize(Math.max(1, Math.round(width * fit)), Math.max(1, Math.round(height * fit)));
    const [w, h] = [this.renderer.canvas.width, this.renderer.canvas.height];
    if (w === this.text.width && h === this.text.height) return;
    this.text.width = w;
    this.text.height = h;
    this.ctx.setTransform(w / this.W, 0, 0, h / this.H, 0, 0);
    this.textKey = "";
    if (this.t0) this.draw(performance.now() - this.t0);
  }

  private layout() {
    const r = rng(0x77790);
    const homes: { color: RGB }[] = [];
    for (const s of SOURCES) for (let k = 0; k < count(this.reading.homes?.[s.key]); k++) homes.push({ color: s.color });
    if (!homes.length) homes.push({ color: COOL_A });
    const shown = homes.slice(0, MAX_HOMES);
    const step = (Math.PI * 2) / shown.length;
    this.homes = shown.map((h, k) => ({ th: -Math.PI / 2 - 0.6 + k * step, color: h.color, at: 300 + k * Math.min(220, 1400 / shown.length) }));
    const per = Math.max(90, Math.min(900, Math.floor(STREAM_POINTS / shown.length)));
    this.stream = [];
    for (let k = 0; k < shown.length && this.stream.length + per <= STREAM_POINTS; k++) {
      const period = 2300 + 700 * r();
      for (let j = 0; j < per; j++) this.stream.push({ home: k, phase: (j + r()) / per, period, jitter: r() - 0.5, size: 4.4 + 4.2 * r() * r() });
    }
    this.dust = Array.from({ length: DUST_N }, () => {
      const u = r();
      return {
        x: r() * (this.W + 120),
        y: r() * (this.H + 80) - 40,
        at: 150 + 2600 * -Math.log(1 - 0.96 * u),
        size: 2.4 + 2.2 * r(),
        a: 0.55 * (0.5 + 0.5 * r()),
        drift: 0.004 + 0.006 * r(),
        tw: r() * 60,
        wob: r() * 9,
      };
    });
  }

  get canvas(): HTMLCanvasElement {
    return this.renderer.canvas;
  }

  /** What the screen says, as text: its title and lines, for screen readers. */
  words(): string[] {
    return ["while you were out", ...lines(this.reading, this.status())].filter(Boolean);
  }

  update(reading: Reading) {
    const homesBefore = JSON.stringify(this.reading.homes ?? {});
    this.reading = reading;
    if (JSON.stringify(reading.homes ?? {}) !== homesBefore) this.layout();
  }

  /** "reading", or how it ended without a story. */
  status(now = Date.now()) {
    return readingState(this.reading, now);
  }

  /** Draws until it fades or is disposed; `onTick` runs on each frame, so the page needs no loop of its own meanwhile. */
  start(onTick?: () => void) {
    this.t0 = performance.now();
    let drewAt = 0;
    let resumeAt = 0;
    const tick = () => {
      const now = performance.now();
      if (drewAt) {
        const took = now - drewAt;
        resumeAt = took > SLOW_FRAME_MS ? now + Math.min(took, PAUSE_MAX_MS) : 0;
        drewAt = 0;
      }
      if (now >= resumeAt) {
        this.draw(now - this.t0);
        drewAt = now;
        if (!this.firstFrameAt) this.firstFrameAt = Date.now();
      }
      onTick?.();
      this.raf = requestAnimationFrame(tick);
    };
    tick();
  }

  /** Stops at once and lets go of its GL context, as when the stage changes shape and a new screen takes its place. */
  dispose() {
    cancelAnimationFrame(this.raf);
    this.renderer.dispose();
    this.canvas.remove();
  }

  /** Fades out over whatever is drawn beneath, then lets go of its GL context. */
  fadeOut(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        cancelAnimationFrame(this.raf);
        this.renderer.dispose();
        this.canvas.remove();
        resolve();
      };
      if (this.reducedMotion()) ms = Math.min(ms, 250);
      this.canvas.style.transition = `opacity ${ms}ms ease`;
      requestAnimationFrame(() => {
        this.canvas.style.opacity = "0";
        setTimeout(done, ms + 50);
      });
    });
  }

  private put(k: number, x: number, y: number, s: number, c: RGB, a: number) {
    const j = k * FLOATS_PER_POINT;
    this.data[j] = x;
    this.data[j + 1] = y;
    this.data[j + 2] = s;
    this.data[j + 3] = c[0] * a;
    this.data[j + 4] = c[1] * a;
    this.data[j + 5] = c[2] * a;
  }

  private draw(t: number) {
    const rm = this.reducedMotion();
    const state = this.status();
    const flowing = state === "reading";
    const twinkle = (seed: number) => (rm ? 1 : 0.86 + 0.14 * Math.sin(t * 0.0031 + seed));
    let k = 0;

    const breathe = rm ? 1 : 0.86 + 0.14 * Math.sin(t * 0.0024);
    const { CX, CY } = this;
    const SKY_W = this.W + 120;
    this.put(k++, CX, CY, YOU.glow, ROLE.youHalo, YOU.glowA * breathe);
    this.put(k++, CX, CY, YOU.halo, ROLE.youHalo, YOU.haloA * breathe);
    this.put(k++, CX, CY, YOU.core, ROLE.you, YOU.coreA * (rm ? 1 : 0.9 + 0.1 * Math.sin(t * 0.008)));

    for (const h of this.homes) {
      const since = t - h.at;
      const a = since <= 0 ? 0 : (rm ? 1 : ramp(since, 0, 320)) * twinkle(h.th * 13) * (flowing ? 2.0 : 0.8);
      const size = 26 + (rm || since <= 0 ? 0 : 20 * Math.exp(-since / 300));
      const [x, y] = [CX + Math.cos(h.th) * HOME_R, CY + Math.sin(h.th) * HOME_R];
      this.put(k++, x, y, size, h.color, a);
      this.put(k++, x, y, size * 3, h.color, a * 0.22);
    }

    for (const p of this.stream) {
      const h = this.homes[p.home];
      let u: number;
      let a: number;
      if (rm) {
        u = p.phase;
        a = STREAM_A * 0.7 * Math.pow(Math.sin(Math.PI * u), 0.6) * (t > h.at ? 1 : 0);
      } else {
        const age = (t - h.at) / p.period - p.phase;
        u = age - Math.floor(age);
        a = age < 0 ? 0 : STREAM_A * Math.pow(Math.sin(Math.PI * u), 0.6) * twinkle(p.jitter * 40);
      }
      if (!flowing) a *= 0.35;
      const r = HOME_R * Math.pow(1 - u, 1.25);
      const th = h.th + 0.85 * u + p.jitter * 0.3 * (1 - u) * (1 - u);
      this.put(k++, CX + Math.cos(th) * r, CY + Math.sin(th) * r, p.size, mix(h.color, ROLE.youHalo, 0.5 * u * u * u), a);
    }

    for (let i = 0; i < this.dust.length; i++) {
      const d = this.dust[i];
      const drift = rm ? 0 : t * d.drift;
      const x = (((d.x + drift) % SKY_W) + SKY_W) % SKY_W - 60;
      const y = d.y + (rm ? 0 : Math.sin(t * 0.0004 + d.wob) * 5);
      this.put(k++, x, y, d.size, DUST, d.a * clamp01((t - d.at) / 900) * twinkle(d.tw));
    }
    this.n = k;

    const [head, which, note] = lines(this.reading, state);
    const intro = rm ? 1 : 0.35 + 0.65 * ramp(t, 0, 600);
    const key = `${head}|${which}|${note}|${Math.round(intro * 40)}`;
    if (key !== this.textKey) {
      this.textKey = key;
      const ctx = this.ctx;
      ctx.clearRect(0, 0, this.W, this.H);
      const wide = this.wide;
      const x = wide ? COL.x : 540;
      const align: CanvasTextAlign = wide ? "left" : "center";
      const maxW = wide ? COL.w : 960;
      const title = wide ? T.fitLine(ctx, "while you were out", Math.round(84 * COL.k), 59, 300, COL.w) : { s: "while you were out", size: 84 };
      T.text(ctx, title.s, x, wide ? 420 : 330, { size: title.size, weight: 300, alpha: 0.5, tracking: 0.01, align });
      const fl = T.fitLine(ctx, head, 36, 26, 400, maxW);
      T.text(ctx, fl.s, x, wide ? 500 : 410, { size: fl.size, weight: 400, alpha: 0.75 * intro, color: C_DIM, align });
      if (which) {
        const wl = T.fitLine(ctx, which, 32, 22, 400, maxW);
        T.text(ctx, wl.s, x, wide ? 880 : 1640, { size: wl.size, weight: 400, alpha: 0.7 * intro, color: C_DIM, align });
      }
      T.text(ctx, note, x, wide ? 940 : 1702, { size: 28, weight: 400, alpha: 0.55 * intro, color: C_DIM, literal: note.includes(LOOK.brand.command), align });
      T.text(ctx, "you", CX, CY + 96, { size: 28, weight: 500, alpha: 0.72 * intro, color: C_WARM });
      this.renderer.uploadText(this.text);
    }
    this.renderer.draw(this.data, this.n, { exposure: LOOK.bloom.exposure, bloom: LOOK.bloom.strength });
  }
}
