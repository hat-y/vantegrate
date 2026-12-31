-- Publishing reading rules to Arconte (odd/tasks/laboratorio.md, L10a, S66-S71).
--
-- `lab_publications`: append-only history of what a company publishes. The one in force is its last
-- row (the highest `number`, unique per company, written under the lock of the Laboratory); with no
-- row, the rules of the code. A row copies the name and rules of the version, so editing it later
-- does not move what Arconte reads. A row without them is a return to the originals: their text
-- comes from the code, so a deploy that changes them reaches the company again. `test_id` is the
-- test that allowed it, NULL when going back.
--
-- A test of models now copies the rules in use too (`current_rules`), so the constraint that asked
-- for the four columns together now asks for the three of the version together, and the rules in
-- use with them. Tests stored before keep their NULLs and read with the originals.
--
-- Additive: the previous API version ignores the table and keeps writing tests that fit.

CREATE TABLE lab_publications (
    id              UUID PRIMARY KEY,
    tenant_id       UUID NOT NULL REFERENCES tenants (id),
    number          INTEGER NOT NULL CHECK (number >= 1),
    instructions_id UUID,
    name            TEXT CHECK (char_length(name) BETWEEN 1 AND 80),
    rules           TEXT CHECK (char_length(rules) BETWEEN 1 AND 20000),
    test_id         UUID,
    published_by    UUID NOT NULL,
    published_at    TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (tenant_id, number),
    CHECK (num_nonnulls(instructions_id, name, rules) IN (0, 3)),
    CHECK (test_id IS NULL OR instructions_id IS NOT NULL),
    FOREIGN KEY (instructions_id, tenant_id) REFERENCES lab_instructions (id, tenant_id),
    FOREIGN KEY (test_id, tenant_id) REFERENCES lab_tests (id, tenant_id),
    FOREIGN KEY (published_by, tenant_id) REFERENCES users (id, tenant_id)
);

ALTER TABLE lab_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE lab_publications FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON lab_publications AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON lab_publications AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT ON lab_publications TO vantegrate_app;

ALTER TABLE lab_tests
    DROP CONSTRAINT lab_tests_instructions_check,
    ADD CONSTRAINT lab_tests_instructions_check
        CHECK (num_nonnulls(instructions_id, instructions_name, instructions_rules) IN (0, 3)
            AND (instructions_id IS NULL OR current_rules IS NOT NULL));

-- `tool.agent-lab-publish:execute` (execute, 1024) for every set that holds the three tools of the
-- Laboratory (`agent-lab`, `agent-lab-run`, `agent-lab-settings`), «Administrador del sistema»
-- (`system_administrator`) among them, and for no other: publishing changes what Arconte reads, so nobody gets it with less
-- than all of the Laboratory. A muting set that silences any of the three silences it, so nobody
-- comes to hold it who does not hold them. Idempotent, one tenant at a time (RLS).

-- @backfill
DO $$
DECLARE
    t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        INSERT INTO permission_set_grants
            (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), g.tenant_id, g.permission_set_id, 'tool',
               'agent-lab-publish', 1024
        FROM permission_set_grants g
        WHERE g.tenant_id = t AND g.resource_type = 'tool'
          AND g.resource_key IN ('agent-lab', 'agent-lab-run', 'agent-lab-settings')
          AND (g.actions_mask & 1024) = 1024
        GROUP BY g.tenant_id, g.permission_set_id
        HAVING count(*) = 3
        ON CONFLICT (permission_set_id, resource_type, resource_key) DO NOTHING;
        INSERT INTO muting_permission_set_grants
            (id, tenant_id, muting_permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), g.tenant_id, g.muting_permission_set_id, 'tool',
               'agent-lab-publish', 1024
        FROM muting_permission_set_grants g
        WHERE g.tenant_id = t AND g.resource_type = 'tool'
          AND g.resource_key IN ('agent-lab', 'agent-lab-run', 'agent-lab-settings')
          AND (g.actions_mask & 1024) = 1024
        GROUP BY g.tenant_id, g.muting_permission_set_id
        ON CONFLICT (muting_permission_set_id, resource_type, resource_key) DO NOTHING;
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
