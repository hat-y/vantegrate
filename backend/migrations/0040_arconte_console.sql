-- T11 (arconte-os, S4, L11): the Arconte console. A document that arrived by WhatsApp is linked to
-- the conversation it came in, and Arconte's automatic reply is a message of that conversation.
--
-- Numbered 0040 on purpose: another branch also adds a 0035, so this one stays clear of that range.

-- Conversation the document arrived in (null for uploads). Tenant-safe: the composite FK makes a
-- document unable to point at another tenant's conversation. Conversations are soft-deleted; a
-- hard delete only clears the link.
ALTER TABLE arconte_documents ADD COLUMN conversation_id UUID;
ALTER TABLE arconte_documents ADD CONSTRAINT arconte_documents_conversation_fk
    FOREIGN KEY (conversation_id, tenant_id) REFERENCES console_conversations (id, tenant_id)
    ON DELETE SET NULL (conversation_id);
CREATE INDEX arconte_documents_conversation_idx ON arconte_documents (tenant_id, conversation_id)
    WHERE conversation_id IS NOT NULL AND deleted_at IS NULL;

-- The automatic reply is sent once per document, even if it is read again.
ALTER TABLE arconte_documents ADD COLUMN reply_queued_at TIMESTAMPTZ;

-- One document per (channel, source reference): `<conversation id>:<message id>` for WhatsApp.
CREATE UNIQUE INDEX arconte_documents_source_reference_key
    ON arconte_documents (tenant_id, source, source_reference) WHERE source_reference IS NOT NULL;

-- Arconte's own messages in a conversation thread.
ALTER TABLE console_messages DROP CONSTRAINT console_messages_source_check;
ALTER TABLE console_messages ADD CONSTRAINT console_messages_source_check
    CHECK (source IN ('channel', 'bot', 'human', 'system', 'arconte'));
