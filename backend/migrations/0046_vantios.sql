-- VantiOS (operator copilot): a licence, not an app. `vantios` joins the closed module list
-- so a tenant can be licensed for the shell chat without a row in meta_apps. Threads and
-- messages are the copilot's own history (never console_messages). Soft delete is deleted_at;
-- the app role cannot DELETE. The same file holds the per-tenant AI settings, the versioned
-- client profile (prompt layer 2), pending human confirmations and the usage ledger.
-- Ids are UUIDv7 made in Rust; money is integer cents / micro-USD, never float.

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

CREATE TABLE ai_threads (
    id          UUID PRIMARY KEY,
    tenant_id   UUID NOT NULL REFERENCES tenants (id),
    user_id     UUID NOT NULL,
    title       TEXT,
    app_slug    TEXT CHECK (app_slug IS NULL OR char_length(app_slug) BETWEEN 1 AND 64),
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
GRANT UPDATE (title, app_slug, updated_at, deleted_at) ON ai_threads TO vantegrate_app;
GRANT SELECT, INSERT ON ai_messages TO vantegrate_app;
GRANT SELECT, INSERT ON ai_run_events TO vantegrate_app;

-- One row per tenant. No row = the defaults of the store (a tenant that never opened Setup).
CREATE TABLE ai_tenant_settings (
    tenant_id                UUID PRIMARY KEY REFERENCES tenants (id),
    enabled                  BOOLEAN NOT NULL DEFAULT true,
    assistant_name           TEXT NOT NULL DEFAULT 'VantiOS'
        CHECK (char_length(assistant_name) BETWEEN 1 AND 60),
    light_model              TEXT NOT NULL DEFAULT 'google/gemini-2.5-flash-lite'
        CHECK (char_length(light_model) BETWEEN 1 AND 200),
    standard_model           TEXT NOT NULL DEFAULT 'google/gemini-2.5-flash'
        CHECK (char_length(standard_model) BETWEEN 1 AND 200),
    deep_model               TEXT NOT NULL DEFAULT 'google/gemini-2.5-pro'
        CHECK (char_length(deep_model) BETWEEN 1 AND 200),
    monthly_budget_cents     BIGINT NOT NULL DEFAULT 5000 CHECK (monthly_budget_cents >= 0),
    alert_threshold_pct      INTEGER NOT NULL DEFAULT 80 CHECK (alert_threshold_pct BETWEEN 1 AND 100),
    cap_policy               TEXT NOT NULL DEFAULT 'degrade' CHECK (cap_policy IN ('degrade', 'pause')),
    retention_days           INTEGER NOT NULL DEFAULT 90 CHECK (retention_days IN (30, 90, 180, 365)),
    attachments_enabled      BOOLEAN NOT NULL DEFAULT false,
    max_attachment_mb        INTEGER NOT NULL DEFAULT 10 CHECK (max_attachment_mb BETWEEN 1 AND 100),
    voice_enabled            BOOLEAN NOT NULL DEFAULT false,
    max_voice_seconds        INTEGER NOT NULL DEFAULT 90 CHECK (max_voice_seconds BETWEEN 1 AND 600),
    users_can_delete_history BOOLEAN NOT NULL DEFAULT true,
    mask_pii                 BOOLEAN NOT NULL DEFAULT true,
    updated_at               TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_by               UUID,
    FOREIGN KEY (updated_by, tenant_id) REFERENCES users (id, tenant_id) ON DELETE SET NULL (updated_by)
);

-- `app_addenda` is `{ "<app slug>": "<text up to 600 chars>" }`.
CREATE FUNCTION ai_addenda_valid(addenda jsonb) RETURNS boolean
    LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT jsonb_typeof(addenda) = 'object' AND NOT EXISTS (
        SELECT 1 FROM jsonb_each(addenda) AS e
        WHERE jsonb_typeof(e.value) <> 'string' OR char_length(e.value #>> '{}') > 600
    )
$$;
GRANT EXECUTE ON FUNCTION ai_addenda_valid(jsonb) TO vantegrate_app;

-- Layer 2 of the prompt, versioned. At most one published and one draft per tenant. Only a
-- draft changes content; publishing is a status transition (trigger below).
CREATE TABLE ai_tenant_profiles (
    id              UUID PRIMARY KEY,
    tenant_id       UUID NOT NULL REFERENCES tenants (id),
    version         INTEGER NOT NULL CHECK (version >= 1),
    status          TEXT NOT NULL CHECK (status IN ('draft', 'published', 'archived')),
    about           TEXT NOT NULL DEFAULT '' CHECK (char_length(about) <= 2000),
    glossary        TEXT NOT NULL DEFAULT '' CHECK (char_length(glossary) <= 2000),
    business_rules  TEXT NOT NULL DEFAULT '' CHECK (char_length(business_rules) <= 2000),
    tone            TEXT NOT NULL DEFAULT 'cercano' CHECK (tone IN ('cercano', 'formal', 'directo')),
    tone_note       TEXT NOT NULL DEFAULT '' CHECK (char_length(tone_note) <= 2000),
    app_addenda     JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (ai_addenda_valid(app_addenda)),
    note            TEXT NOT NULL DEFAULT '' CHECK (char_length(note) <= 500),
    created_by      UUID,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    published_at    TIMESTAMPTZ,
    UNIQUE (id, tenant_id),
    UNIQUE (tenant_id, version),
    FOREIGN KEY (created_by, tenant_id) REFERENCES users (id, tenant_id) ON DELETE SET NULL (created_by),
    CHECK ((status = 'draft') = (published_at IS NULL))
);

CREATE UNIQUE INDEX ai_tenant_profiles_one_published
    ON ai_tenant_profiles (tenant_id) WHERE status = 'published';
CREATE UNIQUE INDEX ai_tenant_profiles_one_draft
    ON ai_tenant_profiles (tenant_id) WHERE status = 'draft';

-- Content is mutable only while the row is a draft. Allowed status moves: draft -> published,
-- published -> archived. Anything else is refused, so a published version is history.
CREATE FUNCTION ai_tenant_profiles_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.status = 'draft' THEN
        IF NEW.status NOT IN ('draft', 'published') THEN
            RAISE EXCEPTION 'a profile draft can only be published' USING ERRCODE = '23514';
        END IF;
    ELSIF OLD.status = 'published' AND NEW.status = 'archived' THEN
        NULL;
    ELSE
        RAISE EXCEPTION 'profile version % is immutable', OLD.version USING ERRCODE = '23514';
    END IF;
    IF OLD.status <> 'draft' AND (
        NEW.about, NEW.glossary, NEW.business_rules, NEW.tone, NEW.tone_note, NEW.app_addenda,
        NEW.note, NEW.version, NEW.created_at
    ) IS DISTINCT FROM (
        OLD.about, OLD.glossary, OLD.business_rules, OLD.tone, OLD.tone_note, OLD.app_addenda,
        OLD.note, OLD.version, OLD.created_at
    ) THEN
        RAISE EXCEPTION 'profile version % is immutable', OLD.version USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER ai_tenant_profiles_guard BEFORE UPDATE ON ai_tenant_profiles
    FOR EACH ROW EXECUTE FUNCTION ai_tenant_profiles_guard();

-- A write tool waits here until the SAME user confirms it. Rows are never deleted.
CREATE TABLE ai_pending_actions (
    id          UUID PRIMARY KEY,
    tenant_id   UUID NOT NULL REFERENCES tenants (id),
    thread_id   UUID NOT NULL,
    user_id     UUID NOT NULL,
    tool_name   TEXT NOT NULL CHECK (char_length(tool_name) BETWEEN 1 AND 100),
    payload     JSONB NOT NULL,
    title       TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
    summary     TEXT NOT NULL DEFAULT '' CHECK (char_length(summary) <= 2000),
    status      TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'confirmed', 'rejected', 'expired')),
    expires_at  TIMESTAMPTZ NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    decided_at  TIMESTAMPTZ,
    UNIQUE (id, tenant_id),
    CHECK ((status = 'pending') = (decided_at IS NULL)),
    FOREIGN KEY (thread_id, tenant_id) REFERENCES ai_threads (id, tenant_id),
    FOREIGN KEY (user_id, tenant_id) REFERENCES users (id, tenant_id)
);

