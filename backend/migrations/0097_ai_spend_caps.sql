-- Monthly caps of the AI spend (odd/tasks/setup-vantegrate-look.md, T26).
--
-- 1. The general cap stays in `ai_tenant_settings`; `monthly_budget_cents` admits NULL (no cap).
--    Saved values do not change and the default (US$ 50) still applies to who never saved.
-- 2. `ai_app_caps`: the optional cap of one application, on top of the general one. `vantios` is
--    VantiOS used outside Arconte and Sellium. No row is no cap; a cap of 0 allows nothing.
--
-- RLS + FORCE with the usual pair of policies. The app role reads, inserts, replaces the cap and
-- its audit columns, and deletes (removing the row is "no cap"). Identity never changes.
--
-- Additive: the previous API version ignores the table and keeps writing numbers.

ALTER TABLE ai_tenant_settings ALTER COLUMN monthly_budget_cents DROP NOT NULL;

CREATE TABLE ai_app_caps (
    tenant_id       UUID NOT NULL REFERENCES tenants (id),
    app             TEXT NOT NULL CHECK (app IN ('arconte', 'sellium', 'vantios')),
    cap_cents       INTEGER NOT NULL CHECK (cap_cents >= 0),
    warn_at_percent SMALLINT NOT NULL CHECK (warn_at_percent BETWEEN 1 AND 100),
    on_limit        TEXT NOT NULL CHECK (on_limit IN ('warn', 'pause')),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_by      UUID NOT NULL,
    PRIMARY KEY (tenant_id, app),
    FOREIGN KEY (updated_by, tenant_id) REFERENCES users (id, tenant_id)
);

ALTER TABLE ai_app_caps ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_app_caps FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON ai_app_caps AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON ai_app_caps AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, DELETE ON ai_app_caps TO vantegrate_app;
GRANT UPDATE (cap_cents, warn_at_percent, on_limit, updated_at, updated_by)
    ON ai_app_caps TO vantegrate_app;
