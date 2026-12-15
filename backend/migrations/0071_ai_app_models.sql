-- VantiOS model per app (S13 of vantios-knowledge): a tenant may choose the standard and the light
-- model that VantiOS uses inside one app (Arconte, Sellium). Without a row for the app the models of
-- `ai_tenant_settings` (Consumo y topes) apply; the budget degrade/pause rules are unchanged (the
-- light model of the app answers when degrading). Model ids are not secrets, so they are plain text
-- like the tenant's own models.
--
-- RLS + FORCE with the usual pair of policies. The app role reads, inserts, replaces the two models
-- and the audit columns, and deletes (removing the row is "back to the one of Consumo y topes").
-- Identity (tenant, app) never changes. The grant `tool.vantios-models:execute` (0053) already
-- exists and covers these routes: nothing to backfill.

CREATE TABLE ai_app_models (
    tenant_id      UUID NOT NULL REFERENCES tenants (id),
    app            TEXT NOT NULL CHECK (app IN ('arconte', 'sellium')),
    standard_model TEXT NOT NULL CHECK (char_length(standard_model) BETWEEN 1 AND 200),
    light_model    TEXT NOT NULL CHECK (char_length(light_model) BETWEEN 1 AND 200),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_by     UUID NOT NULL,
    PRIMARY KEY (tenant_id, app),
    FOREIGN KEY (updated_by, tenant_id) REFERENCES users (id, tenant_id)
);

ALTER TABLE ai_app_models ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_app_models FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON ai_app_models AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON ai_app_models AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, DELETE ON ai_app_models TO vantegrate_app;
GRANT UPDATE (standard_model, light_model, updated_at, updated_by) ON ai_app_models TO vantegrate_app;
