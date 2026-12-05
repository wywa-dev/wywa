import type { Recap } from "../../schema/recap";
import { clockOf, dayNumber } from "./format";
import { buildMark, GRID, type Mark } from "./mark";
import { hashString, rng } from "./util";

const TAU = Math.PI * 2;

export interface Session {
  s: number;
  e: number;
  /** Started by an agent, a harness or a script: so every subagent, and every session with a known parent. */
  agent: boolean;
  /** Started by a script: a batch, cron or eval run (`startedBy: "script"`), never one an agent or the person started. */
  script: boolean;
  /** Neither the person, an agent nor a script is on record as starting it. */
  unknown: boolean;
  sub: boolean;
  parent: number;
  depth: number;
}

export interface Fleet {
  sessions: Session[];
  lanes: number[];
  laneCount: number;
  spanA: number;
  spanB: number;
  peakMin: number;
  peak: number;
  /** Running maximum of sessions at once, per minute from spanA. */
  runningMax: Int32Array;
  /** The sessions working at the peak: the recap's own `sessionIds` where it records them, else those at the peak's instant. */
  atPeak: number[];
  chain: number[];
  moons: number;
  roots: number[];
  rootRank: Int32Array;
  moonIndex: Int32Array;
  phase: Float32Array;
}

const minuteOf = (iso: string, base: number) => {
  const c = clockOf(iso);
  return (dayNumber(iso.slice(0, 10)) - base) * 1440 + c.h * 60 + c.m;
};
/** The minute with its seconds, so two sessions in the same minute can be told apart. */
const instantOf = (iso: string, base: number) => minuteOf(iso, base) + Number(/T\d{2}:\d{2}:(\d{2}(?:\.\d+)?)/.exec(iso)?.[1] ?? 0) / 60;

