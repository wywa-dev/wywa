import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CLIP, STORY_LIGHT } from "../scripts/cues.ts";
import { facts } from "../src/facts.ts";
import { type Cue, createScore, renderScore } from "../src/index.ts";
import { behaviour, plan } from "../src/scenes.ts";
import { wav } from "../src/wav.ts";

const fixture = (name: string) => JSON.parse(readFileSync(join(import.meta.dir, "../../fixtures", name), "utf8"));
const sample = fixture("recap.sample.json");
const light = fixture("edge/light-ten.json");
const codex = fixture("edge/codex-only.json");
const SR = { sampleRate: 48000 };
setDefaultTimeout(120000);

const sha = (s: { left: Float32Array; right: Float32Array }) => createHash("sha256").update(new Uint8Array(s.left.buffer)).update(new Uint8Array(s.right.buffer)).digest("hex");

function allFinite(s: { left: Float32Array; right: Float32Array }) {
  for (const ch of [s.left, s.right]) for (let i = 0; i < ch.length; i++) if (!Number.isFinite(ch[i])) return false;
  return true;
}

test("every archetype in copy/archetypes.json plays a key, pace and name motif of its own", () => {
  const ids = Object.keys(JSON.parse(readFileSync(join(import.meta.dir, "../../copy/archetypes.json"), "utf8")));
  const heard = ids.map((id) => {
    const p = plan({ ...facts(sample), archetype: id, seed: 0 });
    return JSON.stringify([p.scale, p.bpm, p.motif]);
  });
  expect(ids).toContain("open-sky");
  expect(new Set(heard).size).toBe(ids.length);
});

describe("renderScore", () => {
  test("gives the same bytes on every run, however the work is stepped", () => {
    const a = sha(renderScore(sample, CLIP, SR));
    const b = sha(renderScore(sample, CLIP, SR));
    const job = createScore(sample, CLIP, SR);
    while (!job.step(1));
    expect(b).toBe(a);
    expect(sha(job.result())).toBe(a);
  });

  test("masters to -16 LUFS with the true peak under -1 dBTP", () => {
    const { report, left } = renderScore(sample, CLIP, SR);
    expect(left.length).toBe(14 * 48000);
    expect(Math.abs(report.lufs + 16)).toBeLessThanOrEqual(0.1);
    expect(report.truePeak).toBeLessThanOrEqual(-1);
  });

  test("meets the same targets at 44.1 kHz", () => {
    const { report, left } = renderScore(sample, CLIP, { sampleRate: 44100 });
    expect(left.length).toBe(14 * 44100);
    expect(Math.abs(report.lufs + 16)).toBeLessThanOrEqual(0.1);
    expect(report.truePeak).toBeLessThanOrEqual(-1);
  });

  test("never hears the rules' correction count: two years that differ only in it sound the same", () => {
    const more = { ...sample, trust: { ...sample.trust, corrections: { ...sample.trust.corrections, count: sample.trust.corrections.count * 3 + 7, byDay: sample.trust.corrections.byDay.map((x: number, k: number) => x * 3 + (k === 0 ? 7 : 0)) } } };
    expect(sha(renderScore(more, STORY_LIGHT, SR))).toBe(sha(renderScore(sample, STORY_LIGHT, SR)));
  });

  test("gives different people different scores", () => {
    expect(sha(renderScore(codex, CLIP, SR))).not.toBe(sha(renderScore(sample, CLIP, SR)));
  });

  test("keeps every scene of a ten-prompt year audible", () => {
    const { report } = renderScore(light, STORY_LIGHT, SR);
    for (const c of STORY_LIGHT) {
      const window = report.shortTerm.slice(Math.floor(c.startMs / 100) + 20, Math.ceil(c.endMs / 100));
      expect(Math.max(...window)).toBeGreaterThan(-40);
    }
  });

  test("the year scene plays the year's months: a year whose agents took over sounds unlike one that held steady", () => {
    const cues = [{ scene: "year", startMs: 0, endMs: 6000 }];
    const month = (m: number, agentMinutes: number) => ({ month: `2026-${String(m).padStart(2, "0")}`, all: { agentMinutes, presentMinutes: 3000, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 3, activeDays: 20 }, sources: {} });
    const steady = { ...sample, timeline: { months: [5, 6, 7, 8].map((m) => month(m, 9000)), generations: [] } };
    const grew = { ...sample, timeline: { months: [5, 6, 7, 8].map((m, k) => month(m, 9000 * (k + 1) ** 2)), generations: [] } };
    expect(sha(renderScore(grew, cues, SR))).not.toBe(sha(renderScore(steady, cues, SR)));
    expect(Math.max(...renderScore(grew, cues, SR).report.shortTerm.slice(20))).toBeGreaterThan(-40);
  });

  test("plays a neutral bed for a scene it does not know", () => {
    const s = renderScore(sample, [{ scene: "a-scene-from-next-year", startMs: 0, endMs: 5000 }], SR);
    expect(allFinite(s)).toBe(true);
    expect(Math.abs(s.report.lufs + 16)).toBeLessThanOrEqual(0.1);
  });

  test("plays from a recap with every section missing", () => {
    const s = renderScore({} as never, CLIP, SR);
    expect(allFinite(s)).toBe(true);
    expect(Math.abs(s.report.lufs + 16)).toBeLessThanOrEqual(0.1);
  });

  test("returns no samples for no usable cues, and skips the unusable ones", () => {
    expect(renderScore(sample, [], SR).left.length).toBe(0);
    const bad: Cue[] = [
      { scene: "sky", startMs: 3000, endMs: 1000 },
      { scene: "sky", startMs: Number.NaN, endMs: 1000 },
      { scene: "card", startMs: 0, endMs: 2000 },
    ];
    expect(renderScore(sample, bad, SR).left.length).toBe(2 * 48000);
  });

  test("rejects a sample rate it cannot render", () => {
    expect(() => renderScore(sample, CLIP, { sampleRate: 0 })).toThrow(RangeError);
  });
});

