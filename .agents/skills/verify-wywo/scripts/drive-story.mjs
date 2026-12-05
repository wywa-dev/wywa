#!/usr/bin/env node
// The story page the command writes, in one headless Playwright browser: the reading screen becoming
// the story, the scenes and controls, hide personal text, and the card scene's share actions.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { splicedYear } from "./year-splice.mjs";
import { EXIT, PLATFORM, Refusal, appEnv, captureDir, checker, claimLock, envGuard, loadRun, needTools, outDir, own, procs, releaseLock, sleep } from "./lib.mjs";

const HELP = `drive-story.mjs --run ID [--engine chromium|webkit] [--only reading,scenes,hide,agree,look,year,access,commands,share] [--before]

Makes story.html with the run's build (cli/bin/wywo.js --no-open --numbers), opens it from file:// in one headless
Playwright browser and drives it. reading runs a copy of the package whose engine starts 3 s late, as
on a large history, so the reading screen shows; the engine itself is the real one. agree reads every
line the scenes draw and fails when two contradict (story/scripts/contradictions.mjs, from this
checkout). look fails a frame that marks the type layer with anything but text, and a scene whose light
does not rise to its bloom exactly once. year checks "How your year changed" is in the story exactly when the recap has three months that
qualify, by the same checker's reading of the SPEC, on the engine's recap and on a made-up climbing year
spliced into it, and that it draws that reading's numbers and words. access pauses in that year and
fails when a string the canvas draws is missing from the accessibility tree, when the canvas is not named
for each scene, or when Read as text is not the first Tab stop holding every scene's words. commands screenshots each command the card scene shows and fails when its ligatures are on
or a "--" in it is not drawn as two marks. chromium is Playwright's Chromium headless shell; webkit runs reading, hide, agree
look, year, access and commands, from Playwright's WebKit or WEBKIT_PATH. Every request off the disk is blocked and logged, and window.open is replaced by a
recorder, so the compose links never reach X or Bluesky. --before runs each final check where its
effect is absent: the finished page for reading, no key presses for scenes, the first scene for share.
Captures: <run>/captures/story-<engine>/. Exit 0 when every check passed, 1 when one failed, 2 bad usage,
3 a guard refused, 4 a prerequisite is missing, 5 this run already has a browser open.`;

function args(argv) {
  const o = { engine: "chromium" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--run") o.run = argv[++i];
    else if (a === "--engine") o.engine = argv[++i];
    else if (a === "--only") o.only = String(argv[++i] ?? "").split(",");
    else if (a === "--before") o.before = true;
    else if (a === "-h" || a === "--help") o.help = true;
    else throw new Refusal(`unknown option ${a}\n\n${HELP}`, EXIT.usage);
  }
  if (!["chromium", "webkit"].includes(o.engine)) throw new Refusal("--engine is chromium or webkit", EXIT.usage);
  o.only ??= o.engine === "webkit" ? ["reading", "hide", "agree", "look", "year", "access", "commands"] : ["reading", "scenes", "hide", "agree", "look", "year", "access", "commands", "share"];
  if (o.engine === "webkit" && o.only.includes("share")) throw new Refusal("share needs Chromium's clipboard; WebKit's would be the system pasteboard", EXIT.usage);
  return o;
}

/** Bright pixels in a JPEG frame, as story/scripts/reading.ts counts them: grey levels above 40 at 135 x 240. */
function brightPixels(jpeg) {
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", "pipe:0", "-vf", "scale=135:240", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"], { input: jpeg, maxBuffer: 1 << 20 });
  let n = 0;
  for (const v of r.stdout ?? []) if (v > 40) n++;
  return n;
}

/** A PNG's pixels as grey levels, through ffmpeg, with its width and height from the IHDR chunk. */
function greyOf(png) {
  const w = png.readUInt32BE(16);
  const h = png.readUInt32BE(20);
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", "pipe:0", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"], { input: png, maxBuffer: 64 << 20 });
  return { w, h, px: r.stdout };
}

/** Separate marks of ink across a box of a grey image: columns with any pixel well above the image's median, counted in runs. */
function inkRuns({ w, px }, box) {
  const sorted = Uint8Array.from(px).sort();
  const floor = sorted[sorted.length >> 1] + 60;
  let runs = 0;
  let inInk = false;
  for (let x = Math.max(0, Math.floor(box.x0)); x < Math.ceil(box.x1); x++) {
    let ink = false;
    for (let y = Math.max(0, Math.floor(box.y0)); y < Math.ceil(box.y1) && !ink; y++) ink = px[y * w + x] > floor;
    if (ink && !inInk) runs++;
    inInk = ink;
  }
  return runs;
}

/** docs/SPEC.md, Scenes: the order a story's scenes keep, any of them skipped. */
const LINEUP = ["sky", "clock", "out", "fleet", "year", "trust", "built", "constellation", "card"];

/** Measured on 24 November on the sample, light-ten, prompts-only and zero-alone: 0.73 to 0.76 for the page's own layout at ba54487, 0.95 to 0.96 for the port of card.rs. */
const CARD_WORDS_SSIM = 0.85;

const CARD_WORDS_CROP = {
  wide: "crop=600:675:580:0,format=gray",
  feed: "crop=1080:710:0:640,format=gray",
  story: "crop=1080:930:0:980,format=gray",
};

/**
 * How alike two cards' words are: SSIM of the typography panel (right of the mark on wide, below it on feed and story),
 * in grey. The mark's noise differs between the renderers; the words must not.
 */
function wordsSsim(a, b, shape = "wide") {
  const crop = CARD_WORDS_CROP[shape];
  const r = spawnSync("ffmpeg", ["-v", "info", "-i", a, "-i", b, "-lavfi", `[0]${crop}[x];[1]${crop}[y];[x][y]ssim`, "-f", "null", "-"], { encoding: "utf8" });
  const m = /All:([\d.]+)/.exec(r.stderr ?? "");
  return m ? Number(m[1]) : 0;
}

