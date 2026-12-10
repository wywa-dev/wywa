#!/bin/sh
# What an agent sees when it runs `npx wywa`: stdout is a pipe and stdin is empty.
# Passes when the command opens the tab, asks nothing, exits 0, and prints the relay format
# with absolute paths and no numbers; when --numbers adds the count and the post; when --json
# emits one wywa.result/2 document without opening a browser; and when --link refuses without a terminal.
# usage: [WYWO_ARGS="--recap FILE"] non-tty.sh <tarball>... -- <synthetic-home>
set -u
pkgs=""
while [ "$1" != "--" ]; do pkgs="$pkgs --package=$1"; shift; done
shift
home=$1
case "$home" in /tmp/*) ;; *) echo "the home must be a synthetic one under /tmp" >&2; exit 2 ;; esac
unset CLAUDE_CONFIG_DIR CODEX_HOME T3CODE_HOME PI_CODING_AGENT_DIR PI_CODING_AGENT_SESSION_DIR SSH_CONNECTION SSH_CLIENT SSH_TTY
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
timeout 120 npx --yes $pkgs wywa ${WYWO_ARGS:-} --out-dir "$out" </dev/null >/tmp/wywo-nontty.stdout 2>/tmp/wywo-nontty.stderr
code=$?
secs=$(($(date +%s) - start))
check $code "exit 0 with stdin empty and stdout a pipe (${secs} s)"
grep -q '^while you were away: done in ' /tmp/wywo-nontty.stdout && \
  grep -q "^Story   $out/story\.html$" /tmp/wywo-nontty.stdout && \
  grep -q "^Files   $out/$" /tmp/wywo-nontty.stdout && \
  grep -q "Their numbers are left out of this output\." /tmp/wywo-nontty.stdout && \
  ! grep -q ' prompts · ' /tmp/wywo-nontty.stdout
check $? "stdout uses relay format with absolute paths and omits numbers"
grep -q 'story.html' "$shim/opened" 2>/dev/null
check $? "the story tab was opened"
! grep -vqE '^(reading history…|read [0-9,]+ sessions? in .*|making clip and cards…)$' /tmp/wywo-nontty.stderr
check $? "stderr holds only progress lines"

rm -f "$shim/opened"
WYWA_NO_PROGRESS=1 timeout 120 npx --yes $pkgs wywa ${WYWO_ARGS:-} --json --out-dir "$out" </dev/null >/tmp/wywo-nontty-json.stdout 2>/tmp/wywo-nontty-json.stderr
code=$?
node -e 'const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); process.exit(d.schema === "wywa.result/2" && d.ok === true && d.numbers === null && d.story.opened === "none" ? 0 : 1)' /tmp/wywo-nontty-json.stdout
json_ok=$?
[ $code -eq 0 ] && [ $json_ok -eq 0 ] && [ ! -s /tmp/wywo-nontty-json.stderr ] && [ ! -e "$shim/opened" ]
check $? "--json emits one wywa.result/2 document, silences stderr with WYWA_NO_PROGRESS=1, and does not open a browser"

timeout 120 npx --yes $pkgs wywa ${WYWO_ARGS:-} --no-open --numbers --out-dir "$out" </dev/null >/tmp/wywo-nontty-numbers.stdout 2>&1
grep -q ' prompts · ' /tmp/wywo-nontty-numbers.stdout && grep -q 'npx wywa' /tmp/wywo-nontty-numbers.stdout
check $? "--numbers adds the count and the post"

before=$(ls "$home/.cache/agent-wrapped/link-standin" 2>/dev/null | wc -l | tr -d ' ')
WYWO_LINK_ENDPOINT=http://127.0.0.1:1 timeout 120 npx --yes $pkgs wywa ${WYWO_ARGS:-} --no-open --link --out-dir "$out" </dev/null >/dev/null 2>/tmp/wywo-nontty-link.stderr
code=$?
after=$(ls "$home/.cache/agent-wrapped/link-standin" 2>/dev/null | wc -l | tr -d ' ')
[ $code -eq 1 ] && [ "$before" = "$after" ] && grep -q 'Nothing was uploaded' /tmp/wywo-nontty-link.stderr
check $? "--link without a terminal exits 1 and uploads nothing"

rm -rf "$shim" /tmp/wywo-nontty-npm
exit $fails
