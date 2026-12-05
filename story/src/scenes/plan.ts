import type { Beat, Buf, Light } from "../beats";
import type { Pace } from "../pace";
import { lerp } from "../util";

export type SceneId = "sky" | "clock" | "out" | "fleet" | "year" | "trust" | "built" | "constellation" | "card";

/** One beat of the story as its scene plans it: how long it plays and what it draws, its way in from the frame before included. */
export interface PlannedBeat {
  id: string;
  scene: SceneId;
  ms: number;
  beat: Beat;
  /** How its length was found (`pace.ts`), for the checks: every beat but the card's has one. */
  pace?: Pace;
}

/** What a scene opens on: the beat that played before it, held at its last frame, and the warm star the run left lit. */
export interface Prior {
  origin: PlannedBeat;
  /** The point the run lit as your prompt, carried into the fleet as you; -1 when the scene before was not the run. */
  prompt: number;
}

export const QUIET_LIGHT: Light = { exposure: 1.12, bloom: 0.92 };

/** The light the origin ends on, so a scene starts on exactly the frame the last one left. */
export function lightAtEnd(origin: PlannedBeat, rm: boolean, fallback: Light = QUIET_LIGHT): Light {
  return origin.beat.light?.(origin.ms, rm) ?? fallback;
}

export function copyPoints(out: Buf, from: Buf): void {
  out.x.set(from.x);
  out.y.set(from.y);
  out.s.set(from.s);
  out.a.set(from.a);
  out.r.set(from.r);
  out.g.set(from.g);
  out.b.set(from.b);
}

export function blendLight(from: Light, to: Light, p: number): Light {
  return { exposure: lerp(from.exposure, to.exposure, p), bloom: lerp(from.bloom, to.bloom, p) };
}

export function planEnd(plan: PlannedBeat[]): number {
  return plan.reduce((a, b) => a + b.ms, 0);
}
