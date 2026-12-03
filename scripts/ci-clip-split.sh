#!/bin/sh
# Diagnostics after the clip check: how much of each clip is rendering, and the clip again with fewer render threads.
# usage: scripts/ci-clip-split.sh RENDER-BIN OUT-DIR [THREADS]
# OUT-DIR is ci-clip.sh's, with its score.wav. Prints `wywo-render bench` (render without encoding), then the clip
# made again with THREADS render threads (default 1) into a scratch file, removed afterwards. Never part of a pass.
bin=$1 out=$2 threads=${3:-1}
recap=fixtures/recap.sample.json
for shape in feed vertical; do
  echo "== $shape: render only"
  "$bin" bench "$recap" --shape "$shape" || echo "bench exited $?"
  echo "== $shape: clip with $threads render thread(s)"
  "$bin" clip "$recap" --shape "$shape" --out "$out/split-$shape.mp4" --audio "$out/score.wav" --threads "$threads" || echo "clip exited $?"
  rm -f "$out/split-$shape.mp4"
done
exit 0
