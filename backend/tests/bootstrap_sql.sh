#!/usr/bin/env bash
# bootstrap.sql must FAIL (non-zero exit) when a required psql variable is missing, and succeed
# when both are given; afterwards the app role can connect to the application database only, not
# to the built-in `postgres` / `template1` databases (S19), and the migrator still can connect to
# its own database; a second run changes nothing (idempotent). Runs on a scratch database of the compose Postgres (dropped at the end).
# Usage: backend/tests/bootstrap_sql.sh   (PG* overrides as in scripts/contracts/lib-db.sh)
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$REPO_ROOT/scripts/contracts/lib-db.sh"
ensure_postgres
DB="bootstrap_sql_$$"
trap 'drop_database "$DB"' EXIT
psql_super -d postgres -c "CREATE DATABASE \"$DB\" OWNER $MIGRATOR_ROLE"
run() { psql_super -d "$DB" "$@" -f "$REPO_ROOT/backend/db/bootstrap.sql" >/dev/null 2>&1; }
fail=0
expect_fail() { if run "$@"; then echo "FAIL: exit 0 with: $*"; fail=1; else echo "ok: non-zero with: $*"; fi; }
expect_fail -v app_password=x
expect_fail -v migrator_password=x
expect_fail
if run -v migrator_password="$MIGRATOR_PASSWORD" -v app_password="$APP_ROLE_PASSWORD"; then
  echo "ok: both variables -> exit 0"
else echo "FAIL: both variables given but non-zero"; fail=1; fi

# --- who can connect where (S19) ----------------------------------------------------------------
connects() { # connects ROLE PASSWORD DATABASE
  PGPASSWORD="$2" perl -e 'alarm 60; exec @ARGV' psql -w -X -q -At \
    -h "$PGHOST_NAME" -p "$PGPORT_NAME" -U "$1" -d "$3" -c 'select 1' >/dev/null 2>&1
}
expect_connect() {
  if connects "$@"; then echo "ok: $1 connects to $3"; else echo "FAIL: $1 cannot connect to $3"; fail=1; fi
}
expect_no_connect() {
  if connects "$@"; then echo "FAIL: $1 can connect to $3"; fail=1; else echo "ok: $1 cannot connect to $3"; fi
}
expect_connect "$APP_ROLE" "$APP_ROLE_PASSWORD" "$DB"
expect_connect "$MIGRATOR_ROLE" "$MIGRATOR_PASSWORD" "$DB"
expect_no_connect "$APP_ROLE" "$APP_ROLE_PASSWORD" postgres
expect_no_connect "$APP_ROLE" "$APP_ROLE_PASSWORD" template1
# The superuser flows (creating/dropping databases from `postgres`) are unaffected.
if psql_super -d postgres -Atc 'select 1' >/dev/null 2>&1; then echo "ok: superuser connects to postgres"
else echo "FAIL: superuser cannot connect to postgres"; fail=1; fi
# Idempotent: running it again keeps the same state.
if run -v migrator_password="$MIGRATOR_PASSWORD" -v app_password="$APP_ROLE_PASSWORD"; then
  echo "ok: second run -> exit 0"
else echo "FAIL: second run non-zero"; fail=1; fi
expect_connect "$APP_ROLE" "$APP_ROLE_PASSWORD" "$DB"
expect_no_connect "$APP_ROLE" "$APP_ROLE_PASSWORD" postgres
exit $fail
