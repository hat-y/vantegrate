-- Up to three models in one test of the Laboratory, and which cases it reads
-- (odd/tasks/laboratorio.md, L6a, S35-S42).
--
-- Additive: the previous API version inserts without the new columns and reads none of them, so a
-- stored test is, by the defaults, a test of one model over a whole group.
--
-- `lab_tests`: `tried_model` stays the first model and `more_models` holds the second and third.
-- `picked` says the cases were not a whole group (`case_group` then means nothing), and `from_test`
-- the test they failed in.
-- `lab_trials`: `candidate` says which of the models tried reads; the readings of the one in use
-- are shared by all of them. `file_since` marks a reading that waited for its file: the oldest of a
-- test is when its storage stopped giving files, and all are cleared when it gives one.

ALTER TABLE lab_tests
    ADD COLUMN more_models TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(more_models) <= 2),
    ADD COLUMN picked TEXT CHECK (picked IN ('failed', 'chosen')),
    ADD COLUMN from_test UUID,
    ADD CONSTRAINT lab_tests_from_test_fkey
        FOREIGN KEY (from_test, tenant_id) REFERENCES lab_tests (id, tenant_id),
    ADD CONSTRAINT lab_tests_from_test_check
        CHECK ((picked IS NOT DISTINCT FROM 'failed') = (from_test IS NOT NULL));

ALTER TABLE lab_trials
    ADD COLUMN candidate SMALLINT NOT NULL DEFAULT 0 CHECK (candidate BETWEEN 0 AND 2),
    ADD COLUMN file_since TIMESTAMPTZ,
    ADD CONSTRAINT lab_trials_in_use_check CHECK (tried OR candidate = 0),
    DROP CONSTRAINT lab_trials_tenant_id_test_id_tried_case_id_number_key,
    ADD CONSTRAINT lab_trials_one_reading
        UNIQUE (tenant_id, test_id, tried, candidate, case_id, number);

GRANT UPDATE (file_since) ON lab_trials TO vantegrate_app;
