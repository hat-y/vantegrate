-- T60 (S2, S35, ADR-0001 D52): storage of the chat console. TS (braviktools-back
-- db/schema.stage2.ts:108-206) kept bigserial ids, one global set of rows, nullable
-- `phone_number`/`subscriber_id` session keys WITHOUT a unique index (two concurrent first
-- messages of one visitor created two conversations) and a global `external_id` unique. Here every
-- table is tenant-scoped, UUIDv7 keyed, keyed by composite (id, tenant_id) so children cannot
-- point at another tenant's parent, and the session of a conversation is unique per
-- (tenant, channel). The legacy `chat_messages` table and the unused console routes are not
-- ported (S35).

-- Folders are archived, never deleted (TS has no delete route), so the app role cannot DELETE.
CREATE TABLE chat_folders (
    id          UUID PRIMARY KEY,
    tenant_id   UUID NOT NULL REFERENCES tenants (id),
    key         VARCHAR(64) NOT NULL CHECK (key <> ''),
    label       VARCHAR(120) NOT NULL CHECK (label <> ''),
    sort_order  INTEGER NOT NULL DEFAULT 0,
    archived_at TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (tenant_id, key),
    UNIQUE (id, tenant_id)
);
CREATE INDEX chat_folders_sort_idx ON chat_folders (tenant_id, sort_order, id);

-- Auto-filing rules: all non-null `match_*` columns must equal the conversation's value; the
-- highest priority wins (folders.service.ts:122-130). TS deletes rules (deleteFolderRule), so the
-- app role may DELETE here.
CREATE TABLE chat_folder_rules (
    id                UUID PRIMARY KEY,
    tenant_id         UUID NOT NULL REFERENCES tenants (id),
    folder_id         UUID NOT NULL,
    name              VARCHAR(120) NOT NULL CHECK (name <> ''),
    match_channel     TEXT CHECK (match_channel IN ('Whatsapp', 'Instagram', 'TikTok', 'Web')),
    match_needs_human BOOLEAN,
    match_is_hitl     BOOLEAN,
    match_is_closed   BOOLEAN,
    enabled           BOOLEAN NOT NULL DEFAULT true,
    priority          INTEGER NOT NULL DEFAULT 0,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (folder_id, tenant_id) REFERENCES chat_folders (id, tenant_id)
);
CREATE INDEX chat_folder_rules_priority_idx ON chat_folder_rules (tenant_id, priority DESC, id DESC);
CREATE INDEX chat_folder_rules_folder_idx ON chat_folder_rules (tenant_id, folder_id);

-- One conversation per (tenant, channel, session): `session_key` is TS `phone_number` (the
-- provider session id; `sessionId` for the web widget). The unique constraint is what makes
-- find-or-create race free (INSERT ... ON CONFLICT DO UPDATE).
CREATE TABLE console_conversations (
    id                       UUID PRIMARY KEY,
    tenant_id                UUID NOT NULL REFERENCES tenants (id),
    channel                  TEXT NOT NULL CHECK (channel IN ('Whatsapp', 'Instagram', 'TikTok', 'Web')),
    session_key              VARCHAR(100) NOT NULL CHECK (session_key <> ''),
    subscriber_id            VARCHAR(100),
    display_name             VARCHAR(200),
    is_human_in_the_loop     BOOLEAN NOT NULL DEFAULT false,
    needs_human_intervention BOOLEAN NOT NULL DEFAULT false,
    had_human_intervention   BOOLEAN NOT NULL DEFAULT false,
    had_error                BOOLEAN NOT NULL DEFAULT false,
    is_closed                BOOLEAN NOT NULL DEFAULT false,
    closed_at                TIMESTAMPTZ,
    follow_up_sent           BOOLEAN NOT NULL DEFAULT false,
    last_message_date        TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    last_message_preview     TEXT,
    folder_id                UUID,
    -- Assignment (S37, after Sellium AssignedUser__c/AssignmentGroup__c/AssignedAt__c): the
    -- operator in charge, an optional group key (free text until groups exist) and when it was
    -- last assigned. Deleting the user clears only the user; the group and date stay.
    assigned_user_id         UUID,
    assignment_group_key     TEXT CHECK (assignment_group_key <> ''),
    assigned_at              TIMESTAMPTZ,
    deleted_at               TIMESTAMPTZ,
    created_at               TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at               TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (tenant_id, channel, session_key),
    UNIQUE (id, tenant_id),
    -- Deleting a folder never deletes a conversation; only the folder column is cleared.
    FOREIGN KEY (folder_id, tenant_id) REFERENCES chat_folders (id, tenant_id)
        ON DELETE SET NULL (folder_id),
    FOREIGN KEY (assigned_user_id, tenant_id) REFERENCES users (id, tenant_id)
        ON DELETE SET NULL (assigned_user_id)
);
-- Inbox order: needs-human first, then newest (conversations.repo.ts:99-107).
CREATE INDEX console_conversations_inbox_idx
    ON console_conversations (tenant_id, needs_human_intervention DESC, last_message_date DESC, id DESC)
    WHERE deleted_at IS NULL;
