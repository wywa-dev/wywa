#!/bin/sh
# One runner's part of a release: cli/scripts/build.sh for the given Rust targets, failing unless every target made
# its package.
# Needs story/dist (cd story && bun install --frozen-lockfile && bun run build).
# usage: sh scripts/release/build.sh <rust-target>...
set -eu
repo=$(cd "$(dirname "$0")/../.." && pwd)
[ $# -gt 0 ] || { echo "usage: $0 <rust-target>..." >&2; exit 2; }
[ -f "$repo/story/dist/index.html" ] || { echo "no story/dist/index.html; build the story first" >&2; exit 2; }
sh "$repo/cli/scripts/build.sh" "$@"
dist="$repo/cli/dist"
made=0
for f in "$dist"/wywo-*-*-[0-9]*.tgz; do
  [ -f "$f" ] && made=$((made + 1))
done
if grep -q failed "$dist/build-times.tsv" || [ "$made" -ne $# ]; then
  echo "made $made platform packages for $# targets" >&2
  for log in "$dist"/build-*.log; do
    echo "== $log" >&2
    tail -30 "$log" >&2
  done
  exit 1
fi
