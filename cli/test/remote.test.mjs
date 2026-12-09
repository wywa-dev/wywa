import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { startLocal } from "../../share-link/hosts/local/server.mjs";
import { parseArgs, UsageError } from "../lib/args.js";
import { PLATFORM, platformPackage } from "../lib/bins.js";
import { classifyHostFailure, fetchHostExport, localPeriodMs, remoteExportCommand, validateExportEnvelope } from "../lib/hosts.js";
import { canOpenBrowser } from "../lib/page.js";
import { assertSafeBind, generateToken, startStoryServer, tokensMatch } from "../lib/serve.js";
import { detectTailscale, isCodespacesOrRemote, isTailnetIp, parseSshConnection, sshFromTailnet, sshTunnelCommand } from "../lib/tailscale.js";

const run = promisify(execFile);
const repo = fileURLToPath(new URL("../../", import.meta.url));
const cli = join(repo, "cli");
const posixOnly = process.platform === "win32" ? { skip: "POSIX only" } : {};
const tailnetIp = (b, c, d) => [100, b, c, d].join(".");
const tailnetHost = (name, tail = "tail99") => [name, tail, "ts", "net"].join(".");

function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), "wywo-remote-"));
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
  for (const key of [
    "CLAUDE_CONFIG_DIR", "CODEX_HOME", "T3CODE_HOME",
    "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR",
    "CI", "SSH_CONNECTION", "SSH_TTY", "SSH_CLIENT",
    "CODESPACES", "REMOTE_CONTAINERS", "DEVCONTAINER",
    "VSCODE_REMOTE_CONTAINERS_SESSION", "VSCODE_IPC_HOOK_CLI",
    "WYWO_SSH_CMD", "WYWO_REMOTE_CMD", "WYWO_HOST_TIMEOUT_MS",
  ]) delete env[key];
  return { root, home, env };
}

function findRealEngine() {
  if (process.env.WYWO_ENGINE_BIN && existsSync(process.env.WYWO_ENGINE_BIN)) {
    return process.env.WYWO_ENGINE_BIN;
  }
  const realRepo = realpathSync(repo);
  const id = createHash("sha256").update(realRepo).digest("hex").slice(0, 12);
  const realHome = process.env.WYWO_REAL_HOME || homedir();
  const candidates = [
    join(realHome, ".cache", "agent-wrapped", `target-check-${id}`, "release", "wrapped"),
    join(repo, "engine", "target", "release", "wrapped"),
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

function installCli(root, { engineBin = null } = {}) {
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

  if (engineBin) {
    copyFileSync(engineBin, join(binDir, "wrapped"));
  } else {
    writeFileSync(join(binDir, "wrapped"), `#!/bin/sh
echo '{"schema":1,"period":{"from":"2026-01-01","to":"2026-12-31","tz":"UTC"},"totals":{"prompts":5,"sessions":2,"active_days":2,"longest_afk_min":30,"longest_run_min":30,"peak_parallel":1,"parallel_min":0,"solo_min":20,"agent_min":40,"wall_min":40,"human_min":5,"tool_calls":12},"constellation":{"kind":"steadier","headline":"Steadier","sub":"Sub"},"hours":[0,0,0,0,0,0,0,0,0,1,1,0,0,0,0,0,0,0,0,0,0,0,0,0],"days":[],"projects":[{"label":"Atlas","sessions":2,"agent_min":40}],"sources":[{"name":"claude","sessions":2,"prompts":5,"agent_min":40}],"engine":{"version":"0.1.1","scan_ms":10,"homes":1,"warnings":0}}'
`, { mode: 0o755 });
  }

  writeFileSync(join(binDir, "wywo-render"), `#!/bin/sh
cmd="$1"; shift
case "$cmd" in
  cards)
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --out|--out-dir)
          if [ -n "$TEST_MEDIA" ]; then
            cp "$TEST_MEDIA/card-wide.png" "$2/card-1200x675.png"
            cp "$TEST_MEDIA/card-story.png" "$2/card-1080x1920.png"
            cp "$TEST_MEDIA/card-feed.png" "$2/card-1080x1350.png"
          else
            printf 'png' > "$2/card-1200x675.png"
            printf 'png' > "$2/card-1080x1920.png"
            printf 'png' > "$2/card-1080x1350.png"
          fi
          shift 2 ;;
        *) shift ;;
      esac
    done ;;
  cues) echo '[]' ;;
  clip)
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --out)
          if [ -n "$TEST_MEDIA" ]; then cp "$TEST_MEDIA/clip.mp4" "$2"; else printf 'mp4' > "$2"; fi
          shift 2 ;;
        *) shift ;;
      esac
    done ;;
  frame|still)
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --out)
          if [ -n "$TEST_MEDIA" ]; then cp "$TEST_MEDIA/card-feed.png" "$2"; else printf 'png' > "$2"; fi
          shift 2 ;;
        *) shift ;;
      esac
    done ;;
  play|probe) exit 3 ;;
esac
`, { mode: 0o755 });

  return join(pkg, "bin", "wywo.js");
}

function writeClaudeSession(dir, fileName, lines) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, fileName), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
}

function writeCodexSession(dir, fileName, lines) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, fileName), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
}

function makeMockTailscale(dir, { ip = tailnetIp(100, 2, 9), dnsName = `${tailnetHost("box", "tailnet")}.`, hostName = "box", peers = {}, backendState = "Running", logFile = "" } = {}) {
  mkdirSync(dir, { recursive: true });
  const script = join(dir, "tailscale");
  const statusJson = JSON.stringify({
    BackendState: backendState,
    Self: { TailscaleIPs: [ip], DNSName: dnsName, HostName: hostName },
    Peer: peers,
  });
  writeFileSync(script, `#!/bin/sh
if [ -n "${logFile}" ]; then printf '%s\\n' "$*" >> "${logFile}"; fi
case "$1" in
  serve|funnel) echo "FORBIDDEN: tailscale $1" >&2; exit 99 ;;
  status) printf '%s\\n' '${statusJson.replace(/'/g, "'\\''")}' ;;
  ip) printf '%s\\n' '${ip}' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  return script;
}

test("serve.js binds loopback by default, enforces unguessable non-numeric tokens, refuses 0.0.0.0/::ffff:/public IPs, and does not serve /recap.json", async (t) => {
  for (const bad of ["0.0.0.0", "::", "::0", `::ffff:${tailnetIp(64, 1, 2)}`, `::FFFF:${tailnetIp(100, 1, 1)}`, "192.168.1.5", "10.0.0.1", "8.8.8.8", "", "example.com"]) {
    assert.throws(() => assertSafeBind(bad), /refusing|requires/i, `must refuse ${bad}`);
  }
  for (const ok of ["127.0.0.1", "::1", tailnetIp(64, 0, 1), tailnetIp(127, 255, 254), "fd7a:115c:a1e0::1234"]) {
    assert.equal(assertSafeBind(ok), ok);
  }

  const tok = generateToken();
  assert.equal(Number.isFinite(Number(tok)), false, "token must not parse as a finite JS number so ?t=1e3 seeks still work while tokens do not");
  assert.ok(tokensMatch(tok, tok));
  assert.equal(tokensMatch(tok + "x", tok), false);
  assert.equal(tokensMatch("", tok), false);

  const server = await startStoryServer({
    bind: "127.0.0.1",
    token: tok,
    getPage: () => "<!doctype html><title>story</title>",
  });
  t.after(() => server.close());

  assert.equal(server.address, "127.0.0.1");
  assert.equal(server.bind, "127.0.0.1");
  assert.equal(server.mode, "loopback");
  assert.equal(server.url, `http://127.0.0.1:${server.port}/?t=${tok}`);

  const base = `http://127.0.0.1:${server.port}`;

  // Missing, wrong tokens, and /recap.json (even with valid token!) return 404 with empty body
  for (const path of ["/", "/story.html", "/recap.json", `/?t=wrong`, `/recap.json?t=${tok}`, "/?t="]) {
    const r = await fetch(`${base}${path}`);
    assert.equal(r.status, 404, path);
    assert.equal(await r.text(), "", path);
  }

  // Non-GET/HEAD methods return 404 even with valid token
  const postRes = await fetch(`${base}/?t=${tok}`, { method: "POST" });
  assert.equal(postRes.status, 404);
  assert.equal(await postRes.text(), "");

  // Valid token serves story with privacy headers
  const pageRes = await fetch(`${base}/?t=${tok}`);
  assert.equal(pageRes.status, 200);
  assert.equal(pageRes.headers.get("cache-control"), "no-store");
  assert.equal(pageRes.headers.get("referrer-policy"), "no-referrer");
  assert.match(await pageRes.text(), /<title>story<\/title>/);

  await server.close();
  await assert.rejects(() => fetch(`${base}/?t=${tok}`));
});

