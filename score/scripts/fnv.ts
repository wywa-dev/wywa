/** FNV-1a over the bytes of both channels: a hash every engine can compute without crypto. */
export function fnv(s: { left: Float32Array; right: Float32Array }): string {
  let h = 0x811c9dc5;
  for (const ch of [s.left, s.right]) {
    const b = new Uint8Array(ch.buffer, ch.byteOffset, ch.byteLength);
    for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}
