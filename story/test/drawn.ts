import type { Beat, Shape } from "../src/beats";
import { planStory } from "../src/scenes";
import { contextOf } from "../src/story";
import { audit } from "../src/type";
import type { SampledVoices } from "../src/insights";

/**
 * A 2D context with no canvas behind it: text is measured at half its size per character and drawing does nothing, so a
 * beat's text can run in a test and be read back from the type layer's audit.
 */
export function blankContext(): CanvasRenderingContext2D {
  let font = "400 10px sans-serif";
  const size = () => Number(/([\d.]+)px/.exec(font)?.[1] ?? 10);
  const own: Record<string, unknown> = {
    measureText: (s: string) => ({ width: s.length * size() * 0.5, actualBoundingBoxAscent: size() * 0.72, actualBoundingBoxDescent: size() * 0.2 }),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(Math.max(4, w * h * 4)) }),
  };
  return new Proxy(own, {
    get: (o, k) => (k === "font" ? font : k in o ? o[k as string] : () => undefined),
    set: (o, k, v) => ((k === "font" ? (font = v) : (o[k as string] = v)), true),
  }) as unknown as CanvasRenderingContext2D;
}

/** The strings a beat draws at `t` ms into it, with its alpha above 0.05: personal text shown, and `note` if it has one. */
export function said(beat: Beat, t: number, rm: boolean, note: string | null = null): string[] {
  audit.on = true;
  audit.draws.length = 0;
  audit.wraps.length = 0;
  beat.text({ ctx: blankContext(), hide: false, rm, note }, t, 1);
  const out = audit.draws.filter((x) => x.a > 0.05).map((x) => x.s);
  audit.on = false;
  return out;
}

/** What one planned beat draws at `t` ms into it: each string, its alpha, its baseline and its box. */
export function drawnBeat(beat: Beat, t: number, o: { note?: string; tagline?: string; voices?: SampledVoices; rm?: boolean } = {}) {
  audit.on = true;
  audit.draws.length = 0;
  audit.wraps.length = 0;
  beat.text({ ctx: blankContext(), hide: false, rm: o.rm ?? true, note: o.note ?? null, tagline: o.tagline ?? null, voices: o.voices ?? null }, t, 1);
  const out = audit.draws.map((x) => ({ s: x.s, a: x.a, y: x.y0 + (x.y1 - x.y0) * 0.78, x0: x.x0, x1: x.x1, y0: x.y0, y1: x.y1 }));
  audit.on = false;
  return out;
}

/** What one beat of the story draws at `t` ms into it: each string, its alpha, its baseline and its box. */
export function drawn(recap: unknown, id: string, t: number, o: { shape?: Shape; note?: string; tagline?: string; voices?: SampledVoices; rm?: boolean } = {}) {
  const planned = planStory(contextOf(recap as never), o.shape ?? "portrait").find((b) => b.id === id);
  if (!planned) throw new Error(`The story plays no ${id} beat for this recap.`);
  return drawnBeat(planned.beat, t, o);
}

/** What one beat of the story says only in Read as text (`Beat.more`), with personal text shown. */
export function moreOf(recap: unknown, id: string, o: { shape?: Shape; hide?: boolean } = {}): string[] {
  const planned = planStory(contextOf(recap as never), o.shape ?? "portrait").find((b) => b.id === id);
  if (!planned) throw new Error(`The story plays no ${id} beat for this recap.`);
  return planned.beat.more?.({ hide: o.hide ?? false }) ?? [];
}
