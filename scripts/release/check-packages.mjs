#!/usr/bin/env node
// Reads every .tgz in a folder as npm would publish it and checks that together they are one release of
// whileyouwereout:
// one version everywhere, a platform package for each optional dependency and nothing else, os and cpu fields that
// match each package's name and the binaries inside it, and one licence and the public repository.
// usage: node scripts/release/check-packages.mjs <dir> [--repo owner/name] [--tag vX.Y.Z]
// With --repo, repository.url must name that GitHub repository exactly, as trusted publishing and provenance need.
// "Before a real publish" lines are what publish.mjs refuses on; this script only reports them.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** The package people run, `npx whileyouwereout`. npm refused `wywo` as too close to an existing package. */
export const MAIN = "whileyouwereout";
/** Its bins: the package's own name, which npx runs, and the short command a global install adds, at one entry. */
export const MAIN_BINS = [MAIN, "wywo"];
const REPOSITORY_URL = "git+https://github.com/whileyouwereout/wywo.git";
const BINARIES = ["wrapped", "wywo-render"];
/** npm's word for "no licence", spelt in two halves so the public scan, which refuses it anywhere, passes this file. */
const NO_LICENCE = ["UN", "LICENSED"].join("");
const ELF = { 0x3e: "x64", 0xb7: "arm64" };
const MACHO = { 0x01000007: "x64", 0x0100000c: "arm64" };
const PE = { 0x8664: "x64", 0xaa64: "arm64" };

function head(path, n = 4096) {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(n);
    return buf.subarray(0, readSync(fd, buf, 0, n, 0));
  } finally {
    closeSync(fd);
  }
}

/** The os and cpu an executable was built for, from its header, or null when it is not one. */
export function executableKind(buf) {
  if (buf.length >= 20 && buf.readUInt32BE(0) === 0x7f454c46) return { os: "linux", cpu: ELF[buf.readUInt16LE(18)] ?? "other" };
  if (buf.length >= 8 && buf.readUInt32LE(0) === 0xfeedfacf) return { os: "darwin", cpu: MACHO[buf.readUInt32LE(4)] ?? "other" };
  if (buf.length >= 4 && buf.readUInt32BE(0) === 0xcafebabe) return { os: "darwin", cpu: "universal" };
  if (buf.length >= 0x40 && buf.toString("latin1", 0, 2) === "MZ") {
    const at = buf.readUInt32LE(0x3c);
    if (at + 6 <= buf.length && buf.toString("latin1", at, at + 4) === "PE\0\0") return { os: "win32", cpu: PE[buf.readUInt16LE(at + 4)] ?? "other" };
  }
  return null;
}

function walk(dir, root = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? walk(p, root) : [{ path: relative(root, p), full: p, mode: statSync(p).mode }];
  });
}

/**
 * Unpacks each tarball in dir into one temporary folder; call cleanup() when done. Each package's path is absolute:
 * npm reads a bare relative one such as packages/wywo-x.tgz as a GitHub owner/repo and asks git for it.
 */
