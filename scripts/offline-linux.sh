#!/bin/sh
# The command end to end with no network, on Linux (SPEC, "Stays local"): the
# packed tarball through `npx --offline`, run in a network namespace whose only
# interface is a loopback that is down, on a synthetic home copied from
# engine/fixtures. It passes when wywo exits 0 with the story page, the recap and
# the three cards written. A canary first shows that a connection that opens
# outside the namespace fails inside it.
# usage: sh scripts/offline-linux.sh   (needs story/dist from `make check-story`)
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
[ "$(uname -s)" = Linux ] || { echo "offline-linux: Linux only; macOS has cli/scripts/measure/net-block.sh" >&2; exit 2; }
[ -f "$repo/story/dist/index.html" ] || { echo "offline-linux: no story/dist/index.html; run make check-story first" >&2; exit 2; }
unset CLAUDE_CONFIG_DIR CODEX_HOME T3CODE_HOME PI_CODING_AGENT_DIR PI_CODING_AGENT_SESSION_DIR

if sudo -n true 2>/dev/null; then
  netless() { sudo -n unshare --net -- setpriv --reuid="$(id -u)" --regid="$(id -g)" --init-groups -- "$@"; }
elif unshare --user --map-root-user --net true 2>/dev/null; then
  netless() { unshare --user --map-root-user --net -- "$@"; }
else
  echo "offline-linux: cannot make a network namespace here (no passwordless sudo and no user namespaces)" >&2
  exit 2
fi

work=$(mktemp -d /tmp/wywo-offline.XXXXXX)
echo "== the package"
(cd "$repo" && sh cli/scripts/build.sh) > "$work/build.log" 2>&1 || { tail -40 "$work/build.log"; exit 1; }
tgz=$(ls "$repo"/cli/dist/local/whileyouwereout-*.tgz)
echo "$tgz ($(wc -c < "$tgz" | tr -d ' ') bytes)"

home="$work/home" out="$work/out" cache="$work/npm"
mkdir -p "$home/.claude" "$home/.codex" "$home/.pi" "$out" "$cache"
cp -R "$repo/engine/fixtures/claude/." "$home/.claude"
cp -R "$repo/engine/fixtures/codex/." "$home/.codex"
cp -R "$repo/engine/fixtures/pi/." "$home/.pi"
run() {
  netless env -i PATH="$PATH" HOME="$home" WYWO_TEST_HOME="$home" TMPDIR=/tmp LANG=C.UTF-8 \
    WYWO_LINK_ENDPOINT=off WYWO_LINK_TEST=1 \
    npm_config_cache="$cache" npm_config_update_notifier=false npm_config_audit=false npm_config_fund=false "$@"
}

fails=0
pass() { echo "PASS $1"; }
fail() { echo "FAIL $1"; fails=1; }

echo "== canary"
probe='const s=require("net").connect({host:"1.1.1.1",port:443});s.setTimeout(3000);s.on("connect",()=>{console.log("open");process.exit(0)});s.on("error",e=>{console.log(e.code);process.exit(1)});s.on("timeout",()=>{console.log("timeout");process.exit(1)})'
outside=$(node -e "$probe" || true)
inside=$(run node -e "$probe" || true)
links=$(run awk -F: 'NR > 2 { gsub(/ /, "", $1); printf "%s ", $1 }' /proc/net/dev)
if [ "$inside" != open ] && [ "$links" = "lo " ]; then
  pass "canary: 1.1.1.1:443 is $outside outside the namespace and $inside inside; interfaces inside: $links"
else
  fail "canary: inside the namespace 1.1.1.1:443 is $inside and the interfaces are $links"
fi

echo "== npx --offline from the tarball, inside the namespace"
start=$(date +%s)
set +e
run timeout 300 npx --yes --offline --package="$tgz" whileyouwereout --only-dirs --claude-dir "$home/.claude" --codex-dir "$home/.codex" --pi-dir "$home/.pi" --no-open --out-dir "$out" </dev/null >"$work/stdout" 2>"$work/stderr"
code=$?
set -e
secs=$(($(date +%s) - start))
written=$(ls "$out" | tr '\n' ' ')
cards=$(ls "$out" | grep -c -E -- '-(wide|story|feed)\.png$' || true)
if [ "$code" -eq 0 ] && [ -f "$out/story.html" ] && [ -f "$out/recap.json" ] && [ "$cards" -eq 3 ]; then
  pass "command: exit 0 in ${secs} s with no network; wrote $written"
else
  fail "command: exit $code in ${secs} s; wrote $written"
  sed 's/^/  stderr: /' "$work/stderr" | tail -20
fi
ls "$out"/*.mp4 >/dev/null 2>&1 && echo "note: a clip was written" || echo "note: no clip, as SPEC asks for Linux without a terminal"
exit $fails
