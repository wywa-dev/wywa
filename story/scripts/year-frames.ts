import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { frameAt, launch, openStory } from "./browser";
import { yearRecaps } from "./year-fixtures";

/**
 * Frames of "How your year changed" for every made-up year, at both shapes, for review:
 * `bun scripts/year-frames.ts <dir> [--at=0.3,0.6,0.92]`. A year the scene skips gets the frame of the beat that took its place.
 */
const args = process.argv.slice(2);
const out = resolve(args.find((a) => !a.startsWith("--")) ?? resolve(import.meta.dir, "../shots/year"));
const at = (args.find((a) => a.startsWith("--at="))?.slice(5) ?? "0.3,0.92").split(",").map(Number);
mkdirSync(out, { recursive: true });
const browser = await launch();
try {
  for (const shape of ["portrait", "wide"]) {
    for (const c of yearRecaps()) {
      const page = await openStory(browser, `paused=1&nosound=1&frame=${shape}`, c.recap, shape === "wide" ? { width: 960, height: 540 } : { width: 540, height: 960 });
      const beats: { id: string; start: number; end: number }[] = await page.evaluate(() => (window as any).story.beats);
      const year = beats.find((b) => b.id === "year");
      const beat = year ?? beats.find((b) => b.id === "trust")!;
      for (const f of at) {
        const file = resolve(out, `${c.name}-${shape}-${year ? "year" : "skipped"}-${Math.round(f * 100)}.png`);
        writeFileSync(file, await frameAt(page, Math.round(beat.start + (beat.end - beat.start) * f)));
        console.log(file);
      }
      if (page.errLog.length || page.netLog.length) console.log(`${c.name}@${shape}: errors ${page.errLog.length}, requests ${page.netLog.length}`, page.errLog.slice(0, 3));
      await page.close();
    }
  }
} finally {
  await browser.close();
}
