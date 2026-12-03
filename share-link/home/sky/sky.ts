// Direction D's sky: a field of stars in true depth and the eight archetype marks as constellations,
// projected on the CPU each frame and drawn by the story's own renderer (story/src/gl.ts), so the
// point shader, glow profile, exposure, bloom and vignette are the locked story's. Constellations
// are drawn as the Star Loom draws them at rest: vertices with 4-point flares, the warm root star
// with its halo, and twin threads of beads braided along each line, stopping short of the stars.
//
// Every buffer is made at start or on a resize that changes the frame; a frame allocates nothing.

import { FLOATS_PER_POINT, Renderer, WEBGL_FAILED } from "../../../story/src/gl";
import { BG, COOL_A, COOL_B, ROLE, WARM_A, hex, mix, type RGB } from "../../../story/src/palette";

export interface SkyMark {
  name: string;
  root: number;
  /** [x, y, weight] on mark.ts's grid: x and y in [-10000, 10000], weight in [0, 10000]. */
  stars: [number, number, number][];
  edges: [number, number][];
}

const GRID = 10000;
const TAU = Math.PI * 2;

// The Star Loom's palette for a year with agent work (scenes/constellation.ts `palette`).
const STAR = hex("#fff6ea");
const ICE = hex("#e8f4ff");
const DIM = hex("#b0aca4");
const C_CORE = mix(STAR, ICE, 0.55);
const C_ARM = mix(ICE, COOL_B, 0.35);
const C_FIL = mix(COOL_A, COOL_B, 0.55);
const C_KNOT = mix(ICE, COOL_B, 0.2);
const C_GOLD = ROLE.you;
const C_HALO = ROLE.youHalo;

/** The story's resting light (scenes/plan.ts QUIET_LIGHT) and the one gentle lift this page allows. */
const QUIET = { exposure: 1.12, bloom: 0.92 };
const LIFT = { exposure: 1.34, bloom: 1.22 };

const FIELD = 22000;
/** Field depth, in focal lengths: stars live from NEAR to NEAR + DEPTH in front of the camera. */
const NEAR = 0.32;
const DEPTH = 9;
const Z_REF = 2.2;
/** Mark size in object units, before perspective: a mark spans ±MARK / 2. */
const MARK = 340;

/** A constellation's visit: it comes forward, holds while its name shows, and goes back. Seconds. */
const FIRST = 2.4;
const APPROACH = 6.2;
const HOLD = 7.6;
const RETREAT = 6.8;
const REST = 3.4;
const CYCLE = APPROACH + HOLD + RETREAT + REST;

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const sine = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * t));
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Where each constellation rests, as a share of the frame's half-width and half-height from its centre, and how deep. */
const PARK_WIDE: [number, number, number][] = [
  [0.8, -0.52, 2.2], [-0.8, -0.56, 2.1], [0.84, 0.4, 2.7], [-0.84, 0.36, 2.5],
  [0.46, 0.8, 3.0], [-0.46, 0.8, 2.6], [0.36, -0.82, 3.2], [-0.36, -0.84, 2.9],
];
const PARK_TALL: [number, number, number][] = [
  [0.52, -0.72, 2.5], [-0.5, -0.86, 2.6], [0.52, 0.64, 2.6], [-0.56, 0.6, 2.5],
  [0.6, -0.92, 3.4], [-0.62, -0.58, 3.6], [0.36, 0.86, 3.2], [-0.6, 0.86, 3.1],
];
/** Even entries come forward on the right (or the top), odd on the left (or the bottom); the first visit is the first mark. */
const SIDE = [1, -1, 1, -1, 1, -1, 1, -1];

interface Options {
  canvas: HTMLCanvasElement;
  label: HTMLElement;
  /** The words the sky keeps clear of. */
  text: HTMLElement;
  marks: SkyMark[];
  stats?: boolean;
}

