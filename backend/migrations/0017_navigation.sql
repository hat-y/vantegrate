-- T11a (L112, ADR-0001 D39): navigation metadata from the database (doc 03 `meta_apps`,
-- `meta_tabs`). An app groups tabs; a tab either renders a frontend component (`component_key`)
-- or is an object tab (`object_id`, Salesforce "object tab"), or both (a component that renders the
-- object). The core apps (Sellium, Arconte) are seeded in every tenant by the store with
-- `is_system = true`. Who sees what is decided by the API (T11b) from grants: `app.<slug>`,
-- `tab.<app>.<slug>` and object `read`. Apps and tabs are deactivated, never deleted by the app.

CREATE TABLE meta_apps (
    id         UUID PRIMARY KEY,
    tenant_id  UUID NOT NULL REFERENCES tenants (id),
    slug       TEXT NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{0,39}$'),
    label      TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
    icon       TEXT CHECK (icon IS NULL OR length(icon) BETWEEN 1 AND 80),
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_active  BOOLEAN NOT NULL DEFAULT true,
    is_system  BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    CONSTRAINT meta_apps_slug_unique UNIQUE (tenant_id, slug)
);

CREATE TABLE meta_tabs (
    id            UUID PRIMARY KEY,
    tenant_id     UUID NOT NULL REFERENCES tenants (id),
    app_id        UUID NOT NULL,
    slug          TEXT NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{0,39}$'),
    label         TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
    icon          TEXT CHECK (icon IS NULL OR length(icon) BETWEEN 1 AND 80),
    component_key TEXT CHECK (component_key IS NULL OR component_key ~ '^[A-Za-z][A-Za-z0-9]{0,79}$'),
    object_id     UUID,
    config        JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(config) = 'object'),
    sort_order    INTEGER NOT NULL DEFAULT 0,
    is_active     BOOLEAN NOT NULL DEFAULT true,
    is_system     BOOLEAN NOT NULL DEFAULT false,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    CONSTRAINT meta_tabs_slug_unique UNIQUE (tenant_id, app_id, slug),
    -- A tab renders something: a component, an object, or both.
    CHECK (component_key IS NOT NULL OR object_id IS NOT NULL),
    FOREIGN KEY (app_id, tenant_id) REFERENCES meta_apps (id, tenant_id) ON DELETE CASCADE,
    FOREIGN KEY (object_id, tenant_id) REFERENCES object_definitions (id, tenant_id)
);
CREATE INDEX meta_tabs_app_idx ON meta_tabs (tenant_id, app_id, sort_order);

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['meta_apps', 'meta_tabs'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('CREATE POLICY allow_all ON %I AS PERMISSIVE USING (true) WITH CHECK (true)', t);
        EXECUTE format(
            'CREATE POLICY tenant_isolation ON %I AS RESTRICTIVE '
            'USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) '
            'WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
    END LOOP;
END $$;

-- Minimum grants (S19): seeded and created (T11c), edited and deactivated, never deleted.
GRANT SELECT, INSERT ON meta_apps, meta_tabs TO vantegrate_app;
GRANT UPDATE (label, icon, sort_order, is_active, updated_at) ON meta_apps TO vantegrate_app;
GRANT UPDATE (label, icon, sort_order, is_active, updated_at, component_key, config)
    ON meta_tabs TO vantegrate_app;
