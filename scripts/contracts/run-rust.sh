#!/usr/bin/env bash
# Runs the Rust backend checks against a throwaway Postgres database:
#   migrate (owner role) -> create app-role login -> seed -> start the Rust server as the
#   NON-superuser app role -> rls_isolation + tenant_resolution + http_hardening + contract
#   foundations/auth tests + Rust-only auth tests -> SIGTERM graceful-shutdown check.
# Always stops the server (whole process group) and drops the database.
# Env overrides: PGUSER_NAME (owner/superuser, only for createdb/role setup), PGPASSWORD,
# PGHOST_NAME, PGPORT_NAME, CONTRACT_PORT, APP_ROLE_PASSWORD. Dev fixtures: <repo>/tenants.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PGUSER_NAME="${PGUSER_NAME:-facundogayoso}"
PGHOST_NAME="${PGHOST_NAME:-localhost}"
PGPORT_NAME="${PGPORT_NAME:-5432}"
PORT="${CONTRACT_PORT:-3918}"
HOST=127.0.0.1
APP_ROLE="vantegrate_app"
APP_ROLE_PASSWORD="${APP_ROLE_PASSWORD:-vantegrate_app_dev}"
DB_NAME="contract_rust_$(date +%s)_$$"
LOG_DIR="$(mktemp -d "${TMPDIR:-/tmp}/contract-rust.XXXXXX")"
SERVER_LOG="$LOG_DIR/server.log"
SERVER_PID=""

export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:$PATH"
export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-1.100.1}"
export MISE_AUTO_INSTALL=0

# Short, so the tenant-cache expiry tests stay fast; the server and the tests read the same value.
TENANT_CACHE_TTL_MS=1000

JWT_SECRET="contract-secret-that-is-at-least-32-chars-long"
CONTRACT_USERNAME="admin@example.test"
CONTRACT_PASSWORD="Contract-Pass-1!"

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  if [[ -n "$SERVER_PID" ]]; then
    # The server runs in its own process group (setpgrp below): signal the whole group.
    kill -- "-$SERVER_PID" 2>/dev/null || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$SERVER_PID" 2>/dev/null || break; sleep 0.5; done
    kill -9 -- "-$SERVER_PID" 2>/dev/null || true
  fi
  dropdb -h "$PGHOST_NAME" -p "$PGPORT_NAME" -U "$PGUSER_NAME" --if-exists --force "$DB_NAME" >/dev/null 2>&1 \
    && echo "[rust] dropped database $DB_NAME" || echo "[rust] WARNING: could not drop $DB_NAME" >&2
  if [[ $rc -ne 0 ]]; then echo "[rust] logs kept at $LOG_DIR" >&2; else rm -rf "$LOG_DIR"; fi
  exit $rc
}
trap cleanup EXIT INT TERM

OWNER_URL="postgres://$PGUSER_NAME${PGPASSWORD:+:$PGPASSWORD}@$PGHOST_NAME:$PGPORT_NAME/$DB_NAME"
APP_URL="postgres://$APP_ROLE:$APP_ROLE_PASSWORD@$PGHOST_NAME:$PGPORT_NAME/$DB_NAME"

echo "[rust] creating database $DB_NAME"
createdb -h "$PGHOST_NAME" -p "$PGPORT_NAME" -U "$PGUSER_NAME" "$DB_NAME"

echo "[rust] building"
cd "$REPO_ROOT/backend"
cargo build --quiet -p vantegrate-core-api
BIN="$REPO_ROOT/backend/target/debug/vantegrate-core-api"

echo "[rust] migrating (owner role)"
MIGRATION_DATABASE_URL="$OWNER_URL" "$BIN" migrate
# The migration creates $APP_ROLE as NOLOGIN NOSUPERUSER NOBYPASSRLS; setup gives it a login.
psql -q -h "$PGHOST_NAME" -p "$PGPORT_NAME" -U "$PGUSER_NAME" -d "$DB_NAME" \
  -c "ALTER ROLE $APP_ROLE LOGIN PASSWORD '$APP_ROLE_PASSWORD'"

