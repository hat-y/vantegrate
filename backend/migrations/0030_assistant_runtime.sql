-- T43 (S2, S31, ADR-0001 D61): assistant runtime configs, the data behind the n8n-backed AI
-- assistant (port of braviktools-back `assistant_runtime_configs`, schema.stage2.ts:435). One row
-- per (tenant, bot, version): a draft is edited, published (the previous published row of the same
-- bot becomes archived in the same transaction) and archived. Rows are never deleted. The
-- `bot_id` is the bot's key as the web client and n8n name it (free text, like TS).
-- Differences from TS: tenant is the tenant row (UUID), actors are users of the tenant, and the
-- two "pre-publish gate acknowledged" timestamps TS never used are not carried over.

CREATE TABLE assistant_runtime_configs (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES tenants (id),
    bot_id              TEXT NOT NULL CHECK (length(bot_id) BETWEEN 1 AND 100),
    status              TEXT NOT NULL CHECK (status IN ('draft', 'published', 'archived')),
    version             INTEGER NOT NULL CHECK (version >= 1),
    template_markdown   TEXT NOT NULL CHECK (length(template_markdown) BETWEEN 1 AND 20000),
    assistant_config    JSONB NOT NULL CHECK (jsonb_typeof(assistant_config) = 'object'),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    published_at        TIMESTAMPTZ,
    created_by          UUID,
    updated_by          UUID,
    approved_by         UUID,
    -- A published row says when it was published (an archived one keeps the date).
    CONSTRAINT assistant_runtime_configs_published_at_check
        CHECK (status <> 'published' OR published_at IS NOT NULL),
    CONSTRAINT assistant_runtime_configs_tenant_bot_version_key UNIQUE (tenant_id, bot_id, version),
    FOREIGN KEY (created_by, tenant_id) REFERENCES users (id, tenant_id) ON DELETE SET NULL (created_by),
    FOREIGN KEY (updated_by, tenant_id) REFERENCES users (id, tenant_id) ON DELETE SET NULL (updated_by),
    FOREIGN KEY (approved_by, tenant_id) REFERENCES users (id, tenant_id) ON DELETE SET NULL (approved_by)
);
-- At most one published row per (tenant, bot): the safety net under the publish transaction.
CREATE UNIQUE INDEX assistant_runtime_configs_published_key
    ON assistant_runtime_configs (tenant_id, bot_id) WHERE status = 'published';

ALTER TABLE assistant_runtime_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE assistant_runtime_configs FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON assistant_runtime_configs AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON assistant_runtime_configs AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Minimum grants (S19): rows are never deleted; identity columns (tenant, bot, version, creator)
-- are immutable.
GRANT SELECT, INSERT ON assistant_runtime_configs TO vantegrate_app;
GRANT UPDATE (status, template_markdown, assistant_config, updated_at, updated_by, published_at, approved_by)
    ON assistant_runtime_configs TO vantegrate_app;
