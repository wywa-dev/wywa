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

test("the live line stays on one row and the Next menu keeps every key at 35, 80 and 160 columns", { skip: ptyUnavailable }, (t) => {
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
    const { stats, transcript } = drive(home, cols, [
      ["Press a key.", "?"],
      ["q  quit", "q"],
    ], [], [], {
      WYWO_LINK_ENDPOINT: "http://127.0.0.1:1",
    });
    assert.equal(stats.exit, 0);
    const updates = transcript.split("\r\x1b[2K").map((line) => line.split(/[\r\n]/, 1)[0].replace(ansi, ""));
    const live = updates.filter((line) => line.includes("Making your clip"));
    assert.ok(live.length > 0, `${cols}: expected live rendering line`);
    assert.deepEqual(live.filter((line) => line.length >= cols), [], `${cols}: live rows that would wrap`);
    const plain = transcript.replace(ansi, "");
    for (const entry of ["x  post on X", "b  post on Bluesky", "l  make a link", "c  copy the card", "f  open the folder", "q  quit"]) {
      assert.ok(plain.includes(entry), `${cols}: missing ${entry} in menu`);
    }
    assert.equal(plain.split("Next     ").length - 1, 2, `${cols}: Next menu printed once on finish and once on ?`);
  }
});

test("the terminal summarises clips and names the right file for X and Bluesky", { skip: ptyUnavailable }, (t) => {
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
      ["Press a key.", "x"],
      ["X is open with your post written.", "b"],
      ["Bluesky is open with your post written.", "q"],
    ], [], [], { PATH: shim + delimiter + process.env.PATH });
    const log = transcript.replace(ansi, "");
    const feed = "while-you-were-away-2026.mp4";
    const vertical = "while-you-were-away-2026-vertical.mp4";
    assert.ok(log.includes(cutFeed ? "story.html, 3 cards, 1 clip" : "story.html, 3 cards, 2 clips"), log);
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
  const { stats, transcript } = drive(home, 160, [["Making your clip and cards", "ctrl-c@500"]]);
  assert.equal(stats.exit, 130);
  const stopped = "  Stopped. Your story is saved in ~/out/\r\n  The clip wasn't finished; run npx wywa again to make it.";
  assert.equal(transcript.split("\r\x1b[2K").at(-1).replace(ansi, "").trimEnd(), stopped);
  assert.equal(transcript.split("Stopped. Your story is saved in ~/out/").length, 2);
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
  assert.equal(drive(home, 160, [["Press a key.", "q"]]).stats.exit, 0);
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
    ["Press q again to leave without it.", "q"],
  ], ["--recap", shortFile]);
  assert.equal(stats.exit, 0);
  assert.deepEqual(readdirSync(out).sort(), [
    ".still-1234", "story.html", "while-you-were-away-2026-feed.png", "while-you-were-away-2026-story.png", "while-you-were-away-2026-wide.png",
  ]);
  assert.equal(readFileSync(archivedStill, "utf8"), "archived still");
  assert.equal(readFileSync(join(out, "while-you-were-away-2026-wide.png"), "utf8"), "275");
  assert.match(readFileSync(join(home, "out", "story.html"), "utf8"), /"clip":"none"/);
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
    assert.equal(transcript.split("Stopped. Your story is saved in ~/out/").length, 2);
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
  const stopped = "Stopped. Your story is saved in ~/out/";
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

