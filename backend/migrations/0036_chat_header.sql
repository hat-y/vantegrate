-- chat-header-sf T1 (S2, S4): data the conversation header of the console shows (Salesforce
-- conversationThread, compact mode).
--
-- * `channel_line_id`: the integration line (channel_lines) the conversation came through, stamped
--   by the Meta webhook (the line of the inbound message). NULL for web chat and for
--   conversations that predate this migration. A line is disabled, never deleted, so the history
--   keeps a real row to point at.
-- * `segment`: free-text segment of the contact (Salesforce `Segment__c`, shown only behind the
--   `enableSegmentFilter` flag). Nothing in the backend sets it yet (the console only reads it).
-- * `escalation_reason`: why the bot asked for a person (the `reason` of the bot reply or of the
--   n8n needs-human call); cleared when the request is dismissed.
-- * Event types `Closed`, `Reopened` and `InterventionDismissed` audit the new close / reopen /
--   discard actions (Salesforce `setClosed` / `dismissIntervention`).

-- A composite key so a conversation cannot point at another tenant's line.
ALTER TABLE channel_lines ADD CONSTRAINT channel_lines_id_tenant_key UNIQUE (id, tenant_id);

ALTER TABLE console_conversations
    ADD COLUMN channel_line_id UUID,
    ADD COLUMN segment VARCHAR(100) CHECK (segment <> ''),
    ADD COLUMN escalation_reason TEXT,
    ADD CONSTRAINT console_conversations_line_fk
        FOREIGN KEY (channel_line_id, tenant_id) REFERENCES channel_lines (id, tenant_id)
        ON DELETE SET NULL (channel_line_id);

ALTER TABLE console_events DROP CONSTRAINT console_events_event_type_check;
ALTER TABLE console_events ADD CONSTRAINT console_events_event_type_check
    CHECK (event_type IN ('HumanEscalation', 'HumanReturn', 'Rating', 'InterventionRequest',
                          'Assignment', 'Closed', 'Reopened', 'InterventionDismissed'));

GRANT UPDATE (channel_line_id, segment, escalation_reason, is_closed, closed_at)
    ON console_conversations TO vantegrate_app;
