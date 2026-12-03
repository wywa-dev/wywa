import { test } from "bun:test";
import assert from "node:assert/strict";
import { lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("--exclusive creates a private score and refuses to overwrite a file or symlink", () => {
  const dir = mkdtempSync(join(tmpdir(), "wywo-score-"));
  try {
    const cues = join(dir, "cues.json");
    const out = join(dir, "score.wav");
    writeFileSync(cues, JSON.stringify([{ scene: "year", startMs: 0, endMs: 200 }]));
    const score = (path: string) => Bun.spawnSync([
      process.execPath, join(import.meta.dir, "../src/cli.ts"), "--exclusive",
      "--recap", join(import.meta.dir, "../../fixtures/edge/one-day.json"), "--cues", cues, "--out", path,
    ], { timeout: 5000 });
    const made = score(out);
    assert.equal(made.exitCode, 0, made.stderr.toString());
    assert.equal(readFileSync(out).subarray(0, 4).toString(), "RIFF");
    if (process.platform !== "win32") assert.equal(lstatSync(out).mode & 0o777, 0o600);
    const user = join(dir, "user.wav");
    writeFileSync(user, "user data");
    const refuse = (path: string) => {
      const r = score(path);
      assert.notEqual(r.exitCode, 0);
      assert.match(r.stderr.toString(), /EEXIST/);
      assert.equal(readFileSync(user, "utf8"), "user data");
    };
    refuse(user);
    if (process.platform !== "win32") {
      const alias = join(dir, "alias.wav");
      symlinkSync(user, alias);
      refuse(alias);
      assert.ok(lstatSync(alias).isSymbolicLink());
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
