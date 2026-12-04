#!/bin/sh
# Makes the public repo from a revision of this private one: a new git repository with one commit holding that
# revision's tree, filtered by INCLUDE, in ~/.cache/agent-wrapped/public-export/<short sha>/. Old commits never leave.
# The result is the working repo people clone, build and test, not a snapshot. It never adds a remote and never
# pushes; publishing the result is the owner's step.
#
# It refuses, and makes no repository, when the revision has no LICENSE file, or when scan-public.mjs finds anything
# private in the filtered tree, a manifest without the licence, or a workflow that could reach a self-hosted runner
# (it lists what it checks).
# Either way it prints the scan's findings and the file count, and leaves the filtered tree in <short sha>.tree/.
#
# The scan needs the owner's first name, which this repo never stores: put it in WYWO_PRIVATE_TERMS (comma-separated)
# or on a line of ~/.config/agent-wrapped/private-terms, a file outside the repo.
# WYWO_EXPORT_AUTHOR="Name <email>" sets the commit's author and committer; the default names no person.
# usage: sh scripts/release/export-public.sh [revision]        (default HEAD)
set -eu
. "$(dirname "$0")/../git-env.sh"

# The product folders; what a contributor needs to build, check and follow the rules (Makefile, scripts/, the CI
# workflows, the pre-push gate, AGENTS.md, the SPEC, EVIDENCE.md and the verify skill in .agents/ and .claude/); the
# one prototype file the checks call, the feed stand-in's star count; the README, the release notes and LICENSE.
# Prototype folders, research/, pitch/ and .github/mac-runner.md, the private CI's runner notes, stay out.
INCLUDE="schema engine story look render-native score cli share-link fixtures copy Makefile scripts .github/workflows lefthook.yml AGENTS.md docs/SPEC.md EVIDENCE.md .agents .claude surface/feed-check/stars.ts README.md docs/RELEASE.md .gitignore LICENSE"

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
rev=${1:-HEAD}
sha=$(git -C "$repo" rev-parse --verify --quiet "$rev^{commit}") || { echo "no commit $rev" >&2; exit 2; }
short=$(git -C "$repo" rev-parse --short=12 "$sha")
root="$HOME/.cache/agent-wrapped/public-export"
out="$root/$short"
tree="$root/$short.tree"
[ ! -e "$out" ] || { echo "$out already exists; remove it to export $short again" >&2; exit 2; }

paths=""
missing=""
for p in $INCLUDE; do
  if git -C "$repo" cat-file -e "$sha:$p" 2>/dev/null; then paths="$paths $p"; else missing="$missing $p"; fi
done
rm -rf "$tree"
mkdir -p "$tree"
# shellcheck disable=SC2086
git -C "$repo" archive "$sha" $paths | tar -x -C "$tree"
files=$(find "$tree" -type f -o -type l | wc -l | tr -d ' ')
echo "== $files files from $short:$paths"
[ -z "$missing" ] || echo "   not in $short:$missing"

refuse=""
echo "== privacy scan"
node "$repo/scripts/release/scan-public.mjs" "$tree" --repo "$repo" || refuse="the scan found private data (above)"

if [ ! -f "$tree/LICENSE" ]; then
  echo "== no LICENSE: $short has no LICENSE file. The owner has not chosen a licence yet, and a public repo without one"
  echo "   grants nobody the right to use the code. Add LICENSE at the top of the repo and set \"license\" in every"
  echo "   package.json and Cargo.toml to the same licence, commit, and export again."
  refuse="${refuse:+$refuse; }no LICENSE file"
fi

if [ -n "$refuse" ]; then
  echo "Refusing to export $short: $refuse. The filtered tree is in $tree for a look; no repository was made."
  exit 1
fi

author=${WYWO_EXPORT_AUTHOR:-while you were away <noreply@whileyouwereaway.dev>}
name=${author% <*}
email=${author##*<}
email=${email%>}
version=$(node -p "require('$tree/cli/package.json').version")
mv "$tree" "$out"
now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
g() {
  GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 \
    GIT_AUTHOR_NAME="$name" GIT_AUTHOR_EMAIL="$email" GIT_COMMITTER_NAME="$name" GIT_COMMITTER_EMAIL="$email" \
    GIT_AUTHOR_DATE="$now" GIT_COMMITTER_DATE="$now" \
    git -C "$out" -c commit.gpgsign=false -c core.hooksPath=/dev/null "$@"
}
g init -q --template= -b main
g add --all --force
g commit -q -m "while you were away $version"
committed=$(g ls-tree -r --name-only HEAD | wc -l | tr -d ' ')
[ "$committed" -eq "$files" ] || { echo "committed $committed files of $files" >&2; exit 1; }
[ -z "$(g remote)" ] || { echo "the export has a remote; remove it" >&2; exit 1; }
echo "Exported $files files of $short to $out as one commit, $(g rev-parse --short HEAD), by $name <$email>. No remote."
