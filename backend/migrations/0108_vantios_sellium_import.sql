-- VantiOS brings an Excel in (sellium-loads S3-S5).
--
-- 1. VantiOS takes spreadsheets as attachments (kind `sheet`: `.xlsx` and CSV). Only widens the
--    two CHECKs of 0061: the previous API keeps writing what it wrote.
-- 2. `tool.vantios-sellium-import:execute` (the action `sellium.import`, on top of
--    `tool.sellium-import:execute` and the object's create/edit) goes to «Administrador del
--    sistema» alone, like the import itself (0104).
ALTER TABLE ai_attachments
    DROP CONSTRAINT ai_attachments_kind_check,
    ADD CONSTRAINT ai_attachments_kind_check
        CHECK (kind IN ('image', 'pdf', 'docx', 'text', 'sheet')),
    DROP CONSTRAINT ai_attachments_content_type_check,
    ADD CONSTRAINT ai_attachments_content_type_check CHECK (content_type IN (
        'image/png', 'image/jpeg', 'image/webp', 'application/pdf',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'text/plain', 'text/markdown',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv'
    ));

-- @backfill
DO $$
DECLARE
    t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        PERFORM grant_system_administrator(
            t, ARRAY['vantios-sellium-import'], ARRAY[]::text[], true);
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
