import { COL, FRAMES, agentHoursLine, beatIncluded, capped, lanesLegend, lanesLine, makeBuf, moonsLines, rulesVoices, sparseBoost, unlinkedLine, voicesLine, type Beat, type Buf, type Context, type Env, type Light, type Shape } from "../beats";
import * as F from "../format";
import { C_COOL, C_DIM, C_INK, C_WARM, COOL_A, COOL_B, ROLE, WARM_A, WARM_B, hex, mix, type RGB } from "../palette";
import * as T from "../type";
import { clamp, clamp01, easeInOutSine, lerp, ramp, smooth } from "../util";
import { blendLight, copyPoints, lightAtEnd, type PlannedBeat, type Prior } from "./plan";

const TAU = Math.PI * 2;

/**
 * 4. The fleet, the Star Armada (locked 1 December). Whatever the scene before left unspools into the busiest day's
 * lanes, a wall of star-streams in perspective; a front sweeps the day to its busiest minute, where every session then
 * running flares in one vertical chord over you. If agents started agents, the wall then folds into a tilted star
 * system and the deepest chain of delegation lights as a spiral arm, one hop at a time, the bloom.
 */
export const LANES_MS = 5200;
export const MOONS_MS = 5400;
const TRAVEL_MS = 1150;
const SWEEP_AT = 950;
const SWEEP_MS = 2350;
/** With reduced motion nothing sweeps: the day appears whole once the stars have arrived, and the chord lights. */
const RM_AT = 700;
const RM_PEAK = 1000;
const IGN_AT = 1750;
const RM_IGN = 1500;
const MORPH_MS = 1150;
const TEXT_FADE = 300;

const QUIET: Light = { exposure: 1.12, bloom: 0.92 };
/** The lanes' own flare when the moons follow: crisp, but under the scene's one peak. */
const MINOR: Light = { exposure: 1.4, bloom: 1.12 };
const PEAK: Light = { exposure: 1.8, bloom: 1.56 };
const SETTLED: Light = { exposure: 1.14, bloom: 0.94 };
const PEAK_RISE = 520;
const PEAK_FALL = 1350;

const PERSON: RGB = mix(WARM_A, COOL_B, 0.55);
const AGENT: RGB = mix(COOL_A, COOL_B, 0.3);
const UNCLEAR: RGB = mix(COOL_A, hex("#c9c1d6"), 0.6);
const MOON: RGB = mix(COOL_A, COOL_B, 0.62);
const JEWEL: RGB = mix(hex("#f4f8ff"), COOL_B, 0.22);
const SPARK: RGB = mix(WARM_A, WARM_B, 0.35);
const TICK_C: RGB = mix(COOL_A, hex("#b0aca4"), 0.55);
const KEY_C = { you: PERSON, agents: AGENT, unclear: UNCLEAR };

type Data = Context["d"];
type V3 = [number, number, number];
type Box = [x0: number, y0: number, x1: number, y1: number];

// ───────────────────────── facts

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0);
const clockText = (m: number) => {
  const mm = ((Math.round(m) % 1440) + 1440) % 1440;
  return F.hhmm(Math.floor(mm / 60), mm % 60);
};

export function readFleet(c: Context) {
  const { d, fleet: FL } = c;
  const R = d.recap;
  const S = FL.sessions;
  const peakN = num(R.fleet?.peakParallel?.sessions) || FL.peak;
  const byAgent = S.filter((x) => x.agent).length;
  const byUnknown = S.filter((x) => x.unknown).length;
  const day = R.fleet?.peakDay;
  const dayTotal = Number.isInteger(day?.total) && day!.total >= S.length ? day!.total : null;
  const isCapped = capped(S.length, dayTotal);
  const legend = lanesLegend({ you: S.length - byAgent - byUnknown, agents: byAgent, unclear: byUnknown }, dayTotal, day?.startedByPerson, day?.startedByAgents);
  const sideBySide = peakN >= 2 ? agentHoursLine(num(R.agentWork?.minutesSummed), num(R.agentWork?.minutes)) : null;
  const voicesHost: "lanes" | "moons" | null = d.coverage.none ? null : beatIncluded("moons", c) ? "moons" : "lanes";
  const many = peakN >= 2 && FL.peak >= 2;
  // The front stops at the busiest minute; with no overlap it crosses the whole day instead.
  const anchor = many ? FL.peakMin : FL.spanB;
  const active = many ? FL.atPeak : [];
  const topLane = active.reduce((m, j) => Math.max(m, FL.lanes[j]), 0);
  const peakAt = R.fleet?.peakParallel?.at;
  const pc = peakAt ? F.clockOf(peakAt) : null;
  const peakClock = pc ? F.hhmm(pc.h, pc.m) : clockText(FL.peakMin);
  const when = peakAt && /^\d{4}-\d{2}-\d{2}/.test(peakAt) ? `${F.longDate(peakAt.slice(0, 10))}, ${peakClock}` : null;
  const dayChain = FL.chain.length;
  const deepestYear = num(R.fleet?.deepestDelegation);
  const maxDepth = S.reduce((m, x) => Math.max(m, x.depth), 1);
  return {
    S, FL, peakN, many, anchor, active, topLane, byAgent, byUnknown, dayTotal, isCapped, legend, sideBySide, voicesHost,
    peakClock, when, dayChain, deepestYear, maxDepth,
    subagents: num(R.totals?.subagentSessions),
    unlinked: FL.moons === 0 ? unlinkedLine(byAgent, S.length, isCapped) : null,
    voices: R.voices,
    coverage: d.coverage.partial && !d.coverage.none ? d.coverage.label : "",
  };
}
type Facts = ReturnType<typeof readFleet>;

/** The deepest chain, honestly: the year's when that day's lit chain is shorter. */
function chainWords(f: Facts): [string, string | null] {
  const lit = f.dayChain;
  const year = Math.max(f.deepestYear, lit);
  if (lit < 2) return year > 1 ? [`Deepest chain: ${F.lowerWord(year)} agents deep.`, null] : ["No chains: every agent was started by you.", null];
  if (year > lit) return [`Deepest chain: ${F.lowerWord(year)} agents deep.`, `Lit here: that day's deepest, ${F.lowerWord(lit)} deep.`];
  return [`Deepest chain: ${F.lowerWord(lit)} agents deep.`, null];
}

function voicesText(f: Facts, sampled: Env["voices"]): string | null {
  const range = sampled ? [sampled.lowPct, sampled.highPct] : rulesVoices(f.voices);
  return range ? voicesLine(range[0], range[1]) : null;
}

// ───────────────────────── the camera

interface Cam { yaw: number; tilt: number; f: number }
interface Pose extends Cam { k: number; cx: number; cy: number }
type Proj = (x: number, y: number, z: number) => [x: number, y: number, scale: number, depth: number];

/** World: x right, y down, z away. The camera turns by yaw about the vertical, then looks down by tilt. It projects into one array it reuses, so a frame makes no garbage: read or copy the result before the next call. */
function projector(p: Pose): Proj {
  const o: ReturnType<Proj> = [0, 0, 0, 0];
  const cy = Math.cos(p.yaw), sy = Math.sin(p.yaw), ct = Math.cos(p.tilt), st = Math.sin(p.tilt);
  return (x, y, z) => {
    const x1 = x * cy + z * sy;
    const z1 = -x * sy + z * cy;
    const y2 = y * ct - z1 * st;
    const z2 = y * st + z1 * ct;
    const s = p.f / (p.f + z2);
    o[0] = p.cx + p.k * x1 * s;
    o[1] = p.cy + p.k * y2 * s;
    o[2] = s;
    o[3] = z2;
    return o;
  };
}

/** Scales and places a form so every sample, under every camera given, fills its box. */
function fitter(samples: V3[], cams: Cam[], box: Box) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const cam of cams) {
    const P = projector({ ...cam, k: 1, cx: 0, cy: 0 });
    for (const [x, y, z] of samples) {
      const [px, py] = P(x, y, z);
      x0 = Math.min(x0, px); x1 = Math.max(x1, px);
      y0 = Math.min(y0, py); y1 = Math.max(y1, py);
    }
  }
  const [bx0, by0, bx1, by1] = box;
  const k = Math.min((bx1 - bx0) / Math.max(1, x1 - x0), (by1 - by0) / Math.max(1, y1 - y0));
  const cx = (bx0 + bx1) / 2 - k * (x0 + x1) / 2;
  const cy = (by0 + by1) / 2 - k * (y0 + y1) / 2;
  return (cam: Cam): Pose => ({ ...cam, k, cx, cy });
}

