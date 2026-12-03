import type { Cue } from "../src/index.ts";

/**
 * The story's scenes as the locked plan lays out a full year with the year scene (story/scripts/year-fixtures.ts,
 * year-climbing: 75.4 s), and render-native's clip storyboard (14 s), under the score's scene ids.
 */
const story: [string, number][] = [
  ["sky", 9900],
  ["clock", 7600],
  ["out", 7700],
  ["fleet", 10600],
  ["year", 8200],
  ["trust", 6240],
  ["built", 9570],
  ["constellation", 9600],
  ["card", 6000],
];
const clip: [string, number][] = [
  ["clip-sky", 4200],
  ["clip-fleet", 3600],
  ["clip-constellation", 3200],
  ["clip-end", 3000],
];

function lay(list: [string, number][], scale = 1): Cue[] {
  let at = 0;
  return list.map(([scene, ms]) => {
    const c = { scene, startMs: Math.round(at), endMs: Math.round(at + ms * scale) };
    at += ms * scale;
    return c;
  });
}

export const STORY = lay(story);
/** The longest story the spec allows, 80 s, for the speed measure. */
export const STORY_80 = lay(story, 80000 / story.reduce((a, [, ms]) => a + ms, 0));
/** A light user's story: no fleet, the agents never overlapping. */
export const STORY_LIGHT = lay(story.filter(([s]) => s !== "fleet"));
export const CLIP = lay(clip);
