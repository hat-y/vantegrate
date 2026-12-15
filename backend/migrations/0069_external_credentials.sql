-- External credentials (S12 of vantios-knowledge): the secrets a client brings for services the
-- platform calls on its behalf, per tenant, like Salesforce's Named/External Credentials. OpenRouter
-- is the first provider: with one stored, every AI call of that tenant uses it instead of the
-- platform's key.
--
-- 1. `external_credentials`: one row per tenant and provider (so one active credential per provider)
--    holding the secret ENCRYPTED with the same cipher and master key as the channel credentials of
--    0027 (AES-256-GCM done in Rust, vantegrate-core-store::secrets, `CHANNEL_SECRETS_KEY`;
--    associated data `tenant_id|provider|api_key`). The database never sees the plaintext and nothing
--    here can decrypt it. `last4` is the only part ever shown; `validated_at` is when the provider
--    accepted the secret (a secret is never stored without that). RLS + FORCE with the usual pair of
--    policies; the app role reads, inserts, replaces the sealed value and its metadata, and deletes
--    (removing a credential is a real delete: no ciphertext lingers).
-- 2. Grant `tool.external-credentials:execute` is a NORMAL grant (same rule as 0053/0055): every
--    permission set holding `setup:manage` (512 = manage bit) receives it, and Permission sets assign
--    or remove it like any other. Only INSERTs missing grants (ON CONFLICT DO NOTHING); nothing is
--    ever deleted or narrowed. Fresh tenants get theirs from the seed. 1024 is the execute bit of a
--    tool.

CREATE TABLE external_credentials (
    tenant_id    UUID NOT NULL REFERENCES tenants (id),
    provider     TEXT NOT NULL CHECK (provider IN ('openrouter')),
    label        TEXT NOT NULL CHECK (char_length(btrim(label)) BETWEEN 1 AND 80),
    ciphertext   BYTEA NOT NULL CHECK (length(ciphertext) BETWEEN 17 AND 4112),
    nonce        BYTEA NOT NULL CHECK (length(nonce) = 12),
    key_id       TEXT NOT NULL CHECK (key_id ~ '^[A-Za-z0-9._-]{1,32}$'),
    last4        TEXT NOT NULL CHECK (length(last4) BETWEEN 1 AND 4),
    validated_at TIMESTAMPTZ NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    created_by   UUID NOT NULL,
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_by   UUID NOT NULL,
    PRIMARY KEY (tenant_id, provider),
    FOREIGN KEY (created_by, tenant_id) REFERENCES users (id, tenant_id),
    FOREIGN KEY (updated_by, tenant_id) REFERENCES users (id, tenant_id)
);

ALTER TABLE external_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE external_credentials FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON external_credentials AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON external_credentials AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, DELETE ON external_credentials TO vantegrate_app;
-- Identity (tenant, provider) and who created it never change.
GRANT UPDATE (label, ciphertext, nonce, key_id, last4, validated_at, updated_at, updated_by)
    ON external_credentials TO vantegrate_app;

-- @backfill
-- The grant tables FORCE row-level security and a migration has no tenant context: walk the
-- tenants and set `app.tenant_id` for each one, exactly as 0053 and 0055 do.
DO $$
DECLARE t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        INSERT INTO permission_set_grants
            (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), s.tenant_id, s.id, 'tool', 'external-credentials', 1024
        FROM permission_sets s
        WHERE s.tenant_id = t
          AND EXISTS (
              SELECT 1 FROM permission_set_grants g
              WHERE g.permission_set_id = s.id AND g.tenant_id = s.tenant_id
                AND g.resource_type = 'setup' AND g.resource_key = 'setup'
                AND (g.actions_mask & 512) = 512)
        ON CONFLICT DO NOTHING;
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
