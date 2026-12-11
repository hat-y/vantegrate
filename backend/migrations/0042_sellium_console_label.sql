-- The Sellium tab was seeded as "Consola de chat". The console is named Consola, the same
-- word Arconte uses for its tab. Seed only inserts missing tabs, so a tenant created before
-- this change keeps the old label. Rename that seeded label and leave a name an admin already
-- changed.

-- @backfill
-- meta_tabs forces row-level security and a migration has no tenant context: walk the tenants
-- and set `app.tenant_id` for each one, the same way 0041 does.
DO $$
DECLARE t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        UPDATE meta_tabs
           SET label = 'Consola', updated_at = clock_timestamp()
         WHERE tenant_id = t
           AND slug = 'chat-console'
           AND label = 'Consola de chat'
           AND is_system
           AND component_key = 'SelliumChatConsolePage'
           AND app_id = (
               SELECT id FROM meta_apps WHERE tenant_id = t AND slug = 'sellium'
           );
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
