-- T10e1 fix (L105, verifier B1/B2): the back-fill of 0015 read nothing when run as
-- vantegrate_migrator, because custom_object_records and field_definitions FORCE row-level
-- security and a migration has no tenant context. This back-fill walks the tenants and sets
-- `app.tenant_id` for each one, exactly as the app does. Text-like values keep a bounded prefix
-- (512 characters, at most 2 KB of UTF-8) so an index row always fits a btree entry (2704 bytes);
-- text filters use the JSON, and uniqueness keeps its own locks, so the prefix only drives sorts.
-- Same extraction as `TenantTx::sync_field_index`; the upsert also re-bounds any row 0015 wrote.

DO $$
DECLARE t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        INSERT INTO custom_object_field_index
            (tenant_id, object_id, field_id, record_id, num_value, date_value, text_value,
             bool_value, deleted)
        SELECT r.tenant_id, r.object_id, f.id, r.id,
               CASE WHEN f.kind = 'number' AND pg_input_is_valid(r.data ->> k.key, 'numeric')
                    THEN (r.data ->> k.key)::numeric END,
               CASE WHEN f.kind = 'date' AND pg_input_is_valid(r.data ->> k.key, 'timestamptz')
                    THEN (r.data ->> k.key)::timestamptz END,
               CASE WHEN f.kind NOT IN ('number', 'date', 'boolean')
                    THEN left(r.data ->> k.key, 512) END,
               CASE WHEN f.kind = 'boolean' AND pg_input_is_valid(r.data ->> k.key, 'boolean')
                    THEN (r.data ->> k.key)::boolean END,
               r.deleted_at IS NOT NULL
        FROM custom_object_records r
        JOIN field_definitions f
          ON f.object_id = r.object_id AND f.tenant_id = r.tenant_id AND f.is_indexed
        CROSS JOIN LATERAL (SELECT regexp_replace(f.api_name, '__c$', '') AS key) k
        ON CONFLICT (record_id, field_id) DO UPDATE SET
            num_value = EXCLUDED.num_value, date_value = EXCLUDED.date_value,
            text_value = EXCLUDED.text_value, bool_value = EXCLUDED.bool_value,
            deleted = EXCLUDED.deleted;
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