// ───────────────────────── beat 1: the lanes

/**
 * The day runs left to right as a long wall seen in perspective, its far end the morning. Each lane is a stream of
 * starlight a step above the last, so the busiest hours stand tallest: the wall's outline is how many agents ran at
 * once. You sit on the ruler at the busiest minute.
 */
function armadaLanes(f: Facts, shape: Shape) {
  const { FL } = f;
  const LC = FL.laneCount;
  const span = Math.max(1, FL.spanB - FL.spanA);
  const TW = 1000;
  const gap = LC > 1 ? clamp(600 / (LC - 1), 2.6, 76) : 0;
  const RULER = 46;
  const X = (m: number) => ((m - (FL.spanA + FL.spanB) / 2) / span) * TW;
  const pos = (l: number, m: number): V3 => [X(m), -l * gap, 0];
  // With no overlap there is no chord: you sit where the day's first session sets out.
  const you: V3 = [X(f.many ? f.anchor : FL.spanA + 20), RULER, 0];
  const camera = (t: number, rm: boolean): Cam => {
    const enter = rm ? 1 : ramp(t, 0, 2800, smooth);
    return { yaw: lerp(0.52, 0.38, enter), tilt: 0.08, f: 1000 };
  };
  const box: Box = shape === "wide" ? [985, 175, 1830, 895] : [60, 740, 1020, 1430];
  const samples: V3[] = [you, [X(FL.spanA), RULER, 0], [X(FL.spanB), RULER, 0]];
  for (const l of [0, LC - 1]) for (const m of [FL.spanA, FL.spanB]) samples.push(pos(l, m));
  const fit = fitter(samples, [camera(LANES_MS, false)], box);
  return {
    pose: (t: number, rm: boolean) => fit(camera(t, rm)),
    pos,
    /** A lane's place across the day and down the wall, apart, for the stars drawn every frame. */
    x: X,
    y: (l: number) => -l * gap,
    /** A bead on the day's ruler at minute m. */
    tick: (m: number): V3 => [X(m), RULER, 0],
    you,
    /** The chord's stem, from its foot (0) to the first lane at the busiest minute (1). */
    stem: (u: number): V3 => [X(f.anchor), lerp(RULER - 12, 0, u), 0],
    /** Where the peak's time is written: over the chord's top lane. */
    chordLabel: pos(f.topLane, f.anchor),
    depth: 400,
  };
}
type Lanes = ReturnType<typeof armadaLanes>;
const TICK_LABEL_DY = 46;
const YOU_LABEL_DY = 46;
const CHORD_LABEL_DY = -38;

// ───────────────────────── beat 2: the moons

function crowding(groups: number[][], n: number, room: number) {
  const out = new Float32Array(n).fill(1);
  for (const g of groups) for (const k of g) out[k] = clamp(Math.sqrt(room / Math.max(1, g.length)), 0.5, 1);
  return out;
}

function sessionOrder(f: Facts) {
  const S = f.S;
  const kids: number[][] = S.map(() => []);
  S.forEach((x, k) => { if (x.parent >= 0) kids[x.parent].push(k); });
  for (const list of kids) list.sort((a, b) => S[a].s - S[b].s || a - b);
  const byDepth = S.map((_, k) => k).sort((a, b) => S[a].depth - S[b].depth || S[a].s - S[b].s || a - b);
  return { kids, byDepth };
}

function rotateAll(body: Float32Array, a: number) {
  const c = Math.cos(a), s = Math.sin(a);
  for (let j = 0; j < body.length; j += 3) {
    const x = body[j], z = body[j + 2];
    body[j] = x * c - z * s;
    body[j + 2] = x * s + z * c;
  }
}

/**
 * A tilted star system. You at the centre; the sessions nobody on record started ring you in a few orbits, morning
 * inside, evening out. Every agent-started session circles the agent that started it, close in, as a moon does. The
 * deepest chain alone breaks out: a spiral arm of agents, each started by the last, sweeping out of the disc and rising
 * a little at every hop.
 */
function orbitalMoons(f: Facts, shape: Shape) {
  const { S, FL } = f;
  const roots = FL.roots;
  const NR = Math.max(1, roots.length);
  const K = clamp(Math.round(Math.sqrt(NR / 5)), 1, 5);
  const ringR = (q: number) => (K === 1 ? 300 : lerp(200, 470, q / (K - 1)));
  const base = new Float32Array(S.length * 3);
  const per = Array.from({ length: K }, (_, q) => roots.filter((_, r) => Math.min(K - 1, Math.floor((r * K) / NR)) === q));
  per.forEach((list, q) => list.forEach((k, i) => {
    const a = ((i + 0.5 * (q % 2)) / list.length) * TAU + q * 0.61;
    base[k * 3] = ringR(q) * Math.cos(a);
    base[k * 3 + 2] = ringR(q) * Math.sin(a);
  }));
  const { kids, byDepth } = sessionOrder(f);
  const chain = FL.chain;
  const onArm = new Uint8Array(S.length);
  chain.forEach((k) => (onArm[k] = 1));
  // The arm: from the chain's first agent, out and round, past the outer orbit.
  if (chain.length >= 2) {
    const c0 = chain[0];
    const a0 = Math.atan2(base[c0 * 3 + 2], base[c0 * 3]);
    const r0 = Math.hypot(base[c0 * 3], base[c0 * 3 + 2]);
    const L = chain.length;
    const turn = clamp(2.5 / (L - 1), 0.26, 0.75);
    const reach = ringR(K - 1) + 150;
    chain.forEach((k, q) => {
      if (q === 0) return;
      const u = q / (L - 1);
      const r = lerp(r0, reach, Math.pow(u, 0.85));
      const a = a0 + turn * q;
      base[k * 3] = r * Math.cos(a);
      base[k * 3 + 1] = -16 * q;
      base[k * 3 + 2] = r * Math.sin(a);
    });
  }
  // Moons: each at its own distance from the agent that started it, its own phase, all circling the same way.
  const orbit = new Float32Array(S.length);
  const phase = new Float32Array(S.length);
  for (const p of byDepth) {
    let m = 0;
    for (const k of kids[p]) {
      if (onArm[k]) continue;
      orbit[k] = (S[k].depth > 2 ? 20 : 30) + 9 * (m % 3);
      phase[k] = m * 2.39996 + FL.phase[k];
      m++;
    }
  }
  // Turn the system so the arm reaches toward you, to the front and right.
  const leaf = chain.at(-1);
  const spin = leaf !== undefined ? -Math.PI / 2 + 0.5 - Math.atan2(base[leaf * 3 + 2], base[leaf * 3]) : 0;
  rotateAll(base, spin);
  const pos = new Float32Array(S.length * 3);
  /** Every session's body in the world at time t: moons circle the agent that started them. */
  const frame = (t: number, rm: boolean) => {
    const w = rm ? 0 : t * 0.00055;
    for (const k of byDepth) {
      const p = S[k].parent;
      if (p < 0 || onArm[k]) {
        pos[k * 3] = base[k * 3]; pos[k * 3 + 1] = base[k * 3 + 1]; pos[k * 3 + 2] = base[k * 3 + 2];
        continue;
      }
      const a = phase[k] + spin + w * (S[k].depth > 2 ? 1.4 : 1);
      pos[k * 3] = pos[p * 3] + orbit[k] * Math.cos(a);
      pos[k * 3 + 1] = pos[p * 3 + 1] - 8;
      pos[k * 3 + 2] = pos[p * 3 + 2] + orbit[k] * Math.sin(a);
    }
    return pos;
  };
  frame(0, true);
  /** Beads along the orbits. */
  const paths: V3[] = [];
  for (let q = 0; q < K; q++) {
    if (!per[q].length) continue;
    const r = ringR(q), count = Math.round((TAU * r) / 13);
    for (let b = 0; b < count; b++) paths.push([r * Math.cos((b / count) * TAU), 0, r * Math.sin((b / count) * TAU)]);
  }
  const at = (j: number): V3 => [base[j * 3], base[j * 3 + 1], base[j * 3 + 2]];
  /** A bead on each moon's link to the agent that started it. */
  const links: { j: number; u: number }[] = [];
  S.forEach((x, j) => { if (x.parent >= 0 && !onArm[j]) links.push({ j, u: 0.45 }); });
  /** The deepest chain: you, then each agent in it. */
  const nodes: V3[] = [[0, 0, 0], ...chain.map(at)];
  /** A point a share u along hop k, arched a little. */
  const hop = (k: number, u: number): V3 => {
    const a = nodes[k], b = nodes[k + 1];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    return [lerp(a[0], b[0], u), lerp(a[1], b[1], u) - Math.sin(Math.PI * u) * len * 0.12, lerp(a[2], b[2], u)];
  };
  const hopLen = nodes.slice(1).map((b, k) => Math.hypot(b[0] - nodes[k][0], b[1] - nodes[k][1], b[2] - nodes[k][2]));
  const camera = (t: number, rm: boolean): Cam => ({ yaw: rm ? 0.1 : -0.05 + 0.00005 * t, tilt: 0.66, f: 1400 });
  const box: Box = shape === "wide" ? [1000, 165, 1800, 905] : [70, 720, 1010, 1440];
  const samples: V3[] = [[0, 0, 0], ...nodes, ...paths.filter((_, b) => b % 6 === 0)];
  S.forEach((_, j) => {
    const [x, y, z] = at(j);
    samples.push([x + 40, y, z + 40], [x - 40, y, z - 40]);
  });
  const fit = fitter(samples, [camera(0, false), camera(MOONS_MS / 2, false), camera(MOONS_MS, false), camera(0, true)], box);
  return {
    pose: (t: number, rm: boolean) => fit(camera(t, rm)),
    you: [0, 0, 0] as V3,
    frame, paths, links,
    linkPos: (j: number, u: number): V3 => {
      const p = S[j].parent;
      return [lerp(pos[p * 3], pos[j * 3], u), lerp(pos[p * 3 + 1], pos[j * 3 + 1], u), lerp(pos[p * 3 + 2], pos[j * 3 + 2], u)];
    },
    nodes, hop, hopLen,
    labels(P: Proj) {
      const out: { s: string; x: number; y: number; color: string; align: CanvasTextAlign; size: number; tone: number }[] = [];
      const [yx, yy] = P(0, 0, 0);
      out.push({ s: "you", x: yx, y: yy + 50, color: C_WARM, align: "center", size: 26, tone: 1.15 });
      if (chain.length >= 2) {
        const [lx, ly] = P(...nodes.at(-1)!);
        const [px, py] = P(...nodes.at(-2)!);
        const dx = lx - px, dy = ly - py, len = Math.hypot(dx, dy) || 1;
        out.push({ s: `${chain.length} deep`, x: lx + (dx / len) * 40, y: ly + (dy / len) * 30 + 9, color: C_INK, align: dx > 0 ? "left" : "right", size: 26, tone: 1 });
      }
      return out;
    },
    depth: 520,
    /** Per session, how much smaller its body is drawn where its orbit is crowded. */
    crowd: crowding(per, S.length, 60),
  };
}
type Moons = ReturnType<typeof orbitalMoons>;

