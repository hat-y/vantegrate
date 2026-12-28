-- S32: web chat channels. A line of provider `web` is a chat the company shows on its own sites: its
-- `external_line_id` is a public key the server makes (not a secret), it holds no credential, and it
-- may appear only on the hosts of `channel_line_sites`. Web lines of the Meta provider created
-- before this migration keep it and stay as they were. A web line may have its own colour
-- (`accent_color`); without one the chat uses the platform's.
SET LOCAL lock_timeout = '5s';

ALTER TABLE channel_lines
    DROP CONSTRAINT channel_lines_provider_check,
    ADD CONSTRAINT channel_lines_provider_check CHECK (provider IN ('meta_cloud', 'web')),
    ADD CONSTRAINT channel_lines_web_check CHECK (
        provider <> 'web' OR (channel = 'Web' AND account_id IS NULL
            AND access_token_credential IS NULL AND app_secret_credential IS NULL));

ALTER TABLE channel_lines
    ADD COLUMN accent_color TEXT,
    ADD CONSTRAINT channel_lines_accent_color_check CHECK (
        accent_color IS NULL OR (provider = 'web' AND accent_color ~ '^#[0-9a-f]{6}$'));
GRANT UPDATE (accent_color) ON channel_lines TO vantegrate_app;

-- Bare lower-case host names: they are written into a `frame-ancestors` policy.
CREATE TABLE channel_line_sites (
    tenant_id  UUID NOT NULL REFERENCES tenants (id),
    line_id    UUID NOT NULL,
    host       TEXT NOT NULL CHECK (length(host) <= 253
                   AND host ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (line_id, host),
    CONSTRAINT channel_line_sites_line_fk FOREIGN KEY (line_id, tenant_id)
        REFERENCES channel_lines (id, tenant_id) ON DELETE CASCADE
);

ALTER TABLE channel_line_sites ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_line_sites FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON channel_line_sites AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON channel_line_sites AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, DELETE ON channel_line_sites TO vantegrate_app;
