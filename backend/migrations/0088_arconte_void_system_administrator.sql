-- `tool.arconte_void` reaches «Administrador del sistema» through the rule of 0084: a tool is
-- added to that set by its own migration. 0087 gave it to the sets holding
-- `arconte_documents:delete` at the time it ran, which is not that rule, and on a database that
-- applied 0087 before 0083-0086 the administrator set may not have had that delete yet. No other
-- set receives anything.
--
-- Additive, idempotent and tenant-scoped (RLS: `app.tenant_id` is set per tenant), like 0084.

-- @backfill
DO $$
DECLARE
    t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        PERFORM grant_system_administrator(t, ARRAY['arconte_void'], ARRAY[]::text[], true);
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