export function buildFleet(R: Recap): Fleet {
  const raw = Array.isArray(R.fleet?.peakDay?.sessions) ? R.fleet.peakDay.sessions.slice(0, 500) : [];
  const base = dayNumber(R.fleet?.peakDay?.date || R.period?.to || "2026-01-01");
  const exact = raw.map((x) => {
    const a = instantOf(x.start, base);
    const b = instantOf(x.end, base);
    return Number.isFinite(a) ? [a, Math.max(Number.isFinite(b) ? b : a, a + 1e-6)] : [0, 1e-6];
  });
  const sessions: Session[] = raw.map((x) => {
    const s = Number.isFinite(minuteOf(x.start, base)) ? minuteOf(x.start, base) : 0;
    let e = Number.isFinite(minuteOf(x.end, base)) ? minuteOf(x.end, base) : s + 1;
    if (e <= s) e = s + 1;
    const parent = typeof x.parent === "number" && x.parent >= 0 && x.parent < raw.length && x.parent !== x.id ? x.parent : -1;
    const agent = x.startedBy === "agent" || x.kind === "subagent" || parent >= 0;
    const script = !agent && (x.startedBy as string) === "script";
    return { s, e, agent, script, unknown: !agent && !script && x.startedBy !== "person", sub: x.kind === "subagent", parent, depth: 1 };
  });
  const depthOf = (k: number, guard = 0): number => (guard > sessions.length || sessions[k].parent < 0 ? 1 : 1 + depthOf(sessions[k].parent, guard + 1));
  sessions.forEach((x, k) => (x.depth = depthOf(k)));
  sessions.forEach((x, k) => {
    if (x.depth > sessions.length) x.parent = -1;
    if (x.parent >= 0 && sessions[x.parent].parent === k) x.parent = -1;
  });

  // Lanes by exact instants: a session takes the first lane whose last session ended at or before it starts.
  const order = sessions.map((_, k) => k).sort((a, b) => exact[a][0] - exact[b][0] || exact[a][1] - exact[b][1] || a - b);
  const laneEnd: number[] = [];
  const lanes = new Array(sessions.length).fill(0);
  for (const k of order) {
    let l = laneEnd.findIndex((e) => e <= exact[k][0]);
    if (l < 0) {
      l = laneEnd.length;
      laneEnd.push(-Infinity);
    }
    laneEnd[l] = Math.max(laneEnd[l], exact[k][1]);
    lanes[k] = l;
  }
  const spanA = sessions.length ? Math.max(-720, Math.min(...sessions.map((x) => x.s)) - 20) : 480;
  const spanB = sessions.length ? Math.min(2160, Math.max(...sessions.map((x) => x.e)) + 20) : 1080;
  // Sessions at once, from their exact instants: an end comes before a start at the same instant.
  const events = exact.flatMap(([a, b]) => [[a, 1], [b, -1]] as [number, number][]).sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const runningMax = new Int32Array(spanB - spanA + 1);
  let cur = 0;
  let peak = 0;
  let peakAt = spanA;
  let next = 0;
  for (let k = 0; k <= spanB - spanA; k++) {
    for (; next < events.length && Math.floor(events[next][0]) <= spanA + k; next++) {
      cur += events[next][1];
      if (cur > peak) [peak, peakAt] = [cur, events[next][0]];
    }
    runningMax[k] = peak;
  }
  const recorded = R.fleet?.peakParallel?.at ? instantOf(R.fleet.peakParallel.at, base) : NaN;
  if (Number.isFinite(recorded) && recorded >= spanA && recorded <= spanB) peakAt = recorded;
  const peakMin = Math.floor(peakAt);
  const byId = new Map(raw.map((x, k) => [x.id, k]));
  const ids = R.fleet?.peakParallel?.sessionIds;
  const named = Array.isArray(ids) ? [...new Set(ids.map((v) => byId.get(v) ?? -1).filter((k) => k >= 0))].sort((a, b) => a - b) : [];
  const atPeak = named.length ? named : exact.map(([a, b], k) => (a <= peakAt && peakAt < b ? k : -1)).filter((k) => k >= 0);

  let leaf = -1;
  sessions.forEach((x, k) => {
    if (x.parent >= 0 && (leaf < 0 || x.depth > sessions[leaf].depth)) leaf = k;
  });
  const chain: number[] = [];
  for (let k = leaf; k >= 0 && chain.length <= sessions.length; k = sessions[k].parent) chain.unshift(k);

  const roots = order.filter((k) => sessions[k].parent < 0);
  const rootRank = new Int32Array(sessions.length);
  roots.forEach((k, r) => (rootRank[k] = r));
  const moonIndex = new Int32Array(sessions.length);
  const seen: Record<number, number> = {};
  for (const k of order) {
    const p = sessions[k].parent;
    if (p >= 0) moonIndex[k] = seen[p] = (seen[p] ?? -1) + 1;
  }
  const r = rng(hashString(`${R.fleet?.peakDay?.date}|${sessions.length}`));
  const phase = new Float32Array(sessions.length);
  for (let k = 0; k < sessions.length; k++) phase[k] = r() * TAU;
  return {
    sessions,
    lanes,
    laneCount: Math.max(1, laneEnd.length),
    spanA,
    spanB,
    peakMin,
    peak,
    runningMax,
    atPeak,
    chain: chain.length > 1 ? chain : [],
    moons: sessions.filter((x) => x.parent >= 0).length,
    roots,
    rootRank,
    moonIndex,
    phase,
  };
}