test("0.3.0 OpenH264 and agent-notes prompts run up front with single-key answers, o saves off, timeout defaults to no, and no live line prints before/during prompts", { skip: ptyUnavailable }, (t) => {
  // 1a. OpenH264 prompt on Linux runs up front, takes single key (no Enter), owns screen for 600 ms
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
    join(cli, "scripts/measure/pty-term.py"), "--mode", "none", "--cols", "80",
    "--transcript", capture1, "--timeout", "12",
    "--send-on", "Choose y, n or o. Enter means no.", "n@600",
    "--send-on", "Press a key.", "q",
    "--", process.execPath, "--import", linuxPreload, join(home, "bin/wywo.js"),
    "--recap", recap, "--out-dir", join(home, "out"), "--no-open",
  ], { encoding: "utf8", env: env1, timeout: 15_000 });
  assert.equal(r1.status, 0, readFileSync(capture1, "utf8") + r1.stderr + r1.stdout);
  const raw1 = readFileSync(capture1, "utf8");
  const promptIdx = raw1.indexOf("Choose y, n or o. Enter means no.");
  const afterPromptIdx = raw1.indexOf("Nothing downloaded.", promptIdx);
  assert.ok(promptIdx >= 0 && afterPromptIdx > promptIdx, raw1);
  // Up front: nothing about Story or Files printed before the OpenH264 prompt
  const beforePrompt1 = raw1.slice(0, promptIdx);
  assert.doesNotMatch(beforePrompt1, /Story|Files|Making your clip|q  quit/, `output appeared before up-front OpenH264 prompt:\n${JSON.stringify(beforePrompt1)}`);
  const whileWaiting1 = raw1.slice(promptIdx, afterPromptIdx);
  assert.doesNotMatch(whileWaiting1, /Making your clip|q  quit|\r\x1b\[2K/, `status/menu overwrote OpenH264 prompt:\n${JSON.stringify(whileWaiting1)}`);

  // 1a-o. Pressing 'o' on OpenH264 prompt saves openh264: "off"
  const capture1o = join(home, "oh264-off.txt");
  const r1o = spawnSync("python3", [
    join(cli, "scripts/measure/pty-term.py"), "--mode", "none", "--cols", "80",
    "--transcript", capture1o, "--timeout", "12",
    "--send-on", "Choose y, n or o. Enter means no.", "o",
    "--send-on", "Press a key.", "q",
    "--", process.execPath, "--import", linuxPreload, join(home, "bin/wywo.js"),
    "--recap", recap, "--out-dir", join(home, "out-o"), "--no-open",
  ], { encoding: "utf8", env: env1, timeout: 15_000 });
  assert.equal(r1o.status, 0, readFileSync(capture1o, "utf8") + r1o.stderr + r1o.stdout);
  assert.match(readFileSync(capture1o, "utf8"), /OpenH264 turned off\./);
  assert.equal(JSON.parse(readFileSync(join(home, ".config/wywo/settings.json"), "utf8")).openh264, "off");

  // 1b. First-run agent-notes prompt owns the screen during a scan (no live line before or during answer)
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
    join(cli, "scripts/measure/pty-term.py"), "--mode", "none", "--cols", "80",
    "--transcript", capture2, "--timeout", "12",
    "--send-on", "Choose y, p, n or v. Enter means no.", "n@600",
    "--send-on", "Press a key.", "q",
    "--", process.execPath, join(home2, "bin/wywo.js"),
    "--out-dir", join(home2, "out"), "--no-open", "--no-download",
  ], { encoding: "utf8", env: env2, timeout: 15_000 });
  assert.equal(r2.status, 0, readFileSync(capture2, "utf8") + r2.stderr + r2.stdout);
  const raw2 = readFileSync(capture2, "utf8");
  const smIdx = raw2.indexOf("Choose y, p, n or v. Enter means no.");
  const summaryIdx = raw2.indexOf("Agent notes: off.", smIdx);
  assert.ok(smIdx >= 0 && summaryIdx > smIdx, raw2);
  assert.doesNotMatch(raw2.slice(0, smIdx), /Reading your agents' history/, `scan live line appeared before prompt:\n${JSON.stringify(raw2.slice(0, smIdx))}`);
  const whileWaiting2 = raw2.slice(smIdx, summaryIdx);
  assert.doesNotMatch(whileWaiting2, /Reading your agents' history|Making your clip|q  quit/, `status/menu overwrote agent-notes prompt:\n${JSON.stringify(whileWaiting2)}`);
  const firstBodyLine = raw2.split(/\r?\n/).find((l) => l.includes("is signed in here."));
  assert.ok(firstBodyLine && firstBodyLine.trim().length >= 65 && firstBodyLine.length <= 80, `agent-notes paragraph should wrap evenly as one block: ${JSON.stringify(firstBodyLine)}`);

  // 1c. No-answer timeout defaults to no and continues the run without saving off
  const capture3 = join(home2, "timeout-prompt.txt");
  const env3 = { ...env2, XDG_CONFIG_HOME: join(home2, "cfg-timeout"), WYWA_PROMPT_TIMEOUT_MS: "200" };
  const r3 = spawnSync("python3", [
    join(cli, "scripts/measure/pty-term.py"), "--mode", "none", "--cols", "80",
    "--transcript", capture3, "--timeout", "12",
    "--send-on", "Press a key.", "q",
    "--", process.execPath, join(home2, "bin/wywo.js"),
    "--out-dir", join(home2, "out-timeout"), "--no-open", "--no-download",
  ], { encoding: "utf8", env: env3, timeout: 15_000 });
  assert.equal(r3.status, 0, readFileSync(capture3, "utf8") + r3.stderr + r3.stdout);
  assert.match(readFileSync(capture3, "utf8"), /No answer after 1 s; continuing with agent notes off\./);
});

