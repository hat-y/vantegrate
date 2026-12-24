-- Every AI spend with the application it belongs to (odd/tasks/setup-vantegrate-look.md, T26).
--
-- 1. `app`: slug of the application the spend belongs to, set by the server. NULL is VantiOS used
--    outside an application. Rows of before keep NULL: their app is read from the run's context.
-- 2. `cost_known`: false when the provider or the n8n flow did not report a cost. The row counts
--    the use with cost 0, and the page can say that a cost is missing instead of showing it as free.
-- 3. New sources: Arconte reading and its model comparison, the assistant that answers customer
--    chats, the summaries of the console and the test of the assistant.
--
-- Additive: the previous API version keeps writing and reading the ledger.

ALTER TABLE ai_usage_ledger
    ADD COLUMN app TEXT CHECK (char_length(app) BETWEEN 1 AND 64),
    ADD COLUMN cost_known BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE ai_usage_ledger DROP CONSTRAINT ai_usage_ledger_source_check;
ALTER TABLE ai_usage_ledger ADD CONSTRAINT ai_usage_ledger_source_check
    CHECK (source IN (
        'chat_web', 'chat_desktop', 'chat_mobile', 'event_batch', 'ocr', 'voice', 'playground',
        'embedding', 'arconte_read', 'arconte_test', 'chat_bot', 'chat_summary', 'assistant_test'
    ));
