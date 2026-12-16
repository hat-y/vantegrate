-- Generalize `external_credentials` beyond OpenRouter so tenants can store any encrypted
-- external service credential (Bearer token, custom API key header, or Basic auth) under a
-- stable identifier (`provider`), with optional `base_url` and nullable `validated_at`.
-- Secrets remain AES-256-GCM ciphertext-only, RLS-protected, and write-only.

ALTER TABLE external_credentials
    DROP CONSTRAINT external_credentials_provider_check;

ALTER TABLE external_credentials
    ADD CONSTRAINT external_credentials_provider_check
        CHECK (provider ~ '^[a-z0-9][a-z0-9_-]{0,47}$'),
    ADD COLUMN auth_type TEXT NOT NULL DEFAULT 'bearer'
        CONSTRAINT external_credentials_auth_type_check
        CHECK (auth_type IN ('bearer', 'header', 'basic')),
    ADD COLUMN header_name TEXT
        CONSTRAINT external_credentials_header_name_check
        CHECK (header_name IS NULL OR header_name ~ '^[A-Za-z0-9-]{1,64}$'),
    ADD COLUMN username TEXT
        CONSTRAINT external_credentials_username_check
        CHECK (username IS NULL OR char_length(btrim(username)) BETWEEN 1 AND 128),
    ADD COLUMN base_url TEXT
        CONSTRAINT external_credentials_base_url_check
        CHECK (base_url IS NULL OR char_length(btrim(base_url)) BETWEEN 8 AND 255),
    ALTER COLUMN validated_at DROP NOT NULL;

ALTER TABLE external_credentials
    ADD CONSTRAINT external_credentials_auth_fields_check
        CHECK (
            (auth_type <> 'header' OR header_name IS NOT NULL)
            AND (auth_type <> 'basic' OR username IS NOT NULL)
        );

UPDATE external_credentials
SET base_url = 'https://openrouter.ai/api/v1'
WHERE provider = 'openrouter' AND base_url IS NULL;

GRANT UPDATE (auth_type, header_name, username, base_url)
    ON external_credentials TO vantegrate_app;
