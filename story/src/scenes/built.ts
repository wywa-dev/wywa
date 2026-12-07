import { FRAMES, beatIncluded, coverOf, hoursOf, makeBuf, sparseBoost, type Beat, type Buf, type Context, type Light, type Shape } from "../beats";
import * as F from "../format";
import { COOL_A, COOL_B, LOOK, ROLE, WARM_A, WARM_B, hex, mix, type RGB } from "../palette";
import * as T from "../type";
import * as Col from "../column";
import { clamp, clamp01, easeInOutSine, easeOutCubic, lerp, ramp, smooth } from "../util";
import { held, paceOf, withNote, type Pace } from "../pace";
import { QUIET_LIGHT, blendLight, copyPoints, lightAtEnd, type PlannedBeat, type Prior } from "./plan";
import { driftingSky } from "./trust";

const TAU = Math.PI * 2;

/**
 * 7. What it built (locked 2 December). The scene before streams into the top five projects as ringed worlds, sized by
 * their prompts and their time alone, a warm globe for the one and cool rings for the other, while the other projects
 * light as a distant band of moons and the count climbs with every light. When the agents shipped, the worlds then stream
 * into a step ziggurat whose layers ignite with their counters: files edited, commits, pull requests, test runs.
 */
const TRAVEL_MS = 760;
const TRAVEL_END = 1750;
const RM_AT = 700;
const RM_PEAK = 1200;
const TEXT_FADE = 300;
const GHOST = 0.26;

/** Below the bloom: the worlds light this far when the ziggurat is still to come and takes the scene's one peak. */
const POISED: Light = { exposure: 1.34, bloom: 1.12 };
const PEAK: Light = { exposure: 1.8, bloom: 1.56 };
const SETTLED: Light = { exposure: 1.14, bloom: 0.94 };
const PEAK_RISE = 480;
const PEAK_FALL = 1300;

const INK = hex(LOOK.color.ink);
const STAR = hex("#fff6ea");
const ICE = hex("#e8f4ff");
const MINT = hex("#a6f0d8");
const PR_C = mix(COOL_A, COOL_B, 0.5);
const PALE = mix(INK, COOL_B, 0.35);
/** The commits' ivory, a touch warm so it parts from the cool faces. */
const IVORY = mix(INK, WARM_A, 0.5);
/** The night side of a warm world: deeper amber, never brown. */
const DEEP_WARM = mix(WARM_B, hex("#ff9f4a"), 0.35);
const FLARE_C = mix(STAR, WARM_A, 0.3);
/** The key light: from the upper left, in front. */
const LD = norm3(-0.5, -0.62, -0.6);

type Data = Context["d"];
type V3 = [number, number, number];
type Box = [x0: number, y0: number, x1: number, y1: number];

const vis = (s: number) => clamp(s, 0.72, 1.45);

// ───────────────────────── what the recap says

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0);

export interface Row {
  key: "commitsByAgents" | "pullRequestsOpened" | "testRuns" | "filesEdited";
  v: number;
  label: string;
  c: RGB;
}
export interface Body {
  k: number;
  name: string;
  prompts: number;
  alone: number;
  act: number;
  w: number;
  S: number;
}
export interface Facts {
  bodies: Body[];
  total: number;
  others: number;
  aloneAll: number;
  rows: Row[];
  projects: boolean;
  ship: boolean;
  files: number;
  covOn: boolean;
  /** Whether there are agent records at all: without them, no line may say agents worked. */
  worked: boolean;
  cover: string;
  shipCover: string;
  honesty: string;
}

type RawProject = { label?: unknown; group?: unknown; prompts?: unknown; minutesAlone?: unknown };

function mergeProjectGroups(projects: RawProject[]): { name: string; prompts: number; alone: number }[] {
  const groups = new Set<string>();
  for (const p of projects) {
    if (typeof p?.group === "string" && p.group) groups.add(p.group);
  }
  const byKey = new Map<string, { name: string; prompts: number; alone: number }>();
  let merged = false;
  projects.forEach((p, k) => {
    const name = typeof p?.label === "string" ? p.label : "";
    const g = typeof p?.group === "string" && p.group
      ? `g:${p.group}`
      : groups.has(name)
        ? `g:${name}`
        : `i:${k}`;
    const prompts = num(p?.prompts);
    const alone = num(p?.minutesAlone);
    const prev = byKey.get(g);
    if (!prev) {
      byKey.set(g, { name, prompts, alone });
    } else {
      merged = true;
      prev.prompts += prompts;
      prev.alone += alone;
    }
  });
  const out = [...byKey.values()];
  if (merged) {
    out.sort((a, b) => b.alone - a.alone || b.prompts - a.prompts || a.name.localeCompare(b.name));
  }
  return out;
}

export function readBuilt(c: Context): Facts {
  const R = c.d.recap;
  const list = mergeProjectGroups(Array.isArray(R.projects) ? R.projects : []).slice(0, 5);
  const minutes = num(R.agentWork?.minutes);
  const aloneAll = Math.min(minutes, num(R.agentWork?.minutesAlone));
  const raw = list.map((p, k) => {
    const prompts = p.prompts;
    const alone = aloneAll > 0 ? p.alone : 0;
    return { k, name: p.name, prompts, alone, act: prompts + alone };
  });
  const maxAct = Math.max(1e-9, ...raw.map((b) => b.act));
  const bodies = raw.map((b) => ({ ...b, w: b.act > 0 ? b.prompts / b.act : 1, S: Math.max(0.05, b.act / maxAct) }));
  const total = Math.max(num(R.totals?.projects), list.length);
  const ship = R.shipping ?? { commitsByAgents: 0, pullRequestsOpened: 0, testRuns: 0, filesEdited: 0 };
  const all: Row[] = [
    { key: "commitsByAgents", v: num(ship.commitsByAgents), label: "commits by agents", c: INK },
    { key: "pullRequestsOpened", v: num(ship.pullRequestsOpened), label: "pull requests opened", c: PR_C },
    { key: "testRuns", v: num(ship.testRuns), label: "test runs", c: MINT },
    { key: "filesEdited", v: num(ship.filesEdited), label: "files edited", c: COOL_A },
  ];
  const cov = c.d.coverage;
  const covOn = cov.partial && !cov.none && !!cov.label;
  const files = num(ship.filesEdited);
  return {
    bodies,
    total,
    others: Math.max(0, total - bodies.length),
    aloneAll,
    rows: all.filter((r) => r.v > 0),
    projects: beatIncluded("projects", c) && bodies.length > 0,
    ship: beatIncluded("ship", c),
    files,
    worked: !cov.none,
    covOn,
    cover: (covOn ? coverOf(cov, aloneAll > 0 && F.validDate(cov.from) ? `time alone since ${F.shortDate(cov.from)}` : cov.label) : null) ?? "",
    shipCover: (covOn ? coverOf(cov) : null) ?? "",
    honesty: files > 0 ? "Counted from your agents' commands and edits." : "Counted from your agents' commands.",
  };
}

// ───────────────────────── timing

/** The distant band draws one light per other project, up to this many; past it each light stands for several. */
const BELT_MAX = 240;

export function projTiming(f: Facts) {
  const W = f.bodies.length;
  const Q = Math.min(f.others, BELT_MAX);
  // The band lights once its stars have landed, the worlds once theirs have.
  const beltAt = 1150;
  const beltSpan = Q > 1 ? clamp(380 + 7 * Q, 520, 900) : Q ? 240 : 0;
  const first = Math.max(1450, Q > 0 ? beltAt + beltSpan + 200 : 0);
  const step = W > 1 ? clamp(1300 / (W - 1), 280, 400) : 0;
  const igniteAt = (j: number) => first + j * step;
  const last = W ? igniteAt(W - 1) : beltAt + beltSpan;
  const ms = Math.max(f.ship ? 4500 : 4700, last + (f.ship ? 1450 : 1650));
  const jewelAt = (q: number) => beltAt + (Q > 1 ? (q / (Q - 1)) * beltSpan : 0);
  return {
    W,
    Q,
    beltAt,
    beltSpan,
    first,
    igniteAt,
    last,
    ms,
    jewelAt,
    peak: (rm: boolean) => (rm ? RM_PEAK : last + 60),
    /** The count shown: one for every light that has lit, exact once the last world has. */
    count(t: number, rm: boolean) {
      if (rm) return f.total;
      let lit = 0;
      if (Q > 0 && t >= beltAt) lit = Q > 1 ? Math.min(Q, Math.floor(((t - beltAt) / beltSpan) * (Q - 1)) + 1) : 1;
      let worlds = 0;
      for (let j = 0; j < W; j++) if (igniteAt(j) <= t) worlds++;
      return Math.round((f.others * lit) / Math.max(1, Q)) + worlds;
    },
  };
}
export type ProjTiming = ReturnType<typeof projTiming>;

export function shipTiming(rows: Row[]) {
  const K = rows.length;
  const START = 1050;
  const STAGGER = 300;
  const COUNT = 1250;
  const startAt = (k: number) => START + k * STAGGER;
  const lock = K ? startAt(K - 1) + COUNT : START;
  const ms = Math.max(4700, lock + 1750);
  /** The test runs slow to a stop over this long, and stand still for the beat's last `STILL` ms. */
  const BRAKE = 900;
  const STILL = 500;
  const brakeAt = ms - STILL - BRAKE;
  return {
    K,
    startAt,
    COUNT,
    lock,
    ms,
    peak: (rm: boolean) => (rm ? RM_PEAK : lock + 40),
    /** How far counter k has counted, 0 to 1; its layer lights in step. With reduced motion every layer stands whole from the start and the crossfade reveals it. */
    progress: (k: number, t: number, rm: boolean) => (rm ? 1 : easeOutCubic(clamp01((t - startAt(k)) / COUNT))),
    /** The test runs' own clock: real time until they brake, then easing to a stop, so the scene ends on a still frame and never mid-wrap. */
    pulseClock: (t: number) => (t <= brakeAt ? t : brakeAt + BRAKE / 2 - (BRAKE / 2) * (1 - clamp01((t - brakeAt) / BRAKE)) ** 2),
  };
}
export type ShipTiming = ReturnType<typeof shipTiming>;