/** Where each body is at time `t` (seconds): roots orbit the person, moons orbit their parent. */
export function orbitPositions(f: Fleet, cx: number, cy: number, rIn: number, rOut: number, t: number, outX: Float32Array, outY: Float32Array): void {
  const n = f.sessions.length;
  const nr = Math.max(1, f.roots.length);
  const done = new Uint8Array(n);
  const tilt = -0.18;
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  const place = (k: number, guard: number): void => {
    if (done[k]) return;
    const x = f.sessions[k];
    if (x.parent < 0 || guard > 12) {
      const rank = f.rootRank[k];
      const R = nr > 1 ? rIn + ((rOut - rIn) * rank) / (nr - 1) : (rIn + rOut) / 2;
      const w = 0.16 * Math.pow(160 / R, 1.5);
      const a = (rank * 2.399963 + f.phase[k]) + t * w;
      const ex = Math.cos(a) * R;
      const ey = Math.sin(a) * R * 0.62;
      outX[k] = cx + ex * ct - ey * st;
      outY[k] = cy + ex * st + ey * ct;
    } else {
      place(x.parent, guard + 1);
      const m = f.moonIndex[k];
      const rr = 22 + 9 * (m % 5) + 4 * Math.min(4, x.depth);
      const a = f.phase[k] + t * (0.5 + 0.11 * (m % 3));
      outX[k] = outX[x.parent] + Math.cos(a) * rr;
      outY[k] = outY[x.parent] + Math.sin(a) * rr * 0.72;
    }
    done[k] = 1;
  };
  for (let k = 0; k < n; k++) place(k, 0);
}

export interface Figure {
  /** In a unit box centred on the origin, x right and y down, the larger side spanning -0.5 to 0.5. */
  verts: [number, number][];
  edges: [number, number][];
  /** 0 to 1 per vertex: its session's length, or its day's or hour's volume. */
  weight: number[];
  /** Body index each vertex stands for, or -1 when the mark comes from days or hours. */
  body: number[];
  /** The person's own star. */
  root: number;
  from: Mark["from"];
  signature: string;
}

/** The person's constellation, as `mark.ts` builds it for both renderers. */
export function buildFigure(R: Recap): Figure {
  const m = buildMark(R);
  return {
    verts: m.stars.map(([x, y]) => [x / GRID / 2, y / GRID / 2]),
    edges: m.edges,
    weight: m.weight.map((w) => w / GRID),
    body: m.body,
    root: m.root,
    from: m.from,
    signature: `${m.from}|${m.stars.map(([x, y]) => `${x},${y}`).join(" ")}|${m.edges.map(([a, b]) => `${a}-${b}`).join(" ")}`,
  };
}

export interface Placement {
  vx: [number, number][];
  px: Float32Array;
  py: Float32Array;
}

/** Vertices in stage pixels, and `n` positions spread along the edges for the points that draw them. */
export function placeFigure(fig: Figure, cx: number, cy: number, size: number, n: number, seed: number): Placement {
  const rnd = rng(seed);
  const vx = fig.verts.map(([x, y]) => [cx + x * size, cy + y * size] as [number, number]);
  const segs = fig.edges.map(([a, b]) => ({ a: vx[a], b: vx[b], len: Math.hypot(vx[b][0] - vx[a][0], vx[b][1] - vx[a][1]) }));
  const total = segs.reduce((p, s) => p + s.len, 0) || 1;
  const px = new Float32Array(n);
  const py = new Float32Array(n);
  let si = 0;
  let acc = 0;
  for (let j = 0; j < n; j++) {
    const dd = ((j + rnd()) / Math.max(1, n)) * total;
    while (si < segs.length - 1 && acc + segs[si].len < dd) {
      acc += segs[si].len;
      si++;
    }
    const sg = segs[si];
    if (!sg) {
      px[j] = cx;
      py[j] = cy;
      continue;
    }
    const f2 = Math.min(1, Math.max(0, (dd - acc) / Math.max(1e-6, sg.len)));
    const u = rnd();
    const v = rnd();
    const g = Math.sqrt(-2 * Math.log(Math.max(1e-6, u))) * Math.cos(TAU * v);
    const g2 = Math.sqrt(-2 * Math.log(Math.max(1e-6, u))) * Math.sin(TAU * v);
    const halo = rnd() < 0.08;
    px[j] = sg.a[0] + (sg.b[0] - sg.a[0]) * f2 + g * (halo ? 12 : 2);
    py[j] = sg.a[1] + (sg.b[1] - sg.a[1]) * f2 + g2 * (halo ? 12 : 2);
  }
  return { vx, px, py };
}
