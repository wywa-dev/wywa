#!/bin/sh
# The default path with the network blocked, in three parts.
#  1. A canary: a local connection under the kill profile is killed (exit 137), so the profile works.
#  2. `npx` from the tarball, cold and offline, inside a macOS sandbox that kills any process on its first
#     network operation: install, scan, story page, cards and clip. Passing means it exited 0 with every
#     file written. The sandbox does not log denials, so survival is the count. Then the same with the tab:
#     the reading page written and opened through a stand-in for `open`, then turned into the story.
#  3. The story page in headless Chrome for the whole story with all IP traffic denied (Chrome cannot start
#     under the kill profile), passing when it plays to the end and requests nothing but file:, data: and blob:.
# usage: [WYWO_ARGS="--recap FILE"] net-block.sh <tarball>... -- <synthetic-home>
set -u
here=$(cd "$(dirname "$0")" && pwd)
pkgs=""
while [ "$1" != "--" ]; do pkgs="$pkgs --package=$1"; shift; done
shift
home=$1
case "$home" in /tmp/*) ;; *) echo "the home must be a synthetic one under /tmp" >&2; exit 2 ;; esac
unset CLAUDE_CONFIG_DIR CODEX_HOME T3CODE_HOME PI_CODING_AGENT_DIR PI_CODING_AGENT_SESSION_DIR
export WYWO_LINK_ENDPOINT=off WYWO_LINK_TEST=1
kill_all='(version 1)(allow default)(deny network* (with send-signal SIGKILL))'
deny_ip='(version 1)(allow default)(deny network-outbound (remote ip "*:*"))(deny network-inbound (local ip "*:*"))(deny network-bind (local ip "*:*"))'
out=/tmp/wywo-netblock-out
cache=/tmp/wywo-netblock-npm
rm -rf "$out" "$cache"
fails=0

python3 -m http.server 18765 --bind 127.0.0.1 >/dev/null 2>&1 &
server=$!
sleep 1
sandbox-exec -p "$kill_all" nc -z -w 1 127.0.0.1 18765
code=$?
kill $server
[ $code -eq 137 ] && echo "PASS canary: a local connection under the kill profile was killed (137)" || { echo "FAIL canary: exit $code"; fails=1; }

HOME="$home" npm_config_cache="$cache" npm_config_update_notifier=false \
  timeout 300 sandbox-exec -p "$kill_all" npx --yes --offline $pkgs whileyouwereout ${WYWO_ARGS:-} --no-open --out-dir "$out" </dev/null >/tmp/wywo-netblock.stdout 2>/tmp/wywo-netblock.stderr
code=$?
files=$(ls "$out" | tr '\n' ' ')
if [ $code -eq 0 ] && ls "$out"/*.mp4 >/dev/null 2>&1 && [ -f "$out/story.html" ]; then
  echo "PASS command: exit 0 under the kill profile, nothing killed; wrote $files"
else
  echo "FAIL command: exit $code; wrote $files"; cat /tmp/wywo-netblock.stderr; fails=1
fi

shim=$(mktemp -d /tmp/wywo-shim.XXXXXX)
printf '#!/bin/sh\necho "$@" >> %s/opened\n' "$shim" > "$shim/open"
chmod +x "$shim/open"
rm -rf "$out.open" "$cache"
HOME="$home" PATH="$shim:$PATH" npm_config_cache="$cache" npm_config_update_notifier=false \
  timeout 300 sandbox-exec -p "$kill_all" npx --yes --offline $pkgs whileyouwereout ${WYWO_ARGS:-} --out-dir "$out.open" </dev/null >/dev/null 2>/tmp/wywo-netblock-open.stderr
code=$?
if [ $code -eq 0 ] && grep -q 'story.html' "$shim/opened" && ls "$out.open"/*.mp4 >/dev/null 2>&1 && grep -q '"clip":"made"' "$out.open/story.html"; then
  echo "PASS default path with the tab: exit 0 under the kill profile; the reading page was opened and became the story, every file written"
else
  echo "FAIL default path with the tab: exit $code"; cat /tmp/wywo-netblock-open.stderr; fails=1
fi
rm -rf "$shim" "$out.open"

hold=${HOLD_MS:-80000}
WYWO_MEASURE_OUT=/tmp/wywo-netblock-page.json WYWO_MEASURE_HOLD_MS=$hold timeout 150 sandbox-exec -p "$deny_ip" bun "$here/open-headless.ts" "$out/story.html"
code=$?
seen=$(cat /tmp/wywo-netblock-page.json 2>/dev/null)
if [ $code -eq 0 ] && echo "$seen" | grep -q '"nonLocalRequests":\[\]'; then
  echo "PASS page: held ${hold} ms with IP traffic denied, no request off the disk: $seen"
else
  echo "FAIL page: exit $code: $seen"; fails=1
fi
rm -rf "$cache"
exit $fails