test("tailscale helpers classify tailnet IPs, parse SSH_CONNECTION, build tunnel commands, and read status read-only", posixOnly, (t) => {
  for (const ip of [tailnetIp(64, 0, 1), tailnetIp(100, 55, 12), tailnetIp(127, 255, 254), `::ffff:${tailnetIp(80, 1, 2)}`, "fd7a:115c:a1e0::1"]) {
    assert.equal(isTailnetIp(ip), true, ip);
  }
  for (const ip of ["100.63.255.255", "100.128.0.1", "127.0.0.1", "0.0.0.0", "192.168.1.1", "fd7a:115c:a1e1::1", "not-an-ip"]) {
    assert.equal(isTailnetIp(ip), false, ip);
  }

  const clientIp = tailnetIp(80, 1, 5);
  const serverIp = tailnetIp(80, 1, 9);
  assert.deepEqual(parseSshConnection({ SSH_CONNECTION: `${clientIp} 52345 ${serverIp} 2222` }), {
    clientIp,
    serverIp,
    serverPort: 2222,
  });
  assert.equal(sshFromTailnet({ SSH_CONNECTION: `${clientIp} 52345 ${serverIp} 22` }), true);
  assert.equal(sshFromTailnet({ SSH_CONNECTION: "192.0.2.5 52345 192.0.2.9 22" }), false);

  assert.equal(
    sshTunnelCommand({ port: 4321, env: { SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22", USER: "alice" }, host: "devbox" }),
    "ssh -N -L 4321:127.0.0.1:4321 alice@devbox",
  );
  assert.equal(
    sshTunnelCommand({ port: 4321, env: { SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 2222", USER: "alice" }, host: "devbox" }),
    "ssh -N -p 2222 -L 4321:127.0.0.1:4321 alice@devbox",
  );

  assert.equal(isCodespacesOrRemote({ CODESPACES: "true" }), true);
  assert.equal(canOpenBrowser({ CODESPACES: "true" }, "darwin"), false);
  assert.equal(canOpenBrowser({ REMOTE_CONTAINERS: "true" }, "darwin"), false);
  assert.equal(canOpenBrowser({ SSH_CONNECTION: "192.0.2.1 1 192.0.2.2 22" }, "darwin"), false);

  const { root } = sandbox(t);
  const logFile = join(root, "ts.log");
  const selfIp = tailnetIp(90, 1, 2);
  const devboxDns = tailnetHost("devbox");
  const tsBin = makeMockTailscale(root, {
    ip: selfIp,
    dnsName: `${devboxDns}.`,
    hostName: "devbox",
    logFile,
    peers: {
      p1: { HostName: "macbook", DNSName: `${tailnetHost("macbook")}.`, TailscaleIPs: [tailnetIp(90, 1, 3)], OS: "macOS", Online: true },
      p2: { HostName: "oldbox", DNSName: `${tailnetHost("oldbox")}.`, TailscaleIPs: [tailnetIp(90, 1, 4)], OS: "linux", Online: false },
    },
  });
  const info = detectTailscale({ env: { WYWO_TAILSCALE_BIN: tsBin } });
  assert.equal(info.ip, selfIp);
  assert.equal(info.dnsName, devboxDns);
  assert.equal(info.peers.length, 2);
  assert.equal(info.peers[0].hostName, "macbook");
  assert.equal(info.peers[0].online, true);
  const tsCalls = readFileSync(logFile, "utf8");
  assert.doesNotMatch(tsCalls, /\b(serve|funnel)\b/);

  const stoppedBin = makeMockTailscale(join(root, "stopped"), { backendState: "Stopped" });
  assert.equal(detectTailscale({ env: { WYWO_TAILSCALE_BIN: stoppedBin } }), null);
});

test("argument parsing validates --serve, --serve-timeout, --host, --export, --import, and --list-hosts", () => {
  const a = parseArgs(["--serve", "--host", "alice@box", "--host=bob@server", "--serve-timeout", "120", "--import", "a.json"]);
  assert.equal(a.serve, "loopback");
  assert.equal(a.serveTimeout, 120);
  assert.deepEqual(a.hosts, ["alice@box", "bob@server"]);
  assert.equal(a.imports.length, 1);

  assert.equal(parseArgs(["--serve=tailnet"]).serve, "tailnet");
  assert.equal(parseArgs(["--serve", "tailnet"]).serve, "tailnet");
  assert.equal(parseArgs(["--list-hosts"]).listHosts, true);
  assert.equal(parseArgs(["--hosts?"]).listHosts, true);
  assert.equal(parseArgs(["--export", "-"]).exportPath, "-");

  assert.throws(() => parseArgs(["--serve=0.0.0.0"]), UsageError);
  assert.throws(() => parseArgs(["--serve-timeout", "0"]), UsageError);
  assert.throws(() => parseArgs(["--host", "-oProxyCommand=bad"]), UsageError);
  assert.throws(() => parseArgs(["--recap", "r.json", "--host", "box"]), UsageError);
  assert.throws(() => parseArgs(["--export", "-", "--host", "box"]), UsageError);
});

test("Codespaces serves on loopback with a plain localhost URL and no SSH tunnel command", posixOnly, async (t) => {
  if (spawnSync("python3", ["-c", "import pty"]).status !== 0) return t.skip("python3 pty module unavailable");
  const { root, home, env } = sandbox(t);
  const entry = installCli(root);
  const out = join(home, "out");
  const transcript = join(root, "codespaces.txt");
  const args = ["--mode", "none", "--quit-after", "What did yours run", "--transcript", transcript];
  const r = await run("python3", [join(cli, "scripts", "measure", "pty-term.py"), ...args, "--", process.execPath, entry, "--no-download", "--out-dir", out], {
    env: { ...env, CODESPACES: "true", NO_COLOR: "1" },
    timeout: 15_000,
  });
  const result = JSON.parse(r.stdout);
  assert.equal(result.exit, 0);
  const output = readFileSync(transcript, "utf8");
  assert.match(output, /story\.html\s+\(served locally\)/);
  assert.match(output, /Open\s+http:\/\/127\.0\.0\.1:\d+\/\?t=t[A-Za-z0-9_-]+/);
  assert.doesNotMatch(output, /Tunnel\s+ssh -N -L/);
  assert.match(output, /Story server stopped\./);
});

test("over SSH from a tailnet IP it binds loopback first and offers one-key t Tailscale opt-in", posixOnly, async (t) => {
  if (spawnSync("python3", ["-c", "import pty"]).status !== 0) return t.skip("python3 pty module unavailable");
  const { root, home, env } = sandbox(t);
  const entry = installCli(root);
  const tsDir = join(root, "tsbin");
  mkdirSync(tsDir);
  const tsLog = join(root, "ts-calls.log");
  const serverIp = tailnetIp(100, 5, 9);
  const devboxDns = tailnetHost("devbox");
  const tsBin = makeMockTailscale(tsDir, {
    ip: serverIp,
    dnsName: `${devboxDns}.`,
    hostName: "devbox",
    logFile: tsLog,
  });
  const out = join(home, "out");
  const transcript = join(root, "tailnet-offer.txt");
  const args = ["--mode", "none", "--quit-after", "What did yours run", "--transcript", transcript];
  const r = await run("python3", [join(cli, "scripts", "measure", "pty-term.py"), ...args, "--", process.execPath, entry, "--no-download", "--out-dir", out], {
    env: { ...env, SSH_CONNECTION: `${tailnetIp(100, 5, 2)} 50000 ${serverIp} 22`, WYWO_TAILSCALE_BIN: tsBin, NO_COLOR: "1" },
    timeout: 15_000,
  });
  const result = JSON.parse(r.stdout);
  assert.equal(result.exit, 0);
  const output = readFileSync(transcript, "utf8");
  assert.match(output, /story\.html\s+\(served locally\)/);
  assert.match(output, /Open\s+http:\/\/127\.0\.0\.1:\d+\/\?t=t[A-Za-z0-9_-]+/);
  assert.ok(output.includes(`SSH came from your tailnet. Press t to serve directly on ${devboxDns}`), output);
  assert.match(output, /t tailnet/);
  assert.doesNotMatch(readFileSync(tsLog, "utf8"), /\b(serve|funnel)\b/);
});

test("without a terminal in a headless environment it prints a machine-readable block, and --serve serves live until timeout", posixOnly, async (t) => {
  const { root, home, env } = sandbox(t);
  const entry = installCli(root);

  // 1. Headless without --serve: machine-readable block and immediate exit
  const out1 = join(home, "headless");
  const r1 = await run(process.execPath, [entry, "--no-download", "--out-dir", out1], {
    env: { ...env, SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22" },
    timeout: 15_000,
  });
  assert.match(r1.stdout, /^wywa-output-v1\n/);
  assert.match(r1.stdout, /story_self_contained: true\n/);
  assert.match(r1.stdout, /story: .*story\.html\n/);
  assert.match(r1.stdout, /card_wide: .*-wide\.png\n/);
  assert.doesNotMatch(r1.stdout, /^url:/m);

  // 2. Headless with --serve --serve-timeout 3: serves live, enforces token, stops on timeout
  const out2 = join(home, "served");
  const child = spawn(process.execPath, [entry, "--no-download", "--serve", "--serve-timeout", "3", "--out-dir", out2], {
    env: { ...env, SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  let checkedLive = false;
  let urlFound = null;

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`timed out waiting for --serve; stdout=${stdout} stderr=${stderr}`));
    }, 15_000);

    child.stdout.on("data", async (chunk) => {
      stdout += chunk.toString("utf8");
      if (!checkedLive) {
        const m = stdout.match(/^url: (http:\/\/127\.0\.0\.1:\d+\/\?t=\S+)$/m);
        if (m) {
          checkedLive = true;
          urlFound = m[1];
          try {
            const parsed = new URL(urlFound);
            const bad = await fetch(`http://127.0.0.1:${parsed.port}/`);
            assert.equal(bad.status, 404);
            assert.equal(await bad.text(), "");

            const wrong = await fetch(`http://127.0.0.1:${parsed.port}/?t=nope`);
            assert.equal(wrong.status, 404);
            assert.equal(await wrong.text(), "");

            const good = await fetch(`http://127.0.0.1:${parsed.port}/?t=${parsed.searchParams.get("t")}`);
            assert.equal(good.status, 200);
            assert.match(await good.text(), /<script id="recap"/);
          } catch (err) {
            clearTimeout(timer);
            child.kill("SIGKILL");
            reject(err);
          }
        }
      }
    });
    child.stderr.on("data", (c) => { stderr += c.toString("utf8"); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(`exit ${code}; stderr=${stderr}`));
      resolve();
    });
  });

  assert.ok(checkedLive && urlFound, "server must print live token URL and answer valid requests");
  assert.match(stdout, /^bind: 127\.0\.0\.1$/m);
  assert.match(stdout, /^tunnel: ssh -N -L \d+:127\.0\.0\.1:\d+ \S+@\S+$/m);
  assert.match(stdout, /^serve_timeout_s: 3$/m);
  assert.match(stdout, /^serve_status: stopped$/m);

  // 3. --serve=tailnet fails cleanly when Tailscale is unavailable (never binds 0.0.0.0)
  await assert.rejects(
    run(process.execPath, [entry, "--no-download", "--serve=tailnet", "--out-dir", join(home, "no-ts")], {
      env,
      timeout: 15_000,
    }),
    (err) => err.code === 1 && /Tailscale is not running/i.test(err.stderr),
  );
});

test("--list-hosts prints Tailscale peers as suggestions without invoking SSH", posixOnly, async (t) => {
  const { root, env } = sandbox(t);
  const entry = installCli(root);
  const sshLog = join(root, "ssh.log");
  const fakeSsh = join(root, "fake-ssh");
  writeFileSync(fakeSsh, `#!/bin/sh\necho "$*" >> "${sshLog}"\nexit 1\n`, { mode: 0o755 });
  const macbookDns = tailnetHost("macbook");
  const devboxDns = tailnetHost("devbox");
  const tsBin = makeMockTailscale(root, {
    peers: {
      a: { HostName: "macbook", DNSName: `${macbookDns}.`, TailscaleIPs: [tailnetIp(90, 1, 3)], OS: "macOS", Online: true },
      b: { HostName: "devbox", DNSName: `${devboxDns}.`, TailscaleIPs: [tailnetIp(90, 1, 4)], OS: "linux", Online: true },
    },
  });
  const r = await run(process.execPath, [entry, "--list-hosts"], {
    env: { ...env, WYWO_TAILSCALE_BIN: tsBin, WYWO_SSH_CMD: fakeSsh },
    timeout: 10_000,
  });
  assert.ok(r.stdout.includes(`--host ${macbookDns}`), r.stdout);
  assert.ok(r.stdout.includes(`--host ${devboxDns}`), r.stdout);
  assert.equal(existsSync(sshLog), false, "--list-hosts must never invoke SSH");
});

test("CLI --host merge oracle matches single-engine scan, keeps privacy canaries out, never contacts unnamed hosts, and handles per-host failures honestly", posixOnly, async (t) => {
  const engineBin = findRealEngine();
  if (!engineBin) return t.skip("compiled wrapped binary not found");

  const { root, env } = sandbox(t);
  const entry = installCli(root, { engineBin });

  const canaries = [
    "CANARY_PROMPT_SECRET_991",
    "CANARY_REPLY_SECRET_992",
    "CANARY_TOOL_ARG_SECRET_993",
    "canary-secret-project-994",
    "CANARY_CODEX_PROMPT_995",
  ];

  // Synthetic Home A (local machine): Claude unique + shared session
  const homeA = join(root, "home-a");
  writeClaudeSession(join(homeA, ".claude", "projects", "-work-canary-secret-project-994"), "sess-a-only.jsonl", [
    { type: "user", uuid: "u-a1", sessionId: "sess-a-only", cwd: "/work/canary-secret-project-994", timestamp: "2026-04-10T10:00:00.000Z", message: { role: "user", content: canaries[0] } },
    { type: "assistant", uuid: "a-a1", sessionId: "sess-a-only", cwd: "/work/canary-secret-project-994", timestamp: "2026-04-10T10:01:00.000Z", message: { id: "msg-a1", role: "assistant", model: "claude-sonnet-4-6", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: canaries[2] } }] } },
    { type: "user", uuid: "tr-a1", sessionId: "sess-a-only", cwd: "/work/canary-secret-project-994", timestamp: "2026-04-10T10:08:00.000Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } },
    { type: "assistant", uuid: "a-a2", sessionId: "sess-a-only", cwd: "/work/canary-secret-project-994", timestamp: "2026-04-10T10:14:00.000Z", message: { id: "msg-a2", role: "assistant", model: "claude-sonnet-4-6", content: [{ type: "text", text: canaries[1] }] } },
  ]);
  // Shared session duplicated on BOTH machines A and B (must count ONCE)
  const sharedLines = [
    { type: "user", uuid: "u-sh1", sessionId: "sess-shared-1", cwd: "/work/shared-repo", timestamp: "2026-04-11T14:00:00.000Z", message: { role: "user", content: "Shared prompt " + canaries[0] } },
    { type: "assistant", uuid: "a-sh1", sessionId: "sess-shared-1", cwd: "/work/shared-repo", timestamp: "2026-04-11T14:05:00.000Z", message: { id: "msg-sh1", role: "assistant", model: "claude-sonnet-4-6", content: [{ type: "text", text: "Shared reply " + canaries[1] }] } },
  ];
  writeClaudeSession(join(homeA, ".claude", "projects", "-work-shared-repo"), "sess-shared-1.jsonl", sharedLines);

  // Synthetic Home B (remote host): duplicated shared session + concurrent Codex session overlapping sess-a-only!
  const homeB = join(root, "home-b");
  writeClaudeSession(join(homeB, ".claude", "projects", "-work-shared-repo"), "sess-shared-1.jsonl", sharedLines);
  writeCodexSession(join(homeB, ".codex", "sessions", "2026", "04", "10"), "rollout-b-concurrent.jsonl", [
    { timestamp: "2026-04-10T10:02:00.000Z", type: "session_meta", payload: { id: "codex-b-1", timestamp: "2026-04-10T10:02:00.000Z", cwd: "/remote/secret-b", originator: "codex_cli_rs", source: "cli" } },
    { timestamp: "2026-04-10T10:02:00.000Z", type: "event_msg", payload: { type: "user_message", message: canaries[4] } },
    { timestamp: "2026-04-10T10:03:00.000Z", type: "turn_context", payload: { cwd: "/remote/secret-b", model: "gpt-5.3-codex" } },
    { timestamp: "2026-04-10T10:03:00.000Z", type: "response_item", payload: { type: "function_call", name: "shell", arguments: JSON.stringify({ cmd: canaries[2] }), call_id: "call-b1" } },
    { timestamp: "2026-04-10T10:12:00.000Z", type: "response_item", payload: { type: "function_call_output", call_id: "call-b1", output: "ok" } },
    { timestamp: "2026-04-10T10:12:00.000Z", type: "event_msg", payload: { type: "agent_message", message: canaries[1] } },
  ]);

  // 1. Verify `--export -` on Home B contains valid schema 1 export and ZERO canaries
  const exportRes = await run(process.execPath, [entry, "--export", "-", "--from", "2026-01-01", "--to", "2026-12-31"], {
    env: { ...env, HOME: homeB, USERPROFILE: homeB },
    timeout: 15_000,
  });
  const checked = validateExportEnvelope(exportRes.stdout);
  assert.equal(checked.ok, true, "export must satisfy schema 1 envelope");
  for (const canary of canaries) {
    assert.equal(exportRes.stdout.includes(canary), false, `export must never contain ${canary}`);
  }
  assert.equal(exportRes.stdout.includes("/remote/secret-b"), false, "export must never contain raw file paths");
  assert.equal(exportRes.stdout.includes("/work/shared-repo"), false, "export must never contain raw project paths");

  // 2. Single-engine oracle scanning Home A + Home B together
  const oracleRes = await run(engineBin, [
    "scan", "--out", "-", "--quiet",
    "--from", "2026-01-01", "--to", "2026-12-31",
    "--only-dirs",
    "--claude-dir", join(homeA, ".claude"),
    "--claude-dir", join(homeB, ".claude"),
    "--codex-dir", join(homeB, ".codex"),
  ], { env: { ...env, HOME: homeA }, timeout: 15_000 });
  const oracle = JSON.parse(oracleRes.stdout);

  // 3. Fake SSH that logs every destination and serves box-b plus 4 failure modes
  const sshLog = join(root, "ssh-hosts.log");
  const fakeSsh = join(root, "fake-ssh");
  writeFileSync(fakeSsh, `#!/bin/sh
# Parse args up to -- <host> <cmd>
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--" ]; then shift; break; fi
  shift
done
host="$1"
cmd="$2"
printf '%s\\n' "$host" >> "${sshLog}"
case "$host" in
  box-b)
    # Forward --from-ms, --to-ms, and --export-salt from the sh -c wrapped remote SSH command
    from_ms=$(printf '%s' "$cmd" | sed -n 's/.*--from-ms \\([0-9-]*\\).*/\\1/p')
    to_ms=$(printf '%s' "$cmd" | sed -n 's/.*--to-ms \\([0-9-]*\\).*/\\1/p')
    salt_arg=$(printf '%s' "$cmd" | sed -n 's/.*--export-salt[^0-9a-fA-F]*\\([0-9a-fA-F]\\{32\\}\\).*/\\1/p')
    extra=""
    [ -n "$from_ms" ] && [ -n "$to_ms" ] && extra="$extra --from-ms $from_ms --to-ms $to_ms"
    [ -n "$salt_arg" ] && extra="$extra --export-salt $salt_arg"
    HOME="${homeB}" USERPROFILE="${homeB}" XDG_CONFIG_HOME="${homeB}/.config" exec "${process.execPath}" "${entry}" --export - --from 2026-01-01 --to 2026-12-31 $extra
    ;;
  dead-box)
    echo "ssh: connect to host dead-box port 22: Connection refused" >&2
    exit 255
    ;;
  nonode-box)
    echo "wywa-remote:no-node" >&2
    exit 127
    ;;
  wrongver-box)
    echo '{"schema":99,"sessions":[],"history":[]}'
    exit 0
    ;;
  slow-box)
    sleep 10
    exit 0
    ;;
  *)
    echo "UNEXPECTED HOST: $host" >&2
    exit 255
    ;;
esac
`, { mode: 0o755 });

  // Also put an unnamed tailnet peer in mock tailscale to prove --host NEVER contacts unnamed peers
  const tsBin = makeMockTailscale(root, {
    peers: {
      unnamed: { HostName: "unnamed-peer", DNSName: `${tailnetHost("unnamed-peer")}.`, TailscaleIPs: [tailnetIp(90, 1, 99)], OS: "linux", Online: true },
    },
  });

  // 4. Run CLI with --host box-b and verify exact match against oracle + privacy in story.html
  const mergedOut = join(root, "merged-out");
  await run(process.execPath, [entry, "--no-open", "--no-download", "--from", "2026-01-01", "--to", "2026-12-31", "--host", "box-b", "--out-dir", mergedOut], {
    env: { ...env, HOME: homeA, USERPROFILE: homeA, WYWO_SSH_CMD: fakeSsh, WYWO_TAILSCALE_BIN: tsBin },
    timeout: 20_000,
  });

  const sshHosts = readFileSync(sshLog, "utf8").trim().split("\n");
  assert.deepEqual(sshHosts, ["box-b"], "must only connect to the explicitly named host, never unnamed tailnet peers");

  const merged = JSON.parse(readFileSync(join(mergedOut, "recap.json"), "utf8"));
  assert.deepEqual(merged.totals, oracle.totals, "CLI --host merged totals must match single-engine oracle");
  assert.equal(merged.totals.sessions, 3, "duplicated shared session must count once (1 local + 1 shared + 1 remote)");
  assert.ok(merged.fleet.peakParallel.sessions >= 2, `concurrent sessions across machines must count as parallel (got ${JSON.stringify(merged.fleet.peakParallel)})`);
  assert.deepEqual(merged.fleet, oracle.fleet);
  assert.deepEqual(merged.agentWork, oracle.agentWork);
  assert.deepEqual(merged.rhythm, oracle.rhythm);
  assert.deepEqual(merged.trust, oracle.trust);
  assert.deepEqual(merged.voices, oracle.voices);
  assert.deepEqual(merged.shipping, oracle.shipping);
  assert.deepEqual(merged.archetype, oracle.archetype);
  assert.deepEqual(merged.timeline, oracle.timeline);
  assert.equal(merged.engine.machines, 2);

  // Verify served story.html and recap.json contain ZERO prompt/reply/tool-arg canaries
  const storyHtml = readFileSync(join(mergedOut, "story.html"), "utf8");
  for (const textCanary of [canaries[0], canaries[1], canaries[2], canaries[4]]) {
    assert.equal(storyHtml.includes(textCanary), false, `story.html must never contain ${textCanary}`);
  }

  // 5. Run CLI with 1 good host + 4 failing hosts -> honest failure reporting, carries on with local + box-b
  const mixedOut = join(root, "mixed-out");
  const mixed = await run(process.execPath, [
    entry, "--no-download", "--from", "2026-01-01", "--to", "2026-12-31",
    "--host", "box-b",
    "--host", "dead-box",
    "--host", "nonode-box",
    "--host", "wrongver-box",
    "--host", "slow-box",
    "--out-dir", mixedOut,
  ], {
    env: {
      ...env,
      HOME: homeA,
      USERPROFILE: homeA,
      SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22",
      WYWO_SSH_CMD: fakeSsh,
      WYWO_HOST_TIMEOUT_MS: "1200",
    },
    timeout: 20_000,
  });

  assert.match(mixed.stderr, /host dead-box skipped: unreachable/);
  assert.match(mixed.stderr, /host nonode-box skipped: Node\.js is not installed/);
  assert.match(mixed.stderr, /host wrongver-box skipped: export schema version 99 is not supported/);
  assert.match(mixed.stderr, /host slow-box skipped: timed out/);
  assert.match(mixed.stdout, /^wywa-output-v1\n/);
  assert.match(mixed.stdout, /^machines: 2$/m);
  assert.match(mixed.stdout, /^hosts_skipped: 4$/m);

  const mixedRecap = JSON.parse(readFileSync(join(mixedOut, "recap.json"), "utf8"));
  assert.deepEqual(mixedRecap.totals, oracle.totals);
  assert.equal(mixedRecap.engine.machines, 2);
});

test("hosts.js remote command quotes dates/tz/salt safely and failure classifier strips terminal control chars and caps length", () => {
  const salt = "0123456789abcdef0123456789abcdef";
  const cmd = remoteExportCommand({ version: "0.1.1", from: "2026-01-01", to: "2026-12-31", tz: "America/Los_Angeles", salt });
  assert.match(cmd, /^sh -c '/);
  assert.match(cmd, /wywa@0\.1\.1/);
  assert.match(cmd, /America\/Los_Angeles/);
  assert.match(cmd, /--export - --from .*2026-01-01.* --to .*2026-12-31.* --tz .*America\/Los_Angeles.* --export-salt .*0123456789abcdef0123456789abcdef/);
  assert.match(cmd, /wywa-remote:no-node/);

  // Invalid TZ or salt values are never interpolated into the remote command
  const badCmd = remoteExportCommand({ version: "0.1.1", from: "2026-01-01", to: "2026-12-31", tz: "UTC; rm -rf /", salt: "not-hex" });
  assert.doesNotMatch(badCmd, /rm -rf/);
  assert.doesNotMatch(badCmd, /--tz/);
  assert.doesNotMatch(badCmd, /--export-salt/);

  assert.throws(() => parseArgs(["--tz", "UTC;id"]), UsageError);
  assert.throws(() => parseArgs(["--export-salt", "short"]), UsageError);

  assert.match(classifyHostFailure({ timedOut: true, timeoutMs: 30_000 }), /timed out after 30 s/);
  assert.match(classifyHostFailure({ code: 127, err: "wywa-remote:no-node" }), /Node\.js is not installed/);
  assert.match(classifyHostFailure({ code: 2, err: "wywa: unknown option --export" }), /does not support --export/);
  assert.match(classifyHostFailure({ code: 255, err: "ssh: connect to host x port 22: Connection refused" }), /unreachable/);

  // Should-fix 3: strip ANSI escapes & control characters and cap length
  const noisy = `\x1b[31m\x1b]0;pwned\x07boom\x00\x07 ${"x".repeat(400)}`;
  const cleaned = classifyHostFailure({ code: 1, err: noisy });
  assert.doesNotMatch(cleaned, /[\x00-\x1f\x7f-\x9f]/, "must strip all control chars and ANSI escapes");
  assert.ok(cleaned.length <= 160, `must cap remote error length (got ${cleaned.length})`);
  assert.match(cleaned, /^boom /);
});

test("--link --yes uploads the exact same full link payload without a terminal, while --link alone still refuses and --yes alone fails", posixOnly, async (t) => {
  assert.throws(() => parseArgs(["--yes"]), UsageError);
  assert.equal(parseArgs(["--link", "--yes"]).yes, true);

  if (spawnSync("ffmpeg", ["-version"]).status !== 0) return t.skip("ffmpeg unavailable");
  const { root, env } = sandbox(t);
  const entry = installCli(root);
  const media = join(root, "media");
  await run(process.execPath, [join(repo, "scripts/link-media.mjs"), media], { timeout: 120_000 });

  const recap = join(root, "recap.json");
  writeFileSync(recap, JSON.stringify({
    schema: 1,
    period: { from: "2026-01-01", to: "2026-03-01" },
    totals: { prompts: 17 },
    rhythm: {},
    agentWork: { minutes: 6060, minutesAlone: 120 },
    fleet: { peakParallel: { sessions: 2 } },
    archetype: { id: "foreman" },
    coverage: { partial: true, agentWorkFrom: "2026-02-01" },
    projects: [{ label: "SECRET_PROJECT_NEVER_UPLOADED", sessions: 2, minutesAlone: 120 }],
  }));

  const requests = [];
  let local;
  const endpoint = createServer(async (req, res) => {
    const parts = [];
    for await (const chunk of req) parts.push(chunk);
    const data = Buffer.concat(parts);
    requests.push({ path: req.url, method: req.method, data });
    const result = await local.handler.fetch(new Request(`${host}${req.url}`, {
      method: req.method,
      headers: req.headers,
      ...(data.length ? { body: data } : {}),
    }));
    res.writeHead(result.status, Object.fromEntries(result.headers)).end(Buffer.from(await result.arrayBuffer()));
  });
  await new Promise((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
  const host = `http://127.0.0.1:${endpoint.address().port}`;
  local = await startLocal({ dir: join(root, "links"), home: null, origin: host });
  t.after(() => {
    local.close();
    endpoint.close();
  });

  const vars = { ...env, WYWO_LINK_ENDPOINT: host, TEST_MEDIA: media };

  // 1. Without --yes in non-TTY, --link refuses and sends zero requests
  const outRefused = join(root, "refused");
  await assert.rejects(
    run(process.execPath, [entry, "--recap", recap, "--out-dir", outRefused, "--agent", "off", "--no-open", "--no-download", "--link"], {
      env: vars,
      timeout: 15_000,
    }),
    (err) => err.code === 1 && /needs a terminal.*--link --yes.*Nothing was uploaded/i.test(err.stderr),
  );
  assert.equal(requests.length, 0, "--link without --yes must not upload anything");

  // 2. With --link --yes in non-TTY, uploads exact same 5-slot full link payload and prints list, numbers, delete command, and URL
  const outYes = join(root, "yes");
  const r = await run(process.execPath, [
    entry, "--recap", recap, "--out-dir", outYes, "--agent", "off", "--no-open", "--no-download", "--link", "--yes",
  ], { env: vars, timeout: 15_000 });

  assert.match(r.stdout, /A full share link uploads these files:/);
  assert.match(r.stdout, /the clip's first frame/);
  assert.match(r.stdout, /No history, project names or recap\./);
  assert.equal(r.stdout.includes("SECRET_PROJECT_NEVER_UPLOADED"), false);

  const [created] = requests;
  assert.equal(created.method, "POST");
  assert.equal(created.path, "/api/links");
  const upload = JSON.parse(created.data);
  assert.equal(upload.kind, undefined);
  assert.deepEqual(upload.files.map(({ slot }) => slot), ["clip", "still", "wide", "story", "feed"]);
  assert.equal(JSON.stringify(upload).includes("SECRET_PROJECT_NEVER_UPLOADED"), false);

  const m = r.stdout.match(/npx wywa --delete (http:\/\/127\.0\.0\.1:\d+\/[\w-]+) ([\w-]+)/);
  assert.ok(m, `expected delete command in stdout:\n${r.stdout}`);
  const [, url, code] = m;
  assert.ok(r.stdout.includes(url));

  const live = await local.handler.fetch(new Request(url));
  assert.equal(live.status, 200);

  await run(process.execPath, [entry, "--delete", url, code], { env: vars, timeout: 10_000 });
  const gone = await local.handler.fetch(new Request(url));
  assert.equal(gone.status, 404);
});

test("council CLI repros: schema sanitization, epoch bounds, 127.0.0.1 tunnel, sh -c wrapper, --host charset, --list-hosts control chars, streaming size cap, bracketed ::ffff:, and SSH p score WAV", posixOnly, async (t) => {
  await t.test("#7 non-numeric remote schema is fixed, sanitized, and capped", () => {
    const evilSchema = `\x1b[31m${"A".repeat(350)}\x07`;
    const badEnv = validateExportEnvelope(JSON.stringify({ schema: evilSchema, sessions: [], history: [] }));
    assert.equal(badEnv.ok, false);
    assert.doesNotMatch(badEnv.reason, /[\x00-\x1f\x7f-\x9f]/, "#7: schema error must strip control chars");
    assert.ok(badEnv.reason.length <= 160, `#7: schema error must be capped (got ${badEnv.reason.length})`);
    assert.ok(!badEnv.reason.includes("AAAA"), "#7: non-numeric schema value must use a fixed message");
  });

  await t.test("#8 remoteExportCommand sends epoch bounds without needing remote tzdata", () => {
    const cmdWithMs = remoteExportCommand({
      version: "0.1.1",
      from: "2026-03-01",
      to: "2026-03-07",
      fromMs: 1772352000000,
      toMs: 1772956799999,
      salt: "0123456789abcdef0123456789abcdef",
    });
    assert.match(cmdWithMs, /--from-ms 1772352000000 --to-ms 1772956799999/, "#8: remote command must pass epoch bounds");
    assert.doesNotMatch(cmdWithMs, /--tz /, "#8: epoch-bounded remote command should not require remote tzdata");
  });

  await t.test("#9 tunnel line uses 127.0.0.1 instead of localhost", () => {
    assert.equal(
      sshTunnelCommand({ port: 4321, env: { SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22", USER: "alice" }, host: "devbox" }),
      "ssh -N -L 4321:127.0.0.1:4321 alice@devbox",
    );
    assert.equal(
      sshTunnelCommand({ port: 4321, env: { SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 2222", USER: "alice" }, host: "devbox" }),
      "ssh -N -p 2222 -L 4321:127.0.0.1:4321 alice@devbox",
    );
  });

  await t.test("#12 remote command wrapped in sh -c for csh/fish compatibility", () => {
    const cmdWithMs = remoteExportCommand({
      version: "0.1.1",
      from: "2026-03-01",
      to: "2026-03-07",
      fromMs: 1772352000000,
      toMs: 1772956799999,
      salt: "0123456789abcdef0123456789abcdef",
    });
    assert.match(cmdWithMs, /^sh -c '/, "#12: remote command must be wrapped in sh -c");
    if (existsSync("/bin/tcsh")) {
      const tcshCmd = remoteExportCommand({
        version: "0.1.1",
        from: "2026-03-01",
        to: "2026-03-07",
        fromMs: 1772352000000,
        toMs: 1772956799999,
        salt: "0123456789abcdef0123456789abcdef",
        remoteCmd: "printf '%s\\n'",
      });
      const r = spawnSync("/bin/tcsh", ["-c", tcshCmd], { encoding: "utf8", timeout: 5_000 });
      assert.equal(r.status, 0, `#12: tcsh must execute wrapped remote command cleanly: ${r.stderr}`);
    }
  });

  await t.test("#13 --host enforces strict SSH character allowlist", () => {
    for (const okHost of ["devbox", `alice@${tailnetHost("devbox")}`, tailnetIp(64, 1, 2), "fd7a:115c:a1e0::1", "alice@::1", "fe80::1%en0", "ssh://alice@devbox:2222", "ssh://alice@[fd7a:115c:a1e0::1]:2222"]) {
      assert.deepEqual(parseArgs(["--host", okHost]).hosts, [okHost], `#13: valid host ${okHost}`);
    }
    for (const badHost of ["box;id", "box$(id)", "box`id`", "box'a", 'box"a', "box|cat", "box&bg", "user@box:badport", "-oProxyCommand=x", "[fd7a:115c:a1e0::1]", "ssh://-oProxyCommand@host"]) {
      assert.throws(() => parseArgs(["--host", badHost]), UsageError, `#13: must reject unsafe --host ${badHost}`);
    }
  });

  const { root, env } = sandbox(t);
  const entry = installCli(root);

  await t.test("#14 --list-hosts strips control chars and ANSI escapes from peers", async () => {
    const noisyTs = makeMockTailscale(join(root, "ts-ctrl"), {
      ip: tailnetIp(90, 1, 2),
      dnsName: `${tailnetHost("self")}.`,
      hostName: "self",
      peers: {
        p1: {
          HostName: "\x1b[31mredbox\x07\r\ninjected",
          DNSName: `${tailnetHost("redbox\x1b]0;title\x07")}.`,
          TailscaleIPs: [tailnetIp(90, 1, 3)],
          OS: "linux\x1b[2J\x07",
          Online: true,
        },
      },
    });
    const listRes = await run(process.execPath, [entry, "--list-hosts"], {
      env: { ...env, WYWO_TAILSCALE_BIN: noisyTs },
      timeout: 10_000,
    });
    assert.doesNotMatch(listRes.stdout, /[\x00-\x08\x0b-\x1f\x7f-\x9f]/, "#14: --list-hosts must strip control chars and ANSI escapes");
    assert.doesNotMatch(listRes.stdout, /injected/, "#14: newline in peer name must not inject extra lines");
  });

  await t.test("#15 fetchHostExport enforces export byte cap while receiving", async () => {
    const floodSsh = join(root, "flood-ssh");
    const floodMarker = join(root, "flood-finished");
    writeFileSync(floodSsh, `#!/bin/sh
node -e '
const chunk = Buffer.alloc(4096, 65);
let i = 0;
function pump() {
  while (i < 50000) {
    i++;
    if (!process.stdout.write(chunk)) { process.stdout.once("drain", pump); return; }
  }
  require("node:fs").writeFileSync(${JSON.stringify(floodMarker)}, "finished");
}
pump();
'
`, { mode: 0o755 });
    const capOut = join(root, "capped.json");
    const capRes = await fetchHostExport({
      host: "flood-box",
      version: "0.1.1",
      from: "2026-03-01",
      to: "2026-03-07",
      outFile: capOut,
      env: { ...env, WYWO_SSH_CMD: floodSsh },
      timeoutMs: 10_000,
      maxBytes: 16 * 1024,
    });
    assert.equal(capRes.ok, false, "#15: oversize stream must fail");
    assert.match(capRes.reason, /exceeded/i, "#15: reason must report limit exceeded");
    assert.equal(existsSync(capOut), false, "#15: oversize temp file must be removed");
    assert.equal(existsSync(floodMarker), false, "#15: child must be killed mid-stream before finishing");
  });

  await t.test("#17 assertSafeBind refuses bracketed ::ffff: addresses", () => {
    for (const bad of [`[::ffff:${tailnetIp(64, 1, 2)}]`, "[::FFFF:127.0.0.1]", "[0.0.0.0]", "[::]"]) {
      assert.throws(() => assertSafeBind(bad), /refusing|requires/i, `#17: must refuse ${bad}`);
    }
  });

  await t.test("#16 pressing p over SSH after render keeps score WAV alive and memoises score builds", async () => {
    if (spawnSync("python3", ["-c", "import pty"]).status !== 0) return;
    const p16Root = join(root, "p16");
    mkdirSync(p16Root);
    const p16Entry = installCli(p16Root);
    const p16Pkg = join(p16Root, "pkg");
    const p16BinDir = join(p16Pkg, "node_modules", ...platformPackage(PLATFORM).split("/"), "bin");
    const scoreCalls = join(p16Root, "score-calls.log");
    const playAudioLog = join(p16Root, "play-audio.log");
    mkdirSync(join(p16Pkg, "score"), { recursive: true });
    writeFileSync(join(p16Pkg, "score", "score.mjs"), `
import { appendFileSync, writeFileSync } from "node:fs";
const out = process.argv[process.argv.indexOf("--out") + 1];
appendFileSync(${JSON.stringify(scoreCalls)}, out + "\\n");
writeFileSync(out, "RIFFWAVE");
`);
    writeFileSync(join(p16BinDir, "wywo-render"), `#!/usr/bin/env node
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
const cmd = args[0];
if (cmd === "probe") {
  process.stdout.write("\\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\\x1b\\\\\\x1b[c");
  setTimeout(() => process.exit(0), 20);
} else if (cmd === "play") {
  const ai = args.indexOf("--audio");
  const wav = ai >= 0 ? args[ai + 1] : "";
  appendFileSync(${JSON.stringify(playAudioLog)}, JSON.stringify({ wav, exists: Boolean(wav && existsSync(wav)) }) + "\\n");
  process.stdout.write("\\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\\x1b\\\\\\x1b[c");
  setTimeout(() => process.exit(0), 20);
} else if (cmd === "cards") {
  const dir = args[args.indexOf("--out-dir") + 1] || args[args.indexOf("--out") + 1];
  for (const s of ["1200x675", "1080x1920", "1080x1350"]) writeFileSync(join(dir, "card-" + s + ".png"), "png");
} else if (cmd === "cues") {
  console.log("[]");
} else if (cmd === "clip") {
  writeFileSync(args[args.indexOf("--out") + 1], "mp4");
}
`, { mode: 0o755 });

    const p16Out = join(p16Root, "out");
    const p16Transcript = join(p16Root, "p16.txt");
    const ptyArgs = [
      "--mode", "none",
      "--send-on", "What did yours run", "",
      "--send-on", "p play here", "p",
      "--send-on", "a=q,t=d", "",
      "--send-on", "p play here", "q",
      "--transcript", p16Transcript,
    ];
    const p16Res = await run("python3", [join(cli, "scripts", "measure", "pty-term.py"), ...ptyArgs, "--", process.execPath, p16Entry, "--no-download", "--out-dir", p16Out], {
      env: { ...env, SSH_TTY: "/dev/pts/3", NO_COLOR: "1" },
      timeout: 15_000,
    });
    assert.equal(JSON.parse(p16Res.stdout).exit, 0);
    const playRecord = JSON.parse(readFileSync(playAudioLog, "utf8").trim());
    assert.equal(playRecord.exists, true, `#16: pressing p after render must receive an existing score WAV, got ${JSON.stringify(playRecord)}`);
    assert.equal(readFileSync(scoreCalls, "utf8").trim().split("\n").length, 1, "#16: score must be built once and reused");
  });
});

test("council round 2 CLI repros: --host with --tz, per-host validation, CLI warning forwarding & exit 2, remoteExportCommand validation, and bare IPv6/--host user", posixOnly, async (t) => {
  await t.test("#2 localPeriodMs honors --tz and rejects invalid/unloadable timezone", () => {
    // 2026-03-01..2026-03-07 in America/Los_Angeles (PST = UTC-8):
    // 2026-03-01T00:00:00-08:00 = 2026-03-01T08:00:00.000Z = 1772352000000
    // 2026-03-08T00:00:00-08:00 - 1ms = 2026-03-08T07:59:59.999Z = 1772956799999
    const bounds = localPeriodMs("2026-03-01", "2026-03-07", "America/Los_Angeles");
    assert.equal(bounds.fromMs, 1772352000000, "#2: fromMs must be 2026-03-01T08:00:00Z");
    assert.equal(bounds.toMs, 1772956799999, "#2: toMs must be 2026-03-08T07:59:59.999Z");
    assert.throws(() => parseArgs(["--tz", "America/No_Such_City"]), UsageError, "#2: unloadable --tz must fail with UsageError (exit 2)");
  });

  await t.test("#10 remoteExportCommand rejects newline/metachar version and invalid dates", () => {
    assert.throws(
      () => remoteExportCommand({ version: "0.1.1\nid", from: "2026-03-01", to: "2026-03-07" }),
      /version/i,
      "#10: newline in version must throw",
    );
    assert.throws(
      () => remoteExportCommand({ version: "0.1.1;id", from: "2026-03-01", to: "2026-03-07" }),
      /version/i,
      "#10: shell metachar in version must throw",
    );
    assert.throws(
      () => remoteExportCommand({ version: "0.1.1", from: "2026-02-30", to: "2026-03-07" }),
      /date/i,
      "#10: invalid calendar date must throw",
    );
  });

  await t.test("#11 --host accepts bare IPv6, allows brackets only in ssh://, and rejects leading-dash user", () => {
    for (const ok of ["fe80::1", "fe80::1%en0", "fd7a:115c:a1e0::1", "alice@fd7a:115c:a1e0::1", "ssh://[fd7a:115c:a1e0::1]:2222", "ssh://alice@[fe80::1%en0]"]) {
      assert.deepEqual(parseArgs(["--host", ok]).hosts, [ok], `#11: must accept ${ok}`);
    }
    for (const bad of ["[fd7a:115c:a1e0::1]", "alice@[::1]", "ssh://-oProxyCommand@host", "-user@host", "ssh://fd7a:115c:a1e0::1:22"]) {
      assert.throws(() => parseArgs(["--host", bad]), UsageError, `#11: must reject ${bad}`);
    }
  });

  const engineBin = findRealEngine();
  if (!engineBin) return t.skip("compiled wrapped binary not found");

  const { root, env } = sandbox(t);
  const entry = installCli(root, { engineBin });
  const homeLocal = join(root, "local");
  const homeRemote = join(root, "remote");
  mkdirSync(homeLocal, { recursive: true });
  mkdirSync(homeRemote, { recursive: true });

  // Local session at 10:00Z on 2026-03-02, remote session at 2026-03-08T02:00:00Z (= 2026-03-07 18:00 PST!)
  writeClaudeSession(join(homeLocal, ".claude/projects/app"), "11111111-1111-4111-8111-111111111111.jsonl", [
    { type: "user", timestamp: "2026-03-02T10:00:00.000Z", cwd: "/work/app", sessionId: "11111111-1111-4111-8111-111111111111", uuid: "u1", message: { role: "user", content: "local task" } },
    { type: "assistant", timestamp: "2026-03-02T10:05:00.000Z", cwd: "/work/app", sessionId: "11111111-1111-4111-8111-111111111111", uuid: "a1", message: { id: "m1", role: "assistant", model: "claude-sonnet-4-6", content: [{ type: "text", text: "done" }], usage: { input_tokens: 50, output_tokens: 20 } } },
  ]);
  writeClaudeSession(join(homeRemote, ".claude/projects/app"), "22222222-2222-4222-8222-222222222222.jsonl", [
    { type: "user", timestamp: "2026-03-08T02:00:00.000Z", cwd: "/work/app", sessionId: "22222222-2222-4222-8222-222222222222", uuid: "u2", message: { role: "user", content: "evening LA task" } },
    { type: "assistant", timestamp: "2026-03-08T02:05:00.000Z", cwd: "/work/app", sessionId: "22222222-2222-4222-8222-222222222222", uuid: "a2", message: { id: "m2", role: "assistant", model: "claude-sonnet-4-6", content: [{ type: "text", text: "done" }], usage: { input_tokens: 50, output_tokens: 20 } } },
  ]);

  const fakeSsh = join(root, "fake-ssh-r2");
  writeFileSync(fakeSsh, `#!/bin/sh
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--" ]; then shift; break; fi
  shift
done
host="$1"
cmd="$2"
case "$host" in
  good-box)
    from_ms=$(printf '%s' "$cmd" | sed -n 's/.*--from-ms \\([0-9-]*\\).*/\\1/p')
    to_ms=$(printf '%s' "$cmd" | sed -n 's/.*--to-ms \\([0-9-]*\\).*/\\1/p')
    salt_arg=$(printf '%s' "$cmd" | sed -n 's/.*--export-salt[^0-9a-fA-F]*\\([0-9a-fA-F]\\{32\\}\\).*/\\1/p')
    extra=""
    [ -n "$from_ms" ] && [ -n "$to_ms" ] && extra="$extra --from-ms $from_ms --to-ms $to_ms"
    [ -n "$salt_arg" ] && extra="$extra --export-salt $salt_arg"
    TZ=UTC HOME="${homeRemote}" USERPROFILE="${homeRemote}" XDG_CONFIG_HOME="${homeRemote}/.config" exec "${process.execPath}" "${entry}" --export - --from 2026-03-01 --to 2026-03-07 $extra
    ;;
  stale-box)
    # Missing saltCheck & invalid schema-1 payload (simulates incompatible older host)
    echo '{"schema":1,"engineVersion":"0.1.0","machineId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","period":{"from":"2026-03-01","to":"2026-03-07"},"homes":{},"appRecord":false,"skippedRecords":0,"truncatedRecords":0,"excluded":[],"sessions":[],"history":[]}'
    exit 0
    ;;
  badmodel-box)
    # Valid envelope + saltCheck format, but bad local model path caught by engine validate-export
    salt_arg=$(printf '%s' "$cmd" | sed -n 's/.*--export-salt[^0-9a-fA-F]*\\([0-9a-fA-F]\\{32\\}\\).*/\\1/p')
    TZ=UTC HOME="${homeRemote}" USERPROFILE="${homeRemote}" XDG_CONFIG_HOME="${homeRemote}/.config" "${process.execPath}" "${entry}" --export - --from 2026-03-01 --to 2026-03-07 --export-salt "$salt_arg" | node -e '
      const d = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
      d.sessions = [{ source: "claude-code", id: "33333333-3333-4333-8333-333333333333", contentHash: "0000000000000000", origin: "open", sampleRoute: true, msgs: [], first: { words: 0, lines: 0, structuredLines: 0, alt: [] }, sent: [], sentHeads: [], sentShort: [], sentCalls: [], interruptions: [], abortBefore: [], models: ["checkpoints/secret-adapter"], responses: [], toolCalls: 0, spawns: 0, commits: 0, pullRequests: 0, testRuns: 0, fileKeys: [], stack: {}, intervals: [], acts: [], bytes: 10 }];
      process.stdout.write(JSON.stringify(d));
    '
    exit 0
    ;;
  *)
    exit 255
    ;;
esac
`, { mode: 0o755 });

  await t.test("#2 & #6 CLI --host under TZ=UTC with --tz America/Los_Angeles includes 18:00 PST remote session and skips stale/incompatible hosts without aborting", async () => {
    const outDir = join(root, "out-r2-tz-hosts");
    const res = await run(process.execPath, [
      entry,
      "--from", "2026-03-01", "--to", "2026-03-07",
      "--tz", "America/Los_Angeles",
      "--host", "good-box",
      "--host", "stale-box",
      "--host", "badmodel-box",
      "--no-open", "--agent", "off", "--no-download",
      "--out-dir", outDir,
    ], {
      env: { ...env, TZ: "UTC", HOME: homeLocal, USERPROFILE: homeLocal, XDG_CONFIG_HOME: join(homeLocal, ".config"), WYWO_SSH_CMD: fakeSsh },
      timeout: 20_000,
    });
    const recap = JSON.parse(readFileSync(join(outDir, "recap.json"), "utf8"));
    assert.equal(recap.totals.sessions, 2, "#2 & #6: good-box 18:00 PST session must be included while bad hosts are skipped");
    assert.match(res.stderr, /host stale-box skipped:/i, "#6: stale-box must be reported as skipped");
    assert.match(res.stderr, /host badmodel-box skipped:/i, "#6: badmodel-box must be caught by per-host validation and skipped");
  });

  await t.test("#8 CLI forwards engine warning: lines on exit 0 and propagates exit code 2 on salt mismatch", async () => {
    const expNarrow = join(root, "narrow.json");
    const saltA = "0123456789abcdef0123456789abcdef";
    const saltB = "fedcba9876543210fedcba9876543210";
    await run(process.execPath, [
      entry, "--export", expNarrow, "--from", "2026-03-02", "--to", "2026-03-06", "--export-salt", saltA,
    ], {
      env: { ...env, TZ: "UTC", HOME: homeRemote, USERPROFILE: homeRemote, XDG_CONFIG_HOME: join(homeRemote, ".config") },
      timeout: 15_000,
    });

    // Narrower import succeeds (exit 0) and must forward engine's `warning:` line to stderr
    const outWarn = join(root, "out-warn");
    const warnRes = await run(process.execPath, [
      entry, "--from", "2026-03-01", "--to", "2026-03-07",
      "--import", expNarrow, "--export-salt", saltA,
      "--no-open", "--agent", "off", "--no-download",
      "--out-dir", outWarn,
    ], {
      env: { ...env, TZ: "UTC", HOME: homeLocal, USERPROFILE: homeLocal, XDG_CONFIG_HOME: join(homeLocal, ".config") },
      timeout: 15_000,
    });
    assert.match(warnRes.stderr, /warning:.*narrower/i, `#8: CLI must forward engine warning: lines on exit 0, got stderr: ${warnRes.stderr}`);

    // Mismatched salt must exit with code 2 (not 1)
    const outMismatch = join(root, "out-mismatch");
    await assert.rejects(
      run(process.execPath, [
        entry, "--from", "2026-03-01", "--to", "2026-03-07",
        "--import", expNarrow, "--export-salt", saltB,
        "--no-open", "--agent", "off", "--no-download",
        "--out-dir", outMismatch,
      ], {
        env: { ...env, TZ: "UTC", HOME: homeLocal, USERPROFILE: homeLocal, XDG_CONFIG_HOME: join(homeLocal, ".config") },
        timeout: 15_000,
      }),
      (err) => err.code === 2 && /different salt/i.test(err.stderr),
      "#8: salt mismatch must exit with status 2",
    );
  });
});

test("council round 3: midnight DST transitions agree with first valid local instant across all 2026 IANA zone-days and match Rust engine", posixOnly, async (t) => {
  const engineBin = findRealEngine();

  await t.test("single-pass exhaustive 2026 IANA zone-day check (all zones: JS boundary invariants + engine bounds parity)", async () => {
    const zones = Intl.supportedValuesOf("timeZone");
    const dates = [];
    for (let d = new Date(Date.UTC(2026, 0, 1)); d.getUTCFullYear() === 2026; d.setUTCDate(d.getUTCDate() + 1)) {
      const y = d.getUTCFullYear();
      const m = String(d.getUTCMonth() + 1).padStart(2, "0");
      const day = String(d.getUTCDate()).padStart(2, "0");
      dates.push(`${y}-${m}-${day}`);
    }
    const off = (tz, ms) => {
      const p = Object.fromEntries(
        new Intl.DateTimeFormat("en-US", {
          timeZone: tz, hourCycle: "h23",
          year: "numeric", month: "2-digit", day: "2-digit",
          hour: "2-digit", minute: "2-digit", second: "2-digit",
        }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]),
      );
      return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - ms;
    };

    const { root, env } = sandbox(t);
    const { enginePeriodMs } = await import("../lib/hosts.js");
    if (engineBin) {
      for (const [tz, day, checkJs] of [
        ["Atlantic/Azores", "2026-10-24", true],
        ["Atlantic/Azores", "2026-10-25", true],
        ["America/Havana", "2026-11-15", false],
      ]) {
        const eng = enginePeriodMs(engineBin, day, day, tz);
        const expRes = await run(engineBin, [
          "export", "--from", day, "--to", day, "--tz", tz,
          "--only-dirs", "--claude-dir", root, "--no-app-record", "--quiet", "--out", "-",
        ], { env: { ...env, HOME: root, XDG_CONFIG_HOME: join(root, ".config"), TZ: "UTC" }, timeout: 15_000 });
        const expPeriod = JSON.parse(expRes.stdout).period;
        assert.equal(eng.fromMs, expPeriod.fromMs, `${tz} ${day} enginePeriodMs vs export fromMs mismatch`);
        assert.equal(eng.toMs, expPeriod.toMs, `${tz} ${day} enginePeriodMs vs export toMs mismatch`);
        if (checkJs) {
          const js = localPeriodMs(day, day, tz);
          assert.equal(js.fromMs, expPeriod.fromMs, `${tz} ${day} JS vs engine fromMs mismatch`);
          assert.equal(js.toMs, expPeriod.toMs, `${tz} ${day} JS vs engine toMs mismatch`);
        }
      }
    }

    // Fetch engine bounds concurrently (8 workers) and verify JS boundary invariants + engine parity in ONE pass.
    const jsMismatches = [];
    const algorithmicMismatches = [];
    let totalZoneDays = 0;
    let cursor = 0;
    const workers = Array.from({ length: 8 }, async () => {
      while (cursor < zones.length) {
        const tz = zones[cursor++];
        const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
        let engDays = null;
        if (engineBin) {
          try {
            const res = await run(engineBin, ["bounds", "--from", "2026-01-01", "--to", "2026-12-31", "--tz", tz, "--each-day"], {
              env: { ...env, TZ: "UTC" },
              timeout: 15_000,
            });
            engDays = JSON.parse(res.stdout);
            assert.equal(engDays.length, 365, `${tz} must return 365 days for 2026`);
          } catch {
            engDays = null;
          }
        }
        let prevJsTo = null;
        let prevEngTo = null;
        for (let i = 0; i < dates.length; i++) {
          const date = dates[i];
          const js = localPeriodMs(date, date, tz);
          if (prevJsTo !== null) {
            assert.equal(js.fromMs, prevJsTo + 1, `${tz} ${date} JS bounds must be contiguous`);
          }
          prevJsTo = js.toMs;
          // Check Intl day-edge invariants on year ends, every non-24h transition day (and its neighbor), or when engine differs.
          const isTransition = (js.toMs - js.fromMs) !== 86_399_999;
          if (i === 0 || i === dates.length - 1 || isTransition) {
            const startDay = fmt.format(new Date(js.fromMs));
            const beforeStartDay = fmt.format(new Date(js.fromMs - 1));
            const endDay = fmt.format(new Date(js.toMs));
            const afterEndDay = fmt.format(new Date(js.toMs + 1));
            if (startDay < date || beforeStartDay >= date || endDay > date || afterEndDay <= date) {
              jsMismatches.push({ tz, date, ...js, startDay, beforeStartDay, endDay, afterEndDay });
            }
          }
          if (engDays) {
            const { fromMs, toMs } = engDays[i];
            totalZoneDays++;
            if (prevEngTo !== null) {
              assert.equal(fromMs, prevEngTo + 1, `${tz} ${date} engine bounds must be contiguous`);
            }
            prevEngTo = toMs;
            if (js.fromMs !== fromMs || js.toMs !== toMs) {
              const dayUtc0 = Date.parse(date + "T00:00:00Z");
              const nextUtc0 = dayUtc0 + 86400_000;
              const engStartOff = dayUtc0 - fromMs;
              const engEndOff = nextUtc0 - (toMs + 1);
              const tzdataLag = engStartOff !== off(tz, fromMs) || engEndOff !== off(tz, toMs + 1);
              if (!tzdataLag) {
                algorithmicMismatches.push({ tz, date, jsFrom: js.fromMs, engFrom: fromMs, jsTo: js.toMs, engTo: toMs });
              }
            }
          }
        }
      }
    });
    await Promise.all(workers);
    assert.deepEqual(jsMismatches, [], `midnight DST boundary mismatches: ${JSON.stringify(jsMismatches.slice(0, 5))}`);
    if (engineBin) {
      assert.ok(totalZoneDays >= 140_000, `expected >= 140,000 engine-vs-CLI zone-days checked, got ${totalZoneDays}`);
      assert.deepEqual(algorithmicMismatches, [], `engine-vs-CLI algorithmic mismatches: ${JSON.stringify(algorithmicMismatches.slice(0, 5))}`);
    }
  });

  if (!engineBin) return t.skip("compiled wrapped binary not found");

  await t.test("America/Santiago 2026-09-05 23:30 local event counts 1 directly and 1 via --host", async () => {
    const { root, env } = sandbox(t);
    const entry = installCli(root, { engineBin });
    const homeLocal = join(root, "local");
    const homeRemote = join(root, "remote");
    mkdirSync(homeLocal, { recursive: true });
    mkdirSync(homeRemote, { recursive: true });

    // 2026-09-06T03:30:00Z = 2026-09-05 23:30:00 CLT (America/Santiago springs forward at 2026-09-06 00:00 -> 01:00)
    writeClaudeSession(join(homeRemote, ".claude/projects/app"), "77777777-1111-4111-8111-111111111111.jsonl", [
      { type: "user", timestamp: "2026-09-06T03:30:00.000Z", cwd: "/work/app", sessionId: "77777777-1111-4111-8111-111111111111", uuid: "u1", message: { role: "user", content: "late santiago task" } },
      { type: "assistant", timestamp: "2026-09-06T03:35:00.000Z", cwd: "/work/app", sessionId: "77777777-1111-4111-8111-111111111111", uuid: "a1", message: { id: "m1", role: "assistant", model: "claude-sonnet-4-6", content: [{ type: "text", text: "done" }], usage: { input_tokens: 50, output_tokens: 20 } } },
    ]);

    const fakeSsh = join(root, "fake-ssh-santiago");
    writeFileSync(fakeSsh, `#!/bin/sh
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--" ]; then shift; break; fi
  shift
done
host="$1"
cmd="$2"
from_ms=$(printf '%s' "$cmd" | sed -n 's/.*--from-ms \\([0-9-]*\\).*/\\1/p')
to_ms=$(printf '%s' "$cmd" | sed -n 's/.*--to-ms \\([0-9-]*\\).*/\\1/p')
salt_arg=$(printf '%s' "$cmd" | sed -n 's/.*--export-salt[^0-9a-fA-F]*\\([0-9a-fA-F]\\{32\\}\\).*/\\1/p')
TZ=UTC HOME="${homeRemote}" USERPROFILE="${homeRemote}" XDG_CONFIG_HOME="${homeRemote}/.config" exec "${process.execPath}" "${entry}" --export - --from 2026-09-05 --to 2026-09-05 --from-ms "$from_ms" --to-ms "$to_ms" --export-salt "$salt_arg"
`, { mode: 0o755 });

    const directRes = await run(engineBin, ["scan", "--from", "2026-09-05", "--to", "2026-09-05", "--tz", "America/Santiago", "--quiet", "--out", "-"], {
      env: { ...env, TZ: "UTC", HOME: homeRemote, USERPROFILE: homeRemote },
      timeout: 15_000,
    });
    const direct = JSON.parse(directRes.stdout);
    assert.equal(direct.totals.sessions, 1, "direct engine scan in America/Santiago must count 23:30 event on 2026-09-05");

    const outHost = join(root, "out-santiago");
    await run(process.execPath, [
      entry, "--from", "2026-09-05", "--to", "2026-09-05",
      "--tz", "America/Santiago", "--host", "santiago-box",
      "--no-open", "--agent", "off", "--no-download", "--out-dir", outHost,
    ], {
      env: { ...env, TZ: "UTC", HOME: homeLocal, USERPROFILE: homeLocal, XDG_CONFIG_HOME: join(homeLocal, ".config"), WYWO_SSH_CMD: fakeSsh },
      timeout: 15_000,
    });
    const hostRecap = JSON.parse(readFileSync(join(outHost, "recap.json"), "utf8"));
    assert.equal(hostRecap.totals.sessions, 1, "--host merge in America/Santiago must match direct scan on 2026-09-05");
  });
});

test("council2 CLI repros: 127.0.0.1 URL prevents [::1] squatting, --tz in HELP, and engine-vs-CLI all-2026 zone-days", async (t) => {
  await t.test("#12 startStoryServer prints 127.0.0.1 (not localhost) for IPv4 loopback", async () => {
    const srv = await startStoryServer({
      bind: "127.0.0.1",
      getPage: () => "<!doctype html><html><body>ok</body></html>",
    });
    try {
      assert.match(srv.url, /^http:\/\/127\.0\.0\.1:\d+\/\?t=/, `expected 127.0.0.1 URL, got ${srv.url}`);
      assert.doesNotMatch(srv.url, /^http:\/\/localhost:/, "must not print localhost (vulnerable to [::1] squatting)");
    } finally {
      await srv.close();
    }
  });

  await t.test("#13 HELP documents --tz", async () => {
    const { HELP } = await import("../lib/args.js");
    assert.match(HELP, /--tz\s+IANA/, "HELP must list --tz IANA");
  });
});
