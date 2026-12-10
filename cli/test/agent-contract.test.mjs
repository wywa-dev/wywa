import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { PLATFORM, platformPackage } from "../lib/bins.js";
import { JSON_SCHEMA } from "../lib/output.js";

const run = promisify(execFile);
const repo = fileURLToPath(new URL("../../", import.meta.url));
const cli = join(repo, "cli");
const posixOnly = process.platform === "win32" ? { skip: "POSIX only" } : {};

function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), "wywo-contract-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  mkdirSync(home);
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_CACHE_HOME: join(home, ".cache"),
    WYWO_LINK_ENDPOINT: "off",
    WYWO_LINK_TEST: "1",
    WYWO_TAILSCALE_BIN: "off",
  };
  for (const k of [
    "CLAUDE_CONFIG_DIR", "CODEX_HOME", "T3CODE_HOME",
    "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR",
    "CI", "SSH_CONNECTION", "SSH_TTY", "SSH_CLIENT",
    "CODESPACES", "REMOTE_CONTAINERS", "DEVCONTAINER",
    "WYWO_NO_PROGRESS", "WYWA_NO_PROGRESS", "WYWA_NO_INPUT",
    "WYWO_SSH_CMD", "WYWO_REMOTE_CMD", "WYWO_HOST_PACKAGE",
  ]) delete env[k];
  return { root, home, env };
}

