-- T59 (S34, ADR-0001 D51): per-tenant settings. The first setting is the default currency (ARS or
-- USD, no exchange-rate conversion): a Product created without `currency` takes it. One row per
-- tenant, created on the first change; a tenant without a row has the default ARS (the same value
-- the builtin Product `currency` field declared before this table existed, so nothing changes
-- until an administrator chooses). The app role can read, create the row and change the currency
-- (and the timestamp): `tenant_id` is immutable and nothing is ever deleted.

CREATE TABLE tenant_settings (
    tenant_id        UUID PRIMARY KEY REFERENCES tenants (id),
    default_currency TEXT NOT NULL DEFAULT 'ARS'
        CONSTRAINT tenant_settings_default_currency_check
        CHECK (default_currency IN ('ARS', 'USD')),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE tenant_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON tenant_settings AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON tenant_settings AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Minimum grants (S19).
GRANT SELECT, INSERT ON tenant_settings TO vantegrate_app;
GRANT UPDATE (default_currency, updated_at) ON tenant_settings TO vantegrate_app;