CREATE INDEX console_conversations_folder_idx ON console_conversations (tenant_id, folder_id);
CREATE INDEX console_conversations_assignee_idx
    ON console_conversations (tenant_id, assigned_user_id) WHERE deleted_at IS NULL;

CREATE TABLE console_messages (
    id                UUID PRIMARY KEY,
    tenant_id         UUID NOT NULL REFERENCES tenants (id),
    conversation_id   UUID NOT NULL,
    text              TEXT NOT NULL,
    is_inbound        BOOLEAN NOT NULL,
    is_agent_message  BOOLEAN NOT NULL DEFAULT false,
    is_human_message  BOOLEAN NOT NULL DEFAULT false,
    display_name      VARCHAR(200),
    sent_date         TIMESTAMPTZ NOT NULL,
    -- Hub model (D52): the backend distributes every message. `external_id` is the id the
    -- channel/provider (ManyChat, the widget client) gave the message; `source` says who produced
    -- it. Inbound deduplication is by `external_id`, never by text.
    external_id       TEXT CHECK (external_id <> ''),
    source            TEXT NOT NULL CHECK (source IN ('channel', 'bot', 'human', 'system')),
    deleted_at        TIMESTAMPTZ,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (conversation_id, tenant_id) REFERENCES console_conversations (id, tenant_id)
);
CREATE INDEX console_messages_conversation_idx
    ON console_messages (tenant_id, conversation_id, sent_date, id);
CREATE UNIQUE INDEX console_messages_external_id_key
    ON console_messages (tenant_id, conversation_id, external_id) WHERE external_id IS NOT NULL;

-- Per-user read marker (S37): the `sent_date` of the newest inbound message the user has seen in
-- the conversation. A conversation is unread for a user when it has an inbound message newer than
-- the marker (or any inbound message and no marker). The marker only moves forward. A deleted user
-- takes its markers along (cascade, run by the table owner); conversations are soft-deleted, so
-- the app role never needs DELETE here.
CREATE TABLE console_conversation_reads (
    tenant_id                UUID NOT NULL REFERENCES tenants (id),
    conversation_id          UUID NOT NULL,
    user_id                  UUID NOT NULL,
    last_read_message_date   TIMESTAMPTZ NOT NULL,
    updated_at               TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id, conversation_id, user_id),
    FOREIGN KEY (conversation_id, tenant_id) REFERENCES console_conversations (id, tenant_id),
    FOREIGN KEY (user_id, tenant_id) REFERENCES users (id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX console_conversation_reads_user_idx
    ON console_conversation_reads (tenant_id, user_id);

-- Outbox of the hub: one row per message to deliver to its channel, written in the same
-- transaction as the message. A worker claims due rows (FOR UPDATE SKIP LOCKED), delivers, and
-- marks them sent, retry-later ('failed') or 'dead'. Rows are never deleted by the app role.
CREATE TABLE chat_outbound_messages (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES tenants (id),
    conversation_id     UUID NOT NULL,
    message_id          UUID NOT NULL UNIQUE,
    channel             TEXT NOT NULL CHECK (channel IN ('Whatsapp', 'Instagram', 'TikTok', 'Web')),
    status              TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'dead')),
    attempts            INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_attempt_at     TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    last_error          TEXT,
    provider_message_id TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (conversation_id, tenant_id) REFERENCES console_conversations (id, tenant_id),
    FOREIGN KEY (message_id, tenant_id) REFERENCES console_messages (id, tenant_id)
);
CREATE INDEX chat_outbound_due_idx ON chat_outbound_messages (tenant_id, next_attempt_at, id)
    WHERE status IN ('pending', 'failed');

