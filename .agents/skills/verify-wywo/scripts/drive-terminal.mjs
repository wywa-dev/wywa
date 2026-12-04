#!/usr/bin/env node
// The terminal: wywa's share keys through cli/'s keys.py, and --here and the clip player through
// cli/'s pty-term.py, a stand-in terminal in a pseudo-terminal that draws nothing. No GUI terminal.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EXIT, PLATFORM, Refusal, appEnv, captureDir, checker, envGuard, loadRun, needTools, outDir } from "./lib.mjs";

const HELP = `drive-terminal.mjs --run ID [--only keys,here,player] [--before]

keys   python3 cli/scripts/measure/keys.py: the count, the tab, then c, f, x, b and q with stand-ins
       for open and osascript; every PASS line counts and any FAIL fails.
here   wywa --here in cli/scripts/measure/pty-term.py answering as a Kitty terminal, then as iTerm2:
       its first frame arrives whole and no tab is opened.
player wywo-render play --exit-at-end in the Kitty stand-in: the whole clip, frame by frame.
--before plays the clip in a stand-in that answers nothing, where the frame check must fail.
Captures: <run>/captures/terminal/. Exit 0 when every check passed, 1 when one failed, 2 bad usage,
3 a guard refused, 4 python3 is missing.`;

function args(argv) {
  const o = { only: ["keys", "here", "player"] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--run") o.run = argv[++i];
    else if (argv[i] === "--only") o.only = String(argv[++i] ?? "").split(",");
    else if (argv[i] === "--before") o.before = true;
    else if (argv[i] === "-h" || argv[i] === "--help") o.help = true;
    else throw new Refusal(`unknown option ${argv[i]}\n\n${HELP}`, EXIT.usage);
  }
  return o;
}

const ptyTerm = (paths) => join(paths.src, "cli", "scripts", "measure", "pty-term.py");

function playStats(paths, cap, mode, recap) {
  const json = join(cap, `player-${mode}.json`);
  rmSync(json, { force: true });
  const r = spawnSync("python3", [ptyTerm(paths), "--mode", mode, "--cols", "160", "--rows", "50", "--cell", "16x32", "--json", json, "--", join(paths.src, "cli", "vendor", PLATFORM, "wywo-render"), "play", recap, "--exit-at-end"], { env: appEnv(paths), encoding: "utf8", timeout: 180_000 });
  return { r, stats: existsSync(json) ? JSON.parse(readFileSync(json, "utf8")) : null };
}

/**
 * The whole 14 s clip played: frames from start to end and every frame that arrived whole. The player drops
 * late frames by design, so the count follows the machine's load. With --exit-at-end it deletes its leftover
 * frame files as it exits (render-native/src/term.rs, cleanup_temp), so the stand-in can miss the last one.
 */
function wholeClip(stats) {
  if (!stats) return { ok: false, detail: "no stats" };
  const span = stats.frames > 1 && stats.fps ? (stats.frames - 1) / stats.fps : 0;
  const errors = stats.errors.filter((e) => !(new RegExp(`No such file or directory: .*-${stats.frames}\\.rgb'$`).test(e)));
  const ok = stats.exit === 0 && span >= 13 && errors.length === 0;
  return { ok, detail: `${stats.frames} frames at ${stats.fps} fps over ${span.toFixed(1)} s, first at ${stats.enterToFirstFrameReceivedMs} ms${stats.errors.length ? `; ${stats.errors.length - errors.length} last-frame file gone at exit; errors: ${errors.join(" | ") || "none"}` : ""}` };
}

function main(argv) {
  const o = args(argv);
  if (o.help) return console.log(HELP), EXIT.ok;
  const run = loadRun(o.run);
  const { paths, meta } = run;
  envGuard(paths);
  needTools(["python3"]);
  const wywo = join(paths.src, "cli", "bin", "wywo.js");
  const home = ["--only-dirs", "--claude-dir", join(paths.home, ".claude")];
  const cap = captureDir(run, o.before ? "terminal-before" : "terminal", "wywa in a pseudo-terminal");
  const c = checker();
  const fixtureRecap = join(paths.src, "fixtures", "recap.sample.json");

  if (o.before) {
    const { stats } = playStats(paths, cap, "none", fixtureRecap);
    const w = wholeClip(stats);
    c.check("player: the whole clip plays, every frame whole", w.ok, `${w.detail}, exit ${stats?.exit}`);
    return c.done();
  }

  if (o.only.includes("keys")) {
    const out = outDir(paths, "keys");
    const r = spawnSync("python3", [join(paths.src, "cli", "scripts", "measure", "keys.py"), paths.home, "--", "node", wywo, ...home, "--out-dir", out], { env: appEnv(paths), encoding: "utf8", timeout: 300_000 });
    writeFileSync(join(cap, "keys.txt"), `${r.stdout}${r.stderr}exit ${r.status ?? r.signal}\n`);
    const pass = (r.stdout.match(/^PASS /gm) ?? []).length;
    const fail = r.stdout.match(/^FAIL .*/gm) ?? [];
    c.check("keys: keys.py passes every check it ran", r.status === 0 && pass >= 13 && fail.length === 0, `${pass} PASS, ${fail.length} FAIL${fail.length ? `: ${fail.join("; ")}` : ""}`);
    c.read("keys", paths, join(out, "recap.json"));
  }

  let recap = fixtureRecap;
  if (o.only.includes("here")) {
    for (const mode of ["kitty", "iterm"]) {
      const out = outDir(paths, `here-${mode}`);
      const calls = join(paths.tmp, `calls-here-${mode}`);
      rmSync(calls, { force: true });
      const json = join(cap, `here-${mode}.json`);
      rmSync(json, { force: true });
      const r = spawnSync("python3", [ptyTerm(paths), "--mode", mode, "--cols", "160", "--rows", "50", "--cell", "16x32", "--until-first-frame", "--json", json, "--", "node", wywo, "--here", ...home, "--out-dir", out], { env: appEnv(paths, { WYWO_VERIFY_CALLS: calls }), encoding: "utf8", timeout: 180_000 });
      const s = existsSync(json) ? JSON.parse(readFileSync(json, "utf8")) : null;
      c.check(`here (${mode}): the first frame arrives whole in the terminal`, r.status === 0 && s?.frames >= 1 && s.errors.length === 0, s ? `${s.enterToFirstFrameReceivedMs} ms after Enter, ${s.pxW}x${s.pxH} px terminal` : `no stats, exit ${r.status}`);
      const opened = existsSync(calls) && readFileSync(calls, "utf8").includes("story.html");
      c.check(`here (${mode}): no browser tab was opened`, !opened);
      if (c.read(`here (${mode})`, paths, join(out, "recap.json"))) recap = join(out, "recap.json");
    }
  }

  if (o.only.includes("player")) {
    const { r, stats } = playStats(paths, cap, "kitty", recap);
    const w = wholeClip(stats);
    c.check("player: the whole clip plays, every frame whole", r.status === 0 && w.ok, w.detail);
  }
  console.log(`terminal: ${meta.rev.slice(0, 10)} ${PLATFORM}; captures in ${cap}`);
  return c.done();
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  console.error(`drive-terminal: ${e.message}`);
  process.exitCode = e instanceof Refusal ? e.code : EXIT.failed;
}
