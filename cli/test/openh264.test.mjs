import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseArgs, UsageError, HELP } from "../lib/args.js";
import { bunzip2 } from "../lib/bunzip2.js";
import { cacheDir, cached, CISCO_NOTICE, online, openh264For, question } from "../lib/openh264.js";
import { download } from "../lib/openh264-fetch.js";
import { which } from "../lib/proc.js";

const licence = join(dirname(fileURLToPath(import.meta.url)), "..", "OPENH264-LICENSE.txt");
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const compressor = which("bzip2");
const bzip2 = (data, level = 1) => {
  const result = spawnSync(compressor, [`-${level}`, "-c"], {
    input: data, maxBuffer: 64 << 20, timeout: 5000, killSignal: "SIGKILL",
  });
  assert.equal(result.error, undefined, `bzip2 fixture compression failed: ${result.error?.message}`);
  assert.equal(result.status, 0, result.stderr?.toString());
  return result.stdout;
};

/** Seeded bytes with long runs, short repeats and noise, so every part of the format is used. */
function synthetic(n, seed) {
  let x = seed;
  const rnd = () => ((x = (Math.imul(x, 1103515245) + 12345) >>> 0) >>> 16) & 0xff;
  const b = Buffer.alloc(n);
  for (let i = 0; i < n; ) {
    const r = rnd();
    if (r < 30) {
      const len = rnd() * 3;
      b.fill(rnd(), i, Math.min(n, i + len));
      i += len;
    } else if (r < 120) b[i++] = 97 + (rnd() % 5);
    else b[i++] = rnd();
  }
  return b;
}

const tmp = (t) => {
  const d = mkdtempSync(join(tmpdir(), "wywo-oh264-"));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
};

test("bunzip2 gives back what bzip2 compressed: several blocks, two streams, long runs, nothing at all", { skip: !compressor && "no bzip2 here" }, () => {
  for (const [name, data] of [
    ["empty", Buffer.alloc(0)],
    ["one byte", Buffer.from("a")],
    ["one long run", Buffer.alloc(300_000, 7)],
    ["mixed, four blocks", synthetic(350_000, 1)],
  ]) {
    assert.ok(bunzip2(bzip2(data)).equals(data), name);
  }
  const a = synthetic(120_000, 2);
  const b = synthetic(80_000, 3);
  assert.ok(bunzip2(Buffer.concat([bzip2(a), bzip2(b, 9)])).equals(Buffer.concat([a, b])), "two streams");
});

test("bunzip2 refuses a flipped bit, a cut-off file and a file that is not bzip2", { skip: !compressor && "no bzip2 here" }, () => {
  const z = bzip2(synthetic(150_000, 4));
  const flipped = Buffer.from(z);
  flipped[flipped.length >> 1] ^= 0x10;
  assert.throws(() => bunzip2(flipped), /bzip2/);
  assert.throws(() => bunzip2(z.subarray(0, z.length >> 1)), /bzip2/);
  assert.throws(() => bunzip2(Buffer.from("ELF not bzip2")), /not a bzip2 file/);
});

test("the cache is under XDG_CACHE_HOME when it is absolute, else ~/.cache", () => {
  assert.equal(cacheDir({ XDG_CACHE_HOME: "/x/cache" }, "/home/p"), "/x/cache/wywo/openh264");
  assert.equal(cacheDir({ XDG_CACHE_HOME: "relative" }, "/home/p"), "/home/p/.cache/wywo/openh264");
  assert.equal(cacheDir({}, "/home/p"), "/home/p/.cache/wywo/openh264");
});

test("a cached library is used only when its SHA-256 is Cisco's; any other file there is deleted", (t) => {
  const dir = tmp(t);
  const lib = synthetic(5000, 5);
  const want = { file: "libopenh264-2.7.0-linux-arm64.8.so", sha256: sha256(lib) };
  assert.equal(cached(want, dir).state, "missing");
  writeFileSync(join(dir, want.file), lib);
  assert.deepEqual(cached(want, dir), { state: "ok", path: join(dir, want.file) });
  const tampered = Buffer.from(lib);
  tampered[100] ^= 1;
  writeFileSync(join(dir, want.file), tampered);
  assert.equal(cached(want, dir).state, "mismatch");
  assert.equal(existsSync(join(dir, want.file)), false);
});

test("offline means no address beyond loopback and link-local", () => {
  const lo = { lo: [{ address: "127.0.0.1", internal: true }, { address: "::1", internal: true }] };
  assert.equal(online(lo), false);
  assert.equal(online({ ...lo, eth0: [{ address: "fe80::1", internal: false }, { address: "169.254.3.4", internal: false }] }), false);
  assert.equal(online({ ...lo, eth0: [{ address: "192.168.1.20", internal: false }] }), true);
  assert.equal(online({ ...lo, wlan0: [{ address: "2001:db8::5", internal: false }] }), true);
});

