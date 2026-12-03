import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { edgeRecaps, sampleRecap } from "../../fixtures/gen";
import { launch, openStory } from "./browser";
import { yearRecaps } from "./year-fixtures";

/**
 * Each scene at its bloom (the frame its light peaks on) and settled (420 ms before it ends, before its words fade, as the
 * checks take it; the card's very last frame), at both stages, in normal and
 * reduced motion, with a contact sheet per stage, for comparing the story with the designs it was built to:
 *
 *   bun scripts/moments.ts --out=<dir> [--recaps=sample,light-ten,year-climbing] [--shapes=portrait,wide]
 *
 * Writes `<dir>/<recap>/<shape>-<motion>/<scene>-<moment>.png`, `<dir>/moments.json` (each moment's time in the story
 * and in its scene), `<dir>/plans.json` (each recap's beats), the recaps under `<dir>/recaps/` and `<dir>/sheet-<shape>.png`.
 * Synthetic recaps only.
 */
const args = process.argv.slice(2);
const opt = (k: string, d: string) => args.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const out = resolve(opt("out", resolve(import.meta.dir, "../shots/moments")));
const names = opt("recaps", "sample,light-ten,year-climbing").split(",");
const shapes = opt("shapes", "portrait,wide").split(",") as ("portrait" | "wide")[];
const recaps: Record<string, unknown> = { sample: sampleRecap(), ...Object.fromEntries([...edgeRecaps(), ...yearRecaps()].map((c) => [c.name, c.recap])) };

type Moment = { recap: string; shape: string; motion: "normal" | "reduced"; scene: string; moment: "bloom" | "settled"; ms: number; local: number; exposure: number; file: string };
/** Each frame's size on its stage's sheet. */
const THUMB: Record<string, [number, number]> = { wide: [320, 180], portrait: [180, 320] };
const thumbs = new Map<string, string>();
const moments: Moment[] = [];
const plans: Record<string, unknown> = {};
const browser = await launch();
try {
  for (const name of names) {
    if (!recaps[name]) throw new Error(`No synthetic recap named ${name}.`);
    for (const shape of shapes)
      for (const motion of ["normal", "reduced"] as const) {
        const page = await openStory(browser, `paused=1&nosound=1&frame=${shape}${motion === "reduced" ? "&rm=1" : ""}`, recaps[name], shape === "wide" ? { width: 960, height: 540 } : { width: 540, height: 960 });
        const found: { scene: string; start: number; bloom: number; exposure: number; settled: number }[] = await page.evaluate(() => {
          const s = (window as any).story;
          return s.scenes.map((sc: { id: string; startMs: number; endMs: number }) => {
            let bloom = sc.startMs;
            let exposure = -Infinity;
            for (let t = sc.startMs; t < sc.endMs; t += 10) {
              const e = s.lightAt(t).exposure;
              if (e > exposure + 1e-6) [bloom, exposure] = [t, e];
            }
            return { scene: sc.id, start: sc.startMs, bloom, exposure, settled: Math.max(sc.startMs, sc.endMs - (sc === s.scenes[s.scenes.length - 1] ? 1 : 420)) };
          });
        });
        plans[`${name}|${shape}`] = await page.evaluate(() => (window as any).story.beats);
        const dir = resolve(out, name, `${shape}-${motion}`);
        mkdirSync(dir, { recursive: true });
        for (const f of found)
          for (const [moment, ms] of [["bloom", f.bloom], ["settled", f.settled]] as const) {
            const [url, thumb]: [string, string] = await page.evaluate(
              ({ t, w, h }) => {
                const s = (window as any).story;
                s.renderAt(t);
                const c = document.createElement("canvas");
                c.width = w;
                c.height = h;
                c.getContext("2d")!.drawImage(s.canvas, 0, 0, w, h);
                return [(s.canvas as HTMLCanvasElement).toDataURL("image/png"), c.toDataURL("image/jpeg", 0.9)];
              },
              { t: ms, w: THUMB[shape][0], h: THUMB[shape][1] },
            );
            const file = resolve(dir, `${f.scene}-${moment}.png`);
            writeFileSync(file, Buffer.from(url.split(",")[1], "base64"));
            thumbs.set(file, thumb);
            moments.push({ recap: name, shape, motion, scene: f.scene, moment, ms, local: ms - f.start, exposure: f.exposure, file });
          }
        if (page.errLog.length || page.netLog.length) console.log(`${name} ${shape} ${motion}: errors ${page.errLog.length}, requests ${page.netLog.length}`, page.errLog.slice(0, 3));
        await page.close();
      }
  }
  writeFileSync(resolve(out, "moments.json"), JSON.stringify(moments, null, 1));
  writeFileSync(resolve(out, "plans.json"), JSON.stringify(plans, null, 1));
  mkdirSync(resolve(out, "recaps"), { recursive: true });
  for (const name of names) writeFileSync(resolve(out, "recaps", `${name}.json`), JSON.stringify(recaps[name]));
  for (const shape of shapes) await sheet(moments.filter((m) => m.shape === shape), resolve(out, `sheet-${shape}.png`), shape);
} finally {
  await browser.close();
}
console.log(out);

/** One row per recap and motion, one column per scene and moment, each frame scaled down with its label. */
async function sheet(list: Moment[], file: string, shape: string) {
  const rows = [...new Set(list.map((m) => `${m.recap} · ${m.motion}`))];
  const cols = [...new Set(list.map((m) => `${m.scene} ${m.moment}`))];
  const [w, h] = THUMB[shape];
  const cells = list.map((m) => ({ row: rows.indexOf(`${m.recap} · ${m.motion}`), col: cols.indexOf(`${m.scene} ${m.moment}`), url: thumbs.get(m.file)! }));
  const page = await browser.newPage();
  const url: string = await page.evaluate(
    async ({ rows, cols, cells, w, h }) => {
      const head = 34;
      const side = 190;
      const c = document.createElement("canvas");
      c.width = side + cols.length * (w + 6);
      c.height = head + rows.length * (h + 6);
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = "#05060a";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = "#d8d2c8";
      ctx.font = "15px sans-serif";
      cols.forEach((s: string, k: number) => ctx.fillText(s, side + k * (w + 6) + 4, 22));
      rows.forEach((s: string, k: number) => ctx.fillText(s, 8, head + k * (h + 6) + h / 2));
      for (const cell of cells) {
        const img = new Image();
        img.src = cell.url;
        await img.decode();
        ctx.drawImage(img, side + cell.col * (w + 6), head + cell.row * (h + 6), w, h);
      }
      return c.toDataURL("image/png");
    },
    { rows, cols, cells, w, h },
  );
  writeFileSync(file, Buffer.from(url.split(",")[1], "base64"));
  await page.close();
}
