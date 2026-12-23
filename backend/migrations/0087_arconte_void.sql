-- Void instead of delete (arconte-amounts-documents S7-S9). An exported document can no longer be
-- deleted: it is voided. `voided` is final, keeps the document with who, when and why, and counts
-- in no total.
--
-- Schema: the status gains `voided` and three nullable columns. No existing row is rewritten.
ALTER TABLE arconte_documents
    ADD COLUMN voided_at TIMESTAMPTZ,
    ADD COLUMN voided_by UUID,
    ADD COLUMN void_reason TEXT,
    DROP CONSTRAINT arconte_documents_status_check,
    ADD CONSTRAINT arconte_documents_status_check CHECK (status IN
        ('processing', 'review', 'validated', 'approved', 'exported', 'error', 'voided')),
    ADD CONSTRAINT arconte_documents_voided_check CHECK (status <> 'voided' OR (
        voided_at IS NOT NULL AND voided_by IS NOT NULL AND void_reason IS NOT NULL
        AND char_length(void_reason) BETWEEN 1 AND 500)),
    ADD CONSTRAINT arconte_documents_voided_by_fk
        FOREIGN KEY (voided_by, tenant_id) REFERENCES users (id, tenant_id);

-- Voiding has its own grant, `tool.arconte_void` (execute, 1024). So nobody loses the ability to
-- retire a wrong invoice, every permission set that holds `arconte_documents:delete` (object
-- action 8) receives it; it stays visible and revocable in Conjuntos de permisos.
--
-- A muting set that takes that delete (8) away from its group takes `tool.arconte_void` away too:
-- otherwise the backfill above would give its people a power they did not have.
--
-- INSERT-only, idempotent and tenant-scoped (RLS: `app.tenant_id` is set per tenant and every row
-- carries that tenant's id), one tenant at a time like 0080.

-- @backfill
DO $$
DECLARE
    t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        INSERT INTO permission_set_grants
            (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), s.tenant_id, s.id, 'tool', 'arconte_void', 1024
        FROM permission_sets s
        WHERE s.tenant_id = t AND EXISTS (
            SELECT 1 FROM permission_set_grants o
            WHERE o.permission_set_id = s.id AND o.tenant_id = s.tenant_id
              AND o.resource_type = 'object' AND o.resource_key = 'arconte_documents'
              AND (o.actions_mask & 8) = 8)
        ON CONFLICT (permission_set_id, resource_type, resource_key) DO NOTHING;

        INSERT INTO muting_permission_set_grants
            (id, tenant_id, muting_permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), m.tenant_id, m.id, 'tool', 'arconte_void', 1024
        FROM muting_permission_sets m
        WHERE m.tenant_id = t AND EXISTS (
            SELECT 1 FROM muting_permission_set_grants o
            WHERE o.muting_permission_set_id = m.id AND o.tenant_id = m.tenant_id
              AND o.resource_type = 'object' AND o.resource_key = 'arconte_documents'
              AND (o.actions_mask & 8) = 8)
        ON CONFLICT (muting_permission_set_id, resource_type, resource_key) DO NOTHING;
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
