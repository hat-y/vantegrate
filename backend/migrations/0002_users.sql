-- Users belong to exactly one tenant (S11) and log in with email + password (S12).
CREATE TABLE users (
    id            UUID PRIMARY KEY,
    tenant_id     UUID NOT NULL REFERENCES tenants (id),
    -- Canonical form only (ADR-0001 D6/D18): trimmed, printable ASCII, lowercase. Rust writes it
    -- via `canonical_email`; the CHECKs make it impossible for the database to disagree.
    email         TEXT NOT NULL CHECK (email ~ '^[ -~]+$' AND email = lower(email) AND email = btrim(email)),
    password_hash TEXT NOT NULL,           -- argon2id PHC string
    display_name  TEXT NOT NULL,
    is_active     BOOLEAN NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Email is unique per tenant; because it is stored canonical, plain equality is case-insensitive.
-- The same email may exist in two tenants.
CREATE UNIQUE INDEX users_tenant_email_key ON users (tenant_id, email);

GRANT SELECT, INSERT, UPDATE, DELETE ON users TO vantegrate_app;
