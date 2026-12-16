-- Company profile settings and tenant brand logo for Setup -> Empresa and branded login.
-- Extends `tenant_settings` with company identity, contact, and timezone fields, and adds an
-- RLS-protected `tenant_brand_logos` table for PNG/JPEG/WebP logo bytes (max 2 MiB) served
-- publicly on the tenant's login host with content-addressed cache busting (`sha256`).

ALTER TABLE tenant_settings
    ADD COLUMN display_name TEXT
        CONSTRAINT tenant_settings_display_name_check
        CHECK (display_name IS NULL OR length(btrim(display_name)) BETWEEN 1 AND 80),
    ADD COLUMN legal_name TEXT
        CONSTRAINT tenant_settings_legal_name_check
        CHECK (legal_name IS NULL OR length(btrim(legal_name)) BETWEEN 1 AND 120),
    ADD COLUMN tax_id TEXT
        CONSTRAINT tenant_settings_tax_id_check
        CHECK (tax_id IS NULL OR length(btrim(tax_id)) BETWEEN 1 AND 40),
    ADD COLUMN support_email TEXT
        CONSTRAINT tenant_settings_support_email_check
        CHECK (support_email IS NULL OR length(btrim(support_email)) BETWEEN 3 AND 254),
    ADD COLUMN website TEXT
        CONSTRAINT tenant_settings_website_check
        CHECK (website IS NULL OR length(btrim(website)) BETWEEN 4 AND 255),
    ADD COLUMN timezone TEXT NOT NULL DEFAULT 'America/Argentina/Buenos_Aires'
        CONSTRAINT tenant_settings_timezone_check
        CHECK (length(timezone) BETWEEN 1 AND 64);

GRANT UPDATE (
    display_name,
    legal_name,
    tax_id,
    support_email,
    website,
    timezone
) ON tenant_settings TO vantegrate_app;

CREATE TABLE tenant_brand_logos (
    tenant_id    UUID PRIMARY KEY REFERENCES tenants (id),
    content_type TEXT NOT NULL
        CONSTRAINT tenant_brand_logos_content_type_check
        CHECK (content_type IN ('image/png', 'image/jpeg', 'image/webp')),
    bytes        BYTEA NOT NULL
        CONSTRAINT tenant_brand_logos_bytes_check
        CHECK (octet_length(bytes) BETWEEN 1 AND 2097152),
    sha256       TEXT NOT NULL
        CONSTRAINT tenant_brand_logos_sha256_check
        CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    width        INTEGER NOT NULL
        CONSTRAINT tenant_brand_logos_width_check
        CHECK (width BETWEEN 1 AND 4096),
    height       INTEGER NOT NULL
        CONSTRAINT tenant_brand_logos_height_check
        CHECK (height BETWEEN 1 AND 4096),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE tenant_brand_logos ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_brand_logos FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON tenant_brand_logos AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON tenant_brand_logos AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, DELETE ON tenant_brand_logos TO vantegrate_app;
GRANT UPDATE (content_type, bytes, sha256, width, height, updated_at)
    ON tenant_brand_logos TO vantegrate_app;