/** The system pasteboard's change count, read without reading what is on it. */
function pasteboardCount() {
  if (process.platform !== "darwin") return null;
  const r = spawnSync("osascript", ["-l", "JavaScript", "-e", 'ObjC.import("AppKit"); $.NSPasteboard.generalPasteboard.changeCount'], { encoding: "utf8" });
  return r.status === 0 ? Number(r.stdout.trim()) : null;
}

async function main(argv) {
  const o = args(argv);
  if (o.help) return console.log(HELP), EXIT.ok;
  const run = loadRun(o.run);
  const { paths, meta } = run;
  envGuard(paths);
  needTools(["ffmpeg"]);
  const cli = join(paths.src, "cli");
  const wywo = join(cli, "bin", "wywo.js");
  const synthetic = ["--only-dirs", "--claude-dir", join(paths.home, ".claude"), "--agent", "off"];
  const cap = captureDir(run, `story-${o.engine}${o.before ? "-before" : ""}`, `story.html from file:// in Playwright ${o.engine}`);
  const c = checker(`${o.engine}: `);

  const out = outDir(paths, `story-${o.engine}`);
  const made = spawnSync("node", [wywo, ...synthetic, "--no-open", "--numbers", "--out-dir", out], { env: appEnv(paths), encoding: "utf8", timeout: 300_000 });
  writeFileSync(join(cap, "command.txt"), `--- stdout\n${made.stdout}--- stderr\n${made.stderr}--- exit ${made.status ?? made.signal}\n`);
  if (made.status !== 0) throw new Refusal(`wywa --no-open failed (exit ${made.status ?? made.signal}); see ${join(cap, "command.txt")}`, EXIT.failed);
  c.read("page", paths, join(out, "recap.json"));
  let linkedStoryUrl;
  if (o.only.includes("commands")) {
    const linkedOut = outDir(paths, `story-${o.engine}-links`);
    const args = [wywo, ...synthetic, "--recap", join(out, "recap.json"), "--no-open", "--out-dir", linkedOut];
    const env = appEnv(paths, { WYWO_LINK_ENDPOINT: "http://127.0.0.1:1" });
    const linked = spawnSync("node", args, { env, encoding: "utf8", timeout: 300_000 });
    writeFileSync(join(cap, "command-links.txt"), `$ node ${args.join(" ")}\n--- stdout\n${linked.stdout}--- stderr\n${linked.stderr}--- exit ${linked.status ?? linked.signal}\n`);
    if (linked.status !== 0) throw new Refusal(`could not make the story with links enabled; see ${join(cap, "command-links.txt")}`, EXIT.failed);
    linkedStoryUrl = pathToFileURL(join(linkedOut, "story.html")).href;
  }
  const cliPost = made.stdout.slice(made.stdout.indexOf("\n\n") + 2).trim();
  const recap = JSON.parse(readFileSync(join(out, "recap.json"), "utf8"));
  const labels = [...new Set([...(recap.projects ?? []).map((p) => p.label), recap.agentWork?.longestRun?.projectLabel])].filter((l) => typeof l === "string" && l.trim().length >= 3);
  const storyUrl = pathToFileURL(join(out, "story.html")).href;

  const pw = createRequire(join(paths.src, "story", "package.json"))("playwright");
  let launchOpts = { headless: true, args: ["--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--autoplay-policy=user-gesture-required"] };
  if (o.engine === "webkit") {
    const expected = pw.webkit.executablePath();
    const path = existsSync(expected) ? expected : process.env.WEBKIT_PATH;
    if (!path || !existsSync(path)) throw new Refusal(`Playwright's WebKit is not installed at ${expected} and WEBKIT_PATH names none; ls -d ~/Library/Caches/ms-playwright/webkit-*/pw_run.sh lists installed ones`, EXIT.prereq);
    launchOpts = { executablePath: path === expected ? undefined : path };
  }
  const lock = join(paths.tmp, "browser");
  const held = claimLock(lock, paths.id);
  if (held.busy) throw new Refusal(`this run already has a browser open (${lock}); one browser per run`, EXIT.busy);
  const browser = await pw[o.engine].launch(launchOpts);
  const mine = procs();
  const myGroup = mine.find((p) => p.pid === process.pid)?.pgid;
  for (const g of new Set(mine.filter((p) => (p.ppid === process.pid || p.args.includes(paths.tmp)) && p.pgid !== myGroup).map((p) => p.pgid))) own(paths, { kind: "group", value: g, mark: "created", what: `${o.engine} browser` });
  const net = [];
  const errors = [];
  const ctx = await browser.newContext({ viewport: { width: 540, height: 960 }, deviceScaleFactor: 1, ...(o.engine === "chromium" ? { permissions: ["clipboard-read", "clipboard-write"] } : {}) });
  await ctx.addInitScript(() => {
    window.__opened = [];
    window.open = (url) => (window.__opened.push(String(url)), null);
  });
  await ctx.route("**/*", (r) => {
    const u = r.request().url();
    if (/^(file|data|blob):/.test(u)) return r.continue();
    net.push(u);
    return r.abort();
  });
  const newPage = async () => {
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    return page;
  };
  const stage = (page, file) => page.locator("#stage").screenshot({ path: join(cap, file) });
  let still = null;
  /** A still of the stage at a story time, from its own page opened paused there, so the driven page's frame loop cannot redraw it first. */
  const capture = async (file, t, extra = "") => {
    still ??= await newPage();
    await still.goto(`${storyUrl}?paused=1&nosound=1&t=${Math.round(t)}${extra}`);
    await still.waitForFunction(() => !!window.story, null, { timeout: 30_000 });
    await still.waitForTimeout(300);
    await stage(still, file);
  };

  try {
    if (o.only.includes("reading")) await reading(o, c, { paths, cli, synthetic, cap, newPage, stage, storyUrl });
    let page = null;
    if (o.only.some((x) => ["scenes", "hide", "agree", "look", "year", "access", "commands", "share"].includes(x))) {
      page = await newPage();
      await page.goto(storyUrl);
      await page.waitForFunction(() => !!window.story, null, { timeout: 30_000 });
    }
    if (o.only.includes("scenes")) await scenes(o, c, { page, stage, capture });
    if (o.only.includes("hide")) await hide(o, c, { page, labels, capture });
    if (o.only.includes("agree")) await agree(o, c, { page, run, cap, recap });
    if (o.only.includes("look")) await look(o, c, { page, run, cap });
    if (o.only.includes("year")) await year(o, c, { page, run, recap, out, cap, newPage, capture });
    if (o.only.includes("access")) await access(o, c, { recap, out, cap, newPage });
    if (o.only.includes("commands")) await commands(o, c, { page, cap, newPage, linkedStoryUrl });
    if (o.only.includes("share")) await share(o, c, { page, cap, stage, cliPost, out, paths });
    c.check("the page asked for nothing off the disk", net.length === 0, net.slice(0, 3).join(", "));
    c.check("no page error", errors.length === 0, errors.slice(0, 3).join(" | "));
  } finally {
    await browser.close();
    releaseLock(lock, paths.id);
  }
  writeFileSync(join(cap, "results.json"), JSON.stringify({ rev: meta.rev, engine: o.engine, before: Boolean(o.before), results: c.results }, null, 2));
  console.log(`story: ${meta.rev.slice(0, 10)} ${PLATFORM} ${o.engine}; captures in ${cap}`);
  return c.done();
}