// ───────────────────────── the scene

const L_FADE = 0, L_YOU = 1, L_RAY = 2, L_BOW = 3, L_BEAD = 4, L_GLINT = 5, L_CHORD = 6, L_TICK = 7, L_KEY = 8, L_SKY = 9;
const M_FADE = 0, M_YOU = 1, M_RAY = 2, M_BODY = 3, M_PATH = 4, M_LINK = 5, M_CHAIN = 6, M_HALO = 7, M_KEY = 8, M_SKY = 9, M_ABSORB = 10;
const ARMS = 4;
const RAY_STEPS = 4;
const HALO = 6;
const GLINTS = 4;

/**
 * The fleet on one recap at one shape: its beats (none when the busiest day has no sessions), the facts its lines are
 * made from, and probes the checks read.
 */
export function fleet(c: Context, shape: Shape, prior: Prior) {
  if (!beatIncluded("lanes", c)) return { plan: [] as PlannedBeat[] };
  const { d } = c;
  const f = readFleet(c);
  const origin = prior.origin;
  const lanes = armadaLanes(f, shape);
  const moons = beatIncluded("moons", c) ? orbitalMoons(f, shape) : null;
  const stars = cast(d, f, shape, lanes, moons, origin, prior.prompt);
  const layout = keyLayout(f, shape);
  const peakT = (rm: boolean) => (rm ? RM_PEAK : SWEEP_AT + SWEEP_MS);
  const chainT = chainTiming(f);

  const lanesBeat: Beat = {
    textFadeMs: TEXT_FADE,
    fill: (t, out, rm) => stars.lanes(out, Math.min(t, LANES_MS), rm, layout, !!moons),
    light(t, rm) {
      if (t < 700) return blendLight(lightAtEnd(origin, rm), QUIET, ramp(t, 0, 700, smooth));
      const top = moons ? MINOR : PEAK;
      const at = peakT(rm) + 90;
      if (t <= at) return blendLight(QUIET, top, ramp(t, at - PEAK_RISE, PEAK_RISE, smooth));
      return blendLight(top, SETTLED, ramp(t, at, PEAK_FALL, smooth));
    },
    text(env, local, fade) {
      const t = Math.min(local, LANES_MS);
      lanesLabels(env.ctx, shape, f, lanes, t, env.rm, fade);
      lanesColumn(env, shape, f, layout, t, fade);
    },
  };
  const plan: PlannedBeat[] = [{ id: "lanes", scene: "fleet", ms: LANES_MS, beat: lanesBeat }];
  if (moons) {
    const moonsBeat: Beat = {
      textFadeMs: TEXT_FADE,
      fill: (t, out, rm) => stars.moons(out, Math.min(t, MOONS_MS), rm, layout),
      light(t, rm) {
        const at = chainT.end(rm) + 90;
        if (t <= at) return blendLight(SETTLED, PEAK, ramp(t, at - PEAK_RISE, PEAK_RISE, smooth));
        return blendLight(PEAK, SETTLED, ramp(t, at, PEAK_FALL, smooth));
      },
      text(env, local, fade) {
        const t = Math.min(local, MOONS_MS);
        moonsLabels(env.ctx, shape, moons, t, env.rm, fade, chainT);
        moonsColumn(env, shape, f, t, fade, chainT);
      },
    };
    plan.push({ id: "moons", scene: "fleet", ms: MOONS_MS, beat: moonsBeat });
  }
  return {
    plan, facts: f,
    probe: {
      you: stars.you, bows: stars.bows, peakT, chainEnd: chainT.end, moons: !!moons,
      youAt: (t: number, rm = false) => lanes.pose(t, rm),
      chordBows: f.active.map((j) => stars.bows[j]),
      chainBodies: f.FL.chain.map((j) => stars.bows[j]),
    },
  };
}

function chainTiming(f: Facts) {
  const L = Math.max(1, f.dayChain);
  const step = clamp(1900 / L, 150, 420);
  return {
    step: (rm: boolean) => (rm ? 0 : step),
    start: (rm: boolean) => (rm ? RM_IGN : IGN_AT),
    end: (rm: boolean) => (rm ? RM_IGN : IGN_AT + L * step),
  };
}
type ChainTiming = ReturnType<typeof chainTiming>;

/** The front's minute: from the day's start to its busiest minute, slowing as it arrives. */
function front(f: Facts, t: number, rm: boolean) {
  const { spanA } = f.FL;
  if (rm) return t >= RM_AT ? f.anchor : spanA;
  const p = clamp01((t - SWEEP_AT) / SWEEP_MS);
  return spanA + (f.anchor - spanA) * Math.pow(smooth(p), 0.6);
}

