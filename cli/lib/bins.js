import { accessSync, constants } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

export const PLATFORM = `${process.platform}-${process.arch}`;
export const SUPPORTED = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64", "win32-x64"];
/** The npm name of each per-platform binary package, as the SPEC names them; package.json and scripts/build.sh use the same names. */
export const platformPackage = (platform) => `wywa-${platform}`;

const OS_NAMES = { darwin: "macOS", linux: "Linux", win32: "Windows", freebsd: "FreeBSD", openbsd: "OpenBSD", android: "Android" };
const split = (platform) => {
  const i = platform.indexOf("-");
  return [OS_NAMES[platform.slice(0, i)] ?? platform.slice(0, i), platform.slice(i + 1)];
};
/** A platform as a person names it: "Windows arm64". */
export const platformName = (platform) => split(platform).join(" ");
/** Where wywa runs: "macOS (arm64, x64) and Linux (x64, arm64)". */
export function supportedNames(supported = SUPPORTED) {
  const cpus = new Map();
  for (const p of supported) {
    const [os, cpu] = split(p);
    cpus.set(os, [...(cpus.get(os) ?? []), cpu]);
  }
  const each = [...cpus].map(([os, list]) => `${os} (${list.join(", ")})`);
  return each.length > 1 ? `${each.slice(0, -1).join(", ")} and ${each.at(-1)}` : each[0];
}

const exe = (name) => (process.platform === "win32" ? `${name}.exe` : name);

function executable(p) {
  try {
    accessSync(p, process.platform === "win32" ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The folder holding this platform's binaries: the per-platform package npm
 * installed as an optional dependency, or a copy bundled inside this package
 * (the single-tarball build for one platform).
 */
export function binDir(pkgRoot) {
  const candidates = [];
  try {
    const req = createRequire(join(pkgRoot, "package.json"));
    candidates.push(join(dirname(req.resolve(`${platformPackage(PLATFORM)}/package.json`)), "bin"));
  } catch {}
  candidates.push(join(pkgRoot, "vendor", PLATFORM));
  return candidates.find((d) => executable(join(d, exe("wrapped")))) ?? null;
}

export function bin(dir, name) {
  const p = join(dir, exe(name));
  return executable(p) ? p : null;
}
