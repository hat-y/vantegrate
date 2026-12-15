-- VantiOS attachments (vantios-knowledge S8, T7): files a person adds to a message (images, PDF,
-- Word, plain text / Markdown).
--
-- The bytes live in object storage under the tenant (`<tenant_id>/vantios/<uuidv7>`, module key
-- `vantios` already allowed by 0046) and `stored_objects` (0021) says which tenant owns which key.
-- `ai_attachments` ties one stored object to a conversation:
--
-- * `message_id` is NULL while the file is only uploaded (the chip over the composer) and is set
--   when the message that carries it is sent. A file can belong to ONE message: it is linked once.
-- * Composite foreign keys keep every reference inside the tenant (thread, message, user and the
--   stored object, which is also pinned to module `vantios`: a chat or Arconte object cannot be
--   attached here).
-- * Like every other child of a conversation it is removed with it: ON DELETE CASCADE on the
--   thread and on the message, so the retention job (0052) deletes it with the conversation. The
--   job also soft-deletes the stored object and removes the bucket copy.
-- * RLS + FORCE with the usual pair of policies. The app role may SELECT, INSERT, link a file to
--   its message (UPDATE (message_id)) and DELETE a file that was never sent (the API only does
--   that for a pending file of its owner).

CREATE TABLE ai_attachments (
    id                UUID PRIMARY KEY,
    tenant_id         UUID NOT NULL REFERENCES tenants (id),
    thread_id         UUID NOT NULL,
    message_id        UUID,
    user_id           UUID NOT NULL,
    stored_object_id  UUID NOT NULL,
    stored_module_key TEXT NOT NULL DEFAULT 'vantios' CHECK (stored_module_key = 'vantios'),
    file_name         TEXT NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 200),
    kind              TEXT NOT NULL CHECK (kind IN ('image', 'pdf', 'docx', 'text')),
    content_type      TEXT NOT NULL CHECK (content_type IN (
        'image/png', 'image/jpeg', 'image/webp', 'application/pdf',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'text/plain', 'text/markdown'
    )),
    size_bytes        BIGINT NOT NULL CHECK (size_bytes > 0),
    created_at        TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (stored_object_id),
    FOREIGN KEY (thread_id, tenant_id) REFERENCES ai_threads (id, tenant_id) ON DELETE CASCADE,
    FOREIGN KEY (message_id, tenant_id) REFERENCES ai_messages (id, tenant_id) ON DELETE CASCADE,
    FOREIGN KEY (user_id, tenant_id) REFERENCES users (id, tenant_id),
    FOREIGN KEY (stored_object_id, tenant_id, stored_module_key)
        REFERENCES stored_objects (id, tenant_id, module_key)
);

CREATE INDEX ai_attachments_thread_idx ON ai_attachments (tenant_id, thread_id);
CREATE INDEX ai_attachments_message_idx ON ai_attachments (tenant_id, message_id)
    WHERE message_id IS NOT NULL;

ALTER TABLE ai_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_attachments FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON ai_attachments AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON ai_attachments AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, DELETE ON ai_attachments TO vantegrate_app;
GRANT UPDATE (message_id) ON ai_attachments TO vantegrate_app;
