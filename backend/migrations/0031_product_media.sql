-- T45 (S31, ADR-0001 D62): product images on object storage (T37). TS kept the bytes in a
-- `product_media` bytea column; here the bytes live in the S3-compatible bucket and this table
-- ties a stored object (0021 `stored_objects`, the tenant-scoped key and the byte metadata) to a
-- Product record, with the order of the images, an alt text and the image size.
--
-- Record binding (the T56 pattern, 0024): records are keyed by (id, tenant_id) and carry
-- `object_id`, so a plain (product_id, tenant_id) FK would accept ANY record of the tenant (a
-- Customer as "product"). Two composite FKs close that in the database: (product_id, tenant_id,
-- product_object_id) -> custom_object_records pins the stored object id to the record's own, and
-- (product_object_id, tenant_id, product_api_name) -> object_definitions with the api name CHECKed
-- to 'Product' makes that object the builtin Product. `api_name` is immutable for the app role
-- (0011), so the pin cannot drift. The same trick pins the stored object to module 'media'
-- (`stored_objects (id, tenant_id, module_key)` below): a chat or Arconte object cannot be
-- attached to a product.
--
-- Delete is soft: the app role may only UPDATE (deleted_at); the store soft-deletes the matching
-- stored_objects row in the same transaction (0021 grants that column).

ALTER TABLE stored_objects ADD CONSTRAINT stored_objects_id_tenant_module_key
    UNIQUE (id, tenant_id, module_key);

CREATE TABLE product_media (
    id                UUID PRIMARY KEY,
    tenant_id         UUID NOT NULL REFERENCES tenants (id),
    product_id        UUID NOT NULL,
    product_object_id UUID NOT NULL,
    product_api_name  TEXT NOT NULL DEFAULT 'Product' CHECK (product_api_name = 'Product'),
    stored_object_id  UUID NOT NULL,
    stored_module_key TEXT NOT NULL DEFAULT 'media' CHECK (stored_module_key = 'media'),
    -- Order of the images of one product (0 = first = the main image); assigned by the store under
    -- the product row lock and never reused, so a soft-deleted image leaves a gap.
    position          INTEGER NOT NULL CHECK (position >= 0),
    alt_text          TEXT CHECK (alt_text IS NULL OR char_length(alt_text) BETWEEN 1 AND 200),
    -- The sniffed type of the bytes (TS `product_media_mime_check`).
    content_type      TEXT NOT NULL
        CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif')),
    -- TS `product_media_size_check`: 1 byte ..= 5 MiB.
    size_bytes        BIGINT NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5242880),
    width             INTEGER NOT NULL CHECK (width > 0),
    height            INTEGER NOT NULL CHECK (height > 0),
    created_by        UUID,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    deleted_at        TIMESTAMPTZ,
    UNIQUE (stored_object_id),
    UNIQUE (tenant_id, product_id, position),
    FOREIGN KEY (product_id, tenant_id, product_object_id)
        REFERENCES custom_object_records (id, tenant_id, object_id),
    FOREIGN KEY (product_object_id, tenant_id, product_api_name)
        REFERENCES object_definitions (id, tenant_id, api_name),
    FOREIGN KEY (stored_object_id, tenant_id, stored_module_key)
        REFERENCES stored_objects (id, tenant_id, module_key),
    FOREIGN KEY (created_by, tenant_id) REFERENCES users (id, tenant_id) ON DELETE SET NULL (created_by)
);
-- The public catalog and the admin list read the live images of a few products at a time.
CREATE INDEX product_media_live_idx ON product_media (tenant_id, product_id, position)
    WHERE deleted_at IS NULL;

ALTER TABLE product_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_media FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON product_media AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON product_media AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Minimum grants (S19): no DELETE; the only column the app role may change is deleted_at.
GRANT SELECT, INSERT ON product_media TO vantegrate_app;
GRANT UPDATE (deleted_at) ON product_media TO vantegrate_app;
