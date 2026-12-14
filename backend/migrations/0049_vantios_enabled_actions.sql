-- VantiOS per-action enablement (T14, S12): `ai_tenant_settings.enabled_actions` is the list of
-- write actions (`arconte.approve_doc`, `orders.ship`, ...) the tenant admin switched on in Setup.
-- A write action runs only when the person holds the screen's permission AND the key is in this
-- list (T15/T16 wire the check). User decision (L30): "Apagadas; el admin las enciende", so the
-- default is the empty list. Alters and inserts only: nothing is dropped or narrowed.
--
-- Backfill, and why: `arconte.approve_doc` already worked in phase 1 for every user holding the
-- approve capability, without any switch. Turning every action off by default would silently take
-- it away from tenants that already use it, so tenants holding the `vantios` licence get
-- `{arconte.approve_doc}` (a missing settings row is created with the column defaults, which
-- equal the store defaults of a tenant that never opened Setup; an existing row only gains the
-- key). Unlicensed tenants get nothing and new tenants start with '{}'.

-- The known keys, in one place for the CHECK (the Rust catalogue `actions_catalog.rs` is the
-- other copy; a test keeps them equal). No NULL element and no repeated key.
CREATE FUNCTION ai_actions_valid(keys text[]) RETURNS boolean
    LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT NOT EXISTS (
        SELECT 1 FROM unnest(keys) AS k
        WHERE k IS NULL OR k <> ALL (ARRAY[
            'arconte.approve_doc', 'arconte.reprocess_doc', 'arconte.export_docs',
            'console.assign_thread', 'console.close_thread', 'console.reopen_thread',
            'console.take_control', 'console.return_control',
            'records.delete', 'records.restore',
            'orders.confirm', 'orders.cancel', 'orders.rollback', 'orders.ship', 'orders.deliver'
        ]::text[])
    ) AND cardinality(keys) = (SELECT count(DISTINCT k) FROM unnest(keys) AS k)
$$;
GRANT EXECUTE ON FUNCTION ai_actions_valid(text[]) TO vantegrate_app;

ALTER TABLE ai_tenant_settings
    ADD COLUMN enabled_actions TEXT[] NOT NULL DEFAULT '{}'
        CHECK (ai_actions_valid(enabled_actions));
GRANT UPDATE (enabled_actions) ON ai_tenant_settings TO vantegrate_app;

-- @backfill
-- ai_tenant_settings FORCEs row-level security and a migration has no tenant context: walk the
-- tenants and set `app.tenant_id` for each one, exactly as 0035 and 0047 do.
DO $$
DECLARE t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        IF EXISTS (SELECT 1 FROM tenant_modules m
                   WHERE m.tenant_id = t AND m.module_key = 'vantios') THEN
            INSERT INTO ai_tenant_settings (tenant_id, enabled_actions)
            VALUES (t, ARRAY['arconte.approve_doc'])
            ON CONFLICT (tenant_id) DO UPDATE
                SET enabled_actions = ai_tenant_settings.enabled_actions
                    || ARRAY['arconte.approve_doc']
                WHERE NOT ('arconte.approve_doc' = ANY (ai_tenant_settings.enabled_actions));
        END IF;
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
