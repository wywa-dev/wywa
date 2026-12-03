#!/usr/bin/env node
// Publishes a checked release: every platform package first, then whileyouwereout, so it never reaches the registry before
// the binaries it installs. A version already on the registry is skipped, so a run that stopped halfway can simply
// be run again. Nothing is published when check-packages.mjs finds a problem or a blocker.
// usage: node scripts/release/publish.mjs <dir> [--repo owner/name] [--tag vX.Y.Z] [--dry-run]
// --dry-run checks the same and ends with npm publish --dry-run for each package; blockers are only reported.
// NPM names the npm to run (tests use a stand-in).
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { checkPackages, parseArgs, readPackages, report } from "./check-packages.mjs";

function run(args) {
  const r = spawnSync(process.env.NPM || "npm", args, { encoding: "utf8" });
  if (r.error) throw r.error;
  return { code: r.status, stdout: r.stdout, out: `${r.stdout}${r.stderr}` };
}

/** Trusted publishing needs npm 11.5.1 or later. */
export function canPublishWithOidc(npmVersion) {
  const [a, b, c] = npmVersion.split(/[.-]/).map(Number);
  return a > 11 || (a === 11 && (b > 5 || (b === 5 && c >= 1)));
}

/** true when name@version is on the registry, false when it is not; throws when the registry cannot say. */
export function published(name, version) {
  const { code, stdout, out } = run(["view", `${name}@${version}`, "version", "--json"]);
  if (code === 0) {
    const text = stdout.trim();
    return text !== "" && JSON.parse(text) === version;
  }
  if (/\bE404\b/.test(out)) return false;
  throw new Error(`npm view ${name}@${version} failed:\n${out}`);
}

export async function publish({ dir, repo, tag, dryRun }, log = console.log) {
  const { packages, cleanup } = readPackages(dir);
  try {
    const result = await checkPackages(packages, { repo, tag });
    report(result, log);
    if (result.problems.length) throw new Error("the packages do not agree; nothing published");
    if (result.blockers.length && !dryRun) throw new Error("not ready for a real publish; nothing published");
    const npmVersion = run(["--version"]).stdout.trim();
    if (!dryRun && !canPublishWithOidc(npmVersion)) throw new Error(`npm ${npmVersion} cannot use trusted publishing, which needs 11.5.1 or later`);
    const distTag = result.version.includes("-") ? "next" : "latest";
    for (const p of result.order) {
      const { name, version } = p.manifest;
      if (published(name, version)) {
        log(`${name}@${version} is already on the registry; skipped`);
        continue;
      }
      const args = ["publish", p.path, "--access", "public", "--tag", distTag];
      if (dryRun) args.push("--dry-run");
      const { code, out } = run(args);
      log(out.trim());
      if (code !== 0) throw new Error(`npm ${args.join(" ")} failed; packages before it are published, run again to continue`);
      log(`${name}@${version} ${dryRun ? "would be published" : "published"} with dist-tag ${distTag}`);
    }
  } finally {
    cleanup();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await publish(parseArgs(process.argv.slice(2)));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
