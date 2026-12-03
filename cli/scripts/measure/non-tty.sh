#!/bin/sh
# What an agent sees when it runs `npx whileyouwereout`: stdout is a pipe and stdin is empty.
# Passes when the command opens the tab, asks nothing, exits 0, and prints only paths of files that exist;
# when --numbers adds the count and the post; and when --link refuses without a terminal and uploads nothing.
# usage: [WYWO_ARGS="--recap FILE"] non-tty.sh <tarball>... -- <synthetic-home>
set -u
pkgs=""
while [ "$1" != "--" ]; do pkgs="$pkgs --package=$1"; shift; done
shift
home=$1
case "$home" in /tmp/*) ;; *) echo "the home must be a synthetic one under /tmp" >&2; exit 2 ;; esac
unset CLAUDE_CONFIG_DIR CODEX_HOME T3CODE_HOME PI_CODING_AGENT_DIR PI_CODING_AGENT_SESSION_DIR
export WYWO_LINK_ENDPOINT=off WYWO_LINK_TEST=1
shim=$(mktemp -d /tmp/wywo-shim.XXXXXX)
printf '#!/bin/sh\necho "$@" >> %s/opened\n' "$shim" > "$shim/open"
chmod +x "$shim/open"
export HOME="$home" PATH="$shim:$PATH" npm_config_cache=/tmp/wywo-nontty-npm npm_config_update_notifier=false
out=/tmp/wywo-nontty-out
fails=0
check() { if [ "$1" -eq 0 ]; then echo "PASS $2"; else echo "FAIL $2"; fails=1; fi; }

rm -rf "$out"
start=$(date +%s)
timeout 120 npx --yes $pkgs whileyouwereout ${WYWO_ARGS:-} --out-dir "$out" </dev/null >/tmp/wywo-nontty.stdout 2>/tmp/wywo-nontty.stderr
code=$?
secs=$(($(date +%s) - start))
check $code "exit 0 with stdin empty and stdout a pipe (${secs} s)"
bad=0
while IFS= read -r line; do
  case "$line" in /*) [ -e "$line" ] || bad=1 ;; *) bad=1 ;; esac
done < /tmp/wywo-nontty.stdout
check $bad "stdout holds only paths of files that exist: $(wc -l < /tmp/wywo-nontty.stdout | tr -d ' ') lines"
grep -q 'story.html' "$shim/opened" 2>/dev/null
check $? "the story tab was opened"
[ ! -s /tmp/wywo-nontty.stderr ]
check $? "nothing on stderr"

timeout 120 npx --yes $pkgs whileyouwereout ${WYWO_ARGS:-} --no-open --numbers --out-dir "$out" </dev/null >/tmp/wywo-nontty-numbers.stdout 2>&1
grep -q ' prompts · ' /tmp/wywo-nontty-numbers.stdout && grep -q 'npx whileyouwereout' /tmp/wywo-nontty-numbers.stdout
check $? "--numbers adds the count and the post"

before=$(ls "$home/.cache/agent-wrapped/link-standin" 2>/dev/null | wc -l | tr -d ' ')
WYWO_LINK_ENDPOINT=http://127.0.0.1:1 timeout 120 npx --yes $pkgs whileyouwereout ${WYWO_ARGS:-} --no-open --link --out-dir "$out" </dev/null >/dev/null 2>/tmp/wywo-nontty-link.stderr
code=$?
after=$(ls "$home/.cache/agent-wrapped/link-standin" 2>/dev/null | wc -l | tr -d ' ')
[ $code -eq 1 ] && [ "$before" = "$after" ] && grep -q 'Nothing was uploaded' /tmp/wywo-nontty-link.stderr
check $? "--link without a terminal exits 1 and uploads nothing"

rm -rf "$shim" /tmp/wywo-nontty-npm
exit $fails