-- Audit trail of the console, append-only (the app role cannot UPDATE or DELETE): HITL switches,
-- ratings and intervention requests. `external_id` makes provider-supplied events idempotent
-- (unique per tenant; TS had it globally unique and nullable although every writer set it).
-- `source_system` drops TS's 'Salesforce' (S35: no legacy sources).
CREATE TABLE console_events (
    id                 UUID PRIMARY KEY,
    tenant_id          UUID NOT NULL REFERENCES tenants (id),
    conversation_id    UUID NOT NULL,
    related_message_id UUID,
    event_type         TEXT NOT NULL
        CHECK (event_type IN ('HumanEscalation', 'HumanReturn', 'Rating', 'InterventionRequest', 'Assignment')),
    event_detail       TEXT,
    performed_by       UUID,
    performed_by_name  VARCHAR(255),
    rating             SMALLINT CHECK (rating BETWEEN 1 AND 5),
    previous_value     VARCHAR(255),
    new_value          VARCHAR(255),
    source_system      TEXT NOT NULL CHECK (source_system IN ('Agent', 'ManyChat', 'Web')),
    external_id        VARCHAR(255) NOT NULL CHECK (external_id <> ''),
    is_active          BOOLEAN NOT NULL DEFAULT true,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (tenant_id, external_id),
    -- A rating event carries a rating and only a rating event does.
    CHECK ((event_type = 'Rating') = (rating IS NOT NULL)),
    FOREIGN KEY (conversation_id, tenant_id) REFERENCES console_conversations (id, tenant_id),
    FOREIGN KEY (related_message_id, tenant_id) REFERENCES console_messages (id, tenant_id)
        ON DELETE SET NULL (related_message_id),
    FOREIGN KEY (performed_by, tenant_id) REFERENCES users (id, tenant_id)
        ON DELETE SET NULL (performed_by)
);
CREATE INDEX console_events_conversation_idx
    ON console_events (tenant_id, conversation_id, created_at DESC, id DESC);

ALTER TABLE chat_folders ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_folders FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON chat_folders AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON chat_folders AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE chat_folder_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_folder_rules FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON chat_folder_rules AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON chat_folder_rules AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE console_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE console_conversations FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON console_conversations AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON console_conversations AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE console_conversation_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE console_conversation_reads FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON console_conversation_reads AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON console_conversation_reads AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE console_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE console_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON console_messages AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON console_messages AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE chat_outbound_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_outbound_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON chat_outbound_messages AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON chat_outbound_messages AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE console_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE console_events FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON console_events AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON console_events AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Minimum grants (S19). No table gets DELETE except the rules; no column outside the lists below
-- (tenant_id, ids, channel, session_key, created_at, message text...) is ever updatable.
GRANT SELECT, INSERT ON chat_folders TO vantegrate_app;
GRANT UPDATE (label, sort_order, archived_at, updated_at) ON chat_folders TO vantegrate_app;
GRANT SELECT, INSERT, DELETE ON chat_folder_rules TO vantegrate_app;
GRANT UPDATE (folder_id, name, match_channel, match_needs_human, match_is_hitl, match_is_closed,
              enabled, priority, updated_at) ON chat_folder_rules TO vantegrate_app;
GRANT SELECT, INSERT ON console_conversations TO vantegrate_app;
-- is_closed/closed_at/follow_up_sent have no writer yet (the close routes are dropped, S35).
GRANT UPDATE (subscriber_id, display_name, is_human_in_the_loop, needs_human_intervention,
              had_human_intervention, had_error, last_message_date, last_message_preview,
              folder_id, assigned_user_id, assignment_group_key, assigned_at, deleted_at,
              updated_at) ON console_conversations TO vantegrate_app;
GRANT SELECT, INSERT ON console_conversation_reads TO vantegrate_app;
GRANT UPDATE (last_read_message_date, updated_at) ON console_conversation_reads TO vantegrate_app;
GRANT SELECT, INSERT ON console_messages TO vantegrate_app;
GRANT UPDATE (deleted_at) ON console_messages TO vantegrate_app;
GRANT SELECT, INSERT ON console_events TO vantegrate_app;
GRANT SELECT, INSERT ON chat_outbound_messages TO vantegrate_app;
GRANT UPDATE (status, attempts, next_attempt_at, last_error, provider_message_id, updated_at)
    ON chat_outbound_messages TO vantegrate_app;
