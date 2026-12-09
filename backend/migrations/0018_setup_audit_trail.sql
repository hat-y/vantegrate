-- T34 (T11c, S30, ADR-0001 D40): Setup Audit Trail. One row per accepted setup change (navigation
-- admin first: `section = 'navigation'`), written by the store in the same transaction as the
-- change. Append-only for the app role (no UPDATE, no DELETE). `before` / `after` are JSON
-- snapshots of the target (NULL on create / on a change that has no "before"). The actor is the
-- user who made the change; it is cleared (not the row) if that user is ever removed.

CREATE TABLE setup_audit_trail (
    id          UUID PRIMARY KEY,
    tenant_id   UUID NOT NULL REFERENCES tenants (id),
    actor_id    UUID,
    action      TEXT NOT NULL CHECK (action ~ '^[a-z][a-z_]{0,39}$'),
    section     TEXT NOT NULL CHECK (section ~ '^[a-z][a-z_]{0,39}$'),
    target_type TEXT NOT NULL CHECK (target_type ~ '^[a-z][a-z_]{0,39}$'),
    target_key  TEXT NOT NULL CHECK (length(target_key) BETWEEN 1 AND 200),
    before      JSONB,
    after       JSONB,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    FOREIGN KEY (actor_id, tenant_id) REFERENCES users (id, tenant_id) ON DELETE SET NULL (actor_id)
);
CREATE INDEX setup_audit_trail_tenant_created_idx ON setup_audit_trail (tenant_id, created_at);

ALTER TABLE setup_audit_trail ENABLE ROW LEVEL SECURITY;
ALTER TABLE setup_audit_trail FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON setup_audit_trail AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON setup_audit_trail AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Minimum grants (S19): append-only.
GRANT SELECT, INSERT ON setup_audit_trail TO vantegrate_app;