/** The projects' label and support arrive before the worlds light: within 1.5 s of the beat's start. */
const PROJECT_LABEL_AT = 900;

/** The projects' frame as words: the count, its label and the colour key's sentence. */
function projectWords(f: Facts): [string, string, string] {
  return [
    F.int(f.total),
    // With no agent records, the projects are the person's alone: no line says agents worked.
    `${f.total === 1 ? "project" : "projects"} ${f.worked ? "you and your agents worked in." : "you worked in."}`,
    f.aloneAll > 0 ? "Warm is your prompts, cool is their time alone." : "Warm is your prompts.",
  ];
}

/**
 * How long the projects and the ship play (`pace.ts`): the projects hold from the last world's name, the ship from
 * the moment every counter has landed. The ship's frame says its title and each counter with its label.
 */
export function builtPace(f: Facts): { projects: Pace; ship: Pace } {
  const ptm = projTiming(f);
  const stm = shipTiming(f.rows);
  const projects = paceOf(ptm.ms, ptm.last + 530, projectWords(f), TEXT_FADE, PROJECT_LABEL_AT + 600);
  // The ship's words are its title and each counter's label, the last arriving as its counter starts.
  const ship = paceOf(stm.ms, stm.lock + 20, ["What your agents shipped.", ...f.rows.flatMap((r) => [r.v >= 1e6 ? millions(r.v) : F.int(r.v), r.label])], TEXT_FADE, stm.startAt(Math.max(0, stm.K - 1)) + 300);
  // The scene's note sits on its last beat: the ship when there is one, else the projects.
  return f.ship ? { projects, ship: withNote(ship) } : { projects: withNote(projects), ship };
}

// ───────────────────────── stars to draw with

const FADE = 0;
const SKY = 1;
const GLOBE = 2;
const RING = 3;
const BELT = 6;
const KEY = 7;
const TRUNK = 10;
const JEWEL = 11;
const BRIDGE = 12;
const PULSE = 13;
const LATT = 14;
const APEX = 15;
const FLARE = 16;
type Pool = "warm" | "cool" | "pale" | "dark";
const WARM_FIRST: Pool[] = ["warm", "pale", "cool", "dark"];
const COOL_FIRST: Pool[] = ["cool", "pale", "warm", "dark"];
const PALE_FIRST: Pool[] = ["pale", "cool", "warm", "dark"];
const LATER: Pool[] = ["dark", "pale", "cool", "warm"];

/** Who is sky on arrival (the faint sky still drifting), and the rest by the colour they arrive in. */
function classify(d: Data, seen: Buf, FH: number) {
  const n = d.n;
  const sky = driftingSky(d, seen, FH);
  const pools: Record<Pool, number[]> = { warm: [], cool: [], pale: [], dark: [] };
  let skyCount = 0;
  for (let i = 0; i < n; i++) {
    if (sky[i]) {
      skyCount++;
      continue;
    }
    if (seen.a[i] <= 0.05) {
      pools.dark.push(i);
      continue;
    }
    const r = seen.r[i];
    const b = seen.b[i];
    (r > b + 0.12 ? pools.warm : b > r + 0.06 ? pools.cool : pools.pale).push(i);
  }
  // Left to right, so each part takes the stars nearest it and the flight runs as streams, never a swirl.
  for (const p of [pools.warm, pools.cool, pools.pale, pools.dark]) p.sort((a, b) => seen.x[a] - seen.x[b] || a - b);
  return { sky, pools, skyCount };
}
type Classified = ReturnType<typeof classify>;

function grabber(n: number, pools: Record<Pool, number[]>) {
  const taken = new Uint8Array(n);
  const cursor: Record<Pool, number> = { warm: 0, cool: 0, pale: 0, dark: 0 };
  return {
    taken,
    grab(order: Pool[]) {
      for (const p of order) {
        const list = pools[p];
        while (cursor[p] < list.length) {
          const i = list[cursor[p]++];
          if (!taken[i]) {
            taken[i] = 1;
            return i;
          }
        }
      }
      return -1;
    },
  };
}

/** Bead spacing that keeps the sites inside the stars there are, never closer than `sp`. */
function withBudget<S>(make: (sp: number) => S[], sp: number, budget: number): { sites: S[]; sp: number } {
  let sites = make(sp);
  for (let k = 0; k < 12 && sites.length > budget; k++) {
    sp *= Math.min(1.5, Math.max(1.05, Math.sqrt(sites.length / budget)));
    sites = make(sp);
  }
  return { sites, sp };
}

// ───────────────────────── the worlds

/** A world at scale 1: its globe, its ring's inner and outer radii, and how it is turned. */
interface Geo {
  rg: number;
  ri: number;
  ro: number;
  w: number;
  foot: number;
  eps: number;
  beta: number;
  spin: number;
  spin0: number;
  ringSpin: number;
}
interface Ext {
  hx: number;
  up: number;
  down: number;
}

/** The globe's surface is the prompts' share of the world's area, the ring's face the time alone's. */
function geoOf(b: Body, k: number): Geo {
  const rg = Math.sqrt((b.w * b.S) / TAU);
  const ri = Math.max(rg * 1.26, 0.035);
  const ro = b.w < 1 ? Math.sqrt(((1 - b.w) * b.S) / Math.PI + ri * ri) : 0;
  return { rg, ri, ro, w: b.w, foot: Math.max(rg, ro), eps: -0.34 + 0.07 * (k % 3), beta: 0.42, spin: 0.00024 * (k % 2 ? 1 : 0.82), spin0: 0.9 * k, ringSpin: 0.00006 };
}

/** Rotation for a world: its spin about its axis, its axis tilt, then the view's tilt. Writes into `o`. */
function turn(o: Float64Array, x: number, y: number, z: number, cs: number, ss: number, ce: number, se: number, cb: number, sb: number) {
  const x1 = x * cs + z * ss;
  const z1 = -x * ss + z * cs;
  const x2 = x1 * ce - y * se;
  const y2 = x1 * se + y * ce;
  o[0] = x2;
  o[1] = y2 * cb - z1 * sb;
  o[2] = y2 * sb + z1 * cb;
}

function extentOf(g: Geo): Ext {
  const o = new Float64Array(3);
  const Fo = 5.5 * g.foot;
  let x0 = 0;
  let x1 = 0;
  let y0 = 0;
  let y1 = 0;
  if (g.ro > 0)
    for (let q = 0; q < 72; q++) {
      const a = (q / 72) * TAU;
      turn(o, g.ro * Math.cos(a), 0, g.ro * Math.sin(a), 1, 0, Math.cos(g.eps), Math.sin(g.eps), Math.cos(g.beta), Math.sin(g.beta));
      const s = Fo / (Fo + o[2]);
      x0 = Math.min(x0, o[0] * s);
      x1 = Math.max(x1, o[0] * s);
      y0 = Math.min(y0, o[1] * s);
      y1 = Math.max(y1, o[1] * s);
    }
  const rg = g.rg * 1.03;
  x0 = Math.min(x0, -rg);
  x1 = Math.max(x1, rg);
  y0 = Math.min(y0, -rg);
  y1 = Math.max(y1, rg);
  return { hx: Math.max(-x0, x1), up: -y0, down: y1 };
}

/** Under each world: its name and its time alone (or prompts), below the world's foot. */
const LABEL_TOP = 16;
const LABEL_H = 78;

/**
 * Places the worlds, largest first, each with its label block under it, as close round the middle as they go without
 * touching; shrinks them all until they fit. Labels get a fixed room, so the layout never depends on the names.
 */
