import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { ARCHETYPE_NAMES, SMARTER_MODE_PROMISE } from "../server/copy.mjs";
import { CARD, CARD_INFO, DISPLAY_FONTS, MARKS } from "../server/home.gen.mjs";
import { archetypeMarks, CARD_PATH, DEEP, GITHUB_URL, HERO } from "../server/home.mjs";
import { FONT_FILE } from "../server/look.gen.mjs";
import { esc } from "../server/page.mjs";
import { leadValues } from "../shared/lead.mjs";
import { checkSlot } from "../shared/media.mjs";
import { inputFiles, inputsDigest } from "../scripts/home-inputs.mjs";
import { inlineParts, TMP, withServer } from "./helpers.mjs";
import { REPO, sampleRecap } from "./synthetic.mjs";

const hash = (text) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;
const directives = (csp) => Object.fromEntries(csp.split(";").map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v.join(" ")]));
const decode = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const metaOf = (html) => {
  const head = html.slice(0, html.indexOf("</head>"));
  const tags = {};
  for (const m of head.matchAll(/<meta\s+([^>]+?)\s*\/?>/g)) {
    const a = Object.fromEntries([...m[1].matchAll(/([a-z:-]+)="([^"]*)"/g)].map((x) => [x[1], decode(x[2])]));
    if ((a.property ?? a.name) && !((a.property ?? a.name) in tags)) tags[a.property ?? a.name] = a.content;
  }
  return { tags, headBytes: Buffer.byteLength(head) };
};
const home = (fn) => withServer({}, async (server) => fn(server, await fetch(`${server.url}/`)));

test("the home page sets its words for every reader and hides the sky from them, under a policy of hashes alone", () =>
  home(async (server, res) => {
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("set-cookie"), null);
    const html = await res.text();
    const csp = res.headers.get("content-security-policy");
    const { scripts, styles } = inlineParts(html);
    assert.equal(scripts.length, 1, "one script runs; the marks are a JSON data block");
    assert.equal(styles.length, 1);
    assert.deepEqual(directives(csp), {
      "default-src": "'none'",
      "script-src": hash(scripts[0]),
      "style-src": hash(styles[0]),
      "img-src": "'self'",
      "font-src": "'self'",
      "connect-src": "'none'",
      "frame-ancestors": "'none'",
      "require-trusted-types-for": "'script'",
      "trusted-types": "'none'",
      "base-uri": "'none'",
      "form-action": "'none'",
    });
    assert.doesNotMatch(html, /\sstyle="/, "no style attributes, which a hash policy blocks");
    assert.doesNotMatch(html, /data:font|url\(data:/, "no font is inlined as a data URL");
    assert.doesNotMatch(html, /<script[^>]+src=|<link[^>]+rel="(stylesheet|preconnect)"|<iframe/i, "no script, style or frame loads from anywhere");

    assert.match(html, /<div class="sky" aria-hidden="true"><canvas><\/canvas><p class="name"><\/p><\/div>/);
    assert.ok(html.includes(`<h1><span>${esc(HERO.h1[0])}</span> <span class="end">${esc(HERO.h1[1]).replace(" were away", " were&nbsp;away")}</span></h1>`), "were away stays on one line");
    for (const line of HERO.lede) assert.ok(html.replace(/<span class="nw">([^<]*)<\/span>/g, "$1").includes(`<span>${esc(line)}</span>`), line);
    assert.ok(html.includes('<span class="nw">one-minute</span>') && styles[0].includes(".lede .nw{display:inline;white-space:nowrap}"), "a phone never breaks one-minute at its hyphen");
    assert.ok(styles[0].includes(".sky [hidden]{display:none}"), "a sky that gives up hides its canvas and name, which display:block would otherwise keep");
    assert.ok(HERO.lede[0].includes("Claude Code, Codex, T3 Code and Pi"), "the source list includes Pi");
    for (const line of [DEEP.h2, ...DEEP.lines, DEEP.close]) assert.ok(html.includes(esc(line)), line);
    const codes = [...html.matchAll(/<code>([^<]*)<\/code>/g)].map((m) => m[1]);
    assert.deepEqual(codes, ["npx wywa", "npx wywa"]);
    assert.equal([...html.matchAll(/<button class="copy[^"]*" type="button" data-copy="npx wywa" aria-label="Copy the command npx wywa">/g)].length, 2, "each command is a copy button");
    assert.match(styles[0], /\.copy code\{[^}]*font-variant-ligatures:none;font-feature-settings:"liga" 0,"clig" 0,"calt" 0/);
    const external = [...html.matchAll(/<a [^>]*href="([^"#][^"]*)"/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(external)], [GITHUB_URL], "the only link off the page is the source");
    assert.ok(!/WYWO/.test(html), "the brand is never WYWO");
    assert.equal(metaOf(html).tags["og:site_name"], "while you were away", "meta tags keep plain spaces");
  }));

test("the home page's promise keeps the SPEC's privacy promises, and the README and terminal keep the full smarter-mode promise", () => {
  const spec = readFileSync(join(REPO, "docs/SPEC.md"), "utf8");
  const plain = (s) => s.replace(/’/g, "'");
  const specPromise = /\*\*Promise \(README, terminal\):\*\* "([^"]+)"/.exec(spec)?.[1];
  assert.equal(SMARTER_MODE_PROMISE, specPromise, "SMARTER_MODE_PROMISE matches docs/SPEC.md word for word");
  for (const path of ["README.md", "cli/README.md"]) {
    assert.ok(readFileSync(join(REPO, path), "utf8").split(/\r?\n/).includes(`> ${SMARTER_MODE_PROMISE}`), `${path} quotes SMARTER_MODE_PROMISE word for word`);
  }
  assert.ok(readFileSync(join(REPO, "cli/lib/agent/consent.js"), "utf8").includes(`const PROMISE = ${JSON.stringify(SMARTER_MODE_PROMISE)};`), "cli/lib/agent/consent.js quotes it word for word");
  const homeLine = /under "We don't want your prompts\.": "([^"]+)"/.exec(spec)?.[1];
  assert.ok(homeLine, "docs/SPEC.md quotes the home page's smarter-mode line");
  assert.equal(plain(DEEP.lines[3]), homeLine, "the home page's smarter-mode line is the one docs/SPEC.md quotes");
  assert.equal(plain(DEEP.h2), "We don't want your prompts.");
  const text = DEEP.lines.join(" ");
  assert.match(text, /only files already on your machine/, "it reads only this machine");
  assert.equal(DEEP.lines[1], "Opening a post uploads only the wide card, the post numbers, the year and the constellation.");
  assert.ok(spec.includes(DEEP.lines[1]), "the SPEC states what posting uploads");
  assert.ok(readFileSync(join(REPO, "README.md"), "utf8").includes(DEEP.lines[1]), "the README states what posting uploads");
  assert.match(text, /full share link and it uploads only what you approve/, "a link uploads only what the person approves");
  assert.match(text, /only your own Claude or Codex/, "the smarter mode asks only their own agent");
});

test("the fonts load from /a/ under content-hashed names, preloaded, as woff2 cached for a year", () =>
  home(async (server, res) => {
    const html = await res.text();
    const css = inlineParts(html).styles[0];
    const faces = [...css.matchAll(/@font-face\{font-family:("Instrument Serif"|Jost);src:url\(([^)]+)\) format\("woff2"\);[^}]*font-display:(block|swap)\}/g)].map((m) => ({ family: m[1], url: m[2], display: m[3] }));
    assert.deepEqual(faces.map((f) => f.url), [`/a/${FONT_FILE}`, `/a/${DISPLAY_FONTS.regular.file}`, `/a/${DISPLAY_FONTS.italic.file}`]);
    assert.deepEqual(faces.map((f) => f.display), ["swap", "block", "block"], "the headline waits for its face rather than flashing Georgia");
    const preloads = [...html.matchAll(/<link rel="preload" href="([^"]+)" as="font" type="font\/woff2" crossorigin>/g)].map((m) => m[1]);
    assert.deepEqual(preloads, faces.map((f) => f.url), "every face the first screen sets is preloaded");
    const files = { [`/a/${FONT_FILE}`]: "look/fonts/jost-latin-wght.woff2", [`/a/${DISPLAY_FONTS.regular.file}`]: "share-link/home/fonts/instrument-serif.woff2", [`/a/${DISPLAY_FONTS.italic.file}`]: "share-link/home/fonts/instrument-serif-italic.woff2" };
    for (const [url, path] of Object.entries(files)) {
      const want = readFileSync(join(REPO, path));
      assert.match(url, new RegExp(`-${createHash("sha256").update(want).digest("hex").slice(0, 10)}\\.woff2$`), `${url} is named for its bytes, so a year's cache is safe`);
      const r = await fetch(`${server.url}${url}`);
      assert.equal(r.status, 200, url);
      assert.equal(r.headers.get("content-type"), "font/woff2", url);
      assert.equal(r.headers.get("cache-control"), "public, max-age=31536000, immutable", url);
      assert.equal(r.headers.get("x-content-type-options"), "nosniff", url);
      assert.deepEqual(Buffer.from(await r.arrayBuffer()), want, `${url} serves ${path}`);
      const head = await fetch(`${server.url}${url}`, { method: "HEAD" });
      assert.equal(head.headers.get("content-length"), String(want.length));
    }
    assert.equal((await fetch(`${server.url}/a/instrument-serif-0000000000.woff2`)).status, 404, "an old or made-up name is not served");
    assert.ok(readFileSync(join(REPO, "share-link/home/fonts/InstrumentSerif-OFL.txt"), "utf8").includes("SIL Open Font License, Version 1.1"), "the licence travels with the font");
  }));

