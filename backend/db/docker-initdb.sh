#!/bin/sh
# Runs once on first start of the compose Postgres (/docker-entrypoint-initdb.d): applies
# bootstrap.sql to the application database with the dev passwords from the environment.
set -eu
psql -w -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
  -v migrator_password="$VANTEGRATE_MIGRATOR_PASSWORD" \
  -v app_password="$VANTEGRATE_APP_PASSWORD" \
  -f /vantegrate-db/bootstrap.sql
