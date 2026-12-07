/**
 * Every label the top row's Sound toggle shows (main.ts showSound) and the Fullscreen toggle's two (fullscreen.ts). The
 * page keeps room for the widest of them (main.ts clearTopRow), and scripts/layout.ts tries them all.
 */
export const SOUND_LABELS = ["No sound", "Tap for sound", "Sound loading", "Sound on", "Sound off"] as const;
export type SoundLabel = (typeof SOUND_LABELS)[number];
export const FULLSCREEN_LABELS = { off: "Fullscreen", on: "Exit fullscreen" } as const;
