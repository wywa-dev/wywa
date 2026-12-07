import { COL, FIG, FRAMES, SOURCE_NAMES, makeBuf, markFromLine, sparseBoost, type Beat, type Buf, type Context, type Light, type Shape } from "../beats";
import * as F from "../format";
import { archetypeOf, knownArchetype } from "../archetypes";
import { COOL, DUST } from "../data";
import { placeFigure } from "../fleet";
import { C_DIM, C_INK, COOL_A, COOL_B, LOOK, ROLE, WARM_A, WARM_B, hex, mix, type RGB } from "../palette";
import * as T from "../type";
import * as Col from "../column";
import { allocate, clamp, clamp01, easeInOutCubic, easeOutCubic, hashString, lerp, ramp, smooth } from "../util";
import { held, paceOf, withNote, type Pace } from "../pace";
import { QUIET_LIGHT, blendLight, copyPoints, lightAtEnd, type PlannedBeat, type Prior } from "./plan";

const TAU = Math.PI * 2;

/**
 * 8. Your constellation, the Star Loom (locked 2 December): the scene before pours into a tilted astrolabe plate inside two
 * counter-rotating meridian rings. The person's warm star lights first, and twin threads of light weave out from it hop by
 * hop along the mark, lifting each star off the plate with a glint as the thread arrives (join). The plate rises to face
 * you, the rings level into a faint double halo and the mark locks front-on; on the name a sweep runs once round the dial
 * and the scene's one bloom lands (name). At rest every star of the mark stands on its canonical place (mark.ts), so the
 * card and the share cards show the same figure.
 */
export const JOIN_MS = 4000;
export const NAME_MS = 5600;
const TEXT_FADE = 300;
/** The name's one line of evidence arrives with its tagline, within the beat's first two seconds. */
const SUPPORT_AT = 1250;

/**
 * How long the join and the name play (`pace.ts`): the join holds its title and where the mark was drawn from, from the
 * moment the provenance has landed; the name holds the name, its tagline and its one line of evidence.
 */
export function constellationPace(f: Facts): { join: Pace; name: Pace } {
  return {
    join: paceOf(JOIN_MS, 1620, ["Your constellation.", f.provenance], 0),
    name: withNote(paceOf(NAME_MS, SUPPORT_AT + 520, [f.name, f.tagline, f.support], TEXT_FADE)),
  };
}
const TRAVEL_MS = 820;
const RM_AT = 650;
const RM_PEAK = 900;
const PEAK_AT = 600;
/** The plate rises front-on from here, while the threads weave out from the person's star. */
const RISE0 = 2550;
const RISE_MS = 1250;
const WEAVE0 = 1150;
const SWEEP0 = 220;
const SWEEP_MS = 1050;
/** The light starts climbing toward the poise this long before the plate locks. */
const LOCK_AT = 3300;
/** How far apart the two threads cross along a line. */
const WAVE = 30;

const POISED: Light = { exposure: 1.28, bloom: 1.06 };
const PEAK: Light = { exposure: 1.9, bloom: 1.62 };
const SETTLED: Light = { exposure: 1.16, bloom: 0.96 };

const STAR = hex("#fff6ea");
const ICE = hex("#e8f4ff");
const GOLD = ROLE.you;
const HALO_C = ROLE.youHalo;
const DIM_RGB = hex(LOOK.color.dim);

/** What each star plays in this scene; the card reads them from the probe to keep every star where it stands. */
export const CONSTELLATION_ROLE = { NONE: 0, SKY_KEEP: 1, SKY_NEW: 2, VERT: 3, HALO: 4, ARM: 5, FIL: 6, BULLET: 7, MERID: 8, PLATE: 9 } as const;
const { NONE, SKY_KEEP, SKY_NEW, VERT, HALO, ARM, FIL, BULLET, MERID, PLATE } = CONSTELLATION_ROLE;

type Data = Context["d"];

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0);

export interface Facts {
  name: string;
  tagline: string;
  evidence: { label: string; value: string }[];
  support: string | null;
  provenance: string;
  worked: boolean;
}

const INT_VAL = /^\d{1,3}(,\d{3})*$|^\d+$/;
const PCT_VAL = /^\d{1,3}%$/;
const DUR_VAL = /^(none|under a minute|\d+ min|\d+ h( \d+ min)?)$/;
const FAMILIES = new Set(["claude", "codex", "gemini", "gpt", "o1", "o3", "o4", "llama", "mistral", "qwen", "deepseek", "grok", "other"]);
const SOURCES = new Set(Object.values(SOURCE_NAMES));