/** The moment the running count first reaches two, as the front sweeps. */
function twoAt(f: Facts, rm: boolean) {
  if (rm) return RM_AT;
  const k = f.FL.runningMax.findIndex((v) => v >= 2);
  if (k < 0) return SWEEP_AT + SWEEP_MS;
  const m = f.FL.spanA + k;
  let lo = SWEEP_AT, hi = SWEEP_AT + SWEEP_MS;
  for (let q = 0; q < 24; q++) {
    const mid = (lo + hi) / 2;
    if (front(f, mid, false) >= m) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** Where the legend's swatch stars and the coverage star sit: measured as the type will be set. */
/** The legend's entries (each a star and its words, at `xs` and `ys`), the row the last ends on, and the coverage star. */
interface KeyLayout { stars: [number, number][]; ly: number; xs: number[]; ys: number[] }
let meter: CanvasRenderingContext2D | null | undefined;
/** A line's width before any frame is drawn, for the stars set beside it; an estimate where there is no canvas. */
function measure(str: string, size: number, weight = 400) {
  if (meter === undefined) meter = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  return meter ? T.measure(meter, str, size, weight) : str.length * size * 0.5;
}
function keyLayout(f: Facts, shape: Shape): () => KeyLayout {
  let cached: KeyLayout | undefined;
  return () => {
    if (cached) return cached;
    const wide = shape === "wide";
    const [, FH] = FRAMES[shape];
    const widths = f.legend.map((p) => measure(p.s, 28) + 30);
    // Entries run left to right and wrap to another row wherever the next would leave the column (on the wide stage) or
    // the frame; each row is centred on the portrait stage.
    const room = wide ? COL.w : 1080 - 2 * 60;
    const rows: number[][] = [];
    widths.forEach((w, q) => {
      const row = rows[rows.length - 1];
      const used = row ? row.reduce((a, k) => a + widths[k] + 36, 0) : 0;
      if (row && used + w > room) rows.push([q]);
      else if (row) row.push(q);
      else rows.push([q]);
    });
    const top = wide ? 776 : 1612;
    const xs: number[] = [];
    const ys: number[] = [];
    const stars: [number, number][] = [];
    rows.forEach((row, r) => {
      const y = top + r * 44;
      let x = wide ? COL.x : 540 - (row.reduce((a, k) => a + widths[k], 0) + (row.length - 1) * 36) / 2;
      for (const k of row) {
        xs[k] = x;
        ys[k] = y;
        stars[k] = [x + 8, y - 9];
        x += widths[k] + 36;
      }
    });
    const ly = top + Math.max(0, rows.length - 1) * 44;
    while (stars.length < 3) stars.push([-100, -100]);
    if (f.coverage) {
      if (wide) stars.push([COL.x + 6, FH - 54]);
      else stars.push([540 - measure(f.coverage, 30) / 2 - 11, 1846]);
    } else stars.push([-100, -100]);
    cached = { stars, ly, xs, ys };
    return cached;
  };
}

function cast(d: Data, f: Facts, shape: Shape, lanes: Lanes, moons: Moons | null, origin: PlannedBeat, prompt: number) {
  const n = d.n;
  const nData = d.nWarm + d.nCool;
  const [, FH] = FRAMES[shape];
  const boost = sparseBoost(nData);
  const k1 = 1 / boost.size;
  const a1 = 1 / boost.alpha;
  const { S, FL } = f;
  const span = Math.max(1, FL.spanB - FL.spanA);

  const lr = new Uint8Array(n);
  const lj = new Int32Array(n).fill(-1);
  const lm = new Float32Array(n);
  const mr = new Uint8Array(n);
  const mj = new Int32Array(n).fill(-1);
  const mu = new Float32Array(n);
  const W = new Float32Array(n * 3);
  const MW = new Float32Array(n * 3);
  const delay = new Float32Array(n);
  const mdelay = new Float32Array(n);
  const taken = new Uint8Array(n);

  // The faint sky the scene before left keeps drifting through: its stars sit at the rows they were seeded at.
  const seen = makeBuf(n);
  origin.beat.fill(origin.ms, seen, false);
  const sky = (i: number) => seen.a[i] > 0.003 && seen.a[i] < 0.6 && seen.s[i] < 5 && Math.abs(seen.y[i] - d.r1[i] * FH) < 0.5;

  // You: the warm prompt star the run left lit, or a warm star of your own when the run did not play.
  const you = prompt >= 0 && prompt < n ? prompt : d.nWarm > 0 ? Math.floor(d.nWarm / 2) : nData < n ? nData : 0;
  taken[you] = 1;
  lr[you] = L_YOU;
  mr[you] = M_YOU;
  const cool: number[] = [];
  for (let i = d.nWarm; i < nData; i++) if (!taken[i] && d.alone[i]) cool.push(i);
  for (let i = d.nWarm; i < nData; i++) if (!taken[i] && !d.alone[i]) cool.push(i);
  const dust: number[] = [];
  for (let i = n - 1; i >= nData; i--) if (!taken[i] && !sky(i)) dust.push(i);
  const warm: number[] = [];
  for (let i = 0; i < d.nWarm; i++) if (!taken[i]) warm.push(i);
  const pools = { cool, dust, warm };
  const grab = (...order: (keyof typeof pools)[]) => {
    for (const p of order) {
      while (pools[p].length) {
        const i = pools[p].shift()!;
        if (!taken[i]) { taken[i] = 1; return i; }
      }
    }
    return -1;
  };

  const rays: number[] = [];
  for (let k = 0; k < ARMS * RAY_STEPS; k++) {
    const i = grab("warm", "dust");
    if (i < 0) break;
    lr[i] = L_RAY; mr[i] = M_RAY; lj[i] = mj[i] = k;
    rays.push(i);
  }
  for (let k = 0; k < 4; k++) {
    const i = grab("dust", "warm");
    if (i < 0) break;
    lr[i] = L_KEY; lj[i] = k;
    mr[i] = k === 3 ? M_KEY : M_FADE; mj[i] = k;
  }
  // The day's ruler: a bead every few minutes, brighter on the hour.
  const tickStep = [1, 2, 3, 4, 5, 6, 10, 12, 15, 20, 30, 60].find((m) => span / m <= 170) ?? 60;
  for (let m = Math.ceil(FL.spanA / tickStep) * tickStep; m <= FL.spanB; m += tickStep) {
    const i = grab("dust", "warm");
    if (i < 0) break;
    lr[i] = L_TICK; lm[i] = m;
    W.set(lanes.tick(m), i * 3);
  }
  const bows = new Int32Array(S.length).fill(-1);
  S.forEach((_, j) => {
    const i = grab("cool", "dust", "warm");
    if (i < 0) return;
    bows[j] = i;
    lr[i] = L_BOW; lj[i] = j;
    mr[i] = M_BODY; mj[i] = j;
  });
  // How far apart the lanes stand at the busiest minute, on screen: a dense chord is beaded, a jewel every few lanes.
  const settled = projector(lanes.pose(LANES_MS, false));
  const gapPx = FL.laneCount < 2 ? 40 : Math.abs(settled(...lanes.pos(0, f.anchor))[1] - settled(...lanes.pos(1, f.anchor))[1]);
  const every = Math.max(1, Math.ceil(15 / Math.max(0.5, gapPx)));
  const jewel = (l: number) => l % every === 0 || l === f.topLane;
  for (const j of f.active) {
    if (!jewel(FL.lanes[j])) continue;
    for (let g = 0; g < GLINTS; g++) {
      const i = grab("dust", "warm");
      if (i < 0) break;
      lr[i] = L_GLINT; lj[i] = j; lm[i] = g;
    }
  }
  if (f.many) {
    for (let k = 0; k < 14; k++) {
      const i = grab("dust", "warm");
      if (i < 0) break;
      lr[i] = L_CHORD; lm[i] = -(k + 0.5) / 14;
      W.set(lanes.stem(-lm[i]), i * 3);
    }
    // Between lanes, a bead each, only where the lanes stand far enough apart to show it.
    if (gapPx >= 12) {
      for (let l = 0; l < f.topLane; l++) {
        const i = grab("dust", "warm");
        if (i < 0) break;
        lr[i] = L_CHORD; lm[i] = l + 0.5;
        W.set(lanes.pos(l + 0.5, f.anchor), i * 3);
      }
    }
  }
  // The chain's own beads and halos wait, unseen, through the lanes.
  if (moons) {
    moons.hopLen.forEach((len, k) => {
      const count = clamp(Math.round(len / 13), 6, 26);
      for (let b = 0; b < count; b++) {
        const i = grab("dust", "warm", "cool");
        if (i < 0) break;
        mr[i] = M_CHAIN; mj[i] = k; mu[i] = (b + 0.5) / count;
        MW.set(moons.hop(k, mu[i]), i * 3);
      }
    });
    for (let k = 0; k < FL.chain.length; k++) {
      for (let g = 0; g < HALO; g++) {
        const i = grab("dust", "warm", "cool");
        if (i < 0) break;
        mr[i] = M_HALO; mj[i] = k; mu[i] = g;
      }
    }
  }

  // The lanes: beads along every session, from the scene before's own stars first, a bead every few minutes.
  const left = cool.length + dust.length + warm.length;
  const budget = Math.max(0, Math.min(left - 4, 5200));
  const total = S.reduce((a, x) => a + (x.e - x.s), 0);
  const step = Math.max(span / 210, total / Math.max(1, budget));
  const beads: number[] = [];
  S.forEach((x, j) => {
    const count = Math.max(1, Math.round((x.e - x.s) / step));
    for (let k = 0; k < count; k++) {
      const i = grab("cool", "dust", "warm");
      if (i < 0) return;
      const m = x.s + ((k + 0.5) / count) * (x.e - x.s);
      lr[i] = L_BEAD; lj[i] = j; lm[i] = m;
      W.set(lanes.pos(FL.lanes[j], m), i * 3);
      delay[i] = 60 + 460 * clamp01((m - FL.spanA) / span) + 140 * d.r1[i];
      beads.push(i);
    }
  });
  // Through the fold, most beads fall into the body of their session; some become the orbits and links.
  if (moons) {
    const want = moons.paths.length + moons.links.length;
    const stride = beads.length > want ? beads.length / want : 1;
    const picked: number[] = [];
    for (let q = 0; q < want && Math.floor(q * stride) < beads.length; q++) picked.push(beads[Math.floor(q * stride)]);
    while (picked.length < want) {
      const i = grab("dust", "warm", "cool");
      if (i < 0) break;
      picked.push(i);
    }
    for (const i of beads) { mr[i] = M_ABSORB; mj[i] = lj[i]; }
    picked.forEach((i, q) => {
      if (q < moons.paths.length) {
        mr[i] = M_PATH;
        MW.set(moons.paths[q], i * 3);
        mdelay[i] = 200 + 500 * (q / Math.max(1, moons.paths.length));
      } else {
        const { j, u } = moons.links[q - moons.paths.length];
        mr[i] = M_LINK; mj[i] = j; mu[i] = u;
        mdelay[i] = 380 + 260 * (S[j].depth - 1) / Math.max(1, f.maxDepth);
      }
    });
  }
  for (let i = 0; i < n; i++) {
    if (!taken[i] && sky(i)) { lr[i] = L_SKY; mr[i] = M_SKY; }
    if (lr[i] === L_BOW) delay[i] = 80 + 300 * d.r1[i];
    if (lr[i] === L_TICK) delay[i] = 300;
    if (mr[i] === M_BODY) mdelay[i] = 60 + 170 * (S[mj[i]].depth - 1) + 180 * d.r1[i];
    if (mr[i] === M_ABSORB) mdelay[i] = 40 + 260 * d.r2[i];
  }

  const peakT = (rm: boolean) => (rm ? RM_PEAK : SWEEP_AT + SWEEP_MS);
  const from = makeBuf(n);
  let reduced: boolean | undefined;
  const lanesEnd = makeBuf(n);
  let lanesReduced: boolean | undefined;
  const colorOf = (j: number): RGB => (S[j].agent ? AGENT : S[j].unknown ? UNCLEAR : PERSON);
  const set = (out: Buf, i: number, x: number, y: number, s: number, a: number, c: RGB) => {
    out.x[i] = x; out.y[i] = y; out.s[i] = s; out.a[i] = a;
    out.r[i] = c[0]; out.g[i] = c[1]; out.b[i] = c[2];
  };
  const hold = (out: Buf, src: Buf, i: number, a: number) => {
    out.x[i] = src.x[i]; out.y[i] = src.y[i]; out.s[i] = src.s[i]; out.a[i] = src.a[i] * a;
    out.r[i] = src.r[i]; out.g[i] = src.g[i]; out.b[i] = src.b[i];
  };
  const travel = (out: Buf, src: Buf, i: number, p: number, rm: boolean) => {
    if (p >= 1) return;
    const dx = out.x[i] - src.x[i], dy = out.y[i] - src.y[i];
    const bend = rm ? 0 : 0.14 * Math.sin(Math.PI * p) * (0.5 + 0.5 * d.r1[i]);
    const at = rm ? Number(p >= 0.5) : p;
    out.x[i] = src.x[i] + at * dx - dy * bend;
    out.y[i] = src.y[i] + at * dy + dx * bend;
    out.s[i] = lerp(src.s[i], out.s[i], p);
    out.a[i] = rm ? (p < 0.5 ? src.a[i] * (1 - 2 * p) : out.a[i] * (2 * p - 1)) : lerp(src.a[i], out.a[i], p) * (1 + 0.45 * Math.sin(Math.PI * p));
    out.r[i] = lerp(src.r[i], out.r[i], p);
    out.g[i] = lerp(src.g[i], out.g[i], p);
    out.b[i] = lerp(src.b[i], out.b[i], p);
  };
  const youStar = (out: Buf, i: number, x: number, y: number, t: number, rm: boolean, pulse: number) => {
    const breathe = rm ? 1 : 1 + 0.05 * Math.sin(t * 0.0042);
    set(out, i, x, y, 46 * breathe * (1 + 0.35 * pulse) * k1, (2.7 + 1.6 * pulse) * a1, ROLE.you);
  };
  const ray = (out: Buf, i: number, x: number, y: number, reach: number, alpha: number) => {
    const arm = Math.floor(lj[i] / RAY_STEPS), stepK = (lj[i] % RAY_STEPS) + 1;
    const ang = (arm / ARMS) * TAU + Math.PI / 4;
    const gap = 11 * stepK * reach + 9;
    const fall = Math.pow(1 - (stepK - 1) / RAY_STEPS, 1.5);
    set(out, i, x + Math.cos(ang) * gap, y + Math.sin(ang) * gap, (7.5 - 0.9 * stepK) * k1, alpha * fall * a1, SPARK);
  };

  function fillLanes(out: Buf, t: number, rm: boolean, layout: () => KeyLayout, folding: boolean) {
    if (reduced !== rm) {
      origin.beat.fill(origin.ms, from, rm);
      reduced = rm;
    }
    if (t <= 0) {
      copyPoints(out, from);
      return;
    }
    const pose = lanes.pose(t, rm);
    const P = projector(pose);
    const now = front(f, t, rm);
    const pk = peakT(rm);
    const swept = t >= (rm ? RM_AT : SWEEP_AT + SWEEP_MS);
    const flash = t >= pk ? Math.exp(-(t - pk) / 460) : 0;
    const flared = rm ? Number(t >= pk) : ramp(t, pk - 60, 160, smooth);
    const develop = rm ? Number(t >= pk) : ramp(t, pk + 250, 900, smooth);
    const ghost = 0.12 * ramp(t, 250, 900, smooth);
    const lit = (z: number) => lerp(0.62, 1.22, clamp01(0.5 - z / (2 * lanes.depth)));
    const sway = rm ? 0 : t * 0.0021;
    const [yx, yy] = P(...lanes.you);
    const keys = layout();
    const keyIn = ramp(t, 1300, rm ? 0 : 500, smooth);
    /** The legend's swatches fade with the legend as the lanes fold; the coverage star stays lit, as its line does in the moons. */
    const keyAlpha = keyIn * (folding ? 1 - ramp(t, LANES_MS - TEXT_FADE, TEXT_FADE, easeInOutSine) : 1);
    const fine = clamp(gapPx / 16, 0.22, 1);
    const fineBead = clamp(gapPx / 10, 0.5, 1);

    for (let i = 0; i < n; i++) {
      switch (lr[i]) {
        case L_FADE:
          hold(out, from, i, 1 - ramp(t, 0, 520, smooth));
          continue;
        case L_SKY:
          hold(out, from, i, 1);
          if (!rm) out.x[i] = from.x[i] + t * 0.003 * (0.4 + d.r3[i]);
          continue;
        case L_YOU:
          youStar(out, i, yx, yy, t, rm, f.many ? flash : 0.5 * flash);
          break;
        case L_RAY:
          ray(out, i, yx, yy, 1 + 0.7 * flash, (1.2 + (f.many ? 1.6 : 0.8) * flash) * ramp(t, 200, 600, smooth));
          break;
        case L_KEY: {
          const [x, y] = keys.stars[lj[i]];
          const on = x > -50 ? (lj[i] === 3 ? keyIn * ramp(t, 900, rm ? 0 : 400, smooth) : keyAlpha) : 0;
          const c = lj[i] === 3 ? COOL_B : KEY_C[f.legend[lj[i]]?.key ?? "you"];
          set(out, i, x, y, 26 * k1, 2.4 * on * a1, c);
          break;
        }
        case L_TICK: {
          const [x, y, s, z] = P(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]);
          const hour = Math.round(lm[i]) % 60 === 0;
          const passed = lm[i] <= now ? 1 : 0;
          set(out, i, x, y, (hour ? 6.5 : 4.4) * Math.max(0.7, s) * k1, (hour ? 0.85 : 0.42) * (0.8 + 0.3 * passed) * lit(z) * ramp(t, 400, 700, smooth) * a1, TICK_C);
          break;
        }
        case L_BEAD: {
          const j = lj[i], m = lm[i], x = S[j];
          const [px, py, s, z] = P(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]);
          let a: number;
          if (m <= now && (m <= f.anchor || !f.many)) {
            const running = x.s <= now && now < x.e && !swept ? 1 : 0;
            a = (1.1 + 0.3 * d.r2[i]) + (rm ? 0 : running * 1.6 * Math.exp(-(now - m) / 14));
          } else if (m > f.anchor && f.many) a = ghost + develop * (0.55 + 0.15 * d.r2[i]);
          else a = ghost;
          const first = m - x.s < (x.e - x.s) / Math.max(1, Math.round((x.e - x.s) / 6)) ? 1 : 0;
          const sz = (5.2 + 1.4 * d.r3[i] * d.r3[i] + first * 1.6) * fineBead;
          set(out, i, px, py, sz * Math.max(0.65, s) * k1, a * lit(z) * (rm ? 1 : 0.92 + 0.08 * Math.cos(sway + d.r3[i] * 30)) * a1, colorOf(j));
          break;
        }
        case L_BOW: {
          const j = lj[i], x = S[j], l = FL.lanes[j];
          const atPeak = f.many && x.s <= f.anchor && f.anchor < x.e;
          let m: number, a: number, sz: number, c = colorOf(j);
          if (now < x.s) {
            const later = f.many && x.s > f.anchor;
            m = x.e;
            a = later ? develop * 0.75 : 0;
            sz = 7.5;
          } else if (now < x.e) {
            m = now;
            a = 1.55;
            sz = 10.5 * fine;
            if (atPeak && swept) {
              const big = jewel(l);
              a = big ? 1.5 + 2.2 * flash : 1.1 + 0.8 * flash;
              sz = big ? 11 * (1 + 0.75 * flash) * Math.max(0.6, fine) : 10 * fine;
              c = mix(c, JEWEL, 0.5 + 0.4 * flash);
            }
          } else {
            m = x.e;
            a = 1.05 + (f.many ? 0 : 1.8 * flash);
            sz = 8 + (f.many ? 0 : 7 * flash);
          }
          const [px, py, s, z] = P(lanes.x(m), lanes.y(l), 0);
          set(out, i, px, py, sz * (now < x.s || now >= x.e ? fineBead : 1) * Math.max(0.7, s) * k1, a * lit(z) * a1, c);
          break;
        }
        case L_GLINT: {
          const j = lj[i], g = lm[i];
          const [px, py, s] = P(lanes.x(f.anchor), lanes.y(FL.lanes[j]), 0);
          const reach = (10 + 7 * flash) * Math.max(0.75, s) * Math.max(0.6, fine);
          const ang = (g / GLINTS) * TAU + (every > 1 ? Math.PI / 4 : 0);
          set(out, i, px + Math.cos(ang) * reach, py + Math.sin(ang) * reach, 5.2 * Math.max(0.6, fine) * k1, flared * (0.42 + 1.5 * flash) * a1, JEWEL);
          break;
        }
        case L_CHORD: {
          // The stem lights first, up from you, then the beads between the lanes, bottom to top.
          const u = lm[i] < 0 ? -lm[i] * 0.25 : 0.25 + (0.75 * lm[i]) / Math.max(1, f.topLane);
          const [px, py, s, z] = P(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]);
          const rise = rm ? flared : ramp(t - pk, u * 300, 120, smooth);
          set(out, i, px, py, 4.6 * Math.max(0.7, s) * k1, rise * (0.5 + 1.4 * flash) * lit(z) * a1, mix(JEWEL, SPARK, 0.12));
          break;
        }
        default:
          hold(out, from, i, 0);
      }
    }

    // Everything the fleet takes travels in from where the scene before left it.
    if (t >= 600 + TRAVEL_MS) return;
    for (let i = 0; i < n; i++) {
      const r = lr[i];
      if (r === L_FADE || r === L_SKY) continue;
      const start = r === L_YOU || r === L_RAY ? 0 : r === L_BEAD || r === L_BOW || r === L_TICK ? delay[i] : 200;
      const ms = r === L_YOU || r === L_RAY ? 900 : TRAVEL_MS;
      travel(out, from, i, ramp(t, start, ms, smooth), rm);
    }
  }

  /** Each session's place in the deepest chain, -1 off it: filled every frame, made once. */
  const inChain = new Int32Array(S.length);
  function fillMoons(out: Buf, t: number, rm: boolean, layout: () => KeyLayout) {
    if (!moons) return;
    if (lanesReduced !== rm) {
      fillLanes(lanesEnd, LANES_MS, rm, layout, true);
      lanesReduced = rm;
    }
    if (t <= 0) {
      copyPoints(out, lanesEnd);
      return;
    }
    const pose = moons.pose(t, rm);
    const P = projector(pose);
    const body = moons.frame(t, rm);
    const lit = (z: number) => lerp(0.55, 1.25, clamp01(0.5 - z / (2 * moons.depth)));
    const [yx, yy] = P(...moons.you);
    const timing = chainTiming(f);
    const start = timing.start(rm), stepMs = timing.step(rm), end = timing.end(rm);
    const climax = t >= end ? Math.exp(-(t - end) / 520) : 0;
    const L = FL.chain.length;
    const nodeAt = (k: number) => start + (k + 1) * stepMs;
    const sway = rm ? 0 : t * 0.0021;
    const keys = layout();
    inChain.fill(-1);
    FL.chain.forEach((j, k) => (inChain[j] = k));

    for (let i = 0; i < n; i++) {
      switch (mr[i]) {
        case M_FADE:
          hold(out, lanesEnd, i, 1 - ramp(t, 0, 420, smooth));
          continue;
        case M_SKY:
          hold(out, lanesEnd, i, 1);
          if (!rm) out.x[i] = lanesEnd.x[i] + t * 0.003 * (0.4 + d.r3[i]);
          continue;
        case M_YOU:
          youStar(out, i, yx, yy, t, rm, climax * 0.6 + (t >= start && t < start + 400 ? 0.5 * Math.sin((Math.PI * (t - start)) / 400) : 0));
          break;
        case M_RAY:
          ray(out, i, yx, yy, 1 + 0.6 * climax, 1.2 + 1.2 * climax);
          break;
        case M_KEY: {
          const [x, y] = keys.stars[3];
          set(out, i, x, y, 26 * k1, x > -50 ? 2.4 * a1 : 0, COOL_B);
          break;
        }
        case M_BODY: {
          const j = mj[i], x = S[j];
          const [px, py, s, z] = P(body[j * 3], body[j * 3 + 1], body[j * 3 + 2]);
          const dur = Math.sqrt(Math.min(600, x.e - x.s) / 600);
          let sz = ((x.parent >= 0 ? 10 : 11) + 8 * dur) * moons.crowd[j];
          let a = x.parent >= 0 ? 1.5 : 1.35;
          let c: RGB = x.parent >= 0 ? MOON : colorOf(j);
          const k = inChain[j];
          if (k >= 0) {
            const age = t - nodeAt(k);
            if (age >= 0) {
              const flash = Math.exp(-age / 340);
              sz = sz * 1.35 + 9 * flash + 6 * climax;
              a = 1.8 + 2.2 * flash + 1.4 * climax;
              c = mix(c, JEWEL, 0.75);
            }
          }
          set(out, i, px, py, sz * Math.max(0.7, s) * k1, a * lit(z) * (rm ? 1 : 0.9 + 0.1 * Math.cos(sway + d.r3[i] * 30)) * a1, c);
          break;
        }
        case M_ABSORB: {
          const j = mj[i];
          const [px, py, s] = P(body[j * 3], body[j * 3 + 1], body[j * 3 + 2]);
          set(out, i, px, py, 3 * Math.max(0.7, s) * k1, 0, colorOf(j));
          break;
        }
        case M_PATH: {
          const [px, py, s, z] = P(MW[i * 3], MW[i * 3 + 1], MW[i * 3 + 2]);
          set(out, i, px, py, 4.4 * Math.max(0.7, s) * k1, 0.34 * lit(z) * a1, mix(COOL_A, COOL_B, 0.4));
          break;
        }
        case M_LINK: {
          const [px, py, s, z] = P(...moons.linkPos(mj[i], mu[i]));
          set(out, i, px, py, 4 * Math.max(0.7, s) * k1, 0.5 * lit(z) * a1, MOON);
          break;
        }
        case M_CHAIN: {
          const k = mj[i], u = mu[i];
          const [px, py, s, z] = P(MW[i * 3], MW[i * 3 + 1], MW[i * 3 + 2]);
          const reach = rm ? (t >= start ? 2 : -1) : (t - (start + k * stepMs)) / stepMs;
          const on = reach >= u ? 1 : 0;
          const spark = rm ? 0 : on * Math.exp(-Math.max(0, reach - u) * 5);
          const a = on * (1 + 1.8 * spark + 0.8 * climax);
          set(out, i, px, py, (4.4 + 3 * spark) * Math.max(0.7, s) * k1, a * lit(z) * a1, mix(JEWEL, SPARK, 0.15 * spark));
          break;
        }
        case M_HALO: {
          const k = mj[i], g = mu[i];
          const j = FL.chain[k];
          const [px, py, s] = P(body[j * 3], body[j * 3 + 1], body[j * 3 + 2]);
          const age = t - nodeAt(k);
          const flash = age >= 0 ? Math.exp(-age / 340) : 0;
          const ang = (g / HALO) * TAU + 0.26;
          const reach = (15 + 6 * flash + 4 * climax) * Math.max(0.75, s);
          const a = age >= 0 ? (0.6 + 1.4 * flash + 0.9 * climax) * (k === L - 1 ? 1.2 : 1) : 0;
          set(out, i, px + Math.cos(ang) * reach, py + Math.sin(ang) * reach, 6 * k1, a * a1, JEWEL);
          break;
        }
        default:
          hold(out, lanesEnd, i, 0);
      }
    }

    // The fold: from the lanes' last frame, every star finds its place in the system.
    if (t >= 1400 + MORPH_MS) return;
    for (let i = 0; i < n; i++) {
      const r = mr[i];
      if (r === M_FADE || r === M_SKY || r === M_CHAIN || r === M_HALO || r === M_KEY) continue;
      const startMs = r === M_YOU || r === M_RAY ? 0 : mdelay[i];
      travel(out, lanesEnd, i, ramp(t, startMs, r === M_YOU || r === M_RAY ? 950 : MORPH_MS, smooth), rm);
    }
  }

  return { you, bows, rays, lanes: fillLanes, moons: fillMoons };
}

