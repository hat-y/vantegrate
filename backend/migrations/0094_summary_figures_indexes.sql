-- Indexes for the month figures of the summaries (odd/tasks/setup-vantegrate-look.md, T15).
-- Indexes only: no table, column or grant changes.

-- Chats of the month: what customers wrote, by instant.
CREATE INDEX console_messages_inbound_month_idx
    ON console_messages (tenant_id, sent_date) INCLUDE (conversation_id)
    WHERE is_inbound AND deleted_at IS NULL;

-- Chats closed in the month that are still closed.
CREATE INDEX console_conversations_closed_month_idx
    ON console_conversations (tenant_id, closed_at)
    WHERE is_closed AND deleted_at IS NULL;

-- VantiOS conversations in which someone wrote, by instant.
CREATE INDEX ai_messages_user_month_idx
    ON ai_messages (tenant_id, created_at) INCLUDE (thread_id)
    WHERE role = 'user';
