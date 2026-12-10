// npx wywa end to end from its tarballs on a synthetic home, then its story in Chrome. Windows, macOS or Linux.
//
// The home is the engine's golden fixtures: .claude, .codex and T3 Code's database made from t3.sql, in a folder
// whose name has a space. wywa runs through npx --offline with stdin empty and stdout a pipe, as when an agent
// runs it, and finds the homes itself twice: where each client keeps them by default (the profile folder on
// Windows, with no HOME set, as in PowerShell and cmd), then through CLAUDE_CONFIG_DIR, CODEX_HOME and T3CODE_HOME. Each run
// must exit 0, emit one valid wywa.result/2 JSON document naming every written file, write the recap, the story, the three cards and, with
// --clip, both clips, and read what the engine reads when it is given the same folders by hand. Then story.html
// plays in headless Chrome with no page error and no request off the disk, and every frame sampled across 5 s
// of it is lit; and the reading page, rewritten under Chrome as the command rewrites it, hands over to the story
// in the same tab. --tab (Windows only) also runs it with the tab and names the processes given story.html.
// --headed also plays it in a Chrome window, as a person sees it, besides headless Chrome.
// usage: node e2e.mjs --engine <wrapped binary> [--clip] [--tab] [--headed] <tarball>... -- <work dir>
// Needs Node 22.5 or later (node:sqlite), `bun install` in this folder (playwright-core) and build.sh's cli/page.
// The work dir is emptied first and removed after a pass.
import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { shareFiles } from "../../lib/render.js";

const win = process.platform === "win32";
const here = dirname(fileURLToPath(import.meta.url));
const fixtures = resolve(here, "../../../engine/fixtures");

const argv = process.argv.slice(2);
const sep = argv.indexOf("--");
if (sep < 0 || sep === argv.length - 1) usage();
const opts = argv.slice(0, sep);
const flag = (f) => opts.includes(f);
const engine = opts.includes("--engine") && resolve(opts[opts.indexOf("--engine") + 1] ?? "");
const tarballs = opts.filter((a, i) => a.endsWith(".tgz") && opts[i - 1] !== "--engine").map((t) => resolve(t));
if (!engine || !tarballs.length) usage();
if (flag("--tab") && !win) {
  console.error("e2e: --tab opens a real browser tab, so it runs only on a Windows runner");
  process.exit(2);
}
function usage() {
  console.error("usage: node e2e.mjs --engine <wrapped binary> [--clip] [--tab] [--headed] <tarball>... -- <work dir>");
  process.exit(2);
}

const work = resolve(argv[sep + 1]);
rmSync(work, { recursive: true, force: true });
const root = join(work, "wywo e2e");
const npmCache = join(root, "npm cache");

