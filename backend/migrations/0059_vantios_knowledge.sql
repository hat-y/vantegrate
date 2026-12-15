-- VantiOS knowledge base (S1, S2, S3): what `kb.search` reads.
--
-- 1. `vantios_knowledge_chunks`: one row per chunk (a `##` section of a document). Two levels:
--    GLOBAL rows (`tenant_id IS NULL`, the Markdown of `backend/knowledge/vantegrate/`, the same for
--    every client) and CLIENT rows (`tenant_id` set). A tenant reads the global rows plus its own
--    and nothing else; it can write only its own rows, never a global one.
-- 2. RLS + FORCE with the usual permissive `allow_all` plus RESTRICTIVE policies, one per command
--    because reading and writing differ: SELECT accepts `tenant_id IS NULL OR tenant_id = tenant`,
--    INSERT/UPDATE/DELETE accept only `tenant_id = tenant`, or a global row when the connection is
--    the TABLE OWNER (`vantegrate_migrator`). The API's `migrate` command syncs the global rows
--    with that owner connection (`MIGRATION_DATABASE_URL`); `vantegrate_app` is never the owner,
--    so a tenant session cannot create, change or delete a global row (and `set_config` cannot
--    fake it: the owner test looks at `current_user`, not at a setting).
-- 3. `search` is a generated `tsvector` ('spanish': title weight A, section B, body C) with a GIN
--    index. A vector column for pgvector (T6) is added later with ALTER TABLE ... ADD COLUMN; nothing
--    here has to be rewritten.
-- 4. Grant `tool.vantios-knowledge:execute` is a NORMAL grant (same rule as 0053/0055): every
--    permission set holding `tool.vantios:execute` (1024 = execute bit of a tool) receives it, and
--    Permission sets assign or remove it like any other. Only INSERTs missing grants (ON CONFLICT
--    DO NOTHING); nothing is ever deleted or narrowed. Fresh tenants get theirs from the seed.

CREATE TABLE vantios_knowledge_chunks (
    id          UUID PRIMARY KEY,
    tenant_id   UUID REFERENCES tenants (id),
    doc_slug    TEXT NOT NULL CHECK (char_length(doc_slug) BETWEEN 1 AND 100),
    doc_title   TEXT NOT NULL CHECK (char_length(doc_title) BETWEEN 1 AND 200),
    section     TEXT NOT NULL DEFAULT '' CHECK (char_length(section) <= 200),
    position    INTEGER NOT NULL CHECK (position >= 0),
    source      TEXT NOT NULL CHECK (char_length(source) BETWEEN 1 AND 500),
    body        TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
    search      TSVECTOR GENERATED ALWAYS AS (
                    setweight(to_tsvector('spanish'::regconfig, doc_title), 'A')
                    || setweight(to_tsvector('spanish'::regconfig, section), 'B')
                    || setweight(to_tsvector('spanish'::regconfig, body), 'C')
                ) STORED,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

-- A chunk is identified by its document and position: one index per level (NULLs are not equal in
-- a plain UNIQUE), the global one is the target of the idempotent sync.
CREATE UNIQUE INDEX vantios_knowledge_global_uq
    ON vantios_knowledge_chunks (doc_slug, position) WHERE tenant_id IS NULL;
CREATE UNIQUE INDEX vantios_knowledge_tenant_uq
    ON vantios_knowledge_chunks (tenant_id, doc_slug, position) WHERE tenant_id IS NOT NULL;
CREATE INDEX vantios_knowledge_search_idx ON vantios_knowledge_chunks USING GIN (search);

ALTER TABLE vantios_knowledge_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE vantios_knowledge_chunks FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON vantios_knowledge_chunks AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY knowledge_select ON vantios_knowledge_chunks AS RESTRICTIVE FOR SELECT
    USING (tenant_id IS NULL OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY knowledge_insert ON vantios_knowledge_chunks AS RESTRICTIVE FOR INSERT
    WITH CHECK (
        tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
        OR (tenant_id IS NULL AND pg_get_userbyid(
                (SELECT relowner FROM pg_class WHERE oid = 'vantios_knowledge_chunks'::regclass)
            ) = current_user));
CREATE POLICY knowledge_update ON vantios_knowledge_chunks AS RESTRICTIVE FOR UPDATE
    USING (
        tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
        OR (tenant_id IS NULL AND pg_get_userbyid(
                (SELECT relowner FROM pg_class WHERE oid = 'vantios_knowledge_chunks'::regclass)
            ) = current_user))
    WITH CHECK (
        tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
        OR (tenant_id IS NULL AND pg_get_userbyid(
                (SELECT relowner FROM pg_class WHERE oid = 'vantios_knowledge_chunks'::regclass)
            ) = current_user));
CREATE POLICY knowledge_delete ON vantios_knowledge_chunks AS RESTRICTIVE FOR DELETE
    USING (
        tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
        OR (tenant_id IS NULL AND pg_get_userbyid(
                (SELECT relowner FROM pg_class WHERE oid = 'vantios_knowledge_chunks'::regclass)
            ) = current_user));

GRANT SELECT, INSERT, UPDATE, DELETE ON vantios_knowledge_chunks TO vantegrate_app;

-- @backfill
-- The grant tables FORCE row-level security and a migration has no tenant context: walk the
-- tenants and set `app.tenant_id` for each one, exactly as 0047, 0053 and 0055 do.
DO $$
DECLARE t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        INSERT INTO permission_set_grants
            (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), s.tenant_id, s.id, 'tool', 'vantios-knowledge', 1024
        FROM permission_sets s
        WHERE s.tenant_id = t
          AND EXISTS (
              SELECT 1 FROM permission_set_grants g
              WHERE g.permission_set_id = s.id AND g.tenant_id = s.tenant_id
                AND g.resource_type = 'tool' AND g.resource_key = 'vantios'
                AND (g.actions_mask & 1024) = 1024)
        ON CONFLICT DO NOTHING;
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
