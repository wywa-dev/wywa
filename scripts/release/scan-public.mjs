#!/usr/bin/env node
// Scans a tree that is about to be made public for anything private, in file contents, file names and link targets:
//   home path        /Users/<name>, /home/<name> or C:\Users\<name>, unless <name> is a placeholder below
//   GitHub username  the owner of this checkout's origin remote
//   private term     each word in WYWO_PRIVATE_TERMS (comma-separated) or ~/.config/agent-wrapped/private-terms
//                    (one per line), such as the owner's first name and project names; at least one is required
//   git identity     every author and committer name and email in this checkout's history (bots' noreply
//                    identities aside), this account's name and this machine's host name (WYWO_SCAN_LOCAL_NAMES,
//                    comma-separated, replaces those two), except names under 5 characters and the account and host
//                    names many machines share (COMMON_NAMES): a CI runner's account is often "user" or "runner"
//   email address    any address that is neither a placeholder (example.com, .example, .invalid, .test, .localhost)
//                    nor listed below
//   network address  a Tailscale name (*.ts.net) or address (the 100.64/10 range), which name one person's machines;
//                    home and office ranges such as 192.168.x.x name nobody and pass
//   whose machine    "owner" or "maintainer" with 's and history, Mac, machine, data, recap, year, home or shell:
//                    words that tie a machine or its history to the person who runs this repo
//   unlicensed       npm's word for "no licence", anywhere: every manifest must name the repo's licence
//   runner           a workflow runs-on that can reach a self-hosted runner without a repo variable set on purpose:
//                    each must be a GitHub-hosted label, or a variable whose fallback is one
//   cache copy       a binary file of any name, or a text data file (JSON, HTML, logs and the like), byte-identical to
//                    one under ~/.cache/agent-wrapped, where real runs write. Binaries count wherever the copy sits;
//                    a text data file does not when the copy sits at its own path, as in the copies of this repo
//                    there. Package manifests, recaps fixtures/gen.ts writes and files remade or pinned do not count
//   recap            a recap JSON that fixtures/gen.ts, run on the tree itself, does not write byte for byte
//   synthetic asset  a file scripts/release/synthetic-assets.json lists that its command, run on the tree itself, does
//                    not make byte for byte. `wywo-render` there is built from the tree's render-native, into
//                    ~/.cache/agent-wrapped/target-public-scan, unless WYWO_SCAN_RENDER names a built one
//   encoded          a private term, the username, a git identity or a home path in the decoded bytes of any text
//                    file's encoded runs: base64 and base64url runs of 16 or more characters (padding counts, decoded
//                    at every alignment, string literals joined by + read as one), hex runs, percent-escapes, \x and \u
//                    escapes, and so data URIs
//   in a binary      every rule above, in a binary: a JPEG's segments but not its scan data, and bytes after EOI;
//                    a PNG's chunks but not IDAT (tEXt, iTXt, zTXt and iCCP decompressed), and bytes after IEND; an
//                    MP4's boxes but not mdat; a WOFF2's name, meta, post and SVG tables (SVG documents gunzipped),
//                    metadata and private blocks
//                    (scripts/release/media-text.mjs); any other binary whole. One that claims a format and does not
//                    parse, or whose compressed text decompresses past 8 MiB, is read whole and is a "binary format"
//                    finding
//   media text track an MP4 with a text, subtitle, caption or timed-metadata track, whose words sit in mdat unread
//   unproven binary  a binary file (any NUL byte, or not UTF-8) that synthetic-assets.json does not remake and
//                    scripts/release/pinned-binaries.json does not pin by sha256, with its licence and source
//   generated module a module listed in scripts/release/generated-modules.json that its generator, run on a copy of
//                    the tree, does not make byte for byte, or whose declared field does not decode canonically to its
//                    declared file, itself remade or pinned. A proven module's declared fields are left out of the
//                    text scan, since base64 spells words by chance; the rest of it is scanned as text
//   embedded blob    a base64 run of 64 or more characters, padding included, in any other *.gen.mjs: the scan
//                    cannot tell what it holds
// It prints path:line and the kind of finding, never the text found unless --show is given, and exits 1 on any.
// usage: node scripts/release/scan-public.mjs <tree> --repo <checkout> [--cache DIR] [--show]
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync } from "node:fs";
import { homedir, hostname, tmpdir, userInfo } from "node:os";
import { basename, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { clearGitRepoEnv } from "../git-env.mjs";
import { binaryText, claimsFormat } from "./media-text.mjs";

/** Home folder names the synthetic fixtures and tests use. */
export const PLACEHOLDER_HOMES = ["test", "someone", "x", "p"];
/**
 * Addresses that belong to no person: the SSH user in git remotes, Bluesky's crawler contact in its user agent, and
 * the author export-public.sh gives the public commit.
 */
export const PUBLIC_ADDRESSES = ["git@github.com", "support@bsky.app", "noreply@whileyouwereaway.dev"];
/** Spelt in two halves so that this file passes its own rule. */
const NO_LICENCE = ["UN", "LICENSED"].join("");
/** Folders of ~/.cache/agent-wrapped that hold this scan's own trees, synthetic homes made from the fixtures, or build output. */
const CACHE_SKIP = new Set(["public-export", "node_modules", "home", ".claude", ".codex"]);
const MANIFEST = /(^|\/)(package|tsconfig)\.json$/;
const DATA = /\.(json|jsonl|ndjson|html?|png|jpe?g|webp|gif|mp4|mov|webm|wav|mp3|m4a|aac|csv|tsv|log)$/i;
const PLACEHOLDER_DOMAIN = /(^|\.)(example\.(com|org|net)|example|invalid|test|localhost)$/i;
const HOME = /(?:(?<![\w.~$-])\/(?:Users|home)\/|[A-Za-z]:\\+Users\\+)([A-Za-z0-9_][A-Za-z0-9_.-]*)/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const NETWORK = /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net\b|(?<![\d.])100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}(?![\d.])/gi;
const WHOSE = /\b(?:owner|maintainer)'s (?:real |own |agent )?(?:histor(?:y|ies)|mac|machine|data|recap|year|home|shell)\b/gi;
const HOSTED = /^(?:ubuntu|macos|windows)(?:-[\w.]+)*$/;
/** Account and host names many machines share, CI runners above all: as private terms they would match ordinary words. */
export const COMMON_NAMES = new Set(["user", "users", "runner", "runners", "runneradmin", "root", "admin", "administrator", "ubuntu", "debian", "fedora", "alpine", "build", "builder", "github", "actions", "vagrant", "docker", "worker", "agent", "codespace", "codespaces", "vscode", "ec2-user", "localhost", "macbook", "desktop", "laptop", "guest"]);
export const isCommonName = (name) => name.length < 5 || COMMON_NAMES.has(name.toLowerCase());
const PRIVATE_TERMS_FILE = join(homedir(), ".config", "agent-wrapped", "private-terms");
const ASSETS = "scripts/release/synthetic-assets.json";
const MODULES = "scripts/release/generated-modules.json";
const PINNED = "scripts/release/pinned-binaries.json";
const GENERATED = /(^|\/)[^/]+\.gen\.mjs$/;
/** A run of base64 or base64url characters, with its padding. */
const B64_RUN = /[A-Za-z0-9+/_-]+={0,2}/g;
const HEX_RUN = /[0-9A-Fa-f]{10,}/g;
/** Runs at least this long, padding included, are decoded and their bytes scanned. */
export const RUN_MIN = 16;
/** In a generated module the scan has not proven, a run at least this long is a payload it cannot vouch for. */
export const PAYLOAD_MIN = 64;