test("the home page unfurls as a large card of the sample, and search engines may index it", () =>
  home(async (server) => {
    const html = await (await fetch(`${server.url}/`, { headers: { "user-agent": "Twitterbot/1.0" } })).text();
    const { tags, headBytes } = metaOf(html);
    assert.ok(headBytes < 16_384, `head ${headBytes} bytes`);
    assert.ok(!("robots" in tags), "no noindex on the home page");
    assert.equal(tags["og:title"], "while you were away");
    assert.equal(tags["og:url"], `${server.url}/`);
    assert.equal(tags["og:image"], `${server.url}${CARD_PATH}`);
    assert.equal(tags["og:image:width"], "1200");
    assert.equal(tags["og:image:height"], "675");
    assert.equal(tags["twitter:card"], "summary_large_image");
    assert.equal(tags["twitter:image"], tags["og:image"]);
    assert.ok(tags["og:description"].includes("npx wywa") && tags["og:description"].length <= 200);
    assert.equal(tags["og:image:alt"], `A made-up developer's 2026 constellation, ${ARCHETYPE_NAMES.foreman}: 188 hours their agents worked without them; 21 agents at once, at their peak. while you were away, npx wywa`);

    const img = await fetch(tags["og:image"], { headers: { "user-agent": "Twitterbot/1.0" } });
    assert.equal(img.status, 200);
    assert.equal(img.headers.get("content-type"), "image/png");
    assert.ok(checkSlot("wide", new Uint8Array(await img.arrayBuffer())).ok, "1200 × 675, image chunks only, under 5 MB");
    const head = await fetch(tags["og:image"], { method: "HEAD" });
    assert.equal(head.headers.get("content-length"), String(CARD.length), "HEAD gives the card's length");
    assert.equal((await fetch(`${server.url}/sample`)).status, 404, "the old home page's story frame is gone");
  }));