const results = [];
function check(name, ok, detail = "") {
  results.push(ok);
  const line = `${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`;
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n\n`);
}

function t3Database(t3Home) {
  const dir = join(t3Home, "userdata");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "statev2.sqlite");
  const db = new DatabaseSync(file);
  db.exec(readFileSync(join(fixtures, "t3.sql"), "utf8"));
  db.close();
  return file;
}

const home = join(root, "home");
cpSync(join(fixtures, "claude"), join(home, ".claude"), { recursive: true });
cpSync(join(fixtures, "codex"), join(home, ".codex"), { recursive: true });
const t3 = t3Database(join(home, ".t3"));
const homeByEnv = join(root, "home by env");
const t3ByEnv = join(root, "agent homes", "t3 home");
t3Database(t3ByEnv);
const claudeByEnv = join(root, "agent homes", "claude config");
const codexByEnv = join(root, "agent homes", "codex home");
cpSync(join(fixtures, "claude"), claudeByEnv, { recursive: true });
cpSync(join(fixtures, "codex"), codexByEnv, { recursive: true });
const nobody = join(root, "nobody");
mkdirSync(nobody, { recursive: true });

/** This environment with the home moved to `profile` and every agent-home variable gone, then `extra`. */
function envFor(profile, extra = {}) {
  const drop = new Set(["HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "T3CODE_HOME", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "WYWO_LINK_ENDPOINT", "SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"]);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !drop.has(k.toUpperCase())));
  env[win ? "USERPROFILE" : "HOME"] = profile;
  return { ...env, WYWO_LINK_ENDPOINT: "off", WYWO_LINK_TEST: "1", npm_config_cache: npmCache, npm_config_update_notifier: "false", npm_config_audit: "false", npm_config_fund: "false", ...extra };
}

const cmdQuote = (a) => (/[\s"&|<>^()%!]/.test(a) ? `"${a}"` : a);

/** `npx wywa` from the tarballs. On Windows through cmd, as a person types it there. */
function wywo(args, env) {
  const full = ["--yes", "--offline", ...tarballs.map((t) => `--package=${t}`), "wywa", ...args];
  const o = { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 300_000, maxBuffer: 16 << 20 };
  const t0 = Date.now();
  const r = win ? spawnSync(["npx", ...full].map(cmdQuote).join(" "), { ...o, shell: true }) : spawnSync("npx", full, o);
  return { code: r.status, out: r.stdout ?? "", err: (r.stderr ?? "") + (r.error ? `\n${r.error.message}` : ""), secs: ((Date.now() - t0) / 1000).toFixed(1) };
}

const readJson = (f) => JSON.parse(readFileSync(f, "utf8"));
const slot = (html, id) => {
  const m = html.match(new RegExp(`<script\\b(?=[^>]*\\bid="${id}")[^>]*>([\\s\\S]*?)</script>`));
  return m ? JSON.parse(m[1]) : null;
};
const read = (r) => ({
  homesFound: r?.engine?.homesFound,
  filesRead: r?.engine?.filesRead,
  sources: (r?.sources ?? []).map((s) => ({ id: s.id, homes: s.homes })),
  totals: r?.totals,
});
const said = (r) => `${r.homesFound} homes, ${r.filesRead} files, ${r.totals?.prompts} prompts, ${r.totals?.sessions} sessions`;

const refFile = join(root, "reference.json");
const ref = spawnSync(engine, ["scan", "--only-dirs", "--claude-dir", join(home, ".claude"), "--codex-dir", join(home, ".codex"), "--t3-db", t3, "--out", refFile, "--quiet"], {
  env: envFor(nobody),
  encoding: "utf8",
  timeout: 120_000,
});
const expected = existsSync(refFile) ? read(readJson(refFile)) : null;
check("the engine, given the synthetic homes by hand", ref.status === 0 && expected?.homesFound === 3, expected ? said(expected) : `exit ${ref.status}: ${ref.stderr}${ref.error?.message ?? ""}`);

/** One run of the command, checked. Returns its output folder. */
function run(name, args, env, outDir) {
  const r = wywo([...args, "--json", "--out-dir", outDir], env);
  check(`${name}: exit 0 with stdin empty and stdout a pipe`, r.code === 0, `exit ${r.code} in ${r.secs} s${r.code === 0 ? "" : `\n${r.err.trim()}`}`);
  let doc = null;
  let parseErr = "";
  try { doc = JSON.parse(r.out); } catch (e) { parseErr = e.message; }
  check(`${name}: stdout is one valid wywa.result/2 JSON document`, Boolean(doc) && doc.schema === "wywa.result/2" && doc.ok === true && doc.numbers === null, parseErr || (doc ? `schema=${doc.schema} ok=${doc.ok}` : "empty"));
  const errLines = r.err.split(/\r?\n/).filter(Boolean);
  const progressRe = /^(reading history…|read [\d,]+ sessions? in |making clip and cards…)/;
  const stray = errLines.filter((l) => !progressRe.test(l) && (flag("--clip") || !l.startsWith("wywa: no clip:")));
  check(`${name}: stderr holds only progress${flag("--clip") ? "" : " and why there is no clip"}`, !stray.length, stray.join(" | "));

  const recapFile = join(outDir, "recap.json");
  const recap = existsSync(recapFile) ? readJson(recapFile) : null;
  const year = String(recap?.period?.to ?? "").slice(0, 4);
  const media = shareFiles(outDir, year);
  const clips = flag("--clip") ? media.clips.map(({ path }) => path) : [];
  const want = ["recap.json", "story.html", ...[media.wide, media.story, media.feed, ...clips].map((path) => basename(path))];
  const missing = want.filter((f) => !existsSync(join(outDir, f)) || statSync(join(outDir, f)).size === 0);
  const reported = new Set([
    doc?.story?.path,
    ...(doc?.files?.cards ?? []).map((c) => c.path),
    ...(doc?.files?.clips ?? []).map((c) => c.path),
  ].filter(Boolean));
  const allAbsolute = [...reported].every((p) => isAbsolute(p) && existsSync(p));
  const reportedAll = want.filter((f) => f !== "recap.json").every((f) => !existsSync(join(outDir, f)) || reported.has(join(outDir, f)));
  const recapListed = doc?.files?.recap?.path === recapFile && doc?.files?.recap?.private === true;
  check(`${name}: wrote ${want.join(", ")}, and reported each in JSON`, !missing.length && allAbsolute && reportedAll && recapListed, missing.length ? `missing ${missing.join(", ")}` : "");

  const got = recap && read(recap);
  check(`${name}: found and read what the engine reads given the homes by hand`, Boolean(got) && isDeepStrictEqual(got, expected), got ? said(got) : "no recap");
  const text = recap ? readFileSync(recapFile, "utf8") : "";
  check(`${name}: the recap names no folder on this machine`, Boolean(recap) && !text.includes("wywo e2e") && !text.includes(root.replaceAll("\\", "\\\\")));

  const page = existsSync(join(outDir, "story.html")) ? readFileSync(join(outDir, "story.html"), "utf8") : "";
  const inPage = page && slot(page, "recap");
  const share = page && slot(page, "wywo-share");
  check(`${name}: story.html carries the recap and the clip's state`, Boolean(inPage) && isDeepStrictEqual(inPage.totals, recap?.totals) && share?.clip === (flag("--clip") ? "made" : share?.clip) && share?.clip !== "pending", `clip ${share?.clip}`);
  return outDir;
}

