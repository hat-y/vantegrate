#!/usr/bin/env bash
# Runs the black-box contract suite against the TS baseline (braviktools-back).
# Creates a throwaway Postgres DB, migrates + seeds it, starts the TS server,
# runs the ignored contract tests, then always stops the server and drops the DB.
# Never writes inside the TS repo (read + run only).
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TS_REPO="${TS_REPO:-$HOME/projects/braviktools-back}"
# shellcheck source=lib-db.sh
source "$REPO_ROOT/scripts/contracts/lib-db.sh" # compose Postgres; the superuser is fine for TS
PORT="${CONTRACT_PORT:-3917}"
DB_NAME="contract_ts_$(date +%s)_$$"
LOG_DIR="$(mktemp -d "${TMPDIR:-/tmp}/contract-ts.XXXXXX")"
SERVER_LOG="$LOG_DIR/server.log"
SERVER_PID=""

export PATH="$HOME/.cargo/bin:$PATH"
export RUSTUP_TOOLCHAIN=1.100.1
export MISE_AUTO_INSTALL=0

CONTRACT_USERNAME="contract-admin"
CONTRACT_PASSWORD="Contract-Pass-1!"

cleanup() {
  local rc=$?
  if [[ -n "$SERVER_PID" ]] && kill -0 "$SERVER_PID" 2>/dev/null; then
    kill -- "-$SERVER_PID" 2>/dev/null || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 -- "-$SERVER_PID" 2>/dev/null || break; sleep 0.5; done
    kill -9 -- "-$SERVER_PID" 2>/dev/null || true
  fi
  drop_database "$DB_NAME" \
    && echo "[contracts] dropped database $DB_NAME" || echo "[contracts] WARNING: could not drop $DB_NAME" >&2
  if [[ $rc -ne 0 ]]; then echo "[contracts] server log kept at $SERVER_LOG" >&2; fi
  exit $rc
}
trap cleanup EXIT INT TERM ALRM

[[ -d "$TS_REPO/node_modules" ]] || { echo "[contracts] $TS_REPO/node_modules missing (run npm ci there)" >&2; exit 1; }

echo "[contracts] creating database $DB_NAME"
ensure_postgres
psql_super -d postgres -c "CREATE DATABASE \"$DB_NAME\""

# Test-safe env, mirrors tests/setup/global-setup.ts.
export NODE_ENV=test
export HOST=127.0.0.1
export PORT
export SERVICE_NAME=app-contract
export LOG_LEVEL=fatal
export DATABASE_URL="postgres://$PGUSER_NAME:$PGPASSWORD@$PGHOST_NAME:$PGPORT_NAME/$DB_NAME"
export DATABASE_POOL_MAX=4
export JWT_SECRET="contract-secret-that-is-at-least-32-chars-long"
export JWT_ACCESS_TTL=15m
export JWT_REFRESH_TTL=30d
export N8N_WEBHOOK_URL="https://n8n.example.com/webhook/abc"
export N8N_PROVIDER_TOKEN="chatprov-test-only-mock-token-XXXXXXXX"

cd "$TS_REPO"
echo "[contracts] migrating"
npm run --silent db:migrate >"$LOG_DIR/migrate.log" 2>&1 || { cat "$LOG_DIR/migrate.log" >&2; exit 1; }

echo "[contracts] seeding (user $CONTRACT_USERNAME)"
# seed.ts refuses nothing outside production; NODE_ENV=test keeps it non-production.
SEED_ADMIN_USERNAME="$CONTRACT_USERNAME" SEED_ADMIN_PASSWORD="$CONTRACT_PASSWORD" \
  npm run --silent db:seed >"$LOG_DIR/seed.log" 2>&1 || { cat "$LOG_DIR/seed.log" >&2; exit 1; }

echo "[contracts] starting TS server on $HOST:$PORT"
# NODE_ENV=test makes server.ts skip auto-migrate (already migrated above).
# Own process group (T17, like run-rust.sh): tsx spawns a node child that must die with it.
perl -e 'setpgrp(0, 0); exec @ARGV' ./node_modules/.bin/tsx src/server.ts >"$SERVER_LOG" 2>&1 &
SERVER_PID=$!

ready=0
for _ in $(seq 1 60); do
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then echo "[contracts] server exited early:" >&2; cat "$SERVER_LOG" >&2; exit 1; fi
  if curl -fsS "http://$HOST:$PORT/api/readyz" >/dev/null 2>&1; then ready=1; break; fi
  sleep 0.5
done
[[ $ready -eq 1 ]] || { echo "[contracts] server not ready in 30s" >&2; cat "$SERVER_LOG" >&2; exit 1; }

cd "$REPO_ROOT/backend"
echo "[contracts] running contract tests (target=ts)"
CONTRACT_TARGET=ts CONTRACT_BASE_URL="http://$HOST:$PORT" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 600; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test api_contracts -- --ignored
