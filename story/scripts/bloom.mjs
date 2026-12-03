// Bloom peaks in a scene's light (docs/SPEC.md, The look: each scene has exactly one). story/scripts/check.ts, the
// story's tests and the verify skill's story drive all count them here. Plain JavaScript, so bun and node both load it.

/** Exposure at or above this is a bloom. */
export const BLOOM = 1.45;
/** How far the light must fall from a peak's top before another can count, and rise again from its floor. */
export const DIP = 0.1;

/**
 * The bloom peaks in a run of exposures sampled through a scene. A peak counts when the light rises to BLOOM; another
 * counts only once the light has fallen DIP below that peak's top and risen DIP from its floor to BLOOM again, so a
 * double peak is two and jitter at the threshold is one. Light the scene opens with already past BLOOM counts as none.
 */
export function blooms(exposures) {
  let peaks = 0;
  let high = exposures.length > 0 && exposures[0] >= BLOOM;
  let top = exposures[0] ?? 0;
  let floor = top;
  for (const v of exposures) {
    if (high) {
      top = Math.max(top, v);
      if (v <= top - DIP) {
        high = false;
        floor = v;
      }
    } else {
      floor = Math.min(floor, v);
      if (v >= BLOOM && v >= floor + DIP) {
        peaks++;
        high = true;
        top = v;
      }
    }
  }
  return peaks;
}
