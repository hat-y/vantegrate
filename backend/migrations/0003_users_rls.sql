-- Row-level security for users (doc 03). FORCE makes the table owner subject to it too.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;

-- A RESTRICTIVE policy only narrows what PERMISSIVE policies allow; on its own it denies every
-- row (observed while writing the RLS tests; doc 03 shows only the restrictive one). So a
-- permissive allow-all policy is the base and tenant_isolation is the actual guard.
CREATE POLICY allow_all ON users AS PERMISSIVE USING (true) WITH CHECK (true);

CREATE POLICY tenant_isolation ON users
    AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
