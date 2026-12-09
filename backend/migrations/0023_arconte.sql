-- T39 (S2, S31, ADR-0001 D45): Arconte run history. TS tables `arconte_runs` / `arconte_run_results`
-- (braviktools-back drizzle 0010_arconte_tables.sql, db/schema.stage2.ts:332-380) redesigned for
-- Rust: tenant-scoped, UUIDv7 keys (no bigserial, no `ar_`/`res_` string ids), `models` as a text
-- array (TS joined them with ',' and split on read), results keep the request order (`ordinal`),
-- the documento is JSONB (TS stored JSON text and re-parsed it) and a failed model keeps its
-- message in `error` (TS stored it in the same text column as the document). Cost is NUMERIC, never
-- float. Runs are immutable history: the app role can only SELECT and INSERT.

CREATE TABLE arconte_runs (
    id         UUID PRIMARY KEY,
    tenant_id  UUID NOT NULL REFERENCES tenants (id),
    -- When the request started (before the fan-out), like TS `runTs`; `created_at` is the insert.
    run_ts     TIMESTAMPTZ NOT NULL,
    prompt     TEXT NOT NULL,
    schema_hint TEXT,
    models     TEXT[] NOT NULL
        CONSTRAINT arconte_runs_models_check CHECK (cardinality(models) BETWEEN 1 AND 4),
    created_by UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    -- Composite target for the results: a result can only point to a run of its own tenant.
    UNIQUE (id, tenant_id),
    FOREIGN KEY (created_by, tenant_id) REFERENCES users (id, tenant_id)
);
-- History of one user, newest first (TS idx_arconte_runs_created_by + created_at).
CREATE INDEX arconte_runs_history_idx ON arconte_runs (tenant_id, created_by, run_ts DESC, id DESC);

CREATE TABLE arconte_run_results (
    id          UUID PRIMARY KEY,
    tenant_id   UUID NOT NULL REFERENCES tenants (id),
    run_id      UUID NOT NULL,
    -- Index of the model in the request (0..3): the detail lists results in this order.
    ordinal     SMALLINT NOT NULL CHECK (ordinal BETWEEN 0 AND 3),
    model       VARCHAR(200) NOT NULL CHECK (length(model) > 0),
    response    JSONB,
    error       TEXT,
    latency_ms  INTEGER CHECK (latency_ms IS NULL OR latency_ms >= 0),
    prompt_tokens INTEGER CHECK (prompt_tokens IS NULL OR prompt_tokens >= 0),
    completion_tokens INTEGER CHECK (completion_tokens IS NULL OR completion_tokens >= 0),
    -- numeric(12,8) like TS (schema.stage2.ts:364); never a float.
    cost_usd    NUMERIC(12, 8) CHECK (cost_usd IS NULL OR cost_usd >= 0),
    is_error    BOOLEAN NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (run_id, ordinal),
    -- A successful model has its documento and no error; a failed one has no documento.
    CONSTRAINT arconte_run_results_outcome_check CHECK (
        (is_error AND response IS NULL)
        OR (NOT is_error AND response IS NOT NULL AND error IS NULL)
    ),
    FOREIGN KEY (run_id, tenant_id) REFERENCES arconte_runs (id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX arconte_run_results_run_idx ON arconte_run_results (tenant_id, run_id, ordinal);

ALTER TABLE arconte_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE arconte_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON arconte_runs AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON arconte_runs AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE arconte_run_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE arconte_run_results FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON arconte_run_results AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON arconte_run_results AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Minimum grants (S19): history is append-only for the app role.
GRANT SELECT, INSERT ON arconte_runs TO vantegrate_app;
GRANT SELECT, INSERT ON arconte_run_results TO vantegrate_app;
