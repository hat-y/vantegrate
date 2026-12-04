-- Refresh tokens (T8a, ADR-0001 D10). The plaintext token is opaque, random and only ever sent
-- to the client; the table stores sha256(token) as lowercase hex. Every login starts a new
-- family; rotation (T8b) chains rows through `replaced_by` inside the family.

-- The composite FK below pins a token to a user OF THE SAME TENANT: (user_id, tenant_id) must
-- be a real (id, tenant_id) pair of `users`, so RLS on the token row can never be satisfied for
-- a user of another tenant.
ALTER TABLE users ADD CONSTRAINT users_id_tenant_key UNIQUE (id, tenant_id);

CREATE TABLE refresh_tokens (
    id          UUID PRIMARY KEY,
    tenant_id   UUID NOT NULL REFERENCES tenants (id),
    user_id     UUID NOT NULL,
    family_id   UUID NOT NULL,
    token_hash  TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    expires_at  TIMESTAMPTZ NOT NULL,
    revoked_at  TIMESTAMPTZ,
    replaced_by UUID REFERENCES refresh_tokens (id),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    FOREIGN KEY (user_id, tenant_id) REFERENCES users (id, tenant_id)
);

CREATE INDEX refresh_tokens_family_idx ON refresh_tokens (tenant_id, family_id);
CREATE INDEX refresh_tokens_user_idx ON refresh_tokens (tenant_id, user_id);

-- No DELETE: tokens are revoked (kept for reuse detection) and purged by admin tooling.
GRANT SELECT, INSERT, UPDATE ON refresh_tokens TO vantegrate_app;

-- Same permissive-base + restrictive-guard pair as `users` (0003): a RESTRICTIVE policy alone
-- denies every row.
ALTER TABLE refresh_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE refresh_tokens FORCE ROW LEVEL SECURITY;

CREATE POLICY allow_all ON refresh_tokens AS PERMISSIVE USING (true) WITH CHECK (true);

CREATE POLICY tenant_isolation ON refresh_tokens
    AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