CREATE INDEX ai_pending_actions_user_idx ON ai_pending_actions (tenant_id, user_id, status);

-- What the person confirms is what runs: identity, tool, payload, text and expiry are frozen, and
-- status moves only pending -> confirmed | rejected | expired (a decided action is final).
CREATE FUNCTION ai_pending_actions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (NEW.id, NEW.tenant_id, NEW.thread_id, NEW.user_id, NEW.tool_name, NEW.payload,
        NEW.title, NEW.summary, NEW.expires_at, NEW.created_at)
       IS DISTINCT FROM
       (OLD.id, OLD.tenant_id, OLD.thread_id, OLD.user_id, OLD.tool_name, OLD.payload,
        OLD.title, OLD.summary, OLD.expires_at, OLD.created_at) THEN
        RAISE EXCEPTION 'a pending action cannot change what it will do' USING ERRCODE = '23514';
    END IF;
    IF OLD.status <> 'pending' THEN
        IF (NEW.status, NEW.decided_at) IS DISTINCT FROM (OLD.status, OLD.decided_at) THEN
            RAISE EXCEPTION 'action % was already decided', OLD.id USING ERRCODE = '23514';
        END IF;
    ELSIF NEW.status NOT IN ('pending', 'confirmed', 'rejected', 'expired') THEN
        RAISE EXCEPTION 'invalid action status' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER ai_pending_actions_guard BEFORE UPDATE ON ai_pending_actions
    FOR EACH ROW EXECUTE FUNCTION ai_pending_actions_guard();

