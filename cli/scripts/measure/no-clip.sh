#!/bin/sh
# The command on a machine where `wywo-render clip` exits 4 with a reason, as it does where no licensed encoder
# is there to make the clip. A stand-in renderer does that for `clip` and runs the real one for everything else.
# Passes when the story and the cards are still made, the reason is printed, the page is told there is no clip,
# and the terminal offers the cards and no link. Every file of a run is its own: a folder under $TMPDIR (or /tmp),
# kept only when a check fails, and the terminal step's output folder inside the home, named after it and removed.
# Two runs at once, even on one home, share nothing. Arguments after the home go to wywa, such as
# --only-dirs --claude-dir <home>/.claude. WYWO_NOCLIP_CONTROL=1 lets the real renderer make the clip, so the
# checks see one and must fail: the control that shows they can.
# usage: no-clip.sh <synthetic-home> [wywa arguments]      (run cli/scripts/build.sh first, for cli/vendor and cli/page)
set -u
here=$(cd "$(dirname "$0")" && pwd)
cli=$(cd "$here/../.." && pwd)
home=$1
shift
case "$home" in /tmp/*) ;; *) echo "the home must be a synthetic one under /tmp" >&2; exit 2 ;; esac
unset CLAUDE_CONFIG_DIR CODEX_HOME T3CODE_HOME PI_CODING_AGENT_DIR PI_CODING_AGENT_SESSION_DIR SSH_CONNECTION SSH_CLIENT SSH_TTY
export WYWO_LINK_ENDPOINT=off WYWO_LINK_TEST=1
reason="this machine has no H.264 encoder that may make the clip"
platform=$(node -p 'process.platform + "-" + process.arch')
work=$(cd "$(mktemp -d "${TMPDIR:-/tmp}/wywo-noclip.XXXXXX")" && pwd)
pkg=$work/pkg
mkdir -p "$pkg"
cp -R "$cli/bin" "$cli/lib" "$cli/page" "$cli/score" "$cli/link" "$cli/copy" "$cli/package.json" "$pkg/"
mkdir -p "$pkg/vendor/$platform"
cp "$cli/vendor/$platform/wrapped" "$pkg/vendor/$platform/"
cat > "$pkg/vendor/$platform/wywo-render" <<SH
#!/bin/sh
[ "\$1" = clip ] && [ "${WYWO_NOCLIP_CONTROL:-}" != 1 ] && { echo "$reason" >&2; exit 4; }
exec "$cli/vendor/$platform/wywo-render" "\$@"
SH
chmod +x "$pkg/vendor/$platform/wywo-render"
shim=$work/shim
mkdir -p "$shim"
printf '#!/bin/sh\necho "$@" >> %s/opened\n' "$shim" > "$shim/open"
chmod +x "$shim/open"
out=$work/out
fails=0
check() { if [ "$1" -eq 0 ]; then echo "PASS $2"; else echo "FAIL $2"; fails=1; fi; }

HOME="$home" PATH="$shim:$PATH" WYWA_NO_PROGRESS=1 timeout 120 node "$pkg/bin/wywo.js" "$@" --out-dir "$out" </dev/null >"$work/stdout" 2>"$work/stderr"
check $? "exit 0 without a terminal"
cards=$(ls "$out"/*-*.png 2>/dev/null | wc -l | tr -d ' ')
grep -q "^Story   $out/story\.html$" "$work/stdout" && grep -q "3 cards (PNG)" "$work/stdout" && [ "$cards" -eq 3 ] && [ -f "$out/story.html" ] && ! ls "$out"/*.mp4 >/dev/null 2>&1
check $? "stdout names the story and three cards that exist, and no clip was written"
[ "$(cat "$work/stderr")" = "wywa: no clip: $reason" ]
check $? "stderr is one line, the renderer's reason"
node -e 'const p = require("fs").readFileSync(process.argv[1], "utf8"); const s = JSON.parse(p.match(/<script id="wywo-share" type="application\/json">([^<]*)<\/script>/)[1]); process.exit(s.clip === "none" ? 0 : 1)' "$out/story.html"
check $? "the page is told there is no clip"

keys_out=$home/out/noclip-$(basename "$work")
WYWO_EXPECT_NO_CLIP=1 WYWO_NO_CLIP_REASON="$reason" timeout 180 python3 "$here/keys.py" "$home" -- node "$pkg/bin/wywo.js" "$@" --out-dir "$keys_out/while-you-were-away-$(date +%Y)" > "$work/keys.log" 2>&1
code=$?
rm -rf "$keys_out"
rmdir "$home/out" 2>/dev/null
grep -E '^(PASS|FAIL|     still running)' "$work/keys.log"
check $code "in a terminal: the keys check with no clip"
[ $fails -eq 0 ] && rm -rf "$work" || echo "kept $work"
exit $fails