async function reading(o, c, { paths, cli, synthetic, cap, newPage, stage, storyUrl }) {
  const page = await newPage();
  if (o.before) {
    await page.goto(storyUrl);
    await page.waitForFunction(() => document.documentElement.dataset.storyFrameAt, null, { timeout: 30_000 });
    const at = await page.evaluate(() => Number(document.documentElement.dataset.readingFrameAt) || 0);
    c.check("reading: the reading screen drew before the story", at > 0, at ? `at ${at}` : "the page opened on a finished story: no reading screen");
    return page.close();
  }
  const pkg = join(paths.dir, "pkg", "slowread");
  own(paths, { kind: "dir", value: join(paths.dir, "pkg"), mark: "created", what: "stand-in packages" });
  rmSync(pkg, { recursive: true, force: true });
  cpSync(cli, pkg, { recursive: true, filter: (s) => !/^(dist|node_modules)(\/|$)/.test(relative(cli, s)) });
  const engine = join(pkg, "vendor", PLATFORM, "wrapped");
  writeFileSync(engine, `#!/bin/sh\nsleep 3\nexec '${join(cli, "vendor", PLATFORM, "wrapped")}' "$@"\n`);
  chmodSync(engine, 0o755);
  const out = outDir(paths, `reading-${o.engine}`);
  const calls = join(paths.tmp, `calls-reading-${o.engine}`);
  rmSync(calls, { force: true });
  const file = join(out, "story.html");
  const child = spawn("node", [join(pkg, "bin", "wywo.js"), ...synthetic, "--out-dir", out], { env: appEnv(paths, { WYWO_VERIFY_CALLS: calls }), stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  const exited = new Promise((res) => child.on("exit", (code) => res(code)));
  const end = Date.now() + 15_000;
  while (!(existsSync(calls) && readFileSync(calls, "utf8").includes(`open [${file}]`)) && Date.now() < end) await sleep(10);
  c.check("reading: the command opened story.html before reading", existsSync(calls), existsSync(calls) ? "" : "open was never called");
  await page.goto(pathToFileURL(file).href, { waitUntil: "commit" });
  const readingAt = await page
    .waitForFunction(() => Number(document.documentElement.dataset.readingFrameAt) || 0, null, { timeout: 15_000, polling: 10 })
    .then((h) => h.jsonValue())
    .catch(() => 0);
  c.check("reading: the reading screen drew while the engine read", readingAt > 0 && !existsSync(join(out, "recap.json")), readingAt ? "" : "no reading frame");
  const sampler = await sampleFrames(page, o.engine);
  await sleep(1200);
  await stage(page, "reading.png");
  const storyAt = await page
    .waitForFunction(() => Number(document.documentElement.dataset.storyFrameAt) || 0, null, { timeout: 30_000, polling: 10 })
    .then((h) => h.jsonValue())
    .catch(() => 0);
  await sleep(2000);
  const frames = await sampler.stop();
  await stage(page, "reading-then-story.png");
  const recapAt = existsSync(join(out, "recap.json")) ? statSync(join(out, "recap.json")).mtimeMs : 0;
  c.check("reading: then the story started in the same tab, with no reload", storyAt > readingAt && readingAt > 0, storyAt ? `${storyAt - readingAt} ms after the reading screen` : "the story never started");
  c.check("reading: the story started within 1 s of the scan ending", storyAt > 0 && recapAt > 0 && storyAt - recapAt <= 1000, `${Math.round(storyAt - recapAt)} ms after recap.json was written`);
  const bright = frames.map(brightPixels);
  c.check("reading: frames were sampled from the reading screen to 2 s into the story", bright.length >= 10, `${bright.length} frames (${o.engine === "chromium" ? "screencast" : "screenshots"})`);
  c.check("reading: none of them is blank", bright.length > 0 && Math.min(...bright) >= 40, `fewest bright pixels ${bright.length ? Math.min(...bright) : "none"}, ${bright.filter((n) => n < 40).length} blank`);
  c.check("reading: the reading screen let go of its canvas", await page.evaluate(() => !document.querySelector("canvas.reading")));
  const code = await Promise.race([exited, sleep(180_000).then(() => "timeout")]);
  writeFileSync(join(cap, "reading-command.txt"), `--- stdout\n${stdout}--- stderr\n${stderr}--- exit ${code}\n`);
  c.check("reading: the command finished its share files and exited 0", code === 0, `exit ${code}`);
  if (code === 0) c.read("reading", paths, join(out, "recap.json"));
  await page.close();
}

/** Every frame the page paints, from Chromium's screencast as story/scripts/reading.ts takes them, or WebKit's screenshots back to back. */
async function sampleFrames(page, engine) {
  const out = [];
  if (engine === "chromium") {
    const cdp = await page.context().newCDPSession(page);
    cdp.on("Page.screencastFrame", (f) => {
      out.push(Buffer.from(f.data, "base64"));
      cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
    });
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 60, everyNthFrame: 1 });
    return { stop: async () => (await cdp.send("Page.stopScreencast"), await cdp.detach(), out) };
  }
  let running = true;
  const loop = (async () => {
    while (running) {
      const shot = await page.screenshot({ type: "jpeg", quality: 60 }).catch(() => null);
      if (shot) out.push(shot);
    }
  })();
  return { stop: async () => ((running = false), await loop, out) };
}

