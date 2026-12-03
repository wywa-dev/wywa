#!/bin/sh
# Determinism, the edge-case recaps and the share files' limits.
# Writes only to $OUT (default ~/.cache/agent-wrapped/render-native/check).
# usage: [SHAPES="feed vertical"] check.sh [SCORE.wav]
set -eu
cd "$(dirname "$0")/.."
BIN=${CARGO_TARGET_DIR:-$HOME/.cache/agent-wrapped/target-render-native}/release/wywo-render
RECAP=${RECAP:-../fixtures/recap.sample.json}
OUT=${OUT:-$HOME/.cache/agent-wrapped/render-native/check}
WAV=${1:-}
mkdir -p "$OUT"
OUT=$(cd "$OUT" && pwd)
if [ -n "$WAV" ]; then WAV=$(cd "$(dirname "$WAV")" && pwd)/$(basename "$WAV"); fi
feed_failed=0

for shape in ${SHAPES:-feed vertical}; do
  dir=$OUT/$shape
  mkdir -p "$dir"
  echo "== $shape: 20 seeks in separate processes"
  for at in 0 300 900 1500 2200 3000 3900 4600 5400 6200 6900 7700 8200 8900 9400 10000 10800 11500 13000 13990; do
    timeout 60 "$BIN" frame "$RECAP" --shape "$shape" --at "$at" --out "$dir/frame-a.png"
    timeout 60 "$BIN" frame "$RECAP" --shape "$shape" --at "$at" --out "$dir/frame-b.png"
    cmp "$dir/frame-a.png" "$dir/frame-b.png"
  done
  echo "20 of 20 byte-identical"

  echo "== $shape: every frame on 8 threads and 3"
  timeout 600 "$BIN" hashes "$RECAP" --shape "$shape" --threads 8 > "$dir/hashes-8.txt"
  timeout 600 "$BIN" hashes "$RECAP" --shape "$shape" --threads 3 > "$dir/hashes-3.txt"
  cmp "$dir/hashes-8.txt" "$dir/hashes-3.txt"
  echo "$(($(wc -l < "$dir/hashes-8.txt") - 1)) frames identical"

  clip=$dir/clip.mp4
  if [ -n "$WAV" ]; then
    timeout 600 "$BIN" clip "$RECAP" --shape "$shape" --out "$clip" --audio "$WAV"
    (cd .. && timeout 120 sh scripts/ci-sync.sh "$clip" "$WAV")
    audio=aac
  else
    timeout 600 "$BIN" clip "$RECAP" --shape "$shape" --out "$clip"
    audio=any
  fi
  timeout 60 node ../scripts/probe-clip.mjs "$clip" --shape "$shape" --audio "$audio"
  timeout 120 ffmpeg -v error -i "$clip" -f null -
  sh scripts/feed-check.sh "$shape" "$clip" "$dir/feed" || feed_failed=1
done

echo "== cards, twice"
timeout 120 "$BIN" cards "$RECAP" --out-dir "$OUT/cards-1"
timeout 120 "$BIN" cards "$RECAP" --out-dir "$OUT/cards-2"
for f in "$OUT"/cards-1/*.png; do
  b=$(basename "$f")
  cmp "$f" "$OUT/cards-2/$b"
  echo "$b identical"
done

echo "== the constellation: this renderer and the story against tests/marks/golden.json"
SET="../fixtures/recap.sample.json $(LC_ALL=C ls ../fixtures/edge/*.json) $(LC_ALL=C ls tests/marks/recaps/*.json)"
timeout 120 "$BIN" marks $SET --out "$OUT/marks-render-native.json"
(cd ../story && timeout 120 bun scripts/marks.ts --set --out "$OUT/marks-story.json")
cmp "$OUT/marks-render-native.json" tests/marks/golden.json
cmp "$OUT/marks-story.json" tests/marks/golden.json
echo "$(grep -c '"name"' tests/marks/golden.json) marks byte-identical in both renderers and the golden file"

for shape in ${SHAPES:-feed vertical}; do
  case $shape in
    feed) min=96; thumbnail=338 ;;
    vertical) min=90; thumbnail=480 ;;
    *) exit 2 ;;
  esac
  dir=$OUT/$shape/edge
  echo "== $shape: headline heights and a frame of each beat for every edge-case recap"
  mkdir -p "$dir"
  timeout 300 "$BIN" check --shape "$shape" ../fixtures/edge/*.json ../fixtures/recap.sample.json > "$dir/headlines.tsv"
  awk -F'\t' -v min="$min" '{
    split($2, sky, " "); split($3, fleet, " ");
    if (sky[3] + 0 < min || (fleet[3] != "-" && fleet[3] + 0 < min)) {
      print "headline under " min " px: " $0;
      failed = 1;
    }
  } END { exit failed }' "$dir/headlines.tsv"
  for f in ../fixtures/edge/*.json; do
    n=$(basename "$f" .json)
    for at in 3000 6900 10000 13000; do
      timeout 60 "$BIN" frame "$f" --shape "$shape" --at "$at" --height "$thumbnail" --out "$dir/$n-$at.png"
    done
  done
  echo "edge frames in $dir"
done
mkdir -p "$OUT/edge"
for f in ../fixtures/edge/*.json; do
  n=$(basename "$f" .json)
  timeout 60 "$BIN" cards "$f" --out-dir "$OUT/edge/$n-cards" 2>/dev/null
done
exit "$feed_failed"