// ───────────────────────── type

function labelAt(ctx: CanvasRenderingContext2D, shape: Shape, text: string, x: number, y: number, style: T.TextStyle) {
  const [FW, FH] = FRAMES[shape];
  const w = T.measure(ctx, text, style.size, style.weight);
  const align = style.align ?? "center";
  const left = align === "right" ? x - w : align === "left" ? x : x - w / 2;
  const lo = shape === "wide" ? COL.x + COL.w + 40 : 48;
  const shift = clamp(left, lo, FW - 48 - w) - left;
  T.text(ctx, text, x + shift, clamp(y, 48 + style.size, FH - 60), style);
}

function lanesLabels(ctx: CanvasRenderingContext2D, shape: Shape, f: Facts, lanes: Lanes, t: number, rm: boolean, fade: number) {
  const pose = lanes.pose(t, rm);
  const P = projector(pose);
  const { FL } = f;
  const [yx, yy] = P(...lanes.you);
  const youA = fade * 1.15 * ramp(t, rm ? 400 : 850, rm ? 0 : 450, smooth);
  labelAt(ctx, shape, "you", yx, yy + YOU_LABEL_DY, { size: 26, weight: 500, color: C_WARM, align: "center", alpha: Math.min(1, youA) * 0.95 });
  // The day's hours, spaced so no two labels crowd, each written once.
  const tickA = fade * 0.62 * ramp(t, 700, rm ? 0 : 600, smooth);
  const pk = rm ? RM_PEAK : SWEEP_AT + SWEEP_MS;
  const chordA = f.many ? fade * ramp(t, pk - 80, rm ? 0 : 360, smooth) : 0;
  const peakPlace: [number, number] | null = f.many ? (() => {
    const [cx, cy] = P(...lanes.chordLabel);
    return [cx, cy + CHORD_LABEL_DY];
  })() : null;
  const said = new Set<string>();
  const step = hourStep(f, lanes, P);
  const placed: [number, number][] = [];
  for (let m = Math.ceil(FL.spanA / step) * step; m <= FL.spanB; m += step) {
    const s = clockText(m);
    if (said.has(s)) continue;
    const [x, y] = P(...lanes.tick(m));
    const lx = x, ly = y + TICK_LABEL_DY;
    if (Math.hypot(lx - yx, ly - (yy + YOU_LABEL_DY)) < 90) continue;
    if (peakPlace && Math.hypot(lx - peakPlace[0], ly - peakPlace[1]) < 110) continue;
    if (placed.some(([px, py]) => Math.abs(px - lx) < 96 && Math.abs(py - ly) < 34)) continue;
    said.add(s);
    placed.push([lx, ly]);
    labelAt(ctx, shape, s, lx, ly, { size: 26, weight: 500, color: C_DIM, alpha: tickA });
  }
  if (peakPlace && chordA > 0.003) {
    labelAt(ctx, shape, f.peakClock, peakPlace[0], peakPlace[1], { size: 30, weight: 500, color: C_INK, alpha: chordA * 0.95 });
  }
}

