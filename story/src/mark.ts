/**
 * The person's constellation, shared with render-native (`src/mark.rs`), which must give the same
 * stars and lines for the same recap; `test/mark.test.ts` and the Rust test hold both to one golden file.
 *
 * Stars are up to 14 of the peak day's sessions: the deepest chain of sessions starting sessions,
 * then the sessions working at the peak, the ones with the most descendants and the longest runs,
 * each with its parent. A session started by another sits off its parent; the rest stand round a
 * ring by start order and time of day, further out the longer they ran. Lines are the parent
 * links, then a minimum spanning tree, then two short loops. With fewer than 6 sessions the stars
 * are the busiest days, and with fewer than 3 busy days the busiest hours of the week. A hash of
 * the fleet and the year turns the mark and nudges every star, so different recaps never share one.
 *
 * Only integer arithmetic and IEEE +, -, *, / and sqrt are used, with trigonometry done by
 * polynomial, so JavaScript engines and Rust agree to the bit; the result is rounded to a grid.
 */
import type { Recap } from "../../schema/recap";

/** Grid units per unit; every star is an integer in [-GRID, GRID], the larger side spanning the whole range. */
export const GRID = 10000;
const MAX_STARS = 14;
const MIN_SESSIONS = 6;
const MAX_SESSIONS = 500;
const CAP = 1e12;
const SEP = 1000;
const DIRS: [number, number][] = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
const TAU = 6.283185307179586;

export interface Mark {
  from: "fleet" | "days" | "week";
  /** x right, y down, on the grid. */
  stars: [number, number][];
  /** 0 to GRID: the session's length, or the day's or hour's volume. */
  weight: number[];
  /** Index in `fleet.peakDay.sessions` each star stands for, or -1. */
  body: number[];
  /** [lower, higher] star indices, in drawing order. */
  edges: [number, number][];
  /** The person's own star: their earliest session, or the busiest day or hour. */
  root: number;
}

const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(Math.floor(v), CAP) : 0);

function sinT(turns: number): number {
  let t = turns - Math.floor(turns);
  if (t > 0.5) t -= 1;
  if (t > 0.25) t = 0.5 - t;
  else if (t < -0.25) t = -0.5 - t;
  const x = t * TAU;
  const x2 = x * x;
  return x * (1 + x2 * (-1 / 6 + x2 * (1 / 120 + x2 * (-1 / 5040 + x2 * (1 / 362880 + x2 * (-1 / 39916800 + x2 * (1 / 6227020800 + x2 * (-1 / 1307674368000))))))));
}
const cosT = (turns: number) => sinT(turns + 0.25);

function fnv(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

function unit(h: number, k: number): number {
  let x = (h ^ Math.imul(k, 0x9e3779b1)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0;
  return (x >>> 8) / 16777216;
}

function civil(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * ((m + 9) % 12) + 2) / 5) + d - 1;
  return era * 146097 + yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy - 719468;
}

function dayOf(s: unknown): number | null {
  const m = typeof s === "string" ? /^(\d{4})-(\d{2})-(\d{2})/.exec(s) : null;
  if (!m) return null;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? civil(y, mo, d) : null;
}

function minuteOf(s: unknown, base: number): number | null {
  const day = dayOf(s);
  const c = typeof s === "string" ? /^.{10}T(\d{2}):(\d{2})/.exec(s) : null;
  return day === null || !c ? null : (day - base) * 1440 + +c[1] * 60 + +c[2];
}

interface Session {
  s: number;
  e: number;
  parent: number;
  depth: number;
  agent: boolean;
  sub: boolean;
  person: boolean;
}