export function privateTerms(env = process.env, file = PRIVATE_TERMS_FILE) {
  const fromEnv = (env.WYWO_PRIVATE_TERMS ?? "").split(",");
  const fromFile = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
  return [...new Set([...fromEnv, ...fromFile].map((t) => t.trim()).filter((t) => t && !t.startsWith("#")))];
}

export function originOwner(repo) {
  const url = execFileSync("git", ["-C", repo, "remote", "get-url", "origin"], { encoding: "utf8" }).trim();
  const m = /github\.com[:/]([^/]+)\//.exec(url);
  if (!m) throw new Error("origin is not a GitHub remote; cannot tell the owner's username");
  return m[1];
}

export function gitIdentities(repo) {
  const out = execFileSync("git", ["-C", repo, "log", "--all", "--format=%an%x09%ae%n%cn%x09%ce"], { encoding: "utf8" });
  const people = out
    .split("\n")
    .map((l) => l.split("\t").map((s) => s.trim()))
    // The public repo's own author (export-public.sh's default) names the product, not a person.
    .filter(([name, email]) => name && email && !/noreply\.github\.com$|^noreply@whileyouwereaway\.dev$/i.test(email));
  return [...new Set(people.flat().filter((s) => s.length >= 3))];
}

function walk(dir, root = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return walk(full, root);
    return [{ path: relative(root, full), full, link: e.isSymbolicLink() }];
  });
}