/** The hour step whose labels sit at least 120 px apart along the day's axis. */
function hourStep(f: Facts, lanes: Lanes, P: Proj) {
  for (const h of [1, 2, 3, 4, 6, 12]) {
    const step = h * 60;
    let min = Infinity;
    let prev: [number, number] | null = null;
    for (let m = Math.ceil(f.FL.spanA / step) * step; m <= f.FL.spanB; m += step) {
      const [x, y] = P(...lanes.tick(m));
      if (prev) min = Math.min(min, Math.hypot(x - prev[0], y - prev[1]));
      prev = [x, y];
    }
    if (min >= 120) return step;
  }
  return 1440;
}

function moonsLabels(ctx: CanvasRenderingContext2D, shape: Shape, moons: Moons, t: number, rm: boolean, fade: number, chain: ChainTiming) {
  const P = projector(moons.pose(t, rm));
  moons.labels(P).forEach((l, k) => {
    const deep = k > 0 && /deep$/.test(l.s);
    const a = deep ? ramp(t, chain.end(rm) - 60, rm ? 0 : 400, smooth) : ramp(t, k === 0 ? (rm ? 300 : 900) : 1000 + 60 * k, rm ? 0 : 500, smooth);
    labelAt(ctx, shape, l.s, l.x, l.y, { size: l.size, weight: 500, color: l.color, align: l.align, alpha: Math.min(1, fade * a * l.tone * 0.95) });
  });
}

