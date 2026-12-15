-- VantiOS knowledge base, vector stage (S3, T6): pgvector next to the full-text search of 0056.
--
-- 1. The `vector` extension must already exist in this database. It is NOT a trusted extension, so
--    the migrator (no superuser) cannot create it: `backend/db/harden_database.sql` (run by
--    `bootstrap.sql`, by the test runners per throwaway database and by ops on a host that existed
--    before pgvector) creates it as superuser. The Postgres image must ship it
--    (`pgvector/pgvector:pg17`). Failing here, with the reason, beats a bare "type vector does not
--    exist" halfway through.
-- 2. `embedding vector(1536)` (NULL until the row is embedded) and `embedding_model` (which model
--    made it: vectors of different models are never compared) on `vantios_knowledge_chunks`.
--    1536 is the size of the default model `openai/text-embedding-3-small`. A row is searched by
--    vector only when `embedding IS NOT NULL`; text search never depends on it.
-- 3. HNSW index on cosine distance (`<=>`), what `kb.search` orders by.
-- 4. RLS is untouched: the policies of 0056 are row-level (`tenant_id`), so they cover the new
--    columns as they covered the old ones. Only the owner connection writes a global row, hence
--    only it can set a global row's vector; a tenant session updates nothing of a global row.
-- 5. The query embedding is one row of `ai_usage_ledger` like any provider call (source
--    'embedding', no run), so the source CHECK of 0048 admits it.

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
        IF NOT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
            RAISE EXCEPTION 'pgvector is not installed in this Postgres server: run the pgvector/pgvector:pg17 image (docker-compose.yml, CI, ops/compose POSTGRES_IMAGE) instead of postgres:17'
                USING ERRCODE = 'feature_not_supported';
        END IF;
        RAISE EXCEPTION 'the extension "vector" is not created in this database: run backend/db/harden_database.sql (or CREATE EXTENSION vector) as a superuser, see docs/runbooks/pgvector.md'
            USING ERRCODE = 'feature_not_supported';
    END IF;
END $$;

ALTER TABLE vantios_knowledge_chunks
    ADD COLUMN embedding vector(1536),
    ADD COLUMN embedding_model TEXT CHECK (char_length(embedding_model) BETWEEN 1 AND 200),
    ADD CONSTRAINT vantios_knowledge_embedding_pair
        CHECK ((embedding IS NULL) = (embedding_model IS NULL));

CREATE INDEX vantios_knowledge_embedding_idx
    ON vantios_knowledge_chunks USING hnsw (embedding vector_cosine_ops);

ALTER TABLE ai_usage_ledger DROP CONSTRAINT ai_usage_ledger_source_check;
ALTER TABLE ai_usage_ledger ADD CONSTRAINT ai_usage_ledger_source_check
    CHECK (source IN (
        'chat_web', 'chat_desktop', 'chat_mobile', 'event_batch', 'ocr', 'voice', 'playground',
        'embedding'
    ));
