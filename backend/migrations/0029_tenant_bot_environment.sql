-- T70 (S41, ADR-0001 D57): the per-tenant `entorno` the dapsa n8n parent flow receives on every bot
-- call. Lower-case letters, digits, '-' and '_' (1..32 chars); a tenant without a row, or that never
-- chose, has 'prod'. The app role may change it (the row already exists with the T59 grants).

ALTER TABLE tenant_settings
    ADD COLUMN bot_environment TEXT NOT NULL DEFAULT 'prod'
        CONSTRAINT tenant_settings_bot_environment_check
        CHECK (bot_environment ~ '^[a-z0-9_-]{1,32}$');

GRANT UPDATE (bot_environment) ON tenant_settings TO vantegrate_app;
