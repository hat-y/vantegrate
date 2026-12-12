-- Arconte lists the same console as Sellium. 0044 hid that tab because it had been a second face
-- (its own filters). The page is Sellium's shell now, and an invoice can arrive in that chat, so
-- the tab comes back. Seed only inserts a missing tab: a tenant that already has the hidden row
-- keeps it hidden until this turns it on. A tenant seeded while the tab was absent gets the row
-- here, and only then do the setup managers gain the tab grant (a grant someone removed is not
-- put back). Sellium's chat-console tab is not touched.
-- The console needs the sellium-chat licence, like Sellium's tab. The app role cannot UPDATE
-- module_key (0019); the migrator can. Replaying this as the app role still reactivates the tab.

-- @backfill
-- meta_tabs forces row-level security and a migration has no tenant context: walk the tenants
-- and set `app.tenant_id` for each one, the same way 0044 does.
DO $$
DECLARE
    t uuid;
    app uuid;
    inserted int;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        SELECT id INTO app FROM meta_apps WHERE tenant_id = t AND slug = 'arconte';
        IF app IS NULL THEN
            CONTINUE;
        END IF;

        UPDATE meta_tabs
           SET is_active = true, updated_at = clock_timestamp()
         WHERE tenant_id = t
           AND app_id = app
           AND slug = 'consola'
           AND NOT is_active
           AND component_key = 'ArconteConsolePage';

        BEGIN
            UPDATE meta_tabs
               SET module_key = 'sellium-chat', updated_at = clock_timestamp()
             WHERE tenant_id = t
               AND app_id = app
               AND slug = 'consola'
               AND component_key = 'ArconteConsolePage'
               AND module_key IS NULL;
        EXCEPTION
            WHEN insufficient_privilege THEN
                NULL;
        END;

        INSERT INTO meta_tabs (
            id, tenant_id, app_id, slug, label, component_key, sort_order, is_system, module_key
        )
        SELECT public.gen_uuid_v7(), t, app, 'consola', 'Consola', 'ArconteConsolePage',
               20, true, 'sellium-chat'
        WHERE NOT EXISTS (
            SELECT 1 FROM meta_tabs
             WHERE tenant_id = t AND app_id = app AND slug = 'consola'
        );
        GET DIAGNOSTICS inserted = ROW_COUNT;

        IF inserted > 0 THEN
            INSERT INTO permission_set_grants (
                id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask
            )
            SELECT public.gen_uuid_v7(), s.tenant_id, s.id, 'tab', 'arconte.consola', 128
            FROM permission_sets s
            WHERE s.tenant_id = t
              AND EXISTS (
                  SELECT 1 FROM permission_set_grants g
                   WHERE g.permission_set_id = s.id
                     AND g.tenant_id = s.tenant_id
                     AND g.resource_type = 'setup'
                     AND g.resource_key = 'setup'
                     AND (g.actions_mask & 512) <> 0
              )
            ON CONFLICT DO NOTHING;
        END IF;
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
