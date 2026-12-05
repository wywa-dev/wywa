import { beatIncluded, type Beat, type Context, type Shape } from "../beats";
import { yearOf } from "../year";
import type { PlannedBeat, Prior, SceneId } from "./plan";
import { built, builtPace, readBuilt } from "./built";
import { CARD_MS, card } from "./card";
import { clock, clockPace, readClock } from "./clock";
import { constellation, constellationPace, readFacts, type Constellation } from "./constellation";
import { fleet, fleetPace, readFleet } from "./fleet";
import { readRun, run, runPace } from "./out";
import { sky } from "./sky";
import { readTrust, trust, trustPace } from "./trust";
import { year, yearPace } from "./year";

/** What a scene that played returned, by scene: the card reads the constellation it opens on. */
export type Played = Partial<Record<SceneId, { plan: PlannedBeat[] }>>;
type Scene = (c: Context, shape: Shape, prior: Prior | null, played: Played) => { plan: PlannedBeat[]; prompt?: number };
type BeatStub = { id: string; scene: SceneId; ms: number };

/** Every beat a scene will play and how long, from its facts alone: the same lengths its plan gives (`pace.ts`). */
function scheduleScene(id: SceneId, c: Context): BeatStub[] {
  switch (id) {
    case "clock": {
      const [peaks, night] = clockPace(readClock(c.d));
      const out: BeatStub[] = [{ id: "peaks", scene: "clock", ms: peaks.ms }];
      if (night) out.push({ id: "overnight", scene: "clock", ms: night.ms });
      return out;
    }
    case "out":
      return beatIncluded("run", c) ? [{ id: "run", scene: "out", ms: runPace(readRun(c.d)).ms }] : [];
    case "fleet": {
      if (!beatIncluded("lanes", c)) return [];
      const moons = beatIncluded("moons", c);
      const p = fleetPace(readFleet(c), moons);
      const out: BeatStub[] = [{ id: "lanes", scene: "fleet", ms: p.lanes.ms }];
      if (p.moons) out.push({ id: "moons", scene: "fleet", ms: p.moons.ms });
      return out;
    }
    case "year": {
      const yr = beatIncluded("year", c) ? yearOf(c.d.recap) : null;
      return yr ? [{ id: "year", scene: "year", ms: yearPace(yr).ms }] : [];
    }
    case "trust":
      return [{ id: "trust", scene: "trust", ms: trustPace(readTrust(c.d)).ms }];
    case "built": {
      const f = readBuilt(c);
      const p = builtPace(f);
      const out: BeatStub[] = [];
      if (f.projects) out.push({ id: "projects", scene: "built", ms: p.projects.ms });
      if (f.ship) out.push({ id: "ship", scene: "built", ms: p.ship.ms });
      return out;
    }
    case "constellation": {
      const p = constellationPace(readFacts(c));
      return [
        { id: "join", scene: "constellation", ms: p.join.ms },
        { id: "name", scene: "constellation", ms: p.name.ms },
      ];
    }
    case "card":
      return [{ id: "card", scene: "card", ms: CARD_MS }];
    default:
      return [];
  }
}

/** The story in order (docs/SPEC.md, Scenes): time without you, then the fleet, the year, trust, what it built and the constellation. */
export const SCENES: { id: SceneId; play: Scene }[] = [
  { id: "sky", play: (c, shape) => ({ plan: sky(c, shape) }) },
  { id: "clock", play: (c, shape, prior) => clock(c, shape, prior!) },
  { id: "out", play: (c, shape, prior) => run(c, shape, prior!) },
  { id: "fleet", play: (c, shape, prior) => fleet(c, shape, prior!) },
  { id: "year", play: (c, shape, prior) => year(c, shape, prior!) },
  { id: "trust", play: (c, shape, prior) => trust(c, shape, prior!) },
  { id: "built", play: (c, shape, prior) => built(c, shape, prior!) },
  { id: "constellation", play: (c, shape, prior) => constellation(c, shape, prior!) },
  { id: "card", play: (c, shape, _prior, played) => card(c, shape, played.constellation as Constellation) },
];

