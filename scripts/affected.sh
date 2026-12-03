#!/bin/sh
# Changed paths on stdin, one per line; prints the make targets they need:
# `check` for everything, some of check-<part>, check-verify for the verify
# skill's scripts, or nothing for docs (EVIDENCE.md and every other *.md) and
# the prototype folders. The pre-push gate and CI's scoped mode both use it.
# With --clip, prints true when the Windows and Linux clip jobs are needed.
need=""
clip=false
add() {
  for t in "$@"; do
    case " $need " in *" $t "*) ;; *) need="$need $t" ;; esac
  done
}
while IFS= read -r f; do
  [ -n "$f" ] || continue
  case "$f" in
    docs/*|research/*|*.md) continue ;;
    story-a/*|story-b/*|story-c/*|story-c2/*|story-term/*|second-act/*|deep-read/*|export/*|web-drop/*|surface/*|pitch/*|adapter-t3/*|agent-entry/*|live-read/*|.gitignore) continue ;;
  esac
  case "$f" in
    .agents/*|.claude/*) add check-verify; continue ;;
  esac
  case "$f" in
    engine/*|render-native/*|score/*|look/*|fixtures/*|schema/*|scripts/*|.github/*) clip=true ;;
  esac
  case "$f" in
    schema/*|fixtures/*|Makefile|lefthook.yml|scripts/*|.github/*) add all ;;
    engine/*) add check-engine ;;
    render-native/tests/marks/*) add check-render check-story check-link ;;
    render-native/*) add check-render ;;
    story/src/*|story/*.json|story/bun.lock|story/bunfig.toml) add check-story check-cli check-link ;;
    story/*) add check-story check-cli ;;
    score/*) add check-score check-story ;;
    cli/*) add check-cli ;;
    share-link/shared/*) add check-link check-story check-score check-render check-cli ;;
    share-link/*) add check-link ;;
    look/*) add check-render check-story check-link ;;
    copy/*) add check-render check-story check-cli check-link ;;
    *) add all; clip=true ;;
  esac
done
if [ "${1:-}" = --clip ]; then
  echo "$clip"
else
  case " $need " in *" all "*) case " $need " in *" check-verify "*) need=" check check-verify" ;; *) need=" check" ;; esac ;; esac
  echo "${need# }"
fi