const state = (page) =>
  page.evaluate(() => {
    const s = window.story;
    return {
      pos: Math.round(s.position()),
      playing: s.playing(),
      dur: s.durationMs,
      scenes: s.scenes.map((x) => ({ id: x.id, start: x.startMs })),
      sound: s.sound(),
      fullscreen: typeof s.fullscreen === "function" ? s.fullscreen() : { supported: false, active: false },
    };
  });
const sceneAt = (s, pos = s.pos) => s.scenes.filter((x) => pos >= x.start).length - 1;

async function startPlay(page) {
  if (await page.locator("#play-start").isVisible()) {
    await page.click("#play-start");
    await page.waitForTimeout(150);
  }
}

async function scenes(o, c, { page, stage, capture }) {
  const box = await page.locator("#stage").boundingBox();
  const tap = async (fx) => {
    await page.mouse.click(box.x + box.width * fx, box.y + box.height / 2);
    await page.waitForTimeout(100);
    return state(page);
  };
  let s = await state(page);
  const visited = [sceneAt(s)];
  if (!o.before) {
    c.check("scenes: opens on the Play screen with sound waiting and no auto-fullscreen", !s.playing && s.pos === 0 && !s.sound.unlocked && !s.fullscreen.active && (await page.locator("#play-start").isVisible()), `${s.pos} ms, ${s.sound.state}`);
    await page.click("#play-start");
    await page.waitForTimeout(200);
    s = await state(page);
    c.check("scenes: Play starts the film, unlocks sound, requests fullscreen and shows the hint", s.playing && s.pos > 0 && s.sound.unlocked && !s.sound.muted && (!s.fullscreen.supported || s.fullscreen.active) && (await page.locator("#hint").isVisible()), `${s.pos} ms, fs ${JSON.stringify(s.fullscreen)}`);
    if (s.fullscreen.supported) {
      await page.keyboard.press("f");
      await page.waitForTimeout(150);
      const exited = await state(page);
      c.check("scenes: F toggles fullscreen off without pausing", !exited.fullscreen.active && exited.playing, JSON.stringify(exited.fullscreen));
    }
    await page.locator("#play-screen").waitFor({ state: "hidden" });
    await page.waitForTimeout(100);
    const s1 = await tap(0.5);
    c.check("scenes: a tap in the middle pauses in the same scene and clears the hint",
      s1.sound.unlocked && !s1.sound.muted && !s1.playing && sceneAt(s1) === sceneAt(s)
        && (await page.locator("#playmark[data-state=paused]").isVisible()) && (await page.locator("#hint.gone, #hint[hidden]").count()) === 1,
      `${s.pos} -> ${s1.pos} ms`);
    const s2 = await tap(0.8);
    c.check("scenes: a tap on the right goes to the next scene", sceneAt(s2) === sceneAt(s1) + 1, `${s1.scenes[sceneAt(s1)].id} -> ${s2.scenes[sceneAt(s2)].id}`);
    await page.waitForFunction((start) => window.story.position() - start > 1500, s2.scenes[sceneAt(s2)].start, { timeout: 30_000, polling: 50 });
    const s3 = await tap(0.15);
    c.check("scenes: a tap on the left restarts the scene", sceneAt(s3) === sceneAt(s2) && s3.pos - s3.scenes[sceneAt(s3)].start < 300, `${s3.pos} ms`);
    const s4 = await tap(0.15);
    c.check("scenes: a second tap on the left goes back a scene", sceneAt(s4) === sceneAt(s3) - 1, s4.scenes[sceneAt(s4)].id);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(500);
    const h1 = await state(page);
    await page.waitForTimeout(500);
    const h2 = await state(page);
    c.check("scenes: holding pauses", !h1.playing && h1.pos === h2.pos && (await page.locator("#playmark[data-state=paused]").isVisible()), `${h1.pos} = ${h2.pos} ms`);
    await page.mouse.up();
    await page.waitForTimeout(400);
    const h3 = await state(page);
    c.check("scenes: letting go resumes in the same scene", h3.playing && h3.pos > h2.pos && sceneAt(h3) === sceneAt(h2), `${h2.pos} -> ${h3.pos} ms`);
    await page.keyboard.press("Space");
    await page.waitForTimeout(300);
    const k1 = await state(page);
    await page.waitForTimeout(400);
    const k2 = await state(page);
    c.check("scenes: Space pauses", !k1.playing && k1.pos === k2.pos, `${k1.pos} = ${k2.pos} ms`);
    await page.keyboard.press("m");
    const muted = (await state(page)).sound.muted && (await page.locator("#mute").getAttribute("aria-pressed")) === "false";
    await page.click("#mute");
    c.check("scenes: M mutes and the button unmutes", muted && !(await state(page)).sound.muted && (await page.locator("#mute").getAttribute("aria-pressed")) === "true");
    await page.keyboard.press("r");
    await page.keyboard.press("Space");
    await page.waitForTimeout(200);
    s = await state(page);
    visited.length = 0;
    visited.push(sceneAt(s));
    for (let i = 1; i <= s.scenes.length; i++) {
      await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(150);
      s = await state(page);
      if (s.pos < s.dur) visited.push(sceneAt(s));
    }
  }
  const inOrder = visited.length === s.scenes.length && visited.every((v, i) => v === i);
  c.check("scenes: → reaches every scene in order", inOrder, `${visited.map((v) => s.scenes[v]?.id).join(", ")} of ${s.scenes.length}`);
  const ids = s.scenes.map((x) => x.id);
  const lineup = ids.every((id, i) => LINEUP.includes(id) && (i === 0 || LINEUP.indexOf(id) > LINEUP.indexOf(ids[i - 1])));
  c.check("scenes: the scenes keep the SPEC's order, time without you first and Trust after the fleet", lineup && ids[0] === "sky" && !ids.includes("voices"), ids.join(", "));
  const end = !o.before && s.pos === s.dur && (await page.locator("#replay").isVisible()) && (await page.locator("#share").isVisible());
  c.check("scenes: past the last scene, replay and the share actions show", end, `${s.pos} of ${s.dur} ms`);
  if (o.before) return;
  await stage(page, "end.png");
  const beats = await page.evaluate(() => window.story.beats.map((b) => ({ scene: b.scene, start: b.start, end: b.end })));
  for (const [i, sc] of s.scenes.entries()) {
    const last = beats.filter((b) => b.scene === sc.id).pop();
    await capture(`scene-${String(i + 1).padStart(2, "0")}-${sc.id}.png`, last ? last.start + (last.end - last.start) * 0.92 : sc.start);
  }
  await page.click("#replay");
  await page.waitForTimeout(200);
  const r = await state(page);
  c.check("scenes: replay starts again from the top", r.pos < 600 && r.playing, `${r.pos} ms`);
  await page.keyboard.press("Space");
  for (let i = 0; i < r.scenes.length + 1; i++) await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(200);
}

