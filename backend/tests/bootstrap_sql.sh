#!/usr/bin/env bash
# bootstrap.sql must FAIL (non-zero exit) when a required psql variable is missing, and succeed
# when both are given. Runs on a scratch database of the compose Postgres (dropped at the end).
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
exit $fail
