import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../", import.meta.url));
const recap = fileURLToPath(new URL("../../fixtures/recap.sample.json", import.meta.url));
const ansi = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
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
  for (const name of ["CI", "SSH_CONNECTION", "SSH_TTY", "SSH_CLIENT", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "T3CODE_HOME", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "XDG_CACHE_HOME", "XDG_CONFIG_HOME"]) {
    if (!(name in vars)) delete env[name];
  }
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
    const finished = cols === 35 ? "q quit  c copy card  f show files" : "o open  c copy card  f show clip  x post on X  b Bluesky  l link  q quit";
    const { stats, transcript } = drive(home, cols, [["What did yours run while you were away?", "q"]], [], [], {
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
      ["What did yours run while you were away?", "x"],
      ["X is open with the post written.", "b"],
      ["Bluesky is open with the post written.", "q"],
    ], [], [], { PATH: shim + delimiter + process.env.PATH });
    const log = transcript.replace(ansi, "");
    const feed = "while-you-were-away-2026.mp4";
    const vertical = "while-you-were-away-2026-vertical.mp4";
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
  const stopped = "Stopped. Run npx wywa again to make your share files.";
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
  assert.equal(drive(home, 160, [["What did yours run while you were away?", "q"]]).stats.exit, 0);
  assert.equal(readdirSync(out).filter((file) => file.endsWith(".mp4")).length, 2);
  assert.equal(readdirSync(out).filter((file) => file.includes("then-and-now")).length, 3);
  mkdirSync(join(out, ".still-1234"));
  const archivedStill = join(out, ".still-1234", "while-you-were-away-2026-first-frame.jpg");
  writeFileSync(archivedStill, "archived still");
  const short = JSON.parse(readFileSync(recap, "utf8"));
  short.totals.prompts = 275;
  const shortFile = join(home, "short.json");
  writeFileSync(shortFile, JSON.stringify(short));
  const { stats, transcript } = drive(home, 160, [
    ["new cards are ready", "q"],
    ["Press q again to leave now", "q"],
  ], ["--recap", shortFile]);
  assert.equal(stats.exit, 0);
  assert.deepEqual(readdirSync(out).sort(), [
    ".still-1234", "story.html", "while-you-were-away-2026-feed.png", "while-you-were-away-2026-story.png", "while-you-were-away-2026-wide.png",
  ]);
  assert.equal(readFileSync(archivedStill, "utf8"), "archived still");
  assert.equal(readFileSync(join(out, "while-you-were-away-2026-wide.png"), "utf8"), "275");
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
    assert.equal(transcript.split("Stopped. Run npx wywa again to make your share files.").length, 2);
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
    "--quit-after", "What did yours run while you were away?",
  ]);
  assert.equal(stats.exit, 130);
  assert.equal(stats.inputs, 1);
  assert.equal(stats.canonicalInput, true);
  const stopped = "Stopped. Run npx wywa again to make your share files.";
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