const out1 = run("default homes", ["--no-open"], envFor(home), join(root, "out", "default homes"));
run("CLAUDE_CONFIG_DIR, CODEX_HOME and T3CODE_HOME", ["--no-open"], envFor(homeByEnv, { CLAUDE_CONFIG_DIR: claudeByEnv, CODEX_HOME: codexByEnv, T3CODE_HOME: t3ByEnv }), join(root, "out", "by env"));

/**
 * Runs in the tab before the page: when each frame came, how long its animation-frame callbacks held the main thread,
 * how late a 100 ms timer fired (the page's poll for the story runs on timers), and each reply to that poll.
 */
function instrument() {
  if (window !== window.top) return;
  const m = (window.__wywoTimes = { frames: [], held: [], late: [], replies: [] });
  const raf = window.requestAnimationFrame.bind(window);
  let last = -1;
  window.requestAnimationFrame = (cb) =>
    raf((ts) => {
      const t = performance.now();
      if (ts !== last) {
        last = ts;
        m.frames.push(t);
      }
      cb(ts);
      m.held.push(performance.now() - t);
    });
  let due = performance.now() + 100;
  const tick = () => {
    const now = performance.now();
    m.late.push(now - due);
    due = now + 100;
    setTimeout(tick, 100);
  };
  setTimeout(tick, 100);
  addEventListener("message", (e) => e.data?.wywo === "probe" && m.replies.push(performance.now()), true);
}

