#!/bin/sh
# Checks macOS binaries before they ship: each must load on the oldest macOS the package supports (--min) and load
# only system libraries, those under /System/Library/ or /usr/lib/. An @rpath library passes only when it is a
# Swift runtime library (libswift*.dylib) and the binary carries an LC_RPATH to /usr/lib/swift, where macOS keeps
# them; any other @rpath, @loader_path or @executable_path library, or one from Homebrew or a build folder, fails.
# darwin-x64's wywo-render once shipped @rpath/libswiftCoreMedia.dylib with no LC_RPATH, and dyld refused to start it.
# usage: sh scripts/macos-links.sh --min <macOS version> <binary>...
set -eu
[ "${1:-}" = --min ] && [ $# -ge 3 ] || { echo "usage: $0 --min <macOS version> <binary>..." >&2; exit 2; }
min=$2
shift 2

newer() { [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -t. -k1,1n -k2,2n -k3,3n | tail -1)" = "$1" ]; }

fails=0
for b in "$@"; do
  loads=$(otool -l "$b")
  needs=$(printf '%s\n' "$loads" | awk '/cmd LC_BUILD_VERSION/ { b = 1 } b && $1 == "minos" { print $2; exit } /cmd LC_VERSION_MIN_MACOSX/ { v = 1 } v && $1 == "version" { print $2; exit }')
  rpaths=$(printf '%s\n' "$loads" | awk '/cmd LC_RPATH/ { getline; getline; print $2 }' | tr '\n' ' ')
  echo "$b: macOS ${needs:-unknown} or later; LC_RPATH: ${rpaths:-none}"
  if [ -z "$needs" ]; then
    echo "FAIL $b names no minimum macOS"
    fails=1
  elif newer "$needs" "$min"; then
    echo "FAIL $b needs macOS $needs, newer than $min"
    fails=1
  fi
  for lib in $(otool -L "$b" | tail -n +2 | awk '{ print $1 }'); do
    case "$lib" in
      /System/Library/* | /usr/lib/*) ;;
      @rpath/libswift*.dylib)
        case " $rpaths " in
          *" /usr/lib/swift "*) ;;
          *) echo "FAIL $b loads $lib through @rpath, but carries no LC_RPATH to /usr/lib/swift"; fails=1 ;;
        esac ;;
      *) echo "FAIL $b loads $lib, which is not a system library"; fails=1 ;;
    esac
  done
done
exit $fails
