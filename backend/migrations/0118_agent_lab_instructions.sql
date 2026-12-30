-- Trying different reading instructions (odd/tasks/laboratorio.md, L8a, S49-S54).
--
-- `lab_instructions`: a company's version of the reading rules. The rules of today are not a row:
-- they come from the code. Deleting is `deleted_at`, and only live names are unique.
-- `lab_tests`: a test of instructions copies the name and rules of the version and the rules of
-- today when it starts, and reads only from those copies. The four columns are NULL in a test of
-- models.
--
-- Additive: the previous API version ignores the table and inserts tests without the columns.

CREATE TABLE lab_instructions (
    id         UUID PRIMARY KEY,
    tenant_id  UUID NOT NULL REFERENCES tenants (id),
    name       TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
    rules      TEXT NOT NULL CHECK (char_length(rules) BETWEEN 1 AND 20000),
    revision   INTEGER NOT NULL DEFAULT 0,
    created_by UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_by UUID NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    deleted_by UUID,
    deleted_at TIMESTAMPTZ,
    UNIQUE (id, tenant_id),
    CHECK ((deleted_at IS NULL) = (deleted_by IS NULL)),
    FOREIGN KEY (created_by, tenant_id) REFERENCES users (id, tenant_id),
    FOREIGN KEY (updated_by, tenant_id) REFERENCES users (id, tenant_id),
    FOREIGN KEY (deleted_by, tenant_id) REFERENCES users (id, tenant_id)
);
CREATE UNIQUE INDEX lab_instructions_live_name ON lab_instructions (tenant_id, lower(name))
    WHERE deleted_at IS NULL;

ALTER TABLE lab_instructions ENABLE ROW LEVEL SECURITY;
ALTER TABLE lab_instructions FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON lab_instructions AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON lab_instructions AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT ON lab_instructions TO vantegrate_app;
GRANT UPDATE (name, rules, revision, updated_by, updated_at, deleted_by, deleted_at)
    ON lab_instructions TO vantegrate_app;

ALTER TABLE lab_tests
    ADD COLUMN instructions_id UUID,
    ADD COLUMN instructions_name TEXT,
    ADD COLUMN instructions_rules TEXT,
    ADD COLUMN current_rules TEXT,
    ADD CONSTRAINT lab_tests_instructions_fkey
        FOREIGN KEY (instructions_id, tenant_id) REFERENCES lab_instructions (id, tenant_id),
    ADD CONSTRAINT lab_tests_instructions_check
        CHECK (num_nonnulls(instructions_id, instructions_name, instructions_rules, current_rules)
            IN (0, 4));
CREATE INDEX lab_tests_instructions_idx
    ON lab_tests (tenant_id, instructions_id, created_at DESC, id DESC)
    WHERE instructions_id IS NOT NULL;
