-- Arconte field-level security (arconte-field-permissions T1, S3): every Arconte document field has
-- its own `arconte_documents.<field>:read|edit` grant (closed by default, like records).
--
-- So nobody loses what they can do today, every permission set that holds `arconte_documents:edit`
-- (object action 4) gets `:edit` (+ the read it implies) on every field, and every set that holds
-- `arconte_documents:read` (object action 1) gets `:read` on every field. Field masks: read = 1,
-- edit = 4. Idempotent (re-running adds nothing; a field grant a set already has only gains bits)
-- and tenant-scoped (RLS: `app.tenant_id` is set per tenant, rows carry that tenant's id).
--
-- The 20 editable fields are the `FIELDS` of `arconte_documents.rs` plus `lines`.

-- @backfill
DO $$
DECLARE
    t uuid;
    f text;
    fields text[] := ARRAY[
        'documentType', 'letter', 'supplierName', 'supplierForeign', 'supplierTaxId', 'buyerName',
        'buyerTaxId', 'pointOfSale', 'documentNumber', 'issueDate', 'dueDate', 'paymentTerms',
        'currency', 'netAmount', 'nonTaxedAmount', 'vatAmount', 'perceptionsAmount', 'totalAmount',
        'cae', 'caeDueDate', 'lines'];
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        FOREACH f IN ARRAY fields LOOP
            INSERT INTO permission_set_grants
                (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
            SELECT public.gen_uuid_v7(), s.tenant_id, s.id, 'field', 'arconte_documents.' || f,
                   CASE WHEN (o.actions_mask & 4) = 4 THEN 5 ELSE 1 END
            FROM permission_sets s
            JOIN permission_set_grants o
              ON o.permission_set_id = s.id AND o.tenant_id = s.tenant_id
             AND o.resource_type = 'object' AND o.resource_key = 'arconte_documents'
             AND (o.actions_mask & 5) <> 0
            WHERE s.tenant_id = t
            ON CONFLICT (permission_set_id, resource_type, resource_key)
            DO UPDATE SET actions_mask = permission_set_grants.actions_mask | EXCLUDED.actions_mask;
        END LOOP;
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
