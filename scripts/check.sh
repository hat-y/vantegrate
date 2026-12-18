#!/usr/bin/env bash
# Every fast, deterministic gate, from a fresh clone, in one command. Exits non-zero if any step fails.
#   scripts/check.sh
#
# Steps (the same commands web.yml, backend.yml `lint`/`unit` and tenants.yml run):
#   web      npm ci, typecheck, lint, TZ=UTC npm test (the WHOLE suite: AGENTS.md lesson 9, CI runs UTC: lesson 2)
#   backend  cargo fmt --check, clippy -D warnings, cargo test --workspace
#   typeshare scripts/typeshare/generate.sh --check (contract drift)
#   tenants  scripts/tenants/test_preview.py
# Not here, on purpose: the contract shards (scripts/contracts/run-rust.sh) need Postgres, MinIO and
# running servers and take too long; backend.yml runs them on every PR (job `backend`).
# No step needs a service (cargo test --workspace and the web suite run without Postgres/MinIO), so
# nothing is started. If a step ever needs one, start it here with `docker compose up -d --wait <svc>`.
#
# Toolchains are never installed here: a missing tool stops the script with a message. Rust and
# typeshare-cli come from mise.toml (through `mise exec` when mise is installed, else from PATH).
# Budget: the whole run must finish under CHECK_TIMEOUT_SECONDS (default 480 = 8 minutes); a step
# still running at the deadline is killed and the script fails.
set -euo pipefail
set -m # every step gets its own process group so the deadline can kill the whole tree

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

BUDGET="${CHECK_TIMEOUT_SECONDS:-480}"
START="$(date +%s)"
NAMES=()
SECS=()
RESULTS=()
FAILED=0

die() { echo "check.sh: $*" >&2; exit 2; }

# ---- tools -----------------------------------------------------------------------------------
need() { command -v "$1" >/dev/null 2>&1 || die "missing tool '$1': $2"; }
need node "install Node 24 (as in .github/workflows/web.yml)"
need npm "install Node 24 (it ships npm)"
# preview.py reads TOML with tomllib, so it needs Python 3.11+ (macOS ships 3.9 as python3).
PY=""
for c in python3 python3.13 python3.12 python3.11; do
  if command -v "$c" >/dev/null 2>&1 && "$c" -c 'import sys; sys.exit(sys.version_info < (3, 11))' 2>/dev/null; then PY="$c"; break; fi
done
[ -n "$PY" ] || die "missing Python 3.11 or newer (scripts/tenants/preview.py needs tomllib)"
node_major="$(node -p 'process.versions.node.split(".")[0]')"
[ "$node_major" -ge 24 ] || die "Node $node_major found, Node 24 or newer is required (web.yml uses 24)"

# Rust and typeshare-cli are pinned in mise.toml. With mise, run through it but never auto-install:
# a missing pinned version fails instead of downloading a toolchain behind your back.
if command -v mise >/dev/null 2>&1; then
  export MISE_AUTO_INSTALL=0
  if ! mise exec -- cargo --version >/dev/null 2>&1; then
    die "mise.toml pins rust but it is not installed: run 'mise install rust' (then 'mise install' for typeshare-cli)"
  fi
  MX=(mise exec --)
else
  need cargo "install the Rust toolchain pinned in mise.toml (with clippy and rustfmt)"
  need typeshare "install typeshare-cli (version pinned in mise.toml)"
  MX=()
fi
${MX[@]+"${MX[@]}"} cargo clippy --version >/dev/null 2>&1 || die "clippy is missing for the pinned Rust (rustup component add clippy)"
${MX[@]+"${MX[@]}"} cargo fmt --version >/dev/null 2>&1 || die "rustfmt is missing for the pinned Rust (rustup component add rustfmt)"

# ---- runner ----------------------------------------------------------------------------------
fmt_secs() { printf '%dm%02ds' "$(($1 / 60))" "$(($1 % 60))"; }

summary() {
  local total=$(($(date +%s) - START)) i
  echo
  echo "== check.sh summary =="
  for i in "${!NAMES[@]}"; do
    printf '  %-34s %8s  %s\n' "${NAMES[$i]}" "$(fmt_secs "${SECS[$i]}")" "${RESULTS[$i]}"
  done
  printf '  %-34s %8s  (budget %s)\n' "total" "$(fmt_secs "$total")" "$(fmt_secs "$BUDGET")"
  if [ "$FAILED" -eq 0 ]; then echo "check.sh: OK"; else echo "check.sh: FAILED" >&2; fi
}

# step "<name>" <dir> <command...>: runs the command in <dir>, records time and result, keeps going
# after a failure so one run reports every broken gate.
step() {
  local name="$1" dir="$2"; shift 2
  local t0 left pid watchdog rc
  t0="$(date +%s)"
  left=$((BUDGET - (t0 - START)))
  echo
  echo "==> $name"
  if [ "$left" -le 0 ]; then
    NAMES+=("$name"); SECS+=(0); RESULTS+=("SKIPPED (budget spent)"); FAILED=1
    return
  fi
  (cd "$dir" && exec "$@") &
  pid=$!
  ( sleep "$left"; kill -TERM -- "-$pid" 2>/dev/null; sleep 5; kill -KILL -- "-$pid" 2>/dev/null ) >/dev/null 2>&1 &
  watchdog=$!
  rc=0
  wait "$pid" || rc=$?
  kill -KILL -- "-$watchdog" 2>/dev/null || kill "$watchdog" 2>/dev/null || true
  wait "$watchdog" 2>/dev/null || true
  NAMES+=("$name"); SECS+=($(($(date +%s) - t0)))
  if [ "$rc" -eq 0 ]; then
    RESULTS+=("ok")
  elif [ "$(($(date +%s) - START))" -ge "$BUDGET" ]; then
    RESULTS+=("TIMEOUT (budget $(fmt_secs "$BUDGET") spent)"); FAILED=1
  else
    RESULTS+=("FAILED (exit $rc)"); FAILED=1
  fi
}

trap 'summary_rc=$?; trap - EXIT; [ "${#NAMES[@]}" -gt 0 ] && summary; exit $summary_rc' EXIT

# ---- steps -----------------------------------------------------------------------------------
step "web: npm ci"          apps/web npm ci --no-audit --no-fund
step "web: typecheck"       apps/web npm run typecheck
step "web: lint"            apps/web npm run lint
step "web: test (TZ=UTC)"   apps/web env TZ=UTC npm test

step "backend: fmt"         backend ${MX[@]+"${MX[@]}"} cargo fmt --all --check
step "backend: clippy"      backend ${MX[@]+"${MX[@]}"} cargo clippy --workspace --all-targets -- -D warnings
step "backend: test"        backend ${MX[@]+"${MX[@]}"} cargo test --workspace

step "typeshare: drift"     . scripts/typeshare/generate.sh --check
step "tenants: preview tests" . "$PY" scripts/tenants/test_preview.py

[ "$FAILED" -eq 0 ]
