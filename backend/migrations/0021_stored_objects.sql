-- T37 (S31, ADR-0001 D43): metadata of objects kept in S3-compatible storage. The bytes live in
-- the bucket under `<tenant_id>/<module_key>/<uuidv7>`; this table says which tenant owns which
-- key, so routes (media first, T45) resolve an id inside the tenant transaction and never accept
-- a caller-supplied path. Rows are never deleted by the app role: `deleted_at` marks an object as
-- gone (the bucket copy is removed by the caller).

CREATE TABLE stored_objects (
    id           UUID PRIMARY KEY,
    tenant_id    UUID NOT NULL REFERENCES tenants (id),
    module_key   TEXT NOT NULL
        CONSTRAINT stored_objects_module_key_check
        CHECK (module_key IN ('sellium-orders', 'sellium-chat', 'assistant-runtime', 'arconte', 'media')),
    object_key   TEXT NOT NULL,
    content_type TEXT NOT NULL CHECK (length(content_type) BETWEEN 3 AND 255),
    size_bytes   BIGINT NOT NULL CHECK (size_bytes >= 0),
    sha256       TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    created_by   UUID,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    deleted_at   TIMESTAMPTZ,
    UNIQUE (tenant_id, object_key),
    -- Composite target for future references (e.g. product media) that must stay in the tenant.
    UNIQUE (id, tenant_id),
    CONSTRAINT stored_objects_key_prefix_check
        CHECK (object_key ~ ('^' || tenant_id::text || '/' || module_key || '/[0-9a-f-]{36}$')),
    FOREIGN KEY (created_by, tenant_id) REFERENCES users (id, tenant_id) ON DELETE SET NULL (created_by)
);
CREATE INDEX stored_objects_tenant_module_idx ON stored_objects (tenant_id, module_key, created_at);

ALTER TABLE stored_objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE stored_objects FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON stored_objects AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON stored_objects AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Minimum grants (S19): no DELETE; the only column the app role may change is deleted_at.
GRANT SELECT, INSERT ON stored_objects TO vantegrate_app;
GRANT UPDATE (deleted_at) ON stored_objects TO vantegrate_app;
