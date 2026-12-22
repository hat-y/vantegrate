#!/usr/bin/env bash
# Rebuilds the Setup prototype (design/setup-combinado*) from its generator and measures it.
# The steps run in order; mkv11_run.py holds the latest layer and is the one to edit.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
for f in "$here"/*.py "$here"/icons.json; do
  sed -e "s#/tmp/setup-audit/#$work/#g" -e "s#/Users/facundogayoso/projects/vantegrate#$root#g" "$f" > "$work/$(basename "$f")"
done
python3 "$work/mkv11_run.py"
node "$root/design/setup-combinado/check-rules.cjs"
