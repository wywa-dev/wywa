#!/bin/sh
# Pre-push gate for trunk-based development: `make` runs the checks for every
# part the push changes against origin/main (scripts/affected.sh). Pushes that
# touch only docs or prototype folders skip it.
# lefthook passes git's pre-push lines on stdin: <local ref> <sha> <remote ref> <sha>.
set -eu
# A push from a linked worktree runs this with GIT_DIR inside the main repo's .git; no check may inherit it.
. "$(dirname "$0")/git-env.sh"
cd "$(git rev-parse --show-toplevel)"

head=$(git rev-parse HEAD)
zero=0000000000000000000000000000000000000000
if [ ! -t 0 ]; then
  while read -r _ sha _ _; do
    [ -n "${sha:-}" ] && [ "$sha" != "$zero" ] || continue
    if [ "$sha" != "$head" ]; then
      echo "pre-push: this push sends $sha, but the checkout is at $head. Push from the worktree that has it checked out, so the gate checks what you send." >&2
      exit 1
    fi
  done
fi

base=$(git rev-parse --verify --quiet origin/main || true)
if [ -z "$base" ]; then
  echo "pre-push: no origin/main to compare with; running every check"
  exec make check
fi
changed=$(git diff --name-only "$base"...HEAD)
if [ -z "$changed" ]; then
  echo "pre-push: nothing new against origin/main"
  exit 0
fi

need=$(printf '%s\n' "$changed" | sh scripts/affected.sh)

if [ -z "$need" ]; then
  echo "pre-push: only docs or prototype folders changed; checks skipped"
  exit 0
fi

dirty=$(git status --porcelain --untracked-files=no | cut -c4- | cut -d/ -f1 | sort -u | tr '\n' ' ')
[ -z "$dirty" ] || echo "pre-push: uncommitted changes in $dirty; the gate checks the working tree, not only the commit"

echo "pre-push: make $need"
make $need
echo "pre-push: trunk gate passed"
