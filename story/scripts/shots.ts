import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { genRecap, launch, openStory } from "./browser";

/**
 * Stills of every beat for review: `bun scripts/shots.ts [--gen=name] [--tag=dir] [--q=query] [--w=540] [ms ...]`;
 * `--q=paused=1&nosound=1&frame=wide` for the wide stage.
 * Synthetic recaps only.
 */
const args = process.argv.slice(2);
const tag = args.find((a) => a.startsWith("--tag="))?.slice(6) ?? "review";
const query = args.find((a) => a.startsWith("--q="))?.slice(4) ?? "paused=1&nosound=1";
const w = Number(args.find((a) => a.startsWith("--w="))?.slice(4) ?? 540);
const at = Number(args.find((a) => a.startsWith("--at="))?.slice(5) ?? 0.75);
const extra = args.filter((a) => /^\d+$/.test(a)).map(Number);
const out = tag.startsWith("/") ? tag : resolve(import.meta.dir, "../shots", tag);
mkdirSync(out, { recursive: true });
const browser = await launch(args.includes("--headed"));
try {
  const page = await openStory(browser, query, genRecap());
  const info = await page.evaluate(() => {
    const s = (window as any).story;
    return { beats: s.beats, firstFrameMs: s.firstFrameMs, buildMs: s.buildMs };
  });
  console.log(`build ${info.buildMs.toFixed(0)} ms, first frame ${info.firstFrameMs.toFixed(0)} ms after navigation start`);
  const times: [string, number][] = extra.length ? extra.map((t) => [`t${t}`, t]) : info.beats.map((b: any) => [b.id, Math.round(b.start + (b.end - b.start) * at)]);
  for (const [name, t] of times) {
    const url: string = await page.evaluate(
      ({ ms, w }) => {
        const s = (window as any).story;
        s.renderAt(ms);
        const c = document.createElement("canvas");
        c.width = w;
        c.height = Math.round((w * s.frame[1]) / s.frame[0]);
        c.getContext("2d")!.drawImage(s.canvas, 0, 0, c.width, c.height);
        return c.toDataURL(w >= 1080 ? "image/png" : "image/jpeg", 0.9);
      },
      { ms: t, w },
    );
    const file = resolve(out, `${String(t).padStart(5, "0")}-${name}.${w >= 1080 ? "png" : "jpg"}`);
    writeFileSync(file, Buffer.from(url.split(",")[1], "base64"));
  }
  if (args.includes("--card")) {
    const url: string = await page.evaluate(async () => {
      const blob: Blob = await (window as any).story.wideCard();
      return await new Promise<string>((res) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result));
        r.readAsDataURL(blob);
      });
    });
    writeFileSync(resolve(out, "wide-card-1200x675.png"), Buffer.from(url.split(",")[1], "base64"));
  }
  if (page.errLog.length || page.netLog.length) console.log(`errors ${page.errLog.length}, requests ${page.netLog.length}`, page.errLog.slice(0, 5));
  console.log(out);
} finally {
  await browser.close();
}