const blobId = (buf) => createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex");

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const utf8 = new TextDecoder("utf-8", { fatal: true });
/** Binary: a media signature (so a bare one is parsed, and refused, as that format), any NUL byte, or bytes that are
 * not UTF-8, as compressed data often is. */
export function isBinary(bytes) {
  if (claimsFormat(bytes) || bytes.includes(0)) return true;
  try {
    utf8.decode(bytes);
    return false;
  } catch {
    return true;
  }
}

/** What a line says once its encoded runs are decoded: each run's bytes as latin1, and the line with its escapes undone. */
export function decodedVariants(line) {
  const out = [];
  const joined = line.replace(/["'`]\s*\+\s*["'`]/g, "");
  for (const src of joined === line ? [line] : [line, joined]) {
    for (const m of src.matchAll(B64_RUN)) {
      if (m[0].length < RUN_MIN) continue;
      const body = m[0].replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/");
      for (let off = 0; off < 4; off++) out.push({ how: "base64", text: Buffer.from(body.slice(off), "base64").toString("latin1") });
    }
  }
  for (const m of line.matchAll(HEX_RUN)) for (const off of [0, 1]) out.push({ how: "hex", text: Buffer.from(m[0].slice(off), "hex").toString("latin1") });
  if (/%[0-9A-Fa-f]{2}/.test(line)) out.push({ how: "percent-escapes", text: line.replace(/%([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))) });
  if (/\\(x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|u\{[0-9A-Fa-f]{1,6}\})/.test(line)) {
    const char = (h) => (parseInt(h, 16) <= 0x10ffff ? String.fromCodePoint(parseInt(h, 16)) : "");
    out.push({ how: "escapes", text: line.replace(/\\x([0-9A-Fa-f]{2})|\\u\{([0-9A-Fa-f]{1,6})\}|\\u([0-9A-Fa-f]{4})/g, (_, x, b, u) => char(x ?? b ?? u)) });
  }
  return out;
}

/** Names and home paths a line holds only in encoded form; what it says in plain text is the text scan's. */
function encodedFindings(where, line, { username, terms, identities, ownHome }) {
  const found = [];
  const seen = new Set();
  const plain = line.toLowerCase();
  for (const v of decodedVariants(line)) {
    const lower = v.text.toLowerCase();
    const add = (kind, match) => {
      if (seen.has(`${kind}\0${match}`)) return;
      seen.add(`${kind}\0${match}`);
      found.push({ ...where, kind, text: match, decoded: v.how });
    };
    for (const m of v.text.matchAll(HOME)) if ((!PLACEHOLDER_HOMES.includes(m[1]) || m[1] === ownHome) && !line.includes(m[0])) add("home path", m[0]);
    const hit = (t) => lower.includes(t.toLowerCase()) && !plain.includes(t.toLowerCase());
    if (hit(username)) add("GitHub username", username);
    for (const t of terms) if (hit(t)) add("private term", t);
    for (const t of identities) if (hit(t)) add("git identity", t);
  }
  return found;
}

/** The binaries PINNED pins that are in the tree: each must have the pinned sha256, and its pin a licence and a source. */
function pinnedBinaries(files, tree) {
  const pinned = new Set();
  const findings = [];
  const listed = join(tree, PINNED);
  if (!existsSync(listed)) return { pinned, findings };
  for (const [path, pin] of Object.entries(JSON.parse(readFileSync(listed, "utf8")))) {
    const f = files.find((x) => x.path === path && !x.link);
    if (!f) continue;
    if (sha256(f.bytes) === pin.sha256 && pin.licence && pin.source) pinned.add(path);
    else findings.push({ path, where: "binary", kind: "pinned binary", text: "differs from its pinned sha256, or its pin names no licence or source" });
  }
  return { pinned, findings };
}

/**
 * The modules MODULES lists, each proven before any of it is trusted: its generator, run on a copy of the tree, must
 * pass (it makes the module byte for byte), and each declared field must sit on exactly one line and decode,
 * canonically, to its declared file, which must itself be remade or pinned. A proven module's text comes back with its
 * declared fields emptied; a module that fails any of this is read as plain text.
 */
function generatedModules(files, tree, attested) {
  const masks = new Map();
  const embedded = [];
  const findings = [];
  const listed = join(tree, MODULES);
  const spec = existsSync(listed) ? JSON.parse(readFileSync(listed, "utf8")) : {};
  const present = Object.entries(spec).filter(([path]) => files.some((f) => f.path === path && !f.link));
  if (present.length === 0) return { masks, embedded, findings };
  const tmp = mkdtempSync(join(tmpdir(), "wywo-generated-"));
  const copy = join(tmp, "tree");
  try {
    cpSync(tree, copy, { recursive: true });
    for (const [path, m] of present) {
      const r = spawnSync(m.generator[0], m.generator.slice(1), { cwd: copy, encoding: "utf8", timeout: 600_000 });
      if (r.status !== 0) {
        findings.push({ path, kind: "generated module", text: `\`${m.generator.join(" ")}\` does not make it byte for byte` });
        continue;
      }
      const text = files.find((f) => f.path === path).bytes.toString("utf8");
      const lineAt = (i) => text.slice(0, i).split("\n").length;
      const spans = [];
      const mine = [];
      for (const [field, d] of Object.entries(m.fields)) {
        const hits = [...text.matchAll(new RegExp(d.line, "gmd"))];
        const b64 = hits.length === 1 ? hits[0].groups?.base64 : undefined;
        const declared = files.find((f) => f.path === d.file && !f.link);
        const bytes = b64 === undefined ? null : Buffer.from(b64, "base64");
        const why =
          b64 === undefined ? `${field} is on ${hits.length} matching lines, not one`
          : !declared ? `${field}'s file ${d.file} is not in the tree`
          : !attested.has(d.file) ? `${field}'s file ${d.file} is neither remade nor pinned`
          : bytes.toString("base64") !== b64 ? `${field} is not canonical base64`
          : !bytes.equals(declared.bytes) ? `${field} does not decode to ${d.file}`
          : "";
        if (why) findings.push({ path, line: hits[0] ? lineAt(hits[0].index) : null, kind: "generated module", text: why });
        else {
          spans.push(hits[0].indices.groups.base64);
          mine.push({ path, line: lineAt(hits[0].index), field, copies: d.file });
        }
      }
      if (spans.length !== Object.keys(m.fields).length) continue;
      let masked = text;
      for (const [start, end] of spans.sort((a, b) => b[0] - a[0])) masked = masked.slice(0, start) + masked.slice(end);
      masks.set(path, masked);
      embedded.push(...mine);
    }
    return { masks, embedded, findings };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function cacheCopies(files, cache, attested) {
  const bySize = new Map();
  const strict = new Set();
  for (const f of files) {
    if (f.link || f.bytes.length === 0 || attested.has(f.path)) continue;
    const binary = isBinary(f.bytes);
    if (!binary && (!DATA.test(f.path) || MANIFEST.test(f.path))) continue;
    if (binary) strict.add(f.path);
    const id = blobId(f.bytes);
    const list = bySize.get(f.bytes.length) ?? new Map();
    list.set(id, [...(list.get(id) ?? []), f.path]);
    bySize.set(f.bytes.length, list);
  }
  const found = [];
  const visit = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.some((e) => e.name === ".git")) return;
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (!CACHE_SKIP.has(e.name) && !e.name.startsWith("target") && !e.name.startsWith("release-")) visit(full);
      } else if (e.isFile()) {
        const ids = bySize.get(lstatSync(full).size);
        const paths = ids?.get(blobId(readFileSync(full)));
        const at = relative(cache, full);
        for (const path of paths ?? []) if (strict.has(path) || !at.endsWith(`/${path}`)) found.push({ path, kind: "cache copy", text: at });
      }
    }
  };
  if (existsSync(cache)) visit(cache);
  return found;
}

