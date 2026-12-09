#!/usr/bin/env bash
# Generates packages/api-types/src/index.ts from the #[typeshare] types of vantegrate-core-types.
#   scripts/typeshare/generate.sh           write the file
#   scripts/typeshare/generate.sh --check   regenerate to a temp file and fail (exit 1) on drift
# typeshare-cli is pinned in mise.toml ("cargo:typeshare-cli"); CI and local use the same version.
# (typeshare-cli 1.13 has no built-in --check, so check mode diffs against the committed file.)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SRC="backend/crates/vantegrate-core-types/src"
OUT="packages/api-types/src/index.ts"
cd "$ROOT"

run_typeshare() {
  if command -v typeshare >/dev/null 2>&1; then
    typeshare "$@"
  else
    MISE_AUTO_INSTALL=0 mise exec "cargo:typeshare-cli" -- typeshare "$@"
  fi
}

generate() {
  run_typeshare -l typescript -c typeshare.toml -o "$1" "$SRC"
}

case "${1:-}" in
  "")
    mkdir -p "$(dirname "$OUT")"
    generate "$OUT"
    echo "wrote $OUT"
    ;;
  --check)
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' EXIT
    generate "$tmp/index.ts"
    if ! diff -u "$OUT" "$tmp/index.ts"; then
      echo "typeshare drift: $OUT is stale; run scripts/typeshare/generate.sh and commit." >&2
      exit 1
    fi
    echo "typeshare: $OUT is up to date"
    ;;
  *)
    echo "usage: $0 [--check]" >&2
    exit 2
    ;;
esac
