import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../", import.meta.url));
const recap = fileURLToPath(new URL("../../fixtures/recap.sample.json", import.meta.url));
const ansi = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const ptyUnavailable = process.platform === "win32" && "requires a Unix PTY";

function setup(t, render) {
  const home = mkdtempSync(join(tmpdir(), "wywo-terminal-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  for (const part of ["bin", "lib", "package.json"]) cpSync(join(cli, part), join(home, part), { recursive: true });
  cpSync(join(cli, "../copy"), join(home, "copy"), { recursive: true });
  cpSync(join(cli, "../share-link/shared"), join(home, "link/shared"), { recursive: true });
  mkdirSync(join(home, "page"));
  writeFileSync(join(home, "page", "story.html"), '<script id="recap" type="application/json"></script><script id="wywo-share" type="application/json"></script>');
  const vendor = join(home, "vendor", `${process.platform}-${process.arch}`);
  mkdirSync(vendor, { recursive: true });
  writeFileSync(join(vendor, "wrapped"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  writeFileSync(join(vendor, "wywo-render"), `#!/usr/bin/env node\n${render}\n`, { mode: 0o700 });
  return home;
}

function drive(home, cols, actions, options = [], terminalOptions = [], vars = {}) {
  const capture = join(home, "pty.txt");
  const env = { ...process.env, WYWO_LINK_ENDPOINT: "off", ...vars, HOME: home, TMPDIR: home, T3CODE_THREAD_ID: "synthetic-terminal-test", WYWO_LINK_TEST: "1" };
  for (const name of ["CI", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "T3CODE_HOME", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "XDG_CACHE_HOME", "XDG_CONFIG_HOME"]) delete env[name];
  const r = spawnSync("python3", [
    join(cli, "scripts/measure/pty-term.py"), "--mode", "none", "--cols", cols,
    "--transcript", capture, "--timeout", "10",
    ...terminalOptions,
    ...actions.flatMap(([line, key]) => ["--send-on", line, key]),
    "--", process.execPath, join(home, "bin/wywo.js"), "--recap", recap,
    "--out-dir", join(home, "out"), "--only-dirs", "--claude-dir", join(home, ".claude"), "--no-open", "--no-download", ...options,
  ], { encoding: "utf8", env, timeout: 15_000 });
  assert.ifError(r.error);
  const transcript = readFileSync(capture, "utf8");
  assert.equal(r.status, 0, transcript + r.stderr + r.stdout);
  const stats = JSON.parse(r.stdout);
  assert.deepEqual(stats.errors, []);
  return { stats, transcript };
}

test("the share status stays on one row at 35, 80 and 160 columns", { skip: ptyUnavailable }, (t) => {
  const home = setup(t, `
    import { writeFileSync } from "node:fs";
    import { join } from "node:path";
    const [command, ...args] = process.argv.slice(2);
    if (command === "cards") {
      await new Promise((resolve) => setTimeout(resolve, 400));
      for (const size of ["1200x675", "1080x1920", "1080x1350"]) {
        writeFileSync(join(args.at(-1), \`card-\${size}.png\`), "");
      }
    }
    if (command === "cues") console.log("[]");
    if (command === "clip") writeFileSync(args[args.indexOf("--out") + 1], "");
  `);
  for (const cols of [35, 80, 160]) {
    const finished = cols === 35 ? "q quit  c copy card  f show files" : "c copy card  f show clip  x post on X  b Bluesky  l link  q quit";
    const { stats, transcript } = drive(home, cols, [["What did yours run while you were out?", "q"]], [], [], {
      WYWO_LINK_ENDPOINT: "http://127.0.0.1:1",
    });
    assert.equal(stats.exit, 0);
    const updates = transcript.split("\r\x1b[2K").map((line) => line.split(/[\r\n]/, 1)[0].replace(ansi, ""));
    const status = updates.filter((line) => line.includes("q quit"));
    assert.ok(status.some((line) => line.trim() === finished), `${cols}: ${status.at(-1)}`);
    assert.ok(status.some((line) => line.includes(cols === 160 ? "drawing your cards" : "making share files")));
    assert.deepEqual(status.filter((line) => line.length >= cols), [], `${cols}: rows that would wrap`);
  }
});

test("the terminal lists each clip and names the right file for X and Bluesky", { skip: ptyUnavailable }, (t) => {
  for (const cutFeed of [false, true]) {
    const home = setup(t, `
      import { writeFileSync } from "node:fs";
      import { join } from "node:path";
      const [command, ...args] = process.argv.slice(2);
      if (command === "cards") {
        for (const size of ["1200x675", "1080x1920", "1080x1350"]) {
          writeFileSync(join(args.at(-1), "card-" + size + ".png"), "");
        }
      }
      if (command === "cues") console.log("[]");
      if (command === "clip") writeFileSync(args[args.indexOf("--out") + 1], args.includes("--shape") ? args[args.indexOf("--shape") + 1] : "");
    `);
    const render = join(home, "lib/render.js");
    const source = readFileSync(render, "utf8");
    const shapes = cutFeed ? ["vertical"] : ["feed", "vertical"];
    writeFileSync(render, source.replace(/^const CLIP_SHAPES = \[.*\];$/m, "const CLIP_SHAPES = " + JSON.stringify(shapes) + ";"));
    const shim = join(home, "shim");
    mkdirSync(shim);
    for (const file of ["open", "xdg-open", "osascript", "xclip", "wl-copy"]) {
      writeFileSync(join(shim, file), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    }

    const { transcript } = drive(home, 160, [
      ["What did yours run while you were out?", "x"],
      ["X is open with the post written.", "b"],
      ["Bluesky is open with the post written.", "q"],
    ], [], [], { PATH: shim + delimiter + process.env.PATH });
    const log = transcript.replace(ansi, "");
    const feed = "while-you-were-out-2026.mp4";
    const vertical = "while-you-were-out-2026-vertical.mp4";
    const paths = log.split(/\r?\n/).filter((line) => line.trimStart().startsWith("Clip")).map((line) => line.trim().split("/").at(-1));
    assert.deepEqual(paths, cutFeed ? [vertical] : [feed, vertical]);
    assert.equal(readFileSync(join(home, "out", vertical), "utf8"), "vertical");
    if (!cutFeed) assert.equal(readFileSync(join(home, "out", feed), "utf8"), "feed");
    assert.ok(log.split(/\r?\n/).some((line) => line.includes("X is open") && line.includes(vertical)), log);
    assert.ok(log.split(/\r?\n/).some((line) => line.includes("Bluesky is open") && line.includes(cutFeed ? vertical : feed)), log);
    const page = readFileSync(join(home, "out", "story.html"), "utf8");
    const share = JSON.parse(page.match(/<script id="wywo-share" type="application\/json">([^<]*)<\/script>/)[1]);
    assert.equal(share.clip, "made");
  }
});

test("Ctrl-C stops an active share render and cleans up its work", { skip: ptyUnavailable }, (t) => {
  const home = setup(t, `
    import { writeFileSync } from "node:fs";
    const [command, ...args] = process.argv.slice(2);
    if (command === "cues") console.log("[]");
    if (command === "cards") {
      const folder = args.at(-1);
      writeFileSync(process.env.HOME + "/cards-pid", String(process.pid));
      writeFileSync(folder + "/card-1200x675.png.part", "");
      await new Promise((resolve) => setTimeout(resolve, 20_000));
    }
    if (command === "clip") writeFileSync(process.env.HOME + "/clip-started", "");
  `);
  const { stats, transcript } = drive(home, 160, [["drawing your cards 0.5 s", "ctrl-c"]]);
  assert.equal(stats.exit, 130);
  const stopped = "Stopped. Run npx whileyouwereout again to make your share files.";
  assert.equal(transcript.split("\r\x1b[2K").at(-1).replace(ansi, "").trim(), stopped);
  assert.equal(transcript.split(stopped).length, 2);
  const pid = Number(readFileSync(join(home, "cards-pid"), "utf8"));
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  assert.deepEqual(readdirSync(join(home, "out")), ["story.html"]);
  assert.ok(!readdirSync(home).includes("clip-started"));
});

test("quitting a rerun replaces the share files and keeps an unowned still", { skip: ptyUnavailable }, (t) => {
  const home = setup(t, `
    import { readFileSync, writeFileSync } from "node:fs";
    import { join } from "node:path";
    const [command, ...args] = process.argv.slice(2);
    if (command === "cues") console.log("[]");
    if (command === "cards") {
      const prompts = JSON.parse(readFileSync(args[0])).totals.prompts;
      for (const size of ["1200x675", "1080x1920", "1080x1350"]) {
        writeFileSync(join(args.at(-1), "card-" + size + ".png"), String(prompts));
        if (prompts !== 275) writeFileSync(join(args.at(-1), "then-and-now-" + size + ".png"), String(prompts));
      }
    }
    if (command === "clip") {
      const out = args[args.indexOf("--out") + 1];
      if (JSON.parse(readFileSync(args[0])).totals.prompts === 275) {
        writeFileSync(out + ".part", "unfinished clip");
        writeFileSync("/dev/tty", "new cards are ready\\n");
        setInterval(() => {}, 1000);
      } else writeFileSync(out, "year clip");
    }
  `);
  const out = join(home, "out");
  assert.equal(drive(home, 160, [["What did yours run while you were out?", "q"]]).stats.exit, 0);
  assert.equal(readdirSync(out).filter((file) => file.endsWith(".mp4")).length, 2);
  assert.equal(readdirSync(out).filter((file) => file.includes("then-and-now")).length, 3);
  mkdirSync(join(out, ".still-1234"));
  const archivedStill = join(out, ".still-1234", "while-you-were-out-2026-first-frame.jpg");
  writeFileSync(archivedStill, "archived still");
  const short = JSON.parse(readFileSync(recap, "utf8"));
  short.totals.prompts = 275;
  const shortFile = join(home, "short.json");
  writeFileSync(shortFile, JSON.stringify(short));
  const { stats, transcript } = drive(home, 160, [
    ["new cards are ready", "q"],
    ["Press q again to leave without it", "q"],
  ], ["--recap", shortFile]);
  assert.equal(stats.exit, 0);
  assert.deepEqual(readdirSync(out).sort(), [
    ".still-1234", "story.html", "while-you-were-out-2026-feed.png", "while-you-were-out-2026-story.png", "while-you-were-out-2026-wide.png",
  ]);
  assert.equal(readFileSync(archivedStill, "utf8"), "archived still");
  assert.equal(readFileSync(join(out, "while-you-were-out-2026-wide.png"), "utf8"), "275");
  assert.match(readFileSync(join(out, "story.html"), "utf8"), /"clip":"none"/);
  assert.match(transcript.replace(ansi, ""), /Clip\s+not made/);
});

test("Ctrl-C kills a clip encoder that ignores termination and removes its partial clip and score", { skip: ptyUnavailable }, (t) => {
  const home = setup(t, `
    import { writeFileSync } from "node:fs";
    import { join } from "node:path";
    const [command, ...args] = process.argv.slice(2);
    if (command === "cards") {
      for (const size of ["1200x675", "1080x1920", "1080x1350"]) {
        writeFileSync(join(args.at(-1), \`card-\${size}.png\`), "");
      }
    }
    if (command === "cues") console.log("[]");
    if (command === "clip") {
      process.on("SIGTERM", () => {});
      writeFileSync(args[args.indexOf("--out") + 1] + ".part", "partial clip");
      writeFileSync(process.env.HOME + "/clip-pid", String(process.pid));
      writeFileSync("/dev/tty", "clip writing\\n");
      setInterval(() => {}, 1000);
    }
  `);
  mkdirSync(join(home, "score"));
  writeFileSync(join(home, "score", "score.mjs"), `
    import { writeFileSync } from "node:fs";
    writeFileSync(process.argv[process.argv.indexOf("--out") + 1], "synthetic score");
  `);
  for (const [key, maxMs] of [["ctrl-c", 2600], ["double-ctrl-c", 1300]]) {
    const { stats, transcript } = drive(home, 160, [["clip writing", key]]);
    assert.equal(stats.exit, 130);
    assert.ok(stats.lastInputToExitMs < maxMs, `${key}: ${stats.lastInputToExitMs} ms`);
    assert.equal(stats.canonicalInput, true);
    assert.equal(transcript.split("Stopped. Run npx whileyouwereout again to make your share files.").length, 2);
    const pid = Number(readFileSync(join(home, "clip-pid"), "utf8"));
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    assert.deepEqual(readdirSync(join(home, "out")).map((file) => file.split(".").at(-1)).sort(), ["html", "png", "png", "png"]);
  }
});

test("Ctrl-C removes the score and cues while the score is still being made", { skip: ptyUnavailable }, (t) => {
  const home = setup(t, `
    import { writeFileSync } from "node:fs";
    if (process.argv[2] === "cues") {
      for (const extension of ["cues.json", "wav"]) {
        writeFileSync(process.env.HOME + "/out/.score-" + process.ppid + "." + extension, extension);
      }
      writeFileSync(process.env.HOME + "/wywo-pid", String(process.ppid));
      console.log("[]");
    } else writeFileSync(process.env.HOME + "/render-started", "");
  `);
  mkdirSync(join(home, "score"));
  writeFileSync(join(home, "score", "score.mjs"), `
    import { writeFileSync } from "node:fs";
    process.on("SIGTERM", () => {});
    writeFileSync(process.argv[process.argv.indexOf("--out") + 1], "partial score");
    writeFileSync(process.env.HOME + "/score-pid", String(process.pid));
    writeFileSync("/dev/tty", "score writing\\n");
    setInterval(() => {}, 1000);
  `);
  const { stats } = drive(home, 160, [["score writing", "sigint"]], ["--here"]);
  assert.equal(stats.exit, 130);
  const pid = Number(readFileSync(join(home, "score-pid"), "utf8"));
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  const out = join(home, "out");
  const wywoPid = readFileSync(join(home, "wywo-pid"), "utf8");
  const original = ["cues.json", "wav"].map((ext) => [`.score-${wywoPid}.${ext}`, ext]);
  assert.deepEqual(readdirSync(out), [...original.map(([name]) => name), "story.html"]);
  for (const [name, bytes] of original) assert.equal(readFileSync(join(out, name), "utf8"), bytes);
  assert.ok(!readdirSync(home).includes("render-started"));
});

test("a forced interrupt restores a stuck player's tty", { skip: ptyUnavailable }, (t) => {
  const home = setup(t, `
    import { spawn, spawnSync } from "node:child_process";
    import { writeFileSync } from "node:fs";
    if (process.argv[2] === "cues") console.log("[]");
    if (process.argv[2] === "play") {
      process.on("SIGINT", () => {});
      spawnSync("stty", ["raw", "-echo"], { stdio: "inherit" });
      const score = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      writeFileSync(process.env.HOME + "/score-pid", String(score.pid));
      process.stdout.write(String.fromCharCode(27) + "[?1049h");
      console.log("player ready");
      setInterval(() => {}, 1000);
    }
  `);
  const { stats, transcript } = drive(home, 160, [["player ready", "sigint,sigint@100"]], ["--here"]);
  assert.equal(stats.exit, 130);
  assert.ok(stats.lastInputToExitMs < 1300);
  assert.equal(stats.canonicalInput, true);
  assert.match(transcript, /\x1b\[\?25h\x1b\[\?1049l/);
  const pid = readFileSync(join(home, "score-pid"), "utf8");
  const score = spawnSync("ps", ["-o", "stat=", "-p", pid], { encoding: "utf8" });
  assert.ok(score.status === 1 || score.stdout.trim().startsWith("Z"), `score process ${pid} is still alive`);
});

test("Ctrl-C queued during --here stops share work and a reply after player exit stays quiet", { skip: ptyUnavailable }, (t) => {
  const home = setup(t, `
    import { writeFileSync } from "node:fs";
    const command = process.argv[2];
    const esc = String.fromCharCode(27);
    if (command === "cues") console.log("[]");
    else if (command === "play") {
      writeFileSync(process.env.HOME + "/player-pid", String(process.pid));
      process.stdout.write(esc + "[?1049h" + esc + "[?25l" + esc + "[c");
      console.log("player closing after its last frame");
      await new Promise((resolve) => setTimeout(resolve, 250));
      process.stdout.write(esc + "[?25h" + esc + "[?1049l");
    } else if (command === "cards" || command === "clip") {
      writeFileSync(process.env.HOME + "/share-started", "");
    }
  `);
  const { stats, transcript } = drive(home, 160, [["player closing after its last frame", "ctrl-c"]], ["--here"], [
    "--late-reply-ms", "25", "--late-reply-after-exit", join(home, "player-pid"),
    "--quit-after", "What did yours run while you were out?",
  ]);
  assert.equal(stats.exit, 130);
  assert.equal(stats.inputs, 1);
  assert.equal(stats.canonicalInput, true);
  const stopped = "Stopped. Run npx whileyouwereout again to make your share files.";
  const bytes = Buffer.from(transcript);
  const screenRestoredAt = bytes.indexOf("\x1b[?1049l");
  assert.ok(screenRestoredAt >= 0);
  assert.ok(Number.isInteger(stats.lateReplyAtByte) && stats.lateReplyAtByte > screenRestoredAt);
  assert.ok(stats.lateReplyAtByte <= bytes.indexOf(stopped));
  assert.doesNotMatch(transcript, /6;20;10t/);
  assert.equal(transcript.split(stopped).length, 2);
  assert.ok(!readdirSync(home).includes("share-started"));
  assert.deepEqual(readdirSync(join(home, "out")), ["story.html"]);
});
