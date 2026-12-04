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

-- Read-only for the app: tenants are provisioned by admin tooling (seed/migrations), not by the
-- API. Roles and database-level hardening live in backend/db/bootstrap.sql (S19), never here;
-- migrations run as vantegrate_migrator and only create objects and grant to the existing role.
GRANT SELECT ON tenants TO vantegrate_app;
