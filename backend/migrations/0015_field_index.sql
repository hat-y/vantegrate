-- T10e1 (L101, L102, ADR-0001 D38): the typed index of indexed fields, Salesforce MT_Indexes
-- style. One row per (record, field with is_indexed), holding the field's value in the column of
-- its kind, kept by the app in the same transaction as every record write (create, patch, soft
-- delete, restore) through one upsert (`TenantTx::sync_field_index`). Values that do not parse as
-- the kind are NULL. Sorts, keyset and comparison filters on indexed fields read these columns
-- (T10e2) instead of casting the JSON, which Postgres cannot index (`pg_input_is_valid` and
-- text->timestamptz are not IMMUTABLE). `isIndexed` is create-only, so a field is indexed from its
-- creation and no promotion status exists.

CREATE TABLE custom_object_field_index (
    tenant_id  UUID NOT NULL REFERENCES tenants (id),
    object_id  UUID NOT NULL,
    field_id   UUID NOT NULL,
    record_id  UUID NOT NULL,
    num_value  NUMERIC,
    date_value TIMESTAMPTZ,
    text_value TEXT,
    bool_value BOOLEAN,
    -- A copy of the record's soft-delete state, so the indexes below can skip deleted records.
    deleted    BOOLEAN NOT NULL DEFAULT false,
    PRIMARY KEY (record_id, field_id),
    FOREIGN KEY (record_id, tenant_id)
        REFERENCES custom_object_records (id, tenant_id) ON DELETE CASCADE,
    FOREIGN KEY (field_id, tenant_id)
        REFERENCES field_definitions (id, tenant_id) ON DELETE CASCADE,
    FOREIGN KEY (object_id, tenant_id)
        REFERENCES object_definitions (id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX custom_object_field_index_num_idx
    ON custom_object_field_index (tenant_id, field_id, num_value, record_id) WHERE NOT deleted;
CREATE INDEX custom_object_field_index_date_idx
    ON custom_object_field_index (tenant_id, field_id, date_value, record_id) WHERE NOT deleted;
CREATE INDEX custom_object_field_index_text_idx
    ON custom_object_field_index (tenant_id, field_id, text_value, record_id) WHERE NOT deleted;
CREATE INDEX custom_object_field_index_bool_idx
    ON custom_object_field_index (tenant_id, field_id, bool_value, record_id) WHERE NOT deleted;

ALTER TABLE custom_object_field_index ENABLE ROW LEVEL SECURITY;
ALTER TABLE custom_object_field_index FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON custom_object_field_index AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON custom_object_field_index AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Minimum grants (S19): rows are upserted (values and the deleted flag), never deleted by the app.
GRANT SELECT, INSERT ON custom_object_field_index TO vantegrate_app;
GRANT UPDATE (num_value, date_value, text_value, bool_value, deleted)
    ON custom_object_field_index TO vantegrate_app;

-- Back-fill the records that already exist (RLS is forced, but the migrator owns the table).
INSERT INTO custom_object_field_index
    (tenant_id, object_id, field_id, record_id, num_value, date_value, text_value, bool_value, deleted)
SELECT r.tenant_id, r.object_id, f.id, r.id,
       CASE WHEN f.kind = 'number' AND pg_input_is_valid(r.data ->> k.key, 'numeric')
            THEN (r.data ->> k.key)::numeric END,
       CASE WHEN f.kind = 'date' AND pg_input_is_valid(r.data ->> k.key, 'timestamptz')
            THEN (r.data ->> k.key)::timestamptz END,
       CASE WHEN f.kind NOT IN ('number', 'date', 'boolean') THEN r.data ->> k.key END,
       CASE WHEN f.kind = 'boolean' AND pg_input_is_valid(r.data ->> k.key, 'boolean')
            THEN (r.data ->> k.key)::boolean END,
       r.deleted_at IS NOT NULL
FROM custom_object_records r
JOIN field_definitions f ON f.object_id = r.object_id AND f.tenant_id = r.tenant_id AND f.is_indexed
CROSS JOIN LATERAL (SELECT regexp_replace(f.api_name, '__c$', '') AS key) k;
