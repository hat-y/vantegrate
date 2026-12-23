#!/usr/bin/env bash
# Every fast, deterministic gate, from a fresh clone, in one command. Exits non-zero if any step fails.
#   scripts/check.sh
#
# Steps (the same commands web.yml, backend.yml `lint`/`unit` and tenants.yml run):
# Two lanes run CONCURRENTLY; inside a lane the steps are sequential and stop at the first failure:
#   web      npm ci, typecheck, lint, TZ=UTC npm test (the WHOLE suite: AGENTS.md lesson 9, CI runs UTC:
#            lesson 2), then scripts/tenants/test_preview.py and the advisory gate tests
#   backend  cargo fmt --check, clippy -D warnings, cargo test --workspace (--locked), then
#            scripts/typeshare/generate.sh --check (contract drift)
# Each lane's output goes to its own log in a mktemp dir; a failing lane's tail is printed, and the
# logs are removed when everything passes.
# Not here, on purpose: the advisory check itself (scripts/security/check-advisories.mjs; a new advisory
# must not turn unrelated PRs red, see .github/workflows/security-advisories.yml); the contract shards (scripts/contracts/run-rust.sh) need Postgres, MinIO and
# running servers and take too long; backend.yml runs them on every PR (job `backend`).
# No step needs a service (cargo test --workspace and the web suite run without Postgres/MinIO), so
# nothing is started. If a step ever needs one, start it here with `docker compose up -d --wait <svc>`.
#
# Toolchains are never installed here: a missing tool stops the script with a message. Rust and
# typeshare-cli come from mise.toml (through `mise exec` when mise is installed, else from PATH).
# Budget: the whole run must finish under CHECK_TIMEOUT_SECONDS (default 480 = 8 minutes); lanes
# still running at the deadline are killed (whole process tree) and the script fails.
set -euo pipefail
set -m # every lane gets its own process group so the deadline can kill the whole tree

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

BUDGET="${CHECK_TIMEOUT_SECONDS:-480}"
START="$(date +%s)"
FAILED=0
TAIL_LINES=60
WORK="$(mktemp -d "${TMPDIR:-/tmp}/check.XXXXXX")"
LANE_PIDS=()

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

# Lane-local state: $WORK/<lane>.log (output), $WORK/<lane>.state (one line per step:
# "RUN|name|t0" when it starts, "END|name|secs|result" when it ends), $WORK/<lane>.rc.
# lane_step "<lane>" "<name>" <dir> <command...>: runs inside a lane subshell (stdout/stderr already
# go to the lane log; fd 3 is the real stdout for progress lines). Returns the command's exit code.
lane_step() {
  local lane="$1" name="$2" dir="$3"; shift 3
  local t0 rc=0 secs
  t0="$(date +%s)"
  echo "RUN|$name|$t0" >>"$WORK/$lane.state"
  echo "==> $name"
  (cd "$dir" && exec "$@") || rc=$?
  secs=$(($(date +%s) - t0))
  if [ "$rc" -eq 0 ]; then
    echo "END|$name|$secs|ok" >>"$WORK/$lane.state"
    echo "  [$lane] ok      $name ($(fmt_secs "$secs"))" >&3
  else
    echo "END|$name|$secs|FAILED (exit $rc)" >>"$WORK/$lane.state"
    echo "  [$lane] FAILED  $name (exit $rc, $(fmt_secs "$secs"))" >&3
  fi
  return "$rc"
}

# run_lane "<lane>" <step-fn>: background subshell in its own process group; stops at the first failure.
start_lane() {
  local lane="$1" fn="$2"
  : >"$WORK/$lane.state"
  (
    set +m +e # steps stay in the lane's process group so one kill reaches the whole tree
    exec 3>&1 >"$WORK/$lane.log" 2>&1
    rc=0
    "$fn" "$lane" || rc=$?
    echo "$rc" >"$WORK/$lane.rc"
    exit "$rc"
  ) &
  LANE_PIDS+=("$!")
}

