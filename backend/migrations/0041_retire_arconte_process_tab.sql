-- The Procesar pilot tab is replaced by Estadísticas, Mesa de entrada and Consola. Seed only
-- inserts missing tabs, so a tenant created before that change still has `process`. Hide it.
-- The row stays (the app role cannot delete tabs). Idempotent: an already hidden tab is left
-- alone, and the three new tabs are not touched.

-- @backfill
-- meta_tabs forces row-level security and a migration has no tenant context: walk the tenants
-- and set `app.tenant_id` for each one, the same way 0035 does.
DO $$
DECLARE t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        UPDATE meta_tabs
           SET is_active = false, updated_at = clock_timestamp()
         WHERE tenant_id = t
           AND slug = 'process'
           AND is_active
           AND component_key = 'ArconteProcessPage'
           AND app_id = (
               SELECT id FROM meta_apps WHERE tenant_id = t AND slug = 'arconte'
           );
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