function pack(ext: Ext[], order: number[], box: Box, sMax: number, wide: boolean) {
  const gap = 20;
  const [bx0, by0, bx1, by1] = box;
  // A lone world sits a little high, so the space under the headline never reads as a gap.
  const acx = (bx0 + bx1) / 2;
  const acy = by0 + (by1 - by0) * (ext.length > 1 ? 0.5 : wide ? 0.44 : 0.34);
  for (let s = sMax, tries = 0; tries < 90; tries++, s *= 0.955) {
    const room = ext.map((e) => clamp(2 * e.hx * s + 60, wide ? 210 : 196, wide ? 400 : 380));
    const half = ext.map((e, k) => Math.max(e.hx * s, room[k] / 2));
    const top = ext.map((e) => e.up * s);
    const bottom = ext.map((e) => e.down * s + LABEL_TOP + LABEL_H);
    const rect = (k: number, x: number, y: number): Box => [x - half[k], y - top[k], x + half[k], y + bottom[k]];
    const placed: { k: number; x: number; y: number; r: Box }[] = [];
    let ok = true;
    for (const k of order) {
      const hh = (top[k] + bottom[k]) / 2;
      const yOff = (bottom[k] - top[k]) / 2;
      const cands: [number, number][] = [];
      if (!placed.length) cands.push([acx, acy - yOff]);
      for (const p of placed) {
        const qx = (p.r[0] + p.r[2]) / 2;
        const qy = (p.r[1] + p.r[3]) / 2;
        const qhw = (p.r[2] - p.r[0]) / 2;
        const qhh = (p.r[3] - p.r[1]) / 2;
        for (let a = 0; a < 48; a++) {
          const th = (a / 48) * TAU;
          const c = Math.cos(th);
          const sn = Math.sin(th);
          const tt = Math.min(Math.abs(c) > 1e-6 ? (qhw + half[k] + gap) / Math.abs(c) : Infinity, Math.abs(sn) > 1e-6 ? (qhh + hh + gap) / Math.abs(sn) : Infinity);
          cands.push([qx + c * tt, qy + sn * tt - yOff]);
        }
      }
      let best: [number, number] | null = null;
      let bestD = Infinity;
      for (const [x, y] of cands) {
        const r = rect(k, x, y);
        if (r[0] < bx0 || r[2] > bx1 || r[1] < by0 || r[3] > by1) continue;
        if (placed.some((p) => r[0] < p.r[2] + gap - 0.5 && r[2] > p.r[0] - gap + 0.5 && r[1] < p.r[3] + gap - 0.5 && r[3] > p.r[1] - gap + 0.5)) continue;
        const dd = ((r[0] + r[2]) / 2 - acx) ** 2 * (wide ? 1 : 1.5) + (((r[1] + r[3]) / 2 - acy) * (wide ? 1.15 : 0.7)) ** 2;
        if (dd < bestD) {
          bestD = dd;
          best = [x, y];
        }
      }
      if (!best) {
        ok = false;
        break;
      }
      placed.push({ k, x: best[0], y: best[1], r: rect(k, best[0], best[1]) });
    }
    if (!ok) continue;
    let ux0 = Infinity;
    let uy0 = Infinity;
    let ux1 = -Infinity;
    let uy1 = -Infinity;
    for (const p of placed) {
      ux0 = Math.min(ux0, p.r[0]);
      uy0 = Math.min(uy0, p.r[1]);
      ux1 = Math.max(ux1, p.r[2]);
      uy1 = Math.max(uy1, p.r[3]);
    }
    const dx = clamp(acx - (ux0 + ux1) / 2, bx0 - ux0, bx1 - ux1);
    const dy = clamp(acy - (uy0 + uy1) / 2, by0 - uy0, by1 - uy1);
    const pos: [number, number][] = ext.map(() => [0, 0]);
    for (const p of placed) pos[p.k] = [p.x + dx, p.y + dy];
    return { s, pos, room, bottom: ext.map((e, k) => pos[k][1] + e.down * s) };
  }
  const s = sMax * 0.2;
  return {
    s,
    pos: ext.map((_, k): [number, number] => [bx0 + 160 + (k % 3) * 300, by0 + 160 + Math.floor(k / 3) * 360]),
    room: ext.map(() => 220),
    bottom: ext.map((e, k) => by0 + 160 + Math.floor(k / 3) * 360 + e.down * s),
  };
}

interface PSite {
  role: number;
  k: number;
  p: V3;
  n: V3;
  aux: number;
  aux2: number;
  prefs: Pool[];
}

/** A world's beads: the globe in latitude rows, then the ring in terraces, with a dark division two thirds of the way out. */
function planetSites(g: Geo, k: number, s: number, sp: number, out: PSite[]) {
  const rg = g.rg * s;
  const ri = g.ri * s;
  const ro = g.ro * s;
  if (rg > sp * 0.6) {
    const nLat = Math.max(3, Math.round((Math.PI * rg) / sp));
    for (let j = 0; j < nLat; j++) {
      const th = ((j + 0.5) / nLat) * Math.PI;
      const rho = rg * Math.sin(th);
      const m = Math.max(1, Math.round((TAU * rho) / sp));
      for (let q = 0; q < m; q++) {
        const ph = ((q + 0.5 * (j % 2)) / m) * TAU;
        const nx = Math.sin(th) * Math.cos(ph);
        const ny = -Math.cos(th);
        const nz = Math.sin(th) * Math.sin(ph);
        out.push({ role: GLOBE, k, p: [rg * nx, rg * ny, rg * nz], n: [nx, ny, nz], aux: j / Math.max(1, nLat - 1), aux2: 0, prefs: WARM_FIRST });
      }
    }
  } else if (g.rg > 0) {
    out.push({ role: GLOBE, k, p: [0, 0, 0], n: [0, 0, -1], aux: 0.5, aux2: 1, prefs: WARM_FIRST });
  }
  if (ro > ri + 0.5) {
    const rows = Math.max(1, Math.round((ro - ri) / (sp * 1.12)) + 1);
    for (let j = 0; j < rows; j++) {
      const u = rows > 1 ? j / (rows - 1) : 1;
      if (rows >= 6 && j !== rows - 1 && Math.abs(u - 0.64) < 0.5 / (rows - 1)) continue;
      const rho = rows > 1 ? lerp(ri, ro, u) : (ri + ro) / 2;
      const m = Math.max(6, Math.round((TAU * rho) / sp));
      const band = j === rows - 1 && rows > 2 ? 1.25 : u < 0.22 ? 0.6 : u < 0.64 ? 1.1 : 0.88;
      for (let q = 0; q < m; q++) {
        const ps = ((q + 0.5 * (j % 2)) / m) * TAU;
        out.push({ role: RING, k, p: [rho * Math.cos(ps), 0, rho * Math.sin(ps)], n: [0, -1, 0], aux: u, aux2: band, prefs: COOL_FIRST });
      }
    }
  }
}

// ───────────────────────── the band of the other projects

interface Jewel {
  x: number;
  y: number;
  size: number;
  q: number;
}

/**
 * A string of distant moons across the top of the figure, nearest on the right. One light per other project (up to
 * BELT_MAX), each a few beads when there are few.
 */
function beltOf(Q: number, band: Box): { beads: { x: number; y: number; s: number; q: number }[]; jewels: Jewel[] } {
  const jewels: Jewel[] = [];
  const [x0, y0, x1, y1] = band;
  // Many lights lie in a staggered band, a few rows deep, so they read as a belt and never as a rule.
  const rows = Q > 60 ? 3 : Q > 20 ? 2 : 1;
  const per = Math.ceil(Q / rows);
  for (let q = 0; q < Q; q++) {
    const row = q % rows;
    const col = Math.floor(q / rows);
    const u = per > 1 ? clamp01((col + (rows > 1 ? (row / rows) * 0.9 : 0)) / (per - 1 + 0.9 * (rows > 1 ? (rows - 1) / rows : 0))) : 1;
    const jx = (hash(q * 3.1) - 0.5) * (rows > 1 ? 1.1 : 0.3);
    const jy = (hash(q * 7.7 + 1) - 0.5) * (rows > 1 ? 1.3 : 0.5);
    const g = Math.pow(u, 1.3);
    const size = lerp(0.5, 1, Q > 1 ? u : 1);
    const rowGap = 13 * size;
    const x = lerp(x0 + 30, x1 - 30, Q > 1 ? g : 0.82) + jx * rowGap;
    const y = lerp(y0 + 18, y1 - 22, Q > 1 ? g : 0.82) + (row - (rows - 1) / 2) * rowGap + jy * rowGap;
    jewels.push({ x, y, size, q });
  }
  const beads: { x: number; y: number; s: number; q: number }[] = [];
  const cluster = Q > 40 ? 1 : Q > 16 ? 3 : Q > 4 ? 7 : 13;
  for (const j of jewels) {
    const r = (cluster === 1 ? 0 : cluster === 3 ? 5.5 : cluster === 7 ? 9 : 10) * j.size;
    if (cluster === 1) beads.push({ x: j.x, y: j.y, s: j.size, q: j.q });
    else if (cluster === 3) for (let m = 0; m < 3; m++) beads.push({ x: j.x + r * Math.cos(-Math.PI / 2 + (m * TAU) / 3), y: j.y + r * Math.sin(-Math.PI / 2 + (m * TAU) / 3), s: j.size, q: j.q });
    else {
      beads.push({ x: j.x, y: j.y, s: j.size * 1.1, q: j.q });
      for (let m = 0; m < 6; m++) beads.push({ x: j.x + r * Math.cos((m * TAU) / 6), y: j.y + r * Math.sin((m * TAU) / 6), s: j.size, q: j.q });
      if (cluster === 13) for (let m = 0; m < 6; m++) beads.push({ x: j.x + 1.75 * r * Math.cos((m * TAU) / 6 + Math.PI / 6), y: j.y + 1.75 * r * Math.sin((m * TAU) / 6 + Math.PI / 6), s: j.size * 0.8, q: j.q });
    }
  }
  return { beads, jewels };
}

function hash(x: number) {
  return fract(Math.sin(x * 12.9898 + 4.1414) * 43758.5453);
}

// ───────────────────────── labels and layout

let meter: CanvasRenderingContext2D | null | undefined;
/** A line's width before any frame is drawn, for the stars set beside it; an estimate where there is no canvas. */
function measure(str: string, size: number, weight = 400) {
  if (meter === undefined) meter = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  return meter ? T.measure(meter, str, size, weight) : str.length * size * 0.5;
}

function figureBox(shape: Shape, belt: boolean): { box: Box; band: Box | null } {
  if (shape === "wide") return { box: [900, belt ? 172 : 84, 1868, 1012], band: belt ? [900, 64, 1868, 150] : null };
  return { box: [48, belt ? 706 : 616, 1032, 1790], band: belt ? [56, 604, 1024, 690] : null };
}

