import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "../scripts/measure/gen-heavy.ts");
const small = ["--gb", "0.002", "--files", "30"];

/** gen-heavy.ts with `args`, HOME set to `home`. */
function gen(home, ...args) {
  return spawnSync("bun", [script, ...small, ...args], { encoding: "utf8", timeout: 60_000, env: { ...process.env, HOME: home } });
}

function scratch() {
  const t = mkdtempSync(join(tmpdir(), "wywo-gen-heavy-"));
  const home = join(t, "home");
  mkdirSync(home);
  return { t, home };
}

test("two shards and --finish of one run write a home with unique prompt ids", () => {
  const { t, home } = scratch();
  const out = join(t, "made");
  try {
    for (const s of ["0/2", "1/2"]) assert.equal(gen(home, "--out", out, "--run", "a", "--shard", s).status, 0);
    assert.equal(gen(home, "--out", out, "--run", "a", "--finish").status, 0);
    assert.ok(existsSync(join(out, ".t3/userdata/statev2.sqlite")));
    const ids = [];
    for (const dir of readdirSync(join(out, ".claude/projects"))) {
      for (const f of readdirSync(join(out, ".claude/projects", dir)).filter((n) => n.endsWith(".jsonl"))) {
        for (const line of readFileSync(join(out, ".claude/projects", dir, f), "utf8").split("\n").filter(Boolean)) {
          const r = JSON.parse(line);
          if (r.uuid) ids.push(r.uuid);
        }
      }
    }
    assert.ok(ids.length > 10);
    assert.equal(new Set(ids).size, ids.length, "every event id is unique across files");
  } finally {
    rmSync(t, { recursive: true, force: true });
  }
});

test("a folder that is not empty, or another run's, is left alone", () => {
  const { t, home } = scratch();
  const out = join(t, "real");
  try {
    mkdirSync(join(out, ".claude"), { recursive: true });
    mkdirSync(join(out, ".t3/userdata"), { recursive: true });
    writeFileSync(join(out, ".claude/history.jsonl"), "SENTINEL-HISTORY\n");
    writeFileSync(join(out, ".t3/userdata/statev2.sqlite"), "SENTINEL-DB");
    const shard = gen(home, "--out", out, "--run", "a", "--shard", "0/1");
    assert.equal(shard.status, 2, shard.stderr);
    assert.match(shard.stderr, /not empty/);
    const finish = gen(home, "--out", out, "--run", "a", "--finish");
    assert.equal(finish.status, 2, finish.stderr);
    assert.equal(readFileSync(join(out, ".claude/history.jsonl"), "utf8"), "SENTINEL-HISTORY\n");
    assert.equal(readFileSync(join(out, ".t3/userdata/statev2.sqlite"), "utf8"), "SENTINEL-DB");
    assert.ok(!existsSync(join(out, ".gen")));

    const made = join(t, "made");
    assert.equal(gen(home, "--out", made, "--run", "a", "--shard", "0/1").status, 0);
    const other = gen(home, "--out", made, "--run", "b", "--finish");
    assert.equal(other.status, 2, other.stderr);
    assert.ok(!existsSync(join(made, ".claude/history.jsonl")));
    assert.equal(gen(home, "--out", made, "--run", "b", "--shard", "0/1").status, 2);
  } finally {
    rmSync(t, { recursive: true, force: true });
  }
});

test("a home folder, or a folder holding one, is refused, and so is a missing --run", () => {
  const { t, home } = scratch();
  try {
    for (const out of [home, t]) {
      const r = gen(home, "--out", out, "--run", "a", "--shard", "0/1");
      assert.equal(r.status, 2, r.stderr);
      assert.match(r.stderr, /home folder/);
    }
    assert.equal(gen(home, "--out", join(home, ".claude"), "--run", "a", "--shard", "0/1").status, 2);
    for (const made of [".gen", ".claude", ".codex", ".pi", ".t3"]) assert.ok(!existsSync(join(home, made)), `${made} written into the home`);
    const r = gen(home, "--out", join(t, "x"));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /--run/);
  } finally {
    rmSync(t, { recursive: true, force: true });
  }
});