/** The tab's timings since it opened, in words. */
const timings = (page) =>
  page
    .evaluate(() => {
      const m = window.__wywoTimes;
      const q = (v, p) => (v.length ? Math.round(v.slice().sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(p * v.length))]) : "-");
      const gaps = m.frames.slice(1).map((t, i) => t - m.frames[i]);
      return `frames every ${q(gaps, 0.5)} ms (p90 ${q(gaps, 0.9)}), each holding the main thread ${q(m.held, 0.5)} ms (p90 ${q(m.held, 0.9)}); a 100 ms timer ${q(m.late, 0.5)} ms late (p90 ${q(m.late, 0.9)}, worst ${q(m.late, 1)}); ${m.replies.length} replies to the page's poll, the first at ${m.replies.length ? Math.round(m.replies[0]) : "-"} ms`;
    })
    .catch((e) => `no timings: ${e.message}`);

/** A tab in `browser` that records page errors, console lines and every request off the disk. */
async function tab(browser, file) {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 }, deviceScaleFactor: 1 });
  await page.addInitScript(instrument);
  const log = { errors: [], console: [], requests: [] };
  page.on("pageerror", (e) => log.errors.push(e.message));
  page.on("console", (m) => (m.type() === "error" ? log.errors : log.console).push(`${m.type()}: ${m.text()}`));
  page.on("request", (q) => !/^(file|data|blob):/.test(q.url()) && log.requests.push(q.url()));
  await page.goto(pathToFileURL(file).href, { waitUntil: "commit" });
  await page.bringToFront();
  return { page, log };
}

const stamped = (page, key, timeout) =>
  page.waitForFunction((k) => document.documentElement.dataset[k], key, { timeout, polling: 100 }).then(() => true, () => false);

/** How this Chrome draws the page: its WebGL renderer and how often it gives the page a frame, over 2 s. */
const drawing = (page) =>
  page
    .evaluate(
      () =>
        new Promise((done) => {
          const gl = document.createElement("canvas").getContext("webgl2");
          const info = gl?.getExtension("WEBGL_debug_renderer_info");
          const renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl ? gl.getParameter(gl.RENDERER) : "no WebGL 2";
          const t0 = performance.now();
          let frames = 0;
          let first = null;
          const tick = () => {
            first ??= performance.now() - t0;
            frames++;
            if (performance.now() - t0 < 2000) requestAnimationFrame(tick);
            else done({ renderer, first, frames });
          };
          requestAnimationFrame(tick);
          setTimeout(() => done({ renderer, first, frames }), 8000);
        }),
    )
    .then(
      (d) => `${d.renderer}; first frame after ${d.first === null ? "none in 8 s" : `${Math.round(d.first)} ms`}, ${d.frames} frames in 2 s`,
      (e) => `no answer: ${e.message}`,
    );

/** What a page that did not get there shows and said, kept in the work dir for the artifact. */
async function keep(name, { page, log }) {
  const shown = await page.evaluate(() => [...document.querySelectorAll(".error")].map((e) => e.textContent).join(" | ") || document.body?.innerText?.slice(0, 300)).catch((e) => e.message);
  const state = await page
    .evaluate(() => ({ visibility: document.visibilityState, focus: document.hasFocus(), reading: window.reading && { ...window.reading, state: window.reading.state?.() }, position: window.story?.position?.() ?? null }))
    .catch((e) => ({ error: e.message }));
  writeFileSync(join(work, `${name}.json`), JSON.stringify({ shown, state, ...log }, null, 2));
  await page.screenshot({ path: join(work, `${name}.png`), timeout: 60_000 }).catch(() => {});
  const r = state.reading;
  const where = r ? `reading state ${r.state}, ${r.probes} loads of its poll answered, first frame ${r.firstFrameAt ? "drawn" : "not drawn"}` : `story at ${state.position ?? "-"} ms`;
  return `${where}; its text "${shown.replace(/\s+/g, " ").slice(0, 120)}"; ${log.errors.length} errors, ${log.console.length} console lines, kept in ${name}.json`;
}

