-- VantiOS Fase 3: declarative visual statistics on messages + extensible saved artifacts library.
--
-- 1. `ai_messages.visual_reports` stores the declarative VisualReport DTO snapshots attached to
--    an assistant message so reloading a conversation renders charts without re-querying.
-- 2. `ai_saved_artifacts` stores user-pinned artifacts (`kind IN ('visual_report', 'canvas')`).
--    `source_thread_id` / `source_message_id` have no FK so saved artifacts survive thread
--    retention purges (`0052`). RLS + FORCE follows the standard tenant isolation policies.
-- 3. `@backfill` grants `tool.vantios-visual-stats:execute` (mask 1024) to every permission set
--    that already holds `tool.vantios:execute` (`ON CONFLICT DO NOTHING`).

ALTER TABLE ai_messages
    ADD COLUMN visual_reports JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE ai_saved_artifacts (
    id                UUID PRIMARY KEY,
    tenant_id         UUID NOT NULL REFERENCES tenants (id),
    owner_id          UUID NOT NULL,
    kind              TEXT NOT NULL CHECK (kind IN ('visual_report', 'canvas')),
    app_slug          TEXT NOT NULL CHECK (char_length(app_slug) BETWEEN 1 AND 40),
    title             TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
    payload           JSONB NOT NULL,
    refresh_query     JSONB,
    source_thread_id  UUID,
    source_message_id UUID,
    refreshed_at      TIMESTAMPTZ,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (owner_id, tenant_id) REFERENCES users (id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX ai_saved_artifacts_owner_idx
    ON ai_saved_artifacts (tenant_id, owner_id, updated_at DESC, id DESC);

CREATE INDEX ai_saved_artifacts_kind_idx
    ON ai_saved_artifacts (tenant_id, owner_id, kind);

ALTER TABLE ai_saved_artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_saved_artifacts FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON ai_saved_artifacts AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON ai_saved_artifacts AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, DELETE ON ai_saved_artifacts TO vantegrate_app;
GRANT UPDATE (title, payload, refresh_query, refreshed_at, updated_at)
    ON ai_saved_artifacts TO vantegrate_app;

-- @backfill
DO $$
DECLARE t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        INSERT INTO permission_set_grants
            (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), s.tenant_id, s.id, 'tool', 'vantios-visual-stats', 1024
        FROM permission_sets s
        WHERE s.tenant_id = t
          AND EXISTS (
              SELECT 1 FROM permission_set_grants g
              WHERE g.permission_set_id = s.id AND g.tenant_id = s.tenant_id
                AND g.resource_type = 'tool' AND g.resource_key = 'vantios'
                AND (g.actions_mask & 1024) = 1024)
        ON CONFLICT DO NOTHING;
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