/**
 * Every beat the story plays for one recap at one shape, and what each scene that played returned (its probes, for the
 * checks). Each scene opens on the frame the scene before it ends on; a scene with nothing true to say plans no beats
 * and the next opens on the one before.
 */
export function playStory(c: Context, shape: Shape): { plan: PlannedBeat[]; played: Played } {
  const plan: PlannedBeat[] = [];
  let prior: Prior | null = null;
  const played: Played = {};
  for (const s of SCENES) {
    const result = s.play(c, shape, prior, played);
    if (!result.plan.length) continue;
    played[s.id] = result;
    plan.push(...result.plan);
    prior = { origin: result.plan[result.plan.length - 1], prompt: result.prompt ?? -1 };
  }
  return { plan, played };
}

export const planStory = (c: Context, shape: Shape): PlannedBeat[] => playStory(c, shape).plan;

/**
 * Schedules every beat upfront for the timeline and plans only the opening scene before the first frame.
 * Later scenes realize in exact order on first access or one per `warmNext()` call during idle time.
 */
export function planStoryLazy(c: Context, shape: Shape): { plan: PlannedBeat[]; warmNext(): boolean } {
  const plan: PlannedBeat[] = [];
  const played: Played = {};
  const first = SCENES[0].play(c, shape, null, played);
  let prior: Prior | null = null;
  if (first.plan.length) {
    played[SCENES[0].id] = first;
    plan.push(...first.plan);
    prior = { origin: first.plan[first.plan.length - 1], prompt: first.prompt ?? -1 };
  }

  const slotStart: number[] = new Array(SCENES.length).fill(-1);
  const slotCount: number[] = new Array(SCENES.length).fill(0);
  let built = 0;
  const realize = (target: number) => {
    while (built < target) {
      const si = ++built;
      const result = SCENES[si].play(c, shape, prior, played);
      const expected = slotCount[si];
      if (result.plan.length !== expected) {
        throw new Error(`lazy scene "${SCENES[si].id}" produced ${result.plan.length} beats, expected ${expected}`);
      }
      if (!result.plan.length) continue;
      played[SCENES[si].id] = result;
      const base = slotStart[si];
      for (let j = 0; j < result.plan.length; j++) {
        const stub = plan[base + j];
        const actual = result.plan[j];
        if (actual.id !== stub.id || actual.ms !== stub.ms) {
          throw new Error(
            `lazy scene "${SCENES[si].id}" beat ${j} mismatch: expected (${stub.id}, ${stub.ms}ms), got (${actual.id}, ${actual.ms}ms)`,
          );
        }
        stub.beat = actual.beat;
      }
      prior = { origin: result.plan[result.plan.length - 1], prompt: result.prompt ?? -1 };
    }
  };

  for (let si = 1; si < SCENES.length; si++) {
    const stubs = scheduleScene(SCENES[si].id, c);
    if (!stubs.length) continue;
    slotStart[si] = plan.length;
    slotCount[si] = stubs.length;
    for (let j = 0; j < stubs.length; j++) {
      const slot = plan.length;
      const sceneIndex = si;
      const load = (): Beat => {
        realize(sceneIndex);
        return plan[slot].beat;
      };
      const lazyBeat: Beat = {
        get textFadeMs() {
          return load().textFadeMs;
        },
        more(o) {
          return load().more?.(o) ?? [];
        },
        fill(t, out, rm) {
          load().fill(t, out, rm);
        },
        light(t, rm) {
          const b = load();
          return b.light ? b.light(t, rm) : { exposure: 1.12, bloom: 0.92 };
        },
        text(env, t, fade) {
          load().text(env, t, fade);
        },
      };
      plan.push({ ...stubs[j], beat: lazyBeat });
    }
  }

  return {
    plan,
    warmNext() {
      while (built + 1 < SCENES.length) {
        const next = built + 1;
        realize(next);
        if (slotStart[next] >= 0) return built + 1 < SCENES.length;
      }
      return false;
    },
  };
}
