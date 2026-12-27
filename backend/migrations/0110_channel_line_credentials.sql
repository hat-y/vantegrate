-- S27: each line keeps its WhatsApp account (WABA) id and which external credentials it uses as
-- access token and app secret. NULL = the company's `meta_cloud_access_token` /
-- `meta_cloud_app_secret`, as before. Only the key of a credential is stored; the composite foreign
-- key keeps it inside the line's tenant and refuses to remove a credential a line still names.
-- As in 0113: a long transaction makes this fail and run again, never queue the chat behind it.
SET LOCAL lock_timeout = '5s';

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

-- S28: a queued reply keeps the line it was written for, so the customer writing to another number
-- later changes neither where it leaves from nor which status events apply to it. NULL = queued
-- before this migration, or with no line to record. Written once: no UPDATE grant. NOT VALID: the
-- column is all NULL, so there is nothing to scan and new rows are still checked.
ALTER TABLE chat_outbound_messages
    ADD COLUMN channel_line_id UUID,
    ADD CONSTRAINT chat_outbound_messages_line_fk
        FOREIGN KEY (channel_line_id, tenant_id) REFERENCES channel_lines (id, tenant_id)
        ON DELETE SET NULL (channel_line_id) NOT VALID;
