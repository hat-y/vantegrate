-- The tests of the Laboratory (odd/tasks/laboratorio.md, L5b): the model in use against another one.
--
-- `lab_tests`: one test, with the copy of what it was started with (`settings`) and, once it ends,
-- its verdict and result. One running test per company.
-- `lab_test_cases`: the copy of each case as it was, keyed by test and case. Changing or deleting
-- the case afterwards does not touch it.
-- `lab_trials`: one reading of a case by one version. It is `running` (and committed) before the
-- model is called, so a reading is never called twice.
--
-- `lab_settings` gains the most one test may cost and the quality it accepts to risk, with
-- defaults: the previous API version inserts without them and its updates leave them alone.

ALTER TABLE lab_settings
    ADD COLUMN max_test_cents INTEGER NOT NULL DEFAULT 500
        CHECK (max_test_cents BETWEEN 10 AND 100000),
    ADD COLUMN margin_points SMALLINT NOT NULL DEFAULT 10
        CHECK (margin_points BETWEEN 1 AND 20);
GRANT UPDATE (max_test_cents, margin_points) ON lab_settings TO vantegrate_app;

-- So that a copy of a case can point to it inside its company.
ALTER TABLE lab_cases ADD CONSTRAINT lab_cases_id_tenant_key UNIQUE (id, tenant_id);

CREATE TABLE lab_tests (
    id                UUID PRIMARY KEY,
    tenant_id         UUID NOT NULL REFERENCES tenants (id),
    used_model        TEXT NOT NULL,
    tried_model       TEXT NOT NULL,
    case_group        TEXT NOT NULL CHECK (case_group IN ('improve', 'reserved')),
    max_cost_cents    INTEGER NOT NULL CHECK (max_cost_cents BETWEEN 10 AND 100000),
    settings          JSONB NOT NULL CHECK (jsonb_typeof(settings) = 'object'),
    status            TEXT NOT NULL DEFAULT 'running'
        CHECK (status IN ('running', 'finished', 'stopped', 'cap-reached')),
    stop_requested_at TIMESTAMPTZ,
    verdict           TEXT CHECK (verdict IN ('better', 'worse', 'no-difference', 'undecided')),
    reason            TEXT,
    result            JSONB CHECK (jsonb_typeof(result) = 'object'),
    created_by        UUID NOT NULL,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    finished_at       TIMESTAMPTZ,
    UNIQUE (id, tenant_id),
    CHECK ((status = 'running') = (verdict IS NULL)
        AND (verdict IS NULL) = (reason IS NULL)
        AND (verdict IS NULL) = (result IS NULL)
        AND (verdict IS NULL) = (finished_at IS NULL)),
    FOREIGN KEY (created_by, tenant_id) REFERENCES users (id, tenant_id)
);
CREATE UNIQUE INDEX lab_tests_one_running ON lab_tests (tenant_id) WHERE status = 'running';
CREATE INDEX lab_tests_list_idx ON lab_tests (tenant_id, created_at DESC, id DESC);

CREATE TABLE lab_test_cases (
    tenant_id     UUID NOT NULL REFERENCES tenants (id),
    test_id       UUID NOT NULL,
    case_id       UUID NOT NULL,
    position      INTEGER NOT NULL,
    -- What groups the copies of an invoice.
    invoice       TEXT NOT NULL,
    severe        BOOLEAN NOT NULL,
    fields        JSONB NOT NULL CHECK (jsonb_typeof(fields) = 'object'),
    lines         JSONB NOT NULL CHECK (jsonb_typeof(lines) = 'array'),
    object_id     UUID NOT NULL,
    file_name     TEXT NOT NULL,
    content_type  TEXT NOT NULL,
    -- The fiscal code of the file, read once; `fiscal_status` NULL = not looked for yet.
    fiscal_status TEXT,
    fiscal_codes  JSONB,
    PRIMARY KEY (tenant_id, test_id, case_id),
    FOREIGN KEY (test_id, tenant_id) REFERENCES lab_tests (id, tenant_id),
    FOREIGN KEY (case_id, tenant_id) REFERENCES lab_cases (id, tenant_id),
    FOREIGN KEY (object_id, tenant_id) REFERENCES stored_objects (id, tenant_id)
);

CREATE TABLE lab_trials (
    id             UUID PRIMARY KEY,
    tenant_id      UUID NOT NULL REFERENCES tenants (id),
    test_id        UUID NOT NULL,
    case_id        UUID NOT NULL,
    -- FALSE = the model in use, TRUE = the one tried.
    tried          BOOLEAN NOT NULL,
    -- From 1; past 3 it is a confirmation.
    number         INTEGER NOT NULL CHECK (number >= 1),
    state          TEXT NOT NULL DEFAULT 'pending'
        CHECK (state IN ('pending', 'running', 'done', 'failed')),
    -- Calls that were refused without being charged.
    refusals       SMALLINT NOT NULL DEFAULT 0,
    not_before     TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    -- The grade of a `done` reading.
    passed         BOOLEAN,
    serious        BOOLEAN,
    silent         BOOLEAN,
    sent_to_review BOOLEAN,
    failed         JSONB CHECK (jsonb_typeof(failed) = 'array'),
    fields         JSONB CHECK (jsonb_typeof(fields) = 'array'),
    lines          JSONB CHECK (jsonb_typeof(lines) = 'array'),
    error          TEXT,
    provider       TEXT,
    latency_ms     INTEGER,
    -- It has a row in the ledger; a charged reading without a cost is an unknown cost.
    charged        BOOLEAN NOT NULL DEFAULT FALSE,
    cost_micro_usd BIGINT,
    UNIQUE (tenant_id, test_id, tried, case_id, number),
    FOREIGN KEY (tenant_id, test_id, case_id)
        REFERENCES lab_test_cases (tenant_id, test_id, case_id)
);
CREATE INDEX lab_trials_state_idx ON lab_trials (tenant_id, test_id, state);

ALTER TABLE lab_tests ENABLE ROW LEVEL SECURITY;
ALTER TABLE lab_tests FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON lab_tests AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON lab_tests AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE lab_test_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE lab_test_cases FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON lab_test_cases AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON lab_test_cases AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE lab_trials ENABLE ROW LEVEL SECURITY;
ALTER TABLE lab_trials FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON lab_trials AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON lab_trials AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT ON lab_tests, lab_test_cases, lab_trials TO vantegrate_app;
GRANT UPDATE (status, stop_requested_at, verdict, reason, result, finished_at)
    ON lab_tests TO vantegrate_app;
GRANT UPDATE (fiscal_status, fiscal_codes) ON lab_test_cases TO vantegrate_app;
GRANT UPDATE (state, refusals, not_before, passed, serious, silent, sent_to_review, failed, fields,
    lines, error, provider, latency_ms, charged, cost_micro_usd) ON lab_trials TO vantegrate_app;