/** The coverage words' star, just before them. */
function coverStar(shape: Shape, cover: string, extra: string | null = null): [number, number] {
  return Col.noteDot(shape, cover, extra);
}

// ───────────────────────── the scene

/**
 * What it built on one recap at one shape: projects when there are projects, then ship when the agents shipped, each
 * opening on the frame before it; no beats when there is neither. With the facts, timings and probes the checks read.
 */
export function built(c: Context, shape: Shape, prior: Prior) {
  const { d } = c;
  const origin = prior.origin;
  const facts = readBuilt(c);
  const ptm = projTiming(facts);
  const stm = shipTiming(facts.rows);
  const wide = shape === "wide";
  const [, FH] = FRAMES[shape];
  const boost = sparseBoost(d.nWarm + d.nCool);
  const k1 = 1 / boost.size;
  const a1 = 1 / boost.alpha;
  const fromOrigin: Before = {
    fill: (out, rm) => origin.beat.fill(origin.ms, out, rm),
    light: (rm) => lightAtEnd(origin, rm),
  };

  const plan: PlannedBeat[] = [];
  let proj: ReturnType<typeof projectsBeat> | null = null;
  if (facts.projects) {
    const seen = makeBuf(d.n);
    fromOrigin.fill(seen, false);
    proj = projectsBeat(d, facts, ptm, shape, classify(d, seen, FH), fromOrigin, k1, a1);
    const pace = builtPace(facts).projects;
    plan.push({ id: "projects", scene: "built", ms: pace.ms, beat: held(proj.beat, pace), pace: pace });
  }
  let ship: ReturnType<typeof shipBeat> | null = null;
  if (facts.ship) {
    const worlds = proj?.beat;
    /** The ziggurat rises from the ringed worlds' last frame, or from the scene before when there are no projects. */
    const before: Before = worlds ? { fill: (out, rm) => worlds.fill(ptm.ms, out, rm), light: (rm) => worlds.light!(ptm.ms, rm) } : fromOrigin;
    ship = shipBeat(d, facts, stm, shape, before, k1, a1);
    const pace = builtPace(facts).ship;
    plan.push({ id: "ship", scene: "built", ms: pace.ms, beat: held(ship.beat, pace), pace: pace });
  }
  return { plan, facts, ptm, stm, origin, wide, probe: { proj: proj?.probe ?? null, ship: ship?.probe ?? null } };
}

interface Before {
  fill: (out: Buf, rm: boolean) => void;
  light: (rm: boolean) => Light;
}

function projectsBeat(d: Data, f: Facts, tm: ProjTiming, shape: Shape, cls: Classified, before: Before, k1: number, a1: number) {
  const n = d.n;
  const wide = shape === "wide";
  const W = f.bodies.length;
  const geos = f.bodies.map((b, k) => geoOf(b, k));
  const exts = geos.map(extentOf);
  const byAct = f.bodies.map((_, k) => k).sort((a, b) => f.bodies[b].act - f.bodies[a].act || a - b);
  /** Ignition goes from the smallest world to the largest, so the last to light is the biggest. */
  const rank = new Int32Array(W);
  [...byAct].reverse().forEach((k, j) => (rank[k] = j));
  const { box, band } = figureBox(shape, tm.Q > 0);
  const maxFoot = Math.max(...exts.map((e) => e.hx), 1e-6);
  const cap = wide ? (W === 1 ? 310 : 270) : W === 1 ? 400 : 360;
  const packed = pack(exts, byAct, box, cap / maxFoot, wide);
  const s = packed.s;
  const belt = band ? beltOf(tm.Q, band) : { beads: [], jewels: [] };
  const coverAt = coverStar(shape, f.cover);

  const budget = Math.max(240, n - cls.skyCount - belt.beads.length - 24);
  const area = geos.reduce((a, g) => a + 2 * TAU * g.rg ** 2 + (Math.PI * (g.ro ** 2 - g.ri ** 2)) / 1.12, 0) * s * s;
  const sp0 = clamp(Math.sqrt(area / budget), 6.6, 30);
  const { sites, sp } = withBudget(
    (sp) => {
      const out: PSite[] = [];
      geos.forEach((g, k) => planetSites(g, k, s, sp, out));
      return out;
    },
    sp0,
    budget,
  );

  // Cast: the warm parts take the warm stars first, the cool parts the cool, the band the pale.
  const { grab, taken } = grabber(n, cls.pools);
  const role = new Uint8Array(n);
  const wk = new Int16Array(n).fill(-1);
  const L = new Float32Array(n * 3);
  const N3 = new Float32Array(n * 3);
  const aux = new Float32Array(n);
  const aux2 = new Float32Array(n);
  const dl = new Float32Array(n);
  const bodyStars: number[][] = f.bodies.map(() => []);
  const jewelStars: number[][] = belt.jewels.map(() => []);
  const siteX = (q: number) => packed.pos[sites[q].k][0] + sites[q].p[0];
  const order = sites.map((_, q) => q).sort((a, b) => siteX(a) - siteX(b) || a - b);
  for (const q of order) {
    const st = sites[q];
    const i = grab(st.prefs);
    if (i < 0) break;
    role[i] = st.role;
    wk[i] = st.k;
    L.set(st.p, i * 3);
    N3.set(st.n, i * 3);
    aux[i] = st.aux;
    aux2[i] = st.aux2;
    const [px] = packed.pos[st.k];
    dl[i] = 60 + 520 * clamp01((px + st.p[0] - box[0]) / (box[2] - box[0])) + 140 * d.r0[i];
    bodyStars[st.k].push(i);
  }
  const beltXY = new Float32Array(n * 2);
  for (const b of [...belt.beads].sort((p, q) => p.x - q.x)) {
    const i = grab(PALE_FIRST);
    if (i < 0) break;
    role[i] = BELT;
    wk[i] = b.q;
    beltXY[i * 2] = b.x;
    beltXY[i * 2 + 1] = b.y;
    aux[i] = b.s;
    dl[i] = 40 + 380 * clamp01((b.x - box[0]) / (box[2] - box[0]));
    jewelStars[b.q].push(i);
  }
  const keyStar = f.cover ? grab(PALE_FIRST) : -1;
  if (keyStar >= 0) role[keyStar] = KEY;
  for (let i = 0; i < n; i++) if (!taken[i]) role[i] = cls.sky[i] ? SKY : FADE;

  const warmC: RGB[] = [];
  const coolC: RGB[] = [];
  for (let i = 0; i < n; i++) {
    warmC.push(mix(WARM_A, WARM_B, 0.55 + 0.4 * d.r2[i]));
    coolC.push(mix(COOL_A, COOL_B, 0.15 + 0.55 * d.r2[i]));
  }

  const from = makeBuf(n);
  let reduced: boolean | undefined;
  const o = new Float64Array(3);
  const views = geos.map((g) => ({ cs: 1, ss: 0, cr: 1, sr: 0, ce: Math.cos(g.eps), se: Math.sin(g.eps), cb: Math.cos(g.beta), sb: Math.sin(g.beta), F: 5.5 * g.foot * s }));

  const set = (out: Buf, i: number, x: number, y: number, sz: number, a: number, c: RGB) => {
    out.x[i] = x;
    out.y[i] = y;
    out.s[i] = sz;
    out.a[i] = a;
    out.r[i] = c[0];
    out.g[i] = c[1];
    out.b[i] = c[2];
  };
  const tint: RGB = [0, 0, 0];
  const blend = (a: RGB, b: RGB, t: number): RGB => {
    tint[0] = a[0] + (b[0] - a[0]) * t;
    tint[1] = a[1] + (b[1] - a[1]) * t;
    tint[2] = a[2] + (b[2] - a[2]) * t;
    return tint;
  };

  function fill(tIn: number, out: Buf, rm: boolean) {
    if (reduced !== rm) {
      before.fill(from, rm);
      reduced = rm;
    }
    if (tIn <= 0) {
      copyPoints(out, from);
      return;
    }
    const t = Math.min(tIn, tm.ms);
    const pk = tm.peak(rm);
    const climax = t >= pk - 90 ? Math.exp(-(t - pk + 90) / (rm ? 250 : 650)) : 0;
    const big = f.ship ? 0.35 : 1;
    geos.forEach((g, k) => {
      const v = views[k];
      const a = g.spin0 + (rm ? 0 : g.spin * t);
      v.cs = Math.cos(a);
      v.ss = Math.sin(a);
      const ar = g.spin0 * 0.5 + (rm ? 0 : g.ringSpin * t);
      v.cr = Math.cos(ar);
      v.sr = Math.sin(ar);
    });

    for (let i = 0; i < n; i++) {
      const R = role[i];
      switch (R) {
        case FADE:
          hold(out, from, i, 1 - ramp(t, 120, 820, smooth));
          continue;
        case SKY:
          hold(out, from, i, 1);
          if (!rm) out.x[i] = from.x[i] + t * 0.003 * (0.4 + d.r3[i]);
          continue;
        case GLOBE:
        case RING: {
          const k = wk[i];
          const g = geos[k];
          const v = views[k];
          const [cx, cy] = packed.pos[k];
          const ring = R === RING;
          turn(o, L[i * 3], L[i * 3 + 1], L[i * 3 + 2], ring ? v.cr : v.cs, ring ? v.sr : v.ss, v.ce, v.se, v.cb, v.sb);
          const x3 = o[0];
          const y3 = o[1];
          const z3 = o[2];
          const sc = v.F / (v.F + z3);
          const at = tm.igniteAt(rank[k]);
          let delay: number;
          let a: number;
          let sz: number;
          let col: RGB;
          if (ring) {
            // Hidden where the globe stands in front; dimmed where it throws its shadow.
            const rr = Math.hypot(x3, y3);
            const occ = z3 > 0 ? smoothstep(g.rg * s * 0.9, g.rg * s * 1.06, rr) : 1;
            const pl = x3 * LD[0] + y3 * LD[1] + z3 * LD[2];
            const shade = pl < 0 && x3 * x3 + y3 * y3 + z3 * z3 - pl * pl < (g.rg * s) ** 2 ? 0.28 : 1;
            delay = 90 + 260 * aux[i];
            a = aux2[i] * occ * shade * 1.85;
            sz = sp * 0.76;
            col = aux2[i] > 1.2 ? blend(coolC[i], ICE, 0.5) : aux2[i] < 0.7 ? blend(coolC[i], COOL_A, 0.5) : coolC[i];
          } else {
            turn(o, N3[i * 3], N3[i * 3 + 1], N3[i * 3 + 2], v.cs, v.ss, v.ce, v.se, v.cb, v.sb);
            const facing = -o[2];
            const lam = Math.max(0, o[0] * LD[0] + o[1] * LD[1] + o[2] * LD[2]);
            const face = aux2[i] === 1 ? 1 : smoothstep(-0.04, 0.3, facing);
            const rim = Math.pow(1 - Math.min(1, Math.abs(facing)), 3);
            delay = 160 * (1 - lam);
            a = (1.05 + 1.15 * Math.pow(lam, 1.2) + 0.8 * rim) * face;
            sz = sp * 0.86;
            col = blend(warmC[i], lam > 0.62 ? STAR : DEEP_WARM, lam > 0.62 ? (0.3 * (lam - 0.62)) / 0.38 : (0.7 * (0.62 - lam)) / 0.62);
          }
          const lit = rm ? 1 : clamp01((t - at - delay) / 90);
          const flash = rm || t < at + delay ? 0 : Math.exp(-(t - at - delay) / 320);
          const level = lerp(GHOST, 1, lit) + 1.3 * flash + (rank[k] === W - 1 ? 0.8 * climax * big : 0.25 * climax * big);
          const shimmer = rm ? 1 : 0.94 + 0.06 * Math.cos(t * 0.0023 + d.r3[i] * 30);
          set(out, i, cx + x3 * sc, cy + y3 * sc, sz * vis(sc) * (1 + 0.22 * flash) * k1, a * level * shimmer * a1, col);
          break;
        }
        case BELT: {
          const at = tm.jewelAt(wk[i]);
          const lit = rm ? 1 : clamp01((t - at) / 70);
          const flash = rm || t < at ? 0 : Math.exp(-(t - at) / 260);
          const tw = rm ? 1 : 0.86 + 0.14 * Math.sin(t * 0.004 + d.r0[i] * 40);
          const a = (lerp(0.34, 2.3, lit) + 2.2 * flash + 0.4 * climax) * tw * (0.6 + 0.4 * aux[i]);
          set(out, i, beltXY[i * 2], beltXY[i * 2 + 1], (4.4 + 3.4 * aux[i] + 3 * flash) * k1, a * a1, blend(PALE, STAR, 0.3 * flash));
          break;
        }
        case KEY: {
          const on = rm ? 1 : ramp(t, 900, 400, smooth);
          set(out, i, coverAt[0], coverAt[1], 16 * k1, 1.6 * on * a1, PALE);
          break;
        }
        default:
          hold(out, from, i, 0);
      }
    }

    if (t >= TRAVEL_END) return;
    for (let i = 0; i < n; i++) {
      const r = role[i];
      if (r === FADE || r === SKY) continue;
      const p = rm ? ramp(t, 0, RM_AT * 1.6, smooth) : ramp(t, 60 + dl[i] * 0.75, TRAVEL_MS, smooth);
      if (p >= 1) continue;
      if (!rm && out.a[i] < 0.02) {
        hold(out, from, i, 1 - ramp(t, 120, 820, smooth));
        continue;
      }
      travel(out, from, i, p, rm, d);
    }
  }

  const heroW = F.int(f.total);
  const subOf = (b: Body) => {
    if (b.alone <= 0) return `${F.int(b.prompts)} ${b.prompts === 1 ? "prompt" : "prompts"}`;
    const h = hoursOf(b.alone);
    return `${h.v} ${h.unit} alone`;
  };

  const beat: Beat = {
    textFadeMs: TEXT_FADE,
    fill: (t, out, rm) => fill(t, out, rm),
    light(t, rm) {
      const at = tm.peak(rm);
      const top = f.ship ? POISED : PEAK;
      if (t < 700) return blendLight(before.light(rm), QUIET_LIGHT, ramp(t, 0, 700, smooth));
      const from = Math.max(700, at - PEAK_RISE);
      if (t <= at) return blendLight(QUIET_LIGHT, top, ramp(t, from, at - from, smooth));
      return blendLight(top, SETTLED, ramp(t, at, PEAK_FALL, smooth));
    },
    more: ({ hide }) => f.bodies.map((b, k) => `${hide ? `Project ${"ABCDE"[k]}` : b.name || "unnamed"}: ${subOf(b)}.`),
    text({ ctx, rm, hide, note }, local, fade) {
      const t = Math.min(local, tm.ms);
      const at = (start: number, ms = 450) => fade * ramp(t, rm ? Math.min(start, RM_AT) : start, rm ? 0 : ms, smooth);
      const shown = tm.count(t, rm);
      const hy = wide ? Col.GEO.wide.heroBase : 380;
      const [, label, support] = projectWords(f);
      if (shown >= 1) Col.hero(ctx, shape, F.int(shown), heroW, wide ? 213 : 190, ROLE.number("projects"), at((tm.Q > 0 ? tm.beltAt : tm.first) - 60, 320), hy);
      const last = Col.label(ctx, shape, label, Col.labelY(shape, hy), at(PROJECT_LABEL_AT, 500));
      Col.support(ctx, shape, support, last, at(PROJECT_LABEL_AT + 100, 500));
      f.bodies.forEach((b, k) => {
        const a = at(tm.igniteAt(rank[k]) + 80, 450);
        if (a <= 0.003) return;
        const [x] = packed.pos[k];
        const y = packed.bottom[k];
        const raw = hide ? `Project ${"ABCDE"[k]}` : b.name || "unnamed";
        const room = packed.room[k];
        const fl = T.fitLine(ctx, raw, 34, 22, 400, room);
        T.text(ctx, fl.s, x, y + LABEL_TOP + 30, { size: fl.size, weight: 400, alpha: a * (hide ? 0.8 : 1), rise: 6 });
      });
      Col.note(ctx, shape, f.cover, null, at(900, 400), note ?? null);
    },
  };
  return { beat, probe: { rank, bodyStars, jewelStars, role, packed, sp, s, keyStar } };
}

