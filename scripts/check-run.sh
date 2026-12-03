#!/bin/sh
# Makes one make run's scratch folder, RUN/home and RUN/out, under
# CACHE/check-runs/ID, and removes what no run needs any more: this checkout's
# finished runs before this one, so the last finished run stays for debugging,
# and the runs and target-check-ID folder of a checkout whose path is gone.
# A run folder is named <time>-<make's PID>; a run whose make is alive is kept.
# usage: sh scripts/check-run.sh CACHE CHECKOUT ID RUN   (the Makefile's `home`)
set -eu
cache=$1 checkout=$2 id=$3 run=$4
runs="$cache/check-runs"
mkdir -p "$run/home/.claude" "$run/home/.codex" "$run/out"
printf '%s\n' "$checkout" > "$runs/$id/checkout"

live() { kill -0 "${1##*-}" 2>/dev/null; }
idle() {
  for r in "$1"/*/; do
    ! live "${r%/}" || return 1
  done
}

for r in "$runs/$id"/*/; do
  r=${r%/}
  [ "$r" = "$run" ] || live "$r" || rm -rf "$r" 2>/dev/null || true
done

for f in "$runs"/*/checkout; do
  [ -f "$f" ] || continue
  dir=${f%/checkout}
  other=${dir##*/}
  [ "$other" != "$id" ] && [ ! -d "$(cat "$f")" ] && idle "$dir" || continue
  echo "check-run: $(cat "$f") is gone; removing its runs and $cache/target-check-$other"
  rm -rf "$dir" "$cache/target-check-$other" 2>/dev/null || true
done