function sessionsOf(R: Recap, base: number): Session[] {
  const raw = Array.isArray(R?.fleet?.peakDay?.sessions) ? R.fleet.peakDay.sessions.slice(0, MAX_SESSIONS) : [];
  const n = raw.length;
  const S: Session[] = raw.map((x, k) => {
    const s = minuteOf(x?.start, base) ?? 0;
    let e = minuteOf(x?.end, base) ?? s + 1;
    if (e <= s) e = s + 1;
    const p = x?.parent;
    const parent = typeof p === "number" && Number.isInteger(p) && p >= 0 && p < n && p !== k ? p : -1;
    return { s, e, parent, depth: 1, agent: x?.startedBy === "agent" || x?.kind === "subagent", sub: x?.kind === "subagent", person: x?.startedBy === "person" };
  });
  const cyclic = S.map((x) => {
    let p = x.parent;
    for (let g = 0; p >= 0 && g <= n; g++) p = S[p].parent;
    return p >= 0;
  });
  S.forEach((x, k) => cyclic[k] && (x.parent = -1));
  for (const x of S) for (let p = x.parent; p >= 0; p = S[p].parent) x.depth++;
  return S;
}

function peakSet(R: Recap, S: Session[], base: number): Uint8Array {
  const peak = new Uint8Array(S.length);
  const ids = R?.fleet?.peakParallel?.sessionIds as unknown;
  if (Array.isArray(ids)) {
    for (const v of ids) if (typeof v === "number" && Number.isInteger(v) && v >= 0 && v < S.length) peak[v] = 1;
  } else {
    const at = minuteOf(R?.fleet?.peakParallel?.at, base);
    if (at !== null) S.forEach((x, k) => x.s <= at && at < x.e && (peak[k] = 1));
  }
  return peak;
}

interface Raw {
  from: Mark["from"];
  pts: [number, number][];
  weight: number[];
  body: number[];
  links: [number, number][];
  root: number;
}

function fromFleet(S: Session[], peak: Uint8Array, h: number): Raw {
  const n = S.length;
  const kids = new Array<number>(n).fill(0);
  for (const x of S) for (let p = x.parent; p >= 0; p = S[p].parent) kids[p]++;
  let leaf = -1;
  S.forEach((x, k) => x.parent >= 0 && (leaf < 0 || x.depth > S[leaf].depth) && (leaf = k));
  const chain = new Uint8Array(n);
  if (leaf >= 0) for (let k = leaf; k >= 0; k = S[k].parent) chain[k] = 1;
  const maxDur = Math.max(1, ...S.map((x) => x.e - x.s));
  const score = S.map((x, k) => chain[k] * 3000 + peak[k] * 600 + kids[k] * 120 + (x.e - x.s) + (x.parent < 0 ? 60 : 0));
  const order = S.map((_, k) => k).sort((a, b) => score[b] - score[a] || a - b);
  const chosen = new Uint8Array(n);
  let size = 0;
  for (const k of order) {
    if (size >= MAX_STARS) break;
    if (!chosen[k]) (chosen[k] = 1), size++;
    const p = S[k].parent;
    if (p >= 0 && !chosen[p] && size < MAX_STARS) (chosen[p] = 1), size++;
  }
  const body = S.map((_, k) => k).filter((k) => chosen[k]);
  const vOf = new Int32Array(n).fill(-1);
  body.forEach((k, v) => (vOf[k] = v));
  const inMark = (k: number) => S[k].parent >= 0 && vOf[S[k].parent] >= 0;
  const roots = body.filter((k) => !inMark(k)).sort((a, b) => S[a].s - S[b].s || a - b);
  const rank = new Int32Array(n);
  roots.forEach((k, r) => (rank[k] = r));
  const pos = new Map<number, [number, number]>();
  const place = (k: number): [number, number] => {
    const known = pos.get(k);
    if (known) return known;
    const x = S[k];
    let p: [number, number];
    if (inMark(k)) {
      const [px, py] = place(x.parent);
      const a = (x.s - S[x.parent].s) / 240 + unit(h, k) * 0.22;
      const dist = 0.3 + 0.05 * Math.min(4, x.depth) + 0.1 * ((x.e - x.s) / maxDur);
      p = [px + cosT(a) * dist, py + sinT(a) * dist];
    } else {
      const day = (((x.s % 1440) + 1440) % 1440) / 1440;
      const a = ((rank[k] + 0.5) / roots.length) * 0.8 + day * 0.35 - 0.25;
      const rad = 0.3 + 0.7 * Math.sqrt((x.e - x.s) / maxDur);
      p = [cosT(a) * rad, sinT(a) * rad];
    }
    pos.set(k, p);
    return p;
  };
  const links: [number, number][] = [];
  body.forEach((k, v) => inMark(k) && links.push([vOf[S[k].parent], v]));
  const people = body.filter((k) => S[k].person && !S[k].sub);
  const first = (list: number[]) => list.reduce((a, k) => (a < 0 || S[k].s < S[a].s ? k : a), -1);
  const rootSession = people.length ? first(people) : first(roots);
  return {
    from: "fleet",
    pts: body.map(place),
    weight: body.map((k) => Math.sqrt((S[k].e - S[k].s) / maxDur)),
    body,
    links,
    root: rootSession >= 0 ? vOf[rootSession] : 0,
  };
}

