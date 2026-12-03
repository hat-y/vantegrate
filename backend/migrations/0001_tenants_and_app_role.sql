-- Tenants: the one table that is NOT tenant-scoped (no tenant_id, no RLS). It is how a request
-- subdomain is resolved to a tenant before any tenant-scoped query runs.
CREATE TABLE tenants (
    id         UUID PRIMARY KEY,
    slug       TEXT NOT NULL UNIQUE
               CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
    name       TEXT NOT NULL,
    is_active  BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Application role: the API connects as this role, never as the owner/superuser. It must be
-- NOSUPERUSER and NOBYPASSRLS, otherwise row-level security is silently skipped.
-- Roles are cluster-wide; the role is created NOLOGIN here and made LOGIN with a password by
-- setup (see backend/tests/README.md), so no credential lives in a migration.
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'vantegrate_app') THEN
        CREATE ROLE vantegrate_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
    END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO vantegrate_app;
-- Read-only: tenants are provisioned by admin tooling (seed/migrations), not by the API.
GRANT SELECT ON tenants TO vantegrate_app;
