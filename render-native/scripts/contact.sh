#!/bin/sh
# Contact sheet for the design review: this renderer's frames of each beat, the
# vertical clip above the 4:5 feed clip, above the story's frame of the same
# beat. STORY-DIR holds sky.png, fleet.png, constellation.png and end.png from
# the story builder.
# usage: contact.sh RECAP STORY-DIR OUT.png
set -eu
BIN=${CARGO_TARGET_DIR:-$HOME/.cache/agent-wrapped/target-render-native}/release/wywo-render
timeout 120 "$BIN" contact "$1" --story "$2" --out "$3"
