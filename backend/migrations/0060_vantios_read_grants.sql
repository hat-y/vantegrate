-- VantiOS read grants per app (S6 of vantios-knowledge): "Sí, por app".
--
-- Each group of VantiOS read tools now needs its own grant IN ADDITION to the capability of the
-- screen (which does not change), so an administrator can take one app's queries away from one
-- person in Permission sets:
--   tool.vantios-arconte-read:execute  -> arconte.list_docs, get_doc, insights, purchase_prices
--   tool.vantios-sellium-read:execute  -> sellium.panel, sellium.sales
--   tool.vantios-console-read:execute  -> console.read_panel, summarize_thread, list_threads
--   tool.vantios-records-read:execute  -> records.list, records.get, meta.describe_object
-- `nav.get_menu` stays open and `kb.search` keeps its own grant (0059).
--
-- They are NORMAL grants (same rule as 0053/0055/0059): every permission set holding
-- `tool.vantios:execute` (1024 = execute bit of a tool) receives the four, so nobody who can use
-- the tools today loses access, and Permission sets assign or remove each one like any other.
-- Only INSERTs missing grants (ON CONFLICT DO NOTHING); nothing is ever deleted or narrowed, and a
-- set without `tool.vantios:execute` gets nothing. Fresh tenants get theirs from the seed (setup
-- managers, via VANTIOS_TOOLS).

-- @backfill
-- The grant tables FORCE row-level security and a migration has no tenant context: walk the
-- tenants and set `app.tenant_id` for each one, exactly as 0047, 0053, 0055 and 0059 do.
DO $$
DECLARE t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        INSERT INTO permission_set_grants
            (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), s.tenant_id, s.id, 'tool', k.resource_key, 1024
        FROM permission_sets s
        CROSS JOIN (VALUES
            ('vantios-arconte-read'),
            ('vantios-sellium-read'),
            ('vantios-console-read'),
            ('vantios-records-read')
        ) AS k (resource_key)
        WHERE s.tenant_id = t
          AND EXISTS (
              SELECT 1 FROM permission_set_grants g
              WHERE g.permission_set_id = s.id AND g.tenant_id = s.tenant_id
                AND g.resource_type = 'tool' AND g.resource_key = 'vantios'
                AND (g.actions_mask & 1024) = 1024)
        ON CONFLICT DO NOTHING;
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