/** The story's position and the bright pixels in the frame it last drew, at 135 × 240, read in the page. */
const sample = (page) =>
  page.evaluate(() => {
    const s = window.story;
    const c = document.createElement("canvas");
    c.width = 135;
    c.height = 240;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(s.canvas, 0, 0, 135, 240);
    const d = g.getImageData(0, 0, 135, 240).data;
    let lit = 0;
    for (let p = 0; p < d.length; p += 4) if (0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2] > 40) lit++;
    return { position: s.position(), lit, at: performance.now() };
  });

async function plays(browser, storyFile, mode) {
  const t = await tab(browser, storyFile);
  const { page, log } = t;
  const started = await stamped(page, "storyFrameAt", 60_000);
  check(`${mode}: the story starts`, started, started ? await drawing(page) : await keep(`story-${mode}`, t));
  // The story opens on its Play screen and waits for a press. A real click also asks for fullscreen, and headed Chrome
  // on the Windows runner never hands control back to Playwright from that, so press it from the page: the film plays,
  // and fullscreen and sound take their no-gesture fallback (story/scripts/local-page.ts covers the real gesture).
  if (started) await page.evaluate(() => document.getElementById("play-start")?.click());
  const samples = [];
  for (let i = 0; started && i < 6; i++) {
    await page.waitForTimeout(1000);
    samples.push(await sample(page));
  }
  const dark = samples.filter((s) => s.lit < 10);
  const ran = samples.length === 6 ? samples[5].position - samples[0].position : 0;
  const wall = samples.length === 6 ? samples[5].at - samples[0].at : 0;
  check(
    `${mode}: it plays, every frame sampled across 5 s lit and the story moving on`,
    samples.length === 6 && !dark.length && Math.max(...samples.map((s) => s.lit)) >= 200 && ran > 0.5 * wall,
    `bright pixels at 135 × 240: ${samples.map((s) => s.lit).join(", ")}; at ${samples.map((s) => Math.round(s.position)).join(", ")} ms`,
  );
  if (started && (dark.length || ran <= 0.5 * wall)) await keep(`plays-${mode}`, t);
  check(`${mode}: no page error`, !log.errors.length, log.errors.join(" | "));
  check(`${mode}: nothing requested off the disk`, !log.requests.length, log.requests.join(" | "));
  await page.close();
}

/**
 * The tab as the command drives it: the reading page, written with the command's own writePage and the packaged
 * page, rewritten every 2 s as the command does while the engine reads, and open in Chrome, which loads it every
 * 200 ms to look; then rewritten every 50 ms for 3 s, the recap written into the same file, and once the story plays,
 * its clip written as made, which the playing page learns from the same poll of its file, every 1.5 s.
 */