test("with no home page given, a host serves the plain page and none of the home page's files", async () => {
  await withServer({ home: null }, async (server) => {
    const res = await fetch(`${server.url}/`);
    assert.equal(res.status, 200);
    assert.ok(!(await res.text()).includes('id="marks"'), "the plain page, not the sky");
    assert.equal((await fetch(`${server.url}${CARD_PATH}`)).status, 404);
    assert.equal((await fetch(`${server.url}/a/${DISPLAY_FONTS.regular.file}`)).status, 404);
  });
});

test("home.gen.mjs carries the card, the fonts and the marks as they are in the repo", () => {
  const bytes = (f) => Buffer.from(f.base64, "base64");
  assert.deepEqual(bytes(CARD), readFileSync(join(REPO, "share-link/home/wide.png")), "run: bun share-link/scripts/build-home.mjs");
  assert.equal(CARD.length, bytes(CARD).length);
  assert.deepEqual(CARD_INFO, JSON.parse(readFileSync(join(REPO, "share-link/home/wide.json"), "utf8")), "run: bun share-link/scripts/build-home.mjs");
  assert.deepEqual(bytes(DISPLAY_FONTS.regular), readFileSync(join(REPO, "share-link/home/fonts/instrument-serif.woff2")));
  assert.deepEqual(bytes(DISPLAY_FONTS.italic), readFileSync(join(REPO, "share-link/home/fonts/instrument-serif-italic.woff2")));
  const golden = JSON.parse(readFileSync(join(REPO, "render-native/tests/marks/golden.json"), "utf8"));
  for (const m of MARKS) {
    const g = golden.find((x) => x.name === `arch-${m.id}`);
    assert.deepEqual({ root: m.root, stars: m.stars, edges: m.edges }, { root: g.root, stars: g.stars.map(([x, y, w]) => [x, y, w]), edges: g.edges }, `${m.id} is its golden mark`);
  }
});