/** One sentence in the column: on the wide stage left-aligned on up to two lines; centred and on one line in portrait. Its height, drawn or not. */
function sentence(ctx: CanvasRenderingContext2D, shape: Shape, str: string | null, y: number, size: number, alpha: number, color = C_INK, lines = 2, weight = 400): number {
  if (!str) return 0;
  if (shape === "wide") {
    const big = Math.round(size * COL.k);
    const w = T.fitWrap(ctx, str, big, Math.max(22, Math.round(big * 0.78)), weight, COL.w, lines);
    if (alpha > 0.003) w.lines.forEach((l, k) => T.text(ctx, l, COL.x, y + k * w.size * 1.25, { size: w.size, weight, alpha, color, rise: 8, align: "left" }));
    return w.lines.length * w.size * 1.25;
  }
  const w = T.fitWrap(ctx, str, size, Math.max(22, Math.round(size * 0.72)), weight, 980, lines);
  if (alpha > 0.003) w.lines.forEach((l, k) => T.text(ctx, l, 540, y + k * w.size * 1.25, { size: w.size, weight, alpha, color, rise: 8 }));
  return w.lines.length * w.size * 1.25;
}

/** The smarter mode's note: warm, at most two lines on the wide stage and one in portrait, never under 24 px. Its height, drawn or not. */
function agentNote(ctx: CanvasRenderingContext2D, shape: Shape, note: string | null | undefined, y: number, alpha: number, lines = shape === "wide" ? 2 : 1): number {
  if (!note) return 0;
  const wide = shape === "wide";
  const f = T.fitWrap(ctx, note, wide ? 30 : 28, 24, 400, wide ? COL.w : 920, lines);
  if (alpha > 0.003) f.lines.forEach((l, k) => T.text(ctx, l, wide ? COL.x : 540, y + k * f.size * 1.28, { size: f.size, weight: 400, alpha: alpha * 0.82, color: C_WARM, rise: 6, align: wide ? "left" : "center" }));
  return f.lines.length * f.size * 1.28;
}

