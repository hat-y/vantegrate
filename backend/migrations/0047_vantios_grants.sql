-- VantiOS permissions (T7, S4): `tool.vantios:execute` (use the chat at all), `-attachments`,
-- `-voice` and `-usage` (see consumption); every /api/v1/ai/* route now needs the first one.
-- Administrators only (L18): in a tenant licensed for `vantios`, every set holding `setup:manage` (512 = manage bit, same predicate as the seed) gets
-- all four; everyone else is enabled by the admin from Permission sets. Nobody gains an assistant
-- with tools without an explicit decision. Fresh tenants get theirs from the seed and the tenant
-- file. Only INSERTs missing grants: ON CONFLICT DO NOTHING, nothing is ever deleted or narrowed.
-- 1024 is the execute bit of a tool.

-- @backfill
-- The grant tables FORCE row-level security and a migration has no tenant context: walk the
-- tenants and set `app.tenant_id` for each one, exactly as 0035 does.
DO $$
DECLARE t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        INSERT INTO permission_set_grants
            (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), s.tenant_id, s.id, 'tool', k.key, 1024
        FROM permission_sets s
        CROSS JOIN (VALUES ('vantios'), ('vantios-attachments'), ('vantios-voice'),
                           ('vantios-usage')) AS k(key)
        WHERE s.tenant_id = t
          AND EXISTS (SELECT 1 FROM tenant_modules m
                      WHERE m.tenant_id = t AND m.module_key = 'vantios')
          AND EXISTS (
              SELECT 1 FROM permission_set_grants g
              WHERE g.permission_set_id = s.id AND g.tenant_id = s.tenant_id
                AND g.resource_type = 'setup' AND g.resource_key = 'setup'
                AND (g.actions_mask & 512) = 512)
        ON CONFLICT DO NOTHING;
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
