-- VantiOS conversations for diagnosis (S27, S28, S30).
--
-- 1. Grant `tool.vantios-conversations:execute` is a NORMAL grant (same rule as 0053): every
--    permission set holding `setup:manage` (512 = manage bit) receives it, and Permission sets
--    assign or remove it like any other. Only INSERTs missing grants (ON CONFLICT DO NOTHING);
--    nothing is ever deleted or narrowed. Fresh tenants get theirs from the seed. 1024 is the
--    execute bit of a tool.
-- 2. `ai_run_contexts`: where the person was (app, tab, record) and which layers of the prompt
--    the run used (core version, published client profile version). One row per run, insert-only.
-- 3. `ai_tool_calls`: what each tool call received and returned (arguments, result clipped by the
--    API), so an administrator can see why an answer went wrong. Insert-only.
-- 4. `ai_message_feedback`: a thumb up/down on an assistant answer, with an optional reason chip
--    from a fixed set and an optional comment (<= 500). One per (message, person); only the
--    author of the conversation writes it (the API enforces it, the FK ties it to the message).
--
-- The three tables carry RLS + FORCE with the usual pair of policies and are removed with their
-- conversation by the retention job (ON DELETE CASCADE on the thread, like 0052).

CREATE TABLE ai_run_contexts (
    run_id          UUID PRIMARY KEY,
    tenant_id       UUID NOT NULL REFERENCES tenants (id),
    thread_id       UUID NOT NULL,
    app_label       TEXT CHECK (app_label IS NULL OR char_length(app_label) <= 120),
    tab_label       TEXT CHECK (tab_label IS NULL OR char_length(tab_label) <= 120),
    record_id       TEXT CHECK (record_id IS NULL OR char_length(record_id) <= 80),
    core_version    TEXT NOT NULL CHECK (char_length(core_version) BETWEEN 1 AND 40),
    profile_version INTEGER CHECK (profile_version IS NULL OR profile_version >= 1),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (thread_id, tenant_id) REFERENCES ai_threads (id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX ai_run_contexts_thread_idx ON ai_run_contexts (tenant_id, thread_id);

CREATE TABLE ai_tool_calls (
    id               UUID PRIMARY KEY,
    tenant_id        UUID NOT NULL REFERENCES tenants (id),
    thread_id        UUID NOT NULL,
    run_id           UUID NOT NULL,
    call_id          TEXT NOT NULL CHECK (char_length(call_id) BETWEEN 1 AND 100),
    tool             TEXT NOT NULL CHECK (char_length(tool) BETWEEN 1 AND 100),
    arguments        JSONB NOT NULL DEFAULT '{}'::jsonb,
    result           TEXT NOT NULL DEFAULT '' CHECK (char_length(result) <= 20000),
    result_truncated BOOLEAN NOT NULL DEFAULT false,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (tenant_id, run_id, call_id),
    FOREIGN KEY (thread_id, tenant_id) REFERENCES ai_threads (id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX ai_tool_calls_thread_idx ON ai_tool_calls (tenant_id, thread_id);

CREATE TABLE ai_message_feedback (
    id          UUID PRIMARY KEY,
    tenant_id   UUID NOT NULL REFERENCES tenants (id),
    thread_id   UUID NOT NULL,
    message_id  UUID NOT NULL,
    user_id     UUID NOT NULL,
    rating      TEXT NOT NULL CHECK (rating IN ('up', 'down')),
    reason      TEXT CHECK (reason IN ('not_understood', 'wrong_data', 'too_slow', 'other')),
    comment     TEXT CHECK (comment IS NULL OR char_length(comment) BETWEEN 1 AND 500),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (tenant_id, message_id, user_id),
    CHECK (rating = 'down' OR reason IS NULL),
    FOREIGN KEY (thread_id, tenant_id) REFERENCES ai_threads (id, tenant_id) ON DELETE CASCADE,
    FOREIGN KEY (message_id, tenant_id) REFERENCES ai_messages (id, tenant_id) ON DELETE CASCADE,
    FOREIGN KEY (user_id, tenant_id) REFERENCES users (id, tenant_id)
);

CREATE INDEX ai_message_feedback_thread_idx ON ai_message_feedback (tenant_id, thread_id);

-- The list aggregates per thread: runs by thread and the ledger by run were not indexed.
CREATE INDEX ai_run_events_thread_idx ON ai_run_events (tenant_id, thread_id);
CREATE INDEX ai_usage_ledger_run_idx ON ai_usage_ledger (tenant_id, run_id) WHERE run_id IS NOT NULL;

ALTER TABLE ai_run_contexts ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_run_contexts FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON ai_run_contexts AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON ai_run_contexts AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE ai_tool_calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_tool_calls FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON ai_tool_calls AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON ai_tool_calls AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE ai_message_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_message_feedback FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON ai_message_feedback AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON ai_message_feedback AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT ON ai_run_contexts TO vantegrate_app;
GRANT SELECT, INSERT ON ai_tool_calls TO vantegrate_app;
-- A person changes or withdraws their own mark: UPDATE of the three mutable columns and DELETE.
GRANT SELECT, INSERT, DELETE ON ai_message_feedback TO vantegrate_app;
GRANT UPDATE (rating, reason, comment, updated_at) ON ai_message_feedback TO vantegrate_app;

-- @backfill
-- The grant tables FORCE row-level security and a migration has no tenant context: walk the
-- tenants and set `app.tenant_id` for each one, exactly as 0047 and 0053 do.
DO $$
DECLARE t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        INSERT INTO permission_set_grants
            (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), s.tenant_id, s.id, 'tool', 'vantios-conversations', 1024
        FROM permission_sets s
        WHERE s.tenant_id = t
          AND EXISTS (
              SELECT 1 FROM permission_set_grants g
              WHERE g.permission_set_id = s.id AND g.tenant_id = s.tenant_id
                AND g.resource_type = 'setup' AND g.resource_key = 'setup'
                AND (g.actions_mask & 512) = 512)
        ON CONFLICT DO NOTHING;
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
