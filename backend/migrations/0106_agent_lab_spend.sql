-- What the Laboratory spends, apart from the company's (odd/tasks/laboratorio.md, L2).
--
-- 1. New source `lab_test`: a test of the Laboratory. Its row is in the ledger like every AI
--    spend, with `spend_app` = the application of the agent under test.
-- 2. `lab_rows_apart`: no query sees those rows unless it sets `app.ai_lab` = 'on' in its
--    transaction. Every figure and every cap of the company sums this table in its own query; hidden
--    here, none of them (nor one written later) can count a test. Only `lab_month` turns it on.
-- 3. `lab_settings`: the monthly cap of the tests, when to warn and which key pays. No row is the
--    default of the code. `credential` names a row of `external_credentials` and is not a foreign
--    key on purpose: a deleted one must be told, never replaced by another key.
--
-- Additive: the previous API version writes no `lab_test` and ignores the new table.

ALTER TABLE ai_usage_ledger DROP CONSTRAINT ai_usage_ledger_source_check;
ALTER TABLE ai_usage_ledger ADD CONSTRAINT ai_usage_ledger_source_check
    CHECK (source IN (
        'chat_web', 'chat_desktop', 'chat_mobile', 'event_batch', 'ocr', 'voice', 'playground',
        'embedding', 'arconte_read', 'arconte_test', 'chat_bot', 'chat_summary', 'assistant_test',
        'lab_test'
    ));

CREATE POLICY lab_rows_apart ON ai_usage_ledger AS RESTRICTIVE FOR SELECT
    USING (source <> 'lab_test' OR current_setting('app.ai_lab', true) = 'on');

CREATE TABLE lab_settings (
    tenant_id         UUID PRIMARY KEY REFERENCES tenants (id),
    monthly_cap_cents INTEGER NOT NULL CHECK (monthly_cap_cents BETWEEN 0 AND 1000000),
    warn_at_percent   SMALLINT NOT NULL CHECK (warn_at_percent BETWEEN 1 AND 100),
    credential        TEXT CHECK (char_length(credential) BETWEEN 1 AND 48),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_by        UUID NOT NULL,
    FOREIGN KEY (updated_by, tenant_id) REFERENCES users (id, tenant_id)
);

ALTER TABLE lab_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE lab_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON lab_settings AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON lab_settings AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT ON lab_settings TO vantegrate_app;
GRANT UPDATE (monthly_cap_cents, warn_at_percent, credential, updated_at, updated_by)
    ON lab_settings TO vantegrate_app;
