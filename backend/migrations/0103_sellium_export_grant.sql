-- Sellium and Excel, export (sellium-excel S1, S6): `tool.sellium-export:execute` (execute, 1024)
-- lets a person take the records of a list as a file, together with `read` on the object and the
-- field permissions of the list.
--
-- Only «Administrador del sistema» receives it: taking a whole list out is new, so nobody else
-- had it. Any other set gets it in Conjuntos de permisos. Idempotent, one tenant at a time.

-- @backfill
DO $$
DECLARE
    t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        PERFORM grant_system_administrator(
            t, ARRAY['sellium-export'], ARRAY[]::text[], true);
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