// ───────────────────────── the ziggurat

interface Cam {
  yaw: number;
  tilt: number;
  f: number;
}
interface Pose extends Cam {
  k: number;
  cx: number;
  cy: number;
}

/** World: x right, y down, z away. The camera turns by yaw about the vertical, then looks down by tilt. */
function projectInto(o: Float64Array, p: Pose, cyw: number, syw: number, ct: number, st: number, x: number, y: number, z: number) {
  const x1 = x * cyw + z * syw;
  const z1 = -x * syw + z * cyw;
  const y2 = y * ct - z1 * st;
  const z2 = y * st + z1 * ct;
  const s = p.f / (p.f + z2);
  o[0] = p.cx + p.k * x1 * s;
  o[1] = p.cy + p.k * y2 * s;
  o[2] = s;
  o[3] = z2;
}

function fitOne(samples: V3[], cam: Cam, box: Box): Pose {
  const o = new Float64Array(4);
  const base: Pose = { ...cam, k: 1, cx: 0, cy: 0 };
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const c = Math.cos(cam.yaw);
  const s = Math.sin(cam.yaw);
  const ct = Math.cos(cam.tilt);
  const st = Math.sin(cam.tilt);
  for (const [x, y, z] of samples) {
    projectInto(o, base, c, s, ct, st, x, y, z);
    x0 = Math.min(x0, o[0]);
    x1 = Math.max(x1, o[0]);
    y0 = Math.min(y0, o[1]);
    y1 = Math.max(y1, o[1]);
  }
  const [bx0, by0, bx1, by1] = box;
  const k = Math.min((bx1 - bx0) / Math.max(1, x1 - x0), (by1 - by0) / Math.max(1, y1 - y0));
  return { ...cam, k, cx: (bx0 + bx1) / 2 - (k * (x0 + x1)) / 2, cy: (by0 + by1) / 2 - (k * (y0 + y1)) / 2 };
}

interface SSite {
  role: number;
  p: V3;
  n: V3 | null;
  layer: number;
  u: number;
  q: number;
  aux: number;
  prefs: Pool[];
}
interface Path {
  at(u: number, o: Float64Array): void;
  len: number;
}
interface Monument {
  sites: SSite[];
  samples: V3[];
  from: Cam;
  to: Cam;
  apex: V3;
  /** The path each test pulse races along. */
  pulsePaths: Path[];
  bridges: Path[];
}

