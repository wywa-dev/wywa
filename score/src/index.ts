import type { Recap } from "../../schema/recap.ts";
import { facts } from "./facts.ts";
import { CEILING, dbfs, gainFor, Limiter, lufs, Meter, peakEnvelope, TARGET_LUFS, truePeak } from "./master.ts";
import { rng, SINE } from "./math.ts";
import { reverb } from "./reverb.ts";
import { behaviour, degreeHz, type Out, type Palette, plan, sceneRng } from "./scenes.ts";
import { BED_BLOCK, bed, bedState, bell, chord, droneWave, glide, grain, makeBus, padWave, pluck, read, strand } from "./synth.ts";

export { TARGET_LUFS } from "./master.ts";

export interface Cue {
  scene: string;
  startMs: number;
  endMs: number;
}

export interface ScoreOptions {
  sampleRate: number;
}

export interface ScoreReport {
  seconds: number;
  sampleRate: number;
  /** Integrated loudness of the output, measured in-module to BS.1770-4. */
  lufs: number;
  /** True peak of the output by 4x oversampling, dBTP. */
  truePeak: number;
  samplePeak: number;
  /** Gain applied to reach the target, dB. */
  gain: number;
  /** Deepest limiter reduction, dB (0 when the limiter never acted). */
  limited: number;
  /** Short-term loudness, 3 s windows every 100 ms, LUFS. */
  shortTerm: number[];
  key: { root: number; scale: number[]; bpm: number };
}

export interface Score {
  left: Float32Array;
  right: Float32Array;
  report: ScoreReport;
}

export interface ScoreRender {
  /** Works for about `budgetMs` (all at once when omitted), then returns true once the score is finished. */
  step(budgetMs?: number): boolean;
  readonly done: boolean;
  /** Rough share of the work done, 0 to 1. */
  readonly progress: number;
  /** The stage the last unit of work belonged to: "pad", "bell", "reverb", "limiter" and so on. */
  readonly stage: string;
  /** The finished score. Throws until `done`. */
  result(): Score;
}

/** Work is cut into slices of this many seconds of audio, so no step runs long. */
const SLICE_S = 0.5;
/** How far the gain may climb past its first estimate before the peak envelope is redone. */
const HEADROOM = 1.25;
/** Reverb sends for held (bus a) and struck (bus b) sounds, scaled by the plan's space. */
const SEND_A = 0.5;
const SEND_B = 0.95;

function usable(cues: Cue[]): Cue[] {
  return (Array.isArray(cues) ? cues : [])
    .filter((c) => c && typeof c.scene === "string" && Number.isFinite(c.startMs) && Number.isFinite(c.endMs) && c.endMs > c.startMs && c.endMs > 0)
    .map((c) => ({ scene: c.scene, startMs: Math.max(0, c.startMs), endMs: c.endMs }))
    .sort((a, b) => a.startMs - b.startMs);
}

/** Bed levels per block: each cue's palette from its start, crossfading from the one before. */
function levels(cues: Cue[], sr: number, len: number, key: "drone" | "air"): Float32Array {
  const blocks = Math.ceil(len / BED_BLOCK) + 1;
  const out = new Float32Array(blocks);
  const pal = cues.map((c) => behaviour(c.scene).palette[key]);
  let k = 0;
  for (let b = 0; b < blocks; b++) {
    const t = (b * BED_BLOCK) / sr;
    while (k + 1 < cues.length && cues[k + 1].startMs / 1000 <= t) k++;
    const cur = pal[k];
    if (k === 0) {
      out[b] = cur;
      continue;
    }
    const s = cues[k].startMs / 1000;
    const fade = Math.min(1.6, 0.3 * ((cues[k].endMs - cues[k].startMs) / 1000));
    const x = Math.min(1, (t - s) / fade);
    out[b] = pal[k - 1] + (cur - pal[k - 1]) * (x * x * (3 - 2 * x));
  }
  return out;
}

