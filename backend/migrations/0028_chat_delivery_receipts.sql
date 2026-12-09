-- T66 (S36, S39, ADR-0001 D56): Meta's `delivered` and `read` status webhooks (T63) are recorded
-- on the outbox row so the console can show them. Both are set once, by the receipt handler,
-- and never move backwards (the store keeps the first value); the dispatcher's own columns are
-- unchanged. NULL = not reported (yet).
ALTER TABLE chat_outbound_messages
    ADD COLUMN delivered_at TIMESTAMPTZ,
    ADD COLUMN read_at      TIMESTAMPTZ;

GRANT UPDATE (delivered_at, read_at) ON chat_outbound_messages TO vantegrate_app;