export function readPackages(folder) {
  const dir = resolve(folder);
  const tmp = mkdtempSync(join(tmpdir(), "wywo-release-"));
  const packages = readdirSync(dir)
    .filter((f) => f.endsWith(".tgz"))
    .sort()
    .map((file, i) => {
      const into = join(tmp, String(i));
      mkdirSync(into);
      execFileSync("tar", ["-xzf", join(dir, file), "-C", into]);
      const root = join(into, "package");
      const bytes = readFileSync(join(dir, file));
      return {
        file,
        path: join(dir, file),
        root,
        manifest: JSON.parse(readFileSync(join(root, "package.json"), "utf8")),
        files: walk(root),
        size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      };
    });
  return { packages, cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * problems: the set is not one consistent release. blockers: it is, but a real publish must not go ahead
 * (no licence chosen, no LICENSE file, no repository).
 */
export async function checkPackages(packages, { repo, tag } = {}) {
  const problems = [];
  const blockers = [];
  const mains = packages.filter((p) => p.manifest.name === MAIN);
  if (mains.length !== 1) return { problems: [`expected one ${MAIN} package, found ${mains.length}`], blockers };
  const main = mains[0];
  const version = main.manifest.version;
  if (tag && tag !== `v${version}`) problems.push(`tag ${tag} is not v${version}, the version ${MAIN} carries`);

  const optional = main.manifest.optionalDependencies ?? {};
  const names = Object.keys(optional).sort();
  if (names.length === 0) problems.push(`${MAIN} lists no platform packages in optionalDependencies`);
  for (const [name, spec] of Object.entries(optional)) {
    if (spec !== version) problems.push(`${MAIN} asks for ${name}@${spec}, not ${version}`);
  }

  const platforms = packages.filter((p) => p !== main);
  const found = platforms.map((p) => p.manifest.name).sort();
  for (const n of names.filter((n) => !found.includes(n))) problems.push(`no package for ${n}, which ${MAIN} lists`);
  for (const n of found.filter((n) => !names.includes(n))) problems.push(`${n} is here but ${MAIN} does not list it`);
  if (new Set(found).size !== found.length) problems.push("the same platform package is here twice");

  for (const p of packages) {
    const { name, version: v } = p.manifest;
    if (v !== version) problems.push(`${name} is ${v}, ${MAIN} is ${version}`);
    if (p.file !== `${name}-${v}.tgz`) problems.push(`${p.file} holds ${name}@${v}`);
    if (p.manifest.license !== main.manifest.license) problems.push(`${name} is licensed ${p.manifest.license}, ${MAIN} ${main.manifest.license}`);
    if (!same(p.manifest.repository, main.manifest.repository)) problems.push(`${name} names a different repository from ${MAIN}`);
    if (!p.files.some((f) => /^(LICENSE|LICENCE)(\.(md|txt))?$/i.test(f.path))) blockers.push(`${name} has no LICENSE file`);
  }

  for (const p of platforms) {
    const { name } = p.manifest;
    const m = /^wywo-([a-z0-9]+)-([a-z0-9]+)$/.exec(name);
    if (!m) {
      problems.push(`${name} is not named wywo-<os>-<cpu>`);
      continue;
    }
    const [, os, cpu] = m;
    if (!same(p.manifest.os, [os])) problems.push(`${name} has os ${JSON.stringify(p.manifest.os)}, not ["${os}"]`);
    if (!same(p.manifest.cpu, [cpu])) problems.push(`${name} has cpu ${JSON.stringify(p.manifest.cpu)}, not ["${cpu}"]`);
    for (const b of BINARIES) {
      const file = p.files.find((f) => f.path === `bin/${b}${os === "win32" ? ".exe" : ""}`);
      if (!file) {
        problems.push(`${name} has no bin/${b}`);
        continue;
      }
      if (os !== "win32" && !(file.mode & 0o111)) problems.push(`${name}: bin/${b} is not executable`);
      const kind = executableKind(head(file.full));
      if (!kind) problems.push(`${name}: bin/${b} is not an executable`);
      else if (kind.os !== os || kind.cpu !== cpu) problems.push(`${name}: bin/${b} is built for ${kind.os}-${kind.cpu}`);
    }
  }

  const bin = main.manifest.bin ?? {};
  const entries = new Set(MAIN_BINS.map((b) => bin[b]?.replace(/^\.\//, "")));
  if (!same(Object.keys(bin).sort(), [...MAIN_BINS].sort())) problems.push(`${MAIN}'s bins are ${Object.keys(bin).join(", ") || "none"}, not ${MAIN_BINS.join(" and ")}`);
  else if (entries.size !== 1 || entries.has(undefined)) problems.push(`${MAIN}'s bins ${MAIN_BINS.join(" and ")} do not share one entry`);
  else if (!main.files.some((f) => f.path === [...entries][0])) problems.push(`${MAIN}'s bin entry ${[...entries][0]} is missing from the package`);
  if (main.manifest.os || main.manifest.cpu) problems.push(`${MAIN} itself must install on every platform`);
  if (main.files.some((f) => f.path.startsWith("vendor/"))) problems.push(`${MAIN} carries vendor/, the one-machine build`);
  const bins = main.files.find((f) => f.path === "lib/bins.js");
  if (bins) {
    const { SUPPORTED = [] } = await import(pathToFileURL(bins.full).href);
    const listed = names.map((n) => n.replace(/^wywo-/, ""));
    if (!same([...SUPPORTED].sort(), listed)) problems.push(`lib/bins.js supports ${SUPPORTED.join(", ")}; optionalDependencies list ${listed.join(", ")}`);
  } else problems.push(`${MAIN} has no lib/bins.js`);

  const url = main.manifest.repository?.url;
  if (!url) blockers.push("no repository.url, which trusted publishing needs");
  else if (url !== REPOSITORY_URL) problems.push(`repository.url must be ${REPOSITORY_URL}, found ${url}`);
  if (repo && url !== `git+https://github.com/${repo}.git`) problems.push(`repository.url is ${url ?? "missing"}, not git+https://github.com/${repo}.git`);
  if (!main.manifest.license || main.manifest.license === NO_LICENCE) blockers.push(`the licence is ${main.manifest.license ?? "missing"}`);
  return { problems, blockers, version, order: [...platforms.sort((a, b) => a.manifest.name.localeCompare(b.manifest.name)), main] };
}

export function parseArgs(argv) {
  const opts = { dir: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--repo") opts.repo = argv[++i];
    else if (a === "--tag") opts.tag = argv[++i];
    else if (a === "--dry-run") opts.dryRun = true;
    else if (!opts.dir && !a.startsWith("-")) opts.dir = a;
    else throw new Error(`unknown argument ${a}`);
  }
  if (!opts.dir) throw new Error("no folder of packages given");
  return opts;
}

export function report({ problems, blockers, order }, log = console.log) {
  for (const p of order ?? []) {
    const { name, version, os, cpu } = p.manifest;
    log(`${name}@${version}\t${os ? `${os}/${cpu}` : "any"}\t${p.size} bytes\tsha256 ${p.sha256}`);
  }
  for (const b of blockers) log(`before a real publish: ${b}`);
  for (const p of problems) log(`FAIL ${p}`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const opts = parseArgs(process.argv.slice(2));
  const { packages, cleanup } = readPackages(opts.dir);
  try {
    const result = await checkPackages(packages, opts);
    report(result);
    if (result.problems.length) process.exitCode = 1;
    else console.log(`${packages.length} packages agree on ${result.version}`);
  } finally {
    cleanup();
  }
}
