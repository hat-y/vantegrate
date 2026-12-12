-- VantiOS (operator copilot): a licence, not an app. `vantios` joins the closed module list
-- so a tenant can be licensed for the shell chat without a row in meta_apps. Threads and
-- messages are the copilot's own history (never console_messages). Soft delete is deleted_at;
-- the app role cannot DELETE.

ALTER TABLE tenant_modules DROP CONSTRAINT tenant_modules_module_key_check;
ALTER TABLE tenant_modules ADD CONSTRAINT tenant_modules_module_key_check
    CHECK (module_key IN (
        'sellium-orders', 'sellium-chat', 'assistant-runtime', 'arconte', 'media', 'vantios'
    ));

ALTER TABLE meta_apps DROP CONSTRAINT meta_apps_module_key_check;
ALTER TABLE meta_apps ADD CONSTRAINT meta_apps_module_key_check
    CHECK (module_key IS NULL OR module_key IN (
        'sellium-orders', 'sellium-chat', 'assistant-runtime', 'arconte', 'media', 'vantios'
    ));

ALTER TABLE meta_tabs DROP CONSTRAINT meta_tabs_module_key_check;
ALTER TABLE meta_tabs ADD CONSTRAINT meta_tabs_module_key_check
    CHECK (module_key IS NULL OR module_key IN (
        'sellium-orders', 'sellium-chat', 'assistant-runtime', 'arconte', 'media', 'vantios'
    ));

ALTER TABLE stored_objects DROP CONSTRAINT stored_objects_module_key_check;
ALTER TABLE stored_objects ADD CONSTRAINT stored_objects_module_key_check
    CHECK (module_key IN (
        'sellium-orders', 'sellium-chat', 'assistant-runtime', 'arconte', 'media', 'vantios'
    ));

-- Oficio: one structured row per tenant, injected into the system prompt. ~500 tokens.
-- 2000 characters is the hard cap (Spanish runs about four characters per token).
ALTER TABLE tenant_settings
    ADD COLUMN oficio_rubro TEXT NOT NULL DEFAULT '',
    ADD COLUMN oficio_glosario TEXT NOT NULL DEFAULT '',
    ADD COLUMN oficio_reglas TEXT NOT NULL DEFAULT '',
    ADD CONSTRAINT tenant_settings_oficio_len CHECK (
        char_length(oficio_rubro) + char_length(oficio_glosario) + char_length(oficio_reglas) <= 2000
    );
GRANT UPDATE (oficio_rubro, oficio_glosario, oficio_reglas) ON tenant_settings TO vantegrate_app;

CREATE TABLE ai_threads (
    id          UUID PRIMARY KEY,
    tenant_id   UUID NOT NULL REFERENCES tenants (id),
    user_id     UUID NOT NULL,
    title       TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    deleted_at  TIMESTAMPTZ,
    UNIQUE (id, tenant_id),
    FOREIGN KEY (user_id, tenant_id) REFERENCES users (id, tenant_id)
);

CREATE TABLE ai_messages (
    id          UUID PRIMARY KEY,
    tenant_id   UUID NOT NULL REFERENCES tenants (id),
    thread_id   UUID NOT NULL,
    role        TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
    content     TEXT NOT NULL CHECK (char_length(content) BETWEEN 1 AND 20000),
    tool_trace  JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (thread_id, tenant_id) REFERENCES ai_threads (id, tenant_id)
);

CREATE INDEX ai_messages_thread_idx ON ai_messages (tenant_id, thread_id, created_at);

-- One row per SSE event of a run. Reconnect with Last-Event-ID replays seq > last and
-- does not insert again.
CREATE TABLE ai_run_events (
    id          UUID PRIMARY KEY,
    tenant_id   UUID NOT NULL REFERENCES tenants (id),
    thread_id   UUID NOT NULL,
    run_id      UUID NOT NULL,
    seq         INTEGER NOT NULL CHECK (seq >= 1),
    event       TEXT NOT NULL,
    payload     JSONB NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (tenant_id, run_id, seq),
    FOREIGN KEY (thread_id, tenant_id) REFERENCES ai_threads (id, tenant_id)
);

CREATE INDEX ai_run_events_run_idx ON ai_run_events (tenant_id, run_id, seq);

ALTER TABLE ai_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_threads FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON ai_threads AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON ai_threads AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE ai_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON ai_messages AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON ai_messages AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE ai_run_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_run_events FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON ai_run_events AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON ai_run_events AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT ON ai_threads TO vantegrate_app;
GRANT UPDATE (title, updated_at, deleted_at) ON ai_threads TO vantegrate_app;
GRANT SELECT, INSERT ON ai_messages TO vantegrate_app;
GRANT SELECT, INSERT ON ai_run_events TO vantegrate_app;