export function startSky(o: Options) {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const rnd = rng(0x5eed);

  // ── the field: unit coordinates, so a resize only rescales them
  const fu = new Float32Array(FIELD), fv = new Float32Array(FIELD), fw = new Float32Array(FIELD);
  const fSize = new Float32Array(FIELD), fAlpha = new Float32Array(FIELD), fPhase = new Float32Array(FIELD);
  const fR = new Float32Array(FIELD), fG = new Float32Array(FIELD), fB = new Float32Array(FIELD);
  const NEUTRAL = mix(COOL_B, DIM, 0.5);
  for (let i = 0; i < FIELD; i++) {
    fu[i] = rnd() * 2 - 1;
    fv[i] = rnd() * 2 - 1;
    fw[i] = rnd();
    const mag = rnd();
    fSize[i] = 2.3 + 3.4 * Math.pow(mag, 2.4);
    fAlpha[i] = (0.2 + 1.35 * Math.pow(mag, 3.2)) * 0.9;
    fPhase[i] = rnd();
    const kind = rnd(), r2 = rnd();
    const c: RGB = kind < 0.46 ? mix(COOL_A, COOL_B, r2) : kind < 0.8 ? NEUTRAL : mix(STAR, WARM_A, 0.5 * r2);
    fR[i] = c[0]; fG[i] = c[1]; fB[i] = c[2];
  }

  // ── the constellations, every point placed once on its mark's plane
  const NM = o.marks.length;
  const px: number[] = [], py: number[] = [], ps: number[] = [], pa: number[] = [], pc: RGB[] = [], pk: number[] = [], pm: number[] = [], pw: number[] = [];
  const reach = new Float32Array(NM), below = new Float32Array(NM), above = new Float32Array(NM);
  const KIND_VERT = 0, KIND_ARM = 1, KIND_FIL = 2;
  o.marks.forEach((m, mi) => {
    const NV = m.stars.length;
    const vx = m.stars.map((s) => (s[0] / GRID) * MARK * 0.5);
    const vy = m.stars.map((s) => (s[1] / GRID) * MARK * 0.5);
    const wt = m.stars.map((s) => clamp(s[2] / GRID, 0, 1));
    const root = m.root >= 0 && m.root < NV ? m.root : 0;
    const vs = (v: number) => (11 + 6 * wt[v]) * (v === root ? 1.3 : 1);
    for (let v = 0; v < NV; v++) (below[mi] = Math.max(below[mi], vy[v] + vs(v))), (above[mi] = Math.max(above[mi], vs(v) - vy[v]));
    // The weave's order: how far along the lines from the root star each point is, 0 to 1.
    const edges = m.edges.filter(([a, b]) => a >= 0 && b >= 0 && a < NV && b < NV && a !== b);
    const len = edges.map(([a, b]) => Math.hypot(vx[b] - vx[a], vy[b] - vy[a]));
    const arrive = new Float64Array(NV).fill(Infinity);
    arrive[root] = 0;
    const done = new Uint8Array(NV);
    for (let it = 0; it < NV; it++) {
      let u = -1;
      for (let v = 0; v < NV; v++) if (!done[v] && arrive[v] < Infinity && (u < 0 || arrive[v] < arrive[u])) u = v;
      if (u < 0) break;
      done[u] = 1;
      edges.forEach(([a, b], e) => {
        const w = a === u ? b : b === u ? a : -1;
        if (w >= 0 && arrive[u] + len[e] < arrive[w]) arrive[w] = arrive[u] + len[e];
      });
    }
    let far = 1;
    for (let v = 0; v < NV; v++) if (arrive[v] < Infinity) far = Math.max(far, arrive[v]);
    for (let v = 0; v < NV; v++) if (!(arrive[v] < Infinity)) arrive[v] = far;
    for (let v = 0; v < NV; v++) reach[mi] = Math.max(reach[mi], Math.hypot(vx[v], vy[v]));
    const put = (x: number, y: number, s: number, a: number, c: RGB, k: number, w: number) => {
      px.push(x); py.push(y); ps.push(s); pa.push(a); pc.push(c); pk.push(k); pm.push(mi); pw.push(w);
    };
    // Threads: two rails braided round each line, crossing every half wave, pinched to it at both ends.
    const SP = 3.4, AMP = 1.8, WAVE = 22;
    edges.forEach(([a, b], e) => {
      const L = len[e];
      const ga = vs(a) * 0.42 + 3, gb = vs(b) * 0.42 + 3;
      const run = L - ga - gb;
      if (run <= 2) return;
      const tx = (vx[b] - vx[a]) / L, ty = (vy[b] - vy[a]) / L;
      const n = Math.max(1, Math.round(run / SP));
      const waves = Math.max(1, Math.round(run / WAVE));
      for (let rail = 0; rail < 2; rail++) {
        for (let q = 0; q <= n; q++) {
          const along = ga + (run * q) / n;
          const w = (along - ga) / run;
          const wave = Math.sin(Math.PI * w * waves * 2);
          const off = (rail ? 1 : -1) * AMP * wave * Math.min(1, w * 6, (1 - w) * 6);
          const knot = Math.abs(wave) < 0.08 && rail === 0;
          const grain = 0.72 + 0.56 * rnd();
          const order = (arrive[a] + (arrive[b] - arrive[a]) * (along / L)) / far;
          put(vx[a] + tx * along - ty * off, vy[a] + ty * along + tx * off, knot ? 3.8 : 2.9, knot ? 1.1 : 0.8 * grain, knot ? C_KNOT : C_FIL, KIND_FIL, order);
        }
      }
    });
    // Stars: the core, the root's warm halo, and each star's 4-point flare at rest.
    for (let v = 0; v < NV; v++) {
      const isRoot = v === root;
      const s = vs(v);
      const order = arrive[v] / far;
      put(vx[v], vy[v], s, isRoot ? 2.3 : 1.75, isRoot ? C_GOLD : C_CORE, KIND_VERT, order);
      if (isRoot) put(vx[v], vy[v], s * 2.8, 0.42, C_HALO, KIND_VERT, 0);
      for (let q = 0; q < 4; q++) {
        const th = (q * Math.PI) / 2;
        const NA = isRoot ? 11 : 8;
        for (let k = 0; k < NA; k++) {
          const f = (k + 1) / NA;
          const r = Math.max(s * 0.16, s * (isRoot ? 2.9 : 2.1) * 0.8 * Math.pow(f, 1.4));
          put(vx[v] + Math.cos(th) * r, vy[v] + Math.sin(th) * r, s * (0.27 - 0.15 * f), Math.pow(1 - f, 1.9) * 2.1, isRoot ? mix(C_GOLD, STAR, 0.35 * (1 - f)) : mix(C_ARM, C_CORE, 0.5 * (1 - f)), KIND_ARM, order);
        }
        const tq = th + Math.PI / 4;
        for (let k = 0; k < 2; k++) {
          const f = (k + 1) / 2;
          const r = Math.max(s * 0.18, s * 0.9 * 0.8 * f);
          put(vx[v] + Math.cos(tq) * r, vy[v] + Math.sin(tq) * r, s * (0.2 - 0.08 * f), Math.pow(1 - f, 1.2) * 1.1, C_ARM, KIND_ARM, order);
        }
      }
    }
  });
  const NP = px.length;
  const cx = Float32Array.from(px), cy = Float32Array.from(py), cs = Float32Array.from(ps), ca = Float32Array.from(pa);
  const cr = Float32Array.from(pc, (c) => c[0]), cg = Float32Array.from(pc, (c) => c[1]), cb = Float32Array.from(pc, (c) => c[2]);
  const ck = Uint8Array.from(pk), cm = Uint8Array.from(pm), cw = Float32Array.from(pw);

  // Per-mark state each frame: centre in camera space, plane axes, scale and gain.
  const mX = new Float32Array(NM), mY = new Float32Array(NM), mZ = new Float32Array(NM);
  const uX = new Float32Array(NM), uY = new Float32Array(NM), uZ = new Float32Array(NM);
  const wX = new Float32Array(NM), wY = new Float32Array(NM), wZ = new Float32Array(NM);
  const mGain = new Float32Array(NM), mFwd = new Float32Array(NM);
  const yaw0 = new Float32Array(NM), pitch0 = new Float32Array(NM), roll0 = new Float32Array(NM), spin = new Float32Array(NM);
  for (let m = 0; m < NM; m++) {
    yaw0[m] = (rnd() < 0.5 ? -1 : 1) * (0.35 + 0.3 * rnd());
    pitch0[m] = (rnd() < 0.5 ? -1 : 1) * (0.2 + 0.25 * rnd());
    roll0[m] = (rnd() - 0.5) * 0.9;
    spin[m] = rnd() * TAU;
  }

  const data = new Float32Array((FIELD + NP) * FLOATS_PER_POINT);
  const light = { exposure: QUIET.exposure, bloom: QUIET.bloom };

  // ── the frame: story units, the short side 1080 as on the story's own stage
  let W = 1, H = 1, k = 1, FW = 1, FH = 1, F = 1, XB = 1, YB = 1;
  let park: [number, number, number][] = PARK_WIDE;
  let tall = false;
  let renderer: Renderer | null = null;
  let failed = false;
  /** The words' ellipse in frame units, as the layout first gave it; scrolling moves it up. */
  let tX = 0, tY = 0, tRX = 1, tRY = 1;
  /** Where a visiting constellation comes to: right or top (side 1), left or bottom (side -1), and how deep. */
  let slotX = 0, slotYA = 0, slotYB = 0, slotZ = 1.3;

  function measure() {
    const r = o.canvas.getBoundingClientRect();
    W = Math.max(1, r.width);
    H = Math.max(1, r.height);
    tall = H > W * 1.15;
    k = Math.min(Math.max(W, H) / 1920, Math.min(W, H) / 1080);
    FW = Math.round(W / k);
    FH = Math.round(H / k);
    F = (0.5 * Math.hypot(FW, FH)) / Math.tan((37 * Math.PI) / 180);
    XB = ((FW * 0.5) / F) * (NEAR + DEPTH) * 1.2 * F;
    YB = ((FH * 0.5) / F) * (NEAR + DEPTH) * 1.2 * F;
    park = tall ? PARK_TALL : PARK_WIDE;
    const t = o.text.getBoundingClientRect();
    tX = (t.left + t.width / 2 + scrollX) / k - FW / 2;
    tY = (t.top + t.height / 2 + scrollY) / k - FH / 2;
    tRX = (t.width / 2) / k + 70;
    tRY = (t.height / 2) / k + 60;
    // A visitor stands clear of the words: beside them on a wide screen, above or below on a tall one.
    if (tall) {
      const top = (t.top + scrollY) / k, bottom = (t.bottom + scrollY) / k, foot = FH - 70;
      const room = Math.min(top - 60, foot - bottom - 60);
      slotX = 0;
      slotYA = (top - 60) * 0.5 - FH / 2;
      slotYB = (bottom + 60 + foot) * 0.5 - FH / 2;
      slotZ = clamp((reach0() * 1.1) / Math.max(110, room * 0.42), 1.05, 3);
    } else {
      const edge = (t.width / 2) / k + 40;
      const room = FW / 2 - edge;
      slotX = Math.min(edge + room * 0.5, hw0() - (reach0() * 1.1) / slotZ0(room) - 110);
      slotYA = slotYB = -FH * 0.04;
      slotZ = clamp((reach0() * 1.1) / Math.max(110, Math.min(room * 0.4, FH * 0.3)), 1.05, 3);
    }
  }
  const hw0 = () => FW / 2;
  const slotZ0 = (room: number) => clamp((reach0() * 1.1) / Math.max(110, Math.min(room * 0.4, FH * 0.3)), 1.05, 3);
  const reach0 = () => {
    let r = 0;
    for (let m = 0; m < NM; m++) r = Math.max(r, reach[m]);
    return r;
  };

  /** No WebGL here, or it kept failing: no more frames, and the words stand on the plain ground. */
  function giveUp() {
    failed = true;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    o.canvas.hidden = true;
    if (renderer) renderer.canvas.hidden = true;
    o.label.hidden = true;
  }

  function build() {
    const dpr = Math.min(2, devicePixelRatio || 1);
    const fresh = o.canvas.cloneNode(false) as HTMLCanvasElement;
    const old = renderer;
    if (old) old.canvas.replaceWith(fresh);
    else o.canvas.replaceWith(fresh);
    o.canvas = fresh;
    old?.dispose();
    try {
      renderer = new Renderer(fresh, FW, FH, FIELD + NP, BG, [Math.round(W * dpr), Math.round(H * dpr)]);
    } catch {
      renderer = null;
      giveUp();
    }
  }

  // ── motion state
  let skyT = 0, last = 0, raf = 0;
  let camZ = 0, scrollS = 0;
  let parX = 0, parY = 0, velX = 0, velY = 0, aimX = 0, aimY = 0;
  let still = reduce.matches;
  let shownMark = -1, labelOn = false, labelHalf = 0, lift = 0;
  let statsAt = 0;
  const stats = o.stats ? new Float32Array(4096) : null;

  // The name follows its constellation with a transform the page never re-parses: one Typed OM value, mutated in place.
  const tx = typeof CSS !== "undefined" && "px" in CSS ? CSS.px(0) : null;
  const ty = tx ? CSS.px(0) : null;
  const typed = tx && ty && "attributeStyleMap" in o.label && typeof CSSTransformValue !== "undefined" ? new CSSTransformValue([new CSSTranslate(tx, ty)]) : null;

  /** Which mark visits in cycle `c`, alternating sides, the first one first. */
  const visitor = (c: number) => {
    const half = Math.ceil(NM / 2);
    const side = c % 2;
    const j = Math.floor(c / 2) % half;
    const m = side + 2 * j;
    return m < NM ? m : 0;
  };

  function frame(now: number) {
    raf = 0;
    const t0 = stats ? performance.now() : 0;
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
    last = now;
    if (!still) skyT += dt;
    step(dt);
    if (stats) {
      stats[statsAt++ & 4095] = performance.now() - t0;
    }
    if (!still && !document.hidden && !failed) raf = requestAnimationFrame(frame);
  }

  function step(dt: number) {
    if (!renderer) return;
    const T = still ? 1000 : skyT;
    // Pointer parallax on a spring with weight: ω 2.3 rad/s, damping 0.9, integrated in small steps.
    if (!still) {
      const om = 2.3, ze = 0.9;
      for (let h = dt; h > 0; h -= 1 / 240) {
        const s = Math.min(h, 1 / 240);
        velX += (om * om * (aimX - parX) - 2 * ze * om * velX) * s;
        velY += (om * om * (aimY - parY) - 2 * ze * om * velY) * s;
        parX += velX * s;
        parY += velY * s;
      }
      const max = Math.max(1, document.documentElement.scrollHeight - innerHeight);
      const sp = clamp(scrollY / max, 0, 1);
      scrollS += (sp - scrollS) * (1 - Math.exp(-dt / 0.32));
      camZ += dt * 0.022;
    } else {
      parX = parY = velX = velY = 0;
      scrollS = 0;
    }
    const yaw = still ? 0 : 0.03 * Math.sin((TAU * T) / 97) + 0.014 * Math.sin((TAU * T) / 41 + 1);
    const pitch = still ? 0 : 0.03 * Math.sin((TAU * T) / 73 + 2);
    const cyaw = Math.cos(yaw), syaw = Math.sin(yaw), cpit = Math.cos(pitch), spit = Math.sin(pitch);
    const camX = parX * 0.04 * F, camY = parY * 0.03 * F;
    const zFly = (camZ + scrollS * 2.4) % DEPTH;
    const hw = FW / 2, hh = FH / 2;
    const intro = still ? 99 : T;
    // A still sky is drawn as for the top of the page, so scrolling never changes it.
    const scrollUp = still ? 0 : scrollY / k;

    // The visit: which mark, how far forward (0 parked, 1 at its slot), and the name's window.
    let visit = -1, fwd = 0, hold = 0;
    if (still) {
      visit = 0;
      fwd = 1;
      hold = 1;
    } else if (T >= FIRST) {
      const c = Math.floor((T - FIRST) / CYCLE);
      const u = T - FIRST - c * CYCLE;
      visit = visitor(c);
      if (u < APPROACH) fwd = sine(u / APPROACH);
      else if (u < APPROACH + HOLD) (fwd = 1), (hold = u > APPROACH + 0.3 && u < APPROACH + HOLD - 0.9 ? 1 : 0);
      else if (u < APPROACH + HOLD + RETREAT) fwd = 1 - sine((u - APPROACH - HOLD) / RETREAT);
      // The page's one bloom: the first visitor's name landing.
      if (c === 0) {
        const land = APPROACH + 0.4;
        lift = u < land ? smooth((u - (land - 1.4)) / 1.4) : 1 - smooth((u - land) / 2.6);
      } else lift = 0;
    }
    light.exposure = QUIET.exposure + (LIFT.exposure - QUIET.exposure) * lift;
    light.bloom = QUIET.bloom + (LIFT.bloom - QUIET.bloom) * lift;

    for (let m = 0; m < NM; m++) {
      const P = park[m % park.length];
      const f = m === visit ? fwd : 0;
      mFwd[m] = f;
      const side = SIDE[m % SIDE.length];
      const sx0 = P[0] * hw, sy0 = P[1] * hh;
      const sx1 = tall ? slotX : side * slotX, sy1 = side > 0 ? slotYA : slotYB;
      const sx = sx0 + (sx1 - sx0) * f, sy = sy0 + (sy1 - sy0) * f;
      const iz = 1 / P[2] + (1 / slotZ - 1 / P[2]) * f;
      let z = (1 / iz) * F;
      z *= 1 - 0.5 * scrollS;
      mX[m] = (sx * z) / F;
      mY[m] = (sy * z) / F;
      mZ[m] = z;
      const sway = still ? 0 : 0.12 * Math.sin((TAU * T) / 61 + spin[m]);
      const a = (yaw0[m] + sway) * (1 - f), b = pitch0[m] * (1 - f), r = roll0[m] * (1 - f);
      const ca2 = Math.cos(a), sa = Math.sin(a), cb2 = Math.cos(b), sb = Math.sin(b), cr2 = Math.cos(r), sr = Math.sin(r);
      // In-plane roll, then a turn about the vertical (yaw) and the horizontal (pitch).
      const ux = cr2, uy = sr, vx2 = -sr, vy2 = cr2;
      uX[m] = ux * ca2; uY[m] = uy * cb2 + ux * sa * sb; uZ[m] = -ux * sa * cb2 + uy * sb;
      wX[m] = vx2 * ca2; wY[m] = vy2 * cb2 + vx2 * sa * sb; wZ[m] = -vx2 * sa * cb2 + vy2 * sb;
      mGain[m] = 1 + 0.35 * f;
    }

    let n = 0;
    const tw = !still;
    const Tms = T * 1000;
    for (let i = 0; i < FIELD; i++) {
      let z = fw[i] * DEPTH - zFly;
      if (z < 0) z += DEPTH;
      z = (z + NEAR) * F;
      const x0 = fu[i] * XB - camX, y0 = fv[i] * YB - camY;
      const x1 = x0 * cyaw + z * syaw;
      const z1 = -x0 * syaw + z * cyaw;
      const y1 = y0 * cpit - z1 * spit;
      const z2 = y0 * spit + z1 * cpit;
      if (z2 < NEAR * F * 0.6) continue;
      const q = F / z2;
      const X = hw + x1 * q, Y = hh + y1 * q;
      if (X < -12 || X > FW + 12 || Y < -12 || Y > FH + 12) continue;
      const d = (Z_REF * F) / z2;
      const zr = z / F;
      const edge = smooth((NEAR + DEPTH - zr) / (DEPTH * 0.18)) * smooth((zr - NEAR) / 0.45);
      const ig = smooth((intro - 0.15 - 1.1 * fPhase[i]) / 0.9);
      let a = fAlpha[i] * clamp(3.2 * Math.pow(d, 0.8), 0.6, 3.6) * edge * ig * safe(X, Y + scrollUp, 0.5);
      if (tw) a *= 0.84 + 0.16 * Math.sin(Tms * 0.0027 + fPhase[i] * 50);
      if (a < 0.003) continue;
      const j = n++ * FLOATS_PER_POINT;
      data[j] = X;
      data[j + 1] = Y;
      data[j + 2] = fSize[i] * clamp(1.12 * Math.pow(d, 0.35), 0.75, 1.6);
      data[j + 3] = fR[i] * a;
      data[j + 4] = fG[i] * a;
      data[j + 5] = fB[i] * a;
    }

    let labelX = 0, labelY = 0;
    for (let i = 0; i < NP; i++) {
      const m = cm[i];
      const ox = cx[i], oy = cy[i];
      const x0 = mX[m] + ox * uX[m] + oy * wX[m] - camX;
      const y0 = mY[m] + ox * uY[m] + oy * wY[m] - camY;
      const z = mZ[m] + ox * uZ[m] + oy * wZ[m];
      const x1 = x0 * cyaw + z * syaw;
      const z1 = -x0 * syaw + z * cyaw;
      const y1 = y0 * cpit - z1 * spit;
      const z2 = y0 * spit + z1 * cpit;
      if (z2 < F * 0.35) continue;
      const q = F / z2;
      const X = hw + x1 * q, Y = hh + y1 * q;
      if (X < -40 || X > FW + 40 || Y < -40 || Y > FH + 40) continue;
      const f = mFwd[m];
      // The threads weave out from the root star as a visitor comes forward, and back in as it leaves.
      const ord = cw[i];
      const igA = smooth((intro - 0.9 - 1.2 * ord) / 0.8);
      const weave = ck[i] === KIND_FIL ? 0.62 + 0.38 * smooth((f * 1.4 - ord) / 0.4) : 1;
      const near = smooth((z2 / F - 0.45) / 0.35);
      let a = ca[i] * mGain[m] * weave * igA * near * clamp(Math.sqrt(q), 0.45, 1.1) * safe(X, Y + scrollUp, 0.3);
      if (a < 0.003) continue;
      const j = n++ * FLOATS_PER_POINT;
      data[j] = X;
      data[j + 1] = Y;
      data[j + 2] = cs[i] * clamp(Math.pow(q, 0.75), 0.3, 1.6);
      data[j + 3] = cr[i] * a;
      data[j + 4] = cg[i] * a;
      data[j + 5] = cb[i] * a;
    }
    renderer.draw(data, n, light);

    // The visitor's name, under it, once it has come all the way forward.
    const want = hold > 0 && visit >= 0 && scrollS < 0.12;
    if (visit >= 0) {
      const m = visit;
      const x0 = mX[m] - camX, y0 = mY[m] - camY, z = mZ[m];
      const x1 = x0 * cyaw + z * syaw, z1 = -x0 * syaw + z * cyaw;
      const y1 = y0 * cpit - z1 * spit, z2 = y0 * spit + z1 * cpit;
      const q = F / z2;
      labelX = (hw + x1 * q) * k;
      // Under the visitor, except on a tall screen's lower slot, where the name sits above it, clear of the footer.
      const up = tall && SIDE[m % SIDE.length] < 0;
      labelY = (hh + (up ? (y1 - above[m]) * q - 58 : (y1 + below[m]) * q + 34)) * k;
    }
    if (want && shownMark !== visit) {
      o.label.textContent = o.marks[visit].name;
      labelHalf = o.label.offsetWidth / 2;
      shownMark = visit;
    }
    if (want !== labelOn) {
      labelOn = want;
      o.label.classList.toggle("on", want);
    }
    if (shownMark >= 0) {
      // Whole device pixels, so the name's glyphs are never resampled between pixels as it drifts.
      const px = devicePixelRatio || 1;
      labelX = Math.round((labelX - labelHalf) * px) / px;
      labelY = Math.round(labelY * px) / px;
      if (typed && tx && ty) {
        tx.value = labelX;
        ty.value = labelY;
        (o.label as HTMLElement & { attributeStyleMap: StylePropertyMap }).attributeStyleMap.set("transform", typed);
      } else o.label.style.transform = `translate(${labelX}px,${labelY}px)`;
    }
  }

  /** Stars dim where the words sit, so the headline and the command always read on clear sky. */
  function safe(X: number, Y: number, floor: number) {
    const dx = (X - FW / 2 - tX) / tRX, dy = (Y - FH / 2 - tY) / tRY;
    const r = Math.sqrt(dx * dx + dy * dy);
    return floor + (1 - floor) * smooth((r - 0.85) / 0.55);
  }

  /** Asks for the next frame of motion; a still sky is drawn only by step(0) on a change of layout. */
  const kick = () => {
    if (!raf && !still && !failed && !document.hidden) raf = requestAnimationFrame(frame);
  };

  // The renderer swaps its canvas when a context is lost, so its give-up event is heard on the sky, which stays.
  const sky = o.canvas.parentElement!;
  sky.addEventListener(WEBGL_FAILED, giveUp);
  measure();
  build();
  if (failed) return null;

  const remeasure = () => {
    if (failed) return;
    measure();
    if (still) step(0);
  };
  document.fonts?.ready.then(remeasure);
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(remeasure).observe(o.text);

  let resizeTimer = 0;
  addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      if (failed) return;
      const before = `${FW}x${FH}`;
      measure();
      if (`${FW}x${FH}` !== before) build();
      else renderer?.resize(Math.round(W * Math.min(2, devicePixelRatio || 1)), Math.round(H * Math.min(2, devicePixelRatio || 1)));
      last = 0;
      if (still) step(0);
      kick();
    }, 160);
  });
  addEventListener(
    "pointermove",
    (e) => {
      if (e.pointerType === "touch") return;
      aimX = clamp((e.clientX / W) * 2 - 1, -1, 1);
      aimY = clamp((e.clientY / H) * 2 - 1, -1, 1);
    },
    { passive: true },
  );
  document.documentElement.addEventListener("pointerleave", () => {
    aimX = aimY = 0;
  });
  addEventListener("blur", () => {
    aimX = aimY = 0;
  });
  addEventListener("scroll", kick, { passive: true });
  document.addEventListener("visibilitychange", () => {
    last = 0;
    kick();
  });
  reduce.addEventListener("change", () => {
    still = reduce.matches;
    last = 0;
    if (still) step(0);
    kick();
  });
  if (still) step(0);
  else kick();

  return {
    /** Frame work in ms, newest last, when started with `stats`. */
    stats: () => (stats ? Array.from(stats.subarray(0, Math.min(statsAt, 4096))) : []),
  };
}