test("the sky's constellations are the eight archetypes' golden marks, named as the command names them", () => {
  const marks = archetypeMarks();
  assert.equal(marks.length, 8);
  assert.equal(marks[0].name, "The Conductor", "the first visitor");
  const names = new Set(Object.entries(ARCHETYPE_NAMES).filter(([id]) => id !== "open-sky").map(([, n]) => n));
  assert.deepEqual(new Set(marks.map((m) => m.name)), names);
  for (const m of marks) {
    assert.ok(m.stars.length >= 6 && m.edges.length >= m.stars.length - 1, `${m.name} is a whole figure`);
    assert.ok(m.edges.flat().every((v) => v >= 0 && v < m.stars.length));
  }
});

test("the preview card shows what the sample's story ends on", () => {
  const info = JSON.parse(readFileSync(join(REPO, "share-link/home/wide.json"), "utf8"));
  const recap = sampleRecap();
  const want = { year: Number(recap.period.to.slice(0, 4)), archetype: recap.archetype.id, lead: leadValues(recap) };
  assert.deepEqual(
    { year: info.year, archetype: info.archetype, lead: info.lead },
    want,
    "fixtures/recap.sample.json changed what its card shows; render it again: wywo-render cards fixtures/recap.sample.json --out-dir DIR, copy card-1200x675.png to share-link/home/wide.png, update wide.json and run bun share-link/scripts/build-home.mjs",
  );
  assert.ok(checkSlot("wide", new Uint8Array(readFileSync(join(REPO, "share-link/home/wide.png")))).ok);
});

