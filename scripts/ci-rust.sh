#!/bin/sh
# One CI job's Rust: the pinned toolchain, and nothing else on PATH before it. A runner's PATH can hold another Rust
# ahead of rustup's proxies: a self-hosted Mac's put Homebrew's cargo and rustc there, so RUSTUP_TOOLCHAIN pinned
# nothing and its jobs built with whatever Homebrew had. This puts rustup's bin folder first, for this step and every
# later one (GITHUB_PATH); installs the toolchain and adds the given targets and components to it; sets
# RUSTUP_TOOLCHAIN (GITHUB_ENV); and fails, naming what it found, unless rustc and cargo are that version.
# It never runs `rustup default`.
# usage: sh scripts/ci-rust.sh <toolchain> [--target TARGET]... [--component COMPONENT]...
set -eu
[ $# -gt 0 ] || { echo "usage: $0 <toolchain> [--target TARGET]... [--component COMPONENT]..." >&2; exit 2; }
toolchain=$1
shift
targets=""
components=""
while [ $# -gt 0 ]; do
  case "$1" in
    --target) targets="$targets $2"; shift 2 ;;
    --component) components="$components $2"; shift 2 ;;
    *) echo "ci-rust: unknown argument $1" >&2; exit 2 ;;
  esac
done

bin="${CARGO_HOME:-$HOME/.cargo}/bin"
native=$bin
case "$(uname -s)" in
  MINGW* | MSYS* | CYGWIN*) bin=$(cygpath -u "$bin"); native=$(cygpath -w "$bin") ;;
esac
export PATH="$bin:$PATH"

rustup toolchain install "$toolchain" --profile minimal --no-self-update
# shellcheck disable=SC2086
[ -z "$components" ] || rustup component add --toolchain "$toolchain" $components
# shellcheck disable=SC2086
[ -z "$targets" ] || rustup target add --toolchain "$toolchain" $targets
export RUSTUP_TOOLCHAIN="$toolchain"

for tool in rustc cargo; do
  v=$("$tool" --version | tr -d '\r')
  echo "$tool: $(command -v "$tool"): $v"
  case "$v" in
    "$tool $toolchain" | "$tool $toolchain "*) ;;
    *) echo "::error::$tool is \"$v\" from $(command -v "$tool"), not $toolchain"; exit 1 ;;
  esac
done
rustup target list --installed --toolchain "$toolchain"

[ -z "${GITHUB_PATH:-}" ] || echo "$native" >> "$GITHUB_PATH"
[ -z "${GITHUB_ENV:-}" ] || echo "RUSTUP_TOOLCHAIN=$toolchain" >> "$GITHUB_ENV"
