-- user-onboarding S4: single-use links to create (invitation) or replace (recovery) a password.
-- Only sha256(token) is stored (lowercase hex, like refresh_tokens); the 32-byte token itself
-- travels only in the email. A new token of the same purpose for a user ends the previous unused
-- ones (the store sets their used_at, so they answer LINK_INVALID). Using a token sets `used_at` in the same
-- transaction that stores the password. Tenant isolation is forced RLS, same policy pair as every
-- tenant table; the composite FK pins a token to a user of its own tenant.
CREATE TABLE password_tokens (
    id         UUID PRIMARY KEY,
    tenant_id  UUID NOT NULL REFERENCES tenants (id),
    user_id    UUID NOT NULL,
    purpose    TEXT NOT NULL CHECK (purpose IN ('invite', 'reset')),
    token_hash TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    expires_at TIMESTAMPTZ NOT NULL,
    used_at    TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- The admin who asked for the link; NULL for a public "forgot" request (or a removed admin).
    created_by UUID,
    FOREIGN KEY (user_id, tenant_id) REFERENCES users (id, tenant_id),
    FOREIGN KEY (created_by, tenant_id) REFERENCES users (id, tenant_id) ON DELETE SET NULL (created_by)
);

CREATE INDEX password_tokens_user_idx ON password_tokens (tenant_id, user_id, purpose)
    WHERE used_at IS NULL;

-- No DELETE: used and expired rows stay as the record of what was asked; purge is admin tooling.
GRANT SELECT, INSERT, UPDATE ON password_tokens TO vantegrate_app;

ALTER TABLE password_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE password_tokens FORCE ROW LEVEL SECURITY;

CREATE POLICY allow_all ON password_tokens AS PERMISSIVE USING (true) WITH CHECK (true);

CREATE POLICY tenant_isolation ON password_tokens
    AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
