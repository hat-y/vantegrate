-- T55: audit rows are ordered by when they were written, not by when their transaction started.
-- `now()` is the transaction start, so a transaction that began first but committed last got an
-- earlier `created_at` than a causally earlier commit. `clock_timestamp()` is the wall clock at
-- insert time. Only the append-only audit tables change; existing rows are not rewritten.
ALTER TABLE custom_object_record_audit ALTER COLUMN created_at SET DEFAULT clock_timestamp();
ALTER TABLE setup_audit_trail          ALTER COLUMN created_at SET DEFAULT clock_timestamp();
