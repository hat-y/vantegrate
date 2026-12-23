-- Object screens follow the Salesforce model (setup-vantegrate-look T19, S17): reading the object
-- reaches its screens, and `tab.<app>.<slug>:visible` now only decides whether a screen is in the
-- menu. Until now every object screen a person could read was in their menu, so to keep it that way:
--   * every permission set that holds `read` (1), `view_all` (16) or `modify_all` (32) on an object
--     receives `available` + `visible` (64 + 128) on each tab of that object, OR-ed into a grant
--     it already has. Inactive tabs, apps and objects are included, so turning one on later does
--     not hide it;
--   * group exceptions (muting grants) on object tabs had no effect, so they are removed.
--
-- A tab grant's mask only holds those two bits, so an exception on an object tab loses its whole
-- row. The app role has no UPDATE on grants, hence delete + insert with the same id (the tests
-- replay the block as that role). Idempotent (a re-run changes nothing) and tenant-scoped (RLS:
-- `app.tenant_id` is set per tenant and every row carries that tenant's id), like 0082.

-- @backfill
DO $$
DECLARE
    t uuid;
    r record;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);

        DELETE FROM muting_permission_set_grants m
        WHERE m.tenant_id = t AND m.resource_type = 'tab' AND m.resource_key IN (
            SELECT a.slug || '.' || x.slug
            FROM meta_tabs x
            JOIN meta_apps a ON a.id = x.app_id AND a.tenant_id = x.tenant_id
            WHERE x.tenant_id = t AND x.object_id IS NOT NULL);

        FOR r IN
            SELECT g.permission_set_id AS set_id, a.slug || '.' || x.slug AS key,
                   h.id AS grant_id, h.actions_mask AS mask, h.created_at
            FROM meta_tabs x
            JOIN meta_apps a ON a.id = x.app_id AND a.tenant_id = x.tenant_id
            JOIN object_definitions o ON o.id = x.object_id AND o.tenant_id = x.tenant_id
            JOIN permission_set_grants g ON g.tenant_id = x.tenant_id
                AND g.resource_type = 'object' AND g.resource_key = o.permission_resource
                AND (g.actions_mask & 49) <> 0
            LEFT JOIN permission_set_grants h ON h.permission_set_id = g.permission_set_id
                AND h.tenant_id = g.tenant_id AND h.resource_type = 'tab'
                AND h.resource_key = a.slug || '.' || x.slug
            WHERE x.tenant_id = t AND (h.id IS NULL OR (h.actions_mask & 192) <> 192)
        LOOP
            DELETE FROM permission_set_grants WHERE id = r.grant_id AND tenant_id = t;
            INSERT INTO permission_set_grants
                (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask, created_at)
            VALUES (COALESCE(r.grant_id, public.gen_uuid_v7()), t, r.set_id, 'tab', r.key,
                    COALESCE(r.mask, 0) | 192, COALESCE(r.created_at, now()));
        END LOOP;
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
