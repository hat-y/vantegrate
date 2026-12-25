-- Who the chat assistant is in a company and what one conversation of it may write
-- (odd/tasks/setup-vantegrate-look.md, S23, T28b5). Additive and nullable: the previous API version
-- neither reads nor writes any of it, and its INSERTs keep working. Both tables already have RLS.

-- In whose name the assistant loads customers and orders, and which published assistant attends.
-- NULL is «nobody chosen» / «the latest published».
ALTER TABLE tenant_settings
    ADD COLUMN assistant_user_id UUID,
    ADD COLUMN assistant_bot_id TEXT CHECK (char_length(assistant_bot_id) BETWEEN 1 AND 200),
    ADD CONSTRAINT tenant_settings_assistant_user_fkey
        FOREIGN KEY (assistant_user_id, tenant_id) REFERENCES users (id, tenant_id)
        ON DELETE SET NULL (assistant_user_id);
GRANT UPDATE (assistant_user_id, assistant_bot_id) ON tenant_settings TO vantegrate_app;

-- The one customer resolved in a conversation, and the turn in which the assistant itself handed it
-- to a person (that turn's answer is still sent).
ALTER TABLE console_conversations
    ADD COLUMN agent_customer_id UUID,
    ADD COLUMN agent_handover_turn UUID;
GRANT UPDATE (agent_customer_id, agent_handover_turn) ON console_conversations TO vantegrate_app;
