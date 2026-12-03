import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { genRecap, launch, openStory } from "./browser";

/**
 * Feed legibility on the story itself: one second at 30 fps around six headline beats, encoded
 * near-losslessly, then put through the feed stand-in's re-encode and surface/feed-check/stars.ts's star count.
 * The counter takes any bright local peak for a star, including the corners of large type, so each
 * comparison is counted twice: as the stand-in counts it, and again with every line of type blacked
 * out in both videos after the re-encode, which counts the points of light alone, at the SPEC's 720 × 1280.
 * Frames and videos go to ~/.cache/agent-wrapped/story-feed/ (synthetic recaps only by default).
 */
const BEATS = ["spark", "alone", "trust", "lanes", "name", "card"];
const out = resolve(homedir(), ".cache/agent-wrapped/story-feed");
const frames = resolve(out, "frames");
rmSync(frames, { recursive: true, force: true });
mkdirSync(frames, { recursive: true });
const browser = await launch(false);
let k = 0;
const boxes: { from: number; to: number; x: number; y: number; w: number; h: number }[] = [];
try {
  const page = await openStory(browser, "paused=1&nosound=1", genRecap(), { width: 540, height: 960 });
  const beats: { id: string; start: number; end: number }[] = await page.evaluate(() => (window as any).story.beats);
  for (const id of BEATS) {
    const b = beats.find((x) => x.id === id);
    if (!b) continue;
    const t0 = b.start + (b.end - b.start) * 0.62;
    const drawn: { x0: number; x1: number; y0: number; y1: number }[] = await page.evaluate((ms) => {
      const s = (window as any).story;
      s.audit.on = true;
      s.renderAt(ms);
      s.audit.on = false;
      return s.audit.draws.map((d: any) => ({ x0: d.x0, x1: d.x1, y0: d.y0, y1: d.y1 }));
    }, t0);
    const seg = BEATS.indexOf(id);
    for (const d of drawn) boxes.push({ from: seg, to: seg + 1, x: Math.floor(d.x0) - 12, y: Math.floor(d.y0) - 12, w: Math.ceil(d.x1 - d.x0) + 24, h: Math.ceil(d.y1 - d.y0) + 24 });
    for (let f = 0; f < 30; f++, k++) {
      const url: string = await page.evaluate((ms) => {
        const s = (window as any).story;
        s.renderAt(ms);
        return (s.canvas as HTMLCanvasElement).toDataURL("image/jpeg", 0.96);
      }, t0 + (f * 1000) / 30);
      writeFileSync(resolve(frames, `${String(k).padStart(4, "0")}.jpg`), Buffer.from(url.split(",")[1], "base64"));
    }
  }
} finally {
  await browser.close();
}
const master = resolve(out, "story-master.mp4");
spawnSync("timeout", ["180", "ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-framerate", "30", "-i", resolve(frames, "%04d.jpg"), "-c:v", "libx264", "-crf", "10", "-preset", "medium", "-pix_fmt", "yuv420p", "-threads", "4", master], { stdio: "inherit" });
const at = BEATS.map((_, j) => (j + 0.5).toFixed(1)).join(",");
const stars = resolve(import.meta.dir, "../../surface/feed-check/stars.ts");
for (const [size, kbit] of [["720:1280", 2048], ["360:640", 768]] as const) {
  const returned = resolve(out, `feed-${kbit}.mp4`);
  spawnSync("timeout", ["180", "ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", master, "-vf", `fps=30,scale=${size}:flags=bicubic,format=yuv420p`, "-c:v", "libx264", "-preset", "medium", "-profile:v", "high", "-b:v", `${kbit}k`, "-maxrate", `${(kbit * 3) / 2}k`, "-bufsize", `${kbit * 2}k`, "-g", "60", "-threads", "4", "-an", returned], { stdio: "inherit" });
  console.log(`\n== ${size} at ${kbit} kbit/s (the feed stand-in's re-encode)`);
  spawnSync("timeout", ["180", "bun", stars, master, returned, "--at", at, "--thumbs", resolve(out, `thumbs-${kbit}`)], { stdio: "inherit" });
  const mask = (src: string, dst: string, w: number) => {
    const k = w / 1080;
    const draw = boxes.map((b) => `drawbox=x=${Math.round(b.x * k)}:y=${Math.round(b.y * k)}:w=${Math.round(b.w * k)}:h=${Math.round(b.h * k)}:color=black:t=fill:enable='between(t,${b.from},${b.to})'`).join(",");
    spawnSync("timeout", ["180", "ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", src, "-vf", draw, "-c:v", "libx264", "-qp", "0", "-preset", "ultrafast", "-threads", "4", dst], { stdio: "inherit" });
  };
  if (kbit !== 2048) continue;
  const masterMasked = resolve(out, "story-master-no-type.mp4");
  const returnedMasked = resolve(out, `feed-${kbit}-no-type.mp4`);
  mask(master, masterMasked, 1080);
  mask(returned, returnedMasked, Number(size.split(":")[0]));
  console.log(`\n== the same, type blacked out in both after the re-encode`);
  spawnSync("timeout", ["180", "bun", stars, masterMasked, returnedMasked, "--at", at], { stdio: "inherit" });
}
console.log(`frames compared at ${at} s: ${BEATS.join(", ")}`);