/** How many lights each counter gets in the ziggurat: more with the count, never one per unit. */
const jewelsFor = (v: number) => (v > 0 ? clamp(Math.round(4 * Math.log10(1 + v) + Math.sqrt(v) / 6), 2, 36) : 0);
const bridgesFor = (v: number) => (v > 0 ? clamp(Math.round(1.5 * Math.log10(1 + v) + Math.sqrt(v) / 8), 1, 10) : 0);
const pulsesFor = (v: number) => (v > 0 ? clamp(Math.round(2 * Math.log10(1 + v) + Math.sqrt(v) / 10), 2, 24) : 0);
const PULSE_BEADS = 8;
/** A commit's jewel: a bright core with four short arms, as a four-point star. */
const SPARKLE: [number, number, number][] = [[0, 0, 1], ...[0, 1, 2, 3].flatMap((m): [number, number, number][] => [1, 2].map((r): [number, number, number] => [Math.cos((m * TAU) / 4) * 6 * r, Math.sin((m * TAU) / 4) * 6 * r, r === 1 ? 0.62 : 0.34]))];

function polyPath(pts: V3[]): Path {
  const cum = [0];
  for (let q = 1; q < pts.length; q++) cum.push(cum[q - 1] + Math.hypot(pts[q][0] - pts[q - 1][0], pts[q][1] - pts[q - 1][1], pts[q][2] - pts[q - 1][2]));
  const len = cum[cum.length - 1];
  return {
    len,
    at(u, o) {
      const target = clamp01(u) * len;
      let lo = 0;
      let hi = cum.length - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (cum[mid] <= target) lo = mid;
        else hi = mid;
      }
      const w = (target - cum[lo]) / Math.max(1e-9, cum[hi] - cum[lo]);
      o[0] = lerp(pts[lo][0], pts[hi][0], w);
      o[1] = lerp(pts[lo][1], pts[hi][1], w);
      o[2] = lerp(pts[lo][2], pts[hi][2], w);
    },
  };
}

function bezier(a: V3, c: V3, b: V3, steps = 48): V3[] {
  const out: V3[] = [];
  for (let q = 0; q <= steps; q++) {
    const t = q / steps;
    const m = 1 - t;
    out.push([m * m * a[0] + 2 * m * t * c[0] + t * t * b[0], m * m * a[1] + 2 * m * t * c[1] + t * t * b[1], m * m * a[2] + 2 * m * t * c[2] + t * t * b[2]]);
  }
  return out;
}

function beadsAlong(path: Path, step: number, from = 0, to = 1): number[] {
  const m = Math.max(1, Math.round(((to - from) * path.len) / step));
  return Array.from({ length: m + 1 }, (_, q) => lerp(from, to, q / m));
}

/**
 * Five square courses, seen from above at three-quarters. Files edited are the crystal faces of the two courses' sides you
 * see, a dotted lattice; commits crown every terrace's rim in ivory, bottom course first, up to the summit's jewel; pull
 * requests leap from one terrace to one two courses up as ice bridges, out over the faces; test runs race along the
 * terraces' rims in mint.
 */
function stepZiggurat(f: Facts, sp: number): Monument {
  const LV = 5;
  const A0 = 430;
  const SHRINK = 0.168;
  const H = 120;
  const has = (key: Row["key"]) => f.rows.findIndex((r) => r.key === key);
  const lc = has("commitsByAgents");
  const lp = has("pullRequestsOpened");
  const lt = has("testRuns");
  const lf = has("filesEdited");
  const half = (j: number) => A0 * (1 - SHRINK * j);
  const sites: SSite[] = [];
  const o = new Float64Array(3);
  // The faces the camera sees (front, then right) and the two it never does.
  const faces: { n: V3; at: (w: number, y: number, a: number) => V3 }[] = [
    { n: [0, 0, -1], at: (w, y, a) => [lerp(-a, a, w), y, -a] },
    { n: [1, 0, 0], at: (w, y, a) => [a, y, lerp(-a, a, w)] },
    { n: [0, 0, 1], at: (w, y, a) => [lerp(a, -a, w), y, a] },
    { n: [-1, 0, 0], at: (w, y, a) => [-a, y, lerp(a, -a, w)] },
  ];
  /** A course's rim, front-left corner round by the front and right edges: the part of it you see. */
  const seenRim = (j: number, y: number) => {
    const a = half(j);
    return polyPath([
      [-a, y, -a],
      [a, y, -a],
      [a, y, a],
    ]);
  };
  if (lf >= 0) {
    const rows = Math.max(2, Math.round(H / (sp * 1.3)));
    for (let j = 0; j < LV; j++) {
      const a = half(j);
      const cols = Math.max(3, Math.round((2 * a) / (sp * 1.3)));
      for (let r = 0; r < rows; r++) {
        const y = -(j * H + ((r + 0.5) * H) / rows);
        for (let fi = 0; fi < 2; fi++) {
          const fc = faces[fi];
          for (let c = 0; c < cols; c++) {
            const w = (c + 0.5 + (r % 2 ? 0.25 : -0.25)) / cols;
            sites.push({ role: LATT, p: fc.at(w, y, a), n: fc.n, layer: lf, u: (j + (r + 0.5) / rows) / LV, q: fi, aux: 0.78, prefs: COOL_FIRST });
          }
        }
        // The near corner, where the two faces meet: a brighter ridge.
        sites.push({ role: LATT, p: [a, y, -a], n: null, layer: lf, u: (j + (r + 0.5) / rows) / LV, q: 4, aux: 1.15, prefs: COOL_FIRST });
      }
    }
  }
  const rims = Array.from({ length: LV }, (_, j) => seenRim(j, -(j + 1) * H));
  if (lc >= 0) {
    const rimLen = rims.reduce((a, p) => a + p.len, 0);
    let before = 0;
    rims.forEach((path, j) => {
      for (const v of beadsAlong(path, sp * 1.2)) {
        path.at(v, o);
        sites.push({ role: TRUNK, p: [o[0], o[1], o[2]], n: null, layer: lc, u: (before + v * path.len) / rimLen, q: -1, aux: 0, prefs: PALE_FIRST });
      }
      // The two rim edges you never see, faint, so each terrace still closes.
      const a = half(j);
      for (const [p0, p1] of [
        [
          [a, a],
          [-a, a],
        ],
        [
          [-a, a],
          [-a, -a],
        ],
      ] as [number, number][][]) {
        const m = Math.max(2, Math.round((2 * a) / (sp * 2.2)));
        for (let q = 1; q < m; q++) sites.push({ role: TRUNK, p: [lerp(p0[0], p1[0], q / m), -(j + 1) * H, lerp(p0[1], p1[1], q / m)], n: null, layer: lc, u: (before + path.len) / rimLen, q: -1, aux: 1, prefs: PALE_FIRST });
      }
      before += path.len;
    });
    const J = jewelsFor(f.rows[lc].v);
    for (let q = 0; q < J; q++) {
      const u = (q + 0.5) / J;
      let target = u * rimLen;
      let j = 0;
      while (j < LV - 1 && target > rims[j].len) {
        target -= rims[j].len;
        j++;
      }
      rims[j].at(target / rims[j].len, o);
      for (const [dx, dy, w] of SPARKLE) sites.push({ role: JEWEL, p: [o[0] + dx, o[1] - 2 + dy, o[2]], n: null, layer: lc, u, q, aux: w, prefs: WARM_FIRST });
    }
  }
  const apex: V3 = [0, -LV * H - 40, 0];
  if (lc >= 0) for (const [dx, dy, w] of SPARKLE) sites.push({ role: APEX, p: [apex[0] + dx * 1.5, apex[1] + dy * 1.5, 0], n: null, layer: lc, u: 1, q: 0, aux: w, prefs: WARM_FIRST });
  const bridges: Path[] = [];
  if (lp >= 0) {
    const nA = bridgesFor(f.rows[lp].v);
    for (let a = 0; a < nA; a++) {
      const j0 = a % (LV - 2);
      const fi = Math.floor(a / (LV - 2)) % 2 ? 1 : 0;
      const w = 0.18 + 0.64 * ((a * 0.618 + 0.21 * fi) % 1);
      const fc = faces[fi];
      const p0 = fc.at(w, -(j0 + 1) * H, half(j0));
      const p1 = fc.at(lerp(0.5, w, (1 - SHRINK * (j0 + 2)) / (1 - SHRINK * j0)), -(j0 + 3) * H, half(j0 + 2));
      const out = 80 + 26 * (a % 3);
      const mid: V3 = [(p0[0] + p1[0]) / 2 + fc.n[0] * out, (p0[1] + p1[1]) / 2 - 30, (p0[2] + p1[2]) / 2 + fc.n[2] * out];
      const path = polyPath(bezier(p0, mid, p1));
      bridges.push(path);
      for (const v of beadsAlong(path, sp * 1.05)) {
        path.at(v, o);
        sites.push({ role: BRIDGE, p: [o[0], o[1], o[2]], n: null, layer: lp, u: v, q: a, aux: v < 0.02 || v > 0.98 ? 1 : 0, prefs: COOL_FIRST });
      }
    }
  }
  const pulsePaths: Path[] = [];
  if (lt >= 0) {
    const P = pulsesFor(f.rows[lt].v);
    for (let b = 0; b < P; b++) {
      const path = bridges.length && b % 5 === 4 ? bridges[b % bridges.length] : seenRim(b % LV, -((b % LV) + 1) * H - 3);
      pulsePaths.push(path);
      for (let j = 0; j < PULSE_BEADS; j++) sites.push({ role: PULSE, p: [0, 0, 0], n: null, layer: lt, u: b / P, q: b, aux: j, prefs: COOL_FIRST });
    }
  }
  for (let g = 0; g < 6; g++) sites.push({ role: FLARE, p: apex, n: null, layer: -1, u: 1, q: g, aux: 0, prefs: LATER });
  const samples: V3[] = [];
  for (let j = 0; j <= LV; j++) {
    const a = half(Math.min(j, LV - 1));
    for (const [x, z] of [
      [-a, -a],
      [a, -a],
      [a, a],
      [-a, a],
    ])
      samples.push([x, -j * H, z]);
  }
  samples.push([apex[0], apex[1] - 20, apex[2]]);
  for (const b of bridges)
    for (let q = 0; q <= 10; q++) {
      b.at(q / 10, o);
      samples.push([o[0], o[1], o[2]]);
    }
  return { sites, samples, from: { yaw: 0.5, tilt: 0.42, f: 2600 }, to: { yaw: 0.7, tilt: 0.38, f: 2600 }, apex, pulsePaths, bridges };
}