describe("wav", () => {
  test("writes a stereo float WAV header and every sample", () => {
    const left = new Float32Array([0.5, -0.25]);
    const right = new Float32Array([0.125, 1]);
    const bytes = wav(left, right, 48000);
    const v = new DataView(bytes.buffer);
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe("RIFF");
    expect(v.getUint16(20, true)).toBe(3);
    expect(v.getUint16(22, true)).toBe(2);
    expect(v.getUint32(24, true)).toBe(48000);
    expect([v.getFloat32(44, true), v.getFloat32(48, true), v.getFloat32(52, true), v.getFloat32(56, true)]).toEqual([0.5, 0.125, -0.25, 1]);
  });

  test("writes 16-bit PCM the same way every time", () => {
    const left = new Float32Array(1000).map((_, i) => Math.sin(i / 10) * 0.5);
    const a = wav(left, left, 48000, "s16");
    expect(new DataView(a.buffer).getUint16(34, true)).toBe(16);
    expect(a.length).toBe(44 + 1000 * 4);
    expect(Buffer.from(wav(left, left, 48000, "s16")).equals(Buffer.from(a))).toBe(true);
  });
});

const row = (month: string, agentMinutes: number, activeDays = 20) => ({ month, all: { agentMinutes, presentMinutes: 3000, longestRunMinutes: 60, longestRunStartedAt: null, maxParallel: 3, activeDays }, sources: {} });

test("the year draws from its first full month, leaves out a month under 21 days in, and needs three", () => {
  const months = [row("2026-04", 900, 2), row("2026-05", 3000), row("2026-06", 6000), row("2026-07", 9000), row("2026-08", 12000)];
  const year = (rows: unknown[], to: string) => facts({ ...sample, period: { ...sample.period, to }, timeline: { months: rows, generations: [] } }).yearRatios;
  expect(year(months, "2026-08-10")).toEqual([1, 2, 3]);
  expect(year(months, "2026-08-24")).toEqual([1, 2, 3, 4]);
  expect(year(months.slice(0, 4), "2026-07-02")).toEqual([]);
});

test("six model generations ring inside the year's cue, even at 44 bpm", () => {
  const months = ["2026-05", "2026-06", "2026-07", "2026-08"].map((m, k) => row(m, 3000 * (k + 1)));
  const f = { ...facts(sample), yearRatios: [1, 2, 3, 4], generations: facts({ ...sample, period: { ...sample.period, to: "2026-11-23" }, timeline: { months, generations: Array.from({ length: 8 }, (_, k) => ({ family: "claude", version: String(k), label: `g${k}`, firstUsed: "2026-05-01", sessions: 9 })) } }).generations };
  expect(f.generations).toBe(6);
  const at: { t: number; kind: string }[] = [];
  const o = { bell: (t: number, _d: number, _g: number, _p: number, kind: string) => at.push({ t, kind }), pad() {}, strand() {}, grain() {}, pluck() {}, glide() {} };
  behaviour("year").act!({ t0: 0, t1: 6, d: 6, compact: false, r: () => 0.5, f, p: { ...plan(f), bpm: 44, beat: 60 / 44 }, o } as never);
  expect(at.filter((x) => x.kind === "glass").length).toBe(6);
  expect(Math.max(...at.map((x) => x.t))).toBeLessThan(6);
});

