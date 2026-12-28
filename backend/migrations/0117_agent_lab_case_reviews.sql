-- Many invoices at once and three permissions (odd/tasks/laboratorio.md, L7a, S44-S47).
--
-- `lab_case_reviews`: a file uploaded to become a case. A model reads it once in the background and
-- it waits here until a person confirms it, which is when a row of `lab_cases` is born
-- (`case_id`). A table of its own: nothing that reads `lab_cases` (tests, estimates, totals,
-- supplier groups) can see one. It counts for the 500 cases and holds its file (SHA-256) like a
-- live case does; the API checks both under the lock of the company's cases.
--
-- `state`: `pending` (waits for the reader), `running` (committed before the model is called, so a
-- reading is never paid twice), `read`, or `unread` with why. Deleting is `deleted_at`.
--
-- Additive: the previous API version ignores the table.

CREATE TABLE lab_case_reviews (
    id           UUID PRIMARY KEY,
    tenant_id    UUID NOT NULL REFERENCES tenants (id),
    object_id    UUID NOT NULL,
    file_name    TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size_bytes   BIGINT NOT NULL CHECK (size_bytes > 0),
    sha256       TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    state        TEXT NOT NULL DEFAULT 'pending'
        CHECK (state IN ('pending', 'running', 'read', 'unread')),
    no_reading   TEXT CHECK (no_reading IN ('cap-reached', 'key-unavailable', 'failed',
        'not-understood', 'cut', 'file-unavailable', 'cancelled')),
    -- The model last asked.
    model        TEXT,
    read_fields  JSONB CHECK (jsonb_typeof(read_fields) = 'array'),
    read_lines   JSONB CHECK (jsonb_typeof(read_lines) = 'array'),
    -- Calls that were refused without being charged.
    refusals     SMALLINT NOT NULL DEFAULT 0,
    not_before   TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    -- Since when its file could not be got.
    file_since   TIMESTAMPTZ,
    created_by   UUID NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    -- Who asked for the reading: its cost goes to the ledger in their name.
    read_by      UUID NOT NULL,
    deleted_by   UUID,
    deleted_at   TIMESTAMPTZ,
    case_id      UUID,
    confirmed_by UUID,
    confirmed_at TIMESTAMPTZ,
    UNIQUE (id, tenant_id),
    CHECK ((state = 'unread') = (no_reading IS NOT NULL)),
    CHECK ((read_fields IS NULL) = (read_lines IS NULL)
        AND (state = 'read') = (read_fields IS NOT NULL)),
    CHECK (state NOT IN ('running', 'read') OR model IS NOT NULL),
    -- A deleted one never calls a model; a confirmed one was not being read.
    CHECK (deleted_at IS NULL OR state <> 'pending'),
    CHECK (case_id IS NULL OR (deleted_at IS NULL AND state IN ('read', 'unread'))),
    CHECK ((case_id IS NULL) = (confirmed_at IS NULL)
        AND (case_id IS NULL) = (confirmed_by IS NULL)),
    FOREIGN KEY (object_id, tenant_id) REFERENCES stored_objects (id, tenant_id),
    FOREIGN KEY (case_id, tenant_id) REFERENCES lab_cases (id, tenant_id),
    FOREIGN KEY (created_by, tenant_id) REFERENCES users (id, tenant_id),
    FOREIGN KEY (read_by, tenant_id) REFERENCES users (id, tenant_id),
    FOREIGN KEY (deleted_by, tenant_id) REFERENCES users (id, tenant_id),
    FOREIGN KEY (confirmed_by, tenant_id) REFERENCES users (id, tenant_id)
);
CREATE UNIQUE INDEX lab_case_reviews_live_file ON lab_case_reviews (tenant_id, sha256)
    WHERE deleted_at IS NULL AND case_id IS NULL;
CREATE UNIQUE INDEX lab_case_reviews_case ON lab_case_reviews (tenant_id, case_id)
    WHERE case_id IS NOT NULL;
CREATE INDEX lab_case_reviews_list_idx ON lab_case_reviews (tenant_id, created_at, id)
    WHERE case_id IS NULL;
CREATE INDEX lab_case_reviews_pending_idx ON lab_case_reviews (tenant_id, state)
    WHERE state IN ('pending', 'running');

ALTER TABLE lab_case_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE lab_case_reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON lab_case_reviews AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON lab_case_reviews AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT ON lab_case_reviews TO vantegrate_app;
GRANT UPDATE (state, no_reading, model, read_fields, read_lines, refusals, not_before, file_since,
    read_by, deleted_by, deleted_at, case_id, confirmed_by, confirmed_at)
    ON lab_case_reviews TO vantegrate_app;

-- `tool.agent-lab-run:execute` and `tool.agent-lab-settings:execute` (execute, 1024) for every set
-- that holds `tool.agent-lab:execute`, «Administrador del sistema» (`system_administrator`) among
-- them, and for no other: who has the Laboratory keeps all of it. A muting set that silences the
-- first silences the two new ones, so nobody comes to hold what they did not. Idempotent, one
-- tenant at a time (RLS).

-- @backfill
DO $$
DECLARE
    t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        INSERT INTO permission_set_grants
            (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), g.tenant_id, g.permission_set_id, 'tool', tool, 1024
        FROM permission_set_grants g
        CROSS JOIN unnest(ARRAY['agent-lab-run', 'agent-lab-settings']) AS tool
        WHERE g.tenant_id = t AND g.resource_type = 'tool' AND g.resource_key = 'agent-lab'
          AND (g.actions_mask & 1024) = 1024
        ON CONFLICT (permission_set_id, resource_type, resource_key) DO NOTHING;
        INSERT INTO muting_permission_set_grants
            (id, tenant_id, muting_permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), g.tenant_id, g.muting_permission_set_id, 'tool', tool, 1024
        FROM muting_permission_set_grants g
        CROSS JOIN unnest(ARRAY['agent-lab-run', 'agent-lab-settings']) AS tool
        WHERE g.tenant_id = t AND g.resource_type = 'tool' AND g.resource_key = 'agent-lab'
          AND (g.actions_mask & 1024) = 1024
        ON CONFLICT (muting_permission_set_id, resource_type, resource_key) DO NOTHING;
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
