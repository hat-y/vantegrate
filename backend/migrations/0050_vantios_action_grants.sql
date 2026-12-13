-- VantiOS actions are permissions, not a tenant switch (T18, S13; supersedes 0049 / S12).
--
-- Rule: every capability is granted with Permission sets. Each of the 15 VantiOS write actions is
-- now its own tool grant `tool.vantios-<app>-<action>:execute` (the keys live in
-- `vantegrate_core_types::vantios`, `VANTIOS_ACTION_TOOLS`; they already fit the grants CHECK of
-- 0006, which accepts any `[a-z][a-zA-Z0-9_-]*` tool key). VantiOS offers and runs an action only
-- for someone who holds that grant AND the capability of the screen. No parallel enable list.
--
-- 1. Drops what 0049 added: `ai_tenant_settings.enabled_actions` (its CHECK and its column-level
--    UPDATE grant go with the column) and the `ai_actions_valid` function. The list is gone
--    without a trace: the new model grants nothing from it, so a tenant that had switched
--    `orders.ship` on gets nothing for it and must assign `tool.vantios-orders-ship:execute`.
--    That is intentional: switching an action on never said WHO could use it.
--    (The DDL comes first and the backfill after the `@backfill` marker, which the RLS tests run.)
-- 2. Backfill, and why: `arconte.approve_doc` worked in phase 1 for everyone who could approve a
--    document, and 0049 kept it that way. To not take it away, every permission set that already
--    holds `tool.arconte_approve:execute` gets `tool.vantios-arconte-approve:execute`, only in
--    tenants licensed for `vantios`. No other action is granted and `setup:manage` sets do not
--    get any action automatically (they assign them like any other permission).
--    1024 is the execute bit of a tool. INSERT only, ON CONFLICT DO NOTHING: idempotent, nothing
--    is ever deleted or narrowed, one tenant at a time (RLS) exactly like 0047.

ALTER TABLE ai_tenant_settings DROP COLUMN enabled_actions;
DROP FUNCTION ai_actions_valid(text[]);

-- @backfill
-- The grant tables FORCE row-level security and a migration has no tenant context: walk the
-- tenants and set `app.tenant_id` for each one, exactly as 0035 and 0047 do.
DO $$
DECLARE t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        INSERT INTO permission_set_grants
            (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), s.tenant_id, s.id, 'tool', 'vantios-arconte-approve', 1024
        FROM permission_sets s
        WHERE s.tenant_id = t
          AND EXISTS (SELECT 1 FROM tenant_modules m
                      WHERE m.tenant_id = t AND m.module_key = 'vantios')
          AND EXISTS (
              SELECT 1 FROM permission_set_grants g
              WHERE g.permission_set_id = s.id AND g.tenant_id = s.tenant_id
                AND g.resource_type = 'tool' AND g.resource_key = 'arconte_approve'
                AND (g.actions_mask & 1024) = 1024)
        ON CONFLICT DO NOTHING;
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