function heroNumber(ctx: CanvasRenderingContext2D, shape: Shape, str: string, final: string, y: number, alpha: number) {
  const wide = shape === "wide";
  const size = wide ? Math.round(220 * COL.k) : 220;
  const maxW = wide ? COL.w : 960;
  const s = Math.max(96, Math.min(size, Math.floor((size * maxW) / Math.max(1, T.numberWidth(ctx, final, size, 280)))));
  T.number(ctx, str, wide ? COL.x : 540, y, { size: s, weight: 280, alpha, color: C_COOL, align: wide ? "left" : "center", rise: 10 });
}

/** Where the coverage label's top sits, for the lines above it to end clear of; the frame's foot when there is none. */
function columnFloor(shape: Shape, f: Facts) {
  const [, FH] = FRAMES[shape];
  return f.coverage ? (shape === "wide" ? FH - 44 : 1856) - 40 : FH - 40;
}

function coverage(ctx: CanvasRenderingContext2D, shape: Shape, f: Facts, alpha: number) {
  if (!f.coverage || alpha <= 0.003) return;
  const style = { size: 30, weight: 400, alpha: alpha * 0.78, color: C_DIM };
  if (shape === "wide") T.text(ctx, f.coverage, COL.x + 22, FRAMES.wide[1] - 44, { ...style, align: "left" });
  else T.text(ctx, f.coverage, 540 + 9, 1856, style);
}

function lanesColumn(env: Env, shape: Shape, f: Facts, layout: () => KeyLayout, t: number, fade: number) {
  const { ctx, rm, note } = env;
  const wide = shape === "wide";
  const at = (start: number, ms = 450) => fade * ramp(t, start, rm ? 0 : ms, smooth);
  const pk = rm ? RM_PEAK : SWEEP_AT + SWEEP_MS;
  if (f.many) {
    const now = front(f, t, rm);
    const k = clamp(Math.floor(now - f.FL.spanA), 0, f.FL.runningMax.length - 1);
    const done = t >= pk;
    const shown = done ? f.peakN : Math.min(f.peakN, f.FL.runningMax[k]);
    heroNumber(ctx, shape, F.int(shown), F.int(f.peakN), 400, at(300, 400));
    // "agents working at once" waits until there are two, so it never reads "1 agents".
    sentence(ctx, shape, "agents working at once.", wide ? 492 : 482, 44, fade * ramp(t, Math.max(650, twoAt(f, rm)), rm ? 0 : 380, smooth));
  } else {
    sentence(ctx, shape, "One at a time.", wide ? 380 : 396, 100, at(300, 400), C_COOL, 1, 300);
    sentence(ctx, shape, "Your agents never overlapped.", wide ? 470 : 482, 40, at(650));
  }
  let y = wide ? 572 : 540;
  if (f.when) y += sentence(ctx, shape, f.when, y, 30, at(1000) * 0.72, C_DIM, 1) + (wide ? 8 : 6);
  if (f.sideBySide) y += sentence(ctx, shape, f.sideBySide, y, 32, at(f.many ? pk + 250 : 1600) * 0.92, C_COOL);
  const keys = layout();
  if (f.unlinked) y += sentence(ctx, shape, f.unlinked, y + (wide ? 8 : 6), 28, at(1300, 500) * 0.72, C_DIM, wide ? 2 : 1) + (wide ? 8 : 6);
  const noteA = at(f.many ? pk + 900 : 2200, 500);
  // On the wide stage the note sits under the column's lines, above the legend, whose stars are set before any frame;
  // where the unlinked line leaves it no room there, it takes the free band above the hero.
  if (wide) agentNote(ctx, shape, note, f.unlinked && y + 4 + agentNote(ctx, shape, note, 0, 0) > keys.ys[0] - 44 ? 128 : y + 4, noteA);
  // The legend: who started the sessions drawn, a star for each.
  const ka = at(1300, 500);
  f.legend.forEach((p, q) => T.text(ctx, p.s, keys.xs[q] + 26, keys.ys[q], { size: 28, weight: 400, align: "left", alpha: ka * 0.78 }));
  let below = keys.ly + (wide ? 58 : 56);
  below += sentence(ctx, shape, lanesLine(f.S.length, f.dayTotal), below, 28, at(1500, 500) * 0.62, C_DIM, wide ? 2 : 1) + (wide ? 10 : 8);
  if (f.voicesHost === "lanes") below += sentence(ctx, shape, voicesText(f, env.voices), below, wide ? 30 : 32, at(f.many ? pk + 650 : 2000, 500) * 0.9, C_COOL, 2);
  if (!wide) agentNote(ctx, shape, note, Math.min(below + 4, columnFloor(shape, f)), noteA);
  coverage(ctx, shape, f, at(900, 400));
}

function moonsColumn(env: Env, shape: Shape, f: Facts, t: number, fade: number, chain: ChainTiming) {
  const { ctx, rm, note } = env;
  const wide = shape === "wide";
  const at = (start: number, ms = 450) => fade * ramp(t, start, rm ? 0 : ms, smooth);
  const moons = f.FL.moons;
  const count = rm ? moons : Math.round(moons * smooth(clamp01((t - 300) / 1000)));
  heroNumber(ctx, shape, F.int(count), F.int(moons), 400, at(250, 400));
  const [first, second, rest] = moonsLines(f.FL.moons, f.byAgent, f.S.length, f.isCapped);
  let y = wide ? 492 : 482;
  y += sentence(ctx, shape, first, y, 38, at(600)) + (wide ? 2 : 0);
  y += sentence(ctx, shape, second, y, 34, at(850) * 0.85, C_COOL, 1) + (wide ? 6 : 4);
  if (rest) y += sentence(ctx, shape, rest, y, 28, at(1150) * 0.7, C_DIM, wide ? 2 : 1);
  const [main, lit] = chainWords(f);
  const climax = chain.end(rm);
  const voices = f.voicesHost === "moons" ? voicesText(f, env.voices) : null;
  const subagents = f.subagents > 0 ? `${F.int(f.subagents)} ${F.plural(f.subagents, "subagent", "subagents")} in all.` : null;
  /** The chain's lines, Two voices and the note, from `low` down; each returns its height, so a pass at alpha 0 measures them. */
  const lower = (low: number, draw: number, noteLines?: number) => {
    let y2 = low;
    y2 += sentence(ctx, shape, main, y2, 36, draw * at(climax + 60, 420)) + (wide ? 4 : 2);
    if (lit) y2 += sentence(ctx, shape, lit, y2, 28, draw * at(climax + 260, 420) * 0.7, C_DIM, 1) + 2;
    if (subagents) y2 += sentence(ctx, shape, subagents, y2, 28, draw * at(climax + 300, 420) * 0.66, C_DIM, 1);
    y2 += wide ? 26 : 22;
    if (voices) y2 += sentence(ctx, shape, voices, y2, wide ? 30 : 32, draw * at(1500, 500) * 0.9, C_COOL, 2) + 4;
    if (noteLines) y2 += agentNote(ctx, shape, note, y2, draw * at(2600, 500), noteLines);
    return y2;
  };
  // The note ends the column. Where the column would then run into the coverage label, the chain's lines rise toward
  // the words above them, and on the wide stage the note keeps to one line before they do. A column too full even for
  // that leaves the note the free band above the hero.
  const floor = columnFloor(shape, f);
  const top = wide ? y + 46 : 1530;
  let low = wide ? Math.max(top, 712) : 1586;
  let noteLines = note ? (wide ? 2 : 1) : 0;
  if (wide && noteLines === 2 && lower(low, 0, 2) > floor && lower(top, 0, 2) > floor) noteLines = 1;
  const above = noteLines > 0 && lower(top, 0, noteLines) > floor;
  if (above) {
    agentNote(ctx, shape, note, wide ? 128 : 170, at(2600, 500));
    noteLines = 0;
  }
  low = Math.max(top, Math.min(low, low - (lower(low, 0, noteLines) - floor)));
  lower(low, 1, noteLines);
  coverage(ctx, shape, f, at(300, 400));
}