web_lane() {
  lane_step "$1" "web: npm ci"          apps/web npm ci --no-audit --no-fund &&
  lane_step "$1" "web: typecheck"       apps/web npm run typecheck &&
  lane_step "$1" "web: lint"            apps/web npm run lint &&
  lane_step "$1" "web: test (TZ=UTC)"   apps/web env TZ=UTC npm test &&
  lane_step "$1" "tenants: preview tests" . "$PY" scripts/tenants/test_preview.py &&
  lane_step "$1" "security: advisory gate tests" . node --test scripts/security/check-advisories.test.mjs
}

backend_lane() {
  lane_step "$1" "backend: fmt"         backend ${MX[@]+"${MX[@]}"} cargo fmt --all --check &&
  lane_step "$1" "backend: clippy"      backend ${MX[@]+"${MX[@]}"} cargo clippy --locked --workspace --all-targets -- -D warnings &&
  lane_step "$1" "backend: test"        backend ${MX[@]+"${MX[@]}"} cargo test --locked --workspace &&
  lane_step "$1" "typeshare: drift"     . scripts/typeshare/generate.sh --check
}

kill_lanes() {
  local pid
  for pid in ${LANE_PIDS[@]+"${LANE_PIDS[@]}"}; do kill -TERM -- "-$pid" 2>/dev/null || true; done
  sleep 1
  for pid in ${LANE_PIDS[@]+"${LANE_PIDS[@]}"}; do kill -KILL -- "-$pid" 2>/dev/null || true; done
}

cleanup() {
  trap - EXIT INT TERM
  kill_lanes
  if [ "$FAILED" -eq 0 ] && [ "$DONE" -eq 1 ]; then rm -rf "$WORK"; fi
}
DONE=0
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# ---- run -------------------------------------------------------------------------------------
start_lane web web_lane
start_lane backend backend_lane

TIMED_OUT=0
alive() { local pid; for pid in "${LANE_PIDS[@]}"; do kill -0 "$pid" 2>/dev/null && return 0; done; return 1; }
while alive; do
  if [ $(($(date +%s) - START)) -ge "$BUDGET" ]; then TIMED_OUT=1; kill_lanes; break; fi
  sleep 1
done
for pid in "${LANE_PIDS[@]}"; do wait "$pid" 2>/dev/null || true; done

# ---- report ----------------------------------------------------------------------------------
now="$(date +%s)"
echo
echo "== check.sh summary =="
for lane in web backend; do
  rc="$(cat "$WORK/$lane.rc" 2>/dev/null || echo killed)"
  running=""
  while IFS='|' read -r kind name a b; do
    case "$kind" in
      RUN) running="$name|$a" ;;
      END) running=""; printf '  %-34s %8s  %s\n' "$name" "$(fmt_secs "$a")" "$b" ;;
    esac
  done <"$WORK/$lane.state"
  if [ -n "$running" ]; then
    printf '  %-34s %8s  %s\n' "${running%%|*}" "$(fmt_secs $((now - ${running##*|})))" "TIMEOUT (budget $(fmt_secs "$BUDGET") spent)"
  fi
  if [ "$rc" != "0" ]; then FAILED=1; fi
done
total=$((now - START))
printf '  %-34s %8s  (budget %s)\n' "total wall" "$(fmt_secs "$total")" "$(fmt_secs "$BUDGET")"

if [ "$FAILED" -ne 0 ]; then
  for lane in web backend; do
    rc="$(cat "$WORK/$lane.rc" 2>/dev/null || echo killed)"
    if [ "$rc" != "0" ]; then
      {
        echo
        echo "---- last $TAIL_LINES lines of the $lane lane (exit ${rc/#killed/killed at the deadline}; full log $WORK/$lane.log) ----"
        tail -n "$TAIL_LINES" "$WORK/$lane.log"
      } >&2
    fi
  done
  [ "$TIMED_OUT" -eq 1 ] && echo "check.sh: budget of $(fmt_secs "$BUDGET") spent, lanes killed" >&2
  echo "check.sh: FAILED (logs kept in $WORK)" >&2
  exit 1
fi
DONE=1
echo "check.sh: OK"
