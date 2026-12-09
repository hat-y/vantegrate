-- T38 (S31, ADR-0001 D44): Postgres-backed job queue (shared infrastructure; the chat n8n routes
-- of T42 are the first producer). One row per job; a job that carries a `dedupe_key` is a
-- debounced batch: `payload` is a JSON array and later items with the same (tenant, queue, key)
-- are appended to the still-open pending job (see vantegrate-core-store::jobs).
--
-- Cross-tenant access: there is none. The worker claims per tenant, inside the ordinary
-- tenant transaction (`SET LOCAL app.tenant_id`), so RLS below is the only access path for the app
-- role: no extra role, no SECURITY DEFINER function, no policy for a second role.

CREATE TABLE jobs (
    id           UUID PRIMARY KEY,
    tenant_id    UUID NOT NULL REFERENCES tenants (id),
    queue        TEXT NOT NULL CHECK (queue ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
    -- Identity of the debounce group, e.g. 'Web:<sessionId>'. NULL for plain jobs.
    dedupe_key   TEXT CHECK (dedupe_key IS NULL OR length(dedupe_key) BETWEEN 1 AND 256),
    payload      JSONB NOT NULL,
    run_at       TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    attempts     INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 100),
    locked_until TIMESTAMPTZ,
    last_error   TEXT CHECK (last_error IS NULL OR length(last_error) <= 4000),
    state        TEXT NOT NULL DEFAULT 'pending'
        CONSTRAINT jobs_state_check CHECK (state IN ('pending', 'running', 'done', 'dead')),
    -- True while later items with the same key may still be appended (at most one such job per
    -- key). Closed when the batch is full or when a worker claims the job.
    batch_open   BOOLEAN NOT NULL DEFAULT false,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT jobs_attempts_check CHECK (attempts BETWEEN 0 AND max_attempts),
    CONSTRAINT jobs_lease_check CHECK ((state = 'running') = (locked_until IS NOT NULL)),
    CONSTRAINT jobs_batch_open_check
        CHECK (NOT batch_open OR (state = 'pending' AND dedupe_key IS NOT NULL)),
    CONSTRAINT jobs_keyed_payload_check
        CHECK (dedupe_key IS NULL OR jsonb_typeof(payload) = 'array')
);

-- Claiming: due pending jobs per tenant/queue; leases to recover; same-key ordering; retention.
CREATE INDEX jobs_claim_idx ON jobs (tenant_id, queue, run_at, id) WHERE state = 'pending';
CREATE INDEX jobs_lease_idx ON jobs (tenant_id, locked_until) WHERE state = 'running';
CREATE INDEX jobs_key_active_idx ON jobs (tenant_id, queue, dedupe_key)
    WHERE state IN ('pending', 'running') AND dedupe_key IS NOT NULL;
CREATE UNIQUE INDEX jobs_open_batch_uidx ON jobs (tenant_id, queue, dedupe_key)
    WHERE state = 'pending' AND batch_open;
CREATE INDEX jobs_finished_idx ON jobs (tenant_id, updated_at) WHERE state IN ('done', 'dead');

ALTER TABLE jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON jobs AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON jobs AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Minimum grants (S19): identity columns (id, tenant_id, queue, dedupe_key, max_attempts,
-- created_at) are immutable for the app role. DELETE is for the retention purge of finished jobs.
GRANT SELECT, INSERT, DELETE ON jobs TO vantegrate_app;
GRANT UPDATE (payload, run_at, attempts, locked_until, last_error, state, batch_open, updated_at)
    ON jobs TO vantegrate_app;
