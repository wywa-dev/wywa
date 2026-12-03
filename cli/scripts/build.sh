#!/bin/sh
# Builds the binaries for each target, assembles the npm packages and packs them into cli/dist.
# usage: scripts/build.sh [rust-target ...]      (default: this machine's own target)
#
#   dist/whileyouwereout-<v>.tgz                  the package as it would be published, binaries as optional dependencies
#   dist/wywo-<platform>-<v>.tgz       one per target built
#   dist/local/whileyouwereout-<v>.tgz            one file for this machine: the package with this platform's binaries inside
#
# Sources, all from HEAD so another builder's half-made edits never ship: the engine, render-native (wywo-render:
# clip, cards and the terminal player) with the look it is built with, share-link's client, the score and
# copy/archetypes.json, the archetype names every surface reads.
# The story page is story/'s build in story/dist.
# The platform packages take their licence and repository from cli/package.json, and every package gets the repo's
# LICENSE when HEAD has one. WYWO_BUILD_CACHE moves the scratch sources and Rust target folder, so a release job on a
# shared runner never shares them with a local build.
set -eu
. "$(dirname "$0")/../../scripts/git-env.sh"
cli=$(cd "$(dirname "$0")/.." && { pwd -W 2>/dev/null || pwd; }) # -W in Git Bash on Windows: C:/ paths node and cargo can read
repo=$(git -C "$cli" rev-parse --show-toplevel)
cache="${WYWO_BUILD_CACHE:-$HOME/.cache/agent-wrapped}"
src="$cache/cli-src"
export CARGO_TARGET_DIR="$cache/target-cli" CARGO_PROFILE_RELEASE_STRIP=symbols
host=$(rustc -vV | sed -n 's/^host: //p')
[ $# -eq 0 ] && set -- "$host"

free_gb=$(df -g "$HOME" | awk 'NR==2 {print $4}')
[ "$free_gb" -lt 4 ] && { echo "only ${free_gb} GB free; stopping" >&2; exit 1; }

platform_of() {
  case "$1" in
    aarch64-apple-darwin) echo darwin-arm64 ;;
    x86_64-apple-darwin) echo darwin-x64 ;;
    x86_64-unknown-linux-*) echo linux-x64 ;;
    aarch64-unknown-linux-*) echo linux-arm64 ;;
    x86_64-pc-windows-*) echo win32-x64 ;;
    *) echo "unknown target $1" >&2; exit 2 ;;
  esac
}

rm -rf "$src" && mkdir -p "$src"
parts="engine render-native look copy share-link/client share-link/shared score"
git -C "$repo" archive HEAD $parts | tar -x -m -C "$src"
license=""
if git -C "$repo" cat-file -e HEAD:LICENSE 2>/dev/null; then
  git -C "$repo" show HEAD:LICENSE > "$src/LICENSE"
  license="$src/LICENSE"
fi

rm -rf "$cli/page" "$cli/score" "$cli/link" "$cli/copy"
mkdir -p "$cli/page" "$cli/link" "$cli/copy"
cp "$repo/story/dist/index.html" "$cli/page/story.html"
cp "$src/copy/archetypes.json" "$cli/copy/"
cp -R "$src/share-link/client" "$src/share-link/shared" "$cli/link/"
mkdir -p "$cli/score"
bun build "$src/score/src/cli.ts" --target=node --format=esm --outfile "$cli/score/score.mjs"

rm -rf "$cli/dist" "$cli/vendor"
mkdir -p "$cli/dist/local" "$cli/dist/stage"
times="$cli/dist/build-times.tsv"
printf 'target\tcrate\tseconds\n' > "$times"

for target in "$@"; do
  platform=$(platform_of "$target")
  case "$target" in
    *-apple-darwin|*-pc-windows-msvc) cargo_cmd="build" ;;
    *) cargo_cmd="zigbuild" ;;
  esac
  ext=""
  case "$target" in *windows*) ext=".exe" ;; esac
  out="$cli/dist/stage/wywo-$platform"
  mkdir -p "$out/bin"
  ok=1
  for crate in engine render-native; do
    start=$(date +%s)
    if (cd "$src/$crate" && timeout 1800 cargo $cargo_cmd --release --locked --target "$target" > "$cli/dist/build-$platform-${crate##*/}.log" 2>&1); then
      echo "$target	$crate	$(($(date +%s) - start))" >> "$times"
    else
      echo "$target	$crate	failed after $(($(date +%s) - start)) s: $(grep -m1 -E '^error' "$cli/dist/build-$platform-${crate##*/}.log")" >> "$times"
      ok=0
    fi
  done
  [ "$ok" -eq 1 ] || continue
  # zigbuild names a glibc-pinned target like x86_64-unknown-linux-gnu.2.17 by its plain triple on disk
  dir="$CARGO_TARGET_DIR/${target%%.2.*}/release"
  for b in wrapped wywo-render; do
    cp "$dir/$b$ext" "$out/bin/"
  done
  os=${platform%-*}
  cpu=${platform#*-}
  node -e '
    const [main, platform, os, cpu] = process.argv.slice(1);
    const m = JSON.parse(require("fs").readFileSync(main, "utf8"));
    const p = { name: `wywo-${platform}`, version: m.version, description: `The ${platform} binaries for whileyouwereout (while you were out).`, license: m.license };
    if (m.repository) p.repository = m.repository;
    Object.assign(p, { os: [os], cpu: [cpu], files: ["bin/"] });
    process.stdout.write(JSON.stringify(p, null, 2) + "\n");
  ' "$cli/package.json" "$platform" "$os" "$cpu" > "$out/package.json"
  [ -z "$license" ] || cp "$license" "$out/"
  (cd "$out" && npm pack --silent --pack-destination "$cli/dist" >/dev/null)
  if [ "$target" = "$host" ]; then
    mkdir -p "$cli/vendor/$platform" && cp "$out/bin/"* "$cli/vendor/$platform/"
  fi
done

stage="$cli/dist/stage/whileyouwereout"
mkdir -p "$stage"
cp -R "$cli/bin" "$cli/lib" "$cli/page" "$cli/link" "$cli/score" "$cli/copy" "$cli/package.json" "$cli/README.md" "$cli/OPENH264-LICENSE.txt" "$stage/"
[ -z "$license" ] || cp "$license" "$stage/"
(cd "$stage" && npm pack --silent --pack-destination "$cli/dist" >/dev/null)

if [ -d "$cli/vendor" ]; then
  cp -R "$cli/vendor" "$stage/"
  node -e "const f='$stage/package.json',p=require(f);delete p.optionalDependencies;require('fs').writeFileSync(f,JSON.stringify(p,null,2)+'\n')"
  (cd "$stage" && npm pack --silent --pack-destination "$cli/dist/local" >/dev/null)
fi
rm -rf "$cli/dist/stage"
ls -l "$cli/dist" "$cli/dist/local"
cat "$times"
