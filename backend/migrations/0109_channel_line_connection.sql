-- S29: what connecting a line with Meta found, and the lease that keeps one operation per line.
-- Lines that already existed were set up by hand in Meta's panel: `predates_connect` keeps them
-- shown as working until a test, a disconnect or a manual setup gives evidence either way.
ALTER TABLE channel_lines
    ADD COLUMN customer_phone TEXT,
    ADD COLUMN verified_name TEXT,
    ADD COLUMN connected_at TIMESTAMPTZ,
    ADD COLUMN first_message_at TIMESTAMPTZ,
    ADD COLUMN key_rejected_at TIMESTAMPTZ,
    -- When the newest thing known about the key happened: an older answer changes nothing.
    ADD COLUMN key_checked_at TIMESTAMPTZ,
    ADD COLUMN operation_id UUID,
    ADD COLUMN operation_until TIMESTAMPTZ,
    ADD COLUMN predates_connect BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE channel_lines ALTER COLUMN predates_connect SET DEFAULT FALSE;

GRANT UPDATE (customer_phone, verified_name, connected_at, first_message_at, key_rejected_at,
              key_checked_at, operation_id, operation_until, predates_connect)
    ON channel_lines TO vantegrate_app;