test("GITHUB_URL is written in one place across share-link/server", () => {
  const serverDir = join(REPO, "share-link/server");
  const matches = [];
  for (const name of readdirSync(serverDir)) {
    if (!name.endsWith(".mjs") || name.endsWith(".gen.mjs")) continue;
    const found = readFileSync(join(serverDir, name), "utf8").match(/https:\/\/github\.com\/[^\s"'`<>]+/g) ?? [];
    for (const url of found) matches.push({ file: name, url });
  }
  assert.deepEqual(matches, [{ file: "copy.mjs", url: GITHUB_URL }]);
});

test("the deploy builds' checks of the generated modules pass with node alone, whatever bundler the machine has", () => {
  for (const args of [["share-link/scripts/build-home.mjs", "--check-inputs"], ["share-link/scripts/build-look.mjs", "--check"]]) {
    const r = spawnSync(process.execPath, args, { cwd: REPO, encoding: "utf8" });
    assert.equal(r.status, 0, `${args.join(" ")}: ${r.stderr}`);
  }
  for (const f of ["home.gen.mjs", "look.gen.mjs"]) {
    const attr = spawnSync("git", ["check-attr", "eol", `share-link/server/${f}`], { cwd: REPO, encoding: "utf8" }).stdout;
    assert.match(attr, /eol: lf/, `${f} is checked out with LF on every machine`);
  }
});

/** A scratch copy of everything home.gen.mjs is made from, and the module itself, where build-home --check-inputs can be run against edits. */
function scratchRepo() {
  const dir = mkdtempSync(join(TMP, "home-inputs-"));
  for (const p of [...inputFiles(REPO), "share-link/server/home.gen.mjs"]) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    copyFileSync(join(REPO, p), join(dir, p));
  }
  const check = () => spawnSync(process.execPath, [join(dir, "share-link/scripts/build-home.mjs"), "--check-inputs"], { cwd: dir, encoding: "utf8" });
  return { dir, check, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("the deploy's check finds the inputs itself, so a bundler setting, a new source or a doctored header cannot slip past it", () => {
  mkdirSync(TMP, { recursive: true });
  const cases = {
    "story/tsconfig.json changes": (dir) => writeFileSync(join(dir, "story/tsconfig.json"), readFileSync(join(dir, "story/tsconfig.json"), "utf8").replace('"strict": true', '"strict": false')),
    "a tsconfig appears in story/src": (dir) => writeFileSync(join(dir, "story/src/tsconfig.json"), '{ "compilerOptions": { "jsx": "react" } }\n'),
    "a new source appears in story/src": (dir) => writeFileSync(join(dir, "story/src/extra.ts"), "export const extra = 1;\n"),
    "a source changes and the header's digest is recomputed without it": (dir) => {
      writeFileSync(join(dir, "story/src/gl.ts"), `${readFileSync(join(dir, "story/src/gl.ts"), "utf8")}\nexport const changed = 1;\n`);
      const gen = join(dir, "share-link/server/home.gen.mjs");
      const forged = inputsDigest(dir, inputFiles(dir).filter((p) => p !== "story/src/gl.ts"));
      writeFileSync(gen, readFileSync(gen, "utf8").replace(/^(\/\/ inputs )[0-9a-f]{64}/m, `$1${forged}`));
    },
  };
  const clean = scratchRepo();
  try {
    assert.equal(clean.check().status, 0, `an untouched copy passes: ${clean.check().stderr}`);
  } finally {
    clean.done();
  }
  for (const [what, edit] of Object.entries(cases)) {
    const s = scratchRepo();
    try {
      edit(s.dir);
      const r = s.check();
      assert.equal(r.status, 1, `${what}: --check-inputs must fail`);
      assert.match(r.stderr, /older than a file under the roots/, what);
    } finally {
      s.done();
    }
  }
});

test("the deploy's check follows every tsconfig's extends chain, relative or through node_modules, and refuses one it cannot resolve", () => {
  mkdirSync(TMP, { recursive: true });
  const write = (dir, p, text) => (mkdirSync(dirname(join(dir, p)), { recursive: true }), writeFileSync(join(dir, p), text));
  const restamp = (dir) => {
    const gen = join(dir, "share-link/server/home.gen.mjs");
    writeFileSync(gen, readFileSync(gen, "utf8").replace(/^(\/\/ inputs )[0-9a-f]{64}/m, `$1${inputsDigest(dir, inputFiles(dir))}`));
  };
  const extend = (dir, ext) => {
    const tsconfig = readFileSync(join(REPO, "story/tsconfig.json"), "utf8");
    write(dir, "story/tsconfig.json", tsconfig.replace("{", `{\n  // settings shared with other packages\n  "extends": ${JSON.stringify(ext)},`));
  };
  const s = scratchRepo();
  try {
    write(s.dir, "story/config/base.json", '{ "compilerOptions": { "useDefineForClassFields": true } }\n');
    write(s.dir, "story/node_modules/@wywo-test/tsconfig/package.json", '{ "name": "@wywo-test/tsconfig", "tsconfig": "strict.json" }\n');
    write(s.dir, "story/node_modules/@wywo-test/tsconfig/strict.json", '{ "compilerOptions": { "strict": true, }, }\n');
    extend(s.dir, ["./config/base.json", "@wywo-test/tsconfig"]);
    const files = inputFiles(s.dir);
    for (const p of ["story/config/base.json", "story/node_modules/@wywo-test/tsconfig/strict.json"]) assert.ok(files.includes(p), `${p} is an input once story/tsconfig.json extends it`);
    restamp(s.dir);
    assert.equal(s.check().status, 0, "regenerated after the extends was added, the copy passes");
    write(s.dir, "story/config/base.json", '{ "compilerOptions": { "useDefineForClassFields": false } }\n');
    assert.equal(s.check().status, 1, "only the extended base.json changes: --check-inputs must fail");
    restamp(s.dir);
    write(s.dir, "story/node_modules/@wywo-test/tsconfig/strict.json", '{ "compilerOptions": { "strict": false } }\n');
    assert.equal(s.check().status, 1, "only the extended package's tsconfig changes: --check-inputs must fail");
    extend(s.dir, "./config/missing.json");
    const r = s.check();
    assert.notEqual(r.status, 0, "an extends that resolves to nothing stops the check");
    assert.match(r.stderr, /extends "\.\/config\/missing\.json", which cannot be found/);
  } finally {
    s.done();
  }
});
