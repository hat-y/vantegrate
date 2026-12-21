-- Arconte administrators and feature switches, Salesforce style (arconte-fls-followups T5, S5/S6).
--
-- Until now `setup:manage` passed every Arconte capability and every field check implicitly. The
-- API no longer lets it through: an administrator holds Arconte like anybody, with explicit grants
-- of its permission set that stay visible and revocable in Conjuntos de permisos. So no
-- administrator loses what they could do, every permission set that holds `setup:manage` (action
-- 512) receives, additively:
--   * the object `arconte_documents` read + edit + delete (1 | 4 | 8; masks only gain bits),
--   * the 21 field grants `arconte_documents.<field>` read + edit (1 | 4),
--   * the tools `arconte_approve`, `arconte_export` and `arconte_reprocess` (execute, 1024),
--   * `arconte-settings` (execute): the Setup surface of the feature switches (S6), which from now
--     on writes with its own grant instead of `setup:manage`.
-- VantiOS action grants (`tool.vantios-arconte-*`) were never given by `setup:manage`, so none is
-- added here. Every permission set that holds the object `arconte_documents:edit` (action 4) also
-- gets `arconte_reprocess`: Releer, a user-run feature, now asks its own grant on top of the edit
-- it always asked (S6), so whoever could re-read a document still can.
--
-- The switches themselves (`arconte_settings.features`: Reread, Agreement, WhatsAppIntake,
-- WhatsAppReply, EmailIntake) are unchanged: the tenant switch decides whether the feature exists,
-- the grants decide who may use it or change the switch.
--
-- Idempotent (a re-run adds nothing; an existing grant only gains bits, never loses one) and
-- tenant-scoped (RLS: `app.tenant_id` is set per tenant and every row carries that tenant's id),
-- one tenant at a time exactly like 0078.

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
    admin_tools text[] := ARRAY['arconte_approve', 'arconte_export', 'arconte_reprocess',
                                'arconte-settings'];
    k text;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);

        -- The object: read, edit and delete (what `setup:manage` implicitly passed).
        INSERT INTO permission_set_grants
            (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), s.tenant_id, s.id, 'object', 'arconte_documents', 13
        FROM permission_sets s
        WHERE s.tenant_id = t AND EXISTS (
            SELECT 1 FROM permission_set_grants m
            WHERE m.permission_set_id = s.id AND m.tenant_id = s.tenant_id
              AND m.resource_type = 'setup' AND m.resource_key = 'setup'
              AND (m.actions_mask & 512) = 512)
        ON CONFLICT (permission_set_id, resource_type, resource_key)
        DO UPDATE SET actions_mask = permission_set_grants.actions_mask | EXCLUDED.actions_mask;

        -- Every field: read + edit.
        FOREACH f IN ARRAY fields LOOP
            INSERT INTO permission_set_grants
                (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
            SELECT public.gen_uuid_v7(), s.tenant_id, s.id, 'field', 'arconte_documents.' || f, 5
            FROM permission_sets s
            WHERE s.tenant_id = t AND EXISTS (
                SELECT 1 FROM permission_set_grants m
                WHERE m.permission_set_id = s.id AND m.tenant_id = s.tenant_id
                  AND m.resource_type = 'setup' AND m.resource_key = 'setup'
                  AND (m.actions_mask & 512) = 512)
            ON CONFLICT (permission_set_id, resource_type, resource_key)
            DO UPDATE SET actions_mask = permission_set_grants.actions_mask | EXCLUDED.actions_mask;
        END LOOP;

        -- The tools (approve, export, Releer, the switches' Setup surface).
        FOREACH k IN ARRAY admin_tools LOOP
            INSERT INTO permission_set_grants
                (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
            SELECT public.gen_uuid_v7(), s.tenant_id, s.id, 'tool', k, 1024
            FROM permission_sets s
            WHERE s.tenant_id = t AND EXISTS (
                SELECT 1 FROM permission_set_grants m
                WHERE m.permission_set_id = s.id AND m.tenant_id = s.tenant_id
                  AND m.resource_type = 'setup' AND m.resource_key = 'setup'
                  AND (m.actions_mask & 512) = 512)
            ON CONFLICT (permission_set_id, resource_type, resource_key)
            DO UPDATE SET actions_mask = permission_set_grants.actions_mask | EXCLUDED.actions_mask;
        END LOOP;

        -- Releer for whoever could already re-read (object edit).
        INSERT INTO permission_set_grants
            (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), s.tenant_id, s.id, 'tool', 'arconte_reprocess', 1024
        FROM permission_sets s
        WHERE s.tenant_id = t AND EXISTS (
            SELECT 1 FROM permission_set_grants o
            WHERE o.permission_set_id = s.id AND o.tenant_id = s.tenant_id
              AND o.resource_type = 'object' AND o.resource_key = 'arconte_documents'
              AND (o.actions_mask & 4) = 4)
        ON CONFLICT (permission_set_id, resource_type, resource_key)
        DO UPDATE SET actions_mask = permission_set_grants.actions_mask | EXCLUDED.actions_mask;
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
