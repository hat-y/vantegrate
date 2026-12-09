-- T69 (S2, S39, ADR-0001 D53): per-tenant channel integrations. `channel_lines` maps a provider
-- line (for Meta Cloud API the WhatsApp `phone_number_id`) to the tenant that owns it;
-- `channel_credentials` keeps the provider secrets of a tenant ENCRYPTED (AES-256-GCM, done in
-- Rust: vantegrate-core-store::secrets). The database never sees a plaintext secret and no
-- column or policy here can decrypt one.

-- A line is disabled (`is_active = false`), never deleted: webhooks that still arrive for it then
-- resolve to nothing and the history keeps pointing at a real row.
CREATE TABLE channel_lines (
    id               UUID PRIMARY KEY,
    tenant_id        UUID NOT NULL REFERENCES tenants (id),
    channel          TEXT NOT NULL CHECK (channel IN ('Whatsapp', 'Instagram', 'TikTok', 'Web')),
    provider         TEXT NOT NULL CHECK (provider IN ('meta_cloud')),
    external_line_id TEXT NOT NULL CHECK (length(external_line_id) BETWEEN 1 AND 100),
    display_name     TEXT NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 120),
    is_active        BOOLEAN NOT NULL DEFAULT true,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (tenant_id, channel, external_line_id),
    -- An incoming webhook names only the provider line, so it must resolve exactly one tenant:
    -- two tenants can never claim the same phone_number_id.
    CONSTRAINT channel_lines_provider_line_key UNIQUE (provider, external_line_id)
);
CREATE INDEX channel_lines_tenant_idx ON channel_lines (tenant_id, created_at, id);

-- One row per (tenant, provider, kind). `fingerprint` is the last 4 characters of the secret:
-- the only part of it that is ever shown (so the list works without the master key).
-- `nonce` is random per write; `key_id` names the master key that sealed the row (rotation).
-- The associated data of the encryption is `tenant_id|provider|kind`, so a ciphertext copied to
-- another tenant or kind fails to decrypt.
CREATE TABLE channel_credentials (
    tenant_id   UUID NOT NULL REFERENCES tenants (id),
    provider    TEXT NOT NULL CHECK (provider IN ('meta_cloud')),
    kind        TEXT NOT NULL CHECK (kind IN ('access_token', 'app_secret', 'verify_token')),
    ciphertext  BYTEA NOT NULL CHECK (length(ciphertext) BETWEEN 17 AND 4112),
    nonce       BYTEA NOT NULL CHECK (length(nonce) = 12),
    key_id      TEXT NOT NULL CHECK (key_id ~ '^[A-Za-z0-9._-]{1,32}$'),
    fingerprint TEXT NOT NULL CHECK (length(fingerprint) BETWEEN 1 AND 4),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id, provider, kind)
);

ALTER TABLE channel_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON channel_lines AS PERMISSIVE USING (true) WITH CHECK (true);
-- The migrator (owner, FORCE applies to it) is also let through: `resolve_channel_line` below runs
-- as its owner and must find a line before any tenant context exists. `current_user` is the
-- function owner inside a SECURITY DEFINER function; the app role can never be that role.
CREATE POLICY tenant_isolation ON channel_lines AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
           OR current_user = 'vantegrate_migrator')
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
                OR current_user = 'vantegrate_migrator');

ALTER TABLE channel_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_credentials FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON channel_credentials AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON channel_credentials AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Minimum grants (S19). Lines: identity columns are immutable (a different phone number is a new
-- line); no DELETE. Credentials: the sealed value and its metadata can be replaced, never the key.
GRANT SELECT, INSERT ON channel_lines TO vantegrate_app;
GRANT UPDATE (display_name, is_active, updated_at) ON channel_lines TO vantegrate_app;
GRANT SELECT, INSERT ON channel_credentials TO vantegrate_app;
GRANT UPDATE (ciphertext, nonce, key_id, fingerprint, updated_at) ON channel_credentials TO vantegrate_app;

-- Webhook entry point (T63): Meta's POST names only `phone_number_id`, so the tenant is not known
-- yet and no tenant transaction can be opened. This is the ONE sanctioned way to cross tenants:
-- it returns the owner of an ACTIVE line and nothing else (no display name, no credentials, no
-- other lines), takes exact values (no pattern) and does not touch other tables. SECURITY DEFINER
-- runs it as its owner (the migrator, see the policy above); `search_path` is pinned so no object
-- can shadow what it reads, and PUBLIC cannot execute it.
CREATE FUNCTION resolve_channel_line(p_provider TEXT, p_external_line_id TEXT)
RETURNS TABLE (tenant_id UUID, line_id UUID)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
    SELECT l.tenant_id, l.id
    FROM public.channel_lines AS l
    WHERE l.provider = p_provider
      AND l.external_line_id = p_external_line_id
      AND l.is_active
$$;
REVOKE ALL ON FUNCTION resolve_channel_line(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_channel_line(TEXT, TEXT) TO vantegrate_app;
