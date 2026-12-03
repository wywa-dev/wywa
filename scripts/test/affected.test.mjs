import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const script = fileURLToPath(new URL("../affected.sh", import.meta.url));
const affected = (...paths) => spawnSync("sh", [script], { input: paths.join("\n") + "\n", encoding: "utf8" }).stdout.trim().split(" ").sort();

test("a change to share-link's shared rules checks every part that reads them, and the rest of share-link only the link", () => {
  assert.deepEqual(affected("share-link/shared/year.mjs"), ["check-cli", "check-link", "check-render", "check-score", "check-story"]);
  assert.deepEqual(affected("share-link/shared/lead.mjs"), ["check-cli", "check-link", "check-render", "check-score", "check-story"]);
  assert.deepEqual(affected("share-link/page.mjs"), ["check-link"]);
});

test("a change to what the home page's sky is built from checks the link, whose home.gen.mjs must be regenerated", () => {
  assert.deepEqual(affected("story/src/gl.ts"), ["check-cli", "check-link", "check-story"]);
  assert.deepEqual(affected("story/tsconfig.json"), ["check-cli", "check-link", "check-story"]);
  assert.deepEqual(affected("story/bun.lock"), ["check-cli", "check-link", "check-story"]);
  assert.deepEqual(affected("story/config/base.json"), ["check-cli", "check-link", "check-story"], "a tsconfig's extends may point at any JSON file in story/");
  assert.deepEqual(affected("render-native/tests/marks/golden.json"), ["check-link", "check-render", "check-story"]);
  assert.deepEqual(affected("story/scripts/check.ts"), ["check-cli", "check-story"]);
});
