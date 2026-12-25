-- A grant per step of an order (sellium-records S19). Editing an order no longer allows moving it:
--   tool.sellium-orders-confirm   Confirm, and go back to draft (which also keeps modify_all)
--   tool.sellium-orders-dispatch  Ship, deliver
--   tool.sellium-orders-cancel    Cancel
--
-- Summarizing a conversation with AI gets `tool.chat-console-summarize` (S20), given to every set
-- that reads the chat console today and muted where that is muted.
--
-- Nobody gains or loses a step: every permission set that edits orders (object action 4) receives
-- the three (execute, 1024), every muting set that takes that edit away takes the three too, and
-- «Administrador del sistema» gets them through the rule of 0084.
--
-- The second half creates the two ready read-only sets (below).
--
-- One thing does widen (sellium-records S19, L36): shipping and delivering follow who sees the
-- order, so who edits orders and sees all of them may now dispatch the orders of others. Confirming
-- and cancelling the orders of others stay as before.
--
-- `tool.vantios-orders-write` (S28: create an order with its products and change them through
-- VantiOS) goes to «Administrador del sistema» alone: VantiOS could not do it before.
--
-- INSERT-only for other sets, idempotent and tenant-scoped, one tenant at a time like 0087.

-- Two ready sets that only read (S20), assigned to nobody: «Consulta de Sellium», where the
-- tenant has Sellium, and «Consulta de Arconte», where it has the arconte licence. Apps and tabs
-- visible, objects read + view_all, every field read but the platform's product cost, the chat
-- console read; nothing that writes, sends, approves or configures. They are ordinary sets:
-- `ready_permission_sets` remembers each one was offered, so a deleted one stays deleted, and a
-- tenant that already has a set with that identifier or name keeps its own. A tenant licensed
-- later gets it at its next `provision`, which calls the same function. Fields created later are
-- not added.
CREATE TABLE ready_permission_sets (
    tenant_id  UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    set_key    TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, set_key)
);
ALTER TABLE ready_permission_sets ENABLE ROW LEVEL SECURITY;
ALTER TABLE ready_permission_sets FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON ready_permission_sets AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON ready_permission_sets AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- The app role reads it (under RLS), so the grant section below can be replayed as that role.
GRANT SELECT ON ready_permission_sets TO vantegrate_app;

-- Runs inside `app.tenant_id` = p_tenant. Only the owner role calls it (migration, seed).
CREATE FUNCTION ensure_ready_permission_sets(p_tenant uuid, p_arconte_fields text[])
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    r record;
    v_set uuid;
BEGIN
    FOR r IN
        SELECT * FROM (VALUES
            ('sellium_read_only', 'Consulta de Sellium', 'sellium',
             'Solo lectura de Sellium: clientes, productos (sin el costo), categorías, pedidos y la consola. No crea ni cambia nada.'),
            ('arconte_read_only', 'Consulta de Arconte', 'arconte',
             'Solo lectura de Arconte: documentos, estadísticas y la consola. No cambia nada.')
        ) AS ready (set_key, label, app, description)
        WHERE NOT EXISTS (
                SELECT 1 FROM ready_permission_sets offered
                WHERE offered.tenant_id = p_tenant AND offered.set_key = ready.set_key)
          AND EXISTS (
                SELECT 1 FROM meta_apps a WHERE a.tenant_id = p_tenant AND a.slug = ready.app)
          AND (ready.app <> 'arconte' OR EXISTS (
                SELECT 1 FROM tenant_modules l
                WHERE l.tenant_id = p_tenant AND l.module_key = 'arconte'))
    LOOP
        INSERT INTO ready_permission_sets (tenant_id, set_key) VALUES (p_tenant, r.set_key);
        CONTINUE WHEN EXISTS (
            SELECT 1 FROM permission_sets s
            WHERE s.tenant_id = p_tenant
              AND (s."key" = r.set_key OR lower(btrim(s.label)) = lower(r.label)));
        v_set := public.gen_uuid_v7();
        INSERT INTO permission_sets (id, tenant_id, "key", label, description)
        VALUES (v_set, p_tenant, r.set_key, r.label, r.description);

        WITH tabs AS (
            SELECT a.slug AS app, t.slug AS tab, t.object_id
            FROM meta_tabs t
            JOIN meta_apps a ON a.id = t.app_id AND a.tenant_id = t.tenant_id
            WHERE t.tenant_id = p_tenant AND a.slug = r.app
              AND t.component_key IS DISTINCT FROM 'ArconteProcessPage'
        ), objects AS (
            SELECT o.id, o.permission_resource AS resource
            FROM object_definitions o
            WHERE o.tenant_id = p_tenant
              AND (o.id IN (SELECT object_id FROM tabs)
                   OR (r.app = 'sellium' AND o.is_system
                       AND o.api_name IN ('Category', 'Customer', 'Product', 'Order')))
        ), want (kind, res, mask) AS (
            SELECT 'app', r.app, 128
            UNION ALL
            SELECT 'tab', app || '.' || tab, 192 FROM tabs
            UNION ALL
            SELECT 'tool', 'chat-console-read', 1024
            UNION ALL
            SELECT 'object', resource, 17 FROM objects
            UNION ALL
            SELECT 'field', o.resource || '.' || regexp_replace(f.api_name, '__c$', ''), 1
            FROM objects o
            JOIN field_definitions f ON f.object_id = o.id AND f.tenant_id = p_tenant
            WHERE NOT (f.is_standard AND o.resource = 'products' AND f.api_name = 'costCents')
            UNION ALL
            SELECT 'object', 'arconte_documents', 17 WHERE r.app = 'arconte'
            UNION ALL
            SELECT 'field', 'arconte_documents.' || field, 1
            FROM unnest(p_arconte_fields) AS field WHERE r.app = 'arconte'
        )
        INSERT INTO permission_set_grants
            (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), p_tenant, v_set, kind, res, bit_or(mask)
        FROM want GROUP BY kind, res;
    END LOOP;
