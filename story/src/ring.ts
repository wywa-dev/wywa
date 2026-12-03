import type { Recap } from "../../schema/recap";
import { hashString, rng } from "./util";

/**
 * The faint ring of the year behind the card's mark (card.rs `ring`): prompts warm on the ring, agent minutes cool outside
 * it, each on its day. With few days, each day's points gather softly round its middle instead of filling a block.
 */
export function yearRing(recap: Recap, radius: number): { a: number; r: number; warm: boolean }[] {
  const pbd = Array.isArray(recap.rhythm?.promptsByDay) ? recap.rhythm.promptsByDay : [];
  const abd = Array.isArray(recap.agentWork?.byDay) ? recap.agentWork.byDay : [];
  const nd = Math.max(pbd.length, abd.length, 1);
  const val = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
  const pw = Array.from({ length: nd }, (_, k) => val(pbd[k]?.prompts));
  const cw = Array.from({ length: nd }, (_, k) => val(abd[k]?.minutes));
  const rnd = rng(hashString(`${recap.period?.from}|${recap.period?.to}|${nd}`) ^ 0xca4d);
  const s = radius / 300;
  const out: { a: number; r: number; warm: boolean }[] = [];
  for (const [w, warm, n0] of [[pw, true, 900], [cw, false, 2200]] as [number[], boolean, number][]) {
    const sum = w.reduce((a, b) => a + b, 0);
    if (sum <= 0) continue;
    const active = w.filter((x) => x > 0).length;
    const sparse = active < RING_SPARSE;
    const n = sparse ? Math.round((n0 * active) / RING_SPARSE) : n0;
    const max = Math.max(1, ...w);
    const dayPx = (Math.PI * 2 * radius) / nd;
    let acc = 0;
    let drawn = 0;
    w.forEach((v, day) => {
      acc += v;
      const upto = Math.round((acc / sum) * n);
      const tick = Math.sqrt(v / max);
      const cloud = (SPARSE_CLOUD[0] + SPARSE_CLOUD[1] * tick) * s;
      while (drawn < upto) {
        drawn++;
        const g = gauss(rnd);
        const at = sparse ? day + 0.5 + (g * Math.max(0.22 * dayPx, cloud)) / dayPx : day + rnd();
        const a = -Math.PI / 2 + (Math.PI * 2 * at) / nd;
        const u = rnd();
        const r = warm ? radius + (sparse ? gauss(rnd) * cloud : (u - 0.5) * (6 + 34 * tick) * s) : radius + (26 + Math.pow(u, 1.5) * (8 + 60 * tick)) * s;
        out.push({ a, r, warm });
      }
    });
  }
  return out;
}

/** Fewer active days than this, and a day's points gather round its middle (render-native's card.rs keeps the same number). */
export const RING_SPARSE = 60;
/**
 * A sparse day's points: a round cloud of this many pixels (at radius 300) plus this many for the busiest day, as wide along
 * the ring as across it, so busy days a few apart blur into one soft arc instead of a ladder of dashes (card.rs `SPARSE_CLOUD`).
 */
const SPARSE_CLOUD = [5, 7];
const gauss = (rnd: () => number) => Math.sqrt(-2 * Math.log(Math.max(1e-6, rnd()))) * Math.cos(Math.PI * 2 * rnd());