function fromDays(dayW: number[], R: Recap, h: number): Raw {
  const top = dayW.map((w, k) => ({ k, w })).filter((d) => d.w > 0).sort((a, b) => b.w - a.w || a.k - b.k).slice(0, 9);
  if (top.length >= 3) {
    const nd = dayW.length;
    return {
      from: "days",
      pts: top.map(({ k, w }) => {
        const a = (k + 0.5) / nd - 0.25;
        const rad = 0.35 + 0.65 * Math.sqrt(w / top[0].w);
        return [cosT(a) * rad, sinT(a) * rad];
      }),
      weight: top.map(({ w }) => Math.sqrt(w / top[0].w)),
      body: top.map(() => -1),
      links: [],
      root: 0,
    };
  }
  const grid = R?.rhythm?.promptsByWeekdayHour;
  const cells: { w: number; hr: number; v: number }[] = [];
  if (Array.isArray(grid))
    for (let w = 0; w < Math.min(7, grid.length); w++) {
      const row = grid[w];
      if (Array.isArray(row)) for (let hr = 0; hr < Math.min(24, row.length); hr++) if (count(row[hr]) > 0) cells.push({ w, hr, v: count(row[hr]) });
    }
  cells.sort((a, b) => b.v - a.v || a.w - b.w || a.hr - b.hr);
  const chosen = cells.slice(0, 6);
  const pts: [number, number][] = chosen.map((c) => {
    const a = c.hr / 24 - 0.25;
    const rad = 0.35 + (c.w / 6) * 0.65;
    return [cosT(a) * rad, sinT(a) * rad];
  });
  const weight = chosen.map((c) => Math.sqrt(c.v / chosen[0].v));
  for (let k = pts.length; k < 3; k++) {
    const a = unit(h, k + 11);
    pts.push([cosT(a) * (0.4 + 0.6 * unit(h, k + 31)), sinT(a) * (0.4 + 0.6 * unit(h, k + 41))]);
    weight.push(0.3);
  }
  return { from: "week", pts, weight, body: pts.map(() => -1), links: [], root: 0 };
}

