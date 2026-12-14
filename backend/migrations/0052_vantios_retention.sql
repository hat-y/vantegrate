-- VantiOS retention (S16) and the user's own conversation management (S17).
--
-- A conversation is removed in two steps: the owner's delete is soft (`deleted_at`, 0046) and the
-- daily retention job physically deletes it: threads idle for the tenant's `retention_days` and
-- threads soft-deleted more than 24 h ago. Its children (messages, run events, pending actions)
-- go with it, so the three foreign keys to `ai_threads` become ON DELETE CASCADE. Referential
-- actions run as the table owner and are not filtered by RLS, which is why the app role gets
-- DELETE on `ai_threads` ONLY (no DELETE on the children: they can never be removed alone).
--
-- Nothing else changes: `ai_usage_ledger` has no foreign key to threads (cost history is kept)
-- and `setup_audit_trail` is not touched. The migration is additive: same columns, same RLS,
-- same indexes; only the delete rule of three constraints and one grant.

DO $$
DECLARE
    child text;
    fks text[];
BEGIN
    FOREACH child IN ARRAY ARRAY['ai_messages', 'ai_run_events', 'ai_pending_actions'] LOOP
        SELECT array_agg(c.conname::text) INTO fks
        FROM pg_constraint c
        WHERE c.conrelid = child::regclass
          AND c.confrelid = 'ai_threads'::regclass
          AND c.contype = 'f'
          AND EXISTS (
              SELECT 1
              FROM pg_attribute a
              WHERE a.attrelid = c.conrelid
                AND a.attnum = ANY (c.conkey)
                AND a.attname = 'thread_id'
          );
        IF coalesce(cardinality(fks), 0) <> 1 THEN
            RAISE EXCEPTION '% must have exactly one foreign key on thread_id to ai_threads, found %',
                child, coalesce(cardinality(fks), 0);
        END IF;
        EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', child, fks[1]);
        EXECUTE format(
            'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (thread_id, tenant_id) '
            'REFERENCES ai_threads (id, tenant_id) ON DELETE CASCADE',
            child, fks[1]
        );
    END LOOP;
END
$$;

GRANT DELETE ON ai_threads TO vantegrate_app;
