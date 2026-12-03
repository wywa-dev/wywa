#!/bin/sh
# Plays the clip in a new Rex block without taking focus, collects only its
# --stats JSON, and closes the window it opened. Takes no screenshot.
# A block the app is not showing runs at 80 x 24, so this proves the protocol
# and the frame rate, not the real size.
# usage: rex.sh RECAP OUT-DIR [play options]
set -eu
REX="$HOME/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex"
BIN=${CARGO_TARGET_DIR:-$HOME/.cache/agent-wrapped/target-render-native}/release/wywo-render
recap=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
out=$2
shift 2
mkdir -p "$out"
rm -f "$out/stats.json"
made=$(timeout 20 "$REX" run --json --focus=false --keep-open --label "wywo-render-$$" --shell=none -- "$BIN" play "$recap" --stats "$out/stats.json" --exit-at-end "$@")
window=$(printf '%s' "$made" | sed -n 's/.*"window_id": *"\([^"]*\)".*/\1/p' | head -1)
i=0
while [ ! -s "$out/stats.json" ] && [ $i -lt 90 ]; do sleep 1; i=$((i + 1)); done
[ -n "$window" ] && timeout 10 "$REX" window close "$window" >/dev/null 2>&1 || true
cat "$out/stats.json" 2>/dev/null || echo "no stats after ${i} s"
