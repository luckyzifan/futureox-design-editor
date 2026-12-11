#!/bin/sh
set -eu
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
case "$(uname -s)/${1:-$(uname -m)}" in
  Darwin/arm64) set -- -arch arm64 ;;
  Darwin/x86_64) set -- -arch x86_64 ;;
  Linux/x86_64|Linux/aarch64) set -- ;;
  *) echo 'Unsupported target' >&2; exit 2 ;;
esac
cc -std=c11 -O3 -ffp-contract=off "$@" -c "$here/../../../design-studio/crates/design-native-accel/csrc/rgba8.c" -o "$work/rows.o"
if [ "${2:-}" = arm64 ]; then set -- "$@" "$here/arm64.S"; fi
c++ -std=c++17 -O3 -ffp-contract=off "$@" "$here/check.cpp" "$work/rows.o" -o "$work/check"
"$work/check"
