-- Meta channel credentials move to `external_credentials` (odd/tasks/arconte-fls-followups.md, T6,
-- S7; AGENTS.md rule 8): the app secret, the access token and the verify token of the Meta Cloud API
-- are external-service secrets, so they live only in Setup > Integraciones > Credenciales externas,
-- sealed, write-only and governed by `tool.external-credentials:execute`. Until now they sat in
-- `channel_credentials` (0027), written with `setup:manage` alone.
--
-- 1. Each kind becomes one `external_credentials` row of the tenant, identified by a fixed key:
--    `meta_cloud_access_token`, `meta_cloud_app_secret`, `meta_cloud_verify_token` (bearer, no base
--    URL). The channel integration reads them by that key.
-- 2. The database cannot re-encrypt (the master key is the server's) and the associated data of a
--    sealed value names its tenant, provider and kind (`tenant|meta_cloud|app_secret`), which differs
--    from the one of an external credential (`tenant|<key>|api_key`). So the sealed bytes are copied
--    VERBATIM, never decrypted, and the context they were sealed under is kept in two new nullable
--    columns, `seal_provider` and `seal_kind`. The server opens such a row with them and the next
--    write of the credential seals it with the usual context and clears both. Nothing else sets them.
-- 3. Reversible path: `channel_credentials` keeps its rows (still sealed, not read nor written by the
--    server any more). The application role loses INSERT and UPDATE on it so a stale code path cannot
--    write secrets outside `external_credentials`; rolling the code back finds the old values intact.
--    The table is dropped in a later migration, once the move is verified in production.
--
-- The move is idempotent and never overwrites: if the tenant already has another value under one of
-- these keys in `external_credentials`, the migration aborts instead of choosing one.

ALTER TABLE external_credentials
    ADD COLUMN seal_provider TEXT,
    ADD COLUMN seal_kind     TEXT,
    ADD CONSTRAINT external_credentials_seal_context_check CHECK (
        (seal_provider IS NULL AND seal_kind IS NULL)
        OR (seal_provider IS NOT NULL AND seal_kind IS NOT NULL
            AND seal_provider ~ '^[a-z0-9][a-z0-9_-]{0,47}$'
            AND seal_kind ~ '^[a-z0-9][a-z0-9_-]{0,47}$'));

GRANT UPDATE (seal_provider, seal_kind) ON external_credentials TO vantegrate_app;

REVOKE INSERT, UPDATE ON channel_credentials FROM vantegrate_app;

-- @backfill
-- `external_credentials` and `channel_credentials` FORCE row-level security and a migration has no
-- tenant context: walk the tenants and set `app.tenant_id` for each one (as 0069 and 0047 do).
-- `created_by`/`updated_by` are NOT NULL users of the tenant: the last one who changed that
-- credential (setup audit), else the tenant's first user. The move never skips anything silently: a
-- credential that has no user to own it, or whose value is not in `external_credentials` once the
-- tenant is done, aborts the whole migration.
DO $$
DECLARE
    t uuid;
    orphan text;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        SELECT c.provider || '/' || c.kind INTO orphan
          FROM channel_credentials c
         WHERE c.tenant_id = t
           AND NOT EXISTS (SELECT 1 FROM users u WHERE u.tenant_id = t)
         LIMIT 1;
        IF orphan IS NOT NULL THEN
            RAISE EXCEPTION 'tenant % has the channel credential % but no user to own it in external_credentials', t, orphan;
        END IF;
        INSERT INTO external_credentials
            (tenant_id, provider, label, auth_type, ciphertext, nonce, key_id, last4,
             validated_at, created_by, updated_by, seal_provider, seal_kind, created_at, updated_at)
        SELECT c.tenant_id, c.provider || '_' || c.kind,
               CASE c.kind
                   WHEN 'access_token' THEN 'Meta WhatsApp: token de acceso'
                   WHEN 'app_secret'   THEN 'Meta WhatsApp: secreto de la app'
                   ELSE 'Meta WhatsApp: token de verificación'
               END,
               'bearer', c.ciphertext, c.nonce, c.key_id, c.fingerprint,
               NULL, a.actor, a.actor, c.provider, c.kind, c.created_at, c.updated_at
        FROM channel_credentials c
        CROSS JOIN LATERAL (
            SELECT COALESCE(
                (SELECT s.actor_id FROM setup_audit_trail s
                  WHERE s.tenant_id = c.tenant_id AND s.section = 'channel_integrations'
                    AND s.target_type = 'channel_credential'
                    AND s.target_key = c.provider || '/' || c.kind
                    AND s.actor_id IS NOT NULL
                  ORDER BY s.created_at DESC, s.id DESC LIMIT 1),
                (SELECT u.id FROM users u WHERE u.tenant_id = c.tenant_id
                  ORDER BY u.id LIMIT 1)) AS actor
        ) a
        WHERE c.tenant_id = t
        ON CONFLICT (tenant_id, provider) DO NOTHING;
        SELECT c.provider || '/' || c.kind INTO orphan
          FROM channel_credentials c
         WHERE c.tenant_id = t
           AND NOT EXISTS (SELECT 1 FROM external_credentials e
                            WHERE e.tenant_id = c.tenant_id AND e.provider = c.provider || '_' || c.kind
                              AND e.ciphertext = c.ciphertext)
         LIMIT 1;
        IF orphan IS NOT NULL THEN
            RAISE EXCEPTION 'tenant % channel credential % was not moved: external_credentials already holds another value under that key', t, orphan;
        END IF;
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
