-- Where an account is open (setup-vantegrate-look T13, S13): one row per refresh-token family with
-- the device label, the address and the last activity, plus the date of the last sign-in of each
-- person. It is a table of its own so that the API of before this migration keeps working against
-- the migrated database (it neither reads nor writes it) and a rotation copies nothing.
--
-- Never the whole User-Agent: `device` is a short label built by the API. Rows nobody has used for
-- 90 days are purged by a daily job, which is why the app role may DELETE here.

CREATE TABLE user_sessions (
    family_id    UUID PRIMARY KEY,
    tenant_id    UUID NOT NULL REFERENCES tenants (id),
    user_id      UUID NOT NULL,
    device       TEXT
        CONSTRAINT user_sessions_device_check CHECK (length(device) BETWEEN 1 AND 64),
    address      TEXT
        CONSTRAINT user_sessions_address_check CHECK (length(address) BETWEEN 1 AND 45),
    started_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ended_at     TIMESTAMPTZ,
    FOREIGN KEY (user_id, tenant_id) REFERENCES users (id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX user_sessions_open_idx ON user_sessions (tenant_id, user_id, last_seen_at DESC)
    WHERE ended_at IS NULL;
CREATE INDEX user_sessions_purge_idx ON user_sessions (tenant_id, last_seen_at);

ALTER TABLE user_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON user_sessions AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON user_sessions AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, DELETE ON user_sessions TO vantegrate_app;
GRANT UPDATE (device, address, last_seen_at, ended_at) ON user_sessions TO vantegrate_app;

-- NULL = never signed in. Kept after the 90 days: a date, no address.
ALTER TABLE users ADD COLUMN last_login_at TIMESTAMPTZ;

-- @backfill
-- The last sign-in of each person is the start of their newest refresh-token family. Only fills
-- what is empty (idempotent) and is tenant-scoped (RLS: `app.tenant_id` is set per tenant).
DO $$
DECLARE
    t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        UPDATE users u SET last_login_at = f.started
        FROM (
            SELECT user_id, max(started) AS started
            FROM (
                SELECT user_id, family_id, min(created_at) AS started
                FROM refresh_tokens WHERE tenant_id = t
                GROUP BY user_id, family_id
            ) families
            GROUP BY user_id
        ) f
        WHERE u.id = f.user_id AND u.tenant_id = t AND u.last_login_at IS NULL;
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
