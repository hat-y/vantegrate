-- VantiOS Setup API (T8): per-app suggested questions in the tenant settings, per-user panel
-- preferences, and a `playground` source for the ledger (the Setup "Probar borrador" runs cost
-- real money and count against the monthly budget). Alters and inserts only: nothing is dropped
-- but the old source CHECK, which is replaced by the same list plus `playground`.

-- `{ "<app slug>": ["<question up to 120 chars>", ... up to 4] }`.
CREATE FUNCTION ai_suggestions_valid(suggestions jsonb) RETURNS boolean
    LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT CASE WHEN jsonb_typeof(suggestions) <> 'object' THEN false ELSE NOT EXISTS (
        SELECT 1 FROM jsonb_each(suggestions) AS per_app
        WHERE char_length(per_app.key) NOT BETWEEN 1 AND 64
           OR CASE
                  WHEN jsonb_typeof(per_app.value) <> 'array' THEN true
                  WHEN jsonb_array_length(per_app.value) > 4 THEN true
                  ELSE EXISTS (
                      SELECT 1 FROM jsonb_array_elements(per_app.value) AS q
                      WHERE jsonb_typeof(q) <> 'string'
                         OR char_length(q #>> '{}') NOT BETWEEN 1 AND 120
                  )
              END
    ) END
$$;
GRANT EXECUTE ON FUNCTION ai_suggestions_valid(jsonb) TO vantegrate_app;

ALTER TABLE ai_tenant_settings
    ADD COLUMN suggested_questions JSONB NOT NULL DEFAULT '{}'::jsonb
        CHECK (ai_suggestions_valid(suggested_questions));
GRANT UPDATE (suggested_questions) ON ai_tenant_settings TO vantegrate_app;

ALTER TABLE ai_usage_ledger DROP CONSTRAINT ai_usage_ledger_source_check;
ALTER TABLE ai_usage_ledger ADD CONSTRAINT ai_usage_ledger_source_check
    CHECK (source IN (
        'chat_web', 'chat_desktop', 'chat_mobile', 'event_batch', 'ocr', 'voice', 'playground'
    ));

-- One row per user and tenant: the panel preferences that used to live in the browser. The
-- tenant is isolated by RLS like every ai_* table; "only your own row" is the store's contract
-- (every function takes the caller's user id and filters on the (tenant_id, user_id) key).
CREATE TABLE ai_user_prefs (
    tenant_id          UUID NOT NULL REFERENCES tenants (id),
    user_id            UUID NOT NULL,
    show_steps         BOOLEAN NOT NULL DEFAULT true,
    open_with_context  BOOLEAN NOT NULL DEFAULT true,
    enter_sends        BOOLEAN NOT NULL DEFAULT true,
    voice_language     TEXT NOT NULL DEFAULT 'es-AR'
        CHECK (voice_language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$'),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id, user_id),
    FOREIGN KEY (user_id, tenant_id) REFERENCES users (id, tenant_id)
);

ALTER TABLE ai_user_prefs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_user_prefs FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON ai_user_prefs AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON ai_user_prefs AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT ON ai_user_prefs TO vantegrate_app;
GRANT UPDATE (show_steps, open_with_context, enter_sends, voice_language, updated_at)
    ON ai_user_prefs TO vantegrate_app;
