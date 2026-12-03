#!/bin/sh
set -eu

if [ ! -t 0 ] || [ ! -t 1 ]; then
    printf '%s\n' 'Run this in the Rex pane you want to compare.' >&2
    exit 1
fi

cd -- "$(dirname -- "$0")/../.."
repo=$(pwd -P)
checkout=$(printf '%s' "$repo" | shasum -a 256 | cut -c1-12)
target="$HOME/.cache/agent-wrapped/target-check-$checkout"
(
    cd render-native
    export CARGO_TARGET_DIR="$target"
    if command -v timeout >/dev/null 2>&1; then
        set -- timeout 600
    elif command -v gtimeout >/dev/null 2>&1; then
        set -- gtimeout 600
    else
        set --
    fi
    "$@" cargo build --release --locked
)

work=$(mktemp -d "${TMPDIR:-/tmp}/wywo-rex-ab.XXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
bin="$target/release/wywo-render"
recap="$repo/fixtures/recap.sample.json"

printf '\n%s\n' 'A. Native resolution. Press any key after the clip to start B.'
(unset WYWO_HERE_MAX_PX; "$bin" play "$recap" --stats "$work/a.json")
printf '\n%s\n' 'B. Capped at 960 px. Press any key after the clip to finish.'
WYWO_HERE_MAX_PX=960 "$bin" play "$recap" --stats "$work/b.json"

node - "$work/a.json" "$work/b.json" <<'JS'
const { readFileSync } = require("node:fs");
const [a, b] = process.argv.slice(2).map((file) => JSON.parse(readFileSync(file, "utf8")));
for (const [label, s] of [["A", a], ["B", b]]) {
  const cells = `${s.shownCols}×${s.shownRows} cells`;
  console.log(`${label}  ${s.imageW}×${s.imageH} px  ${cells}  ${s.fps.toFixed(1)} fps  p50 render ${s.renderMsP50.toFixed(2)} ms`);
}
if (a.protocol !== "Kitty" || b.protocol !== "Kitty") {
  console.log("The cap did not engage. This comparison needs Kitty graphics.");
} else if (a.imageH <= 960 || b.imageH !== 960) {
  console.log("The cap did not engage. Use a pane with room for a portrait taller than 960 px.");
} else if (a.shownCols !== b.shownCols || a.shownRows !== b.shownRows) {
  console.log("The cell rectangle changed between runs. Keep the pane size fixed for the comparison.");
}
JS