async function hide(o, c, { page, labels, capture }) {
  const drawn = () =>
    page.evaluate(() => {
      const s = window.story;
      const seen = new Set();
      s.audit.on = true;
      for (const b of s.beats) for (const f of [0.55, 0.92]) {
        s.renderAt(b.start + (b.end - b.start) * f);
        for (const d of s.audit.draws) seen.add(d.s);
      }
      s.audit.on = false;
      return [...seen];
    });
  const leaks = (texts) => labels.filter((l) => texts.some((t) => t.includes(l)));
  c.check("hide: the recap has personal text to hide", labels.length > 0, `${labels.length} project labels`);
  if (await page.isChecked("#hide")) await page.keyboard.press("h");
  const shown = await drawn();
  const standIns = (texts) => texts.filter((t) => /\bProject [A-Z]\b|one project/.test(t));
  const final = (texts, how) => c.check(`hide: ${how}, no personal text is drawn and stand-ins take its place`, leaks(texts).length === 0 && standIns(texts).length > 0, `${leaks(texts).length} labels, ${standIns(texts).length} stand-ins in ${texts.length} drawn strings`);
  if (o.before) return void final(shown, "with the switch off");
  c.check("hide: with the switch off, the personal text is drawn", leaks(shown).length > 0, `${leaks(shown).length} of ${labels.length} labels in ${shown.length} drawn strings`);
  await page.keyboard.press("h");
  await page.waitForTimeout(100);
  const hidden = await drawn();
  c.check("hide: H turns the switch on", await page.isChecked("#hide"));
  final(hidden, "with it on");
  const built = await page.evaluate(() => window.story.beats.find((b) => b.scene === "built"));
  if (built) await capture("hidden-projects.png", built.start + (built.end - built.start) * 0.55, "&hide=1");
  await page.keyboard.press("h");
}

/** Every line the scenes draw, frame by frame, with wrapped text whole, at 55 % and 92 % of each beat. */
async function lines(page) {
  return page.evaluate(() => {
    const s = window.story;
    const frames = [];
    s.audit.on = true;
    for (const b of s.beats) for (const f of [0.55, 0.92]) {
      s.renderAt(b.start + (b.end - b.start) * f);
      frames.push({ draws: s.audit.draws.filter((d) => d.a > 0.05).map((d) => ({ s: d.s })), wraps: (s.audit.wraps ?? []).map((w) => ({ whole: w.whole, lines: [...w.lines] })) });
    }
    s.audit.on = false;
    return frames;
  });
}

async function agree(o, c, { page, run, cap, recap }) {
  const { contradictions, saidIn } = await import(pathToFileURL(join(run.cfg.repo, "story", "scripts", "contradictions.mjs")).href);
  const said = [...new Set((await lines(page)).flatMap((f) => saidIn(f.draws, f.wraps)))];
  writeFileSync(join(cap, "lines.txt"), said.join("\n") + "\n");
  const found = contradictions(said, recap);
  c.check("agree: no line any scene draws contradicts another", said.length > 0 && found.length === 0, found.length ? found.join(" | ") : `${said.length} lines read`);
}

/**
 * The look, locked 2 December (docs/SPEC.md): text is the only mark on the type layer that is not a star, read from
 * `story.marksDrawn()` at 15, 55 and 92 % of every beat; and each scene's light, from `story.lightAt(ms)` every 10 ms,
 * peaks at the bloom exactly once, counted by this checkout's story/scripts/bloom.mjs.
 */
async function look(o, c, { page, run, cap }) {
  const { blooms } = await import(pathToFileURL(join(run.cfg.repo, "story", "scripts", "bloom.mjs")).href);
  const raw = await page.evaluate(() => {
    const s = window.story;
    if (typeof s.marksDrawn !== "function" || typeof s.lightAt !== "function") return null;
    const marks = new Set();
    let frames = 0;
    for (const b of s.beats)
      for (const f of [0.15, 0.55, 0.92]) {
        s.renderAt(b.start + (b.end - b.start) * f);
        frames++;
        for (const m of s.marksDrawn()) marks.add(`${b.id}: ${m}`);
      }
    const light = s.scenes.map((sc) => {
      const exposures = [];
      for (let t = sc.startMs; t < sc.endMs; t += 10) exposures.push(s.lightAt(t).exposure);
      return { id: sc.id, exposures };
    });
    return { marks: [...marks], frames, light };
  });
  const r = raw && { marks: raw.marks, frames: raw.frames, peaks: raw.light.map((x) => ({ id: x.id, n: blooms(x.exposures) })) };
  writeFileSync(join(cap, "look.json"), JSON.stringify(r, null, 1));
  c.check("look: text is the only mark on the type layer that is not a star", !!r && r.frames > 0 && r.marks.length === 0, r ? (r.marks.length ? r.marks.join(", ") : `${r.frames} frames`) : "the page has no marksDrawn or lightAt");
  c.check("look: each scene's light rises to its bloom exactly once", !!r && r.peaks.length > 0 && r.peaks.every((p) => p.n === 1), r ? r.peaks.map((p) => `${p.id} ${p.n}`).join(", ") : "the page has no lightAt");
}

