import type { Recap } from "../../schema/recap";

export interface Cue {
  scene: string;
  startMs: number;
  endMs: number;
}

/**
 * Stand-in with the score's signature, used only when `score/` is not in the checkout:
 * one soft chord per scene and a bell at each cue, seeded from the recap.
 */
export function renderScore(recap: Recap, cues: Cue[], opts: { sampleRate: number }): { left: Float32Array; right: Float32Array } {
  const sr = opts.sampleRate;
  const end = cues.reduce((a, c) => Math.max(a, c.endMs), 0) / 1000 + 2;
  const len = Math.ceil(end * sr);
  const left = new Float32Array(len);
  const right = new Float32Array(len);
  const root = 146.83 * Math.pow(2, ((recap.totals?.prompts ?? 0) % 5) / 12);
  const chords = [[0, 4, 7], [2, 5, 9], [4, 7, 11], [0, 5, 9], [2, 7, 11], [0, 4, 9], [5, 9, 12], [0, 7, 14], [0, 4, 7, 12]];
  const hz = (semi: number) => root * Math.pow(2, semi / 12);
  cues.forEach((c, k) => {
    const a = Math.floor((c.startMs / 1000) * sr);
    const b = Math.min(len, Math.floor((c.endMs / 1000 + 1.2) * sr));
    const notes = chords[k % chords.length].map(hz);
    for (let i = a; i < b; i++) {
      const t = (i - a) / sr;
      const env = Math.min(1, t / 1.2) * Math.min(1, (b - i) / sr / 1.2) * 0.05;
      let v = 0;
      for (const f of notes) v += Math.sin(2 * Math.PI * f * t) + 0.3 * Math.sin(4 * Math.PI * f * t);
      left[i] += v * env;
      right[i] += v * env * 0.92;
    }
    const bell = hz(12 + (k % 3) * 4);
    for (let i = a; i < Math.min(len, a + sr * 3); i++) {
      const t = (i - a) / sr;
      const v = Math.sin(2 * Math.PI * bell * t) * Math.exp(-t * 2.2) * 0.12;
      left[i] += v * 0.8;
      right[i] += v;
    }
  });
  return { left, right };
}
