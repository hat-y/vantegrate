-- A blocked contact is the same identity as a conversation: (channel, session_key).
-- Incoming messages and replies stop while a row is active (`unblocked_at` is null).
-- Unblocking fills that timestamp; the row stays, so a later block is a new row.

CREATE TABLE chat_blocked_contacts (
    id            UUID PRIMARY KEY,
    tenant_id     UUID NOT NULL REFERENCES tenants (id),
    channel       TEXT NOT NULL CHECK (channel IN ('Whatsapp', 'Instagram', 'TikTok', 'Web')),
    session_key   VARCHAR(100) NOT NULL CHECK (session_key <> ''),
    display_name  VARCHAR(200),
    blocked_by    UUID,
    unblocked_by  UUID,
    unblocked_at  TIMESTAMPTZ,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (blocked_by, tenant_id) REFERENCES users (id, tenant_id)
        ON DELETE SET NULL (blocked_by),
    FOREIGN KEY (unblocked_by, tenant_id) REFERENCES users (id, tenant_id)
        ON DELETE SET NULL (unblocked_by)
);

CREATE UNIQUE INDEX chat_blocked_contacts_active_idx
    ON chat_blocked_contacts (tenant_id, channel, session_key)
    WHERE unblocked_at IS NULL;

ALTER TABLE chat_blocked_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_blocked_contacts FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON chat_blocked_contacts AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON chat_blocked_contacts AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT ON chat_blocked_contacts TO vantegrate_app;
GRANT UPDATE (unblocked_at, unblocked_by) ON chat_blocked_contacts TO vantegrate_app;