echo "[rust] seeding"
# Dev/test tenants (acme, globex) are declared in tenants/<slug>/tenant.toml (S14).
MIGRATION_DATABASE_URL="$OWNER_URL" SEED_PASSWORD="$CONTRACT_PASSWORD" \
SEED_TENANTS_DIR="$REPO_ROOT/tenants" "$BIN" seed-dev

echo "[rust] starting server on $HOST:$PORT as $APP_ROLE"
DATABASE_URL="$APP_URL" BIND_ADDR="$HOST:$PORT" BASE_DOMAIN=localhost LOG_FILTER=info \
JWT_SECRET="$JWT_SECRET" DATABASE_POOL_MAX=4 \
TENANT_CACHE_TTL_MS="$TENANT_CACHE_TTL_MS" SHUTDOWN_DRAIN_SECS=5 \
  perl -e 'setpgrp(0, 0); exec @ARGV' "$BIN" serve >"$SERVER_LOG" 2>&1 &
SERVER_PID=$!
disown "$SERVER_PID" # no job-control "Terminated" noise at cleanup; we kill the group ourselves

ready=0
for _ in $(seq 1 60); do
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then echo "[rust] server exited early:" >&2; cat "$SERVER_LOG" >&2; exit 1; fi
  if curl -fsS "http://$HOST:$PORT/readyz" >/dev/null 2>&1; then ready=1; break; fi
  sleep 0.5
done
[[ $ready -eq 1 ]] || { echo "[rust] server not ready in 30s" >&2; cat "$SERVER_LOG" >&2; exit 1; }

echo "[rust] rls_isolation (as $APP_ROLE)"
RLS_DATABASE_URL="$APP_URL" \
  perl -e 'alarm 300; exec @ARGV' cargo test -p vantegrate-integration-tests --test rls_isolation -- --ignored

echo "[rust] tenant_resolution (host parsing, absolute-form, tenant cache TTL)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$OWNER_URL" \
TENANCY_CACHE_TTL_MS="$TENANT_CACHE_TTL_MS" \
  perl -e 'alarm 300; exec @ARGV' cargo test -p vantegrate-integration-tests --test tenant_resolution -- --ignored

echo "[rust] http_hardening (malformed HTTP, 413 incl. streamed login body, 431)"
TENANCY_BASE_URL="http://$HOST:$PORT" \
  perl -e 'alarm 300; exec @ARGV' cargo test -p vantegrate-integration-tests --test http_hardening -- --ignored

# Shared contract tests that exist on Rust so far: foundations (health) and the T8a auth slice
# (login, me, logout). refresh/logout-all/register are T8b: filtered out here, never faked. The
# adapter sends `Host: $CONTRACT_TENANT_HOST` because the server is reached by IP (D5).
echo "[rust] contract foundations + auth login/me/logout (target=rust)"
CONTRACT_TARGET=rust CONTRACT_BASE_URL="http://$HOST:$PORT" CONTRACT_TENANT_HOST=acme.localhost \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test -p vantegrate-integration-tests --test api_contracts -- --ignored \
  foundations:: auth::login auth::me_ auth::logout_

echo "[rust] auth_rust (tenant isolation of logins/tokens, JWT claims, refresh-token storage)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$OWNER_URL" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" JWT_SECRET="$JWT_SECRET" \
  perl -e 'alarm 300; exec @ARGV' cargo test -p vantegrate-integration-tests --test auth_rust -- --ignored

# Last: SIGTERM must stop the server gracefully (the log line proves the drain path ran).
echo "[rust] graceful shutdown on SIGTERM"
kill -TERM "$SERVER_PID"
for _ in $(seq 1 20); do kill -0 "$SERVER_PID" 2>/dev/null || break; sleep 0.5; done
if kill -0 "$SERVER_PID" 2>/dev/null; then echo "[rust] server ignored SIGTERM" >&2; exit 1; fi
grep -q "graceful shutdown complete" "$SERVER_LOG" \
  || { echo "[rust] no 'graceful shutdown complete' in server log" >&2; cat "$SERVER_LOG" >&2; exit 1; }
echo "[rust] server drained and exited on SIGTERM"
