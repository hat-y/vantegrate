#!/usr/bin/env bash
# Shared by the contract runners: the compose Postgres (docker-compose.yml, host port 5433; the
# brew Postgres on 5432 is NOT used). Source it; it sets PG* defaults and defines:
#   ensure_postgres            start the compose service if needed and wait until healthy
#   psql_super [psql args...]  psql as the dev superuser (-w -X)
#   drop_database NAME         drop a throwaway database (superuser)
# Env overrides: PGHOST_NAME, PGPORT_NAME, PGUSER_NAME (superuser), PGPASSWORD,
# VANTEGRATE_MIGRATOR_PASSWORD, VANTEGRATE_APP_PASSWORD.

# Hard timeout for docker calls: SIGALRM (perl alarm + exec) does not stop the
# Go docker client, which hung the suite for hours; fork, then SIGKILL on expiry.
kill_after() {
  perl -e 'my $t = shift; my $pid = fork; if (!$pid) { exec @ARGV or die "exec: $!" }
    local $SIG{ALRM} = sub { kill "KILL", $pid; waitpid $pid, 0; exit 124 };
    alarm $t; waitpid $pid, 0; exit($? & 127 ? 128 + ($? & 127) : $? >> 8)' "$@"
}


# The compose services (Postgres on 5433, MinIO on 9000) are one shared stack owned by project
# `vantegrate` (the main checkout). A git worktree would otherwise derive its own compose project
# from its directory name, find no running `minio` and fail `minio-init` (`lookup minio: no such
# host`). Override with COMPOSE_PROJECT_NAME to use another stack. CI does not use compose.
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-vantegrate}"

export PATH="$HOME/.orbstack/bin:/opt/homebrew/bin:$PATH"
PGHOST_NAME="${PGHOST_NAME:-127.0.0.1}"
PGPORT_NAME="${PGPORT_NAME:-5433}"
PGUSER_NAME="${PGUSER_NAME:-postgres}"
export PGPASSWORD="${PGPASSWORD:-postgres_dev}"
MIGRATOR_ROLE="vantegrate_migrator"
APP_ROLE="vantegrate_app"
MIGRATOR_PASSWORD="${VANTEGRATE_MIGRATOR_PASSWORD:-vantegrate_migrator_dev}"
APP_ROLE_PASSWORD="${VANTEGRATE_APP_PASSWORD:-vantegrate_app_dev}"

psql_super() {
  perl -e 'alarm 120; exec @ARGV' psql -w -X -q -v ON_ERROR_STOP=1 \
    -h "$PGHOST_NAME" -p "$PGPORT_NAME" -U "$PGUSER_NAME" "$@"
}

ensure_postgres() {
  if ! psql_super -d postgres -Atc 'select 1' >/dev/null 2>&1; then
    echo "[db] starting the compose Postgres (docker compose up -d --wait)"
    (cd "$REPO_ROOT" && kill_after 240 docker compose up -d --wait >/dev/null) \
      || { echo "[db] could not start the compose Postgres (is OrbStack running?)" >&2; return 1; }
  fi
  local ok=0
  for _ in $(seq 1 30); do
    if psql_super -d postgres -Atc 'select 1' >/dev/null 2>&1; then ok=1; break; fi
    sleep 1
  done
  [[ $ok -eq 1 ]] || { echo "[db] Postgres not reachable on $PGHOST_NAME:$PGPORT_NAME" >&2; return 1; }
  # pgvector (VantiOS knowledge search, migration 0063): the server must ship the extension, i.e.
  # the pgvector/pgvector:pg17 image. A compose container still running plain postgres:17 is
  # recreated on the new image (same volume: an image swap is a restart, the data stays).
  if [[ -z "$(psql_super -d postgres -Atc "select 1 from pg_available_extensions where name = 'vector'")" ]]; then
    if [[ "$PGHOST_NAME" == "127.0.0.1" && "$PGPORT_NAME" == "5433" ]]; then
      echo "[db] the compose Postgres has no pgvector: recreating it on pgvector/pgvector:pg17 (docker compose up -d --wait postgres)"
      (cd "$REPO_ROOT" && kill_after 240 docker compose up -d --wait postgres >/dev/null) \
        || { echo "[db] could not recreate the compose Postgres on the pgvector image" >&2; return 1; }
    else
      echo "[db] the Postgres on $PGHOST_NAME:$PGPORT_NAME has no pgvector extension: use the pgvector/pgvector:pg17 image" >&2
      return 1
    fi
  fi
}

# Creates a throwaway database owned by the migrator with the same hardening as bootstrap.sql
# (backend/db/harden_database.sql, which also creates the pgvector extension; the roles come from
# bootstrap.sql, run once by initdb/CI/ops).
create_hardened_database() {
  local name="$1"
  psql_super -d postgres -c "CREATE DATABASE \"$name\" OWNER $MIGRATOR_ROLE" \
    || { echo "[db] cannot create $name; did bootstrap.sql run (docker compose down -v && up -d)?" >&2; return 1; }
  psql_super -d "$name" -f "$REPO_ROOT/backend/db/harden_database.sql"
}

drop_database() {
  psql_super -d postgres -c "DROP DATABASE IF EXISTS \"$1\" WITH (FORCE)" >/dev/null 2>&1
}
