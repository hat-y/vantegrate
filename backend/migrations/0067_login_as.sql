-- "Ver como" (login-as, odd/tasks/login-as.md S2-S5, L4): an administrator who holds
-- `tool.login-as:execute` opens a session as another (non-admin, active, same-tenant) person and
-- acts with that person's capabilities. Three pieces of storage:
--
-- 1. `login_as_sessions`: one row per view. The access token carries its id (`las`) and the
--    admin's id (`act`); the Principal re-reads the row on every request, so the view ends the
--    moment it is closed (exit) and cannot outlive it. `admin_session_generation` snapshots the
--    admin's `users.session_generation` when the view starts: closing the admin's own sessions
--    ends the view too (a pure counter comparison, like 0058; no clock takes part).
-- 2. `impersonator_id` on the tables that store WHO acted (`setup_audit_trail`,
--    `custom_object_record_audit`, `ai_usage_ledger`): the default reads the transaction setting
--    `app.impersonator_id` (SET LOCAL by `Store::begin_tenant` when the request is a view), so no
--    handler has to pass it and a write cannot forget it. NULL = the person acted themselves.
--    Existing rows get NULL (the setting is empty during a migration).
-- 3. The start and end of a view are audited as `setup_audit_trail` rows (`login_as_start` /
--    `login_as_end`, section `users`), not in a table of their own: that is already the append-only,
--    RLS-scoped, actor-bearing timeline, and the session row holds the exact times.

CREATE TABLE login_as_sessions (
    id                       UUID PRIMARY KEY,
    tenant_id                UUID NOT NULL REFERENCES tenants (id),
    admin_id                 UUID NOT NULL,
    user_id                  UUID NOT NULL,
    admin_session_generation BIGINT NOT NULL CHECK (admin_session_generation >= 0),
    started_at               TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    ended_at                 TIMESTAMPTZ,
    end_reason               TEXT CHECK (end_reason IN ('exit', 'replaced', 'logout')),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (admin_id, tenant_id) REFERENCES users (id, tenant_id),
    FOREIGN KEY (user_id, tenant_id) REFERENCES users (id, tenant_id),
    CHECK (admin_id <> user_id),
    CHECK ((ended_at IS NULL) = (end_reason IS NULL))
);
CREATE INDEX login_as_sessions_admin_idx ON login_as_sessions (tenant_id, admin_id, started_at);
-- One open view per administrator: starting a new one ends the previous ('replaced'), the
-- administrator's single-device logout ends it ('logout'); this index is the backstop.
CREATE UNIQUE INDEX login_as_sessions_one_open_idx ON login_as_sessions (tenant_id, admin_id)
    WHERE ended_at IS NULL;

ALTER TABLE login_as_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE login_as_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON login_as_sessions AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON login_as_sessions AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Minimum grants: a session is created and only ever ended (never rewritten, never deleted).
GRANT SELECT, INSERT ON login_as_sessions TO vantegrate_app;
GRANT UPDATE (ended_at, end_reason) ON login_as_sessions TO vantegrate_app;

-- The acting administrator, recorded by default. The tables are append-only for the app role with
-- a table-level INSERT grant, so the new column needs no grant of its own.
ALTER TABLE setup_audit_trail
    ADD COLUMN impersonator_id UUID DEFAULT NULLIF(current_setting('app.impersonator_id', true), '')::uuid,
    ADD FOREIGN KEY (impersonator_id, tenant_id) REFERENCES users (id, tenant_id)
        ON DELETE SET NULL (impersonator_id);
ALTER TABLE custom_object_record_audit
    ADD COLUMN impersonator_id UUID DEFAULT NULLIF(current_setting('app.impersonator_id', true), '')::uuid,
    ADD FOREIGN KEY (impersonator_id, tenant_id) REFERENCES users (id, tenant_id)
        ON DELETE SET NULL (impersonator_id);
ALTER TABLE ai_usage_ledger
    ADD COLUMN impersonator_id UUID DEFAULT NULLIF(current_setting('app.impersonator_id', true), '')::uuid,
    ADD FOREIGN KEY (impersonator_id, tenant_id) REFERENCES users (id, tenant_id)
        ON DELETE SET NULL (impersonator_id);