export function buildMark(R: Recap): Mark {
  const base = dayOf(R?.fleet?.peakDay?.date) ?? dayOf(R?.period?.to) ?? 0;
  const S = sessionsOf(R, base);
  const pbd = Array.isArray(R?.rhythm?.promptsByDay) ? R.rhythm.promptsByDay : [];
  const awd = Array.isArray(R?.agentWork?.byDay) ? R.agentWork.byDay : [];
  const dayW = Array.from({ length: Math.max(pbd.length, awd.length) }, (_, k) => count(awd[k]?.minutes) + count(pbd[k]?.prompts) * 5);
  const at = minuteOf(R?.fleet?.peakParallel?.at, base);
  const h = fnv(
    [
      base,
      count(R?.fleet?.peakParallel?.sessions),
      at ?? -1,
      count(R?.totals?.prompts),
      count(R?.totals?.sessions),
      count(R?.agentWork?.minutes),
      count(R?.agentWork?.minutesAlone),
      ...S.map((x) => `${x.s},${x.e},${x.parent},${+x.agent}${+x.sub}${+x.person}`),
      dayW.join(","),
    ].join(";"),
  );
  const raw = S.length >= MIN_SESSIONS ? fromFleet(S, peakSet(R, S, base), h) : fromDays(dayW, R, h);

  const c = cosT(unit(h, 1));
  const s = sinT(unit(h, 1));
  const q: [number, number][] = [];
  raw.pts.forEach(([x, y], v) => {
    const jx = (unit(h, 2 * v + 3) - 0.5) * 0.12;
    const jy = (unit(h, 2 * v + 4) - 0.5) * 0.12;
    let qx = Math.floor((x * c - y * s + jx) * GRID + 0.5);
    let qy = Math.floor((x * s + y * c + jy) * GRID + 0.5);
    for (let t = 0; t < 64 && q.some(([ux, uy]) => (ux - qx) * (ux - qx) + (uy - qy) * (uy - qy) < SEP * SEP); t++) {
      const [dx, dy] = DIRS[(v + t) % 8];
      qx += dx * SEP;
      qy += dy * SEP;
    }
    q.push([qx, qy]);
  });
  const xs = q.map((p) => p[0]);
  const ys = q.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const span = Math.max(x1 - x0, y1 - y0, 1);
  const stars = q.map(([x, y]) => [Math.floor(((2 * x - x0 - x1) * GRID) / span + 0.5), Math.floor(((2 * y - y0 - y1) * GRID) / span + 0.5)] as [number, number]);

  const nv = stars.length;
  const dist2 = (p: [number, number], r: [number, number]) => (p[0] - r[0]) * (p[0] - r[0]) + (p[1] - r[1]) * (p[1] - r[1]);
  const group = stars.map((_, k) => k);
  const find = (k: number): number => (group[k] === k ? k : (group[k] = find(group[k])));
  const edges: [number, number][] = [];
  const have = new Set<number>();
  const add = (a: number, b: number) => {
    const [lo, hi] = a < b ? [a, b] : [b, a];
    edges.push([lo, hi]);
    have.add(lo * nv + hi);
    group[find(lo)] = find(hi);
  };
  for (const [a, b] of raw.links) add(a, b);
  const pairs: [number, number, number][] = [];
  for (let a = 0; a < nv; a++) for (let b = a + 1; b < nv; b++) pairs.push([dist2(stars[a], stars[b]), a, b]);
  pairs.sort((p, r) => p[0] - r[0] || p[1] - r[1] || p[2] - r[2]);
  for (const [, a, b] of pairs) if (find(a) !== find(b)) add(a, b);
  if (nv >= 5) {
    let loops = 0;
    for (const [, a, b] of pairs) {
      if (loops >= 2) break;
      if (have.has(a * nv + b)) continue;
      add(a, b);
      loops++;
    }
  }
  return { from: raw.from, stars, weight: raw.weight.map((w) => Math.floor(w * GRID + 0.5)), body: raw.body, edges, root: raw.root };
}

/** One line of the golden file; render-native's `wywo-render marks` writes the same bytes. */
export function markJson(name: string, m: Mark): string {
  const stars = m.stars.map(([x, y], k) => `[${x},${y},${m.weight[k]},${m.body[k]}]`).join(",");
  const edges = m.edges.map(([a, b]) => `[${a},${b}]`).join(",");
  return `{"name":${JSON.stringify(name)},"from":"${m.from}","root":${m.root},"stars":[${stars}],"edges":[${edges}]}`;
}