/**
 * "How your year changed": shown exactly when the shared rule (share-link/shared/year.mjs, through the checker) finds three months, drawing its
 * numbers. The engine's recap is checked first. The synthetic home's months are too thin to qualify, so the same built
 * page is then opened with a made-up climbing year spliced into that recap (`splicedYear`), a stand-in that proves the
 * drawn path, and every line that page draws goes through the claim checker too.
 */
async function year(o, c, { page, run, recap, out, cap, newPage, capture }) {
  const { contradictions, saidIn, yearFacts } = await import(pathToFileURL(join(run.cfg.repo, "story", "scripts", "contradictions.mjs")).href);
  const shownAsRuled = async (p, r, label) => {
    const facts = yearFacts(r);
    const beat = await p.evaluate(() => window.story.beats.find((b) => b.id === "year") ?? null);
    const why = facts ? `${facts.months.length} months qualify, ${facts.first.month} to ${facts.last.month}` : r?.timeline ? "fewer than 3 months qualify" : "the recap has no timeline";
    c.check(`year: ${label}: the scene is in the story exactly when three months qualify`, Boolean(beat) === Boolean(facts), `${beat ? "shown" : "skipped"}; ${why}`);
    return { facts, beat };
  };
  await shownAsRuled(page, recap, "the engine's recap");

  const { spliced, file } = yearPage(out, recap);
  const yp = await newPage();
  await yp.goto(`${pathToFileURL(file).href}?paused=1&nosound=1`);
  await yp.waitForFunction(() => !!window.story, null, { timeout: 30_000 });
  const { facts, beat } = await shownAsRuled(yp, spliced, "a made-up climbing year spliced in");
  if (!beat || !facts) return yp.close();
  const drawn = await yp.evaluate((b) => {
    const s = window.story;
    s.audit.on = true;
    s.renderAt(b.start + (b.end - b.start) * 0.92);
    const out = s.audit.draws.filter((d) => d.a > 0.05).map((d) => d.s);
    s.audit.on = false;
    return out;
  }, beat);
  const same = facts.first.ratio === facts.last.ratio;
  const words = { grew: `It grew from ${facts.first.ratio} in ${facts.first.month}.`, eased: `It eased off from ${facts.first.ratio} in ${facts.first.month}.`, steady: same ? `It held steady from ${facts.first.month}.` : `It held steady: ${facts.first.ratio} in ${facts.first.month}.` }[facts.trend];
  const want = [facts.last.ratio, `agent hours for every hour you were there, in ${facts.last.month}.`, words];
  // The label may wrap onto two lines: read the frame as sentences.
  const whole = drawn.join(" ");
  const missing = want.filter((w) => !drawn.includes(w) && !whole.includes(w));
  c.check("year: it draws the last month's number and the first month's, in the words the 1.5x rule gives", missing.length === 0, missing.length ? `missing ${missing.map((m) => JSON.stringify(m)).join(", ")}` : want.join(" | "));
  const said = [...new Set((await lines(yp)).flatMap((f) => saidIn(f.draws, f.wraps)))];
  writeFileSync(join(cap, "lines-year.txt"), said.join("\n") + "\n");
  const found = contradictions(said, spliced);
  c.check("year: no line on that page contradicts another or its recap", said.length > 0 && found.length === 0, found.length ? found.join(" | ") : `${said.length} lines read`);
  await yp.close();
  const still = await newPage();
  await still.goto(`${pathToFileURL(file).href}?paused=1&nosound=1&t=${Math.round(beat.start + (beat.end - beat.start) * 0.92)}`);
  await still.waitForFunction(() => !!window.story, null, { timeout: 30_000 });
  await still.waitForTimeout(300);
  await still.locator("#stage").screenshot({ path: join(cap, "year.png") });
  await still.close();
}

/** The command's story.html with a made-up climbing year spliced into its recap (`splicedYear`), as `story-year.html`. */
function yearPage(out, recap) {
  const spliced = { ...recap, timeline: splicedYear(recap) };
  const html = readFileSync(join(out, "story.html"), "utf8").replace(/(<script id="recap" type="application\/json">)[\s\S]*?(<\/script>)/, (_, a, b) => `${a}${JSON.stringify(spliced).replace(/</g, "\\u003c")}${b}`);
  const file = join(out, "story-year.html");
  writeFileSync(file, html);
  return { spliced, file };
}

/**
 * The canvas draws every fact, so a screen reader hears only what the page gives it as text. Paused in "How your year
 * changed" on the spliced page, every string the canvas draws must be in the accessibility tree: Chromium's own, from
 * the DevTools protocol, or Playwright's aria snapshot in WebKit. → steps through the scenes and the canvas takes each
 * one's name; Read as text is the first Tab stop and holds every scene's title and words. `--before` removes the
 * page's text (the region, the live region and the text version) before reading the tree.
 */