function listOf(value: string, allowed: Set<string>): boolean {
  const parts = value
    .split(/,\s*|\s+and\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 && parts.every((p) => allowed.has(p));
}

const EVIDENCE_CHECK: Record<string, (value: string) => boolean> = {
  "Most at once": (v) => INT_VAL.test(v),
  "At once on a typical day": (v) => INT_VAL.test(v),
  "Alone time overnight": (v) => PCT_VAL.test(v),
  "Overnight hours alone": (v) => DUR_VAL.test(v),
  "Longest run": (v) => DUR_VAL.test(v),
  "Prompts stopped mid-turn": (v) => PCT_VAL.test(v),
  Interruptions: (v) => INT_VAL.test(v),
  "Whole sessions agents started": (v) => PCT_VAL.test(v),
  "Deepest chain": (v) => INT_VAL.test(v),
  "Typical run": (v) => DUR_VAL.test(v),
  "Runs a day": (v) => INT_VAL.test(v),
  "Model families": (v) => listOf(v, FAMILIES),
  "Sources in steady use": (v) => INT_VAL.test(v) || listOf(v, SOURCES),
  Prompts: (v) => INT_VAL.test(v),
  "Active days": (v) => INT_VAL.test(v),
  "Agent records": (v) => v === "gone",
};

/**
 * Only structured engine measurements are ever drawn on the constellation scene: unknown archetypes and arbitrary free
 * text in `archetype.evidence` are dropped regardless of whether personal text is hidden.
 */
function safeEvidence(id: unknown, raw: unknown): { label: string; value: string }[] {
  if (!knownArchetype(id) || !Array.isArray(raw)) return [];
  const out: { label: string; value: string }[] = [];
  for (const e of raw) {
    if (!e || typeof e.label !== "string" || typeof e.value !== "string") continue;
    if (!Object.hasOwn(EVIDENCE_CHECK, e.label)) continue;
    const value = e.value.trim();
    if (!EVIDENCE_CHECK[e.label](value)) continue;
    out.push({ label: e.label, value });
    if (out.length === 3) break;
  }
  return out;
}

export function readFacts(c: Context): Facts {
  const { d, fleet, fig } = c;
  const R = d.recap;
  const peakAt = R.fleet?.peakParallel?.at;
  const dayDate = F.validDate(peakAt) ? peakAt : R.fleet?.peakDay?.date;
  const date = F.validDate(dayDate) ? F.longDate(dayDate) : null;
  const provenance = fig.from === "fleet" ? markFromLine(date, fleet.moons > 0) : fig.from === "days" ? "Drawn from your busiest days." : "Drawn from the hours you worked.";
  const arch = archetypeOf(R.archetype?.id);
  const evidence = safeEvidence(R.archetype?.id, R.archetype?.evidence);
  /** One evidence row stays on the frame as the support; the rest are said in Read as text. */
  const support = evidence[0] ? `${evidence[0].label}: ${evidence[0].value}.` : null;
  return { name: arch.name, tagline: arch.tagline, evidence, support, provenance, worked: num(R.agentWork?.minutes) > 0 };
}

// ───────────────────────── the mark

export interface Geo {
  cx: number;
  cy: number;
  size: number;
  /** Each star's canonical place on the stage, as `placeFigure` gives it for the mark. */
  vx: [number, number][];
  rx: Float64Array;
  ry: Float64Array;
  NV: number;
  root: number;
  weight: number[];
  edges: [number, number][];
  elen: number[];
  total: number;
  ringR: number;
  /** Length of the shortest path from the person's star along the lines, per star. */
  arrive: Float64Array;
  level: Int32Array;
  maxLevel: number;
}

function markGeo(c: Context, shape: Shape): Geo {
  const { fig } = c;
  const MARK = shape === "wide" ? { cx: FIG.cx, cy: 540, size: 660 } : { cx: 540, cy: 900, size: 660 };
  const P = placeFigure(fig, MARK.cx, MARK.cy, MARK.size, 0, 0);
  const NV = P.vx.length;
  const rx = new Float64Array(NV), ry = new Float64Array(NV);
  let far = 0;
  P.vx.forEach(([x, y], v) => {
    rx[v] = x - MARK.cx;
    ry[v] = y - MARK.cy;
    far = Math.max(far, Math.hypot(rx[v], ry[v]));
  });
  const edges = fig.edges.filter(([a, b]) => a >= 0 && b >= 0 && a < NV && b < NV && a !== b);
  const elen = edges.map(([a, b]) => Math.hypot(rx[b] - rx[a], ry[b] - ry[a]));
  const root = fig.root >= 0 && fig.root < NV ? fig.root : 0;
  const arrive = new Float64Array(NV).fill(Infinity);
  const level = new Int32Array(NV).fill(-1);
  arrive[root] = 0;
  const done = new Uint8Array(NV);
  for (let it = 0; it < NV; it++) {
    let u = -1;
    for (let v = 0; v < NV; v++) if (!done[v] && arrive[v] < Infinity && (u < 0 || arrive[v] < arrive[u])) u = v;
    if (u < 0) break;
    done[u] = 1;
    edges.forEach(([a, b], e) => {
      const o = a === u ? b : b === u ? a : -1;
      if (o >= 0 && arrive[u] + elen[e] < arrive[o]) arrive[o] = arrive[u] + elen[e];
    });
  }
  level[root] = 0;
  const queue = [root];
  while (queue.length) {
    const u = queue.shift()!;
    edges.forEach(([a, b]) => {
      const o = a === u ? b : b === u ? a : -1;
      if (o >= 0 && level[o] < 0) {
        level[o] = level[u] + 1;
        queue.push(o);
      }
    });
  }
  // A star off every line still gets a place in the order: after the last one reached.
  let maxA = 0, maxL = 0;
  for (let v = 0; v < NV; v++) {
    if (arrive[v] < Infinity) maxA = Math.max(maxA, arrive[v]);
    if (level[v] >= 0) maxL = Math.max(maxL, level[v]);
  }
  for (let v = 0; v < NV; v++) {
    if (!(arrive[v] < Infinity)) arrive[v] = maxA + Math.hypot(rx[v] - rx[root], ry[v] - ry[root]) * 0.3;
    if (level[v] < 0) level[v] = maxL + 1;
  }
  let maxLevel = 0;
  for (let v = 0; v < NV; v++) maxLevel = Math.max(maxLevel, level[v]);
  return {
    cx: MARK.cx, cy: MARK.cy, size: MARK.size, vx: P.vx, rx, ry, NV, root,
    weight: fig.verts.map((_, v) => clamp01(fig.weight[v] ?? 1)),
    edges, elen, total: elen.reduce((a, b) => a + b, 0), ringR: Math.max(300, far + 40),
    arrive, level, maxLevel,
  };
}

// ───────────────────────── who plays which star

/**
 * The mark's own stars: each vertex its session's star where it has one, a warm halo on the person's star, and the stars
 * the lines take first, sessions' stars before the rest.
 */
function markCast(c: Context) {
  const { d, fleet: FL, fig } = c;
  const n = d.n;
  const nData = d.nWarm + d.nCool;
  const S = FL.sessions;
  const sessOf = new Int32Array(n).fill(-1);
  if (S.length) {
    const pool: number[] = [];
    for (let i = 0; i < n; i++) if (d.kind[i] === COOL) pool.push(i);
    for (let i = nData; i < n && pool.length < S.length * 8; i++) pool.push(i);
    const counts = allocate(S.map((x) => Math.max(1, x.e - x.s)), Math.min(pool.length, 6000, S.length * 150));
    let q = 0;
    counts.forEach((cnt, j) => {
      const c2 = Math.max(1, cnt);
      for (let k = 0; k < c2 && q < pool.length; k++, q++) sessOf[pool[q]] = j;
    });
  }
  const EDGE_N = Math.min(2600, Math.max(300, Math.floor(nData * 0.5)));
  const used = new Uint8Array(n);
  const vertStar = new Int32Array(fig.verts.length).fill(-1);
  fig.body.forEach((b, vtx) => {
    let pick = -1;
    if (b >= 0) for (let i = 0; i < n && pick < 0; i++) if (sessOf[i] === b && !used[i]) pick = i;
    if (pick < 0) for (let i = 0; i < n && pick < 0; i++) if (!used[i] && d.kind[i] !== DUST) pick = i;
    if (pick < 0) for (let i = 0; i < n && pick < 0; i++) if (!used[i]) pick = i;
    if (pick >= 0) {
      vertStar[vtx] = pick;
      used[pick] = 1;
    }
  });
  let youHalo = -1;
  for (let i = 0; i < n && youHalo < 0; i++) if (!used[i] && d.kind[i] !== DUST) (youHalo = i), (used[i] = 1);
  const rank = (i: number) => (sessOf[i] >= 0 ? 0 : d.kind[i] === COOL ? 1 : d.kind[i] === 0 ? 2 : 3);
  const order = Array.from({ length: n }, (_, i) => i).filter((i) => !used[i]).sort((a, b) => rank(a) - rank(b) || d.r2[a] - d.r2[b]);
  const edgeStar = order.slice(0, Math.min(EDGE_N, order.length));
  return { vertStar, youHalo, edgeStar };
}

/** Lines stop short of their stars, as on a star chart, so each star stands clear of its lines. */
const gapOf = (vSize: number) => vSize * 0.42 + 5;
const vSizeOf = (geo: Geo, v: number) => (20 + 10 * geo.weight[v]) * (v === geo.root ? 1.3 : 1);

interface Beads {
  M: number;
  e: Int32Array;
  u: Float64Array;
  x: Float64Array;
  y: Float64Array;
  /** Where the two threads cross, drawn a little brighter. */
  knot: Uint8Array;
  star: Int32Array;
  ang: Float64Array;
  grain: Float32Array;
}

/** Beads along every line, in fig.edges order: two threads braided round the line, crossing every half wave, pinched to it at both ends. */
function beadsOf(geo: Geo, sp: number): { e: number; u: number; x: number; y: number; knot: number; cum: number }[] {
  const out: { e: number; u: number; x: number; y: number; knot: number; cum: number }[] = [];
  let before = 0;
  geo.edges.forEach(([a, b], e) => {
    const len = geo.elen[e];
    const ga = gapOf(vSizeOf(geo, a)), gb = gapOf(vSizeOf(geo, b));
    const run = len - ga - gb;
    if (run > 2) {
      const tx = (geo.rx[b] - geo.rx[a]) / len, ty = (geo.ry[b] - geo.ry[a]) / len;
      const m = Math.max(1, Math.round(run / sp));
      const waves = Math.max(1, Math.round(run / WAVE));
      for (let rail = 0; rail < 2; rail++) {
        for (let q = 0; q <= m; q++) {
          const along = ga + (run * q) / m;
          const w = (along - ga) / run;
          const wave = Math.sin(Math.PI * w * waves * 2);
          const off = (rail ? 1 : -1) * 2.6 * wave * Math.min(1, w * 6, (1 - w) * 6);
          const knot = Math.abs(wave) < 0.08 && rail === 0 ? 1 : 0;
          out.push({ e, u: along / len, x: geo.rx[a] + tx * along - ty * off, y: geo.ry[a] + ty * along + tx * off, knot, cum: (before + along) / Math.max(1, geo.total) });
        }
      }
    }
    before += len;
  });
  return out;
}

interface Arms {
  K: number;
  v: Int32Array;
  dx: Float64Array;
  dy: Float64Array;
  f: Float64Array;
  short: Uint8Array;
  star: Int32Array;
}

interface RingBeads {
  K: number;
  th: Float64Array;
  r: Float64Array;
  act: Float64Array;
  tick: Uint8Array;
  /** 0 the plate, 1 and 2 the meridian rings. */
  set: Uint8Array;
  star: Int32Array;
}

interface Cast {
  role: Uint8Array;
  idx: Int32Array;
  vertStar: Int32Array;
  halo: number;
  beads: Beads;
  arms: Arms;
  ring: RingBeads;
  bullets: Int32Array;
  /** Sky stars: where each rests, its depth from 0 (near) to 1 (far), and how bright it stands. */
  skyX: Float32Array;
  skyY: Float32Array;
  skyZ: Float32Array;
  skyA: Float32Array;
  skyS: Float32Array;
  skyC: RGB[];
}

function castStars(c: Context, geo: Geo, seen: Buf, facts: Facts, shape: Shape, bulletCount: number): Cast {
  const { d } = c;
  const n = d.n;
  const [FW, FH] = FRAMES[shape];
  const main = markCast(c);
  const role = new Uint8Array(n);
  const idx = new Int32Array(n).fill(-1);
  const taken = new Uint8Array(n);
  main.vertStar.forEach((i, v) => {
    if (i < 0) return;
    role[i] = VERT;
    idx[i] = v;
    taken[i] = 1;
  });
  const halo = main.youHalo;
  if (halo >= 0) {
    role[halo] = HALO;
    taken[halo] = 1;
  }
  // Every other star by how it stands in the last frame of the scene before: the faint sky, the figure, the dark.
  const faint: number[] = [], bright: number[] = [], dark: number[] = [];
  const isEdge = new Uint8Array(n);
  for (const i of main.edgeStar) isEdge[i] = 1;
  for (let i = 0; i < n; i++) {
    if (taken[i] || isEdge[i]) continue;
    const a = seen.a[i];
    if (a <= 0.004) dark.push(i);
    else if (a < 0.6 && seen.s[i] < 5.5) faint.push(i);
    else bright.push(i);
  }
  const lists = { dark, bright, faint };
  const cursor = { dark: 0, bright: 0, faint: 0 };
  const grab = (order: ("dark" | "bright" | "faint")[]) => {
    for (const key of order) {
      const list = lists[key];
      while (cursor[key] < list.length) {
        const i = list[cursor[key]++];
        if (!taken[i]) {
          taken[i] = 1;
          return i;
        }
      }
    }
    return -1;
  };
  const late: ("dark" | "bright" | "faint")[] = ["dark", "bright", "faint"];
  const early: ("dark" | "bright" | "faint")[] = ["bright", "dark", "faint"];

  // Each star's flare: four long arms and four short diagonals.
  const armV: number[] = [], armDx: number[] = [], armDy: number[] = [], armF: number[] = [], armS: number[] = [];
  for (let v = 0; v < geo.NV; v++) {
    const NA = (v === geo.root ? 18 : 14) - (n < 4000 ? 4 : 0);
    for (let q = 0; q < 4; q++) {
      const th = (q * Math.PI) / 2;
      for (let k = 0; k < NA; k++) {
        armV.push(v); armDx.push(Math.cos(th)); armDy.push(Math.sin(th)); armF.push((k + 1) / NA); armS.push(0);
      }
      const tq = th + Math.PI / 4;
      for (let k = 0; k < 3; k++) {
        armV.push(v); armDx.push(Math.cos(tq)); armDy.push(Math.sin(tq)); armF.push((k + 1) / 3); armS.push(1);
      }
    }
  }
  const armStar = armV.map(() => grab(late));
  const arms: Arms = {
    K: armV.length, v: Int32Array.from(armV), dx: Float64Array.from(armDx), dy: Float64Array.from(armDy),
    f: Float64Array.from(armF), short: Uint8Array.from(armS), star: Int32Array.from(armStar),
  };

  const bullets = new Int32Array(bulletCount * 5).map(() => grab(late));

  // The plate's rim and the two meridian rings, with compass ticks.
  const left = () => n - taken.reduce((a, b) => a + b, 0) - main.edgeStar.length;
  const ringBudget = Math.max(120, Math.floor(left() * 0.24));
  const ringList: { th: number; r: number; act: number; tick: number; set: number }[] = [];
  const per = Math.max(72, Math.min(Math.round((TAU * geo.ringR) / 5.5), Math.floor(ringBudget / 3.2)));
  for (let set = 0; set < 3; set++) {
    const r = set === 0 ? geo.ringR : geo.ringR * (set === 1 ? 1.07 : 1.14);
    const m = set === 0 ? per : Math.round(per * 0.92);
    for (let j = 0; j < m; j++) {
      const f = j / m;
      const on = (parts: number) => Array.from({ length: parts }, (_, q) => Math.round((q * m) / parts) % m).includes(j);
      const tick = set === 0 ? (on(4) ? 2 : on(12) ? 1 : 0) : on(24) ? 1 : 0;
      ringList.push({ th: -Math.PI / 2 + f * TAU, r, act: 0, tick, set });
    }
  }
  // A compass glint at each cardinal point of the plate: four short arms in the plate's own plane.
  for (let q = 0; q < 4; q++) {
    const th = -Math.PI / 2 + (q * Math.PI) / 2;
    for (let arm = 0; arm < 4; arm++) {
      for (let k = 1; k <= 4; k++) {
        const dd = 3.6 * k * (arm < 2 ? 1.5 : 1);
        const radial = arm < 2;
        const sg = arm % 2 ? 1 : -1;
        ringList.push({ th: radial ? th : th + (sg * dd) / geo.ringR, r: radial ? geo.ringR + sg * dd : geo.ringR, act: 1 - k / 5, tick: 3, set: 0 });
      }
    }
  }
  const ring: RingBeads = {
    K: ringList.length,
    th: Float64Array.from(ringList.map((b) => b.th)), r: Float64Array.from(ringList.map((b) => b.r)),
    act: Float64Array.from(ringList.map((b) => b.act)), tick: Uint8Array.from(ringList.map((b) => b.tick)),
    set: Uint8Array.from(ringList.map((b) => b.set)), star: Int32Array.from(ringList.map(() => grab(early))),
  };

  // The lines' beads: the mark's line stars in their order along the lines first, then any star still free.
  const free = left() + main.edgeStar.length;
  const reserve = Math.min(free * 0.45, 1600);
  const budget = Math.max(200, Math.min(4200, Math.floor(free - reserve)));
  const sp0 = clamp((geo.total * 2) / budget, 1.7, 9);
  let list = beadsOf(geo, sp0);
  for (let k = 0; k < 10 && list.length > budget; k++) list = beadsOf(geo, sp0 * (1 + 0.12 * (k + 1)));
  const sorted = list.map((_, j) => j).sort((a, b) => list[a].cum - list[b].cum || a - b);
  const M = list.length;
  const bStar = new Int32Array(M).fill(-1);
  const E = main.edgeStar.length;
  const fromMark = new Uint8Array(E);
  if (M <= E) {
    sorted.forEach((j, r) => {
      const k = Math.min(E - 1, Math.floor(((r + 0.5) * E) / M));
      bStar[j] = main.edgeStar[k];
      fromMark[k] = 1;
    });
  } else {
    for (let k = 0; k < E; k++) {
      const r = Math.min(M - 1, Math.floor(((k + 0.5) * M) / E));
      bStar[sorted[r]] = main.edgeStar[k];
      fromMark[k] = 1;
    }
  }
  for (let k = 0; k < E; k++) {
    if (fromMark[k]) taken[main.edgeStar[k]] = 1;
    else lists.dark.push(main.edgeStar[k]);
  }
  for (let j = 0; j < M; j++) if (bStar[j] < 0) bStar[j] = grab(late);
  const beads: Beads = {
    M,
    e: Int32Array.from(list.map((b) => b.e)), u: Float64Array.from(list.map((b) => b.u)),
    x: Float64Array.from(list.map((b) => b.x)), y: Float64Array.from(list.map((b) => b.y)),
    knot: Uint8Array.from(list.map((b) => b.knot)), star: bStar,
    ang: Float64Array.from(list.map((b) => Math.atan2(b.y, b.x))),
    grain: Float32Array.from(list.map((_, j) => (bStar[j] >= 0 ? 0.72 + 0.56 * d.r3[bStar[j]] : 1))),
  };

  const cast = (stars: ArrayLike<number>, r: (k: number) => number) => {
    for (let k = 0; k < stars.length; k++) {
      const i = stars[k];
      if (i < 0) continue;
      role[i] = r(k);
      idx[i] = k;
    }
  };
  cast(arms.star, () => ARM);
  cast(bullets, () => BULLET);
  cast(ring.star, (k) => (ring.set[k] === 0 ? PLATE : MERID));
  cast(beads.star, () => FIL);

  // The sky: the story's faint sky stays where it is; the figure's stars scatter into it, some still lit.
  const skyX = new Float32Array(n), skyY = new Float32Array(n), skyZ = new Float32Array(n), skyA = new Float32Array(n), skyS = new Float32Array(n);
  const skyC: RGB[] = new Array(n);
  const neutral = mix(WARM_A, DIM_RGB, 0.55);
  const boost = sparseBoost(d.nWarm + d.nCool);
  const lit = Math.min(700, Math.floor(n * 0.07));
  let shown = 0;
  for (const i of [...lists.bright, ...lists.faint, ...lists.dark]) {
    if (taken[i]) continue;
    taken[i] = 1;
    const r0 = d.r0[i], r1 = d.r1[i], r2 = d.r2[i], r3 = d.r3[i];
    // Only the faint sky still on its rows stays put; a faint star of the figure scatters with the rest.
    const keep = seen.a[i] > 0.004 && seen.a[i] < 0.6 && seen.s[i] < 5.5 && Math.abs(seen.y[i] - d.r1[i] * FH) < 0.5 && !d.red[i];
    if (keep) {
      role[i] = SKY_KEEP;
      skyX[i] = seen.x[i];
      skyY[i] = seen.y[i];
      skyZ[i] = 0.35 + 0.65 * fract(r2 * 7.7 + r3 * 3.3);
      skyA[i] = seen.a[i];
      skyS[i] = seen.s[i];
      const col: RGB = [seen.r[i], seen.g[i], seen.b[i]];
      skyC[i] = facts.worked ? col : col[2] > col[0] ? neutral : col;
    } else {
      role[i] = SKY_NEW;
      skyX[i] = -120 + (FW + 240) * fract(r0 * 13.37 + r3 * 1.7);
      skyY[i] = -120 + (FH + 240) * fract(r1 * 9.73 + r2 * 2.9);
      skyZ[i] = Math.pow(fract(r2 * 5.1 + r0 * 3.7), 0.7);
      const on = shown < lit && (seen.a[i] > 0.004 || fract(r3 * 17.3) < 0.35);
      if (on) shown++;
      const mag = fract(r1 * 31.1 + r0 * 7.9);
      // Drawn at their own size: the sparse boost would swell a light year's field into discs.
      skyA[i] = on ? (0.2 + 1.35 * Math.pow(mag, 3.2)) * (1.2 - 0.5 * skyZ[i]) * Math.sqrt(1 / boost.alpha) : 0;
      skyS[i] = ((2.3 + 3.4 * Math.pow(mag, 2.4)) * (1.25 - 0.4 * skyZ[i])) / boost.size;
      skyC[i] = !facts.worked ? mix(STAR, WARM_A, 0.4 * r2) : d.kind[i] === COOL ? mix(COOL_A, COOL_B, r2) : d.kind[i] === DUST ? mix(COOL_B, DIM_RGB, 0.5) : mix(STAR, WARM_A, 0.5 * r2);
    }
  }
  return { role, idx, vertStar: main.vertStar, halo, beads, arms, ring, bullets, skyX, skyY, skyZ, skyA, skyS, skyC };
}

// ───────────────────────── type

export interface Row { label: string; value: string; size: number; lx: number; vx: number; y: number; bx: number; by: number }
export interface Layout {
  wide: boolean;
  x: number;
  align: CanvasTextAlign;
  titleSize: number;
  titleJoinY: number;
  titleNameY: number;
  prov: { lines: string[]; size: number; y: number };
  name: { s: string; size: number; y: number };
  /** The archetype's tagline as laid out, and the size and width an agent's tagline is fitted to in its two lines. */
  tag: { lines: string[]; size: number; y: number; max: number; width: number };
  rows: Row[];
  support: string | null;
  /** The smarter mode's note: its first baseline, under the evidence. */
  noteY: number;
}

let meter: CanvasRenderingContext2D | null | undefined;
function meterCtx(): CanvasRenderingContext2D | null {
  if (meter === undefined) meter = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  return meter;
}
function layoutOf(shape: Shape, geo: Geo, f: Facts, rm: boolean): Layout {
  const wide = shape === "wide";
  const m = meterCtx();
  const fitLine = (s: string, size: number, min: number, weight: number, w: number) => (m ? T.fitLine(m, s, size, min, weight, w) : { s, size: Math.min(size, Math.floor(w / (s.length * 0.52))) });
  const fitWrap = (s: string, size: number, min: number, weight: number, w: number, lines: number) => (m ? T.fitWrap(m, s, size, min, weight, w, lines) : { lines: s ? [s] : [], size });
  const x = Col.GEO[shape].cx;
  const align: CanvasTextAlign = "center";
  const titleSize = wide ? Math.round(46 * COL.k) : 46;
  const titleNameY = wide ? 300 : 220;
  const titleJoinY = wide ? (rm ? titleNameY : Col.GEO.wide.heroBase) : 220;
  const below = geo.cy + geo.ringR;
  const provW = fitWrap(f.provenance, wide ? 32 : 30, wide ? 26 : 22, 400, wide ? Col.GEO.wide.width : 900, 2);
  const prov = { ...provW, y: wide ? titleJoinY + 92 : Math.max(1446, below + 92) };
  const nameF = fitLine(f.name, wide ? 124 : 112, 64, 300, wide ? Col.GEO.wide.width : 900);
  const nameY = wide ? Col.GEO.wide.heroBase : Math.max(1450, below + 104);
  const tagSize = wide ? 40 : 36;
  const tagW = fitWrap(f.tagline, tagSize, 28, 400, wide ? Col.GEO.wide.width : 900, 2);
  const tagY = nameY + (wide ? 100 : 96);
  const y = tagY + tagSize * 1.3 + (wide ? 76 : 70);
  /** The evidence is said, not listed: its first row is the name's support, the rest are said in Read as text. */
  const rows: Row[] = [];
  return {
    wide, x, align, titleSize, titleJoinY, titleNameY, prov,
    name: { s: nameF.s, size: nameF.size, y: nameY },
    tag: { lines: tagW.lines, size: tagW.size, y: tagY, max: tagSize, width: wide ? Col.GEO.wide.width : 900 },
    rows,
    support: f.support,
    noteY: y + (wide ? 12 : 10),
  };
}

function drawJoin(ctx: CanvasRenderingContext2D, L: Layout, t: number, fade: number, rm: boolean) {
  const at = (s: number, ms = 520) => fade * ramp(t, rm ? Math.min(s, RM_AT) : s, rm ? 400 : ms, smooth);
  T.text(ctx, "Your constellation.", L.x, L.titleJoinY, { size: L.titleSize, weight: 400, alpha: at(300), align: L.align, rise: 10 });
  const pa = at(1100) * 0.78;
  if (L.prov.lines.length > 1) T.joined(L.prov.lines.join(" "), L.prov.lines);
  L.prov.lines.forEach((l, k) => T.text(ctx, l, L.x, L.prov.y + k * L.prov.size * 1.28, { size: L.prov.size, weight: 400, alpha: pa, color: C_DIM, align: L.align, rise: 8 }));
}

function drawName(ctx: CanvasRenderingContext2D, L: Layout, t: number, fade: number, rm: boolean, agentTag: string | null | undefined, note: string | null | undefined) {
  const at = (s: number, ms = 560) => fade * ramp(t, rm ? Math.min(s, RM_AT) : s, rm ? 400 : ms, smooth);
  const slide = rm ? 1 : ramp(t, 0, 500, easeInOutCubic);
  T.text(ctx, "Your constellation.", L.x, lerp(L.titleJoinY, L.titleNameY, slide), { size: L.titleSize, weight: 400, alpha: fade * (1 - ramp(t, 300, 500, smooth)), align: L.align });
  const pa = fade * 0.78 * (1 - ramp(t, 0, 300, smooth));
  if (L.prov.lines.length > 1) T.joined(L.prov.lines.join(" "), L.prov.lines);
  L.prov.lines.forEach((l, k) => T.text(ctx, l, L.x, L.prov.y + k * L.prov.size * 1.28, { size: L.prov.size, weight: 400, alpha: pa, color: C_DIM, align: L.align }));
  if (rm) T.text(ctx, L.name.s, L.x, L.name.y, { size: L.name.size, weight: 300, alpha: at(520), color: ROLE.name, align: L.align, rise: 10 });
  else if (t >= 520) T.stagger(ctx, L.name.s, L.x, L.name.y, { size: L.name.size, weight: 300, alpha: fade, color: ROLE.name, align: L.align, rise: 22 }, t, 520, 28, 600);
  const tag = agentTag ? T.fitWrap(ctx, agentTag, L.tag.max, 26, 400, L.tag.width, 2) : { lines: L.tag.lines, size: L.tag.size };
  if (!agentTag && L.tag.lines.length > 1) T.joined(L.tag.lines.join(" "), L.tag.lines);
  const ta = at(1150, 620) * 0.84;
  tag.lines.forEach((l, k) => T.text(ctx, l, L.x, L.tag.y + k * tag.size * 1.3, { size: tag.size, weight: 400, alpha: ta, align: L.align, rise: 8 }));
  L.rows.forEach((r, k) => {
    const a = at(1750 + 260 * k, 520);
    T.text(ctx, r.label, r.lx, r.y, { size: r.size, weight: 400, alpha: a * 0.86, color: C_DIM, align: "left", rise: 8 });
    T.text(ctx, r.value, r.vx, r.y, { size: r.size, weight: 500, alpha: a, color: C_INK, align: "left", rise: 8 });
    T.joined(`${r.label}: ${r.value}`, [r.label, r.value]);
  });
  if (L.support) Col.support(ctx, L.wide ? "wide" : "portrait", L.support, L.tag.y + (tag.lines.length - 1) * tag.size * 1.3, at(SUPPORT_AT, 520));
  // The scene's note, at the foot, as every scene's.
  Col.note(ctx, L.wide ? "wide" : "portrait", null, null, at(SUPPORT_AT, 520), note ?? null);
}

// ───────────────────────── the scene

/**
 * The constellation's two beats, opening on the frame `prior.origin` ends on. Returns what the card needs to keep every
 * star where it stands: the mark's geometry, the facts and layouts, and each star's role in `probe`.
 */
export function constellation(c: Context, shape: Shape, prior: Prior) {
  const { d } = c;
  const n = d.n;
  const origin = prior.origin;
  const facts = readFacts(c);
  const geo = markGeo(c, shape);
  const seen = makeBuf(n);
  origin.beat.fill(origin.ms, seen, false);
  const layouts = { normal: layoutOf(shape, geo, facts, false), reduced: layoutOf(shape, geo, facts, true) };
  const cast = castStars(c, geo, seen, facts, shape, layouts.normal.rows.length);
  // The figure before erodes from its edges in, so its heart is the last to leave.
  const dl = new Float32Array(n);
  for (let i = 0; i < n; i++) dl[i] = 40 + 320 * (1 - clamp01(Math.hypot(seen.x[i] - geo.cx, seen.y[i] - geo.cy) / 760)) + 200 * d.r0[i];
  const scene = loom(d, geo, cast, facts, shape, origin, layouts.normal, dl);
  const pace = constellationPace(facts);
  const join: Beat = {
    textFadeMs: 0,
    fill: (t, o, rm) => scene.fill(clamp(t, 0, JOIN_MS), o, rm),
    light: (t, rm) => scene.light(clamp(t, 0, JOIN_MS), rm),
    text: ({ ctx, rm }, t, fade) => drawJoin(ctx, rm ? layouts.reduced : layouts.normal, Math.min(t, JOIN_MS), fade, rm),
  };
  const name: Beat = {
    textFadeMs: TEXT_FADE,
    fill: (t, o, rm) => scene.fill(JOIN_MS + clamp(t, 0, NAME_MS), o, rm),
    light: (t, rm) => scene.light(JOIN_MS + clamp(t, 0, NAME_MS), rm),
    text: ({ ctx, rm, tagline, note }, t, fade) => drawName(ctx, rm ? layouts.reduced : layouts.normal, Math.min(t, NAME_MS), fade, rm, tagline, note),
    more: () => facts.evidence.slice(1).map((e) => `${e.label}: ${e.value}.`),
  };
  const plan: PlannedBeat[] = [
    { id: "join", scene: "constellation", ms: pace.join.ms, beat: held(join, pace.join), pace: pace.join },
    { id: "name", scene: "constellation", ms: pace.name.ms, beat: held(name, pace.name), pace: pace.name },
  ];
  return {
    plan, facts, geo, layouts,
    /** When the bloom peaks, from the start of join. */
    peakAt: (rm: boolean) => pace.join.ms + (rm ? RM_PEAK : PEAK_AT),
    probe: { vertStar: cast.vertStar, halo: cast.halo, role: cast.role, beads: cast.beads.star, arms: cast.arms.star, armVert: cast.arms.v, ring: cast.ring.star, bullets: cast.bullets },
  };
}

export type Constellation = ReturnType<typeof constellation>;

// ───────────────────────── drawing

interface Draw {
  set(out: Buf, i: number, x: number, y: number, s: number, a: number, c: RGB): void;
  k1: number;
  a1: number;
}

function drawer(d: Data): Draw {
  const boost = sparseBoost(d.nWarm + d.nCool);
  return {
    k1: 1 / boost.size,
    a1: 1 / boost.alpha,
    set(out, i, x, y, s, a, c) {
      out.x[i] = x; out.y[i] = y; out.s[i] = s; out.a[i] = a;
      out.r[i] = c[0]; out.g[i] = c[1]; out.b[i] = c[2];
    },
  };
}

const tint: RGB = [0, 0, 0];
function blend(a: RGB, b: RGB, t: number): RGB {
  tint[0] = a[0] + (b[0] - a[0]) * t;
  tint[1] = a[1] + (b[1] - a[1]) * t;
  tint[2] = a[2] + (b[2] - a[2]) * t;
  return tint;
}

/** Ice and cool for a year with agent work; warm throughout for one without, so nothing in the mark is cool. */
function palette(f: Facts) {
  return f.worked
    ? { core: mix(STAR, ICE, 0.55), arm: mix(ICE, COOL_B, 0.35), fil: mix(COOL_A, COOL_B, 0.55), knot: mix(ICE, COOL_B, 0.2), ring: mix(COOL_A, COOL_B, 0.6) }
    : { core: STAR, arm: mix(STAR, WARM_A, 0.55), fil: mix(WARM_A, WARM_B, 0.5), knot: mix(STAR, WARM_A, 0.3), ring: mix(WARM_A, WARM_B, 0.6) };
}

/** A star's 4-point flare: its arms grow from the core, tapering, longer on the person's star. */
function armPoint(arms: Arms, k: number, vs: number, grow: number, root: boolean) {
  const f = arms.f[k];
  if (arms.short[k]) {
    const reach = vs * 0.9 * grow;
    return { dist: Math.max(vs * 0.18, reach * f), size: vs * (0.2 - 0.08 * f), alpha: Math.pow(1 - f, 1.2) * 1.1 };
  }
  const reach = vs * (root ? 2.9 : 2.1) * grow;
  return { dist: Math.max(vs * 0.16, reach * Math.pow(f, 1.4)), size: vs * (0.27 - 0.15 * f), alpha: Math.pow(1 - f, 1.9) * 2.1 };
}

/** The faint sky of the scene before rests where it was drawn, in whichever motion setting it was drawn with. */
function keepSky(cast: Cast, from: Buf, x: Float32Array, y: Float32Array) {
  for (let i = 0; i < cast.role.length; i++) {
    if (cast.role[i] !== SKY_KEEP) continue;
    x[i] = from.x[i];
    y[i] = from.y[i];
  }
}

/** A kept sky star eases from how the scene before lit it into how this scene lights it, so the cut never flickers. */
function easeIn(out: Buf, from: Buf, i: number, T0: number) {
  if (T0 >= 700) return;
  const k = smooth(T0 / 700);
  out.a[i] = lerp(from.a[i], out.a[i], k);
  out.s[i] = lerp(from.s[i], out.s[i], k);
  out.r[i] = lerp(from.r[i], out.r[i], k);
  out.g[i] = lerp(from.g[i], out.g[i], k);
  out.b[i] = lerp(from.b[i], out.b[i], k);
}

function hold(out: Buf, src: Buf, i: number, a: number) {
  out.x[i] = src.x[i]; out.y[i] = src.y[i]; out.s[i] = src.s[i]; out.a[i] = src.a[i] * a;
  out.r[i] = src.r[i]; out.g[i] = src.g[i]; out.b[i] = src.b[i];
}

/** A star on its way from where the scene before left it; in reduced motion it fades out there and in where it rests. */
function travel(out: Buf, src: Buf, i: number, p: number, rm: boolean, d: Data) {
  if (p >= 1) return;
  if (rm) {
    const sw = 0.25 + 0.5 * d.r0[i];
    if (p < sw) hold(out, src, i, 1 - p / sw);
    else out.a[i] *= (p - sw) / (1 - sw);
    return;
  }
  const dx = out.x[i] - src.x[i], dy = out.y[i] - src.y[i];
  const bend = 0.1 * Math.sin(Math.PI * p) * (0.5 + 0.5 * d.r1[i]);
  out.x[i] = src.x[i] + p * dx - dy * bend;
  out.y[i] = src.y[i] + p * dy + dx * bend;
  out.s[i] = lerp(src.s[i], out.s[i], p);
  out.a[i] = src.a[i] < 0.05 ? out.a[i] * p * p * p : lerp(src.a[i], out.a[i], p);
  out.r[i] = lerp(src.r[i], out.r[i], p);
  out.g[i] = lerp(src.g[i], out.g[i], p);
  out.b[i] = lerp(src.b[i], out.b[i], p);
}

/** The scene's one bloom: poised as the mark forms, the peak as the name lands, then settled for reading. */
function sceneLight(T0: number, rm: boolean, originLight: (rm: boolean) => Light): Light {
  if (T0 < JOIN_MS) {
    if (T0 < 700) return blendLight(originLight(rm), QUIET_LIGHT, ramp(T0, 0, 700, smooth));
    return blendLight(QUIET_LIGHT, POISED, ramp(T0, rm ? 900 : LOCK_AT - 1200, rm ? 900 : 1500, smooth));
  }
  const t = T0 - JOIN_MS;
  const at = rm ? RM_PEAK : PEAK_AT;
  const rise = rm ? 600 : 440;
  if (t <= at) return blendLight(POISED, PEAK, ramp(t, at - rise, rise, smooth));
  return blendLight(PEAK, SETTLED, ramp(t, at, rm ? 1800 : 1500, smooth));
}

/** Each evidence row's bullet: a small 4-point star beside it, lit as the row lands. */
function bulletsFill(out: Buf, D: Draw, L: Layout, k: number, i: number, t: number, rm: boolean, c: RGB) {
  const row = L.rows[Math.floor(k / 5)];
  if (!row) return D.set(out, i, -50, -50, 1, 0, c);
  const r = Math.floor(k / 5);
  const on = rm ? ramp(t, RM_AT, 400, smooth) : ramp(t, 1750 + 260 * r, 520, smooth);
  const q = k % 5;
  if (q === 0) return D.set(out, i, row.bx, row.by, 13 * D.k1, 1.8 * on * D.a1, c);
  const th = ((q - 1) * Math.PI) / 2;
  D.set(out, i, row.bx + Math.cos(th) * 5.5, row.by + Math.sin(th) * 5.5, 5 * D.k1, 0.9 * on * D.a1, c);
}

/** Sky stars dim where type sits, so the words always read on clear sky. */
function textSafe(L: Layout, x: number, y: number, shape: Shape): number {
  if (shape === "wide") return x < 880 ? 0.5 + 0.5 * smooth(clamp01((x - 700) / 180)) : 1;
  if (y < 300) return 0.55 + 0.45 * smooth(clamp01((y - 160) / 140));
  const top = L.name.y - 150;
  return y > top ? 0.5 + 0.5 * (1 - smooth(clamp01((y - top) / 120))) : 1;
}

function fract(x: number) {
  return x - Math.floor(x);
}

// ───────────────────────── the loom

function loom(d: Data, geo: Geo, cast: Cast, f: Facts, shape: Shape, origin: PlannedBeat, L: Layout, dl: Float32Array) {
  const n = d.n;
  const D = drawer(d);
  const P = palette(f);
  const F = 2.4 * geo.size;
  const { cx, cy } = geo;
  const NV = geo.NV;
  const B = cast.beads;
  const R = cast.ring;
  const HOP = clamp(1450 / Math.max(1, geo.maxLevel), 230, 430);
  const igniteAt = (v: number) => (v === geo.root ? WEAVE0 - 260 : WEAVE0 + geo.level[v] * HOP);
  // Each line is woven from its nearer end: one hop for a line down the tree, both halves at once for a loop across it.
  const bLit = new Float64Array(B.M);
  for (let j = 0; j < B.M; j++) {
    const e = B.e[j];
    const [a, b] = geo.edges[e];
    const la = geo.level[a], lb = geo.level[b];
    const u = B.u[j];
    if (la === lb) bLit[j] = WEAVE0 + la * HOP + HOP * 0.5 + Math.min(u, 1 - u) * HOP;
    else if (la < lb) bLit[j] = WEAVE0 + la * HOP + u * HOP;
    else bLit[j] = WEAVE0 + lb * HOP + (1 - u) * HOP;
  }
  const rootAng = Math.atan2(geo.ry[geo.root], geo.rx[geo.root]);
  const behind = (th: number, sweep: number) => {
    let a = (sweep - th) % TAU;
    if (a < 0) a += TAU;
    return a;
  };
  const vAng = Array.from({ length: NV }, (_, v) => Math.atan2(geo.ry[v], geo.rx[v]));

  const from = makeBuf(n);
  let reduced: boolean | undefined;
  const keepX = new Float32Array(n), keepY = new Float32Array(n);
  const vxs = new Float64Array(NV), vys = new Float64Array(NV), vss = new Float64Array(NV), vh = new Float64Array(NV);
  let cphi = 1, sphi = 0, cth = 1, sth = 0, cps = 1, sps = 0;
  let px = 0, py = 0, ps = 1;
  /** A point on the plate, lifted `h` toward you, through the plate's spin, its tilt (top away), and a slight turn. */
  const plate = (x: number, y: number, h: number) => {
    const x1 = x * cphi - y * sphi;
    const y1 = x * sphi + y * cphi;
    const z1 = -h;
    const y2 = y1 * cth + z1 * sth;
    const z2 = -y1 * sth + z1 * cth;
    const x3 = x1 * cps + z2 * sps;
    const z3 = -x1 * sps + z2 * cps;
    ps = F / (F + z3);
    px = cx + x3 * ps;
    py = cy + y2 * ps;
  };
  /** A meridian ring: a circle through the axis at `alpha` from upright in the frame, turned by `beta` out of it. */
  const merid = (r: number, s: number, alpha: number, beta: number) => {
    const ax = Math.sin(alpha), ay = -Math.cos(alpha);
    const bx = Math.cos(alpha), by = Math.sin(alpha);
    const cb = Math.cos(beta), sb = Math.sin(beta);
    const x = r * (Math.cos(s) * ax + Math.sin(s) * bx * cb);
    const y = r * (Math.cos(s) * ay + Math.sin(s) * by * cb);
    const z = r * Math.sin(s) * sb;
    ps = F / (F + z);
    px = cx + x * ps;
    py = cy + y * ps;
    return z;
  };
  const rise = (T0: number, rm: boolean) => (rm ? 1 : easeInOutCubic(clamp01((T0 - RISE0) / RISE_MS)));
  const level = (T0: number, rm: boolean) => (rm ? 1 : smooth(clamp01((T0 - (RISE0 - 100)) / (RISE_MS + 100))));

  function fill(T0: number, out: Buf, rm: boolean) {
    if (reduced !== rm) {
      origin.beat.fill(origin.ms, from, rm);
      keepSky(cast, from, keepX, keepY);
      reduced = rm;
    }
    if (T0 <= 0) {
      copyPoints(out, from);
      return;
    }
    const up = rise(T0, rm);
    const locked = up >= 1;
    const th = (1 - up) * 1.02;
    const phi = (1 - up) * (0.62 - 0.16 * smooth(clamp01(T0 / RISE0)));
    const psi = (1 - up) * -0.16;
    cth = Math.cos(th); sth = Math.sin(th); cphi = Math.cos(phi); sphi = Math.sin(phi); cps = Math.cos(psi); sps = Math.sin(psi);
    const lev = level(T0, rm);
    const spin = (1 - lev) * (0.9 + 0.00085 * T0);
    const tn = T0 - JOIN_MS;
    const sweep = !rm && tn >= SWEEP0 ? rootAng + ((tn - SWEEP0) / SWEEP_MS) * TAU : -Infinity;
    const sweeping = sweep > -Infinity && tn < SWEEP0 + SWEEP_MS + 900;
    const sweepFade = sweeping ? 1 - clamp01((tn - SWEEP0 - SWEEP_MS) / 900) : 0;
    const swept = (ang: number) => {
      if (!sweeping) return 0;
      const done = ((tn - SWEEP0) / SWEEP_MS) * TAU;
      const b = behind(ang, sweep);
      return b <= done ? Math.exp(-b / 0.55) * sweepFade : 0;
    };
    const rmPulse = rm && tn > 0 ? Math.exp(-(((tn - RM_PEAK) / 500) ** 2)) * 0.5 : 0;
    const skyTurn = rm ? 0 : 0.1 * smooth(clamp01(T0 / JOIN_MS));
    const cs = Math.cos(skyTurn), ss = Math.sin(skyTurn);
    const appearStage = rm ? 1 : ramp(T0, 100, 700, smooth);

    for (let v = 0; v < NV; v++) {
      const ig = igniteAt(v);
      const h = rm ? 0 : 70 * ramp(T0, ig, 180, smooth) * (1 - ramp(T0, ig + 240, 820, easeInOutCubic));
      vh[v] = h;
      if (locked && h === 0) {
        vxs[v] = geo.vx[v][0]; vys[v] = geo.vx[v][1]; vss[v] = 1;
      } else {
        plate(geo.rx[v], geo.ry[v], h);
        vxs[v] = px; vys[v] = py; vss[v] = ps;
      }
    }
    for (let i = 0; i < n; i++) {
      const role = cast.role[i];
      const k = cast.idx[i];
      switch (role) {
        case SKY_KEEP:
        case SKY_NEW: {
          const keep = role === SKY_KEEP;
          const rx = (keep ? keepX[i] : cast.skyX[i]) - cx, ry = (keep ? keepY[i] : cast.skyY[i]) - cy;
          const x = cx + rx * cs - ry * ss, y = cy + rx * ss + ry * cs;
          const tw = rm ? 1 : 0.84 + 0.16 * Math.sin(T0 * 0.0027 + d.r0[i] * 50);
          const settle = keep ? 1 : rm ? 1 : clamp01((T0 - 600) / 700);
          D.set(out, i, x, y, cast.skyS[i], cast.skyA[i] * tw * settle * textSafe(L, x, y, shape) * 0.9, cast.skyC[i]);
          if (keep) easeIn(out, from, i, T0);
          continue;
        }
        case VERT: {
          const v = k;
          const vs = vSizeOf(geo, v);
          const root = v === geo.root;
          const ig = rm ? -1 : igniteAt(v);
          const lit = rm || T0 >= ig ? 1 : 0;
          const flash = rm || T0 < ig ? 0 : Math.exp(-(T0 - ig) / 320);
          const ghost = rm ? 0 : ramp(T0, 500, 600, smooth) * 0.55;
          const boost = 1.4 * swept(vAng[v]) + rmPulse;
          const breathe = rm ? 1 : 1 + 0.05 * Math.sin(T0 * 0.0036 + v * 1.7);
          const a = lit ? (root ? 2.3 : 1.75) + 1.9 * flash + boost : ghost;
          const sz = vs * (lit ? 1 : 0.6) * clamp(vss[v], 0.75, 1.4) * (1 + 0.4 * flash + 0.2 * boost) * breathe;
          D.set(out, i, vxs[v], vys[v], sz * D.k1, a * D.a1, root ? GOLD : blend(P.core, STAR, 0.4 * flash));
          continue;
        }
        case HALO: {
          const v = geo.root;
          const vs = vSizeOf(geo, v);
          const ig = rm ? -1 : igniteAt(v);
          const on = rm ? 1 : ramp(T0, ig, 300, smooth);
          const flash = rm || T0 < ig ? 0 : Math.exp(-(T0 - ig) / 450);
          D.set(out, i, vxs[v], vys[v], vs * 2.8 * clamp(vss[v], 0.75, 1.4) * D.k1, (0.42 + 0.6 * flash + 0.5 * swept(vAng[v]) + rmPulse) * on * D.a1, HALO_C);
          continue;
        }
        case ARM: {
          const A = cast.arms;
          const v = A.v[k];
          const root = v === geo.root;
          const vs = vSizeOf(geo, v) * clamp(vss[v], 0.75, 1.4);
          const ig = rm ? -1 : igniteAt(v);
          const grow = rm ? 0.8 : T0 < ig ? 0 : 0.8 + 0.55 * Math.exp(-(T0 - ig) / 280) - 0.55 * Math.exp(-(T0 - ig) / 80);
          const g = Math.max(0, grow + 0.3 * swept(vAng[v]));
          if (g <= 0.001) {
            D.set(out, i, vxs[v], vys[v], 2, 0, P.arm);
            continue;
          }
          const ap = armPoint(A, k, vs, g, root);
          const col = root ? blend(GOLD, STAR, 0.35 * (1 - A.f[k])) : blend(P.arm, P.core, 0.5 * (1 - A.f[k]));
          D.set(out, i, vxs[v] + A.dx[k] * ap.dist, vys[v] + A.dy[k] * ap.dist, ap.size * D.k1, ap.alpha * D.a1, col);
          continue;
        }
        case FIL: {
          const j = k;
          const litAt = rm ? -1 : bLit[j];
          const on = rm ? 1 : clamp01((T0 - litAt) / 50);
          const head = rm || T0 < litAt ? 0 : Math.exp(-(T0 - litAt) / 55);
          const e = B.e[j];
          const [a, b] = geo.edges[e];
          const h = lerp(vh[a], vh[b], B.u[j]);
          if (locked && h === 0) {
            px = cx + B.x[j]; py = cy + B.y[j]; ps = 1;
          } else plate(B.x[j], B.y[j], h);
          const boost = swept(B.ang[j]);
          const base = B.knot[j] ? 1.1 : 0.8 * B.grain[j];
          const a2 = on * (base + 2.4 * head + 1.1 * boost + 0.6 * rmPulse);
          const sz = (B.knot[j] ? 5.6 : 4.2) * (1 + 0.9 * head + 0.4 * boost) * clamp(ps, 0.8, 1.25);
          D.set(out, i, px, py, sz * D.k1, a2 * D.a1, B.knot[j] || head > 0.2 ? blend(P.knot, STAR, head) : P.fil);
          continue;
        }
        case PLATE: {
          plate(Math.cos(R.th[k]) * R.r[k], Math.sin(R.th[k]) * R.r[k], 0);
          const tick = R.tick[k];
          const whisper = lerp(1.5, 0.55, up);
          const boost = swept(R.th[k]) * 1.6;
          const a = tick === 3 ? appearStage * 1.6 * R.act[k] * lerp(1, 0.7, up) + boost * R.act[k] : appearStage * (tick === 2 ? 2.8 : tick ? 1.9 : whisper) + boost;
          const sz = (tick === 3 ? 3.4 + 2 * R.act[k] : tick === 2 ? 9 : tick ? 5.6 : 3.8) * (1 + 0.5 * boost);
          D.set(out, i, px, py, sz * clamp(ps, 0.8, 1.25) * D.k1, a * D.a1, tick === 2 ? (f.worked ? ICE : STAR) : P.ring);
          continue;
        }
        case MERID: {
          const set = R.set[k];
          const sgn = set === 1 ? 1 : -1;
          const alpha = sgn * 0.34 * (1 - lev);
          const beta = sgn * spin;
          const s = R.th[k] + (rm ? 0 : sgn * 0.00022 * T0 * (1 - lev));
          const z = merid(R.r[k], s, alpha, beta);
          const far = z > 0 ? 0.45 : 1;
          const fadeTo = lerp(1, 0.18, lev);
          const boost = swept(R.th[k]) * 1.1;
          const a = appearStage * (R.tick[k] ? 2.4 : 1.5) * far * fadeTo + boost * 0.6;
          D.set(out, i, px, py, (R.tick[k] ? 5.6 : 3.8) * clamp(ps, 0.8, 1.3) * D.k1, a * D.a1, R.tick[k] ? (f.worked ? ICE : STAR) : P.ring);
          continue;
        }
        case BULLET:
          bulletsFill(out, D, L, k, i, tn, rm, P.knot);
          continue;
        default:
          hold(out, from, i, 1 - ramp(T0, 120, 700, smooth));
      }
    }

    if (T0 >= 1500) return;
    for (let i = 0; i < n; i++) {
      const r = cast.role[i];
      if (r === SKY_KEEP || r === NONE) continue;
      if (!rm && !(r === VERT || r === HALO || r === PLATE || r === MERID || (r === SKY_NEW && cast.skyA[i] > 0))) {
        if (out.a[i] < 0.004) hold(out, from, i, 1 - ramp(T0, 40 + dl[i] * 0.45, 420, smooth));
        continue;
      }
      // The scattering stars burst out and slow into place, so the figure opens in a breath, not a drifting haze.
      const burst = r !== VERT && r !== HALO;
      const p = rm ? ramp(T0, 0, RM_AT * 1.6, smooth) : ramp(T0, 60 + dl[i] * 0.75, TRAVEL_MS, burst ? easeOutCubic : smooth);
      travel(out, from, i, p, rm, d);
      if (!rm && burst && p < 1) out.a[i] *= 1 - 0.45 * Math.sin(Math.PI * p);
    }
  }

  return {
    fill,
    light: (T0: number, rm: boolean) => sceneLight(T0, rm, (rm) => lightAtEnd(origin, rm)),
  };
}