function isRecap(bytes) {
  try {
    const j = JSON.parse(bytes.toString("utf8"));
    return j && typeof j === "object" && typeof j.schema === "number" && "generatedAt" in j && "totals" in j;
  } catch {
    return false;
  }
}

/** The recaps fixtures/gen.ts writes byte for byte, and a finding for every other recap. */
function recapCheck(files, tree) {
  const recaps = files.filter((f) => !f.link && f.path.endsWith(".json") && isRecap(f.bytes));
  const synthetic = new Set();
  if (recaps.length === 0) return { synthetic, findings: [] };
  const gen = join(tree, "fixtures", "gen.ts");
  if (!existsSync(gen)) return { synthetic, findings: recaps.map((f) => ({ path: f.path, kind: "recap", text: "no fixtures/gen.ts to check it against" })) };
  const tmp = mkdtempSync(join(tmpdir(), "wywo-scan-"));
  try {
    cpSync(tree, tmp, { recursive: true });
    const r = spawnSync("bun", [join(tmp, "fixtures", "gen.ts")], { encoding: "utf8", timeout: 120_000 });
    if (r.status !== 0) return { synthetic, findings: [{ path: "fixtures/gen.ts", kind: "recap", text: `could not run it: ${r.error?.message ?? r.stderr.trim().split("\n").pop()}` }] };
    const findings = [];
    for (const f of recaps) {
      if (existsSync(join(tmp, f.path)) && readFileSync(join(tmp, f.path)).equals(f.bytes)) synthetic.add(f.path);
      else findings.push({ path: f.path, kind: "recap", text: "not what fixtures/gen.ts writes" });
    }
    return { synthetic, findings };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function buildRender(tree) {
  const target = join(homedir(), ".cache", "agent-wrapped", "target-public-scan");
  const r = spawnSync("cargo", ["build", "--release", "--locked"], { cwd: join(tree, "render-native"), env: { ...process.env, CARGO_TARGET_DIR: target }, encoding: "utf8", timeout: 1_800_000 });
  if (r.status !== 0) return { error: `could not build wywo-render: ${r.error?.message ?? r.stderr.trim().split("\n").pop()}` };
  return { path: join(target, "release", "wywo-render") };
}

/**
 * The assets ASSETS lists, each remade by its command in a copy of the tree: those that come out byte for byte the
 * same are proven synthetic, and every other one is a finding.
 */
function syntheticAssets(files, tree, render) {
  const proven = new Set();
  const listed = join(tree, ASSETS);
  if (!existsSync(listed)) return { proven, findings: [] };
  const assets = Object.entries(JSON.parse(readFileSync(listed, "utf8"))).filter(([path]) => files.some((f) => f.path === path));
  if (assets.length === 0) return { proven, findings: [] };
  const tmp = mkdtempSync(join(tmpdir(), "wywo-assets-"));
  const copy = join(tmp, "tree");
  const findings = [];
  try {
    cpSync(tree, copy, { recursive: true });
    let renderer = render ? { path: render } : null;
    for (const [path, a] of assets) {
      const out = join(tmp, `out-${findings.length}-${proven.size}`);
      mkdirSync(out);
      const argv = a.make.map((x) => x.replaceAll("{out}", out));
      if (argv[0] === "wywo-render") renderer ??= buildRender(copy);
      const cmd = argv[0] === "wywo-render" ? renderer.path : argv[0];
      if (!cmd) {
        findings.push({ path, kind: "synthetic asset", text: renderer.error });
        continue;
      }
      const r = spawnSync(cmd, argv.slice(1), { cwd: copy, encoding: "utf8", timeout: 600_000 });
      const made = join(out, a.output);
      if (r.status === 0 && existsSync(made) && readFileSync(made).equals(readFileSync(join(tree, path)))) proven.add(path);
      else findings.push({ path, kind: "synthetic asset", text: r.status === 0 ? `\`${a.make.join(" ")}\` does not make it from ${a.from}` : `\`${a.make.join(" ")}\` failed` });
    }
    return { proven, findings };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function runnerFindings(path, text) {
  if (!/^\.github\/workflows\/[^/]+\.ya?ml$/.test(path)) return [];
  const matrix = [...text.matchAll(/\brunner:\s*([\w.-]+)/g)].map((m) => m[1]);
  const found = [];
  text.split("\n").forEach((line, i) => {
    const m = /^\s*runs-on:\s*(.+?)\s*$/.exec(line);
    if (!m) return;
    const value = m[1];
    let labels;
    if (/^\$\{\{\s*matrix\.runner\s*\}\}$/.test(value)) labels = matrix;
    else if (value.includes("${{")) {
      const fallback = /vars\.\w+\s*\|\|\s*'([^']+)'/.exec(value);
      try {
        labels = fallback ? [JSON.parse(fallback[1])].flat() : [];
      } catch {
        labels = [];
      }
    } else labels = [value.replace(/^\[|\]$/g, "")].flatMap((v) => v.split(",")).map((v) => v.trim().replace(/^["']|["']$/g, ""));
    if (labels.length === 0 || !labels.every((l) => HOSTED.test(l))) found.push({ path, line: i + 1, where: "text", kind: "runner", text: value });
  });
  return found;
}

function textFindings(where, text, { username, terms, identities, ownHome }) {
  const found = [];
  const lower = text.toLowerCase();
  const add = (kind, match) => found.push({ ...where, kind, text: match });
  for (const m of text.matchAll(HOME)) {
    if (!PLACEHOLDER_HOMES.includes(m[1]) || m[1] === ownHome) add("home path", m[0]);
  }
  if (lower.includes(username.toLowerCase())) add("GitHub username", username);
  for (const t of terms) if (lower.includes(t.toLowerCase())) add("private term", t);
  for (const t of identities) if (lower.includes(t.toLowerCase())) add("git identity", t);
  for (const m of text.matchAll(EMAIL)) {
    const address = m[0].toLowerCase();
    if (!PUBLIC_ADDRESSES.includes(address) && !PLACEHOLDER_DOMAIN.test(address.split("@")[1])) add("email address", m[0]);
  }
  for (const m of text.matchAll(NETWORK)) add("network address", m[0]);
  for (const m of text.matchAll(WHOSE)) add("whose machine", m[0]);
  if (text.includes(NO_LICENCE)) add("unlicensed", NO_LICENCE);
  return found;
}

export function scan(tree, { username, terms, identities = [], cache, ownHome = basename(homedir()), render }) {
  const files = walk(tree).map((f) => ({ ...f, bytes: f.link ? Buffer.from(readlinkSync(f.full)) : readFileSync(f.full) }));
  const ctx = { username, terms, identities: [...identities, ownHome].filter((t) => !isCommonName(t)), ownHome };
  const findings = [];
  const recaps = recapCheck(files, tree);
  const assets = syntheticAssets(files, tree, render);
  const pins = pinnedBinaries(files, tree);
  const attested = new Set([...assets.proven, ...pins.pinned]);
  const generated = generatedModules(files, tree, attested);
  findings.push(...recaps.findings, ...assets.findings, ...pins.findings, ...generated.findings);
  for (const f of files) {
    findings.push(...textFindings({ path: f.path, line: null, where: "name" }, f.path, ctx));
    if (f.link) {
      findings.push(...textFindings({ path: f.path, line: null, where: "link" }, f.bytes.toString("utf8"), ctx));
      continue;
    }
    if (isBinary(f.bytes)) {
      if (!attested.has(f.path)) findings.push({ path: f.path, line: null, where: "binary", kind: "unproven binary", text: `neither remade by ${ASSETS} nor pinned in ${PINNED}` });
      // A JPEG, PNG, MP4 or WOFF2 is read where it can hold words, without its compressed pixels or samples, which
      // spell addresses and words by chance; any other binary is read whole, and so is one that claims a format but
      // does not parse, or whose compressed text outgrows its budget, which is reported. An MP4 track of text or
      // timed metadata keeps its words in mdat, which is not read, so such a track is reported for review.
      const media = binaryText(f.bytes);
      if (media.error) findings.push({ path: f.path, line: null, where: "binary", kind: "binary format", text: `claims to be ${media.format} but does not parse (${media.error}); read whole` });
      if (media.review) findings.push({ path: f.path, line: null, where: media.format, kind: "media text track", text: `has ${media.review}; check them by hand` });
      findings.push(...textFindings({ path: f.path, line: null, where: media.format && !media.error ? media.format : "binary" }, media.text, ctx));
      continue;
    }
    const text = generated.masks.get(f.path) ?? f.bytes.toString("utf8");
    const unproven = GENERATED.test(f.path) && !generated.masks.has(f.path);
    text.split("\n").forEach((line, i) => {
      const where = { path: f.path, line: i + 1, where: "text" };
      findings.push(...textFindings(where, line, ctx), ...encodedFindings(where, line, ctx));
      if (!unproven) return;
      const joined = line.replace(/["'`]\s*\+\s*["'`]/g, "");
      for (const m of joined.matchAll(B64_RUN)) if (m[0].length >= PAYLOAD_MIN) findings.push({ ...where, kind: "embedded blob", text: `${m[0].length} base64 characters the scan cannot trace to a file` });
    });
    findings.push(...runnerFindings(f.path, text));
  }
  findings.push(...cacheCopies(files, cache, new Set([...recaps.synthetic, ...attested])));
  return { files: files.length, findings, proven: [...assets.proven], pinned: [...pins.pinned], embedded: generated.embedded };
}

const SHOWN = new Set(["cache copy", "recap", "synthetic asset", "runner", "unlicensed", "embedded blob", "unproven binary", "pinned binary", "generated module", "binary format", "media text track"]);

export function format(f, show) {
  const at = f.line ? `${f.path}:${f.line}` : f.where === "text" || !f.where ? f.path : `${f.path} (${f.where})`;
  return `${at}: ${f.kind}${f.decoded ? ` in ${f.decoded}` : ""}${show || SHOWN.has(f.kind) ? ` ${f.text}` : ""}`;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  clearGitRepoEnv();
  const args = process.argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(name);
    return i < 0 ? undefined : args.splice(i, 2)[1];
  };
  const show = args.includes("--show") && !!args.splice(args.indexOf("--show"), 1);
  const repo = opt("--repo");
  const cache = opt("--cache") ?? join(homedir(), ".cache", "agent-wrapped");
  const [tree] = args;
  if (!tree || !repo) {
    console.error("usage: scan-public.mjs <tree> --repo <checkout> [--cache DIR] [--show]");
    process.exit(2);
  }
  const terms = privateTerms();
  if (terms.length === 0) {
    console.error(`scan: no private terms. Put the owner's first name in WYWO_PRIVATE_TERMS or ${PRIVATE_TERMS_FILE}; this repo never stores it.`);
    process.exit(2);
  }
  const local = process.env.WYWO_SCAN_LOCAL_NAMES ?? [userInfo().username, hostname().split(".")[0]].join(",");
  const identities = [...gitIdentities(repo), ...local.split(",").map((t) => t.trim()).filter(Boolean)];
  const { files, findings, proven, pinned, embedded } = scan(tree, { username: originOwner(repo), terms, identities, cache, render: process.env.WYWO_SCAN_RENDER });
  for (const f of findings) console.log(format(f, show));
  if (proven.length) console.log(`proven synthetic by remaking them: ${proven.join(", ")}`);
  if (pinned.length) console.log(`pinned by sha256 in ${PINNED}: ${pinned.length} binaries`);
  if (embedded.length) console.log(`generated modules proven by their generators, declared fields read as the files they copy: ${embedded.map((e) => `${e.path}:${e.line} ${e.field} = ${e.copies}`).join(", ")}`);
  console.log(`${files} files scanned, ${terms.length} private terms, ${findings.length} findings`);
  if (findings.length) process.exitCode = 1;
}
