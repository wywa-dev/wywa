// The files server/home.gen.mjs is made from, found from fixed roots rather than read from the file
// being checked, and one SHA-256 over them. scripts/build-home.mjs records the digest when it
// writes the module and recomputes it for --check-inputs; the tests use the same two functions.
// The set errs on the side of too many files: an unrelated edit under a root only means running
// build-home again, which make check-link would ask for anyway.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

/** Folders taken whole and single files, relative to the repo. */
export const INPUT_ROOTS = [
  "share-link/home", // the sky's sources, the fonts, the card and what it shows
  "story/src", // gl.ts and everything beside it that it may import
  "share-link/shared", // the generator's own imports
  "share-link/scripts/build-home.mjs",
  "share-link/scripts/home-inputs.mjs",
  "render-native/tests/marks/golden.json",
  "look/constellation.json",
];
/** Folders whose bundler settings change how bun resolves or compiles the sky, wherever they appear. */
const CONFIG_DIRS = ["", "share-link", "story", "look"];
const CONFIG = /^(tsconfig.*\.json|jsconfig.*\.json|package\.json|bun\.lockb?|bunfig\.toml|\.npmrc)$/;
const SKIP = new Set([".DS_Store", "node_modules"]);
const TEXT = /\.(ts|tsx|mts|js|mjs|json|txt|toml|lock|npmrc)$/;

/** tsconfig and jsconfig files: JSON with comments and trailing commas. */
function readConfig(abs) {
  const text = readFileSync(abs, "utf8");
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === "/" && text[i + 1] === "/") while (i < text.length && text[i] !== "\n") i++;
    else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2);
      if (i < 0) break;
      i++;
    } else out += c;
  }
  try {
    return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
  } catch (e) {
    throw new Error(`home-inputs: cannot read ${abs}: ${e.message}`);
  }
}

/** Where a config's `extends` entry points, as TypeScript and bun look for it; throws when it finds nothing. */
function resolveExtends(fromAbs, spec) {
  const tries = [];
  if (/^(\.{1,2}\/|\/)/.test(spec)) {
    const base = resolve(dirname(fromAbs), spec);
    tries.push(base, `${base}.json`, join(base, "tsconfig.json"));
  } else {
    for (let dir = dirname(fromAbs); ; dir = dirname(dir)) {
      const base = join(dir, "node_modules", spec);
      tries.push(base, `${base}.json`, join(base, "tsconfig.json"));
      const pkg = join(base, "package.json");
      if (existsSync(pkg)) {
        const field = JSON.parse(readFileSync(pkg, "utf8")).tsconfig;
        if (typeof field === "string") tries.push(join(base, field));
      }
      if (dirname(dir) === dir) break;
    }
  }
  const hit = tries.find((t) => existsSync(t) && statSync(t).isFile());
  if (!hit) throw new Error(`home-inputs: ${fromAbs} extends "${spec}", which cannot be found`);
  return hit;
}

/** Every input file that exists, repo-relative with forward slashes, sorted. */
export function inputFiles(repo) {
  const found = new Set();
  const walk = (rel) => {
    const abs = join(repo, rel);
    if (!existsSync(abs)) return;
    if (!statSync(abs).isDirectory()) return void found.add(rel);
    for (const name of readdirSync(abs)) if (!SKIP.has(name)) walk(`${rel}/${name}`);
  };
  for (const r of INPUT_ROOTS) walk(r);
  for (const d of CONFIG_DIRS) {
    const abs = join(repo, d);
    if (!existsSync(abs)) continue;
    for (const name of readdirSync(abs)) if (CONFIG.test(name) && statSync(join(abs, name)).isFile()) found.add(d ? `${d}/${name}` : name);
  }
  // A tsconfig's settings may live in the files it extends, here or in node_modules: follow every chain.
  const queue = [...found].filter((p) => /(^|\/)[tj]sconfig[^/]*\.json$/.test(p));
  const seen = new Set(queue);
  while (queue.length) {
    const from = join(repo, queue.shift());
    const ext = readConfig(from).extends;
    for (const spec of ext === undefined ? [] : Array.isArray(ext) ? ext : [ext]) {
      if (typeof spec !== "string") throw new Error(`home-inputs: ${from} has an extends entry that is not a path`);
      const rel = relative(repo, resolveExtends(from, spec)).split("\\").join("/");
      if (rel.startsWith("../")) throw new Error(`home-inputs: ${from} extends ${rel}, outside the repo`);
      found.add(rel);
      if (!seen.has(rel)) seen.add(rel), queue.push(rel);
    }
  }
  return [...found].sort();
}

/** One digest over the files, each as its path and its bytes, text read with LF line endings. */
export function inputsDigest(repo, files) {
  const h = createHash("sha256");
  for (const p of files) {
    const bytes = readFileSync(join(repo, p));
    h.update(`${p}\0`).update(TEXT.test(p) ? bytes.toString("utf8").replace(/\r\n/g, "\n") : bytes).update("\0");
  }
  return h.digest("hex");
}
