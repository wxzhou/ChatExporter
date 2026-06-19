#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
TMPDIR="$(mktemp -d)"
trap 'rm -rf "$TMPDIR"' EXIT

PREFIX="$TMPDIR/bin"
"$ROOT/install_exportcodex.sh" --prefix "$PREFIX" --skip-deps

test -L "$PREFIX/exportcodex"
test "$(readlink "$PREFIX/exportcodex")" = "$ROOT/exportcodex"

OUTPUT="$(cd /tmp && PATH="$PREFIX:$PATH" bash -c 'printf q | exportcodex')"
case "$OUTPUT" in
  *exportcodex*Recent\ 20\ unarchived\ sessions*) ;;
  *)
    printf 'unexpected exportcodex output:\n%s\n' "$OUTPUT" >&2
    exit 1
    ;;
esac
