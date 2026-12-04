-- Vantegrate database bootstrap (S19): the single source of truth for roles and database-level
-- hardening. Run ONCE per environment by a SUPERUSER, connected to the application database
-- (container initdb locally, a psql step in CI, ops/Terraform in production). Idempotent: running
-- it again re-applies attributes, passwords and grants. Passwords are never in this file: pass
-- them as psql variables.
--
--   psql -w -X -v ON_ERROR_STOP=1 -d vantegrate \
--        -v migrator_password="$VANTEGRATE_MIGRATOR_PASSWORD" \
--        -v app_password="$VANTEGRATE_APP_PASSWORD" -f backend/db/bootstrap.sql
--
-- vantegrate_migrator: owns the database and schema public; runs migrations/seed (DDL); used only
--   by CI/CD and tooling. No SUPERUSER / CREATEROLE / CREATEDB / BYPASSRLS.
-- vantegrate_app: the backend's runtime login. NOINHERIT, NOBYPASSRLS, DML only through the
--   per-table GRANTs of the migrations.
-- Besides the application database, the role can connect to nothing: CONNECT on the built-in
--   `postgres` and `template1` databases is revoked from PUBLIC (see the end of this file).
-- A missing variable must FAIL (non-zero exit), never end quietly with 0: ON_ERROR_STOP makes the
-- raised error abort psql with exit status 3, whatever flags the caller passed.
\set ON_ERROR_STOP on
\if :{?migrator_password}
\else
  \echo 'bootstrap.sql: psql variable migrator_password is required'
  DO $$ BEGIN RAISE EXCEPTION 'bootstrap.sql: psql variable migrator_password is required'; END $$;
\endif
\if :{?app_password}
\else
  \echo 'bootstrap.sql: psql variable app_password is required'
  DO $$ BEGIN RAISE EXCEPTION 'bootstrap.sql: psql variable app_password is required'; END $$;
\endif

SELECT 'CREATE ROLE vantegrate_migrator LOGIN'
 WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'vantegrate_migrator') \gexec
SELECT 'CREATE ROLE vantegrate_app LOGIN'
 WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'vantegrate_app') \gexec

SELECT format('ALTER ROLE vantegrate_migrator WITH LOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB NOBYPASSRLS PASSWORD %L',
              :'migrator_password') \gexec
SELECT format('ALTER ROLE vantegrate_app WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD %L',
              :'app_password') \gexec

\ir harden_database.sql

-- vantegrate_app (and the migrator) must connect ONLY to the application database. A new database
-- grants CONNECT to PUBLIC by default; the two built-in databases every cluster has (`postgres`,
-- `template1`) would therefore be open to the app role: close them. Superusers are unaffected
-- (they bypass privilege checks), and so is every flow that connects to the application database.
-- Other databases on a shared cluster are not touched here: harden_database.sql closes each
-- database this project creates; anything else is the operator's call.
SELECT format('REVOKE CONNECT ON DATABASE %I FROM PUBLIC', datname)
  FROM pg_database
 WHERE datname IN ('postgres', 'template1') AND datname <> current_database() \gexec
