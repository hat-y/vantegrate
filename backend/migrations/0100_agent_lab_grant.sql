-- `tool.agent-lab:execute` (laboratorio L1) for «Administrador del sistema» (`system_administrator`)
-- of the companies that exist: `grant_system_administrator` (0084) adds what is missing and removes
-- nothing. Only Vantegrate's own people hold that set. Idempotent and tenant-scoped (RLS).

-- @backfill
DO $$
DECLARE
    t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        PERFORM grant_system_administrator(t, ARRAY['agent-lab'], ARRAY[]::text[], true);
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
