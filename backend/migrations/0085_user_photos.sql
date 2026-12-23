-- The photo of a person (setup-vantegrate-look T14, S13, S19f), kept like the company logo (0072):
-- the bytes in the database, tenant-isolated by RLS, served with the SHA-256 as version. Only PNG,
-- JPEG and WebP, up to 5 MiB, without metadata (the API removes it before storing). One row per
-- person; deleting the person deletes it, deactivating keeps it.

CREATE TABLE user_photos (
    user_id      UUID PRIMARY KEY,
    tenant_id    UUID NOT NULL REFERENCES tenants (id),
    content_type TEXT NOT NULL
        CONSTRAINT user_photos_content_type_check
        CHECK (content_type IN ('image/png', 'image/jpeg', 'image/webp')),
    bytes        BYTEA NOT NULL
        CONSTRAINT user_photos_bytes_check
        CHECK (octet_length(bytes) BETWEEN 1 AND 5242880),
    sha256       TEXT NOT NULL
        CONSTRAINT user_photos_sha256_check
        CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    width        INTEGER NOT NULL
        CONSTRAINT user_photos_width_check CHECK (width BETWEEN 1 AND 4096),
    height       INTEGER NOT NULL
        CONSTRAINT user_photos_height_check CHECK (height BETWEEN 1 AND 4096),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    FOREIGN KEY (user_id, tenant_id) REFERENCES users (id, tenant_id) ON DELETE CASCADE
);

ALTER TABLE user_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_photos FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON user_photos AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON user_photos AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, DELETE ON user_photos TO vantegrate_app;
GRANT UPDATE (content_type, bytes, sha256, width, height, updated_at)
    ON user_photos TO vantegrate_app;
