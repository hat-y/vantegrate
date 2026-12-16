-- VantiOS Fase 4: grant `tool.vantios-users-read:execute` for `users.list` and `users.get`.
--
-- Normal grant: assigned to permission sets that hold BOTH `tool.vantios:execute` (1024) AND
-- `setup:manage` (512). Write actions (`records.create`, `records.update`, `users.create`) are
-- opt-in per Permission Set and are never auto-backfilled.

-- @backfill
DO $$
DECLARE t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        INSERT INTO permission_set_grants
            (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), s.tenant_id, s.id, 'tool', 'vantios-users-read', 1024
        FROM permission_sets s
        WHERE s.tenant_id = t
          AND EXISTS (
              SELECT 1 FROM permission_set_grants g
              WHERE g.permission_set_id = s.id AND g.tenant_id = s.tenant_id
                AND g.resource_type = 'tool' AND g.resource_key = 'vantios'
                AND (g.actions_mask & 1024) = 1024)
          AND EXISTS (
              SELECT 1 FROM permission_set_grants g
              WHERE g.permission_set_id = s.id AND g.tenant_id = s.tenant_id
                AND g.resource_type = 'setup' AND g.resource_key = 'setup'
                AND (g.actions_mask & 512) = 512)
        ON CONFLICT DO NOTHING;
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