END $$;

-- @backfill
DO $$
DECLARE
    t uuid;
    steps text[] := ARRAY['sellium-orders-confirm', 'sellium-orders-dispatch',
                          'sellium-orders-cancel'];
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);

        INSERT INTO permission_set_grants
            (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), s.tenant_id, s.id, 'tool', step, 1024
        FROM permission_sets s
        CROSS JOIN unnest(steps) AS step
        WHERE s.tenant_id = t AND EXISTS (
            SELECT 1 FROM permission_set_grants o
            WHERE o.permission_set_id = s.id AND o.tenant_id = s.tenant_id
              AND o.resource_type = 'object' AND o.resource_key = 'orders'
              AND (o.actions_mask & 4) = 4)
        ON CONFLICT (permission_set_id, resource_type, resource_key) DO NOTHING;

        INSERT INTO muting_permission_set_grants
            (id, tenant_id, muting_permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), m.tenant_id, m.id, 'tool', step, 1024
        FROM muting_permission_sets m
        CROSS JOIN unnest(steps) AS step
        WHERE m.tenant_id = t AND EXISTS (
            SELECT 1 FROM muting_permission_set_grants o
            WHERE o.muting_permission_set_id = m.id AND o.tenant_id = m.tenant_id
              AND o.resource_type = 'object' AND o.resource_key = 'orders'
              AND (o.actions_mask & 4) = 4)
        ON CONFLICT (muting_permission_set_id, resource_type, resource_key) DO NOTHING;

        -- Summarizing a conversation with AI (S20): who reads the console today, muted where
        -- reading is muted; never the ready read-only sets, which a replay already finds here.
        INSERT INTO permission_set_grants
            (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), s.tenant_id, s.id, 'tool', 'chat-console-summarize', 1024
        FROM permission_sets s
        WHERE s.tenant_id = t AND EXISTS (
            SELECT 1 FROM permission_set_grants o
            WHERE o.permission_set_id = s.id AND o.tenant_id = s.tenant_id
              AND o.resource_type = 'tool' AND o.resource_key = 'chat-console-read'
              AND (o.actions_mask & 1024) = 1024)
          AND NOT EXISTS (
            SELECT 1 FROM ready_permission_sets offered
            WHERE offered.tenant_id = s.tenant_id AND offered.set_key = s."key")
        ON CONFLICT (permission_set_id, resource_type, resource_key) DO NOTHING;

        INSERT INTO muting_permission_set_grants
            (id, tenant_id, muting_permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), m.tenant_id, m.id, 'tool', 'chat-console-summarize', 1024
        FROM muting_permission_sets m
        WHERE m.tenant_id = t AND EXISTS (
            SELECT 1 FROM muting_permission_set_grants o
            WHERE o.muting_permission_set_id = m.id AND o.tenant_id = m.tenant_id
              AND o.resource_type = 'tool' AND o.resource_key = 'chat-console-read'
              AND (o.actions_mask & 1024) = 1024)
        ON CONFLICT (muting_permission_set_id, resource_type, resource_key) DO NOTHING;

        -- Creating an order and changing its products through VantiOS is new (S28): nobody
        -- holds it but «Administrador del sistema».
        PERFORM grant_system_administrator(
            t, steps || ARRAY['chat-console-summarize', 'vantios-orders-write'],
            ARRAY[]::text[], true);
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;

-- @ready-backfill
DO $$
DECLARE
    t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        PERFORM ensure_ready_permission_sets(t, ARRAY[
            'documentType', 'letter', 'supplierName', 'supplierForeign', 'supplierTaxId',
            'buyerName', 'buyerTaxId', 'pointOfSale', 'documentNumber', 'issueDate', 'dueDate',
            'paymentTerms', 'currency', 'netAmount', 'nonTaxedAmount', 'vatAmount',
            'perceptionsAmount', 'totalAmount', 'cae', 'caeDueDate', 'lines']);
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
