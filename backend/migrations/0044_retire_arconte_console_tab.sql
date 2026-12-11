-- The console is Sellium's tab. Arconte used to seed its own "Consola", and seed only inserts
-- missing tabs, so a tenant that already has it keeps showing a second console. Hide that tab.
-- The row stays (the app role cannot delete tabs). Idempotent: an already hidden tab is left
-- alone. Sellium's chat-console tab is not touched.

-- @backfill
-- meta_tabs forces row-level security and a migration has no tenant context: walk the tenants
-- and set `app.tenant_id` for each one, the same way 0041 does.
DO $$
DECLARE t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        UPDATE meta_tabs
           SET is_active = false, updated_at = clock_timestamp()
         WHERE tenant_id = t
           AND slug = 'consola'
           AND is_active
           AND component_key = 'ArconteConsolePage'
           AND app_id = (
               SELECT id FROM meta_apps WHERE tenant_id = t AND slug = 'arconte'
           );
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