test("the question names what, how big, from where and why, says it is the only download and what no means, and carries Cisco's text", () => {
  const want = { file: "libopenh264-2.7.0-linux64.8.so", sha256: "0".repeat(64), url: "https://ciscobinary.openh264.org/libopenh264-2.7.0-linux64.8.so.bz2", bytes: 628_667 };
  const text = question(want, "/home/p/.cache/wywo/openh264", "x64").join("\n");
  for (const want of ["Cisco's OpenH264 2.7.0 for Linux x64", "about 0.6 MB", "Cisco's own server, ciscobinary.openh264.org", "can't ship one", "patent", "only thing wywo ever downloads", "the story and the cards, just no clip", CISCO_NOTICE]) {
    assert.ok(text.includes(want), want);
  }
  assert.ok(HELP.includes(CISCO_NOTICE));
});

test("--no-download and --yes-download parse, and refuse each other", () => {
  assert.equal(parseArgs(["--no-download"]).noDownload, true);
  assert.equal(parseArgs(["--yes-download"]).yesDownload, true);
  assert.throws(() => parseArgs(["--no-download", "--yes-download"]), UsageError);
});

async function listen(t, respond) {
  const server = createServer(respond);
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const ready = once(server, "listening", { signal: t.signal });
  server.listen(0, "127.0.0.1");
  await ready;
  return server;
}

async function serve(t, routes) {
  const server = await listen(t, (req, res) => {
    const r = routes[req.url];
    if (!r) return res.writeHead(404).end();
    if (r.redirect) return res.writeHead(302, { location: r.redirect }).end();
    res.writeHead(200, { "content-length": r.body.length }).end(r.body);
  });
  return `http://127.0.0.1:${server.address().port}`;
}

test("a download is kept only when it decompresses to Cisco's SHA-256, with the licence beside it", { skip: !compressor && "no bzip2 here", timeout: 20_000 }, async (t) => {
  const lib = synthetic(200_000, 6);
  const other = synthetic(200_000, 7);
  const base = await serve(t, { "/lib.so.bz2": { body: bzip2(lib) }, "/other.so.bz2": { body: bzip2(other) }, "/moved.so.bz2": { redirect: "/lib.so.bz2" } });
  const want = (path) => ({ file: "libopenh264-2.7.0-linux-arm64.8.so", sha256: sha256(lib), url: base + path, bytes: 1 });

  const dir = join(tmp(t), "openh264");
  const got = await download(want("/moved.so.bz2"), dir, licence);
  assert.equal(got.path, join(dir, "libopenh264-2.7.0-linux-arm64.8.so"));
  assert.ok(readFileSync(got.path).equals(lib));
  assert.equal(readFileSync(join(dir, "BINARY_LICENSE.txt"), "utf8"), readFileSync(licence, "utf8"));
  assert.equal(cached(want(""), dir).state, "ok");

  const bad = join(tmp(t), "openh264");
  assert.deepEqual(await download(want("/other.so.bz2"), bad, licence), { mismatch: true });
  assert.equal(existsSync(bad), false);
  assert.match((await download(want("/gone.so.bz2"), bad, licence)).error, /answered 404/);
});

test("an unreachable server gives one plain reason and writes nothing", { timeout: 10_000 }, async (t) => {
  const server = await listen(t);
  const port = server.address().port;
  await new Promise((res) => server.close(res));
  const dir = join(tmp(t), "openh264");
  const got = await download({ file: "x.so", sha256: "0".repeat(64), url: `http://127.0.0.1:${port}/x.so.bz2`, bytes: 1 }, dir, licence);
  assert.match(got.error, /could not be reached \(ECONNREFUSED\)/);
  assert.equal(existsSync(dir), false);
});

test("without a terminal, or with --no-download, nothing is asked or downloaded, and a verified copy is still used", async (t) => {
  const home = tmp(t);
  const lib = synthetic(3000, 8);
  const want = { file: "libopenh264-2.7.0-linux64.8.so", sha256: sha256(lib), url: "http://127.0.0.1:9/never.so.bz2", bytes: 1 };
  const renderer = { openh264: async () => want };
  const env = { XDG_CACHE_HOME: join(home, "cache") };
  const dir = cacheDir(env, home);
  const stderr = [];
  const write = process.stderr.write;
  process.stderr.write = (s) => stderr.push(String(s));
  try {
    const base = { renderer, env, home, pkgRoot: join(home, "pkg") };
    const piped = await openh264For({ ...base, o: { yesDownload: true }, tty: false, interactive: false });
    assert.equal(piped.path, null);
    assert.match(piped.why, /only after you say yes in a terminal\. --yes-download needs a terminal too\./);
    const declined = await openh264For({ ...base, o: { noDownload: true }, tty: true, interactive: true });
    assert.equal(declined.path, null);
    assert.match(declined.why, /--no-download/);
    assert.equal(existsSync(dir), false);
    assert.deepEqual(stderr, []);

    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, want.file), lib);
    assert.deepEqual(await openh264For({ ...base, o: {}, tty: false, interactive: false }), { path: join(dir, want.file) });
    assert.deepEqual(readdirSync(dir), [want.file]);
  } finally {
    process.stderr.write = write;
  }
});