/** The ziggurat's box. In portrait it stops `lift` higher, over counters that rose clear of a long foot. */
function shipBox(shape: Shape, lift: number): Box {
  return shape === "wide" ? [930, 120, 1850, 1000] : [60, 320, 1020, 1290 - lift];
}

/** A counter's centre and baseline: two centred cells either side of the column's middle, raised by `lift`. */
function counterAt(shape: Shape, k: number, lift: number): [number, number] {
  return shape === "wide" ? [Col.GEO.wide.cx + (k % 2 ? 175 : -175), 470 + Math.floor(k / 2) * 230 - lift] : [k % 2 ? 770 : 310, 1420 + Math.floor(k / 2) * 190 - lift];
}

/** How far the counters rise so their last labels keep clear of the foot with a scene note above it. */
function counterLift(shape: Shape, f: Facts): number {
  const labels = counterAt(shape, Math.max(0, f.rows.length - 1), 0)[1] + 50 + 26 * 0.22;
  return Math.max(0, Math.ceil(labels + 16 - Col.noteTop(shape, f.shipCover, 0, f.honesty, true)));
}

/** The counter's key star: just before its centred label. */
function counterStar(shape: Shape, k: number, label: string, lift: number): [number, number] {
  const [x, y] = counterAt(shape, k, lift);
  return [x + 11 - measure(label, 26) / 2 - 16, y + 41];
}

function shipBeat(d: Data, f: Facts, tm: ShipTiming, shape: Shape, before: Before, k1: number, a1: number) {
  const n = d.n;
  const wide = shape === "wide";
  const [, FH] = FRAMES[shape];
  const seen = makeBuf(n);
  before.fill(seen, false);
  const cls = classify(d, seen, FH);
  const keysN = f.rows.length + (f.shipCover ? 1 : 0);
  const budget = Math.max(300, n - cls.skyCount - keysN - 24);
  let geo = stepZiggurat(f, 8.2);
  const { sites, sp } = withBudget((sp) => (geo = stepZiggurat(f, sp)).sites, 8.2, budget);
  const lift = counterLift(shape, f);
  const box = shipBox(shape, lift);
  const a = fitOne(geo.samples, geo.from, box);
  const b = fitOne(geo.samples, geo.to, box);
  const pose = (t: number, rm: boolean): Pose => {
    const p = rm ? 1 : easeInOutSine(clamp01(t / tm.ms));
    return { yaw: lerp(a.yaw, b.yaw, p), tilt: lerp(a.tilt, b.tilt, p), f: lerp(a.f, b.f, p), k: lerp(a.k, b.k, p), cx: lerp(a.cx, b.cx, p), cy: lerp(a.cy, b.cy, p) };
  };

  const { grab, taken } = grabber(n, cls.pools);
  const role = new Uint8Array(n);
  const site = new Int32Array(n).fill(-1);
  const layerStars: number[][] = f.rows.map(() => []);
  const sx = new Float32Array(sites.length);
  {
    const c = Math.cos(a.yaw);
    const s = Math.sin(a.yaw);
    const ct = Math.cos(a.tilt);
    const st = Math.sin(a.tilt);
    const at = new Float64Array(4);
    sites.forEach((q, k) => {
      projectInto(at, a, c, s, ct, st, q.p[0], q.p[1], q.p[2]);
      sx[k] = q.role === PULSE ? (box[0] + box[2]) / 2 : at[0];
    });
  }
  const order = sites.map((_, q) => q).sort((p, q) => sx[p] - sx[q] || p - q);
  for (const q of order) {
    const st = sites[q];
    const i = grab(st.prefs);
    if (i < 0) break;
    role[i] = st.role;
    site[i] = q;
    if (st.layer >= 0) layerStars[st.layer].push(i);
  }
  const keys: number[] = [];
  for (let k = 0; k < keysN; k++) {
    const i = grab(PALE_FIRST);
    if (i < 0) break;
    role[i] = KEY;
    site[i] = k;
    keys.push(i);
  }
  for (let i = 0; i < n; i++) if (!taken[i]) role[i] = cls.sky[i] ? SKY : FADE;
  const coverAt = coverStar(shape, f.shipCover, f.honesty);

  const from = makeBuf(n);
  let reduced: boolean | undefined;
  const o = new Float64Array(4);
  const w3 = new Float64Array(3);
  const latticeC: RGB[] = [];
  for (let i = 0; i < n; i++) latticeC.push(mix(COOL_A, mix(COOL_A, COOL_B, 0.35), d.r2[i]));
  const tint: RGB = [0, 0, 0];
  const blend = (x: RGB, y: RGB, t: number): RGB => {
    tint[0] = x[0] + (y[0] - x[0]) * t;
    tint[1] = x[1] + (y[1] - x[1]) * t;
    tint[2] = x[2] + (y[2] - x[2]) * t;
    return tint;
  };
  const set = (out: Buf, i: number, x: number, y: number, sz: number, al: number, c: RGB) => {
    out.x[i] = x;
    out.y[i] = y;
    out.s[i] = sz;
    out.a[i] = al;
    out.r[i] = c[0];
    out.g[i] = c[1];
    out.b[i] = c[2];
  };
  const nPulse = geo.pulsePaths.length;
  const travelDl = new Float32Array(n);
  {
    const c = Math.cos(a.yaw);
    const s = Math.sin(a.yaw);
    const ct = Math.cos(a.tilt);
    const st = Math.sin(a.tilt);
    for (let i = 0; i < n; i++) {
      if (site[i] < 0 || role[i] === KEY) continue;
      const p = sites[site[i]].p;
      projectInto(o, a, c, s, ct, st, p[0], p[1], p[2]);
      travelDl[i] = 40 + 560 * clamp01((o[0] - box[0]) / (box[2] - box[0])) + 120 * d.r0[i];
    }
  }

  function fill(tIn: number, out: Buf, rm: boolean) {
    if (reduced !== rm) {
      before.fill(from, rm);
      reduced = rm;
    }
    if (tIn <= 0) {
      copyPoints(out, from);
      return;
    }
    const t = Math.min(tIn, tm.ms);
    const P = pose(t, rm);
    const cyw = Math.cos(P.yaw);
    const syw = Math.sin(P.yaw);
    const ct = Math.cos(P.tilt);
    const st = Math.sin(P.tilt);
    const pk = tm.peak(rm);
    const climax = t >= pk - 90 ? Math.exp(-(t - pk + 90) / (rm ? 250 : 650)) : 0;
    const prog = f.rows.map((_, k) => tm.progress(k, t, rm));
    const ghost = (k: number) => (rm ? 0 : GHOST * 0.8) * (1 - prog[k]);
    const run = tm.pulseClock(t);
    projectInto(o, P, cyw, syw, ct, st, geo.apex[0], geo.apex[1], geo.apex[2]);
    const apexX = o[0];
    const apexY = o[1];
    const apexS = o[2];

    for (let i = 0; i < n; i++) {
      const R = role[i];
      if (R === FADE) {
        hold(out, from, i, 1 - ramp(t, 120, 820, smooth));
        continue;
      }
      if (R === SKY) {
        hold(out, from, i, 1);
        if (!rm) out.x[i] = from.x[i] + t * 0.003 * (0.4 + d.r3[i]);
        continue;
      }
      if (R === KEY) {
        const k = site[i];
        if (k < f.rows.length) {
          const [x, y] = counterStar(shape, k, f.rows[k].label, lift);
          const on = rm ? 1 : ramp(t, tm.startAt(k) - 150, 400, smooth);
          set(out, i, x, y, 15 * k1, 2.1 * on * a1, f.rows[k].c);
        } else {
          const on = rm ? 1 : ramp(t, 900, 400, smooth);
          set(out, i, coverAt[0], coverAt[1], 16 * k1, 1.6 * on * a1, PALE);
        }
        continue;
      }
      const S = sites[site[i]];
      if (R === FLARE) {
        const ang = (S.q / 6) * TAU + Math.PI / 6;
        const reach = (16 + 22 * climax) * vis(apexS);
        const on = Number(t >= pk - 90);
        set(out, i, apexX + Math.cos(ang) * reach, apexY + Math.sin(ang) * reach, (4.8 + 2.2 * climax) * k1, on * (0.25 + 2.2 * climax) * a1, FLARE_C);
        continue;
      }
      const k = S.layer;
      const p = prog[k];
      if (R === PULSE) {
        const bq = S.q;
        const path = geo.pulsePaths[bq];
        const spawn = (bq + 1) / Math.max(1, nPulse);
        const alive = rm ? 1 : smooth(clamp01((p - spawn + 0.12) / 0.12));
        const speed = 1 / (1500 + 500 * ((bq * 0.37) % 1));
        // Each bead loops on its own, fading out at the path's end and in at its start, so no bead ever jumps back lit.
        const u = fract(S.u + (rm ? 0.13 : run * speed) - S.aux * (10 / Math.max(200, path.len)));
        const edge = Math.max(0, Math.min(1, u / 0.04, (1 - u) / 0.04));
        path.at(u, w3);
        projectInto(o, P, cyw, syw, ct, st, w3[0], w3[1], w3[2]);
        const tail = 1 - S.aux / PULSE_BEADS;
        const al = alive * edge * (0.3 + 3.1 * tail * tail + 0.3 * climax);
        set(out, i, o[0], o[1], sp * (0.52 + 0.5 * tail) * vis(o[2]) * k1, al * a1, blend(MINT, STAR, 0.35 * tail * tail));
        continue;
      }
      projectInto(o, P, cyw, syw, ct, st, S.p[0], S.p[1], S.p[2]);
      const x = o[0];
      const y = o[1];
      const sc = o[2];
      let al = 0;
      let sz = sp * 0.7;
      let col: RGB = INK;
      const fog = clamp(1.1 - o[3] / 2600, 0.6, 1.25);
      if (R === LATT) {
        const on = rm ? 1 : smooth(clamp01((p - S.u * 0.86) / 0.14));
        const flash = rm ? 0 : Math.exp(-Math.abs(p - S.u * 0.86 - 0.07) * 16) * (1 - Number(p >= 1) * clamp01((t - tm.startAt(k) - tm.COUNT) / 500));
        let face = 1;
        let lam = 0.5;
        if (S.n) {
          const nx1 = S.n[0] * cyw + S.n[2] * syw;
          const nz1 = -S.n[0] * syw + S.n[2] * cyw;
          const ny2 = S.n[1] * ct - nz1 * st;
          const nz2 = S.n[1] * st + nz1 * ct;
          face = 0.06 + 0.94 * smoothstep(-0.05, 0.3, -nz2);
          lam = Math.max(0, nx1 * LD[0] + ny2 * LD[1] + nz2 * LD[2]);
        }
        al = (ghost(k) + on * ((0.75 + 0.9 * lam) * S.aux + 1.2 * flash)) * face + 0.4 * climax * on;
        sz = sp * (0.6 + 0.16 * S.aux);
        col = blend(latticeC[i], ICE, 0.5 * flash);
      } else if (R === TRUNK) {
        const on = rm ? 1 : smooth(clamp01((p - S.u) / 0.05));
        const far = S.aux === 1 ? 0.22 : 1;
        al = (ghost(k) * 0.8 + on * 1.55 + 0.35 * climax * on) * far;
        sz = sp * (S.aux === 1 ? 0.5 : 0.6);
        col = IVORY;
      } else if (R === JEWEL || R === APEX) {
        const need = R === APEX ? 0.97 : S.u * 0.96;
        const on = rm ? 1 : clamp01((p - need) / 0.03);
        const lightAt = rm ? Infinity : tm.startAt(k) + tm.COUNT * invEaseOut(need);
        const flash = rm || t < lightAt ? 0 : Math.exp(-(t - lightAt) / 300);
        al = ghost(k) * 0.6 + on * (S.aux * (R === APEX ? 3.2 : 3) + 2.2 * flash * S.aux) + climax * on * (R === APEX ? 1.8 : 0.6);
        sz = sp * (S.aux === 1 ? (R === APEX ? 1.3 : 1.12) : 0.5 + 0.2 * S.aux) * (1 + 0.3 * flash);
        col = blend(IVORY, STAR, 0.45 * S.aux + 0.4 * flash);
      } else if (R === BRIDGE) {
        const nA = geo.bridges.length;
        const draw = rm ? 1 : clamp01((p - S.q / nA) * nA);
        const on = rm ? draw : smooth(clamp01((draw - S.u) / 0.06));
        const landing = draw >= 1 && S.aux === 1 ? 1 : 0;
        al = ghost(k) * 0.7 + on * (2.1 + 1.4 * S.aux * landing) + 0.4 * climax * on;
        sz = sp * (0.8 + 0.4 * S.aux);
        col = blend(PR_C, ICE, 0.35 + 0.4 * S.aux);
      }
      const shimmer = rm ? 1 : 0.94 + 0.06 * Math.cos(t * 0.0021 + d.r3[i] * 30);
      set(out, i, x, y, sz * vis(sc) * k1, al * fog * shimmer * a1, col);
    }

    if (t >= TRAVEL_END - 300) return;
    for (let i = 0; i < n; i++) {
      const r = role[i];
      if (r === FADE || r === SKY) continue;
      const pp = rm ? ramp(t, 0, RM_AT * 1.6, smooth) : ramp(t, 60 + travelDl[i] * 0.7, TRAVEL_MS, smooth);
      if (pp >= 1) continue;
      if (!rm && out.a[i] < 0.02) {
        hold(out, from, i, 1 - ramp(t, 120, 820, smooth));
        continue;
      }
      travel(out, from, i, pp, rm, d);
    }
  }

  const fmt = (r: Row, x: number) => (r.v >= 1e6 ? millions(x) : F.int(x));
  const beat: Beat = {
    textFadeMs: TEXT_FADE,
    fill: (t, out, rm) => fill(t, out, rm),
    light(t, rm) {
      const at = tm.peak(rm);
      if (t < 600) return blendLight(before.light(rm), QUIET_LIGHT, ramp(t, 0, 600, smooth));
      const fromT = Math.max(600, at - PEAK_RISE);
      if (t <= at) return blendLight(QUIET_LIGHT, PEAK, ramp(t, fromT, at - fromT, smooth));
      return blendLight(PEAK, SETTLED, ramp(t, at, PEAK_FALL, smooth));
    },
    text({ ctx, rm, stateFacts, note }, local, fade) {
      const t = Math.min(local, tm.ms);
      const at = (start: number, ms = 450) => fade * ramp(t, rm ? Math.min(start, RM_AT) : start, rm ? 0 : ms, smooth);
      Col.label(ctx, shape, "What your agents shipped.", wide ? 250 : 220, at(450, 500));
      f.rows.forEach((r, k) => {
        const [x, y] = counterAt(shape, k, lift);
        const al = at(tm.startAt(k) - 60, 360);
        if (al <= 0.003) return;
        const p = tm.progress(k, t, rm);
        const widest = r.v >= 1e6 ? millions(r.v) : F.int(r.v);
        const size = Math.max(64, Math.min(110, T.fitSize(ctx, widest, 110, wide ? 340 : 420, 280)));
        // A counter never reads 0: it starts on its first unit (or its first tenth of a million).
        const value = rm || p >= 1 ? r.v : Math.max(r.v >= 1e6 ? 1e5 : 1, Math.round(r.v * p));
        if (r.v < 1e6) stateFacts?.(`shipping.${r.key}`);
        const w = T.numberWidth(ctx, widest, size, 280);
        T.number(ctx, rm || p >= 1 ? widest : fmt(r, value), x - w / 2, y, { size, weight: 280, align: "left", alpha: al, color: ROLE.number(r.key) });
        T.text(ctx, r.label, x + 11, y + 50, { size: 26, weight: 400, align: "center", alpha: al * 0.66 });
      });
      Col.note(ctx, shape, f.shipCover, f.honesty, at(900, 400), note ?? null);
    },
  };
  return { beat, probe: { role, site, sites, layerStars, keys, sp, pose } };
}

