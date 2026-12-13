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
    fk record;
BEGIN
    FOREACH child IN ARRAY ARRAY['ai_messages', 'ai_run_events', 'ai_pending_actions'] LOOP
        FOR fk IN
            SELECT c.conname
            FROM pg_constraint c
            WHERE c.conrelid = child::regclass
              AND c.confrelid = 'ai_threads'::regclass
              AND c.contype = 'f'
        LOOP
            EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', child, fk.conname);
        END LOOP;
        EXECUTE format(
            'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (thread_id, tenant_id) '
            'REFERENCES ai_threads (id, tenant_id) ON DELETE CASCADE',
            child, child || '_thread_fk'
        );
    END LOOP;
END
$$;

GRANT DELETE ON ai_threads TO vantegrate_app;
