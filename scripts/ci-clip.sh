#!/bin/sh
# The share files from the synthetic sample recap, in the command's order: the
# clip cues, the score, three cards and both clips.
# usage: scripts/ci-clip.sh RENDER-BIN OUT-DIR [clip options...]
# Writes made=true or made=false to $GITHUB_OUTPUT.
# `wywo-render clip` exits 4, with its reason on stderr, when this machine
# cannot make the clip. That is a warning with no clip, not a pass, and a
# failure when WYWO_CLIP_REQUIRED=1, as every clip job sets it.
set -eu
bin=$1 out=$2
shift 2
recap=fixtures/recap.sample.json
note() {
  echo "$1"
  [ -z "${GITHUB_STEP_SUMMARY:-}" ] || printf '%s\n\n' "$1" >> "$GITHUB_STEP_SUMMARY"
}
made() { [ -z "${GITHUB_OUTPUT:-}" ] || echo "made=$1" >> "$GITHUB_OUTPUT"; }

mkdir -p "$out/cards"
"$bin" cues --out "$out/cues.json"
bun score/src/cli.ts --recap "$recap" --cues "$out/cues.json" --out "$out/score.wav"
"$bin" cards "$recap" --out-dir "$out/cards"
ls -l "$out/cards"

for shape in feed vertical; do
  case $shape in
    feed) file=$out/clip.mp4 ;;
    vertical) file=$out/clip-vertical.mp4 ;;
  esac
  start=$(date +%s)
  code=0
  "$bin" clip "$recap" --shape "$shape" --out "$file" --audio "$out/score.wav" "$@" || code=$?
  case $code in
    0)
      note "$shape clip made in $(($(date +%s) - start)) s: $(wc -c < "$file" | tr -d ' ') bytes."
      ;;
    4)
      made false
      msg="wywo-render clip exited 4: this $(uname -s) machine cannot make the $shape clip (the reason is above). The cards were made."
      echo "::warning title=No $shape clip on $(uname -s)::$msg"
      note "**No $shape clip.** $msg"
      [ "${WYWO_CLIP_REQUIRED:-0}" != 1 ] || { echo "::error::WYWO_CLIP_REQUIRED=1 and there is no $shape clip"; exit 1; }
      exit 0
      ;;
    *)
      made false
      echo "::error title=$shape clip failed::wywo-render clip exited $code"
      exit "$code"
      ;;
  esac
done
made true