-- One row per LLM call. Cost is micro-USD (1 USD = 1_000_000), an integer.
CREATE TABLE ai_usage_ledger (
    id              UUID PRIMARY KEY,
    tenant_id       UUID NOT NULL REFERENCES tenants (id),
    user_id         UUID,
    run_id          UUID,
    source          TEXT NOT NULL
        CHECK (source IN ('chat_web', 'chat_desktop', 'chat_mobile', 'event_batch', 'ocr', 'voice')),
    model           TEXT NOT NULL CHECK (char_length(model) BETWEEN 1 AND 200),
    tokens_in       INTEGER NOT NULL DEFAULT 0 CHECK (tokens_in >= 0),
    tokens_cached   INTEGER NOT NULL DEFAULT 0 CHECK (tokens_cached >= 0),
    tokens_out      INTEGER NOT NULL DEFAULT 0 CHECK (tokens_out >= 0),
    cost_micro_usd  BIGINT NOT NULL CHECK (cost_micro_usd >= 0),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (user_id, tenant_id) REFERENCES users (id, tenant_id) ON DELETE SET NULL (user_id)
);

CREATE INDEX ai_usage_ledger_month_idx ON ai_usage_ledger (tenant_id, created_at);

ALTER TABLE ai_tenant_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_tenant_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON ai_tenant_settings AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON ai_tenant_settings AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE ai_tenant_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_tenant_profiles FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON ai_tenant_profiles AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON ai_tenant_profiles AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE ai_pending_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_pending_actions FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON ai_pending_actions AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON ai_pending_actions AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE ai_usage_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_usage_ledger FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON ai_usage_ledger AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON ai_usage_ledger AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT ON ai_tenant_settings TO vantegrate_app;
GRANT UPDATE (
    enabled, assistant_name, light_model, standard_model, deep_model, monthly_budget_cents,
    alert_threshold_pct, cap_policy, retention_days, attachments_enabled, max_attachment_mb,
    voice_enabled, max_voice_seconds, users_can_delete_history, mask_pii, updated_at, updated_by
) ON ai_tenant_settings TO vantegrate_app;
GRANT SELECT, INSERT ON ai_tenant_profiles TO vantegrate_app;
GRANT UPDATE (
    about, glossary, business_rules, tone, tone_note, app_addenda, note, status, published_at
) ON ai_tenant_profiles TO vantegrate_app;
GRANT SELECT, INSERT ON ai_pending_actions TO vantegrate_app;
GRANT UPDATE (status, decided_at) ON ai_pending_actions TO vantegrate_app;
GRANT SELECT, INSERT ON ai_usage_ledger TO vantegrate_app;
