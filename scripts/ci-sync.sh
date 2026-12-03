#!/bin/sh
# The clip's sound against the score's WAV, round the fleet cue (4.2 s) and the
# constellation cue (7.8 s), with render-native/scripts/sync.ts. In sync is a
# lag of 0 samples at both; anything else fails. Needs ffmpeg and bun.
# usage: scripts/ci-sync.sh CLIP.mp4 SCORE.wav
set -eu
clip=$1 wav=$2
fails=0
for at in 4.2 7.8; do
  line=$(bun render-native/scripts/sync.ts "$clip" "$wav" --at "$at")
  echo "$line"
  [ -z "${GITHUB_STEP_SUMMARY:-}" ] || printf 'Sound at %s s: %s\n\n' "$at" "$line" >> "$GITHUB_STEP_SUMMARY"
  case "$line" in
    "lag 0 samples"*) ;;
    *) echo "::error title=Sound out of sync at $at s::$line"; fails=1 ;;
  esac
done
exit $fails