async function access(o, c, { recap, out, cap, newPage }) {
  const url = pathToFileURL(yearPage(out, recap).file).href;
  const ready = (p) => p.waitForFunction(() => !!window.story, null, { timeout: 30_000 });
  const frames = (p) => p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const p = await newPage();
  await p.goto(`${url}?paused=1&nosound=1`);
  await ready(p);
  const beat = await p.evaluate(() => window.story.beats.find((b) => b.scene === "year") ?? null);
  if (!beat) {
    c.check("access: the spliced page has a year scene to pause in", false, "no year beat");
    return p.close();
  }
  const at = beat.end - 650;
  await p.goto(`${url}?paused=1&nosound=1&t=${at}`);
  await ready(p);
  await frames(p);
  if (o.before) await p.evaluate(() => ["story-words", "story-live", "text-view"].forEach((id) => document.getElementById(id)?.remove()));
  const visible = await p.evaluate(() => {
    const s = window.story;
    s.audit.on = true;
    s.renderAt(s.position());
    const drawn = s.audit.draws.filter((d) => d.a > 0.05).map((d) => d.s);
    s.audit.on = false;
    return drawn;
  });
  let names;
  if (o.engine === "chromium") {
    const cdp = await p.context().newCDPSession(p);
    names = (await cdp.send("Accessibility.getFullAXTree")).nodes.filter((n) => !n.ignored).map((n) => n.name?.value ?? "").filter(Boolean);
    await cdp.detach();
  } else names = (await p.locator("body").ariaSnapshot()).split("\n").map((l) => l.replace(/\\(.)/g, "$1"));
  const heard = names.join("\n");
  const missing = visible.filter((w) => !heard.includes(w));
  const label = await p.locator("canvas").first().getAttribute("aria-label");
  writeFileSync(join(cap, "accessibility.json"), JSON.stringify({ engine: o.engine, at, hasYearScene: true, canvasName: label, visibleWords: visible, missing, accessibleNames: names }, null, 2) + "\n");
  await p.locator("#stage").screenshot({ path: join(cap, "year-accessibility.png") });
  c.check("access: paused in the year, every string the canvas draws is in the accessibility tree", visible.length > 0 && missing.length === 0, missing.length ? `${missing.length} of ${visible.length} missing: ${missing.slice(0, 4).map((m) => JSON.stringify(m)).join(", ")}` : `${visible.length} strings`);
  if (o.before) return p.close();
  c.check("access: the canvas is named for the scene it shows", !!label?.startsWith("How your year changed"), JSON.stringify(label));

  await p.goto(`${url}?paused=1&nosound=1`);
  await ready(p);
  const titles = await p.evaluate(() => window.story.scenes.map((s) => s.title));
  const labels = [];
  for (let k = 0; k < titles.length; k++) {
    if (k) {
      await p.keyboard.press("ArrowRight");
      await p.keyboard.press("Space");
    }
    await frames(p);
    labels.push(await p.locator("canvas").first().getAttribute("aria-label"));
  }
  const want = titles.map((t, k) => `${t}, scene ${k + 1} of ${titles.length}`);
  c.check("access: → names the canvas for each scene in turn", labels.join("|") === want.join("|"), labels.join(" | "));

  await p.goto(`${url}?paused=1&nosound=1`);
  await ready(p);
  await p.keyboard.press(o.engine === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab");
  const first = await p.evaluate(() => document.activeElement?.id);
  await p.keyboard.press("Enter");
  const text = (await p.locator("#text-view").textContent()) ?? "";
  const words = await p.evaluate(() => {
    const s = window.story;
    s.audit.on = true;
    const drawn = s.beats.flatMap((b) => {
      s.renderAt(b.end - 420);
      return s.audit.draws.filter((d) => d.a > 0.05).map((d) => d.s);
    });
    s.audit.on = false;
    s.renderAt(s.position());
    return drawn;
  });
  const lacking = [...titles, ...words].filter((w) => !text.includes(w));
  writeFileSync(join(cap, "story-as-text.txt"), (await p.locator("#text-view").innerText()) + "\n");
  const modal = await p.evaluate(() => document.getElementById("text-view").matches(":modal"));
  c.check("access: Read as text is the first Tab stop and opens a modal dialog holding every scene's title and every string each beat draws once settled", first === "read-btn" && modal && lacking.length === 0, first !== "read-btn" ? `first stop ${first}` : !modal ? "not modal" : lacking.length ? `missing ${lacking.slice(0, 3).map((w) => JSON.stringify(w)).join(", ")}` : `${titles.length} scenes, ${words.length} strings`);
  await p.close();
}

async function commands(o, c, { page, cap, newPage, linkedStoryUrl }) {
  if (!o.before) {
    await startPlay(page);
    const s = await state(page);
    if (s.pos < s.dur) for (let i = 0; i < s.scenes.length + 1; i++) await page.keyboard.press("ArrowRight");
    await page.locator("#share").waitFor({ state: "visible" });
    c.check("commands: the card hides the link note when the command has links off", !await page.locator("#link-note").isVisible());
  }
  const linked = await newPage();
  await linked.goto(`${linkedStoryUrl}?paused=1&nosound=1&t=${o.before ? 0 : 999999}`);
  await linked.waitForFunction(() => !!window.story);
  if (!o.before) await linked.locator("#share").waitFor({ state: "visible" });
  const codes = linked.locator("#share code");
  const n = await codes.count();
  const shown = [];
  for (let i = 0; i < n; i++) if (await codes.nth(i).isVisible()) shown.push(i);
  c.check("commands: the card scene shows a command", shown.length > 0, `${shown.length} of ${n} visible`);
  const linkNote = ((await linked.locator("#link-note").textContent()) ?? "").replace(/\s+/g, " ").trim();
  c.check("commands: a non-interactive run offers the link command without a key prompt", linkNote === "For a full share link, run npx wywa --link.", JSON.stringify(linkNote));
  for (const i of shown) {
    const el = codes.nth(i);
    const { text, pairs, ligatures } = await el.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const t = node.firstChild;
      const pairs = [];
      for (let k = 0; t && k + 1 < t.data.length; k++) {
        if (t.data[k] !== "-" || t.data[k + 1] !== "-") continue;
        const r = document.createRange();
        r.setStart(t, k);
        r.setEnd(t, k + 2);
        const b = r.getBoundingClientRect();
        pairs.push({ x0: b.left - box.left, x1: b.right - box.left, y0: b.top - box.top, y1: b.bottom - box.top });
      }
      const cs = getComputedStyle(node);
      return { text: node.textContent, pairs, ligatures: `${cs.fontVariantLigatures} | ${cs.fontFeatureSettings}` };
    });
    c.check(`commands: ${JSON.stringify(text)} is set with ligatures off`, /^none \|/.test(ligatures) && /"liga" 0/.test(ligatures) && /"calt" 0/.test(ligatures), ligatures);
    const png = await el.screenshot({ path: join(cap, `command-${i + 1}.png`) });
    if (!pairs.length) continue;
    const runs = pairs.map((b) => inkRuns(greyOf(png), b));
    c.check(`commands: ${JSON.stringify(text)} draws each "--" as two marks`, runs.every((r) => r === 2), `${runs.join(", ")} mark(s) per "--", in command-${i + 1}.png`);
  }
  await linked.close();
}

