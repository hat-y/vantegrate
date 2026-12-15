-- Per-database hardening (S19). Run by a SUPERUSER, connected to the database to harden, AFTER
-- the cluster roles exist (bootstrap.sql creates them; test runners include this file for each
-- throwaway database instead of duplicating the statements). Idempotent. No passwords here.
--
-- * vantegrate_migrator owns the database and schema `public` (DDL happens only through it).
-- * Nobody gets CREATE on schema public, nobody gets TEMP on the database (a temp table named
--   `users` would shadow the RLS-protected one: pg_temp is searched first).
-- * vantegrate_app may only CONNECT and USE the schema; table privileges are explicit GRANTs in
--   the migrations (no ALTER DEFAULT PRIVILEGES).
-- * The app search_path is pinned in this database. Roles are cluster-wide, hence IN DATABASE.
-- * The `vector` extension (pgvector) exists in schema public (see the end of this file).
SELECT format('ALTER DATABASE %I OWNER TO vantegrate_migrator', current_database()) \gexec
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database()) \gexec
SELECT format('REVOKE ALL ON DATABASE %I FROM vantegrate_app', current_database()) \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO vantegrate_app', current_database()) \gexec
SELECT format('GRANT ALL ON DATABASE %I TO vantegrate_migrator', current_database()) \gexec

ALTER SCHEMA public OWNER TO vantegrate_migrator;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM vantegrate_app;
GRANT USAGE ON SCHEMA public TO vantegrate_app;
GRANT ALL ON SCHEMA public TO vantegrate_migrator;

SELECT format('ALTER ROLE vantegrate_app IN DATABASE %I SET search_path = public', current_database()) \gexec

-- pgvector (VantiOS knowledge search, migration 0063). `vector` is not a trusted extension, so a
-- superuser creates it here and the migration only checks that it exists (the migrator is not a
-- superuser). The image must ship it: pgvector/pgvector:pg17 (docker-compose.yml, CI, prod).
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;
