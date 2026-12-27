-- Canales (S31): `tool.sellium-channels:execute` (execute, 1024) to see and change the channels of
-- the company, on top of `setup:manage`; and the line each customer message arrived through, which
-- the figures of a channel are counted from.
--
-- It also adds the mark of a connection left unconfirmed, which the page keeps saying.
--
-- Locks: every statement runs in one transaction and each lock is held until the commit. All three
-- tables are locked first, in the order the inbound webhook writes them (the chat, its message,
-- the line), so a message arriving meanwhile waits instead of deadlocking with the migration. The
-- outbound dispatcher reads messages before chats, so it can still deadlock with this lock:
-- Postgres then aborts one of the two, and either the dispatcher does its round again on the next
-- one or the migration fails and is run again.
-- `lock_timeout` keeps a long transaction from queueing the whole chat behind this one: the
-- migration fails instead and is run again. Neither ADD COLUMN rewrites a table. The constraint is
-- NOT VALID: the column is all NULL, so there is nothing to scan and new rows are still checked.
-- Each index reads its whole table once: the time of the migration is two scans (messages,
-- conversations), during which the chat waits.
SET LOCAL lock_timeout = '5s';
LOCK TABLE console_conversations, console_messages, channel_lines IN ACCESS EXCLUSIVE MODE;

-- A change Meta neither answered nor showed when read back: the line receives, not proven.
ALTER TABLE channel_lines ADD COLUMN connection_unconfirmed BOOLEAN NOT NULL DEFAULT FALSE;
GRANT UPDATE (connection_unconfirmed) ON channel_lines TO vantegrate_app;

-- The line the message arrived through. NULL = stored before this migration, or a message that did
-- not come through a line: it counts for the line of its chat. Written once, by the webhook.
ALTER TABLE console_messages
    ADD COLUMN channel_line_id UUID,
    ADD CONSTRAINT console_messages_line_fk
        FOREIGN KEY (channel_line_id, tenant_id) REFERENCES channel_lines (id, tenant_id)
        ON DELETE SET NULL (channel_line_id) NOT VALID;
GRANT UPDATE (channel_line_id) ON console_messages TO vantegrate_app;

-- The latest customer messages of a line.
CREATE INDEX console_messages_line_inbound_idx
    ON console_messages (tenant_id, channel_line_id, sent_date DESC, id DESC)
    WHERE is_inbound AND deleted_at IS NULL AND channel_line_id IS NOT NULL;
-- The chats of a line, newest first (for the messages with no line of their own).
CREATE INDEX console_conversations_line_idx
    ON console_conversations (tenant_id, channel_line_id, last_message_date DESC)
    WHERE deleted_at IS NULL AND channel_line_id IS NOT NULL;

-- Who managed channels with `setup:manage` keeps doing it (as 0082), and «Administrador del
-- sistema» holds every tool. Idempotent, one tenant at a time.

-- @backfill
DO $$
DECLARE
    t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        INSERT INTO permission_set_grants
            (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), s.tenant_id, s.id, 'tool', 'sellium-channels', 1024
        FROM permission_sets s
        WHERE s.tenant_id = t AND EXISTS (
            SELECT 1 FROM permission_set_grants m
            WHERE m.permission_set_id = s.id AND m.tenant_id = s.tenant_id
              AND m.resource_type = 'setup' AND m.resource_key = 'setup'
              AND (m.actions_mask & 512) = 512)
        ON CONFLICT (permission_set_id, resource_type, resource_key) DO NOTHING;
        PERFORM grant_system_administrator(
            t, ARRAY['sellium-channels'], ARRAY[]::text[], true);
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
