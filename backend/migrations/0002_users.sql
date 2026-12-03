-- Users belong to exactly one tenant (S11) and log in with email + password (S12).
CREATE TABLE users (
    id            UUID PRIMARY KEY,
    tenant_id     UUID NOT NULL REFERENCES tenants (id),
    email         TEXT NOT NULL,
    password_hash TEXT NOT NULL,           -- argon2id PHC string
    display_name  TEXT NOT NULL,
    is_active     BOOLEAN NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Email is unique per tenant, case-insensitively; the same email may exist in two tenants.
CREATE UNIQUE INDEX users_tenant_email_key ON users (tenant_id, lower(email));

GRANT SELECT, INSERT, UPDATE, DELETE ON users TO vantegrate_app;
