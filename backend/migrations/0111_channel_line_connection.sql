-- S29: what connecting a line with Meta found, and the lease that keeps one operation per line.
-- Lines that already existed were set up by hand in Meta's panel: `predates_connect` keeps them
-- shown as working until a test, a disconnect or a manual setup gives evidence either way.
-- As in 0113: a long transaction makes this fail and run again, never queue the chat behind it.
SET LOCAL lock_timeout = '5s';

ALTER TABLE channel_lines
    ADD COLUMN customer_phone TEXT,
    ADD COLUMN verified_name TEXT,
    ADD COLUMN connected_at TIMESTAMPTZ,
    ADD COLUMN first_message_at TIMESTAMPTZ,
    -- The key changed and Meta has not accepted it since: the line is not shown as working.
    ADD COLUMN key_unproven BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN operation_id UUID,
    ADD COLUMN operation_until TIMESTAMPTZ,
    ADD COLUMN predates_connect BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE channel_lines ALTER COLUMN predates_connect SET DEFAULT FALSE;

GRANT UPDATE (customer_phone, verified_name, connected_at, first_message_at, key_unproven,
              operation_id, operation_until, predates_connect)
    ON channel_lines TO vantegrate_app;

-- A refusal belongs to the key, so to every line that uses it. `checked_at` dates the newest thing
-- known about it: an older answer changes nothing. `previous_*` is the value replaced last, sealed,
-- accepted until `previous_until` (the verification word of a manual setup).
ALTER TABLE external_credentials
    ADD COLUMN rejected_at TIMESTAMPTZ,
    ADD COLUMN checked_at TIMESTAMPTZ,
    ADD COLUMN previous_ciphertext BYTEA,
    ADD COLUMN previous_nonce BYTEA,
    ADD COLUMN previous_key_id TEXT,
    ADD COLUMN previous_until TIMESTAMPTZ;

GRANT UPDATE (rejected_at, checked_at, previous_ciphertext, previous_nonce, previous_key_id,
              previous_until)
    ON external_credentials TO vantegrate_app;
