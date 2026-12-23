-- A grant per step of an order (sellium-records S19). Editing an order no longer allows moving it:
--   tool.sellium-orders-confirm   Confirm, and go back to draft (which also keeps modify_all)
--   tool.sellium-orders-dispatch  Ship, deliver
--   tool.sellium-orders-cancel    Cancel
--
-- Nobody gains or loses a step: every permission set that edits orders (object action 4) receives
-- the three (execute, 1024), every muting set that takes that edit away takes the three too, and
-- «Administrador del sistema» gets them through the rule of 0084.
--
-- INSERT-only for other sets, idempotent and tenant-scoped, one tenant at a time like 0087.

-- @backfill
DO $$
DECLARE
    t uuid;
    steps text[] := ARRAY['sellium-orders-confirm', 'sellium-orders-dispatch',
                          'sellium-orders-cancel'];
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);

        INSERT INTO permission_set_grants
            (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), s.tenant_id, s.id, 'tool', step, 1024
        FROM permission_sets s
        CROSS JOIN unnest(steps) AS step
        WHERE s.tenant_id = t AND EXISTS (
            SELECT 1 FROM permission_set_grants o
            WHERE o.permission_set_id = s.id AND o.tenant_id = s.tenant_id
              AND o.resource_type = 'object' AND o.resource_key = 'orders'
              AND (o.actions_mask & 4) = 4)
        ON CONFLICT (permission_set_id, resource_type, resource_key) DO NOTHING;

        INSERT INTO muting_permission_set_grants
            (id, tenant_id, muting_permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), m.tenant_id, m.id, 'tool', step, 1024
        FROM muting_permission_sets m
        CROSS JOIN unnest(steps) AS step
        WHERE m.tenant_id = t AND EXISTS (
            SELECT 1 FROM muting_permission_set_grants o
            WHERE o.muting_permission_set_id = m.id AND o.tenant_id = m.tenant_id
              AND o.resource_type = 'object' AND o.resource_key = 'orders'
              AND (o.actions_mask & 4) = 4)
        ON CONFLICT (muting_permission_set_id, resource_type, resource_key) DO NOTHING;

        PERFORM grant_system_administrator(t, steps, ARRAY[]::text[], true);
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