test("0.3.0 Next menu prints once as static lines at any width with no redraws after finish and no duplicate after quit", { skip: ptyUnavailable }, (t) => {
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
    const { stats, transcript } = drive(home, cols, [["Press a key.", "q@400"]]);
    assert.equal(stats.exit, 0);
    const updates = transcript.split("\r\x1b[2K").map((line) => line.split(/[\r\n]/, 1)[0].replace(ansi, ""));
    const liveUpdates = updates.filter((line) => line.includes("Making your clip"));
    assert.deepEqual(liveUpdates.filter((line) => line.length >= cols), [], `${cols}: wrapped live line`);
    const afterPost = transcript.slice(transcript.indexOf("What did yours run while you were away?"));
    assert.equal(afterPost.replace(ansi, "").split("Next     ").length - 1, 1, `${cols}: Next menu should print once`);
    const statusAfterPost = afterPost.split("\r\x1b[2K").slice(1);
    assert.equal(statusAfterPost.length, 0, `${cols}: no status redraws after post/menu`);
    const afterClose = transcript.slice(transcript.lastIndexOf("while you were away"));
    assert.doesNotMatch(afterClose, /q\s+quit/, `${cols}: duplicate menu printed after closing line`);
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
    ["Press a key.", "o"],
    ["Story opened in your browser.", "q"],
  ], [], [], { PATH: shim + delimiter + process.env.PATH, NO_COLOR: "" });
  assert.equal(localRun.stats.exit, 0);
  assert.match(localRun.transcript, /\x1b\]8;;file:\/\/[^\x1b]+\/out\x1b\\/, "local TTY must emit OSC 8 file:// hyperlink for the output folder");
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
  assert.match(sshPlain, /o  copy url/);
  assert.match(sshPlain, /Sent to your terminal's clipboard \(works if your terminal allows it\)\./);
  assert.doesNotMatch(sshPlain, /\bCopied http/);
  assert.match(sshPlain, /or use the name you normally SSH here with/);
  assert.match(sshPlain, /Run the SSH command above on your laptop, then paste the URL\./);

  // 2b. Over SSH without serving (--no-open): key is labelled `o  copy path` and OSC 52 sends the story path
  const sshNoServeCapture = join(home, "ssh-no-serve-o.txt");
  const sshNoServeRes = spawnSync("python3", [
    join(cli, "scripts/measure/pty-term.py"), "--mode", "none", "--cols", "160",
    "--transcript", sshNoServeCapture, "--timeout", "12",
    "--send-on", "Press a key.", "o",
    "--send-on", "Sent to your terminal's clipboard", "q",
    "--", process.execPath, join(home, "bin/wywo.js"), "--recap", recap,
    "--out-dir", join(home, "out-ssh-noserve"), "--no-open", "--no-download",
  ], { encoding: "utf8", env: sshEnv, timeout: 15_000 });
  assert.equal(sshNoServeRes.status, 0, readFileSync(sshNoServeCapture, "utf8") + sshNoServeRes.stderr + sshNoServeRes.stdout);
  const sshNoServePlain = readFileSync(sshNoServeCapture, "utf8").replace(ansi, "");
  assert.match(sshNoServePlain, /o  copy path/);
  assert.match(sshNoServePlain, /Sent to your terminal's clipboard \(works if your terminal allows it\)\./);

  // 3. NO_COLOR=1, --no-color, TERM=dumb, and piped stdout must emit zero OSC 8 sequences
  const noColor = drive(home, 120, [["Press a key.", "q"]], [], [], { NO_COLOR: "1" });
  assert.doesNotMatch(noColor.transcript, /\x1b\]8;;/, "NO_COLOR=1 must not emit OSC 8");
  const noColorFlag = drive(home, 120, [["Press a key.", "q"]], ["--no-color"], [], { NO_COLOR: "" });
  assert.doesNotMatch(noColorFlag.transcript, /\x1b\]8;;/, "--no-color must not emit OSC 8");
  assert.doesNotMatch(noColorFlag.transcript, /\x1b\[38;/, "--no-color must not emit RGB SGR colors");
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

test("0.3.0 hanging image probe over SSH times out promptly and TERM=dumb skips probing", { skip: ptyUnavailable }, (t) => {
  const home = setup(t, `
    import { writeFileSync } from "node:fs";
    import { join } from "node:path";
    const [command, ...args] = process.argv.slice(2);
    if (command === "probe") {
      writeFileSync(process.env.HOME + "/probe-called", "1");
      setInterval(() => {}, 1000);
    }
    if (command === "cues") console.log("[]");
    if (command === "cards") {
      for (const size of ["1200x675", "1080x1920", "1080x1350"]) {
        writeFileSync(join(args.at(-1), \`card-\${size}.png\`), "");
      }
    }
    if (command === "clip") writeFileSync(args[args.indexOf("--out") + 1], "");
  `);
  const t0 = Date.now();
  const { stats, transcript } = drive(home, 80, [["Press a key.", "q"]], ["--open"], [], {
    SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22",
    TERM: "xterm-256color",
  });
  const elapsed = Date.now() - t0;
  assert.equal(stats.exit, 0, transcript);
  assert.ok(elapsed < 6000, `hanging probe took too long: ${elapsed} ms`);
  assert.ok(readdirSync(home).includes("probe-called"), "probe ran under xterm-256color over SSH");
  assert.doesNotMatch(transcript.replace(ansi, ""), /\bp\s+play here\b/, "timed-out probe must not offer p");

  // TMUX and TERM=dumb must both skip probe entirely
  for (const [label, extraEnv] of [
    ["TMUX", { TMUX: "/tmp/tmux-1000/default,1,0", TERM: "xterm-256color" }],
    ["TERM=dumb", { TERM: "dumb" }],
  ]) {
    const homeSkip = setup(t, `
      import { writeFileSync } from "node:fs";
      import { join } from "node:path";
      const [command, ...args] = process.argv.slice(2);
      if (command === "probe") writeFileSync(process.env.HOME + "/probe-called", "1");
      if (command === "cues") console.log("[]");
      if (command === "cards") {
        for (const size of ["1200x675", "1080x1920", "1080x1350"]) {
          writeFileSync(join(args.at(-1), \`card-\${size}.png\`), "");
        }
      }
      if (command === "clip") writeFileSync(args[args.indexOf("--out") + 1], "");
    `);
    const skipRun = spawnSync("python3", [
      "-c", `
import json, os, pty, select, sys
extra = json.loads(sys.argv[1])
pid, fd = pty.fork()
if pid == 0:
    os.environ.update(extra)
    os.execvpe(sys.argv[2], sys.argv[2:], os.environ)
out = b""
quit_sent = False
while True:
    r, _, _ = select.select([fd], [], [], 0.2)
    if r:
        try: chunk = os.read(fd, 65536)
        except OSError: break
        if not chunk: break
        out += chunk
        if not quit_sent and b"Press a key." in out:
            os.write(fd, b"q")
            quit_sent = True
    else:
        done, _ = os.waitpid(pid, os.WNOHANG)
        if done: break
_, st = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(st))
`,
      JSON.stringify(extraEnv),
      process.execPath, join(homeSkip, "bin/wywo.js"), "--recap", recap,
      "--out-dir", join(homeSkip, "out"), "--no-download", "--agent", "off",
    ], {
      env: { ...process.env, HOME: homeSkip, TMPDIR: homeSkip, WYWO_LINK_ENDPOINT: "off", WYWO_TAILSCALE_BIN: "off", SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22" },
      timeout: 10_000,
    });
    assert.equal(skipRun.status, 0);
    assert.equal(readdirSync(homeSkip).includes("probe-called"), false, `${label} must skip probe`);
  }

  // Over SSH with an up-front OpenH264 prompt, probeImages must wait until the prompt is answered
  const homePrompt = setup(t, `
    import { writeFileSync } from "node:fs";
    import { join } from "node:path";
    const [command, ...args] = process.argv.slice(2);
    if (command === "openh264") {
      console.log(JSON.stringify({ file: "libopenh264-2.7.0-linux64.8.so", sha256: "0".repeat(64), url: "https://ciscobinary.openh264.org/lib.so.bz2", bytes: 628667 }));
    }
    if (command === "probe") {
      writeFileSync(process.env.HOME + "/probe-order", String(Date.now()));
      process.stdout.write("\\x1b_Gi=31;probe\\x1b\\\\");
      process.exit(1);
    }
    if (command === "cues") console.log("[]");
    if (command === "cards") {
      for (const size of ["1200x675", "1080x1920", "1080x1350"]) {
        writeFileSync(join(args.at(-1), \`card-\${size}.png\`), "");
      }
    }
    if (command === "clip") process.exit(4);
  `);
  const linuxVendor = join(homePrompt, "vendor", `linux-${process.arch}`);
  if (process.platform !== "linux") cpSync(join(homePrompt, "vendor", `${process.platform}-${process.arch}`), linuxVendor, { recursive: true });
  const linuxPreload = join(homePrompt, "linux.mjs");
  writeFileSync(linuxPreload, 'Object.defineProperty(process, "platform", { value: "linux" });\n');
  // CI=true (as on GitHub's runners) skips every question, so this run must not inherit it.
  const sshPromptEnv = { ...process.env, HOME: homePrompt, TMPDIR: homePrompt, XDG_CONFIG_HOME: join(homePrompt, ".config"), XDG_CACHE_HOME: join(homePrompt, ".cache"), WYWO_LINK_ENDPOINT: "off", WYWO_TAILSCALE_BIN: "off", SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22", TERM: "xterm-256color" };
  delete sshPromptEnv.CI;
  const sshPrompt = spawnSync("python3", [
    join(cli, "scripts/measure/pty-term.py"), "--mode", "none", "--cols", "80",
    "--transcript", join(homePrompt, "pty.txt"), "--timeout", "10",
    "--send-on", "Choose y, n or o.", "o@400",
    "--send-on", "Press a key.", "q",
    "--", process.execPath, "--import", linuxPreload, join(homePrompt, "bin/wywo.js"),
    "--recap", recap, "--out-dir", join(homePrompt, "out"), "--agent", "off",
  ], {
    encoding: "utf8",
    env: sshPromptEnv,
    timeout: 15_000,
  });
  assert.equal(sshPrompt.status, 0, sshPrompt.stderr + sshPrompt.stdout);
  const sshPromptText = readFileSync(join(homePrompt, "pty.txt"), "utf8");
  const idxPromptEnd = sshPromptText.indexOf("OpenH264 turned off.");
  const idxProbe = sshPromptText.indexOf("_Gi=31;probe");
  assert.ok(idxPromptEnd > 0, `expected o answer to succeed cleanly: ${sshPromptText}`);
  assert.ok(idxProbe > idxPromptEnd, `probe must run AFTER up-front prompt is answered (promptEnd=${idxPromptEnd}, probe=${idxProbe})`);
});

test("0.3.0 count line with all agents and long --host hints wrap cleanly at 80 columns with hanging indents", { skip: ptyUnavailable }, (t) => {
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
    if (command === "clip") writeFileSync(args[args.indexOf("--out") + 1], "");
  `);
  const allAgentsRecap = JSON.parse(readFileSync(recap, "utf8"));
  allAgentsRecap.sources = [
    { id: "claude-code", sessions: 10 },
    { id: "codex", sessions: 10 },
    { id: "pi", sessions: 10 },
    { id: "oh-my-pi", sessions: 10 },
    { id: "opencode", sessions: 10 },
    { id: "antigravity", sessions: 10 },
    { id: "cursor", sessions: 10 },
    { id: "gemini-cli", sessions: 10 },
    { id: "t3-code", sessions: 10 },
  ];
  const allRecapFile = join(home, "all-agents-recap.json");
  writeFileSync(allRecapFile, JSON.stringify(allAgentsRecap));

  const capture1 = join(home, "all-agents.txt");
  const env1 = { ...process.env, HOME: home, TMPDIR: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_CACHE_HOME: join(home, ".cache"), WYWO_LINK_ENDPOINT: "off", WYWO_LINK_TEST: "1", NO_COLOR: "1" };
  for (const k of ["CI", "SSH_CONNECTION", "SSH_TTY", "SSH_CLIENT", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "T3CODE_HOME"]) delete env1[k];
  const r1 = spawnSync("python3", [
    join(cli, "scripts/measure/pty-term.py"), "--mode", "none", "--cols", "80",
    "--transcript", capture1, "--timeout", "10",
    "--send-on", "Press a key.", "q",
    "--", process.execPath, join(home, "bin/wywo.js"),
    "--recap", allRecapFile, "--out-dir", join(home, "out1"), "--no-open", "--no-download",
  ], { encoding: "utf8", env: env1, timeout: 15_000 });
  assert.equal(r1.status, 0, r1.stderr + r1.stdout);
  const lines1 = readFileSync(capture1, "utf8").replace(ansi, "").split(/\r?\n/);
  const countStart = lines1.findIndex((l) => l.includes("prompts") && l.includes("sessions"));
  assert.ok(countStart >= 0, lines1.join("\n"));
  const countBlock = [];
  for (let i = countStart; i < lines1.length && lines1[i].trim() !== ""; i++) countBlock.push(lines1[i]);
  assert.ok(countBlock.length >= 2, `expected wrapped count lines: ${countBlock.join("\n")}`);
  for (const l of countBlock) assert.ok(l.length <= 80, `count line exceeds 80 cols (${l.length}): ${l}`);
  for (const extra of countBlock.slice(1)) assert.match(extra, /^    \S/, `missing 4-space hanging indent: ${JSON.stringify(extra)}`);

  // Long --host hostname + long SSH hint at 80 columns
  const vendor = join(home, "vendor", `${process.platform}-${process.arch}`);
  writeFileSync(
    join(vendor, "wrapped"),
    `#!/usr/bin/env node\nimport { readFileSync } from "node:fs";\nif (process.argv[2] === "scan") process.stdout.write(readFileSync(${JSON.stringify(allRecapFile)}, "utf8"));\n`,
    { mode: 0o700 },
  );
  const fakeSsh = join(home, "fake-ssh");
  writeFileSync(
    fakeSsh,
    `#!/bin/sh\necho "ssh: Could not resolve hostname oldbox.invalid: nodename nor servname provided" >&2\nexit 255\n`,
    { mode: 0o755 },
  );
  const capture2 = join(home, "host-wrap.txt");
  const r2 = spawnSync("python3", [
    join(cli, "scripts/measure/pty-term.py"), "--mode", "none", "--cols", "80",
    "--transcript", capture2, "--timeout", "10",
    "--send-on", "Press a key.", "q",
    "--", process.execPath, join(home, "bin/wywo.js"),
    "--host", "oldbox.invalid", "--out-dir", join(home, "out2"), "--no-open", "--no-download", "--agent", "off",
  ], { encoding: "utf8", env: { ...env1, WYWO_SSH_CMD: fakeSsh }, timeout: 15_000 });
  assert.equal(r2.status, 0, r2.stderr + r2.stdout);
  const lines2 = readFileSync(capture2, "utf8").replace(ansi, "").split(/\r?\n/);
  const skipIdx = lines2.findIndex((l) => l.includes("oldbox.invalid") && l.includes("skipped:"));
  assert.ok(skipIdx >= 0, lines2.join("\n"));
  const hostBlock = [];
  for (let i = skipIdx; i < lines2.length && lines2[i].trim() !== ""; i++) hostBlock.push(lines2[i]);
  assert.ok(hostBlock.length >= 2, `expected wrapped host hint: ${hostBlock.join("\n")}`);
  const expectedIndent = " ".repeat(2 + "oldbox.invalid ".length);
  for (const l of hostBlock) assert.ok(l.length <= 80, `host line exceeds 80 cols (${l.length}): ${l}`);
  for (const extra of hostBlock.slice(1)) {
    assert.ok(extra.startsWith(expectedIndent), `hint lost hanging indent (${expectedIndent.length}): ${JSON.stringify(extra)}`);
  }
});

test("0.3.0 over SSH, answering n at x/b prints the remote card path and scp command with port", { skip: ptyUnavailable }, (t) => {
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
    if (command === "clip") writeFileSync(args[args.indexOf("--out") + 1], "");
  `);
  const { stats, transcript } = drive(home, 80, [
    ["Press a key.", "x"],
    ["Post with a preview card?", "n"],
    ["Open X to post:", "q"],
  ], [], [], {
    SSH_CONNECTION: "192.0.2.1 54321 192.0.2.2 2222",
    USER: "remoteacct",
    WYWO_TAILSCALE_BIN: "off",
    WYWO_LINK_ENDPOINT: "http://127.0.0.1:1",
    NO_COLOR: "1",
  });
  assert.equal(stats.exit, 0);
  const plainOut = transcript.replace(ansi, "");
  assert.match(plainOut, /Open X to post:/, plainOut);
  assert.match(plainOut, /The card is ~\/out\/while-you-were-away-2026-wide\.png on this machine:/, plainOut);
  assert.match(plainOut, /scp -P 2222 remoteacct@[^\s:]+:out\/while-you-were-away-2026-wide\.png \./, plainOut);
});

test("0.3.0 failed preview card upload says so before opening the post", { skip: ptyUnavailable }, (t) => {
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
    if (command === "clip") writeFileSync(args[args.indexOf("--out") + 1], "");
  `);
  const { stats, transcript } = drive(home, 80, [
    ["Press a key.", "x"],
    ["Post with a preview card?", "y"],
    ["Open X to post:", "q"],
  ], [], [], {
    SSH_CONNECTION: "192.0.2.1 54321 192.0.2.2 22",
    WYWO_TAILSCALE_BIN: "off",
    WYWO_LINK_ENDPOINT: "http://127.0.0.1:1",
    NO_COLOR: "1",
  });
  assert.equal(stats.exit, 0);
  const plainOut = transcript.replace(ansi, "");
  const flat = plainOut.replace(/\s+/g, " ");
  const errIdx = flat.indexOf("Couldn't upload the preview card; the post opens without it. Attach ~/out/while-you-were-away-2026-wide.png yourself.");
  const openIdx = flat.indexOf("Open X to post:");
  assert.ok(errIdx > 0, plainOut);
  assert.ok(openIdx > errIdx, `error must print before opening the post:\n${plainOut}`);
  const errLines = plainOut.split(/\r?\n/).filter((l) => l.includes("Couldn't upload the preview card") || l.includes("while-you-were-away-2026-wide.png yourself."));
  for (const l of errLines) assert.ok(l.length <= 80, `wrapped preview error exceeds 80 cols (${l.length}): ${l}`);
});
