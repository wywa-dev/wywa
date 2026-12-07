import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { edgeRecaps, sampleRecap } from "../../fixtures/gen";
import { NOTE_SCENES } from "../src/insights";
import { launch, openStory } from "./browser";
import { longestNotes, syntheticInsights } from "./insights-fixture";
import { layoutFixtures } from "./layout-fixtures";

/**
 * Each scene's note on the frame, as a still of its last beat once the note has landed, at both shapes:
 *   bun scripts/note-frames.ts --out=DIR [--gen=name] [--recap=recap.json --notes=slot.json] [--longest] [--hide]
 * With no recap, a synthetic one (the sample, or `--gen` from the edge or layout fixtures) with synthetic notes from the
 * smarter mode, or with `--longest` every note at its longest. Writes `<shape>-<n>-<scene>.png` and `notes.json`, the
 * words each still draws.
 */
const args = process.argv.slice(2);
const opt = (k: string) => args.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const out = resolve(opt("out") ?? "shots/notes");
mkdirSync(out, { recursive: true });
const gen = opt("gen");
const recap = opt("recap") ? JSON.parse(readFileSync(opt("recap")!, "utf8")) : gen ? [...edgeRecaps(), ...layoutFixtures()].find((c) => c.name === gen)!.recap : sampleRecap();
const hash = "note-frames";
const data = opt("notes") ? { ...JSON.parse(readFileSync(opt("notes")!, "utf8")).data, recap: { generatedAt: "", hash } } : args.includes("--longest") ? longestNotes(recap, hash) : syntheticInsights(recap, hash);
const globals = { __insights: { state: "ready", data }, __recapIdentity: { hash } };
const browser = await launch(false);
const said: Record<string, string[]> = {};
try {
  for (const shape of ["portrait", "wide"] as const) {
    const viewport = shape === "wide" ? { width: 960, height: 540 } : { width: 540, height: 960 };
    const page = await openStory(browser, `paused=1&nosound=1&frame=${shape}${args.includes("--hide") ? "&hide=1" : ""}`, recap, viewport, 2, globals);
    try {
      const beats: { id: string; scene: string; start: number; end: number }[] = await page.evaluate(() => (window as any).story.beats);
      for (const [k, scene] of NOTE_SCENES.entries()) {
        const host = beats.filter((b) => b.scene === scene).at(-1);
        if (!host) continue;
        // Late in the beat, once every line has landed and before the words fade.
        const ms = Math.round(host.end - Math.min(900, (host.end - host.start) * 0.15));
        const shot = await page.evaluate((t) => {
          const s = (window as any).story;
          s.renderAt(t);
          return { url: s.canvas.toDataURL("image/png"), words: s.words(s.beatAt(t)) as string[] };
        }, ms);
        writeFileSync(resolve(out, `${shape}-${k + 1}-${scene}.png`), Buffer.from(shot.url.split(",")[1], "base64"));
        said[`${shape} ${scene}`] = shot.words;
      }
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
}
writeFileSync(resolve(out, "notes.json"), JSON.stringify(said, null, 1));
console.log(`${Object.keys(said).length} stills in ${out}`);