async function readingThenStory(browser, recapFile, mode) {
  const { writePage } = await import(pathToFileURL(resolve(here, "../../lib/page.js")).href);
  const template = readFileSync(resolve(here, "../../page/story.html"), "utf8");
  const dir = join(root, "out", `reading ${mode}`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "story.html");
  const reading = () => writePage(template, { reading: { state: "reading", writtenAt: Date.now(), homes: { claude: 1, codex: 1, t3: 1 } } }, file);
  reading();
  const heartbeat = setInterval(() => {
    try {
      reading();
    } catch {}
  }, 2000);
  const opened = Date.now();
  const t = await tab(browser, file);
  const drew = await stamped(t.page, "readingFrameAt", 60_000);
  const firstAt = drew ? Number(await t.page.evaluate(() => document.documentElement.dataset.readingFrameAt)) - opened : null;
  check(`${mode}: the reading page draws`, drew, drew ? `its first frame ${firstAt} ms after the tab opened` : `${await drawing(t.page)}; ${await timings(t.page)}; ${await keep(`reading-${mode}`, t)}`);
  let writes = 0;
  let failed = null;
  for (const end = Date.now() + 3000; Date.now() < end && !failed; writes++) {
    try {
      reading();
    } catch (e) {
      failed = e;
    }
    await t.page.waitForTimeout(50);
  }
  clearInterval(heartbeat);
  const probes = await t.page.evaluate(() => window.reading?.probes ?? 0).catch(() => 0);
  check(`${mode}: the reading page is rewritten while Chrome reads it`, !failed, `${writes} writes, ${probes} loads by the page; ${await timings(t.page)}${failed ? `; ${failed.code ?? ""} ${failed.message}` : ""}`);
  const written = Date.now();
  writePage(template, { recap: readJson(recapFile), share: { dir, clip: "pending" } }, file);
  const story = await stamped(t.page, "storyFrameAt", 30_000);
  const after = story ? Number(await t.page.evaluate(() => document.documentElement.dataset.storyFrameAt)) - written : null;
  let detail = `${after} ms after`;
  if (!story) {
    detail = await keep(`reading-to-story-${mode}`, t);
    await t.page.reload({ waitUntil: "commit" }).catch(() => {});
    detail += `; reloaded, ${(await stamped(t.page, "storyFrameAt", 30_000)) ? "the page plays the story" : "the page still does not play the story"}`;
  }
  check(`${mode}: the story starts in the same tab once the recap is written into it`, story, detail);
  if (story) {
    const made = Date.now();
    writePage(template, { recap: readJson(recapFile), share: { dir, clip: "made" } }, file);
    const knew = await t.page
      .waitForFunction(() => document.getElementById("folder")?.textContent?.startsWith("Your clip"), null, { timeout: 15_000, polling: "raf" })
      .then(() => true, () => false);
    const said = knew ? `${Date.now() - made} ms after the clip was written as made; ${await timings(t.page)}` : `${await timings(t.page)}; ${await keep(`clip-${mode}`, t)}`;
    check(`${mode}: the playing story learns its clip was made`, knew, said);
  }
  check(`${mode}: no page error in the reading tab`, !t.log.errors.length, t.log.errors.join(" | "));
  await t.page.close();
}

{
  const { chromium } = await import("playwright-core");
  for (const mode of flag("--headed") ? ["headed", "headless"] : ["headless"]) {
    const browser = await chromium.launch({ channel: "chrome", headless: mode === "headless", args: ["--enable-gpu", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"] });
    try {
      await plays(browser, join(out1, "story.html"), mode);
      await readingThenStory(browser, join(out1, "recap.json"), mode);
    } finally {
      await browser.close();
    }
  }
}

if (flag("--tab")) {
  const out3 = join(root, "out", "tab");
  const r = wywo(["--recap", join(out1, "recap.json"), "--out-dir", out3], envFor(home));
  check("with the tab: exit 0", r.code === 0, `exit ${r.code} in ${r.secs} s${r.code === 0 ? "" : `\n${r.err.trim()}`}`);
  const ps = (cmd) => spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", cmd], { encoding: "utf8", timeout: 60_000 }).stdout ?? "";
  const match = `$_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains('${join(out3, "story.html").replaceAll("'", "''")}')`;
  let given = "";
  for (let i = 0; i < 20 && !given.trim(); i++) {
    given = ps(`Get-CimInstance Win32_Process | Where-Object { ${match} } | ForEach-Object { $_.Name }`);
    if (!given.trim()) spawnSync(process.execPath, ["-e", "setTimeout(()=>{},500)"]);
  }
  const names = [...new Set(given.split(/\r?\n/).map((s) => s.trim()).filter(Boolean))];
  check("with the tab: a program was handed story.html", names.length > 0, names.join(", ") || "no process names it");
  ps(`Get-CimInstance Win32_Process | Where-Object { ${match} } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`);
}

const failed = results.filter((ok) => !ok).length;
console.log(failed ? `${failed} of ${results.length} failed; kept ${work}` : `${results.length} of ${results.length} passed`);
if (!failed) rmSync(work, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