/** A count in millions as it climbs: "0.4M", "1.2M", "12.3M", landing on F.shortCompact's own form. */
function millions(x: number): string {
  if (x >= 1e6) return F.shortCompact(x);
  return `${(x / 1e6).toFixed(1)}M`;
}

/** The time fraction at which easeOutCubic reaches `p`. */
function invEaseOut(p: number) {
  return 1 - Math.cbrt(1 - clamp01(p));
}

// ───────────────────────── type

// ───────────────────────── shared

function hold(out: Buf, src: Buf, i: number, a: number) {
  out.x[i] = src.x[i];
  out.y[i] = src.y[i];
  out.s[i] = src.s[i];
  out.a[i] = src.a[i] * a;
  out.r[i] = src.r[i];
  out.g[i] = src.g[i];
  out.b[i] = src.b[i];
}

function travel(out: Buf, src: Buf, i: number, p: number, rm: boolean, d: Data) {
  if (p >= 1) return;
  if (rm) {
    // Nothing moves: each star fades where it was and lights where it goes, at its own moment, so the frame never goes dark.
    const sw = 0.25 + 0.5 * d.r0[i];
    if (p < sw) hold(out, src, i, 1 - p / sw);
    else out.a[i] *= (p - sw) / (1 - sw);
    return;
  }
  const dx = out.x[i] - src.x[i];
  const dy = out.y[i] - src.y[i];
  const bend = 0.12 * Math.sin(Math.PI * p) * (0.5 + 0.5 * d.r1[i]);
  out.x[i] = src.x[i] + p * dx - dy * bend;
  out.y[i] = src.y[i] + p * dy + dx * bend;
  out.s[i] = lerp(src.s[i], out.s[i], p);
  // A star that was dark gathers its light only as it lands, so the flight carries what was lit and no dust.
  out.a[i] = src.a[i] < 0.05 ? out.a[i] * p * p * p : lerp(src.a[i], out.a[i], p) * (1 + 0.35 * Math.sin(Math.PI * p));
  out.r[i] = lerp(src.r[i], out.r[i], p);
  out.g[i] = lerp(src.g[i], out.g[i], p);
  out.b[i] = lerp(src.b[i], out.b[i], p);
}

function smoothstep(e0: number, e1: number, x: number) {
  return smooth(clamp01((x - e0) / (e1 - e0)));
}

function fract(x: number) {
  return x - Math.floor(x);
}

function norm3(x: number, y: number, z: number): V3 {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}