function* work(recap: Recap, input: Cue[], opts: ScoreOptions, done: (s: Score) => void, meta: { units: number }): Generator<string, void, void> {
  const sr = opts?.sampleRate;
  if (!Number.isFinite(sr) || sr < 8000 || sr > 384000) throw new RangeError(`sampleRate must be 8000 to 384000, got ${sr}`);
  const cues = usable(input);
  const seconds = cues.reduce((m, c) => Math.max(m, c.endMs), 0) / 1000;
  const len = Math.ceil(seconds * sr);
  const f = facts(recap);
  const p = plan(f);
  const key = { root: p.root, scale: p.scale, bpm: p.bpm };
  if (len === 0) {
    done({
      left: new Float32Array(0),
      right: new Float32Array(0),
      report: { seconds: 0, sampleRate: sr, lufs: -Infinity, truePeak: -Infinity, samplePeak: -Infinity, gain: 0, limited: 0, shortTerm: [], key },
    });
    return;
  }

  const wave = padWave(p.brightness);
  const bus = makeBus(sr, len);
  const jobs: [string, () => void][] = [];
  const padSeeds = rng(f.seed ^ 0x5eed);
  const seedOf = () => Math.floor(padSeeds() * 4294967296);
  const hz = (degree: number) => degreeHz(p, degree);
  const slice = Math.round(SLICE_S * sr);
  const o: Out = {
    pad(t0, t1, degrees, gain, attack = 2.2 * p.beat, release = 2.8 * p.beat) {
      const seeds = degrees.map(seedOf);
      let render: ((to: number) => boolean) | undefined;
      const from = Math.max(0, Math.floor(t0 * sr));
      const to = Math.min(len, Math.ceil((t1 + release) * sr));
      for (let a = from; a < to; a += slice) {
        const until = a + slice;
        jobs.push([
          "pad",
          () => {
            render ??= chord(bus, wave, seeds, t0, t1, degrees.map(hz), gain, attack, release);
            render(until);
          },
        ]);
      }
    },
    strand(t0, t1, degree, gain, attack, release, pan) {
      const s = seedOf();
      jobs.push(["strand", () => strand(bus, wave, s, t0, t1, hz(degree), gain, attack, release, pan)]);
    },
    bell(t, degree, gain, pan, kind, tau) {
      jobs.push(["bell", () => bell(bus, p.brightness, t, hz(degree), gain, pan, kind, tau)]);
    },
    grain(t, degree, dur, gain, pan) {
      jobs.push(["grain", () => grain(bus, t, hz(degree), dur, gain, pan)]);
    },
    pluck(t, degree, gain, pan) {
      jobs.push(["pluck", () => pluck(bus, t, hz(degree), gain, pan)]);
    },
    glide(t0, t1, d0, d1, gain, tail) {
      jobs.push(["glide", () => glide(bus, t0, t1, hz(d0), hz(d1), gain, tail)]);
    },
  };

  cues.forEach((c, i) => {
    const b = behaviour(c.scene);
    const pal: Palette = b.palette;
    const t0 = c.startMs / 1000;
    const t1 = c.endMs / 1000;
    const d = t1 - t0;
    if (pal.chord.length && pal.pad > 0) {
      const last = i === cues.length - 1;
      const gain = (pal.pad * 0.07) / Math.sqrt(pal.chord.length / 4);
      const attack = pal.swell ? pal.swell * d : (pal.attack ?? Math.min(2.2 * p.beat, (b.compact ? 0.25 : 0.4) * d));
      const release = Math.min(2.8 * p.beat, Math.max(1, 0.6 * d));
      o.pad(t0 - Math.min(0.6, 0.15 * d), last ? t1 : t1 - 0.2, pal.chord, gain, attack, release);
    }
    b.act?.({ t0, t1, d, compact: b.compact, r: sceneRng(f.seed, i, c.scene), f, p, o });
  });

  const slices = Math.ceil(len / slice);
  meta.units = jobs.length + slices * 9;
  yield "plan";

  for (const [kind, job] of jobs) {
    job();
    yield kind;
  }

  const drone = levels(cues, sr, len, "drone");
  const air = levels(cues, sr, len, "air");
  const st = bedState(f.seed ^ 0xa1e);
  const droneTable = droneWave();
  for (let a = 0; a < len; a += slice) {
    bed(bus, st, a, Math.min(len, a + slice), hz(-14), droneTable, drone, air);
    yield "bed";
  }

  const rv = reverb(sr, 0.032);
  for (let a = 0; a < len; a += slice) {
    rv.process(bus, SEND_A * p.space, SEND_B * p.space, a, Math.min(len, a + slice));
    yield "reverb";
  }

  const fadeIn = behaviour(cues[0].scene).compact ? 0.3 : Math.min(1.5, 0.1 * seconds);
  const lastDur = (cues[cues.length - 1].endMs - cues[cues.length - 1].startMs) / 1000;
  const fadeOut = Math.min(seconds / 3, Math.max(1, Math.min(4, 0.4 * lastDur)));
  const L = bus.aL;
  const R = bus.aR;
  const meter = new Meter(sr);
  for (let a = 0; a < len; a += slice) {
    const b = Math.min(len, a + slice);
    for (let i = a; i < b; i++) {
      const t = i / sr;
      const left = seconds - t;
      if (t >= fadeIn && left >= fadeOut) continue;
      const k = (t < fadeIn ? read(SINE, (t / fadeIn) * 0.25) : 1) * (left < fadeOut ? read(SINE, (Math.max(0, left) / fadeOut) * 0.25) : 1);
      L[i] *= k;
      R[i] *= k;
    }
    meter.push(L, R, a, b);
    yield "loudness";
  }
  let g = gainFor(meter.integrated());

  const env = new Float32Array(len);
  let floorGain = g * HEADROOM;
  for (let a = 0; a < len; a += slice) {
    peakEnvelope(L, R, CEILING / floorGain, env, a, Math.min(len, a + slice));
    yield "true peak";
  }
  const curve = bus.bL;
  const scratch = bus.bR;
  let measured = 0;
  let m = meter;
  let lim: Limiter;
  for (let it = 0; ; it++) {
    if (g > floorGain) {
      floorGain = g * HEADROOM;
      for (let a = 0; a < len; a += slice) {
        peakEnvelope(L, R, CEILING / floorGain, env, a, Math.min(len, a + slice));
        yield "true peak";
      }
    }
    lim = new Limiter(env, g, sr, curve, scratch);
    m = new Meter(sr);
    for (let a = 0; a < len; a += slice) {
      const b = Math.min(len, a + slice);
      lim.until(b);
      m.push(L, R, a, b, g, curve);
      yield "limiter";
    }
    measured = m.integrated();
    if (Math.abs(lufs(measured) - TARGET_LUFS) <= 0.05 || it === 3 || measured <= 0) break;
    g *= gainFor(measured);
  }

  let sp = 0;
  for (let a = 0; a < len; a += slice) {
    const b = Math.min(len, a + slice);
    for (let i = a; i < b; i++) {
      const k = g * curve[i];
      L[i] *= k;
      R[i] *= k;
      const l = L[i] < 0 ? -L[i] : L[i];
      const r = R[i] < 0 ? -R[i] : R[i];
      if (l > sp) sp = l;
      if (r > sp) sp = r;
    }
    yield "master";
  }
  let tp = 0;
  for (let a = 0; a < len; a += slice) {
    tp = truePeak(L, R, a, Math.min(len, a + slice), tp);
    yield "true peak";
  }

  done({
    left: L,
    right: R,
    report: {
      seconds,
      sampleRate: sr,
      lufs: lufs(measured),
      truePeak: dbfs(tp),
      samplePeak: dbfs(sp),
      gain: dbfs(g),
      limited: dbfs(lim.deepest),
      shortTerm: m.shortTerm(),
      key,
    },
  });
}