async function share(o, c, { page, cap, stage, cliPost, out, paths }) {
  const before = pasteboardCount();
  if (!o.before) {
    await startPlay(page);
    const s = await state(page);
    if (s.pos < s.dur) for (let i = 0; i < s.scenes.length + 1; i++) await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(300);
  }
  const visible = await page.locator("#share").isVisible();
  c.check("share: the card scene shows the share actions", visible);
  const folder = (await page.locator("#folder").textContent()) ?? "";
  if (!o.before) c.check("share: it names the folder the files are in", folder.includes(`~/${relative(paths.home, out)}`), folder);
  const readClip = () =>
    page.evaluate(async () => {
      try {
        const item = (await navigator.clipboard.read())[0];
        const blob = await item.getType("image/png");
        const bmp = await createImageBitmap(blob);
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let bin = "";
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return { size: `${bmp.width}x${bmp.height}`, b64: btoa(bin) };
      } catch (e) {
        return { size: `nothing: ${e.message}` };
      }
    });
  const clicked = await page.click("#copy", { timeout: 3000 }).then(() => true, () => false);
  await page.waitForTimeout(800);
  const clip = clicked ? await readClip() : { size: "the Copy card button could not be pressed" };
  if (clip.b64) writeFileSync(join(cap, "clipboard-card.png"), Buffer.from(clip.b64, "base64"));
  c.check("share: Copy card puts the 1200 × 675 card on the clipboard", clip.size === "1200x675", clip.size);
  await page.click("#post-x", { timeout: 3000 }).catch(() => {});
  await page.click("#post-bsky", { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(300);
  const opened = await page.evaluate(() => window.__opened);
  const x = opened.find((u) => u.startsWith("https://x.com/intent/post?text=")) ?? "";
  const b = opened.find((u) => u.startsWith("https://bsky.app/intent/compose?text=")) ?? "";
  const text = (u) => decodeURIComponent(u.split("text=")[1] ?? "");
  c.check("share: Post on X opens X's compose window carrying npx wywa", text(x).includes("npx wywa"), x ? `${text(x).length} characters` : "no compose link");
  c.check("share: Post on Bluesky opens Bluesky's carrying npx wywa", text(b).includes("npx wywa"), b ? `${text(b).length} characters` : "no compose link");
  if (o.before) return;
  const pill = await page.click("#cmd", { timeout: 3000 }).then(() => true, () => false);
  await page.waitForTimeout(300);
  const copied = pill ? await page.evaluate(() => navigator.clipboard.readText().catch((e) => `nothing: ${e.message}`)) : "the npx wywa pill could not be pressed";
  const said = pill ? ((await page.locator("#cmd-state").textContent()) ?? "") : "";
  c.check("share: the npx wywa pill copies the command and says it did", copied === "npx wywa" && said === "copied", `${JSON.stringify(copied)}, ${JSON.stringify(said)}`);
  const native = join(out, `${basename(out)}-wide.png`);
  for (let i = 0; i < 60 && !existsSync(native); i++) await sleep(1000);
  const words = clip.b64 && existsSync(native) ? wordsSsim(join(cap, "clipboard-card.png"), native, "wide") : 0;
  c.check(`share: Copy card carries the native wide card's words where it does (SSIM of the words ≥ ${CARD_WORDS_SSIM})`, words >= CARD_WORDS_SSIM, existsSync(native) ? `${words.toFixed(3)} against ${basename(native)}` : `no ${basename(native)} from the command`);
  for (const [shape, wantSize] of [["feed", "1080x1350"], ["story", "1080x1920"]]) {
    const picked = await page.click(`#card-shape [data-card-shape="${shape}"]`, { timeout: 3000 }).then(() => true, () => false);
    if (picked) {
      await page.waitForFunction((sh) => {
        const img = document.getElementById("card-preview-img");
        return !!img && img.dataset.previewShape === sh && img.complete && img.naturalWidth > 0;
      }, shape, { timeout: 10_000 }).catch(() => {});
      await page.click("#copy", { timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(600);
    }
    const got = picked ? await readClip() : { size: `${shape} option could not be pressed` };
    const shotPath = join(cap, `clipboard-card-${shape}.png`);
    if (got.b64) writeFileSync(shotPath, Buffer.from(got.b64, "base64"));
    c.check(`share: picking ${shape} puts the ${wantSize.replace("x", " × ")} card on the clipboard`, got.size === wantSize, got.size);
    const nativeShape = join(out, `${basename(out)}-${shape}.png`);
    const ssim = got.b64 && existsSync(nativeShape) ? wordsSsim(shotPath, nativeShape, shape) : 0;
    c.check(`share: ${shape} card carries the native ${shape} card's words where it does (SSIM of the words ≥ ${CARD_WORDS_SSIM})`, ssim >= CARD_WORDS_SSIM, existsSync(nativeShape) ? `${ssim.toFixed(3)} against ${basename(nativeShape)}` : `no ${basename(nativeShape)} from the command`);
  }
  await page.click('#card-shape [data-card-shape="wide"]', { timeout: 3000 }).catch(() => {});
  await page.keyboard.press("Escape").catch(() => {});
  writeFileSync(join(cap, "compose-links.txt"), `${x}\n${b}\n`);
  c.check("share: the post is word for word the one the command prints", text(x) === cliPost && text(b) === cliPost, JSON.stringify(text(x)));
  c.check("share: and fits in 280 characters", text(x).length > 0 && text(x).length <= 280, `${text(x).length}`);
  await stage(page, "card.png");
  const after = pasteboardCount();
  c.check("share: the system pasteboard was not touched", before === null || before === after, before === null ? "not macOS" : `change count ${before} -> ${after}`);
}

main(process.argv.slice(2))
  .then((code) => (process.exitCode = code))
  .catch((e) => {
    console.error(`drive-story: ${e instanceof Refusal ? e.message : e.stack}`);
    process.exitCode = e instanceof Refusal ? e.code : EXIT.failed;
  });
