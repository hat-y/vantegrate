-- T35 (S31, S29, ADR-0001 D41): per-tenant module licences. A module is a client product area
-- (Sellium orders, Sellium chat, assistant runtime, Arconte, media). Like a Salesforce licence or
-- feature, it is provisioned by the platform operator, never by a tenant administrator: the app
-- role can only READ `tenant_modules`; rows are written by the owner role (seed / provisioning).
-- An unlicensed module is invisible in the navigation and its API is refused (403
-- MODULE_NOT_LICENSED, the `RequireModule` guard). Navigation entries name the module they belong
-- to in `module_key` (NULL = core, always available); the app role may set it on INSERT only.

CREATE TABLE tenant_modules (
    tenant_id  UUID NOT NULL REFERENCES tenants (id),
    module_key TEXT NOT NULL
        CONSTRAINT tenant_modules_module_key_check
        CHECK (module_key IN ('sellium-orders', 'sellium-chat', 'assistant-runtime', 'arconte', 'media')),
    enabled_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, module_key)
);

ALTER TABLE tenant_modules ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_modules FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON tenant_modules AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON tenant_modules AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Minimum grants (S19): read only. A tenant cannot licence itself.
GRANT SELECT ON tenant_modules TO vantegrate_app;

-- Navigation entries that belong to a module (same list as above). The table-level INSERT grant of
-- 0017 already covers the new column; the column-level UPDATE grants do not, so it is immutable
-- for the app role.
ALTER TABLE meta_apps ADD COLUMN module_key TEXT
    CONSTRAINT meta_apps_module_key_check
    CHECK (module_key IS NULL OR module_key IN
        ('sellium-orders', 'sellium-chat', 'assistant-runtime', 'arconte', 'media'));
ALTER TABLE meta_tabs ADD COLUMN module_key TEXT
    CONSTRAINT meta_tabs_module_key_check
    CHECK (module_key IS NULL OR module_key IN
        ('sellium-orders', 'sellium-chat', 'assistant-runtime', 'arconte', 'media'));