test("a link cannot lead the output into an agent's folder, nor lend a folder another run's record", () => {
  const { t, home } = scratch();
  try {
    mkdirSync(join(home, ".claude"));
    writeFileSync(join(home, ".claude/history.jsonl"), "SENTINEL\n");
    symlinkSync(join(home, ".claude"), join(t, "alias"));
    const viaAlias = gen(home, "--out", join(t, "alias", "child"), "--run", "a", "--shard", "0/1");
    assert.equal(viaAlias.status, 2, viaAlias.stderr);
    assert.match(viaAlias.stderr, /agent's or app's folder/);
    assert.deepEqual(readdirSync(join(home, ".claude")), ["history.jsonl"]);

    const made = join(t, "made");
    assert.equal(gen(home, "--out", made, "--run", "a", "--shard", "0/1").status, 0);
    const victim = join(t, "victim");
    mkdirSync(victim);
    writeFileSync(join(victim, "SENTINEL"), "keep");
    symlinkSync(join(made, ".gen"), join(victim, ".gen"));
    for (const how of [["--shard", "0/1"], ["--finish"]]) {
      const r = gen(home, "--out", victim, "--run", "a", ...how);
      assert.equal(r.status, 2, r.stderr);
    }
    assert.deepEqual(readdirSync(victim).sort(), [".gen", "SENTINEL"]);
    assert.equal(readFileSync(join(victim, "SENTINEL"), "utf8"), "keep");
  } finally {
    rmSync(t, { recursive: true, force: true });
  }
});

test("an option with no value is refused before anything is made", () => {
  const { t, home } = scratch();
  try {
    const out = join(t, "made");
    for (const args of [["--out", out, "--run", "--shard", "0/1"], ["--out", out, "--run", "a", "--shard"], ["--out", "--run", "a"]]) {
      const r = gen(home, ...args);
      assert.equal(r.status, 2, `${args.join(" ")}: ${r.stderr}`);
      assert.match(r.stderr, /needs a value/);
    }
    assert.ok(!existsSync(out));
  } finally {
    rmSync(t, { recursive: true, force: true });
  }
});

test("an agent's folder is protected whatever the case of its name", () => {
  const { t, home } = scratch();
  try {
    mkdirSync(join(home, ".CoDeX"));
    const r = gen(home, "--out", join(home, ".codex", "test"), "--run", "a", "--shard", "0/1");
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /agent's or app's folder/);
    assert.deepEqual(readdirSync(join(home, ".CoDeX")), []);
  } finally {
    rmSync(t, { recursive: true, force: true });
  }
});

test("a link planted where the run record is written cannot redirect it", () => {
  const { t, home } = scratch();
  try {
    const canary = join(t, "canary");
    writeFileSync(canary, "keep");
    const out = join(t, "made");
    const r = spawnSync("bun", [script, ...small, "--out", out, "--run", "a", "--shard", "0/1"], { encoding: "utf8", timeout: 60_000, env: { ...process.env, HOME: home, GEN_HEAVY_TEST_PLANT: canary } });
    assert.equal(r.status, 2, r.stderr);
    assert.equal(readFileSync(canary, "utf8"), "keep");
    assert.ok(!existsSync(join(out, ".gen", "run.json")), "no record published");
  } finally {
    rmSync(t, { recursive: true, force: true });
  }
});

test("--finish waits for every planned shard", () => {
  const { t, home } = scratch();
  const out = join(t, "made");
  try {
    assert.equal(gen(home, "--out", out, "--run", "a", "--shard", "0/2").status, 0);
    const r = gen(home, "--out", out, "--run", "a", "--finish");
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /1\/2 did not finish/);
    assert.ok(!existsSync(join(out, ".claude/history.jsonl")));
  } finally {
    rmSync(t, { recursive: true, force: true });
  }
});
