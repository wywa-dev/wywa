#!/bin/sh
# Enter to the first frame and to the story, cold through npx. Each run empties npm's cache, installs from the
# tarball and runs `wywo` in a pseudo-terminal (tty) or with stdout piped (pipe), with headless Chrome standing
# in for `open`. Like `open`, the stand-in returns at once and the page loads behind it. The first frame is the
# reading screen while the engine reads, or the story when the read ended before the page loaded. The scan ends
# when the engine has written recap.json, and the story must start within 1 s of that.
# With WARM=1 one Chrome stays running and each run opens a tab in it, as when a person's browser is open.
# With HEADED=1 Chrome draws on the GPU in a window, as a person's browser does; headless Chrome draws WebGL on
# the CPU. WYWO_CMD replaces `npx ... whileyouwereout`, for example with `node cli/bin/wywo.js` to time a checkout.
# With `real` in place of a home, it reads your own history and prints timings only; files go to
# ~/.cache/agent-wrapped/cli-real/run, and the last run's are kept.
# usage: [WARM=1] [HEADED=1] [WYWO_CMD=...] [WYWO_ARGS="--recap FILE"] ttff.sh <tarball>... -- <synthetic-home|real> [runs] [tty|pipe]
set -eu
here=$(cd "$(dirname "$0")" && pwd)
pkgs=""
while [ "$1" != "--" ]; do pkgs="$pkgs --package=$1"; shift; done
shift
home=$1
runs=${2:-12}
mode=${3:-tty}
case "$home" in /tmp/*|real) ;; *) echo "the home must be a synthetic one under /tmp, or real" >&2; exit 2 ;; esac
unset CLAUDE_CONFIG_DIR CODEX_HOME T3CODE_HOME PI_CODING_AGENT_DIR PI_CODING_AGENT_SESSION_DIR
export WYWO_LINK_ENDPOINT=off WYWO_LINK_TEST=1

[ "${HEADED:-}" = 1 ] && export WYWO_HEADED=1
shim=$(mktemp -d /tmp/wywo-shim.XXXXXX)
mkdir "$shim/bin"
if [ "${WARM:-}" = 1 ]; then
  cat > "$shim/bin/open" <<EOF
#!/bin/sh
[ "\$1" = "-R" ] && exit 0
perl -MTime::HiRes=time -e 'printf "%d\\n", time * 1000' > "\$WYWO_MEASURE_OUT.open"
printf '%s\n%s\n' "\$1" "\$WYWO_MEASURE_OUT" > "$shim/open.tmp" && mv "$shim/open.tmp" "$shim/open"
EOF
else
  cat > "$shim/bin/open" <<EOF
#!/bin/sh
[ "\$1" = "-R" ] && exit 0
perl -MTime::HiRes=time -e 'printf "%d\\n", time * 1000' > "\$WYWO_MEASURE_OUT.open"
bun "$here/open-headless.ts" "\$1" >/dev/null 2>&1 &
exit 0
EOF
fi
chmod +x "$shim/bin/open"
now() { perl -MTime::HiRes=time -e 'printf "%d\n", time * 1000'; }
mtime() { perl -MTime::HiRes=stat -e 'printf "%d\n", (stat($ARGV[0]))[9] * 1000' "$1"; }
if [ "${WARM:-}" = 1 ]; then
  bun "$here/open-headless.ts" --serve "$shim" >/dev/null 2>&1 &
  server=$!
  until [ -e "$shim/ready" ]; do sleep 0.1; done
fi
[ "$home" = real ] || export HOME="$home"
cmd=${WYWO_CMD:-npx --yes $pkgs whileyouwereout}
export PATH="$shim/bin:$PATH" npm_config_update_notifier=false
tally=$(mktemp /tmp/wywo-ttff-tally.XXXXXX)

for i in $(seq "$runs"); do
  cache=$(mktemp -d /tmp/wywo-npm.XXXXXX)
  if [ "$home" = real ]; then
    out="$HOME/.cache/agent-wrapped/cli-real/run"
    rm -rf "$out" && mkdir -p "$out"
  else
    out=$(mktemp -d /tmp/wywo-ttff.XXXXXX)
  fi
  res=$(mktemp -u /tmp/wywo-ttff-res.XXXXXX)
  log=$(mktemp -u /tmp/wywo-ttff-log.XXXXXX)
  export WYWO_MEASURE_OUT="$res" npm_config_cache="$cache"
  start=$(now)
  if [ "$mode" = tty ]; then
    (
      for _ in $(seq 900); do grep -q "npx whileyouwereout" "$log" 2>/dev/null && grep -q "Clip" "$log" && break; sleep 0.2; done
      printf q
    ) | script -q -t 0 "$log" $cmd ${WYWO_ARGS:-} --out-dir "$out" >/dev/null 2>&1 &
  else
    $cmd ${WYWO_ARGS:-} --out-dir "$out" </dev/null >"$log" 2>&1 &
  fi
  job=$!
  until [ -s "$res" ]; do
    [ $(($(now) - start)) -gt 90000 ] && { echo "run $i: no story after 90 s" >&2; kill "$job" 2>/dev/null; exit 1; }
    sleep 0.05
  done
  timeout 180 sh -c "while kill -0 $job 2>/dev/null; do sleep 0.2; done" || kill "$job" 2>/dev/null || true
  set -- $(node -e 'const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log(r.firstFrameAt, r.storyFrameAt, r.readingFrameAt ? "reading" : "story", r.nonLocalRequests.length + r.pageErrors.length, r.navigatedAt)' "$res")
  first=$(($1 - start))
  story=$(($2 - start))
  opened=$(($(cat "$res.open") - start))
  if [ -f "$out/recap.json" ]; then
    scanned=$(($(mtime "$out/recap.json") - start))
    after="$((story - scanned)) ms after the scan ended at ${scanned} ms"
  else
    scanned=""
    after="no scan"
  fi
  clip=$(ls "$out"/*.mp4 2>/dev/null | head -1)
  echo "run $i: first frame ($3) at ${first} ms, story at ${story} ms, ${after}; open at ${opened} ms, page navigating at $(($5 - start)) ms; page requests or errors $4; clip $( [ -n "$clip" ] && wc -c < "$clip" | tr -d ' ' || echo none) bytes"
  echo "$first ${scanned:+$((story - scanned))}" >> "$tally"
  rm -rf "$cache" "$res" "$res.open" "$log"
  [ "$home" = real ] && [ "$i" -lt "$runs" ] && rm -rf "$out"
  [ "$home" = real ] || rm -rf "$out"
done
[ -n "${server:-}" ] && { kill "$server"; sleep 1; kill -9 "$server" 2>/dev/null || true; }
rm -rf "$shim"
summary() { sort -n | awk -v what="$1" '{a[NR]=$1} END {if (!NR) exit; m = NR % 2 ? a[(NR+1)/2] : (a[NR/2] + a[NR/2+1]) / 2; printf "%s: median %d ms, min %d, max %d, n %d\n", what, m, a[1], a[NR], NR}'; }
cut -d' ' -f1 "$tally" | summary "Enter to first frame"
awk 'NF > 1 {print $2}' "$tally" | summary "scan end to story"
rm -f "$tally"
