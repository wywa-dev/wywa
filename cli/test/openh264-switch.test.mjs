import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HELP, parseArgs, UsageError } from "../lib/args.js";
import { cacheDir, CISCO_NOTICE, openh264For, openh264Setting, openh264Switch, question } from "../lib/openh264.js";
import { readSettings, saveSetting, settingsFile } from "../lib/settings.js";

const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const LIB = Buffer.from("a stand-in for Cisco's library, hashed like the real one");
const WANT = { file: "libopenh264-2.7.0-linux-arm64.8.so", sha256: sha256(LIB), url: "http://127.0.0.1:9/never.so.bz2", bytes: 1 };
const renderer = { openh264: async () => WANT };
/** A renderer that fails the test if wywo asks it anything: off must not get as far as looking for the library. */
const untouchable = { openh264: async () => assert.fail("asked the renderer for the library while switched off") };

function setup(t) {
  const home = mkdtempSync(join(tmpdir(), "wywo-switch-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { XDG_CONFIG_HOME: join(home, "config"), XDG_CACHE_HOME: join(home, "cache") };
  const dir = cacheDir(env, home);
  const keep = (bytes = LIB) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, WANT.file), bytes);
    writeFileSync(join(dir, "BINARY_LICENSE.txt"), "licence");
  };
  const sw = (action, platform = "linux") => openh264Switch(action, { env, home, platform, renderer });
  const forClip = (o = {}, r = renderer) => openh264For({ o, renderer: r, tty: true, interactive: true, env, home, pkgRoot: join(home, "pkg") });
  return { home, env, dir, keep, sw, forClip, file: settingsFile(env, home) };
}

test("the setting lives in $XDG_CONFIG_HOME/wywo when that is absolute, else ~/.config/wywo", () => {
  assert.equal(settingsFile({ XDG_CONFIG_HOME: "/x/config" }, "/home/p"), "/x/config/wywo/settings.json");
  assert.equal(settingsFile({ XDG_CONFIG_HOME: "relative" }, "/home/p"), "/home/p/.config/wywo/settings.json");
  assert.equal(settingsFile({}, "/home/p"), "/home/p/.config/wywo/settings.json");
});

test("saving a setting keeps the others and leaves no temporary file beside it", (t) => {
  const { file } = setup(t);
  saveSetting(file, "other", 1);
  saveSetting(file, "openh264", "off");
  assert.deepEqual(readSettings(file), { values: { other: 1, openh264: "off" } });
  assert.deepEqual(readdirSync(join(file, "..")), ["settings.json"]);
});

