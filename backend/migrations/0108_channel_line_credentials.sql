-- S27: each line keeps its WhatsApp account (WABA) id and which external credentials it uses as
-- access token and app secret. NULL = the company's `meta_cloud_access_token` /
-- `meta_cloud_app_secret`, as before. Only the key of a credential is stored; the composite foreign
-- key keeps it inside the line's tenant and refuses to remove a credential a line still names.
ALTER TABLE channel_lines
    ADD COLUMN account_id TEXT CHECK (account_id ~ '^[0-9]{1,32}$'),
    ADD COLUMN access_token_credential TEXT,
    ADD COLUMN app_secret_credential TEXT,
    ADD CONSTRAINT channel_lines_access_token_credential_fk
        FOREIGN KEY (tenant_id, access_token_credential)
        REFERENCES external_credentials (tenant_id, provider),
    ADD CONSTRAINT channel_lines_app_secret_credential_fk
        FOREIGN KEY (tenant_id, app_secret_credential)
        REFERENCES external_credentials (tenant_id, provider);

GRANT UPDATE (account_id, access_token_credential, app_secret_credential)
    ON channel_lines TO vantegrate_app;