/**
 * The score for a recap and a list of cues, rendered in steps so a page can spread
 * the work across frames. The samples are the same however the steps are cut.
 */
export function createScore(recap: Recap, cues: Cue[], opts: ScoreOptions): ScoreRender {
  let out: Score | undefined;
  const meta = { units: 1 };
  let count = 0;
  let finished = false;
  let stage = "start";
  const it = work(recap, cues, opts, (s) => (out = s), meta);
  return {
    step(budgetMs = Infinity) {
      if (finished) return true;
      const until = budgetMs === Infinity ? Infinity : performance.now() + budgetMs;
      do {
        const r = it.next();
        if (r.done) {
          finished = true;
          stage = "done";
          return true;
        }
        stage = r.value;
        count++;
      } while (budgetMs === Infinity || performance.now() < until);
      return false;
    },
    get done() {
      return finished;
    },
    get stage() {
      return stage;
    },
    get progress() {
      return finished ? 1 : Math.min(0.99, count / Math.max(1, meta.units));
    },
    result() {
      if (!out) throw new Error("score is not finished; call step() until it returns true");
      return out;
    },
  };
}

/** The whole score at once: stereo float PCM at -16 LUFS integrated, true peak at most -1.3 dBTP. */
export function renderScore(recap: Recap, cues: Cue[], opts: ScoreOptions): Score {
  const s = createScore(recap, cues, opts);
  s.step();
  return s.result();
}