test("0.2.1 OpenH264 and smarter-mode prompts own the screen with no status redraws, phase timers or key menu until answered", { skip: ptyUnavailable }, (t) => {
  // 1a. OpenH264 prompt on Linux owns the screen for 600 ms before answering
  const home = setup(t, `
    import { writeFileSync } from "node:fs";
    import { join } from "node:path";
    const [command, ...args] = process.argv.slice(2);
    if (command === "openh264") {
      console.log(JSON.stringify({
        file: "libopenh264-2.7.0-linux64.8.so",
        sha256: "0".repeat(64),
        url: "https://ciscobinary.openh264.org/libopenh264-2.7.0-linux64.8.so.bz2",
        bytes: 600000,
      }));
    } else if (command === "cards") {
      for (const size of ["1200x675", "1080x1920", "1080x1350"]) {
        writeFileSync(join(args.at(-1), "card-" + size + ".png"), "");
      }
    } else if (command === "cues") {
      console.log("[]");
    } else if (command === "clip") {
      process.stderr.write("no encoder\\n");
      process.exit(4);
    }
  `);
  const linuxVendor = join(home, "vendor", `linux-${process.arch}`);
  mkdirSync(linuxVendor, { recursive: true });
  if (process.platform !== "linux") cpSync(join(home, "vendor", `${process.platform}-${process.arch}`), linuxVendor, { recursive: true });
  cpSync(join(cli, "OPENH264-LICENSE.txt"), join(home, "OPENH264-LICENSE.txt"));
  const linuxPreload = join(home, "linux-preload.mjs");
  writeFileSync(linuxPreload, `Object.defineProperty(process, "platform", { value: "linux" });\n`);

  const capture1 = join(home, "oh264-prompt.txt");
  const env1 = { ...process.env, WYWO_LINK_ENDPOINT: "off", HOME: home, TMPDIR: home, T3CODE_THREAD_ID: "synthetic-terminal-test", WYWO_LINK_TEST: "1", NO_COLOR: "1" };
  for (const name of ["CI", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "T3CODE_HOME", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "XDG_CACHE_HOME", "XDG_CONFIG_HOME"]) delete env1[name];
  const r1 = spawnSync("python3", [
    join(cli, "scripts/measure/pty-term.py"), "--mode", "none", "--cols", "120",
    "--transcript", capture1, "--timeout", "12",
    "--send-on", "Download it? [y/N]", "n\n@600",
    "--send-on", "What did yours run while you were away?", "q",
    "--", process.execPath, "--import", linuxPreload, join(home, "bin/wywo.js"),
    "--recap", recap, "--out-dir", join(home, "out"), "--no-open",
  ], { encoding: "utf8", env: env1, timeout: 15_000 });
  assert.equal(r1.status, 0, readFileSync(capture1, "utf8") + r1.stderr + r1.stdout);
  const raw1 = readFileSync(capture1, "utf8");
  const promptIdx = raw1.indexOf("Download it? [y/N]");
  const afterPromptIdx = raw1.indexOf("Nothing downloaded.", promptIdx);
  assert.ok(promptIdx >= 0 && afterPromptIdx > promptIdx, raw1);
  const whileWaiting1 = raw1.slice(promptIdx, afterPromptIdx);
  assert.doesNotMatch(whileWaiting1, /drawing your cards|making share files|q quit|\r\x1b\[2K/, `status/menu overwrote OpenH264 prompt:\n${JSON.stringify(whileWaiting1)}`);

  // 1b. First-run smarter-mode prompt owns the screen during a scan (no status redraws or menu before answer)
  const home2 = setup(t, `
    import { writeFileSync } from "node:fs";
    import { join } from "node:path";
    const [command, ...args] = process.argv.slice(2);
    if (command === "cards") {
      for (const size of ["1200x675", "1080x1920", "1080x1350"]) {
        writeFileSync(join(args.at(-1), "card-" + size + ".png"), "");
      }
    } else if (command === "cues") console.log("[]");
    else if (command === "clip") writeFileSync(args[args.indexOf("--out") + 1], "");
  `);
  const vendor2 = join(home2, "vendor", `${process.platform}-${process.arch}`);
  writeFileSync(join(vendor2, "wrapped"), `#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
const out = process.argv[process.argv.indexOf("--out") + 1];
await new Promise((r) => setTimeout(r, 250));
const data = readFileSync(${JSON.stringify(recap)}, "utf8");
if (out && out !== "-") writeFileSync(out, data); else process.stdout.write(data);
`, { mode: 0o700 });
  const fakeAgents = join(home2, "agents");
  mkdirSync(fakeAgents);
  writeFileSync(join(fakeAgents, "claude"), `#!/bin/sh
echo '{"loggedIn":true}'
`, { mode: 0o755 });
  const capture2 = join(home2, "smarter-prompt.txt");
  const env2 = { ...process.env, WYWO_LINK_ENDPOINT: "off", HOME: home2, TMPDIR: home2, PATH: fakeAgents + delimiter + process.env.PATH, NO_COLOR: "1", WYWO_LINK_TEST: "1" };
  for (const name of ["CI", "CLAUDECODE", "CODEX_THREAD_ID", "T3CODE_THREAD_ID", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "T3CODE_HOME", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "XDG_CACHE_HOME", "XDG_CONFIG_HOME"]) delete env2[name];
  const r2 = spawnSync("python3", [
    join(cli, "scripts/measure/pty-term.py"), "--mode", "none", "--cols", "120",
    "--transcript", capture2, "--timeout", "12",
    "--send-on", "[y/p/N/v]", "n@600",
    "--send-on", "What did yours run while you were away?", "q",
    "--", process.execPath, join(home2, "bin/wywo.js"),
    "--out-dir", join(home2, "out"), "--no-open", "--no-download",
  ], { encoding: "utf8", env: env2, timeout: 15_000 });
  assert.equal(r2.status, 0, readFileSync(capture2, "utf8") + r2.stderr + r2.stdout);
  const raw2 = readFileSync(capture2, "utf8");
  const smIdx = raw2.indexOf("[y/p/N/v]");
  const summaryIdx = raw2.indexOf("Story", smIdx);
  assert.ok(smIdx >= 0 && summaryIdx > smIdx, raw2);
  const whileWaiting2 = raw2.slice(smIdx, summaryIdx);
  assert.doesNotMatch(whileWaiting2, /Reading your agents' history|drawing your cards|making share files|q quit/, `status/menu overwrote smarter-mode prompt:\n${JSON.stringify(whileWaiting2)}`);
});

test("0.2.1 status redraws are idempotent at any width and quitting never redraws a duplicate menu line", { skip: ptyUnavailable }, (t) => {
  const home = setup(t, `
    import { writeFileSync } from "node:fs";
    import { join } from "node:path";
    const [command, ...args] = process.argv.slice(2);
    if (command === "cards") {
      for (const size of ["1200x675", "1080x1920", "1080x1350"]) {
        writeFileSync(join(args.at(-1), "card-" + size + ".png"), "");
      }
    } else if (command === "cues") console.log("[]");
    else if (command === "clip") writeFileSync(args[args.indexOf("--out") + 1], "");
  `);
  for (const cols of [25, 40, 80, 160]) {
    const { stats, transcript } = drive(home, cols, [["What did yours run while you were away?", "q@400"]]);
    assert.equal(stats.exit, 0);
    const updates = transcript.split("\r\x1b[2K").map((line) => line.split(/[\r\n]/, 1)[0].replace(ansi, ""));
    const menuUpdates = updates.filter((line) => line.includes("q quit"));
    assert.deepEqual(menuUpdates.filter((line) => line.length >= cols), [], `${cols}: wrapped status line`);
    // After render completes, the static menu line should be drawn once (not spammed every 100ms over 400ms)
    const afterPost = transcript.slice(transcript.indexOf("What did yours run while you were away?"));
    const staticMenuDraws = afterPost.split("\r\x1b[2K").filter((line) => line.split(/[\r\n]/, 1)[0].replace(ansi, "").includes("q quit"));
    assert.equal(staticMenuDraws.length, 1, `${cols}: expected 1 static menu draw after post, got ${staticMenuDraws.length}: ${JSON.stringify(staticMenuDraws)}`);
    // No menu redrawn after the closing line
    const afterClose = transcript.slice(transcript.lastIndexOf("while you were away"));
    assert.doesNotMatch(afterClose, /q quit/, `${cols}: duplicate menu printed after closing line`);
  }
});

test("0.2.1 OSC 8 hyperlinks appear only in rich TTYs and the o key opens locally or copies via OSC 52 over SSH", { skip: ptyUnavailable }, (t) => {
  const home = setup(t, `
    import { writeFileSync } from "node:fs";
    import { join } from "node:path";
    const [command, ...args] = process.argv.slice(2);
    if (command === "cards") {
      for (const size of ["1200x675", "1080x1920", "1080x1350"]) {
        writeFileSync(join(args.at(-1), "card-" + size + ".png"), "");
      }
    } else if (command === "cues") console.log("[]");
    else if (command === "clip") writeFileSync(args[args.indexOf("--out") + 1], "");
    else if (command === "probe") process.exit(3);
  `);

  // 1. Local TTY with color enabled: OSC 8 on file paths, `o open` opens story.html via browser opener
  const shim = join(home, "shim");
  mkdirSync(shim);
  const openLog = join(home, "open.log");
  for (const tool of ["open", "xdg-open"]) {
    writeFileSync(join(shim, tool), `#!/bin/sh\necho "$*" >> "${openLog}"\nexit 0\n`, { mode: 0o755 });
  }
  const localRun = drive(home, 160, [
    ["What did yours run while you were away?", "o"],
    ["Story opened in your browser.", "q"],
  ], [], [], { PATH: shim + delimiter + process.env.PATH, NO_COLOR: "" });
  assert.equal(localRun.stats.exit, 0);
  assert.match(localRun.transcript, /\x1b\]8;;file:\/\/[^\x1b]+story\.html\x1b\\/, "local TTY must emit OSC 8 file:// hyperlink for story.html");
  assert.match(localRun.transcript, /\x1b\]8;;file:\/\/[^\x1b]+\.mp4\x1b\\/, "local TTY must emit OSC 8 file:// hyperlink for clips");
  assert.match(localRun.transcript, /\x1b\]8;;file:\/\/[^\x1b]+\.png\x1b\\/, "local TTY must emit OSC 8 file:// hyperlink for cards");
  assert.match(readFileSync(openLog, "utf8"), /story\.html/, "pressing o locally must open story.html");

  // 2. Over SSH in rich TTY: OSC 8 on Open URL, tunnel hint present, `o copy url` emits OSC 52 with base64 URL
  const sshCapture = join(home, "ssh-o.txt");
  const sshEnv = {
    ...process.env, WYWO_LINK_ENDPOINT: "off", WYWO_LINK_TEST: "1", WYWO_TAILSCALE_BIN: "off",
    HOME: home, TMPDIR: home, T3CODE_THREAD_ID: "synthetic-terminal-test",
    SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22",
  };
  for (const name of ["CI", "NO_COLOR", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "T3CODE_HOME", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "XDG_CACHE_HOME", "XDG_CONFIG_HOME"]) delete sshEnv[name];
  const sshRes = spawnSync("python3", [
    join(cli, "scripts/measure/pty-term.py"), "--mode", "none", "--cols", "160",
    "--transcript", sshCapture, "--timeout", "12",
    "--send-on", "What did yours run while you were away?", "o",
    "--send-on", "Sent to your terminal's clipboard", "q",
    "--", process.execPath, join(home, "bin/wywo.js"), "--recap", recap,
    "--out-dir", join(home, "out-ssh"), "--no-download",
  ], { encoding: "utf8", env: sshEnv, timeout: 15_000 });
  assert.equal(sshRes.status, 0, readFileSync(sshCapture, "utf8") + sshRes.stderr + sshRes.stdout);
  const sshRaw = readFileSync(sshCapture, "utf8");
  const urlMatch = sshRaw.match(/\x1b\]8;;(http:\/\/127\.0\.0\.1:\d+\/\?t=t[A-Za-z0-9_-]+)\x1b\\/);
  assert.ok(urlMatch, `SSH rich TTY must emit OSC 8 hyperlink for Open URL:\n${sshRaw}`);
  assert.doesNotMatch(sshRaw, /\x1b\]8;;file:\/\//, `SSH rich TTY must not emit file:// OSC 8 links:\n${sshRaw}`);
  const expectedB64 = Buffer.from(urlMatch[1], "utf8").toString("base64");
  assert.ok(sshRaw.includes(`\x1b]52;c;${expectedB64}\x1b\\`), `pressing o over SSH must emit OSC 52 with base64 URL:\n${sshRaw}`);
  const sshPlain = sshRaw.replace(ansi, "");
  assert.match(sshPlain, /o copy url/);
  assert.match(sshPlain, /Sent to your terminal's clipboard \(works if your terminal allows it\)\./);
  assert.doesNotMatch(sshPlain, /\bCopied http/);
  assert.match(sshPlain, /or the name you SSH here with/);
  assert.match(sshPlain, /Run the tunnel command above on your computer, then paste the URL into your browser\./);

  // 2b. Over SSH without serving (--no-open): key is labelled `o copy path` and OSC 52 sends the story path
  const sshNoServeCapture = join(home, "ssh-no-serve-o.txt");
  const sshNoServeRes = spawnSync("python3", [
    join(cli, "scripts/measure/pty-term.py"), "--mode", "none", "--cols", "160",
    "--transcript", sshNoServeCapture, "--timeout", "12",
    "--send-on", "What did yours run while you were away?", "o",
    "--send-on", "Sent to your terminal's clipboard", "q",
    "--", process.execPath, join(home, "bin/wywo.js"), "--recap", recap,
    "--out-dir", join(home, "out-ssh-noserve"), "--no-open", "--no-download",
  ], { encoding: "utf8", env: sshEnv, timeout: 15_000 });
  assert.equal(sshNoServeRes.status, 0, readFileSync(sshNoServeCapture, "utf8") + sshNoServeRes.stderr + sshNoServeRes.stdout);
  const sshNoServePlain = readFileSync(sshNoServeCapture, "utf8").replace(ansi, "");
  assert.match(sshNoServePlain, /o copy path/);
  assert.match(sshNoServePlain, /Sent to your terminal's clipboard \(works if your terminal allows it\)\./);

  // 3. NO_COLOR=1, TERM=dumb, and piped stdout must emit zero OSC 8 sequences
  const noColor = drive(home, 120, [["What did yours run while you were away?", "q"]], [], [], { NO_COLOR: "1" });
  assert.doesNotMatch(noColor.transcript, /\x1b\]8;;/, "NO_COLOR=1 must not emit OSC 8");
  const dumbTerm = spawnSync("python3", [
    "-c", `
import os, pty, select, sys
pid, fd = pty.fork()
if pid == 0:
    os.environ["TERM"] = "dumb"
    os.execvpe(sys.argv[1], sys.argv[1:], os.environ)
out = b""
quit_sent = False
while True:
    r, _, _ = select.select([fd], [], [], 0.2)
    if r:
        try: chunk = os.read(fd, 65536)
        except OSError: break
        if not chunk: break
        out += chunk
        if not quit_sent and b"What did yours run while you were away?" in out:
            os.write(fd, b"q")
            quit_sent = True
    else:
        done, _ = os.waitpid(pid, os.WNOHANG)
        if done: break
os.waitpid(pid, 0)
sys.stdout.buffer.write(out)
`,
    process.execPath, join(home, "bin/wywo.js"), "--recap", recap,
    "--out-dir", join(home, "out-dumb"), "--no-open", "--no-download",
  ], { env: { ...sshEnv, SSH_CONNECTION: undefined, SSH_TTY: undefined, SSH_CLIENT: undefined }, timeout: 10_000 });
  assert.equal(dumbTerm.status, 0);
  assert.doesNotMatch(dumbTerm.stdout.toString("utf8"), /\x1b\]8;;/, "TERM=dumb must not emit OSC 8");
  const piped = spawnSync(process.execPath, [join(home, "bin/wywo.js"), "--recap", recap, "--out-dir", join(home, "out-piped"), "--no-open", "--no-download"], {
    encoding: "utf8",
    env: { ...sshEnv, SSH_CONNECTION: undefined },
    timeout: 10_000,
  });
  assert.equal(piped.status, 0, piped.stderr);
  assert.doesNotMatch(piped.stdout, /\x1b\]8;;/, "piped stdout must not emit OSC 8");
});
