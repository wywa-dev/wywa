import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { startLocal } from "../../share-link/hosts/local/server.mjs";
import { parseArgs, UsageError } from "../lib/args.js";
import { PLATFORM, platformPackage } from "../lib/bins.js";
import {
  buildSshExportArgs,
  classifyHostFailure,
  createInteractiveStderrSanitizer,
  diagnoseHostFailure,
  fetchAllHosts,
  fetchHostExport,
  localPeriodMs,
  matchSshAliasesToPeers,
  readSshConfigAliases,
  remoteExportCommand,
  validateExportEnvelope,
} from "../lib/hosts.js";
import { canOpenBrowser } from "../lib/page.js";
import { assertSafeBind, generateToken, startStoryServer, tokensMatch } from "../lib/serve.js";
import { findSshdAncestor, isSshdComm, parseLinuxProcStat } from "../lib/ssh-session.js";
import { confirmedTailnetPeer, detectTailscale, isCodespacesOrRemote, isTailnetIp, parseSshConnection, sshFromTailnet, sshTunnelCommand } from "../lib/tailscale.js";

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
    "WYWO_SSH_CMD", "WYWO_REMOTE_CMD", "WYWO_HOST_PACKAGE", "WYWO_HOST_TIMEOUT_MS",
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

  const mockDevbox = tailnetHost("devbox");
  const mockLaptop = tailnetHost("laptop");
  const mockTs = {
    ip: serverIp,
    selfIps: [serverIp],
    dnsName: mockDevbox,
    hostName: "devbox",
    peers: [{ hostName: "laptop", dnsName: mockLaptop, ips: [clientIp], os: "macOS", online: true }],
  };
  assert.equal(confirmedTailnetPeer(mockTs, { SSH_CONNECTION: `${clientIp} 52345 ${serverIp} 22` })?.selfName, mockDevbox);
  assert.equal(confirmedTailnetPeer(mockTs, { SSH_CONNECTION: `${tailnetIp(80, 1, 99)} 52345 ${serverIp} 22` }), null, "unknown tailnet IP is not confirmed");
  assert.equal(confirmedTailnetPeer(mockTs, { SSH_CONNECTION: "192.0.2.5 52345 192.0.2.9 22" }), null, "LAN IP is not confirmed");
  assert.equal(sshTunnelCommand({ port: 4321, env: { SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22" }, host: "<this-machine>" }), "ssh -N -L 4321:127.0.0.1:4321 <this-machine>");

  assert.equal(
    sshTunnelCommand({ port: 4321, env: { SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22", USER: "alice" }, host: "devbox" }),
    "ssh -N -L 4321:127.0.0.1:4321 alice@devbox",
  );
  assert.equal(
    sshTunnelCommand({ port: 4321, env: { SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 2222", USER: "alice" }, host: "devbox" }),
    "ssh -N -p 2222 -L 4321:127.0.0.1:4321 alice@devbox",
  );
  assert.equal(
    sshTunnelCommand({ port: 4321, env: { SSH_CONNECTION: `${clientIp} 50000 ${serverIp} 2222` }, host: mockDevbox, includeUser: false, targetIp: serverIp }),
    `ssh -N -p 2222 -L 4321:${serverIp}:4321 ${mockDevbox}`,
  );
  const v6Target = ["2001", "db8", "", "1"].join(":");
  assert.equal(
    sshTunnelCommand({ port: 4321, env: { SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22", USER: "alice" }, host: "devbox", targetIp: v6Target }),
    `ssh -N -L 4321:[${v6Target}]:4321 alice@devbox`,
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
  assert.match(output, /Your story is ready\. Open in your browser:/);
  assert.match(output, /http:\/\/127\.0\.0\.1:\d+\/\?t=t[A-Za-z0-9_-]+/);
  assert.doesNotMatch(output, /ssh -N -L/);
  assert.match(output, /Stopped sharing the story\./);
});

test("over SSH from an unconfirmed tailnet IP it shows three ways to watch with t Tailscale first", posixOnly, async (t) => {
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
  const args = ["--mode", "none", "--quit-after", "Press a key.", "--transcript", transcript];
  const r = await run("python3", [join(cli, "scripts", "measure", "pty-term.py"), ...args, "--", process.execPath, entry, "--no-download", "--out-dir", out], {
    env: { ...env, SSH_CONNECTION: `${tailnetIp(100, 5, 2)} 50000 ${serverIp} 22`, WYWO_TAILSCALE_BIN: tsBin, NO_COLOR: "1" },
    timeout: 15_000,
  });
  const result = JSON.parse(r.stdout);
  assert.equal(result.exit, 0);
  const output = readFileSync(transcript, "utf8");
  assert.match(output, /Three ways to watch it from your laptop:/);
  assert.match(output, /Tailscale\s+press t to share it with your Tailscale devices only/);
  assert.match(output, /ssh -N -L \d+:127\.0\.0\.1:\d+ [^\s@]+@[^\s]+/);
  assert.match(output, /http:\/\/127\.0\.0\.1:\d+\/\?t=t[A-Za-z0-9_-]+/);
  assert.match(output, /t  Tailscale/);
  assert.doesNotMatch(output, /c  copy the card|f  open the folder/);
  assert.doesNotMatch(readFileSync(tsLog, "utf8"), /\b(serve|funnel)\b/);
});

test("without a terminal in a headless environment it prints the relay format, and --serve serves live until timeout", posixOnly, async (t) => {
  const { root, home, env } = sandbox(t);
  const entry = installCli(root);

  // 1. Headless without --serve: relay format and immediate exit
  const out1 = join(home, "headless");
  const r1 = await run(process.execPath, [entry, "--no-download", "--out-dir", out1], {
    env: { ...env, SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22" },
    timeout: 15_000,
  });
  assert.match(r1.stdout, /^while you were away: done in /);
  assert.doesNotMatch(r1.stdout, /^wywa-output-v1/m);
  assert.match(r1.stdout, /^Story   .*story\.html\n/m);
  assert.match(r1.stdout, /not opened: this machine has no browser/);
  assert.match(r1.stdout, /^Files   /m);
  assert.match(r1.stdout, /3 cards \(PNG\)/);
  assert.match(r1.stdout, /For the person you are helping:/);
  assert.doesNotMatch(r1.stdout, /http:\/\/127\.0\.0\.1:/);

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
        const m = stdout.match(/^\s+(http:\/\/127\.0\.0\.1:\d+\/\?t=\S+)$/m);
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
  assert.match(stdout, /served locally \(stops in 3 s, at \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\)/);
  assert.match(stdout, /ssh -N -L \d+:127\.0\.0\.1:\d+ [^\s@]+@[^\s]+/);
  assert.match(stdout, /^Stopped sharing the story\.$/m);

  // 3. --serve=tailnet fails cleanly when Tailscale is unavailable (never binds 0.0.0.0)
  await assert.rejects(
    run(process.execPath, [entry, "--no-download", "--serve=tailnet", "--out-dir", join(home, "no-ts")], {
      env,
      timeout: 15_000,
    }),
    (err) => err.code === 1 && /Tailscale is not running/i.test(err.stderr),
  );
});

test("--list-hosts prints Tailscale computers with you@, skips iOS/Android, and does not invoke SSH", posixOnly, async (t) => {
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
      c: { HostName: "phone", DNSName: `${tailnetHost("phone")}.`, TailscaleIPs: [tailnetIp(90, 1, 5)], OS: "iOS", Online: true },
      d: { HostName: "pixel", DNSName: `${tailnetHost("pixel")}.`, TailscaleIPs: [tailnetIp(90, 1, 6)], OS: "android", Online: true },
    },
  });
  const r = await run(process.execPath, [entry, "--list-hosts"], {
    env: { ...env, WYWO_TAILSCALE_BIN: tsBin, WYWO_SSH_CMD: fakeSsh },
    timeout: 10_000,
  });
  assert.ok(r.stdout.includes(`--host you@${macbookDns}`), r.stdout);
  assert.ok(r.stdout.includes(`--host you@${devboxDns}`), r.stdout);
  assert.doesNotMatch(r.stdout, /phone|pixel|iOS|android/i, "iOS and Android peers must be filtered out");
  assert.match(r.stdout, /Replace you with your account name on that machine\./);
  assert.equal(existsSync(sshLog), false, "--list-hosts must not invoke SSH when no SSH config exists");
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

  assert.match(mixed.stderr, /dead-box skipped: could not reach this machine over SSH/);
  assert.match(mixed.stderr, /nonode-box skipped: Node\.js 18\+ isn't installed/);
  assert.match(mixed.stderr, /wrongver-box skipped: it runs a different wywa version/);
  assert.match(mixed.stderr, /slow-box skipped: no answer in 1 s/);
  assert.match(mixed.stdout, /^while you were away: done in /);
  assert.match(mixed.stdout, /^Hosts   2 machines read, 4 skipped$/m);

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

  assert.match(classifyHostFailure({ timedOut: true, timeoutMs: 30_000 }), /no answer in 30 s/);
  assert.match(classifyHostFailure({ code: 127, err: "wywa-remote:no-node" }), /Node\.js 18\+ isn't installed/);
  assert.match(classifyHostFailure({ code: 2, err: "wywa: unknown option --export" }), /older wywa/);
  assert.match(
    classifyHostFailure({ code: 2, err: "wywa: unknown option --exact-window\nRun npx wywa --help to see the options.\n" }),
    /older wywa/,
  );
  assert.match(
    classifyHostFailure({ code: 2, err: "wywa: unknown option --future-flag\nRun npx wywa --help to see the options.\n" }),
    /unknown option --future-flag/,
  );
  assert.match(classifyHostFailure({ code: 255, err: "ssh: connect to host x port 22: Connection refused" }), /could not reach this machine over SSH/);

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

  // 2. With --link --yes in non-TTY, uploads exact same 5-slot full link payload and puts the link inside the relay summary without leaking numbers
  const outYes = join(root, "yes");
  const r = await run(process.execPath, [
    entry, "--recap", recap, "--out-dir", outYes, "--agent", "off", "--no-open", "--no-download", "--link", "--yes",
  ], { env: vars, timeout: 15_000 });

  assert.match(r.stdout, /^while you were away: done in /, r.stdout);
  assert.doesNotMatch(r.stdout, /"prompts":|"agentMinutes":|"aloneMinutes":|A full share link uploads these files:/, r.stdout);
  assert.match(r.stdout, /^Link    http:\/\/127\.0\.0\.1:\d+\/[\w-]+$/m, r.stdout);
  assert.match(r.stdout, /A share link was published \(uploading the clip, its first frame,/, r.stdout);
  assert.doesNotMatch(r.stdout, /To post or make a share link/, r.stdout);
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
      "--send-on", "p  play here", "p",
      "--send-on", "a=q,t=d", "",
      "--send-on", "Back. Press a key.", "q",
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
    const pkgCmd = remoteExportCommand({
      version: "0.2.0",
      from: "2026-03-01",
      to: "2026-03-07",
      fromMs: 1772323200000,
      toMs: 1772927999999,
      hostPackage: "~/tmp-wywa/wywa.tgz",
    });
    assert.match(pkgCmd, /exec npx -y -p "\$HOME\/"'\\''tmp-wywa\/wywa\.tgz'\\'' wywa /);
    assert.doesNotMatch(pkgCmd, /_npx/);
    assert.doesNotMatch(pkgCmd, /!/, "WYWO_HOST_PACKAGE command must stay csh-safe");
    assert.throws(
      () => remoteExportCommand({ version: "0.2.0", from: "2026-03-01", to: "2026-03-07", hostPackage: "bad\nline" }),
      /WYWO_HOST_PACKAGE/,
    );
    assert.throws(
      () => remoteExportCommand({ version: "0.2.0", from: "2026-03-01", to: "2026-03-07", hostPackage: "bad!pkg" }),
      /WYWO_HOST_PACKAGE/,
    );
    for (const bad of ["~/it's/wywa.tgz", "C:\\pkgs\\wywa.tgz"]) {
      assert.throws(
        () => remoteExportCommand({ version: "0.2.0", from: "2026-03-01", to: "2026-03-07", hostPackage: bad }),
        /WYWO_HOST_PACKAGE must be .* without control characters, !, ' or \\/,
        `${bad} must be refused: it needs escapes fish reads differently`,
      );
    }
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
    assert.match(res.stderr, /wywa: stale-box skipped:/i, "#6: stale-box must be reported as skipped");
    assert.match(res.stderr, /wywa: badmodel-box skipped:/i, "#6: badmodel-box must be caught by per-host validation and skipped");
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
    const { HELP, HELP_ALL } = await import("../lib/args.js");
    assert.match(HELP, /--tz\s+ZONE/, "HELP must list --tz ZONE");
    assert.match(HELP_ALL, /--tz\s+IANA/, "HELP_ALL must list --tz IANA");
    assert.doesNotMatch(HELP, /--exact-window/, "HELP must not expose internal --exact-window flag");
    assert.doesNotMatch(HELP_ALL, /--exact-window/, "HELP_ALL must not expose internal --exact-window flag");
    assert.doesNotMatch(HELP, /WYWO_HOST_PACKAGE/, "HELP must not expose test-only WYWO_HOST_PACKAGE");
    assert.doesNotMatch(HELP_ALL, /WYWO_HOST_PACKAGE/, "HELP_ALL must not expose test-only WYWO_HOST_PACKAGE");
    assert.throws(
      () => parseArgs(["--export", "-", "--exact-window"]),
      UsageError,
      "--exact-window must require --from-ms and --to-ms",
    );
    assert.equal(
      parseArgs(["--export", "-", "--from-ms", "1772323200000", "--to-ms", "1772927999999", "--exact-window"]).exactWindow,
      true,
    );
  });
});

test("0.2.1 SSH export options clear user forwards, RemoteCommand, RequestTTY and ForwardX11 without breaking batch/interactive flags", posixOnly, async (t) => {
  const batchArgs = buildSshExportArgs({ host: "devbox", cmd: "sh -c 'true'", batch: true });
  assert.ok(batchArgs.includes("-C"));
  assert.ok(batchArgs.includes("-n"));
  assert.ok(batchArgs.includes("ClearAllForwardings=yes"));
  assert.ok(batchArgs.includes("RemoteCommand=none"));
  assert.ok(batchArgs.includes("RequestTTY=no"));
  assert.ok(batchArgs.includes("ForwardX11=no"));
  assert.ok(batchArgs.includes("ConnectTimeout=15"));
  assert.ok(batchArgs.includes("BatchMode=yes"));

  const interactiveArgs = buildSshExportArgs({ host: "devbox", cmd: "sh -c 'true'", batch: false });
  assert.ok(interactiveArgs.includes("-C"));
  assert.ok(interactiveArgs.includes("-n"), "interactive retry must keep -n so stdin never goes to remote command");
  assert.equal(interactiveArgs.includes("BatchMode=yes"), false, "interactive retry must not enable BatchMode");
  assert.ok(interactiveArgs.includes("BatchMode=no"));
  assert.ok(interactiveArgs.includes("ClearAllForwardings=yes"));

  // S3: streaming stderr sanitizer strips OSC 52, title, CSI, and split escape sequences while keeping printable text and newlines
  const san = createInteractiveStderrSanitizer();
  const part1 = san.push(Buffer.from("Host notice\n\x1b]52;c;SGVs"));
  const part2 = san.push(Buffer.from("bG8=\x07\x1b]0;evil-title\x07\x1b[2J\x1b[31mEnter passphrase: "));
  const part3 = san.flush();
  assert.equal(part1 + part2 + part3, "Host notice\nEnter passphrase: ");
  assert.ok(interactiveArgs.includes("RemoteCommand=none"));
  assert.ok(interactiveArgs.includes("RequestTTY=no"));
  assert.ok(interactiveArgs.includes("ForwardX11=no"));
  assert.ok(interactiveArgs.includes("ConnectTimeout=15"));

  const { root, env } = sandbox(t);
  const argsLog = join(root, "ssh-args.log");
  const fakeSsh = join(root, "fake-ssh-args");
  writeFileSync(fakeSsh, `#!/bin/sh
printf '%s\\n' "$@" > "${argsLog}"
echo '{"schema":1,"saltCheck":"0123456789abcdef","sessions":[],"history":[]}'
`, { mode: 0o755 });

  const outFile = join(root, "exp.json");
  const res = await fetchHostExport({
    host: "devbox",
    version: "0.2.1",
    from: "2026-01-01",
    to: "2026-01-07",
    outFile,
    env: { ...env, WYWO_SSH_CMD: fakeSsh },
    timeoutMs: 5_000,
  });
  assert.equal(res.ok, true, res.reason);
  const recorded = readFileSync(argsLog, "utf8").trim().split("\n");
  for (const required of ["ClearAllForwardings=yes", "RemoteCommand=none", "RequestTTY=no", "ForwardX11=no", "ConnectTimeout=15", "BatchMode=yes", "-C", "-n"]) {
    assert.ok(recorded.includes(required), `expected ${required} in ssh args: ${JSON.stringify(recorded)}`);
  }

  // Verify real OpenSSH `-G` clears LocalForward, RemoteCommand, RequestTTY, ForwardX11 from a temp config
  if (spawnSync("ssh", ["-V"]).status === 0) {
    const cfgPath = join(root, "ssh_config");
    writeFileSync(cfgPath, [
      "Host devbox",
      "  HostName 192.0.2.10",
      "  LocalForward 8080 127.0.0.1:8080",
      "  RemoteForward 9090 127.0.0.1:9090",
      "  DynamicForward 1080",
      "  RemoteCommand tmux attach",
      "  RequestTTY force",
      "  ForwardX11 yes",
      "  BatchMode yes",
    ].join("\n") + "\n");
    const check = spawnSync("ssh", [
      "-F", cfgPath, "-G",
      "-o", "ClearAllForwardings=yes",
      "-o", "RemoteCommand=none",
      "-o", "RequestTTY=no",
      "-o", "ForwardX11=no",
      "-o", "BatchMode=no",
      "--", "devbox",
    ], { encoding: "utf8", timeout: 5_000 });
    assert.equal(check.status, 0, check.stderr);
    assert.match(check.stdout, /^clearallforwardings yes$/m);
    assert.match(check.stdout, /^requesttty false$/m);
    assert.match(check.stdout, /^forwardx11 no$/m);
    assert.match(check.stdout, /^batchmode no$/m);
    assert.doesNotMatch(check.stdout, /^localforward /m);
    assert.doesNotMatch(check.stdout, /^remoteforward /m);
    assert.doesNotMatch(check.stdout, /^dynamicforward /m);
    assert.doesNotMatch(check.stdout, /^remotecommand /m);
  }
});

test("0.2.1 SSH failure classifier and CLI non-TTY skip output emit targeted hints without leaking control chars or retrying", posixOnly, async (t) => {
  const auth = diagnoseHostFailure({
    code: 255,
    err: "alice@devbox: Permission denied (publickey,password).",
    host: "devbox",
    sshUser: "alice",
  });
  assert.equal(auth.kind, "auth-denied");
  assert.equal(auth.retryable, true);
  assert.equal(auth.reason, "SSH didn't accept your key");
  assert.match(auth.hint, /SSH tried user alice/);
  assert.match(auth.hint, /npx wywa --host you@devbox/);
  assert.match(auth.hint, /run ssh-add first/);

  const authWithUser = diagnoseHostFailure({
    code: 255,
    err: "Permission denied (publickey).",
    host: "bob@devbox",
    sshUser: "bob",
  });
  assert.match(authWithUser.hint, /SSH tried user bob/);
  assert.match(authWithUser.hint, /npx wywa --host you@devbox/);
  assert.match(authWithUser.hint, /Try ssh bob@devbox once/);

  const authSshUri = diagnoseHostFailure({
    code: 255,
    err: "Permission denied (publickey).",
    host: "ssh://bob@[2001:db8::1]:2222",
    sshUser: "bob",
  });
  assert.equal(authSshUri.kind, "auth-denied");
  assert.match(authSshUri.hint, /npx wywa --host ssh:\/\/you@\[2001:db8::1\]:2222/);

  const badOpt = diagnoseHostFailure({
    code: 255,
    err: "command-line line 0: Bad configuration option: remotecommand\n",
    host: "devbox",
  });
  assert.equal(badOpt.kind, "ssh-config");
  assert.equal(badOpt.retryable, false);
  assert.match(badOpt.rawReason, /Bad configuration option: remotecommand/i);
  assert.match(badOpt.hint, /OpenSSH 7\.6/i);

  const unknownKey = diagnoseHostFailure({
    code: 255,
    err: "Host key verification failed.\n",
    host: "devbox",
  });
  assert.equal(unknownKey.kind, "host-key-unknown");
  assert.equal(unknownKey.retryable, true);
  assert.equal(unknownKey.reason, "SSH hasn't met this machine yet");
  assert.equal(unknownKey.hint, "Run ssh devbox once and accept it.");

  const changedKey = diagnoseHostFailure({
    code: 255,
    err: "@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\n@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\nHost key verification failed.\n",
    host: "devbox",
  });
  assert.equal(changedKey.kind, "host-key-changed");
  assert.equal(changedKey.retryable, false);
  assert.equal(changedKey.reason, "this machine's SSH key changed");
  assert.match(changedKey.hint, /Check the machine before trusting it/i);
  assert.doesNotMatch(changedKey.hint, /StrictHostKeyChecking|Run ssh/i);

  const unresolved = diagnoseHostFailure({
    code: 255,
    err: "ssh: Could not resolve hostname ghostbox: nodename nor servname provided, or not known",
    host: "ghostbox",
  });
  assert.equal(unresolved.kind, "unresolved");
  assert.equal(unresolved.retryable, false);
  assert.equal(unresolved.reason, "no machine answers to that name");
  assert.match(unresolved.hint, /Check it with ssh ghostbox.*npx wywa --list-hosts/);

  for (const err of ["wywa-remote:no-node", "sh: 1: npx: not found"]) {
    const noNode = diagnoseHostFailure({ code: 127, err, host: "oldbox" });
    assert.equal(noNode.kind, "no-node");
    assert.equal(noNode.retryable, false);
    assert.equal(noNode.reason, "Node.js 18+ isn't installed there");
    assert.equal(noNode.hint, "Install Node.js 18+ on that machine.");
  }

  // End-to-end non-TTY CLI test: hints printed on stderr, auth/host-key NOT retried without a TTY
  const { root, env } = sandbox(t);
  const entry = installCli(root);
  const sshLog = join(root, "nontty-ssh.log");
  const fakeSsh = join(root, "fake-ssh-hints");
  writeFileSync(fakeSsh, `#!/bin/sh
if [ "$1" = "-G" ]; then
  shift
  [ "$1" = "--" ] && shift
  host="$1"
  printf 'G %s\\n' "$host" >> "${sshLog}"
  echo "user localalice"
  echo "hostname $host"
  exit 0
fi
batch=no
for arg in "$@"; do
  [ "$arg" = "BatchMode=yes" ] && batch=yes
done
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--" ]; then shift; break; fi
  shift
done
host="$1"
printf 'RUN batch=%s host=%s\\n' "$batch" "$host" >> "${sshLog}"
case "$host" in
  auth-box)
    echo "Permission denied (publickey)." >&2
    exit 255 ;;
  unknown-key-box)
    echo "Host key verification failed." >&2
    exit 255 ;;
  changed-key-box)
    echo "WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!" >&2
    echo "Host key verification failed." >&2
    exit 255 ;;
  missing-dns-box)
    echo "ssh: Could not resolve hostname missing-dns-box: nodename nor servname provided, or not known" >&2
    exit 255 ;;
  no-npx-box)
    echo "sh: 1: npx: not found" >&2
    exit 127 ;;
esac
`, { mode: 0o755 });

  const outDir = join(root, "out-hints");
  const res = await run(process.execPath, [
    entry, "--no-open", "--no-download",
    "--host", "auth-box",
    "--host", "unknown-key-box",
    "--host", "changed-key-box",
    "--host", "missing-dns-box",
    "--host", "no-npx-box",
    "--out-dir", outDir,
  ], {
    env: { ...env, WYWO_SSH_CMD: fakeSsh },
    timeout: 15_000,
  });

  assert.match(res.stderr, /wywa: auth-box skipped: SSH didn't accept your key/);
  assert.match(res.stderr, /SSH tried user localalice\. Try ssh auth-box once\. If it asks for a passphrase, run ssh-add first, or use npx wywa --host you@auth-box\./);
  assert.doesNotMatch(res.stderr, /\bhint:/i, "0.3.0 removes the hint: prefix");
  assert.match(res.stderr, /wywa: unknown-key-box skipped: SSH hasn't met this machine yet/);
  assert.match(res.stderr, /Run ssh unknown-key-box once and accept it\./);
  assert.match(res.stderr, /wywa: changed-key-box skipped: this machine's SSH key changed/);
  assert.match(res.stderr, /Check the machine before trusting it/);
  assert.match(res.stderr, /wywa: missing-dns-box skipped: no machine answers to that name/);
  assert.match(res.stderr, /Check it with ssh missing-dns-box.*npx wywa --list-hosts/);
  assert.match(res.stderr, /wywa: no-npx-box skipped: Node\.js 18\+ isn't installed there/);
  assert.match(res.stderr, /Install Node\.js 18\+ on that machine\./);

  const calls = readFileSync(sshLog, "utf8").trim().split("\n");
  const runCalls = calls.filter((l) => l.startsWith("RUN "));
  assert.equal(runCalls.length, 5, `non-TTY must never retry interactively: ${JSON.stringify(calls)}`);
  assert.ok(runCalls.every((l) => l.includes("batch=yes")), `every non-TTY call must use BatchMode=yes: ${JSON.stringify(runCalls)}`);
});

test("0.2.1 --list-hosts resolves SSH config aliases via local ssh -G, handles Include and globs, and falls back on budget timeout", posixOnly, async (t) => {
  const { root, home, env } = sandbox(t);
  const entry = installCli(root);

  const sshDir = join(home, ".ssh");
  const confD = join(sshDir, "config.d");
  mkdirSync(confD, { recursive: true });
  writeFileSync(join(sshDir, "config"), [
    "# comment line",
    "Include config.d/*.conf",
    "Host *",
    "  ServerAliveInterval 60",
    "Host !excluded-host workbox",
    "  User alice",
    "Host *.wildcard.example",
    "  User nobody",
    "Host gpu-node",
    "  User bob",
  ].join("\n") + "\n");
  writeFileSync(join(confD, "extra.conf"), [
    "Host build-alias",
    "  User ci",
  ].join("\n") + "\n");

  const parsedAliases = readSshConfigAliases(home);
  assert.deepEqual(parsedAliases, ["build-alias", "workbox", "gpu-node"], "must follow Include globs and skip wildcards/negations");

  const peerADns = tailnetHost("devbox");
  const peerBIp = tailnetIp(90, 2, 10);
  const peerBDns = tailnetHost("gpubox");
  const peerCDns = tailnetHost("buildbox");
  const peerDDns = tailnetHost("otherbox");

  const sshLog = join(root, "list-ssh.log");
  const fakeSsh = join(root, "fake-ssh-g");
  writeFileSync(fakeSsh, `#!/bin/sh
printf '%s\\n' "$*" >> "${sshLog}"
if [ "$1" != "-G" ]; then
  echo "FORBIDDEN non -G ssh call: $*" >&2
  exit 99
fi
shift
[ "$1" = "--" ] && shift
case "$1" in
  workbox)
    echo "user alice"
    echo "hostname ${peerADns}" ;;
  gpu-node)
    echo "user bob"
    echo "hostname ${peerBIp}" ;;
  build-alias)
    echo "user ci"
    echo "hostname buildbox" ;;
  *)
    echo "user local"
    echo "hostname $1" ;;
esac
`, { mode: 0o755 });

  const tsBin = makeMockTailscale(root, {
    peers: {
      a: { HostName: "devbox", DNSName: `${peerADns}.`, TailscaleIPs: [tailnetIp(90, 2, 9)], OS: "linux", Online: true },
      b: { HostName: "gpubox", DNSName: `${peerBDns}.`, TailscaleIPs: [peerBIp], OS: "linux", Online: true },
      c: { HostName: "buildbox", DNSName: `${peerCDns}.`, TailscaleIPs: [tailnetIp(90, 2, 11)], OS: "macOS", Online: true },
      d: { HostName: "otherbox", DNSName: `${peerDDns}.`, TailscaleIPs: [tailnetIp(90, 2, 12)], OS: "linux", Online: false },
    },
  });

  const r = await run(process.execPath, [entry, "--list-hosts"], {
    env: { ...env, WYWO_TAILSCALE_BIN: tsBin, WYWO_SSH_CMD: fakeSsh },
    timeout: 10_000,
  });
  assert.match(r.stdout, /online\s+build-alias\s+macOS\s+npx wywa --host build-alias/);
  assert.match(r.stdout, /workbox\s+Linux\s+npx wywa --host workbox/);
  assert.match(r.stdout, /gpu-node\s+Linux\s+npx wywa --host gpu-node/);
  assert.match(r.stdout, /offline\s+otherbox\s+Linux/);
  assert.match(r.stdout, /Names from ~\/\.ssh\/config are used where one matches\./);

  const calls = readFileSync(sshLog, "utf8").trim().split("\n");
  assert.ok(calls.every((line) => line.startsWith("-G -- ")), `every --list-hosts ssh call must be read-only -G: ${JSON.stringify(calls)}`);
  assert.ok(!calls.some((line) => line.includes("*") || line.includes("excluded-host")), `must skip wildcards and negated hosts: ${JSON.stringify(calls)}`);

  // When all peers match SSH config aliases, no you@ or footer line is printed
  const tsAllMatched = makeMockTailscale(join(root, "ts-all"), {
    peers: {
      a: { HostName: "devbox", DNSName: `${peerADns}.`, TailscaleIPs: [tailnetIp(90, 2, 9)], OS: "linux", Online: true },
    },
  });
  const rAll = await run(process.execPath, [entry, "--list-hosts"], {
    env: { ...env, WYWO_TAILSCALE_BIN: tsAllMatched, WYWO_SSH_CMD: fakeSsh },
    timeout: 10_000,
  });
  assert.match(rAll.stdout, /online\s+workbox\s+Linux\s+npx wywa --host workbox/);
  assert.doesNotMatch(rAll.stdout, /you@/);
  assert.doesNotMatch(rAll.stdout, /Replace you/);

  // Budget timeout falls back cleanly without hanging
  const slowSsh = join(root, "slow-ssh-g");
  writeFileSync(slowSsh, `#!/bin/sh\nsleep 5\necho "hostname ${peerADns}"\n`, { mode: 0o755 });
  const t0 = Date.now();
  const timedOutMatches = await matchSshAliasesToPeers(
    [{ hostName: "devbox", dnsName: peerADns, ips: [tailnetIp(90, 2, 9)] }],
    { home, env: { ...env, WYWO_SSH_CMD: slowSsh }, budgetMs: 200 },
  );
  const elapsed = Date.now() - t0;
  assert.equal(timedOutMatches.size, 0, "slow ssh -G past budget must fall back to empty match map");
  assert.ok(elapsed < 1500, `budget fallback took too long (${elapsed} ms)`);
});

test("0.2.1 TTY --host retries auth and unknown host-key failures sequentially in the foreground, skips non-retryable hosts, and preserves terminal after", posixOnly, async (t) => {
  if (spawnSync("python3", ["-c", "import pty"]).status !== 0) return t.skip("python3 pty module unavailable");
  const { root, home, env } = sandbox(t);
  const entry = installCli(root);
  const sshLog = join(root, "pty-ssh.log");
  const activeLock = join(root, "interactive.lock");
  const overlapMarker = join(root, "overlap.err");
  const fakeSsh = join(root, "fake-ssh-pty");

  writeFileSync(fakeSsh, `#!/bin/sh
if [ "$1" = "-G" ]; then
  shift
  [ "$1" = "--" ] && shift
  echo "user localalice"
  echo "hostname $1"
  exit 0
fi
batch=no
for arg in "$@"; do
  [ "$arg" = "BatchMode=yes" ] && batch=yes
done
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--" ]; then shift; break; fi
  shift
done
host="$1"
printf 'START batch=%s host=%s\\n' "$batch" "$host" >> "${sshLog}"

if [ "$batch" = "no" ]; then
  if ! mkdir "${activeLock}" 2>/dev/null; then
    echo "OVERLAP:$host" >> "${overlapMarker}"
  fi
fi

finish() {
  if [ "$batch" = "no" ]; then rmdir "${activeLock}" 2>/dev/null || true; fi
  printf 'END batch=%s host=%s rc=%s\\n' "$batch" "$host" "$1" >> "${sshLog}"
  exit "$1"
}

case "$host" in
  batch-box)
    echo '{"schema":1,"saltCheck":"0123456789abcdef","sessions":[],"history":[]}'
    finish 0 ;;
  dead-box)
    echo "ssh: connect to host dead-box port 22: Connection refused" >&2
    finish 255 ;;
  changed-box)
    echo "WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!" >&2
    echo "Host key verification failed." >&2
    finish 255 ;;
  pass-box)
    if [ "$batch" = "yes" ]; then
      echo "Permission denied (publickey)." >&2
      finish 255
    fi
    printf 'Enter passphrase for pass-box: ' >&2
    IFS= read -r pw </dev/tty
    if [ "$pw" = "open-sesame" ]; then
      echo '{"schema":1,"saltCheck":"0123456789abcdef","sessions":[],"history":[]}'
      finish 0
    fi
    echo "Permission denied (publickey)." >&2
    finish 255 ;;
  trust-box)
    if [ "$batch" = "yes" ]; then
      echo "Host key verification failed." >&2
      finish 255
    fi
    printf 'Trust host key for trust-box (yes/no)? ' >&2
    IFS= read -r ans </dev/tty
    if [ "$ans" = "yes" ]; then
      echo '{"schema":1,"saltCheck":"0123456789abcdef","sessions":[],"history":[]}'
      finish 0
    fi
    echo "Host key verification failed." >&2
    finish 255 ;;
  bad-auth-box)
    if [ "$batch" = "yes" ]; then
      echo "Permission denied (publickey,password)." >&2
      finish 255
    fi
    printf '\\033]52;c;SGVsbG8=\\007\\033[2JPassword for bad-auth-box: ' >&2
    IFS= read -r _ </dev/tty
    echo "Permission denied (publickey,password)." >&2
    finish 255 ;;
esac
`, { mode: 0o755 });

  const outDir = join(home, "out-pty");
  const transcript = join(root, "pty-retry.txt");
  const ptyArgs = [
    "--mode", "none",
    "--send-on", "Enter passphrase for pass-box:", "open-sesame\n",
    "--send-on", "Trust host key for trust-box (yes/no)?", "yes\n",
    "--send-on", "Password for bad-auth-box:", "wrong\n",
    "--send-on", "What did yours run", "q",
    "--transcript", transcript,
    "--timeout", "15",
  ];
  const r = await run("python3", [
    join(cli, "scripts", "measure", "pty-term.py"),
    ...ptyArgs,
    "--",
    process.execPath, entry,
    "--no-open", "--no-download",
    "--host", "batch-box",
    "--host", "pass-box",
    "--host", "trust-box",
    "--host", "bad-auth-box",
    "--host", "dead-box",
    "--host", "changed-box",
    "--out-dir", outDir,
  ], {
    env: { ...env, WYWO_SSH_CMD: fakeSsh, NO_COLOR: "1" },
    timeout: 20_000,
  });

  const stats = JSON.parse(r.stdout);
  assert.equal(stats.exit, 0, readFileSync(transcript, "utf8"));
  assert.equal(stats.canonicalInput, true, "terminal must return to canonical mode on exit");
  assert.equal(existsSync(overlapMarker), false, "interactive retries must run sequentially one host at a time");

  const logLines = readFileSync(sshLog, "utf8").trim().split("\n");
  const interactiveStarts = logLines.filter((l) => l.startsWith("START batch=no "));
  assert.deepEqual(
    interactiveStarts,
    ["START batch=no host=pass-box", "START batch=no host=trust-box", "START batch=no host=bad-auth-box"],
    `only auth/unknown-key hosts may retry interactively, in order: ${JSON.stringify(logLines)}`,
  );
  // Confirm non-retryable hosts were never retried
  assert.equal(logLines.filter((l) => l.includes("host=dead-box") && l.startsWith("START")).length, 1);
  assert.equal(logLines.filter((l) => l.includes("host=changed-box") && l.startsWith("START")).length, 1);
  assert.equal(logLines.filter((l) => l.includes("host=batch-box") && l.startsWith("START")).length, 1);

  const output = readFileSync(transcript, "utf8");
  assert.match(output, /batch-box\s+read \(/, output);
  assert.match(output, /pass-box\s+read \(/, output);
  assert.match(output, /trust-box\s+read \(/, output);
  assert.match(output, /SSH needs you to answer a question \(one host at a time\):/, output);
  assert.match(output, /dead-box\s+skipped: could not reach this machine over SSH/, output);
  assert.match(output, /changed-box\s+skipped: this machine's SSH key changed/, output);
  assert.match(output, /bad-auth-box\s+skipped: SSH didn't accept your key/, output);
  assert.match(output, /SSH tried user localalice\. Try ssh bad-auth-box once\.[\s\S]*npx wywa --host you@bad-auth-box/, output);
  assert.match(output, /Check the machine before trusting it/, output);
  assert.doesNotMatch(output, /\bhint:/i, output);
  assert.doesNotMatch(output, /pass-box\s+skipped:/, output);
  assert.doesNotMatch(output, /trust-box\s+skipped:/, output);
  assert.equal(output.includes("\x1b]52;"), false, "interactive retry stderr must strip OSC 52 escapes");
  assert.equal(output.includes("\x1b[2J"), false, "interactive retry stderr must strip CSI screen clear escapes");
});

test("0.2.1 Ctrl-C during foreground SSH prompt exits 130, cleans up host temp dir, stops remaining hosts, and restores terminal", posixOnly, async (t) => {
  if (spawnSync("python3", ["-c", "import pty"]).status !== 0) return t.skip("python3 pty module unavailable");
  const { root, home, env } = sandbox(t);
  const entry = installCli(root);
  const isolatedTmp = join(root, "tmp-ctrlc");
  mkdirSync(isolatedTmp);
  const sshLog = join(root, "ctrlc-ssh.log");
  const fakeSsh = join(root, "fake-ssh-ctrlc");

  writeFileSync(fakeSsh, `#!/bin/sh
batch=no
for arg in "$@"; do
  [ "$arg" = "BatchMode=yes" ] && batch=yes
done
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--" ]; then shift; break; fi
  shift
done
host="$1"
printf 'batch=%s host=%s\\n' "$batch" "$host" >> "${sshLog}"
if [ "$batch" = "yes" ]; then
  echo "Permission denied (publickey)." >&2
  exit 255
fi
stty -echo </dev/tty 2>/dev/null || true
printf 'Enter passphrase for %s: ' "$host" >&2
sleep 30
`, { mode: 0o755 });

  const transcript = join(root, "ctrlc.txt");
  const r = await run("python3", [
    join(cli, "scripts", "measure", "pty-term.py"),
    "--mode", "none",
    "--send-on", "Enter passphrase for first-box:", "ctrl-c",
    "--transcript", transcript,
    "--timeout", "15",
    "--",
    process.execPath, entry,
    "--no-open", "--no-download",
    "--host", "first-box",
    "--host", "second-box",
    "--out-dir", join(home, "out-ctrlc"),
  ], {
    env: { ...env, TMPDIR: isolatedTmp, WYWO_SSH_CMD: fakeSsh, NO_COLOR: "1" },
    timeout: 20_000,
  });

  const stats = JSON.parse(r.stdout);
  assert.equal(stats.exit, 130, `Ctrl-C during prompt must exit 130; transcript=${readFileSync(transcript, "utf8")}`);
  assert.equal(stats.canonicalInput, true, "canonical mode must be restored after Ctrl-C");

  const output = readFileSync(transcript, "utf8");
  assert.match(output, /Stopped before the scan finished\. Nothing was written or sent\./, output);
  const logLines = readFileSync(sshLog, "utf8").trim().split("\n");
  assert.equal(logLines.includes("batch=no host=second-box"), false, `must not prompt second host after Ctrl-C: ${JSON.stringify(logLines)}`);
  const leftovers = readdirSync(isolatedTmp).filter((name) => name.startsWith("wywo-hosts-"));
  assert.deepEqual(leftovers, [], `host temp dir must be cleaned up on Ctrl-C: ${JSON.stringify(leftovers)}`);
});

test("0.2.1 foreground interactive SSH retry turns raw mode off during the prompt and restores raw mode after", posixOnly, async (t) => {
  if (spawnSync("python3", ["-c", "import pty"]).status !== 0) return t.skip("python3 pty module unavailable");
  const { root, env } = sandbox(t);
  const fakeSsh = join(root, "fake-ssh-raw");
  const driver = join(root, "raw-driver.mjs");
  const reportFile = join(root, "raw-report.json");
  const hostTmp = join(root, "host-tmp");
  mkdirSync(hostTmp);

  writeFileSync(fakeSsh, `#!/bin/sh
batch=no
for arg in "$@"; do
  [ "$arg" = "BatchMode=yes" ] && batch=yes
done
if [ "$batch" = "yes" ]; then
  echo "Permission denied (publickey)." >&2
  exit 255
fi
# Check whether canonical mode (ICANON, i.e. raw mode OFF) is active on the controlling TTY during the prompt
mode=$(python3 -c 'import termios; fd=open("/dev/tty"); print("cooked" if termios.tcgetattr(fd)[3] & termios.ICANON else "raw")')
printf 'PROMPT_MODE=%s\\n' "$mode" >&2
IFS= read -r line </dev/tty
echo '{"schema":1,"saltCheck":"0123456789abcdef","sessions":[],"history":[]}'
`, { mode: 0o755 });

  writeFileSync(driver, `
import { writeFileSync } from "node:fs";
import { fetchAllHosts } from ${JSON.stringify(join(cli, "lib", "hosts.js"))};
import { saveStty, withForegroundInput } from ${JSON.stringify(join(cli, "lib", "term.js"))};

process.stdin.setRawMode(true);
const before = process.stdin.isRaw;
let duringNodeIsRaw = null;
const res = await fetchAllHosts({
  hosts: ["devbox"],
  version: "0.2.1",
  from: "2026-01-01",
  to: "2026-01-07",
  tempDir: ${JSON.stringify(hostTmp)},
  env: { ...process.env, WYWO_SSH_CMD: ${JSON.stringify(fakeSsh)} },
  interactive: true,
  runInteractive: (fn) => withForegroundInput(async () => {
    duringNodeIsRaw = process.stdin.isRaw;
    const restore = saveStty();
    try { return await fn(); } finally { restore(); }
  }),
});
const after = process.stdin.isRaw;
process.stdin.setRawMode(false);
writeFileSync(${JSON.stringify(reportFile)}, JSON.stringify({ before, duringNodeIsRaw, after, ok: res.importFiles.length === 1 }));
process.exit(0);
`);

  const transcript = join(root, "raw-mode.txt");
  const r = await run("python3", [
    join(cli, "scripts", "measure", "pty-term.py"),
    "--mode", "none",
    "--send-on", "PROMPT_MODE=cooked", "ok\n",
    "--transcript", transcript,
    "--timeout", "10",
    "--",
    process.execPath, driver,
  ], { env, timeout: 15_000 });

  const stats = JSON.parse(r.stdout);
  assert.equal(stats.exit, 0, readFileSync(transcript, "utf8"));
  const report = JSON.parse(readFileSync(reportFile, "utf8"));
  assert.deepEqual(report, { before: true, duringNodeIsRaw: false, after: true, ok: true });
});

test("0.2.1 multi-machine summary reports wall time and this-machine vs other-machines split", posixOnly, async (t) => {
  const { root, home, env } = sandbox(t);
  const entry = installCli(root);
  const fakeSsh = join(root, "fake-ssh-time");
  writeFileSync(fakeSsh, `#!/bin/sh
sleep 0.15
echo '{"schema":1,"saltCheck":"0123456789abcdef","sessions":[],"history":[]}'
`, { mode: 0o755 });

  const one = await run(process.execPath, [
    entry, "--no-open", "--no-download", "--numbers",
    "--host", "devbox", "--out-dir", join(home, "out-one"),
  ], { env: { ...env, WYWO_SSH_CMD: fakeSsh }, timeout: 15_000 });
  assert.match(one.stdout, /read in \d+(?:\.\d)? (?:ms|s) \(this machine \d+(?:\.\d)? (?:ms|s), other machine \d+(?:\.\d)? (?:ms|s)\)/, one.stdout);

  const two = await run(process.execPath, [
    entry, "--no-open", "--no-download", "--numbers",
    "--host", "devbox", "--host", "buildbox", "--out-dir", join(home, "out-two"),
  ], { env: { ...env, WYWO_SSH_CMD: fakeSsh }, timeout: 15_000 });
  assert.match(two.stdout, /read in \d+(?:\.\d)? (?:ms|s) \(this machine \d+(?:\.\d)? (?:ms|s), other machines \d+(?:\.\d)? (?:ms|s)\)/, two.stdout);

  // Overlapping local scan and remote host fetch report real wall time, never their sum.
  const rootOverlap = join(root, "overlap-time");
  mkdirSync(rootOverlap, { recursive: true });
  const slowEngine = join(rootOverlap, "wrapped-slow");
  writeFileSync(slowEngine, `#!/bin/sh
if [ "$1" = "bounds" ]; then
  echo '{"fromMs":1767225600000,"toMs":1798761599999}'
  exit 0
fi
sleep 0.35
cat >/dev/null
echo 'local-scan-ms: 350' >&2
echo '{"schema":1,"period":{"from":"2026-01-01","to":"2026-12-31","tz":"UTC"},"totals":{"prompts":5,"sessions":2,"active_days":2,"longest_afk_min":30,"longest_run_min":30,"peak_parallel":1,"parallel_min":0,"solo_min":20,"agent_min":40,"wall_min":40,"human_min":5,"tool_calls":12},"constellation":{"kind":"steadier","headline":"Steadier","sub":"Sub"},"hours":[0,0,0,0,0,0,0,0,0,1,1,0,0,0,0,0,0,0,0,0,0,0,0,0],"days":[],"projects":[{"label":"Atlas","sessions":2,"agent_min":40}],"sources":[{"name":"claude","sessions":2,"prompts":5,"agent_min":40}],"engine":{"version":"0.2.1","scanMs":400,"homesFound":1,"machines":2}}'
`, { mode: 0o755 });
  const slowSsh = join(rootOverlap, "fake-ssh-slow");
  writeFileSync(slowSsh, `#!/bin/sh
sleep 0.35
echo '{"schema":1,"saltCheck":"0123456789abcdef","sessions":[],"history":[]}'
`, { mode: 0o755 });
  const entryOverlap = installCli(rootOverlap, { engineBin: slowEngine });
  const overlapRes = await run(process.execPath, [
    entryOverlap, "--no-open", "--no-download", "--numbers",
    "--host", "devbox", "--out-dir", join(home, "out-overlap-time"),
  ], { env: { ...env, WYWO_SSH_CMD: slowSsh }, timeout: 15_000 });
  const m = overlapRes.stdout.match(/read in (\d+(?:\.\d)?) (ms|s) \(this machine (\d+(?:\.\d)?) (ms|s), other machine (\d+(?:\.\d)?) (ms|s)\)/);
  assert.ok(m, overlapRes.stdout);
  const toMs = (val, unit) => (unit === "s" ? Number(val) * 1000 : Number(val));
  const wallMs = toMs(m[1], m[2]);
  const localMs = toMs(m[3], m[4]);
  const hostMs = toMs(m[5], m[6]);
  assert.ok(localMs >= 300 && localMs <= 450, `expected local scan ~350ms, got ${localMs}ms (${m[0]})`);
  assert.ok(hostMs >= 300, `expected remote host >=300ms, got ${hostMs}ms (${m[0]})`);
  assert.ok(wallMs < localMs + hostMs - 100, `expected overlapped wall time (${wallMs}ms) well below sum (${localMs + hostMs}ms): ${m[0]}`);
});

test("0.3.0 no-TTY relay format replaces wywa-output-v1 with actionable Tailscale, tunnel, and stops_at details", posixOnly, async (t) => {
  const { root, home, env } = sandbox(t);
  const entry = installCli(root);
  const devboxDns = tailnetHost("devbox");
  const serverIp = tailnetIp(100, 6, 9);
  const tsBin = makeMockTailscale(join(root, "tsbin"), {
    ip: serverIp,
    dnsName: `${devboxDns}.`,
    hostName: "devbox",
  });

  // 1. Headless without --serve (with Tailscale running)
  const h1 = await run(process.execPath, [entry, "--no-download", "--out-dir", join(home, "h1")], {
    env: { ...env, SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22", WYWO_TAILSCALE_BIN: tsBin },
    timeout: 15_000,
  });
  assert.match(h1.stdout, /^while you were away: done in /);
  assert.doesNotMatch(h1.stdout, /^wywa-output-v1/m);
  assert.match(h1.stdout, /--serve=tailnet/, h1.stdout);
  assert.match(h1.stdout, /scp [^\s@]+@[^\s:]+:h1\/story\.html \./, h1.stdout);

  // 2. Loopback --serve over SSH with Tailscale running
  const h2 = await run(process.execPath, [entry, "--no-download", "--serve", "--serve-timeout", "1", "--out-dir", join(home, "h2")], {
    env: { ...env, SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22", WYWO_TAILSCALE_BIN: tsBin },
    timeout: 15_000,
  });
  assert.match(h2.stdout, /served locally \(stops in 1 s, at \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\)/, h2.stdout);
  assert.match(h2.stdout, /ssh -N -L \d+:127\.0\.0\.1:\d+ [^\s@]+@[^\s]+/, h2.stdout);
  assert.match(h2.stdout, /http:\/\/127\.0\.0\.1:\d+\/\?t=/, h2.stdout);
  assert.match(h2.stdout, /^Stopped sharing the story\.$/m, h2.stdout);
});

test("0.2.1 no-TTY --serve stops and releases lock when stdout pipe closes, parent disappears, or SIGHUP arrives, and live lock message reports serving details", posixOnly, async (t) => {
  const { root, home, env } = sandbox(t);
  const entry = installCli(root);

  // 1. Live serving lock message (Item 9) + stdout pipe close stops serving promptly (Item 8)
  const outPipe = join(home, "serve-pipe");
  const child = spawn(process.execPath, [entry, "--no-download", "--serve", "--serve-timeout", "60", "--out-dir", outPipe], {
    env: { ...env, SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => { try { child.kill("SIGKILL"); } catch {} });

  let stdout = "";
  let url = null;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for url; stdout=${stdout}`)), 10_000);
    child.stdout.on("data", (d) => {
      stdout += d.toString("utf8");
      const m = stdout.match(/^\s+(http:\/\/127\.0\.0\.1:\d+\/\?t=\S+)$/m);
      if (m) {
        url = m[1];
        clearTimeout(timer);
        resolve();
      }
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      reject(new Error(`exited early with ${code}; stdout=${stdout}`));
    });
  });

  // Verify lock is held and a second wywa sees live serving details WITHOUT "safe to delete"
  assert.ok(existsSync(join(outPipe, ".wywo-lock")));
  await assert.rejects(
    run(process.execPath, [entry, "--no-download", "--no-open", "--out-dir", outPipe], { env, timeout: 10_000 }),
    (err) => {
      assert.equal(err.code, 4);
      assert.match(err.stderr, new RegExp(`pid ${child.pid}\\b`), err.stderr);
      assert.match(err.stderr, /started \d{4}-\d{2}-\d{2}/, err.stderr);
      assert.match(err.stderr, /serving until \d{4}-\d{2}-\d{2}/, err.stderr);
      assert.match(err.stderr, new RegExp(`kill ${child.pid}\\b`), err.stderr);
      assert.match(err.stderr, /--out-dir/, err.stderr);
      assert.doesNotMatch(err.stderr, /safe to delete/i, `live serving lock must NOT suggest deleting the lock: ${err.stderr}`);
      return true;
    },
  );

  // Now destroy stdout pipe (simulating closed SSH pipe) -> must stop promptly well before 60s and release lock
  const tClose = Date.now();
  const exited = new Promise((resolve) => child.once("close", (code, sig) => resolve({ code, sig })));
  child.stdout.destroy();
  const resClose = await Promise.race([
    exited,
    new Promise((_, rej) => setTimeout(() => rej(new Error("serve did not exit after stdout pipe closed")), 4000)),
  ]);
  const elapsedClose = Date.now() - tClose;
  assert.ok(elapsedClose < 4000, `expected prompt exit after pipe close, took ${elapsedClose} ms (code=${resClose.code})`);
  assert.equal(existsSync(join(outPipe, ".wywo-lock")), false, "lock must be released when client pipe closes");
  await assert.rejects(() => fetch(url), "story server must be closed");

  // 2. Local detached/background --serve keeps serving when its launching subshell exits (S1)
  const outLocalDetach = join(home, "serve-local-detach");
  const pidFileLocal = join(root, "local-detach.pid");
  const logFileLocal = join(root, "local-detach.log");
  const localWrapper = spawn(process.execPath, ["-e", `
    const { spawn } = require("node:child_process");
    const { openSync, writeFileSync } = require("node:fs");
    const outFd = openSync(${JSON.stringify(logFileLocal)}, "w");
    const c = spawn(process.execPath, [${JSON.stringify(entry)}, "--no-download", "--serve", "--serve-timeout", "30", "--out-dir", ${JSON.stringify(outLocalDetach)}], {
      stdio: ["ignore", outFd, outFd],
      detached: true,
    });
    writeFileSync(${JSON.stringify(pidFileLocal)}, String(c.pid));
    c.unref();
    process.exit(0);
  `], { env, stdio: "ignore" });
  await new Promise((resolve) => localWrapper.once("close", resolve));
  const localPid = Number(readFileSync(pidFileLocal, "utf8").trim());
  t.after(() => { try { process.kill(localPid, "SIGKILL"); } catch {} });
  let localUrl = null;
  const tLocalStart = Date.now();
  while (Date.now() - tLocalStart < 10_000) {
    const text = existsSync(logFileLocal) ? readFileSync(logFileLocal, "utf8") : "";
    const m = text.match(/^\s+(http:\/\/127\.0\.0\.1:\d+\/\?t=\S+)$/m);
    if (m) {
      localUrl = m[1];
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(localUrl, "detached local wywa --serve must print a url");
  // Wait 700 ms after parent exited: must still be serving (not killed by parentGone)
  await new Promise((r) => setTimeout(r, 700));
  const resAlive = await fetch(localUrl);
  assert.equal(resAlive.status, 200, "detached local wywa --serve must stay alive after launcher exits");
  process.kill(localPid, "SIGTERM");
  await new Promise((r) => setTimeout(r, 300));

  // 2b. findSshdAncestor walks to sshd / sshd-session and returns null when detached
  assert.equal(isSshdComm("sshd"), true);
  assert.equal(isSshdComm("sshd-session"), true);
  assert.equal(isSshdComm("/usr/sbin/sshd"), true);
  assert.equal(isSshdComm("sshd: user@notty"), true);
  assert.equal(isSshdComm("node"), false);
  assert.deepEqual(parseLinuxProcStat("1234 (my (weird) proc) S 999 1234 1234 0 -1"), { comm: "my (weird) proc", ppid: 999 });
  const fakeTree = {
    500: { comm: "npm", ppid: 400 },
    400: { comm: "sh", ppid: 300 },
    300: { comm: "sshd-session", ppid: 200 },
    200: { comm: "sshd", ppid: 1 },
  };
  assert.equal(findSshdAncestor({ startPid: 500, platform: "linux", readParent: (p) => fakeTree[p] ?? null }), 300);
  const detachedTree = { 500: { comm: "sh", ppid: 1 } };
  assert.equal(findSshdAncestor({ startPid: 500, platform: "linux", readParent: (p) => detachedTree[p] ?? null }), null);

  // 3. Dead local PID lock (without identity yet): fresh lock reports pid is not running; stale lock (> 2*HEARTBEAT_MS) auto-reclaims (S4)
  const deadOut = join(home, "dead-lock");
  const deadLock = join(deadOut, ".wywo-lock");
  mkdirSync(deadLock, { recursive: true });
  const gone = spawnSync(process.execPath, ["-e", ""]);
  const { hostname } = await import("node:os");
  const { utimesSync } = await import("node:fs");
  const deadOwner = join(deadLock, "owner.json");
  writeFileSync(deadOwner, JSON.stringify({
    pid: gone.pid,
    startedAt: Date.now(),
    host: hostname(),
    runId: "11111111-1111-4111-8111-111111111111",
  }));
  await assert.rejects(
    run(process.execPath, [entry, "--no-download", "--no-open", "--out-dir", deadOut], { env, timeout: 10_000 }),
    (err) => {
      assert.equal(err.code, 4);
      assert.match(err.stderr, /pid is not running/i, err.stderr);
      assert.match(err.stderr, /safe to delete/i, err.stderr);
      return true;
    },
  );
  // Age the heartbeat mtime past 2 * HEARTBEAT_MS (7 min ago) -> auto-reclaims and prints one line
  const staleTime = new Date(Date.now() - 7 * 60_000);
  utimesSync(deadOwner, staleTime, staleTime);
  const reclaimed = await run(process.execPath, [entry, "--no-download", "--no-open", "--out-dir", deadOut], { env, timeout: 10_000 });
  assert.match(reclaimed.stderr, new RegExp(`reclaimed stale lock.*pid ${gone.pid}`, "i"), reclaimed.stderr);
  assert.equal(existsSync(deadLock), false, "reclaimed lock must be released on exit");
});

test("0.2.1 Linux non-TTY --link --yes names exact --yes-download fix when OpenH264 is missing, and --yes-download downloads without a TTY", posixOnly, async (t) => {
  const { which } = await import("../lib/proc.js");
  const bzip2Bin = which("bzip2");
  if (!bzip2Bin) return t.skip("bzip2 unavailable");

  const { root, home, env } = sandbox(t);
  const entry = installCli(root);
  const pkg = join(root, "pkg");
  copyFileSync(join(cli, "OPENH264-LICENSE.txt"), join(pkg, "OPENH264-LICENSE.txt"));

  const fakeLib = Buffer.from("synthetic-openh264-binary-payload-0123456789".repeat(64));
  const libHash = createHash("sha256").update(fakeLib).digest("hex");
  const bz = spawnSync(bzip2Bin, ["-1", "-c"], { input: fakeLib, timeout: 5000 });
  assert.equal(bz.status, 0);

  const server = createServer((req, res) => {
    if (req.url === "/lib.so.bz2") res.writeHead(200, { "content-length": bz.stdout.length }).end(bz.stdout);
    else res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const ohUrl = `http://127.0.0.1:${server.address().port}/lib.so.bz2`;

  // Install linux platform stub beside host platform stub and preload process.platform = "linux"
  const linuxPlatDir = join(pkg, "node_modules", ...platformPackage(`linux-${process.arch}`).split("/"));
  const linuxBinDir = join(linuxPlatDir, "bin");
  mkdirSync(linuxBinDir, { recursive: true });
  writeFileSync(join(linuxPlatDir, "package.json"), JSON.stringify({ name: platformPackage(`linux-${process.arch}`), version: "0.0.0" }));
  const hostBinDir = join(pkg, "node_modules", ...platformPackage(PLATFORM).split("/"), "bin");
  copyFileSync(join(hostBinDir, "wrapped"), join(linuxBinDir, "wrapped"));
  writeFileSync(join(linuxBinDir, "wywo-render"), `#!/usr/bin/env node
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
const cmd = args[0];
if (cmd === "openh264") {
  console.log(JSON.stringify({ file: "libopenh264-2.7.0-linux64.8.so", sha256: ${JSON.stringify(libHash)}, url: ${JSON.stringify(ohUrl)}, bytes: ${fakeLib.length} }));
} else if (cmd === "cards") {
  const dir = args[args.indexOf("--out-dir") + 1] || args[args.indexOf("--out") + 1];
  for (const s of ["1200x675", "1080x1920", "1080x1350"]) writeFileSync(join(dir, "card-" + s + ".png"), "png");
} else if (cmd === "cues") {
  console.log("[]");
} else if (cmd === "clip") {
  const ohIdx = args.indexOf("--openh264");
  if (ohIdx < 0 || !existsSync(args[ohIdx + 1])) { process.stderr.write("missing openh264\\n"); process.exit(4); }
  writeFileSync(args[args.indexOf("--out") + 1], "mp4");
}
`, { mode: 0o755 });
  const linuxPreload = join(root, "linux-preload.mjs");
  writeFileSync(linuxPreload, `Object.defineProperty(process, "platform", { value: "linux" });\n`);

  // 1. Without --yes-download: --link --yes fails and names `npx wywa --yes-download --link --yes`
  await assert.rejects(
    run(process.execPath, ["--import", linuxPreload, entry, "--no-open", "--link", "--yes", "--out-dir", join(home, "no-oh")], {
      env: { ...env, WYWO_LINK_ENDPOINT: "http://127.0.0.1:9" },
      timeout: 15_000,
    }),
    (err) => {
      assert.equal(err.code, 1);
      assert.match(err.stderr, /npx wywa --yes-download --link --yes/, err.stderr);
      return true;
    },
  );

  // 2. With --yes-download without a TTY: prints Cisco notice + host, verifies SHA-256, and makes the clip!
  const outYes = join(home, "with-oh");
  const yesRes = await run(process.execPath, ["--import", linuxPreload, entry, "--no-open", "--yes-download", "--out-dir", outYes], {
    env,
    timeout: 15_000,
  });
  assert.match(yesRes.stderr, /OpenH264 Video Codec provided by Cisco Systems, Inc\./, yesRes.stderr);
  assert.match(yesRes.stderr, /127\.0\.0\.1/, yesRes.stderr);
  assert.match(yesRes.stdout, /2 clips \(MP4\)/, yesRes.stdout);
  assert.ok(existsSync(join(outYes, "while-you-were-away-2026.mp4")));
});

test("0.2.1 --host overlaps local scan with host fetches via --imports-stdin, skips validate-export, handles all-failing hosts without rescan, and uses --exact-window", posixOnly, async (t) => {
  const engineBin = findRealEngine();
  if (!engineBin) return t.skip("compiled wrapped binary not found");

  const { root, env } = sandbox(t);
  const engineLog = join(root, "engine-calls.log");
  const timingLog = join(root, "timing.log");
  const wrappedSpy = join(root, "wrapped-spy");
  writeFileSync(wrappedSpy, `#!/bin/sh
printf '%s\\n' "$*" >> "${engineLog}"
if [ "$1" = "scan" ]; then
  node -e 'console.log("SCAN_START " + Date.now())' >> "${timingLog}"
fi
exec "${engineBin}" "$@"
`, { mode: 0o755 });

  const entry = installCli(root, { engineBin: wrappedSpy });
  const homeA = join(root, "home-a");
  const homeB = join(root, "home-b");
  writeClaudeSession(join(homeA, ".claude/projects/alpha"), "a1.jsonl", [
    { type: "user", uuid: "ua1", sessionId: "sess-a1", cwd: "/work/alpha", timestamp: "2026-04-10T10:00:00.000Z", message: { role: "user", content: "local task" } },
    { type: "assistant", uuid: "aa1", sessionId: "sess-a1", cwd: "/work/alpha", timestamp: "2026-04-10T10:05:00.000Z", message: { id: "ma1", role: "assistant", model: "claude-sonnet-4-6", content: [{ type: "text", text: "done" }], usage: { input_tokens: 40, output_tokens: 15 } } },
  ]);
  writeClaudeSession(join(homeB, ".claude/projects/beta"), "b1.jsonl", [
    { type: "user", uuid: "ub1", sessionId: "sess-b1", cwd: "/work/beta", timestamp: "2026-04-10T10:01:00.000Z", message: { role: "user", content: "remote task" } },
    { type: "assistant", uuid: "ab1", sessionId: "sess-b1", cwd: "/work/beta", timestamp: "2026-04-10T10:02:00.000Z", message: { id: "mb1", role: "assistant", model: "claude-sonnet-4-6", content: [{ type: "text", text: "part1" }], usage: { input_tokens: 50, output_tokens: 10 } } },
    { type: "assistant", uuid: "ab2", sessionId: "sess-b1", cwd: "/work/beta", timestamp: "2026-04-10T10:04:00.000Z", message: { id: "mb1", role: "assistant", model: "claude-sonnet-4-6", content: [{ type: "text", text: "part2" }], usage: { input_tokens: 50, output_tokens: 45 } } },
  ]);

  const cmdLog = join(root, "ssh-cmd.log");
  const fakeSsh = join(root, "fake-ssh-overlap");
  writeFileSync(fakeSsh, `#!/bin/sh
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--" ]; then shift; break; fi
  shift
done
host="$1"
cmd="$2"
printf '%s\\n' "$cmd" >> "${cmdLog}"
case "$host" in
  slow-good)
    sleep 0.4
    node -e 'console.log("HOST_DONE " + Date.now())' >> "${timingLog}"
    from_ms=$(printf '%s' "$cmd" | sed -n 's/.*--from-ms \\([0-9-]*\\).*/\\1/p')
    to_ms=$(printf '%s' "$cmd" | sed -n 's/.*--to-ms \\([0-9-]*\\).*/\\1/p')
    salt_arg=$(printf '%s' "$cmd" | sed -n 's/.*--export-salt[^0-9a-fA-F]*\\([0-9a-fA-F]\\{32\\}\\).*/\\1/p')
    exact=""
    printf '%s' "$cmd" | grep -q -- '--exact-window' && exact="--exact-window"
    HOME="${homeB}" USERPROFILE="${homeB}" XDG_CONFIG_HOME="${homeB}/.config" exec "${process.execPath}" "${entry}" --export - --from 2026-04-01 --to 2026-04-30 --from-ms "$from_ms" --to-ms "$to_ms" --export-salt "$salt_arg" $exact
    ;;
  bad-host)
    echo "ssh: connect to host bad-host port 22: Connection refused" >&2
    exit 255
    ;;
esac
`, { mode: 0o755 });

  // 1. Overlapping run: scan must start BEFORE slow-good finishes, zero validate-export invocations, --exact-window passed
  const outOverlap = join(root, "out-overlap");
  await run(process.execPath, [
    entry, "--no-open", "--no-download", "--agent", "off",
    "--from", "2026-04-01", "--to", "2026-04-30",
    "--host", "slow-good", "--out-dir", outOverlap,
  ], {
    env: { ...env, TZ: "UTC", HOME: homeA, USERPROFILE: homeA, XDG_CONFIG_HOME: join(homeA, ".config"), WYWO_SSH_CMD: fakeSsh },
    timeout: 20_000,
  });

  const timings = Object.fromEntries(
    readFileSync(timingLog, "utf8").trim().split("\n").map((l) => {
      const [k, v] = l.split(" ");
      return [k, Number(v)];
    }),
  );
  assert.ok(timings.SCAN_START < timings.HOST_DONE, `local scan (${timings.SCAN_START}) must start before remote host finishes (${timings.HOST_DONE})`);

  const calls = readFileSync(engineLog, "utf8").trim().split("\n");
  assert.equal(calls.some((c) => c.startsWith("validate-export")), false, `must not spawn validate-export: ${JSON.stringify(calls)}`);
  assert.equal(calls.filter((c) => c.startsWith("scan ")).length, 1, `must run scan once with --imports-stdin: ${JSON.stringify(calls)}`);
  assert.match(calls.find((c) => c.startsWith("scan ")), /--imports-stdin/);
  assert.match(readFileSync(cmdLog, "utf8"), /--exact-window/, "--host must request --exact-window export");
  // The local scan gets the very window the hosts export, so an exact-window import can never be refused for drift.
  const hostWindow = readFileSync(cmdLog, "utf8").match(/--from-ms (\d+) --to-ms (\d+)/);
  assert.ok(hostWindow, "the remote command carries the resolved window");
  assert.match(calls.find((c) => c.startsWith("scan ")), new RegExp(`--from-ms ${hostWindow[1]} --to-ms ${hostWindow[2]}(\\s|$)`), "the local scan must get the hosts' window");

  // Compare against manual full export + --import merge
  const manualExp = join(root, "manual-full.json");
  const manualSalt = "0123456789abcdef0123456789abcdef";
  await run(process.execPath, [
    entry, "--export", manualExp, "--from", "2026-04-01", "--to", "2026-04-30", "--export-salt", manualSalt,
  ], {
    env: { ...env, TZ: "UTC", HOME: homeB, USERPROFILE: homeB, XDG_CONFIG_HOME: join(homeB, ".config") },
    timeout: 15_000,
  });
  assert.equal(JSON.parse(readFileSync(manualExp, "utf8")).sessions[0].responseUpdates.length > 0, true, "manual --export FILE must keep full responseUpdates");

  const outManual = join(root, "out-manual");
  await run(process.execPath, [
    entry, "--no-open", "--no-download", "--agent", "off",
    "--from", "2026-04-01", "--to", "2026-04-30",
    "--import", manualExp, "--export-salt", manualSalt, "--out-dir", outManual,
  ], {
    env: { ...env, TZ: "UTC", HOME: homeA, USERPROFILE: homeA, XDG_CONFIG_HOME: join(homeA, ".config") },
    timeout: 15_000,
  });
  const strip = (r) => {
    const c = structuredClone(r);
    c.generatedAt = null;
    c.engine.scanMs = null;
    return c;
  };
  assert.deepEqual(
    strip(JSON.parse(readFileSync(join(outOverlap, "recap.json"), "utf8"))),
    strip(JSON.parse(readFileSync(join(outManual, "recap.json"), "utf8"))),
    "--host overlapped exact-window merge must equal manual full-export merge",
  );

  // 2. All hosts failing -> exits 0 with local-only recap and exactly 1 scan (no re-scan)
  writeFileSync(engineLog, "");
  const outAllFail = join(root, "out-all-fail");
  const failRes = await run(process.execPath, [
    entry, "--no-open", "--no-download", "--agent", "off",
    "--from", "2026-04-01", "--to", "2026-04-30",
    "--host", "bad-host", "--out-dir", outAllFail,
  ], {
    env: { ...env, TZ: "UTC", HOME: homeA, USERPROFILE: homeA, XDG_CONFIG_HOME: join(homeA, ".config"), WYWO_SSH_CMD: fakeSsh },
    timeout: 20_000,
  });
  const failCalls = readFileSync(engineLog, "utf8").trim().split("\n");
  assert.equal(failCalls.filter((c) => c.startsWith("scan ")).length, 1, "all-hosts-failing must not re-scan");
  assert.match(failRes.stderr, /wywa: bad-host skipped: could not reach this machine over SSH/);
  const localOnlyRecap = JSON.parse(readFileSync(join(outAllFail, "recap.json"), "utf8"));
  assert.equal(localOnlyRecap.totals.sessions, 1);
  assert.equal(localOnlyRecap.engine.machines, undefined);

  // 3a. N2: when the local scan fails early (bad manual --import), slow in-flight SSH hosts are aborted promptly.
  const badImport = join(root, "bad-import.json");
  writeFileSync(badImport, JSON.stringify({ schema: 99, sessions: [], history: [] }));
  const fastFailSsh = join(root, "fake-ssh-n1-n2");
  writeFileSync(fastFailSsh, `#!/bin/sh
host=""
prev=""
for a in "$@"; do
  if [ "$prev" = "--" ]; then host="$a"; break; fi
  prev="$a"
done
if [ "$host" = "bad-host" ]; then
  echo "ssh: Could not resolve hostname bad-host: nodename nor servname provided" >&2
  exit 255
fi
sleep 30
exit 255
`, { mode: 0o755 });
  const tEarly = Date.now();
  const earlyFailRes = spawnSync(process.execPath, [
    entry, "--no-open", "--no-download", "--agent", "off",
    "--from", "2026-04-01", "--to", "2026-04-30",
    "--import", badImport,
    "--host", "hanging-host",
    "--out-dir", join(root, "out-early-fail"),
  ], {
    env: { ...env, TZ: "UTC", HOME: homeA, USERPROFILE: homeA, XDG_CONFIG_HOME: join(homeA, ".config"), WYWO_SSH_CMD: fastFailSsh },
    encoding: "utf8",
    timeout: 15_000,
  });
  const earlyElapsed = Date.now() - tEarly;
  assert.equal(earlyFailRes.status, 2, `bad --import must exit 2: ${earlyFailRes.stderr}`);
  assert.ok(earlyElapsed < 5000, `N2: early scan failure must abort hanging-host quickly (took ${earlyElapsed}ms)`);
  assert.match(earlyFailRes.stderr, /export schema version 99/, earlyFailRes.stderr);

  // 3b. N1: when a host already failed and the local scan also fails, host skip lines still print.
  const slowFailEngine = join(root, "slow-fail-engine");
  writeFileSync(slowFailEngine, `#!/bin/sh
if [ "$1" = "bounds" ]; then
  exec "${engineBin}" "$@"
fi
sleep 0.4
echo "simulated local scan failure" >&2
exit 2
`, { mode: 0o755 });
  const n1Entry = installCli(join(root, "n1-pkg"), { engineBin: slowFailEngine });
  const n1Res = spawnSync(process.execPath, [
    n1Entry, "--no-open", "--no-download", "--agent", "off",
    "--from", "2026-04-01", "--to", "2026-04-30",
    "--host", "bad-host",
    "--out-dir", join(root, "out-n1-fail"),
  ], {
    env: { ...env, TZ: "UTC", HOME: homeA, USERPROFILE: homeA, XDG_CONFIG_HOME: join(homeA, ".config"), WYWO_SSH_CMD: fastFailSsh },
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.equal(n1Res.status, 2, n1Res.stderr);
  assert.match(n1Res.stderr, /wywa: bad-host skipped: no machine answers to that name/, `N1: must print host skip line even when local scan fails: ${n1Res.stderr}`);
  assert.match(n1Res.stderr, /simulated local scan failure/, n1Res.stderr);
});

test("0.2.1 remoteExportCommand reuses exact-version cached wywa inside HOME owned by user and falls back to npx otherwise", posixOnly, async (t) => {
  const { root, home } = sandbox(t);
  const runRemote = (cmd, extraEnv = {}, shell = "/bin/sh") => spawnSync(shell, ["-c", cmd], {
    env: {
      HOME: home,
      PATH: `${join(process.execPath, "..")}:/usr/bin:/bin`,
      npm_config_offline: "true",
      npm_config_update_notifier: "false",
      ...extraEnv,
    },
    encoding: "utf8",
    timeout: 10_000,
  });

  const makeCacheEntry = (cacheRoot, hash, { version, platVersion = version, withLock = true, withBin = true, outsideTarget = null }) => {
    const nm = join(cacheRoot, "_npx", hash, "node_modules");
    mkdirSync(nm, { recursive: true });
    if (withLock) {
      writeFileSync(join(nm, ".package-lock.json"), JSON.stringify({ name: hash, lockfileVersion: 3 }));
    }
    const pkgDir = outsideTarget ?? join(nm, "wywa");
    mkdirSync(join(pkgDir, "bin"), { recursive: true });
    writeFileSync(join(pkgDir, "package.json"), JSON.stringify({ name: "wywa", version }));
    writeFileSync(join(pkgDir, "bin", "wywo.js"), `console.log("CACHED:" + process.argv.slice(2).join(" "));\n`, { mode: 0o755 });
    if (outsideTarget) {
      symlinkSync(outsideTarget, join(nm, "wywa"));
    }
    if (withBin) {
      const platDir = join(nm, platformPackage(PLATFORM));
      const binDir = join(platDir, "bin");
      mkdirSync(binDir, { recursive: true });
      writeFileSync(join(platDir, "package.json"), JSON.stringify({ name: platformPackage(PLATFORM), version: platVersion }));
      writeFileSync(join(binDir, "wrapped"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    }
  };

  const cmd = remoteExportCommand({
    version: "0.2.1",
    from: "2026-04-01",
    to: "2026-04-30",
    fromMs: 1775001600000,
    toMs: 1777593599999,
    salt: "0123456789abcdef0123456789abcdef",
  });
  assert.equal(cmd.includes("!"), false, "remote command must not contain `!` (csh/tcsh history expansion)");

  // 1. Exact version in ~/.npm/_npx -> runs cached entry directly even with npm offline, NEVER invokes npx
  makeCacheEntry(join(home, ".npm"), "exact1", { version: "0.2.1", withBin: true });
  const rExact = runRemote(cmd);
  assert.equal(rExact.status, 0, rExact.stderr);
  assert.match(rExact.stdout, /^CACHED:--export - --from 2026-04-01 --to 2026-04-30 --from-ms 1775001600000 --to-ms 1777593599999 --export-salt 0123456789abcdef0123456789abcdef --exact-window$/m);

  // Also verify execution through tcsh when available
  if (existsSync("/bin/tcsh")) {
    const rTcsh = runRemote(cmd, {}, "/bin/tcsh");
    assert.equal(rTcsh.status, 0, rTcsh.stderr);
    assert.match(rTcsh.stdout, /^CACHED:--export -/m);
  }

  // 2. Different version in cache -> must refuse cached copy and fall back to npx (fails offline)
  rmSync(join(home, ".npm"), { recursive: true, force: true });
  makeCacheEntry(join(home, ".npm"), "oldver", { version: "0.2.0", withBin: true });
  const rMismatch = runRemote(cmd);
  assert.notEqual(rMismatch.status, 0, "mismatched version must fall back to npx (which fails offline)");
  assert.doesNotMatch(rMismatch.stdout, /CACHED:/);

  // 3. Symlink pointing outside HOME -> must NOT run outside target, falls back to npx
  rmSync(join(home, ".npm"), { recursive: true, force: true });
  const outsideDir = join(root, "outside-evil-wywa");
  makeCacheEntry(join(home, ".npm"), "escape", { version: "0.2.1", withBin: true, outsideTarget: outsideDir });
  const rEscape = runRemote(cmd);
  assert.notEqual(rEscape.status, 0, "symlink outside HOME must fall back to npx");
  assert.doesNotMatch(rEscape.stdout, /CACHED:/);

  // 4. Missing platform binary -> must NOT run incomplete cache entry, falls back to npx
  rmSync(join(home, ".npm"), { recursive: true, force: true });
  makeCacheEntry(join(home, ".npm"), "nobin", { version: "0.2.1", withBin: false });
  const rNoBin = runRemote(cmd);
  assert.notEqual(rNoBin.status, 0, "cache entry missing platform binary must fall back to npx");
  assert.doesNotMatch(rNoBin.stdout, /CACHED:/);

  // 5. Partial install missing node_modules/.package-lock.json -> must fall back to npx
  rmSync(join(home, ".npm"), { recursive: true, force: true });
  makeCacheEntry(join(home, ".npm"), "partial", { version: "0.2.1", withLock: false, withBin: true });
  const rPartial = runRemote(cmd);
  assert.notEqual(rPartial.status, 0, "partial install without .package-lock.json must fall back to npx");
  assert.doesNotMatch(rPartial.stdout, /CACHED:/);

  // 6. Platform package version mismatch -> must fall back to npx
  rmSync(join(home, ".npm"), { recursive: true, force: true });
  makeCacheEntry(join(home, ".npm"), "platmismatch", { version: "0.2.1", platVersion: "0.2.0", withBin: true });
  const rPlatMismatch = runRemote(cmd);
  assert.notEqual(rPlatMismatch.status, 0, "mismatched platform package version must fall back to npx");
  assert.doesNotMatch(rPlatMismatch.stdout, /CACHED:/);

  // 7. A group- or world-writable file or folder in the entry -> someone else could swap it, so fall back to npx
  for (const [what, rel, mode] of [["group-writable entry folder", "wywa", 0o775], ["group-writable entry script", "wywa/bin/wywo.js", 0o775], ["world-writable entry script", "wywa/bin/wywo.js", 0o757]]) {
    rmSync(join(home, ".npm"), { recursive: true, force: true });
    makeCacheEntry(join(home, ".npm"), "writable", { version: "0.2.1", withBin: true });
    const target = join(home, ".npm", "_npx", "writable", "node_modules", rel);
    spawnSync("chmod", [mode.toString(8), target]);
    const rWritable = runRemote(cmd);
    assert.notEqual(rWritable.status, 0, `${what} must fall back to npx`);
    assert.doesNotMatch(rWritable.stdout, /CACHED:/, what);
  }
  // …and the same entry with the default modes is reused.
  rmSync(join(home, ".npm"), { recursive: true, force: true });
  makeCacheEntry(join(home, ".npm"), "writable", { version: "0.2.1", withBin: true });
  assert.match(runRemote(cmd).stdout, /^CACHED:/m);
});

test("0.2.1 TTY interactive SSH retry with real overlapped wrapped scan merges cleanly and Ctrl-C kills both children", posixOnly, async (t) => {
  const engineBin = findRealEngine();
  if (!engineBin) return t.skip("compiled wrapped binary not found");
  if (spawnSync("python3", ["-c", "import pty"]).status !== 0) return t.skip("python3 pty module unavailable");

  const { root, env } = sandbox(t);
  const entry = installCli(root, { engineBin });
  const homeA = join(root, "home-a");
  const homeB = join(root, "home-b");
  writeClaudeSession(join(homeA, ".claude/projects/alpha"), "a1.jsonl", [
    { type: "user", uuid: "ua1", sessionId: "sess-a1", cwd: "/work/alpha", timestamp: "2026-04-10T10:00:00.000Z", message: { role: "user", content: "local task" } },
    { type: "assistant", uuid: "aa1", sessionId: "sess-a1", cwd: "/work/alpha", timestamp: "2026-04-10T10:05:00.000Z", message: { id: "ma1", role: "assistant", model: "claude-sonnet-4-6", content: [{ type: "text", text: "done" }], usage: { input_tokens: 40, output_tokens: 15 } } },
  ]);
  writeClaudeSession(join(homeB, ".claude/projects/beta"), "b1.jsonl", [
    { type: "user", uuid: "ub1", sessionId: "sess-b1", cwd: "/work/beta", timestamp: "2026-04-10T10:01:00.000Z", message: { role: "user", content: "remote task" } },
    { type: "assistant", uuid: "ab1", sessionId: "sess-b1", cwd: "/work/beta", timestamp: "2026-04-10T10:06:00.000Z", message: { id: "mb1", role: "assistant", model: "claude-sonnet-4-6", content: [{ type: "text", text: "done" }], usage: { input_tokens: 50, output_tokens: 20 } } },
  ]);

  const fakeSsh = join(root, "fake-ssh-real-pty");
  writeFileSync(fakeSsh, `#!/bin/sh
batch=no
for arg in "$@"; do
  [ "$arg" = "BatchMode=yes" ] && batch=yes
done
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--" ]; then shift; break; fi
  shift
done
host="$1"
cmd="$2"
if [ "$batch" = "yes" ]; then
  echo "Permission denied (publickey)." >&2
  exit 255
fi
printf 'Enter passphrase for %s: ' "$host" >&2
if [ "$host" = "hang-box" ]; then
  stty -echo </dev/tty 2>/dev/null || true
  sleep 30
  exit 1
fi
IFS= read -r pw </dev/tty
if [ "$pw" != "open-sesame" ]; then
  echo "Permission denied (publickey)." >&2
  exit 255
fi
from_ms=$(printf '%s' "$cmd" | sed -n 's/.*--from-ms \\([0-9-]*\\).*/\\1/p')
to_ms=$(printf '%s' "$cmd" | sed -n 's/.*--to-ms \\([0-9-]*\\).*/\\1/p')
salt_arg=$(printf '%s' "$cmd" | sed -n 's/.*--export-salt[^0-9a-fA-F]*\\([0-9a-fA-F]\\{32\\}\\).*/\\1/p')
HOME="${homeB}" USERPROFILE="${homeB}" XDG_CONFIG_HOME="${homeB}/.config" exec "${process.execPath}" "${entry}" --export - --from 2026-04-01 --to 2026-04-30 --from-ms "$from_ms" --to-ms "$to_ms" --export-salt "$salt_arg" --exact-window
`, { mode: 0o755 });

  // 1. Successful foreground prompt while real `wrapped scan --imports-stdin` waits -> merges both machines cleanly
  const outOk = join(root, "out-pty-real");
  const trOk = join(root, "tr-ok.txt");
  const rOk = await run("python3", [
    join(cli, "scripts", "measure", "pty-term.py"),
    "--mode", "none",
    "--send-on", "Enter passphrase for pass-box:", "open-sesame\n",
    "--send-on", "What did yours run", "q",
    "--transcript", trOk,
    "--timeout", "15",
    "--",
    process.execPath, entry,
    "--no-open", "--no-download", "--agent", "off",
    "--from", "2026-04-01", "--to", "2026-04-30",
    "--host", "pass-box",
    "--out-dir", outOk,
  ], {
    env: { ...env, TZ: "UTC", HOME: homeA, USERPROFILE: homeA, XDG_CONFIG_HOME: join(homeA, ".config"), WYWO_SSH_CMD: fakeSsh, NO_COLOR: "1" },
    timeout: 20_000,
  });
  const statsOk = JSON.parse(rOk.stdout);
  assert.equal(statsOk.exit, 0, readFileSync(trOk, "utf8"));
  assert.equal(statsOk.canonicalInput, true);
  const recapOk = JSON.parse(readFileSync(join(outOk, "recap.json"), "utf8"));
  assert.equal(recapOk.totals.sessions, 2);
  assert.equal(recapOk.engine.machines, 2);
  // The other machine's time includes the person typing the passphrase, and says so.
  assert.match(readFileSync(trOk, "utf8"), /other machine \d+(?:\.\d)? (?:ms|s) incl\. SSH sign-in\)/);
  // Two machines merged with --agent off: the smarter-mode scope note has nothing to qualify.
  assert.match(readFileSync(trOk, "utf8"), /2 machines/);
  assert.doesNotMatch(readFileSync(trOk, "utf8"), /Smarter mode reads only this machine/);

  // 2. Ctrl-C during foreground prompt while real `wrapped scan --imports-stdin` is waiting -> exits 130 & cleans up
  const isolatedTmp = join(root, "tmp-real-ctrlc");
  mkdirSync(isolatedTmp);
  const trCtrlC = join(root, "tr-ctrlc.txt");
  const rCtrlC = await run("python3", [
    join(cli, "scripts", "measure", "pty-term.py"),
    "--mode", "none",
    "--send-on", "Enter passphrase for hang-box:", "ctrl-c",
    "--transcript", trCtrlC,
    "--timeout", "15",
    "--",
    process.execPath, entry,
    "--no-open", "--no-download", "--agent", "off",
    "--from", "2026-04-01", "--to", "2026-04-30",
    "--host", "hang-box",
    "--out-dir", join(root, "out-pty-ctrlc"),
  ], {
    env: { ...env, TZ: "UTC", TMPDIR: isolatedTmp, HOME: homeA, USERPROFILE: homeA, XDG_CONFIG_HOME: join(homeA, ".config"), WYWO_SSH_CMD: fakeSsh, NO_COLOR: "1" },
    timeout: 20_000,
  });
  const statsCtrlC = JSON.parse(rCtrlC.stdout);
  assert.equal(statsCtrlC.exit, 130, readFileSync(trCtrlC, "utf8"));
  assert.equal(statsCtrlC.canonicalInput, true);
  assert.deepEqual(readdirSync(isolatedTmp).filter((n) => n.startsWith("wywo-hosts-")), []);
});

test("0.3.0 empty WYWO_HOST_PACKAGE is treated as unset instead of exiting 2", async () => {
  const { validateHostPackage } = await import("../lib/hosts.js");
  assert.equal(validateHostPackage(undefined), null);
  assert.equal(validateHostPackage(""), null);
  assert.equal(validateHostPackage("   "), null);
  assert.equal(validateHostPackage("wywa@0.3.0"), "wywa@0.3.0");
  assert.throws(() => validateHostPackage("bad'pkg"));
  const cmd = remoteExportCommand({
    version: "0.2.1",
    from: "2026-01-01",
    to: "2026-12-31",
    salt: "0123456789abcdef0123456789abcdef",
    hostPackage: "",
  });
  assert.match(cmd, /wywa@0\.2\.1/);
});

const linuxWithPython = process.platform !== "linux" ? { skip: "Linux only" } : spawnSync("python3", ["-c", "pass"]).status !== 0 ? { skip: "needs python3" } : {};

/**
 * The FIFO watcher holds the write end of wywa's stdout pipe, and sshd waits for every writer before the client's
 * `ssh` command returns. So when wywa exits, or is SIGKILLed, the reader on the other end of a real pipe must get
 * EOF at once (final-claude S1: `ssh linuxbox npx wywa --serve` hung after `kill <pid>`).
 */
test("the Linux FIFO watcher never keeps the session's pipe open after wywa ends", linuxWithPython, async () => {
  const dir = mkdtempSync(join(tmpdir(), "wywa-fifo-watch-"));
  try {
    const lib = new URL("../lib/ssh-session.js", import.meta.url).href;
    for (const how of ["exit", "sigkill"]) {
      const script = join(dir, `${how}.mjs`);
      writeFileSync(
        script,
        [
          `import { startLinuxFifoWatch } from ${JSON.stringify(lib)};`,
          `startLinuxFifoWatch([1, 2], () => {});`,
          `process.stdout.write("ready\\n");`,
          // Give python3 time to start and register the fds before this process goes.
          `setTimeout(() => ${how === "exit" ? "process.exit(0)" : 'process.kill(process.pid, "SIGKILL")'}, 400);`,
        ].join("\n"),
      );
      // `| cat` gives the script a real FIFO on stdout, as a non-TTY sshd session does.
      // Its own process group, so a watcher that outlives the script can be killed with the rest when this fails.
      const child = spawn("sh", ["-c", `"${process.execPath}" "${script}" 2>&1 | cat`], { stdio: ["ignore", "pipe", "ignore"], detached: true });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      const t0 = Date.now();
      const ended = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), 5000);
        child.on("close", () => { clearTimeout(timer); resolve(true); });
      });
      if (!ended) {
        try { process.kill(-child.pid, "SIGKILL"); } catch {}
        child.stdout.destroy();
      }
      assert.equal(out, "ready\n", how);
      assert.ok(ended, `${how}: the pipe's reader never got EOF; the watcher outlived wywa`);
      assert.ok(Date.now() - t0 < 2500, `${how}: the pipe closed only after ${Date.now() - t0} ms`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
