-- VantiOS model choice (S26): `tool.vantios-models:execute` is a NORMAL grant. Every permission set
-- holding `setup:manage` (512 = manage bit, same predicate as 0047) gets it, and Permission sets
-- assign or remove it like any other grant. Only INSERTs missing grants: ON CONFLICT DO NOTHING,
-- nothing is ever deleted or narrowed. Fresh tenants get theirs from the seed.
-- 1024 is the execute bit of a tool.

-- @backfill
-- The grant tables FORCE row-level security and a migration has no tenant context: walk the
-- tenants and set `app.tenant_id` for each one, exactly as 0047 does.
DO $$
DECLARE t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        INSERT INTO permission_set_grants
            (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), s.tenant_id, s.id, 'tool', 'vantios-models', 1024
        FROM permission_sets s
        WHERE s.tenant_id = t
          AND EXISTS (
              SELECT 1 FROM permission_set_grants g
              WHERE g.permission_set_id = s.id AND g.tenant_id = s.tenant_id
                AND g.resource_type = 'setup' AND g.resource_key = 'setup'
                AND (g.actions_mask & 512) = 512)
        ON CONFLICT DO NOTHING;
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
