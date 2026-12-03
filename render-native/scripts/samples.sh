#!/bin/sh
# Both shapes for each encoder and audio format for the real-upload check: macOS (H.264 High, AAC), and Linux arm64 with Cisco's
# OpenH264 (MP3 sound, and silent), the Linux ones in a Debian container with no network.
# Needs the macOS and aarch64-unknown-linux-gnu.2.17 release builds, Docker, and Cisco's
# libopenh264-2.7.0-linux-arm64.8.so (from ciscobinary.openh264.org, decompressed).
# usage: samples.sh SCORE.wav CISCO.so OUT-DIR [RECAP]
set -eu
cd "$(dirname "$0")/.."
T=${CARGO_TARGET_DIR:-$HOME/.cache/agent-wrapped/target-render-native}
wav=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
so=$(cd "$(dirname "$2")" && pwd)/$(basename "$2")
mkdir -p "$3"
out=$(cd "$3" && pwd)
recap=${4:-../fixtures/recap.sample.json}
recap_dir=$(cd "$(dirname "$recap")" && pwd)
recap_name=$(basename "$recap")

for shape in feed vertical; do
  timeout 300 "$T/release/wywo-render" clip "$recap" --shape "$shape" --out "$out/mac-aac-$shape.mp4" --audio "$wav"
  timeout 600 docker run --rm --network none -v "$T/aarch64-unknown-linux-gnu/release:/b:ro" -v "$recap_dir:/r:ro" \
    -v "$so:/cisco.so:ro" -v "$wav:/score.wav:ro" -v "$out:/out" debian:stable-slim sh -eu -c '
    /b/wywo-render clip "$1" --shape "$2" --out "/out/linux-mp3-$2.mp4" --audio /score.wav --openh264 /cisco.so
    /b/wywo-render clip "$1" --shape "$2" --out "/out/linux-silent-$2.mp4" --openh264 /cisco.so
  ' samples "/r/$recap_name" "$shape"
  for f in mac-aac linux-mp3 linux-silent; do
    case $f in mac-aac) audio=aac ;; linux-mp3) audio=mp3 ;; *) audio=any ;; esac
    timeout 60 node ../scripts/probe-clip.mjs "$out/$f-$shape.mp4" --shape "$shape" --audio "$audio"
  done
done
