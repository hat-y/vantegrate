-- «Administrador del sistema» holds every grant the product defines (setup-vantegrate-look T22,
-- S19c). It is the set with the `system_administrator` identifier that already holds
-- `setup:manage`: a tenant set that merely uses that identifier stays as it is, holding
-- `setup:manage` under another identifier gives nothing, and no other set is touched.
--
-- `grant_system_administrator` adds what the set of ONE tenant lacks and ORs missing bits into what
-- it has; nothing is ever removed or narrowed:
--   * `setup:manage`,
--   * every tool in `p_tools` (the code's `all_tools()`, repeated below for existing tenants),
--   * `app.<slug>:visible` for every app, `tab.<app>.<slug>:available+visible` for every tab of the
--     tenant (the retired Procesar pilot tab excepted),
--   * read, create, edit, delete, view_all and modify_all on every object, and read + edit on every
--     field (field security is fail-closed), inactive ones included,
--   * `arconte_documents` read + edit + delete and its fields (`p_arconte_fields`).
-- A grant of a module the tenant has not contracted opens nothing: licences are checked apart.
-- `provision` and the seed call the same function (there with `p_include_managed = false`: a set
-- managed from the repository is exactly what its file says).
--
-- It also retires `tab.arconte.process`: where the tenant has no such tab, the stored grant goes.
--
-- The app role has no UPDATE on grants, hence delete + insert with the same id (the tests replay
-- the block as that role). Idempotent and tenant-scoped (RLS: `app.tenant_id` is set per tenant
-- and every row carries that tenant's id), like 0083. A tool added later needs its own migration
-- calling this function with it (a test fails otherwise).

CREATE FUNCTION grant_system_administrator(
    p_tenant uuid,
    p_tools text[],
    p_arconte_fields text[],
    p_include_managed boolean
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    r record;
BEGIN
    FOR r IN
        WITH admin AS (
            SELECT id FROM permission_sets AS s
            WHERE s.tenant_id = p_tenant AND s."key" = 'system_administrator'
              AND (p_include_managed OR NOT s.managed_by_repo)
              AND EXISTS (
                  SELECT 1 FROM permission_set_grants m
                  WHERE m.permission_set_id = s.id AND m.tenant_id = s.tenant_id
                    AND m.resource_type = 'setup' AND m.resource_key = 'setup'
                    AND (m.actions_mask & 512) = 512)
        ), want (kind, res, mask) AS (
            SELECT 'setup', 'setup', 512
            UNION ALL
            SELECT 'tool', tool, 1024 FROM unnest(p_tools) AS tool
            UNION ALL
            SELECT 'app', slug, 128 FROM meta_apps WHERE tenant_id = p_tenant
            UNION ALL
            SELECT 'tab', a.slug || '.' || t.slug, 192
            FROM meta_tabs t
            JOIN meta_apps a ON a.id = t.app_id AND a.tenant_id = t.tenant_id
            WHERE t.tenant_id = p_tenant
              AND t.component_key IS DISTINCT FROM 'ArconteProcessPage'
            UNION ALL
            SELECT 'object', permission_resource, 63
            FROM object_definitions WHERE tenant_id = p_tenant
            UNION ALL
            SELECT 'field', o.permission_resource || '.' || regexp_replace(f.api_name, '__c$', ''), 5
            FROM field_definitions f
            JOIN object_definitions o ON o.id = f.object_id AND o.tenant_id = f.tenant_id
            WHERE f.tenant_id = p_tenant
            UNION ALL
            SELECT 'object', 'arconte_documents', 13
            UNION ALL
            SELECT 'field', 'arconte_documents.' || field, 5
            FROM unnest(p_arconte_fields) AS field
        ), merged AS (
            SELECT kind, res, bit_or(mask) AS mask FROM want GROUP BY kind, res
        )
        SELECT admin.id AS set_id, w.kind, w.res, w.mask,
               g.id AS grant_id, g.actions_mask AS held, g.created_at
        FROM admin
        CROSS JOIN merged w
        LEFT JOIN permission_set_grants g ON g.permission_set_id = admin.id
            AND g.tenant_id = p_tenant AND g.resource_type = w.kind AND g.resource_key = w.res
        WHERE g.id IS NULL OR (g.actions_mask & w.mask) <> w.mask
    LOOP
        DELETE FROM permission_set_grants WHERE id = r.grant_id AND tenant_id = p_tenant;
        INSERT INTO permission_set_grants
            (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask, created_at)
        VALUES (COALESCE(r.grant_id, public.gen_uuid_v7()), p_tenant, r.set_id, r.kind, r.res,
                COALESCE(r.held, 0) | r.mask, COALESCE(r.created_at, now()));
    END LOOP;
END $$;

-- @backfill
DO $$
DECLARE
    t uuid;
    tools text[] := ARRAY[
        'login-as', 'user-photos', 'arconte_approve', 'arconte_export', 'arconte_reprocess',
        'arconte-settings', 'chat-folders', 'bot-environment', 'assistant-runtime',
        'chat-console-read', 'chat-console-send', 'chat-console-take-control',
        'chat-console-return-control', 'chat-console-transfer', 'chat-console-close',
        'chat-console-dismiss', 'email-mailbox', 'external-credentials', 'vantios',
        'vantios-attachments', 'vantios-voice', 'vantios-usage', 'vantios-models',
        'vantios-conversations', 'vantios-knowledge', 'vantios-arconte-read',
        'vantios-sellium-read', 'vantios-console-read', 'vantios-records-read',
        'vantios-visual-stats', 'vantios-users-read', 'vantios-arconte-approve',
        'vantios-arconte-reprocess', 'vantios-arconte-export', 'vantios-arconte-edit-fields',
        'vantios-console-assign', 'vantios-console-close', 'vantios-console-reopen',
        'vantios-console-take-control', 'vantios-console-return-control',
        'vantios-records-create', 'vantios-records-update', 'vantios-records-delete',
        'vantios-records-restore', 'vantios-orders-confirm', 'vantios-orders-cancel',
        'vantios-orders-rollback', 'vantios-orders-ship', 'vantios-orders-deliver',
        'vantios-users-create'];
    arconte_fields text[] := ARRAY[
        'documentType', 'letter', 'supplierName', 'supplierForeign', 'supplierTaxId', 'buyerName',
        'buyerTaxId', 'pointOfSale', 'documentNumber', 'issueDate', 'dueDate', 'paymentTerms',
        'currency', 'netAmount', 'nonTaxedAmount', 'vatAmount', 'perceptionsAmount', 'totalAmount',
        'cae', 'caeDueDate', 'lines'];
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);

        DELETE FROM permission_set_grants
        WHERE tenant_id = t AND resource_type = 'tab' AND resource_key = 'arconte.process'
          AND NOT EXISTS (
              SELECT 1 FROM meta_tabs x
              JOIN meta_apps a ON a.id = x.app_id AND a.tenant_id = x.tenant_id
              WHERE x.tenant_id = t AND a.slug = 'arconte' AND x.slug = 'process');
        DELETE FROM muting_permission_set_grants
        WHERE tenant_id = t AND resource_type = 'tab' AND resource_key = 'arconte.process'
          AND NOT EXISTS (
              SELECT 1 FROM meta_tabs x
              JOIN meta_apps a ON a.id = x.app_id AND a.tenant_id = x.tenant_id
              WHERE x.tenant_id = t AND a.slug = 'arconte' AND x.slug = 'process');

        PERFORM grant_system_administrator(t, tools, arconte_fields, true);
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
