import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildFigure } from "../src/fleet";
import { launch, openStory } from "./browser";

/**
 * The story's frames of the share clip's four beats, for render-native's contact sheet:
 * `bun scripts/contact.ts OUT-DIR RECAP...` writes OUT-DIR/<recap name>/{sky,fleet,constellation,end}.png at 1080 × 1920.
 * It also checks that Chrome draws the mark the golden file holds for each recap. Synthetic recaps only.
 */
const [outRoot, ...files] = process.argv.slice(2);
const MOMENTS: [string, string[], number][] = [
  ["sky", ["alone", "eruption", "spark"], 0.8],
  ["fleet", ["lanes", "moons"], 0.85],
  ["constellation", ["name", "join"], 0.75],
  ["end", ["card"], 0.85],
];
const browser = await launch(false);
let failures = 0;
try {
  for (const file of files) {
    const recap = JSON.parse(readFileSync(file, "utf8"));
    const name = file.split("/").pop()!.replace(/\.json$/, "");
    const out = resolve(outRoot, name);
    mkdirSync(out, { recursive: true });
    const page = await openStory(browser, "paused=1&nosound=1&hide=1", recap, { width: 540, height: 960 });
    const { beats, signature } = await page.evaluate(() => ({ beats: (window as any).story.beats, signature: (window as any).story.markSignature }));
    const same = signature === buildFigure(recap).signature;
    if (!same) failures++;
    const at: string[] = [];
    for (const [file, ids, frac] of MOMENTS) {
      const b = ids.map((id) => beats.find((x: any) => x.id === id)).find(Boolean);
      if (!b) continue;
      const ms = Math.round(b.start + (b.end - b.start) * frac);
      const url: string = await page.evaluate((t) => {
        const s = (window as any).story;
        s.renderAt(t);
        const c = document.createElement("canvas");
        c.width = 1080;
        c.height = 1920;
        c.getContext("2d")!.drawImage(s.canvas, 0, 0, 1080, 1920);
        return c.toDataURL("image/png");
      }, ms);
      writeFileSync(resolve(out, `${file}.png`), Buffer.from(url.split(",")[1], "base64"));
      at.push(`${file} ${b.id} ${(ms / 1000).toFixed(1)} s`);
    }
    if (page.errLog.length || page.netLog.length) failures++;
    console.log(`${name}: ${at.join(", ")}; mark in Chrome ${same ? "matches" : "DIFFERS from"} the shared module; errors ${page.errLog.length}, requests ${page.netLog.length}`);
    await page.close();
  }
} finally {
  await browser.close();
}
process.exit(failures ? 1 : 0);
