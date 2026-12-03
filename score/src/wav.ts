import { rng } from "./math.ts";

/**
 * Stereo WAV bytes. Float is 32-bit IEEE (format 3), the samples exactly as rendered.
 * PCM 16 rounds with seeded triangular dither, so it too is the same on every run.
 */
export function wav(left: Float32Array, right: Float32Array, sampleRate: number, format: "f32" | "s16" = "f32"): Uint8Array {
  const n = left.length;
  const bytes = format === "f32" ? 4 : 2;
  const data = n * 2 * bytes;
  const buf = new ArrayBuffer(44 + data);
  const v = new DataView(buf);
  const str = (o: number, s: string) => {
    for (let k = 0; k < s.length; k++) v.setUint8(o + k, s.charCodeAt(k));
  };
  str(0, "RIFF");
  v.setUint32(4, 36 + data, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, format === "f32" ? 3 : 1, true);
  v.setUint16(22, 2, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2 * bytes, true);
  v.setUint16(32, 2 * bytes, true);
  v.setUint16(34, bytes * 8, true);
  str(36, "data");
  v.setUint32(40, data, true);
  if (format === "f32") {
    for (let i = 0; i < n; i++) {
      v.setFloat32(44 + i * 8, left[i], true);
      v.setFloat32(48 + i * 8, right[i], true);
    }
  } else {
    const r = rng(0xd17e);
    const q = (x: number) => {
      const y = Math.round(x * 32767 + (r() - r()));
      return y > 32767 ? 32767 : y < -32768 ? -32768 : y;
    };
    for (let i = 0; i < n; i++) {
      v.setInt16(44 + i * 4, q(left[i]), true);
      v.setInt16(46 + i * 4, q(right[i]), true);
    }
  }
  return new Uint8Array(buf);
}