test("off: no library loaded, no question, the cached copy kept, and one reason that names how to turn it on", async (t) => {
  const { dir, keep, sw, forClip } = setup(t);
  keep();
  const lines = await sw("off");
  assert.match(lines[0], /^Cisco's OpenH264 is off\. wywo will not use it or ask to download it/);
  assert.ok(lines.some((l) => l.includes("npx whileyouwereout --openh264 remove deletes it")), "offers to delete the kept copy");
  assert.equal(lines.at(-1), CISCO_NOTICE);
  for (const o of [{}, { yesDownload: true }]) {
    assert.deepEqual(await forClip(o, untouchable), { path: null, why: "Cisco's OpenH264 is off. Turn it on with npx whileyouwereout --openh264 on." });
  }
  assert.ok(readFileSync(join(dir, WANT.file)).equals(LIB), "the copy is still there, unchanged");
});

test("on again: the kept copy makes the clip with no question", async (t) => {
  const { dir, keep, sw, forClip } = setup(t);
  keep();
  await sw("off");
  const lines = await sw("on");
  assert.match(lines[0], /^Cisco's OpenH264 is on\. wywo makes the clip with the checked copy in /);
  assert.equal(lines.at(-1), CISCO_NOTICE);
  assert.deepEqual(await forClip({}, renderer), { path: join(dir, WANT.file) });
});

test("status changes nothing: it reports a copy that is not Cisco's without deleting it", async (t) => {
  const { dir, keep, sw, file } = setup(t);
  keep(Buffer.from("not Cisco's"));
  const lines = await sw("status");
  assert.equal(lines[0], "Cisco's OpenH264 is on (the default).");
  assert.match(lines[1], /is not Cisco's: its SHA-256 does not match\.$/);
  assert.equal(lines.at(-1), CISCO_NOTICE);
  assert.ok(existsSync(join(dir, WANT.file)));
  assert.equal(existsSync(file), false, "status saves no setting");

  await sw("off");
  assert.match((await sw("status"))[0], /^Cisco's OpenH264 is off, saved in .*settings\.json\.$/);
});

test("remove turns it off and deletes the copy and its licence; on then asks again before any download", async (t) => {
  const { dir, keep, sw, env, home } = setup(t);
  keep();
  const lines = await sw("remove");
  assert.match(lines[0], /^Cisco's OpenH264 is off, and its downloaded copy in .* is deleted\.$/);
  assert.equal(existsSync(dir), false);
  assert.equal(openh264Setting(env, home).on, false);
  assert.match((await sw("remove"))[0], /There was no downloaded copy to delete\./);
  assert.match((await sw("on"))[0], /wywo asks before downloading it from Cisco/);
});

test("a settings file that cannot be read keeps it off and says which file, rather than loading the library", async (t) => {
  const { keep, forClip, file } = setup(t);
  keep();
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, "{ not json");
  const got = await forClip({}, untouchable);
  assert.equal(got.path, null);
  assert.ok(got.why.includes(file) && got.why.includes("npx whileyouwereout --openh264 on"), got.why);
});

test("on macOS and Windows the switch says in one line that it does nothing there, and saves nothing", async (t) => {
  const { sw, file } = setup(t);
  for (const [platform, name] of [["darwin", "macOS"], ["win32", "Windows"]]) {
    const lines = await sw("off", platform);
    assert.equal(lines.length, 1);
    assert.match(lines[0], new RegExp(`only on Linux\\. On ${name} wywo makes the clip with the system's own H\\.264 encoder`));
  }
  assert.equal(existsSync(file), false);
});

test("every reason for no clip is in wywo's words and names wywo's own commands, never the renderer's --openh264 PATH", async (t) => {
  const { keep, forClip, sw } = setup(t);
  const reasons = [
    (await forClip({ noDownload: true })).why,
    (await openh264For({ o: {}, renderer, tty: false, interactive: false, env: {}, home: join(tmpdir(), "wywo-none"), pkgRoot: "" })).why,
  ];
  keep(Buffer.from("tampered"));
  reasons.push((await forClip({})).why);
  await sw("off");
  reasons.push((await forClip({}, untouchable)).why);
  for (const why of reasons) {
    assert.match(why, /npx whileyouwereout|--no-download|--yes-download/, why);
    assert.doesNotMatch(why, /PATH/, why);
  }
});

test("--openh264 takes on, off, status or remove; --verbose parses; help and the question say how to turn it off", () => {
  for (const a of ["on", "off", "status", "remove"]) assert.equal(parseArgs(["--openh264", a]).openh264, a);
  assert.throws(() => parseArgs(["--openh264", "/tmp/libopenh264.so"]), (e) => e instanceof UsageError && /on, off, status or remove/.test(e.message));
  assert.throws(() => parseArgs(["--openh264"]), UsageError);
  assert.equal(parseArgs(["--verbose"]).verbose, true);
  for (const a of ["on", "off", "status", "remove"]) assert.ok(HELP.includes(`--openh264 ${a}`), a);
  const asked = question({ ...WANT, url: "https://ciscobinary.openh264.org/x.so.bz2", bytes: 600_000 }, "/c").join("\n");
  assert.ok(asked.includes("You can turn it off any time with npx whileyouwereout --openh264 off"));
});
