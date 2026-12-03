// bun share-link/scripts/build-home.mjs [--check]
// node share-link/scripts/build-home.mjs --check-inputs
// Writes server/home.gen.mjs, everything the home page serves that is not plain text in
// server/home.mjs: the sky's script (home/sky/main.ts with story/src/gl.ts, bundled and minified),
// the eight archetype marks (render-native/tests/marks/golden.json), the Instrument Serif faces
// (home/fonts) and the preview card (home/wide.png, home/wide.json). Hosts import it, so no host
// reads a file or runs a bundler.
//
// The file's header holds one SHA-256 over every file under the roots in home-inputs.mjs and one
// over the rest of the file. --check (bun, make check-link) rebuilds and compares the whole file,
// and fails if bun bundled a file outside those roots; --check-inputs (node, the deploy builds)
// finds the files under the same roots itself and rehashes them and the body, so a deploy never
// depends on the bundler's version or on anything the checked file says. Line endings are read as
// LF throughout, so a checkout that turns them into CRLF passes both.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkSlot } from "../shared/media.mjs";
import { inputFiles, inputsDigest } from "./home-inputs.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const out = join(repo, "share-link/server/home.gen.mjs");

const lf = (s) => s.replace(/\r\n/g, "\n");
const sha = (data) => createHash("sha256").update(data).digest("hex");
/** The header's two digests and the body they cover. */
function parse(text) {
  const m = /^\/\/ Generated[^\n]*\n\/\/ inputs ([0-9a-f]{64})[^\n]*\n\/\/ body ([0-9a-f]{64})\n([\s\S]*)$/.exec(lf(text));
  return m && { inputs: m[1], body: m[2], rest: m[3] };
}

if (process.argv.includes("--check-inputs")) {
  let current = "";
  try {
    current = readFileSync(out, "utf8");
  } catch {}
  const h = parse(current);
  const files = inputFiles(repo);
  const why = !h ? "has no header of inputs" : inputsDigest(repo, files) !== h.inputs ? "is older than a file under the roots in share-link/scripts/home-inputs.mjs" : sha(h.rest) !== h.body ? "was edited by hand" : "";
  if (why) {
    console.error(`server/home.gen.mjs ${why}; run: bun share-link/scripts/build-home.mjs`);
    process.exit(1);
  }
  console.log(`home.gen.mjs matches the ${files.length} files under its roots`);
  process.exit(0);
}

if (typeof Bun === "undefined") {
  console.error("build-home: run it with bun, which bundles the sky (or with --check-inputs, which needs only node)");
  process.exit(1);
}

const built = await Bun.build({ entrypoints: [join(repo, "share-link/home/sky/main.ts")], target: "browser", format: "iife", minify: true, metafile: true });
if (!built.success) {
  console.error(`build-home: bundling home/sky/main.ts failed:\n${built.logs.join("\n")}`);
  process.exit(1);
}
const sky = (await built.outputs[0].text()).trim();
if (/<\/script|<!--/i.test(sky)) {
  console.error("build-home: the sky's bundle contains </script or <!-- and cannot be inlined");
  process.exit(1);
}
const bundled = Object.keys(built.metafile.inputs).map((p) => relative(repo, resolve(process.cwd(), p)).split("\\").join("/"));
const files = inputFiles(repo);
const outside = bundled.filter((p) => !files.includes(p));
if (outside.length) {
  console.error(`build-home: the sky's bundle reads ${outside.join(", ")}, outside the roots the deploy's check hashes; add them to INPUT_ROOTS in share-link/scripts/home-inputs.mjs`);
  process.exit(1);
}

/** The archetype ids in visiting order: the first to come forward is the first here. */
const ORDER = ["foreman", "free-rein", "night-shift", "delegator", "hawk", "marathoner", "sprinter", "polyglot"];
const GOLDEN = "render-native/tests/marks/golden.json";
const golden = JSON.parse(readFileSync(join(repo, GOLDEN), "utf8"));
const marks = ORDER.map((id) => {
  const m = golden.find((g) => g.name === `arch-${id}`);
  if (!m) throw new Error(`golden.json has no arch-${id}`);
  return { id, root: m.root, stars: m.stars.map(([x, y, w]) => [x, y, w]), edges: m.edges };
});

/** Bytes a host decodes only when it first serves them: base64, and the length a HEAD answer needs. */
const lazy = (buf) => `{ length: ${buf.length}, base64: "${buf.toString("base64")}" }`;
const FONTS = [
  ["regular", "instrument-serif", "normal"],
  ["italic", "instrument-serif-italic", "italic"],
];
const fonts = FONTS.map(([key, name, style]) => {
  const bytes = readFileSync(join(repo, `share-link/home/fonts/${name}.woff2`));
  return `  ${key}: { file: "${name}-${sha(bytes).slice(0, 10)}.woff2", style: "${style}", ...${lazy(bytes)} },`;
});

const CARD_FILE = "share-link/home/wide.png";
const CARD_INFO_FILE = "share-link/home/wide.json";
const card = readFileSync(join(repo, CARD_FILE));
const fit = checkSlot("wide", new Uint8Array(card));
if (!fit.ok) {
  console.error(`build-home: ${CARD_FILE}: ${fit.error}`);
  process.exit(1);
}
const cardInfo = JSON.parse(readFileSync(join(repo, CARD_INFO_FILE), "utf8"));

const rest = `export const SKY_JS = ${JSON.stringify(sky)};
export const MARKS = ${JSON.stringify(marks)};
export const DISPLAY_FONTS = {
${fonts.join("\n")}
};
export const CARD = ${lazy(card)};
export const CARD_INFO = ${JSON.stringify(cardInfo)};
`;
const text = `// Generated by share-link/scripts/build-home.mjs. Do not edit; run: bun share-link/scripts/build-home.mjs
// inputs ${inputsDigest(repo, files)} over the ${files.length} files under the roots in share-link/scripts/home-inputs.mjs
// body ${sha(rest)}
${rest}`;

if (process.argv.includes("--check")) {
  let current = "";
  try {
    current = readFileSync(out, "utf8");
  } catch {}
  if (lf(current) !== text) {
    console.error(`server/home.gen.mjs is out of date with the files it is made from; run: bun share-link/scripts/build-home.mjs (bun ${Bun.version} here; CI pins BUN_VERSION in .github/workflows/check.yml)`);
    process.exit(1);
  }
  console.log("home.gen.mjs is exactly what share-link/home/, story/src and the golden marks give");
} else {
  writeFileSync(out, text);
  console.log(`wrote ${out} (${text.length} bytes; sky ${sky.length}, card ${card.length}; ${files.length} inputs)`);
}