function browserSpy(root, env) {
  const dir = join(root, "browser-bin");
  const opened = join(root, "browser-opened.log");
  mkdirSync(dir, { recursive: true });
  for (const name of ["open", "xdg-open"]) {
    writeFileSync(join(dir, name), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${opened}"\n`, { mode: 0o755 });
  }
  return { opened, env: { ...env, PATH: `${dir}${delimiter}${env.PATH}`, DISPLAY: ":99" } };
}

function installCli(root) {
  const pkg = join(root, "pkg");
  const platDir = join(pkg, "node_modules", ...platformPackage(PLATFORM).split("/"));
  const binDir = join(platDir, "bin");
  mkdirSync(join(pkg, "bin"), { recursive: true });
  mkdirSync(join(pkg, "page"), { recursive: true });
  mkdirSync(binDir, { recursive: true });
  writeFileSync(join(platDir, "package.json"), JSON.stringify({ name: platformPackage(PLATFORM), version: "0.0.0" }));
  copyFileSync(join(cli, "package.json"), join(pkg, "package.json"));
  copyFileSync(join(cli, "bin", "wywo.js"), join(pkg, "bin", "wywo.js"));
  cpSync(join(cli, "lib"), join(pkg, "lib"), { recursive: true });
  cpSync(join(repo, "copy"), join(pkg, "copy"), { recursive: true });
  cpSync(join(repo, "share-link", "shared"), join(pkg, "link", "shared"), { recursive: true });
  cpSync(join(repo, "share-link", "client"), join(pkg, "link", "client"), { recursive: true });
  writeFileSync(
    join(pkg, "page", "story.html"),
    '<!doctype html><html><body><script id="recap" type="application/json">{}</script>' +
      '<script id="wywo-share" type="application/json">{}</script>' +
      '<script id="wywo-reading" type="application/json">{}</script>' +
      '<script id="wywo-keys" type="application/json">{}</script></body></html>',
  );
  writeFileSync(join(binDir, "wrapped"), `#!/bin/sh
if [ "$1" = "export" ]; then
  shift
  out=""
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --out) out="$2"; shift 2 ;;
      *) shift ;;
    esac
  done
  if [ -n "$out" ] && [ "$out" != "-" ]; then
    echo '{"schema":1,"sessions":[]}' > "$out"
  else
    echo '{"schema":1,"sessions":[]}'
  fi
  exit 0
fi
if [ -n "$TEST_SCAN_EXIT" ]; then
  echo "simulated scan failure" >&2
  exit "$TEST_SCAN_EXIT"
fi
if [ -n "$TEST_SCAN_WAIT" ]; then
  touch "$TEST_SCAN_WAIT"
  sleep 30
fi
if [ "$TEST_EMPTY" = "1" ]; then
  echo '{"schema":1,"period":{"from":"2026-01-01","to":"2026-12-31","tz":"UTC"},"totals":{"prompts":0,"sessions":0},"rhythm":{},"agentWork":{"minutes":0}}'
  exit 0
fi
echo '{"schema":1,"period":{"from":"2026-01-01","to":"2026-12-31","tz":"UTC"},"totals":{"prompts":42,"sessions":7},"rhythm":{},"archetype":{"id":"night-shift"},"fleet":{"peakParallel":{"sessions":3}},"agentWork":{"minutes":240,"minutesAlone":180},"sources":[{"id":"claude-code","sessions":5},{"id":"codex","sessions":2}],"projects":[{"label":"Atlas","sessions":7}],"coverage":{"label":"2026"}}'
`, { mode: 0o755 });
  writeFileSync(join(binDir, "wywo-render"), `#!/bin/sh
cmd="$1"; shift
case "$cmd" in
  cards)
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --out|--out-dir)
          printf 'png' > "$2/card-1200x675.png"
          printf 'png' > "$2/card-1080x1920.png"
          printf 'png' > "$2/card-1080x1350.png"
          shift 2 ;;
        *) shift ;;
      esac
    done ;;
  cues) echo '[]' ;;
  clip)
    if [ "$TEST_NO_CLIP" = "1" ]; then
      echo "no encoder available" >&2
      exit 4
    fi
    if [ "$TEST_CLIP_FAIL" = "1" ]; then
      echo "encoder crashed" >&2
      exit 1
    fi
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --out) printf 'mp4' > "$2"; shift 2 ;;
        *) shift ;;
      esac
    done ;;
  still)
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --out) printf 'jpg' > "$2"; shift 2 ;;
        *) shift ;;
      esac
    done ;;
  score)
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --out) printf 'wav' > "$2"; shift 2 ;;
        *) shift ;;
      esac
    done ;;
esac
`, { mode: 0o755 });
  return join(pkg, "bin", "wywo.js");
}

test("relay format: default piped output has absolute paths, omits numbers by default, adds them with --numbers, and suppresses stderr with WYWA_NO_PROGRESS", posixOnly, async (t) => {
  const { root, home, env } = sandbox(t);
  const entry = installCli(root);

  const out1 = join(home, "out1");
  const r1 = await run(process.execPath, [entry, "--no-open", "--no-download", "--out-dir", out1], { env, timeout: 15_000 });
  assert.doesNotMatch(r1.stdout, /\x1b\[/, "piped output has no ANSI escape codes");
  assert.doesNotMatch(r1.stdout, /^wywa-output-v1/m, "wywa-output-v1 is removed");
  assert.match(r1.stdout, /^while you were away: done in \d+ (?:ms|s)\n/);
  assert.ok(r1.stdout.includes(`Story   ${join(out1, "story.html")}\n`), r1.stdout);
  assert.ok(r1.stdout.includes(`Files   ${out1}/\n`), r1.stdout);
  assert.match(r1.stdout, /3 cards \(PNG\), 2 clips \(MP4\), recap\.json \(private\)/);
  assert.match(r1.stdout, /For the person you are helping:/);
  assert.match(r1.stdout, /Their numbers are left out of this output\. Add --numbers to include them\./);
  assert.doesNotMatch(r1.stdout, /^Numbers /m);
  assert.doesNotMatch(r1.stdout, /^Post /m);
  assert.match(r1.stderr, /reading history…/, "default piped run writes terse progress to stderr");

  const out2 = join(home, "out2");
  const r2 = await run(process.execPath, [entry, "--no-open", "--no-download", "--numbers", "--out-dir", out2], {
    env: { ...env, WYWA_NO_PROGRESS: "1" },
    timeout: 15_000,
  });
  assert.equal(r2.stderr, "", "WYWA_NO_PROGRESS=1 produces empty stderr");
  assert.match(r2.stdout, /^Numbers /m, r2.stdout);
  assert.match(r2.stdout, /^Post    /m, r2.stdout);
  assert.match(r2.stdout, /42 prompts/, r2.stdout);
  assert.doesNotMatch(r2.stdout, /Their numbers are left out/);
});

test("--json emits one wywa.result/2 document, omits numbers by default, never opens a browser unless --open is passed, and includes --serve fields", posixOnly, async (t) => {
  const { root, home, env } = sandbox(t);
  const entry = installCli(root);
  const browser = browserSpy(root, env);

  // 1. Default --json: no browser opened, numbers/post null, empty stderr with WYWA_NO_PROGRESS=1
  const out1 = join(home, "json1");
  const r1 = await run(process.execPath, [entry, "--json", "--no-download", "--out-dir", out1], {
    env: { ...browser.env, WYWA_NO_PROGRESS: "1" },
    timeout: 15_000,
  });
  assert.equal(r1.stderr, "", "WYWA_NO_PROGRESS=1 silences stderr");
  assert.equal(existsSync(browser.opened), false, "--json must not open a browser by default");
  const doc1 = JSON.parse(r1.stdout);
  assert.equal(doc1.schema, JSON_SCHEMA);
  assert.equal(doc1.ok, true);
  assert.equal(typeof doc1.version, "string");
  assert.equal(typeof doc1.elapsed_ms, "number");
  assert.equal(doc1.story.path, join(out1, "story.html"));
  assert.equal(doc1.story.opened, "none");
  assert.equal(doc1.story.url, null);
  assert.equal(doc1.story.self_contained, true);
  assert.equal(doc1.files.folder, out1);
  assert.equal(doc1.files.recap.path, join(out1, "recap.json"));
  assert.equal(doc1.files.recap.private, true);
  assert.equal(doc1.files.cards.length, 3);
  assert.equal(doc1.files.clips.length, 2);
  assert.deepEqual(doc1.files.missing, []);
  assert.equal(doc1.numbers, null);
  assert.equal(doc1.post, null);
  assert.ok(Array.isArray(doc1.next) && doc1.next.length >= 2);

  // 2. --json --open --numbers: opens browser and populates numbers + post
  const out2 = join(home, "json2");
  const r2 = await run(process.execPath, [entry, "--json", "--open", "--numbers", "--no-download", "--out-dir", out2], {
    env: { ...browser.env, WYWA_NO_PROGRESS: "1" },
    timeout: 15_000,
  });
  assert.equal(existsSync(browser.opened), true, "--json --open must open the browser");
  const doc2 = JSON.parse(r2.stdout);
  assert.equal(doc2.ok, true);
  assert.equal(doc2.story.opened, "browser");
  assert.equal(doc2.numbers.prompts, 42);
  assert.equal(doc2.numbers.sessions, 7);
  assert.equal(doc2.numbers.hours_without_you, 3);
  assert.equal(doc2.numbers.peak_parallel, 3);
  assert.equal(doc2.numbers.constellation, "The Night Shift");
  assert.deepEqual(doc2.numbers.sources, ["Claude Code", "Codex"]);
  assert.equal(typeof doc2.post, "string");
  assert.match(doc2.post, /npx wywa/);

  // 3. --json --serve: emits one valid JSON doc with url/bind/audience/stops_after_s, stays quiet on stop
  const out3 = join(home, "json-serve");
  const r3 = await run(process.execPath, [entry, "--json", "--serve", "--serve-timeout", "1", "--no-download", "--out-dir", out3], {
    env: { ...env, USER: "remoteacct", SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22", WYWA_NO_PROGRESS: "1" },
    timeout: 15_000,
  });
  const doc3 = JSON.parse(r3.stdout);
  assert.equal(doc3.ok, true);
  assert.equal(doc3.story.opened, "served");
  assert.match(doc3.story.url, /^http:\/\/127\.0\.0\.1:\d+\/\?t=/);
  assert.equal(doc3.story.bind, "127.0.0.1");
  assert.equal(doc3.story.audience, "this machine");
  assert.equal(doc3.story.stops_after_s, 1);
  assert.match(doc3.story.stops_at, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(doc3.story.tunnel, /^ssh -N -L \d+:127\.0\.0\.1:\d+ remoteacct@[^\s]+$/);
  assert.ok(doc3.next.some((item) => item.command === doc3.story.tunnel && /name you normally SSH here with/.test(item.say)), JSON.stringify(doc3.next));
});

test("exit codes: 0 (with missing clip or skipped host warning), 1 (failed), 2 (bad flags), 3 (no history), 4 (locked), 130 (SIGINT)", posixOnly, async (t) => {
  const { root, home, env } = sandbox(t);
  const entry = installCli(root);

  // Exit 0 with missing clip (warning, not failure)
  const outNoClip = join(home, "no-clip");
  const rNoClip = await run(process.execPath, [entry, "--json", "--no-download", "--out-dir", outNoClip], {
    env: { ...env, TEST_NO_CLIP: "1", WYWA_NO_PROGRESS: "1" },
    timeout: 15_000,
  });
  const docNoClip = JSON.parse(rNoClip.stdout);
  assert.equal(docNoClip.ok, true);
  assert.equal(docNoClip.files.clips.length, 0);
  assert.ok(docNoClip.files.missing.some((m) => m.what === "clip"), JSON.stringify(docNoClip.files.missing));
  assert.ok(docNoClip.warnings.length >= 1);

  // Exit 0 with skipped remote host (warning, not failure)
  const fakeSsh = join(root, "fake-ssh");
  writeFileSync(fakeSsh, "#!/bin/sh\necho 'ssh: Could not resolve hostname nope.invalid: nodename nor servname provided' >&2\nexit 255\n", { mode: 0o755 });
  const outSkipped = join(home, "skipped-host");
  const rSkipped = await run(process.execPath, [entry, "--json", "--host", "nope.invalid", "--no-download", "--out-dir", outSkipped], {
    env: { ...env, WYWO_SSH_CMD: fakeSsh, WYWA_NO_PROGRESS: "1" },
    timeout: 15_000,
  });
  const docSkipped = JSON.parse(rSkipped.stdout);
  assert.equal(docSkipped.ok, true);
  assert.equal(docSkipped.machines.skipped.length, 1);
  assert.equal(docSkipped.machines.skipped[0].name, "nope.invalid");

  // Exit 1 (scan failure) in --json
  await assert.rejects(
    run(process.execPath, [entry, "--json", "--no-download", "--out-dir", join(home, "fail1")], {
      env: { ...env, TEST_SCAN_EXIT: "9", WYWA_NO_PROGRESS: "1" },
      timeout: 15_000,
    }),
    (err) => {
      assert.equal(err.code, 1);
      const doc = JSON.parse(err.stdout);
      assert.equal(doc.schema, JSON_SCHEMA);
      assert.equal(doc.ok, false);
      assert.equal(doc.error.code, "failed");
      assert.match(doc.error.message, /scan failed/);
      return true;
    },
  );

  // Exit 2 (bad flags) plain and --json
  await assert.rejects(
    run(process.execPath, [entry, "--not-a-flag"], { env, timeout: 10_000 }),
    (err) => err.code === 2 && /--not-a-flag/.test(err.stderr),
  );
  await assert.rejects(
    run(process.execPath, [entry, "--json", "--not-a-flag"], { env, timeout: 10_000 }),
    (err) => {
      assert.equal(err.code, 2);
      const doc = JSON.parse(err.stdout);
      assert.equal(doc.ok, false);
      assert.equal(doc.error.code, "bad_flags");
      return true;
    },
  );

  // Exit 3 (no history in period) plain and --json
  await assert.rejects(
    run(process.execPath, [entry, "--no-open", "--out-dir", join(home, "empty1")], {
      env: { ...env, TEST_EMPTY: "1", WYWA_NO_PROGRESS: "1" },
      timeout: 10_000,
    }),
    (err) => err.code === 3 && /no coding-agent history found/.test(err.stderr),
  );
  await assert.rejects(
    run(process.execPath, [entry, "--json", "--out-dir", join(home, "empty2")], {
      env: { ...env, TEST_EMPTY: "1", WYWA_NO_PROGRESS: "1" },
      timeout: 10_000,
    }),
    (err) => {
      assert.equal(err.code, 3);
      const doc = JSON.parse(err.stdout);
      assert.equal(doc.ok, false);
      assert.equal(doc.error.code, "no_history");
      assert.ok(Array.isArray(doc.error.next) && doc.error.next.length >= 1);
      return true;
    },
  );

  // Exit 3 on custom period suggests dropping --from/--to rather than inventing an older year
  await assert.rejects(
    run(process.execPath, [entry, "--from", "2001-01-01", "--to", "2001-01-02", "--no-open", "--out-dir", join(home, "empty3")], {
      env: { ...env, TEST_EMPTY: "1", WYWA_NO_PROGRESS: "1" },
      timeout: 10_000,
    }),
    (err) => err.code === 3 && /Drop --from\/--to to try the default period/.test(err.stderr) && !/2000-01-01/.test(err.stderr),
  );
  await assert.rejects(
    run(process.execPath, [entry, "--from", "2001-01-01", "--to", "2001-01-02", "--json", "--out-dir", join(home, "empty4")], {
      env: { ...env, TEST_EMPTY: "1", WYWA_NO_PROGRESS: "1" },
      timeout: 10_000,
    }),
    (err) => {
      assert.equal(err.code, 3);
      const doc = JSON.parse(err.stdout);
      assert.equal(doc.ok, false);
      assert.equal(doc.error.code, "no_history");
      assert.ok(doc.error.next.some((item) => item.command === "npx wywa"), JSON.stringify(doc.error.next));
      assert.ok(!JSON.stringify(doc).includes("2000-01-01"), JSON.stringify(doc));
      return true;
    },
  );

  // Exit 4 (output folder held by live process) plain and --json
  const outLocked = join(home, "locked");
  mkdirSync(outLocked, { recursive: true });
  writeFileSync(join(outLocked, ".wywo-lock"), JSON.stringify({ pid: process.pid, startedAt: Date.now() }));
  await assert.rejects(
    run(process.execPath, [entry, "--no-open", "--out-dir", outLocked], { env, timeout: 10_000 }),
    (err) => err.code === 4,
  );
  await assert.rejects(
    run(process.execPath, [entry, "--json", "--out-dir", outLocked], { env: { ...env, WYWA_NO_PROGRESS: "1" }, timeout: 10_000 }),
    (err) => {
      assert.equal(err.code, 4);
      const doc = JSON.parse(err.stdout);
      assert.equal(doc.ok, false);
      assert.equal(doc.error.code, "output_locked");
      return true;
    },
  );

  // Exit 130 (SIGINT)
  const waitFlag = join(root, "scan-waiting");
  const child = spawn(process.execPath, [entry, "--no-open", "--no-download", "--out-dir", join(home, "sig")], {
    env: { ...env, TEST_SCAN_WAIT: waitFlag, WYWA_NO_PROGRESS: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const deadline = Date.now() + 5000;
  while (!existsSync(waitFlag) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  assert.ok(existsSync(waitFlag), "scan reached wait point");
  child.kill("SIGINT");
  const sigCode = await new Promise((resolve) => child.once("close", (code) => resolve(code)));
  assert.equal(sigCode, 130);
});

test("non-22 SSH port and remote username appear in TTY SSH/Copy, relay output, and --json next[]", posixOnly, async (t) => {
  const { root, home, env } = sandbox(t);
  const entry = installCli(root);
  const remoteUser = "different_remote_user";
  const sshEnv = {
    ...env,
    USER: remoteUser,
    LOGNAME: remoteUser,
    SSH_CONNECTION: "192.0.2.1 54321 192.0.2.2 2222",
    WYWO_TAILSCALE_BIN: "off",
    WYWA_NO_PROGRESS: "1",
  };
  const outRelay = join(home, "ssh-relay");
  const rRelay = await run(process.execPath, [entry, "--no-download", "--out-dir", outRelay], { env: sshEnv, timeout: 15_000 });
  assert.match(rRelay.stdout, new RegExp("`scp -P 2222 " + remoteUser + "@[^\\s:]+:ssh-relay/story\\.html \\.`"), rRelay.stdout);
  assert.match(rRelay.stdout, /name they normally SSH here with/, rRelay.stdout);

  const outRelayServe = join(home, "ssh-relay-serve");
  const rRelayServe = await run(process.execPath, [entry, "--serve", "--serve-timeout", "1", "--no-download", "--out-dir", outRelayServe], { env: sshEnv, timeout: 15_000 });
  assert.match(rRelayServe.stdout, new RegExp(`ssh -N -p 2222 -L \\d+:127\\.0\\.0\\.1:\\d+ ${remoteUser}@[^\\s]+`), rRelayServe.stdout);
  assert.match(rRelayServe.stdout, /name they normally SSH here with/, rRelayServe.stdout);

  const outJson = join(home, "ssh-json");
  const rJson = await run(process.execPath, [entry, "--json", "--no-download", "--out-dir", outJson], { env: sshEnv, timeout: 15_000 });
  const doc = JSON.parse(rJson.stdout);
  assert.ok(
    doc.next.some((item) => new RegExp(`^scp -P 2222 ${remoteUser}@[^\\s:]+:ssh-json/story\\.html \\.$`).test(item.command) && /name you normally SSH here with/.test(item.say)),
    JSON.stringify(doc.next),
  );

  const outTty = join(home, "ssh-tty");
  const capture = join(root, "ssh-tty.txt");
  const ptyHelper = join(cli, "scripts", "measure", "pty-term.py");
  await run("python3", [
    ptyHelper,
    "--mode", "none",
    "--cols", "80",
    "--transcript", capture,
    "--timeout", "10",
    "--send-on", "Press a key.", "q",
    "--",
    process.execPath, entry, "--no-download", "--out-dir", outTty,
  ], { env: sshEnv, timeout: 15_000 });
  const ttyOut = readFileSync(capture, "utf8");
  assert.match(ttyOut.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, ""), /read in \d+(?:\.\d+)? (?:ms|s)/, ttyOut);
  assert.match(ttyOut, new RegExp(`ssh -N -p 2222 -L \\d+:127\\.0\\.0\\.1:\\d+ ${remoteUser}@[^\\s]+`), ttyOut);
  assert.match(ttyOut, new RegExp(`scp -P 2222 ${remoteUser}@[^\\s:]+:ssh-tty/story\\.html \\.`), ttyOut);
  assert.match(ttyOut, /name you normally SSH here with/, ttyOut);

  // Confirmed same-tailnet SSH: Or: fallback keeps remote user + MagicDNS host + port + hint
  const tsBin = join(root, "fake-tailscale");
  const tailnetIp = (b, c, d) => [100, b, c, d].join(".");
  const tailnetHost = (name) => [name, "example", "ts", "net"].join(".");
  const serverIp = tailnetIp(64, 0, 10);
  const clientIp = tailnetIp(64, 0, 20);
  const devboxFqdn = tailnetHost("devbox");
  const laptopFqdn = tailnetHost("laptop");
  writeFileSync(tsBin, `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify({
    BackendState: "Running",
    Self: { HostName: "devbox", DNSName: `${devboxFqdn}.`, TailscaleIPs: [serverIp] },
    Peer: { p1: { HostName: "laptop", DNSName: `${laptopFqdn}.`, TailscaleIPs: [clientIp] } },
  })}'\n`, { mode: 0o755 });
  const outTail = join(home, "ssh-tailnet");
  const capTail = join(root, "ssh-tailnet.txt");
  await run("python3", [
    ptyHelper,
    "--mode", "none",
    "--cols", "80",
    "--transcript", capTail,
    "--timeout", "10",
    "--send-on", "Press a key.", "q",
    "--",
    process.execPath, entry, "--no-download", "--out-dir", outTail,
  ], {
    env: {
      ...sshEnv,
      SSH_CONNECTION: `${clientIp} 54321 ${serverIp} 2222`,
      WYWO_TAILSCALE_BIN: tsBin,
    },
    timeout: 15_000,
  });
  const tailOut = readFileSync(capTail, "utf8");
  const escFqdn = devboxFqdn.replaceAll(".", "\\.");
  assert.match(tailOut, new RegExp(`ssh -N -p 2222 -L \\d+:(?:127\\.0\\.0\\.1|${serverIp.replaceAll(".", "\\.")}):\\d+ ${remoteUser}@${escFqdn}`), tailOut);
  assert.match(tailOut, new RegExp(`scp -P 2222 ${remoteUser}@${escFqdn}:ssh-tailnet/story\\.html \\.`), tailOut);
  assert.match(tailOut, /name you normally SSH here with/, tailOut);
});

test("--json sets ok: false and error whenever exit code is 1 (link failure, link refusal, or render error)", posixOnly, async (t) => {
  const { root, home, env } = sandbox(t);
  const entry = installCli(root);

  // 1. --json --link without --yes -> exit 1, ok: false, error.code = link_failed
  await assert.rejects(
    run(process.execPath, [entry, "--json", "--link", "--no-download", "--out-dir", join(home, "link-noyes")], {
      env: { ...env, WYWO_LINK_ENDPOINT: "http://127.0.0.1:1", WYWA_NO_PROGRESS: "1" },
      timeout: 15_000,
    }),
    (err) => {
      assert.equal(err.code, 1);
      const doc = JSON.parse(err.stdout);
      assert.equal(doc.schema, JSON_SCHEMA);
      assert.equal(doc.ok, false);
      assert.equal(doc.error.code, "link_failed");
      assert.ok(doc.error.next.some((item) => item.command === "npx wywa --link --yes"), JSON.stringify(doc.error.next));
      assert.match(doc.error.message, /--link --yes/);
      assert.ok(doc.files.folder);
      return true;
    },
  );

  // 2. --json --link --yes with invalid/refused media -> exit 1, ok: false, error.code = link_failed with refusal message
  await assert.rejects(
    run(process.execPath, [entry, "--json", "--link", "--yes", "--no-download", "--out-dir", join(home, "link-refused")], {
      env: { ...env, WYWO_LINK_ENDPOINT: "http://127.0.0.1:1", WYWA_NO_PROGRESS: "1" },
      timeout: 15_000,
    }),
    (err) => {
      assert.equal(err.code, 1);
      const doc = JSON.parse(err.stdout);
      assert.equal(doc.schema, JSON_SCHEMA);
      assert.equal(doc.ok, false);
      assert.equal(doc.error.code, "link_failed");
      assert.ok(doc.error.message.length > 0);
      return true;
    },
  );

  // 3. --json with clip render error -> exit 1, ok: false, error.code = share_files_failed
  await assert.rejects(
    run(process.execPath, [entry, "--json", "--no-download", "--out-dir", join(home, "clip-fail")], {
      env: { ...env, TEST_CLIP_FAIL: "1", WYWA_NO_PROGRESS: "1" },
      timeout: 15_000,
    }),
    (err) => {
      assert.equal(err.code, 1);
      const doc = JSON.parse(err.stdout);
      assert.equal(doc.schema, JSON_SCHEMA);
      assert.equal(doc.ok, false);
      assert.equal(doc.error.code, "share_files_failed");
      assert.ok(doc.error.message.length > 0);
      return true;
    },
  );
});

test("--json on SIGINT and SIGTERM emits one ok: false document with signal field and keeps exit code", posixOnly, async (t) => {
  const { root, home, env } = sandbox(t);
  const entry = installCli(root);

  for (const [sig, wantCode] of [["SIGINT", 130], ["SIGTERM", 143]]) {
    const waitFlag = join(root, `wait-${sig}`);
    const child = spawn(process.execPath, [entry, "--json", "--no-download", "--out-dir", join(home, `sig-${sig}`)], {
      env: { ...env, TEST_SCAN_WAIT: waitFlag, WYWA_NO_PROGRESS: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    const deadline = Date.now() + 5000;
    while (!existsSync(waitFlag) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    assert.ok(existsSync(waitFlag), `${sig}: scan reached wait point`);
    child.kill(sig);
    const code = await new Promise((resolve) => child.once("close", (c) => resolve(c)));
    assert.equal(code, wantCode);
    assert.equal(err.trim(), "", `${sig}: stderr should have no stop lines under --json`);
    const doc = JSON.parse(out);
    assert.equal(doc.schema, JSON_SCHEMA);
    assert.equal(doc.ok, false);
    assert.equal(doc.signal, sig);
    assert.equal(doc.error.code, "stopped");
  }
});

test("--json emits JSON on --list-hosts, --openh264, --export FILE, and --delete", posixOnly, async (t) => {
  const { root, home, env } = sandbox(t);
  const entry = installCli(root);

  // 1. --list-hosts --json (no tailscale)
  const rHosts = await run(process.execPath, [entry, "--list-hosts", "--json"], { env, timeout: 10_000 });
  const dHosts = JSON.parse(rHosts.stdout);
  assert.equal(dHosts.schema, JSON_SCHEMA);
  assert.equal(dHosts.ok, true);
  assert.equal(dHosts.command, "list-hosts");
  assert.equal(dHosts.tailscale, false);
  assert.deepEqual(dHosts.hosts, []);

  // 2. --openh264 status --json
  const rOh = await run(process.execPath, [entry, "--openh264", "status", "--json"], { env, timeout: 10_000 });
  const dOh = JSON.parse(rOh.stdout);
  assert.equal(dOh.schema, JSON_SCHEMA);
  assert.equal(dOh.ok, true);
  assert.equal(dOh.command, "openh264");
  assert.equal(dOh.action, "status");
  assert.ok(Array.isArray(dOh.lines) && dOh.lines.length >= 1);

  // 3. --export FILE --json
  const expFile = join(home, "export.json");
  const rExp = await run(process.execPath, [entry, "--export", expFile, "--json"], { env, timeout: 10_000 });
  const dExp = JSON.parse(rExp.stdout);
  assert.equal(dExp.schema, JSON_SCHEMA);
  assert.equal(dExp.ok, true);
  assert.equal(dExp.command, "export");
  assert.equal(dExp.export.path, expFile);
  assert.ok(dExp.export.bytes > 0);
  assert.equal(dExp.export.private, true);

  // 4. --delete URL CODE --json
  const { createServer } = await import("node:http");
  const srv = createServer((req, res) => {
    if (req.method === "DELETE") {
      res.writeHead(200, { "content-type": "application/json" }).end('{"deleted":true}');
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  t.after(() => srv.close());
  const { port } = srv.address();
  const rDel = await run(process.execPath, [entry, "--delete", `http://127.0.0.1:${port}/aaaaaaaaaaaaaaaa`, "a".repeat(43), "--json"], {
    env: { ...env, WYWO_LINK_ENDPOINT: `http://127.0.0.1:${port}` },
    timeout: 10_000,
  });
  const dDel = JSON.parse(rDel.stdout);
  assert.equal(dDel.schema, JSON_SCHEMA);
  assert.equal(dDel.ok, true);
  assert.equal(dDel.command, "delete");
  assert.equal(dDel.deleted, true);
});

test("--json in a real PTY (including --here) keeps stdout pure JSON with no cursor escape or probe output", posixOnly, async (t) => {
  const { root, home, env } = sandbox(t);
  const entry = installCli(root);
  const py = `
import os, pty, select, sys
err_path = sys.argv[1]
cmd = sys.argv[2:]
err_fd = os.open(err_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
pid, fd = pty.fork()
if pid == 0:
    os.dup2(err_fd, 2)
    os.close(err_fd)
    os.execvpe(cmd[0], cmd, os.environ)
os.close(err_fd)
out = bytearray()
while True:
    r, _, _ = select.select([fd], [], [], 0.2)
    if r:
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            break
        if not chunk:
            break
        out += chunk
    else:
        done, st = os.waitpid(pid, os.WNOHANG)
        if done:
            break
os.close(fd)
sys.stdout.buffer.write(out)
`;
  for (const extra of [[], ["--here"]]) {
    const label = extra.length ? "json-here" : "json-tty";
    const errFile = join(root, `${label}.stderr`);
    const r = await run("python3", [
      "-c", py, errFile,
      process.execPath, entry, "--json", ...extra, "--no-download", "--out-dir", join(home, label),
    ], { env: { ...env, TERM: "xterm-256color" }, timeout: 15_000 });
    assert.ok(!r.stdout.includes("\x1b"), `${label}: ANSI escape leaked into --json stdout: ${JSON.stringify(r.stdout)}`);
    const doc = JSON.parse(r.stdout);
    assert.equal(doc.schema, JSON_SCHEMA);
    assert.equal(doc.ok, true);
    const errText = readFileSync(errFile, "utf8");
    assert.match(errText, /reading history…/, `${label}: progress should still go to stderr`);
  }
});
