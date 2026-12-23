-- Standard fields of orders, clients and products (sellium-records S16-S18).
--
-- `is_standard` says a field of a system object is the platform's: what it is and every rule by its
-- name apply only to those, so a tenant's own `brand` stays its own. The app role cannot write it.
-- The seed, which also runs as that role (Setup «seed-builtin»), marks what it has just inserted
-- through `mark_field_standard`, which touches no field of an earlier transaction.
ALTER TABLE field_definitions ADD COLUMN is_standard BOOLEAN NOT NULL DEFAULT false;

CREATE FUNCTION field_is_standard_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.is_standard AND current_user = 'vantegrate_app' THEN
        RAISE insufficient_privilege USING MESSAGE = 'is_standard is not writable';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER field_definitions_is_standard BEFORE INSERT ON field_definitions
    FOR EACH ROW EXECUTE FUNCTION field_is_standard_guard();

-- Runs as its owner; FORCE RLS still keeps it inside `app.tenant_id`.
CREATE FUNCTION mark_field_standard(p_field UUID) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    UPDATE public.field_definitions f SET is_standard = true
    FROM public.object_definitions o
    WHERE f.id = p_field AND o.id = f.object_id AND o.tenant_id = f.tenant_id AND o.is_system
      AND f.created_at = now()
$$;
REVOKE ALL ON FUNCTION mark_field_standard(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mark_field_standard(UUID) TO vantegrate_app;

-- Data, one tenant at a time like 0087 (RLS applies to the owner too):
--   1. the standard fields that already exist are marked, by object, name and kind;
--   2. the new ones are inserted where the object has no field of that name (a tenant's own one
--      stays as it is and not standard), audited like the seed's;
--   3. a permission set that reads (edits) every earlier field of the object reads (edits) the new
--      ones; `Name` is readable by all, so reading does not ask for its grant. The cost goes only
--      to who edits products and reads (edits) the price. A muting set hides of the new fields,
--      bit by bit, whatever it hides of any earlier one (reading `Name` aside); of the cost, what it
--      hides of the price, and both where it takes the editing of products away;
--   4. «Administrador del sistema» gets them through the rule of 0084.
-- Idempotent: only what this run inserts is granted.

-- @backfill
DO $$
DECLARE
    t uuid;
    added uuid[];
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);

        UPDATE field_definitions f SET is_standard = true
        FROM object_definitions o,
             (VALUES ('Category', 'Name', 'text'), ('Category', 'slug', 'text'),
                     ('Category', 'description', 'text'), ('Category', 'displayOrder', 'number'),
                     ('Customer', 'Name', 'text'), ('Customer', 'email', 'text'),
                     ('Customer', 'phone', 'text'), ('Customer', 'identificacion', 'text'),
                     ('Customer', 'direccion', 'text'), ('Customer', 'status', 'picklist'),
                     ('Customer', 'notas', 'text'),
                     ('Product', 'Name', 'text'), ('Product', 'sku', 'text'),
                     ('Product', 'slug', 'text'), ('Product', 'familyId', 'lookup'),
                     ('Product', 'subcategory', 'text'), ('Product', 'shortDescription', 'text'),
                     ('Product', 'longDescription', 'text'), ('Product', 'status', 'picklist'),
                     ('Product', 'priceCents', 'number'), ('Product', 'currency', 'picklist'),
                     ('Product', 'stock', 'number'), ('Product', 'minStock', 'number'),
                     ('Product', 'imageKeys', 'text'),
                     ('Order', 'Name', 'text'), ('Order', 'customerId', 'lookup'),
                     ('Order', 'status', 'picklist'), ('Order', 'notes', 'text'))
             AS known (object, name, kind)
        WHERE f.tenant_id = t AND o.id = f.object_id AND o.tenant_id = t AND o.is_system
          AND o.api_name = known.object AND f.api_name = known.name AND f.kind = known.kind
          AND NOT f.is_standard;

        WITH spec (object, name, label, kind, default_value, config, position) AS (VALUES
            ('Order', 'deliveryDate', 'Fecha de entrega', 'date', NULL, '{}', 4),
            ('Order', 'deliveryMethod', 'Forma de entrega', 'picklist', NULL,
             '{"options":["Retiro","Envío"]}', 5),
            ('Order', 'deliveryAddress', 'Dirección de entrega', 'text', NULL,
             '{"maxLength":200}', 6),
            ('Order', 'paymentMethod', 'Forma de pago', 'picklist', NULL,
             '{"options":["Efectivo","Transferencia","Tarjeta de débito","Tarjeta de crédito","Mercado Pago","Cheque","Cuenta corriente"]}', 7),
            ('Order', 'paymentStatus', 'Estado del pago', 'picklist', '"Pendiente"',
             '{"options":["Pendiente","Parcial","Pagado"]}', 8),
            ('Order', 'origin', 'Origen', 'picklist', NULL,
             '{"options":["WhatsApp","Instagram","Web","Mostrador","Teléfono","Correo","Otro"]}', 9),
            ('Order', 'cancelReason', 'Motivo de cancelación', 'picklist', NULL,
             '{"options":["El cliente se arrepintió","Falta de stock","Error de carga","Otro"]}', 10),
            ('Customer', 'customerType', 'Tipo', 'picklist', NULL,
             '{"options":["Persona","Empresa"]}', 7),
            ('Customer', 'vatCondition', 'Condición frente al IVA', 'picklist', NULL,
             '{"options":["Consumidor final","Responsable inscripto","Monotributista","Exento"]}', 8),
            ('Customer', 'city', 'Localidad', 'text', NULL, '{"maxLength":80}', 9),
            ('Customer', 'province', 'Provincia', 'picklist', NULL,
             '{"options":["Buenos Aires","Catamarca","Chaco","Chubut","Ciudad Autónoma de Buenos Aires","Córdoba","Corrientes","Entre Ríos","Formosa","Jujuy","La Pampa","La Rioja","Mendoza","Misiones","Neuquén","Río Negro","Salta","San Juan","San Luis","Santa Cruz","Santa Fe","Santiago del Estero","Tierra del Fuego","Tucumán"]}', 10),
            ('Customer', 'postalCode', 'Código postal', 'text', NULL, '{"maxLength":12}', 11),
            ('Product', 'costCents', 'Costo', 'number', NULL, '{"min":0,"integer":true}', 13),
            ('Product', 'vatRate', 'Alícuota de IVA', 'picklist', NULL,
             '{"options":["21 %",{"value":"10.5 %","label":"10,5 %"},"27 %","0 %"]}', 14),
            ('Product', 'unit', 'Unidad de medida', 'picklist', NULL,
             '{"options":["Unidad","Kilogramo","Metro","Litro","Caja","Pack"]}', 15),
            ('Product', 'brand', 'Marca', 'text', NULL, '{"maxLength":80}', 16),
            ('Product', 'barcode', 'Código de barras', 'text', NULL, '{"maxLength":60}', 17)
        ), inserted AS (
            INSERT INTO field_definitions
                (id, tenant_id, object_id, api_name, label, kind, default_value, config,
                 display_order, is_standard)
            SELECT public.gen_uuid_v7(), t, o.id, s.name, s.label, s.kind, s.default_value::jsonb,
                   s.config::jsonb, s.position, true
            FROM spec s
            JOIN object_definitions o
              ON o.tenant_id = t AND o.api_name = s.object AND o.is_system
            WHERE NOT EXISTS (
                SELECT 1 FROM field_definitions f
                WHERE f.object_id = o.id AND f.tenant_id = t
                  AND regexp_replace(f.api_name, '__c$', '') = s.name)
            RETURNING id
        )
        SELECT COALESCE(array_agg(id), '{}') INTO added FROM inserted;

        UPDATE object_definitions o SET version = o.version + 1, updated_at = now()
        WHERE o.tenant_id = t AND EXISTS (
            SELECT 1 FROM field_definitions f WHERE f.object_id = o.id AND f.id = ANY (added));

        INSERT INTO custom_object_record_audit
            (id, tenant_id, record_id, object_id, target_type, operation, new_value,
             object_version)
        SELECT public.gen_uuid_v7(), t, f.id, f.object_id, 'field', 'create',
               jsonb_build_object('apiName', f.api_name, 'label', f.label, 'kind', f.kind,
                                  'config', f.config, 'defaultValue', f.default_value),
               o.version
        FROM field_definitions f
        JOIN object_definitions o ON o.id = f.object_id AND o.tenant_id = f.tenant_id
        WHERE f.tenant_id = t AND f.id = ANY (added);

        WITH fresh AS (
            SELECT f.object_id, o.permission_resource AS resource, f.api_name AS name
            FROM field_definitions f
            JOIN object_definitions o ON o.id = f.object_id AND o.tenant_id = f.tenant_id
            WHERE f.tenant_id = t AND f.id = ANY (added)
        ), earlier AS (
            SELECT f.object_id, o.permission_resource AS resource,
                   regexp_replace(f.api_name, '__c$', '') AS name
            FROM field_definitions f
            JOIN object_definitions o ON o.id = f.object_id AND o.tenant_id = f.tenant_id
            WHERE f.tenant_id = t AND f.is_active AND NOT (f.id = ANY (added))
              AND f.object_id IN (SELECT object_id FROM fresh)
        ), covers AS (
            -- What each set holds on each earlier field; a grant may name it with `__c` too.
            SELECT s.id AS set_id, e.object_id,
                   bool_and(e.name = 'Name' OR (held.mask & 5) <> 0)
                       AND bool_or(e.name <> 'Name' AND (held.mask & 5) <> 0) AS reads,
                   bool_and((held.mask & 4) <> 0) AS edits
            FROM permission_sets s
            CROSS JOIN earlier e
            CROSS JOIN LATERAL (
                SELECT COALESCE(bit_or(g.actions_mask), 0) AS mask FROM permission_set_grants g
                WHERE g.permission_set_id = s.id AND g.tenant_id = t AND g.resource_type = 'field'
                  AND g.resource_key IN
                      (e.resource || '.' || e.name, e.resource || '.' || e.name || '__c')
            ) held
            WHERE s.tenant_id = t
            GROUP BY s.id, e.object_id
        ), general AS (
            SELECT c.set_id, f.resource || '.' || f.name AS key,
                   CASE WHEN c.reads THEN 1 ELSE 0 END + CASE WHEN c.edits THEN 4 ELSE 0 END AS mask
            FROM covers c
            JOIN fresh f ON f.object_id = c.object_id AND f.name <> 'costCents'
        ), cost AS (
            SELECT s.id AS set_id, f.resource || '.' || f.name AS key,
                   CASE WHEN (price.mask & 5) <> 0 THEN 1 ELSE 0 END
                       + CASE WHEN (price.mask & 4) <> 0 THEN 4 ELSE 0 END AS mask
            FROM permission_sets s
            CROSS JOIN fresh f
            CROSS JOIN LATERAL (
                SELECT COALESCE(bit_or(g.actions_mask), 0) AS mask FROM permission_set_grants g
                WHERE g.permission_set_id = s.id AND g.tenant_id = t AND g.resource_type = 'field'
                  AND g.resource_key IN ('products.priceCents', 'products.priceCents__c')
            ) price
            WHERE s.tenant_id = t AND f.name = 'costCents' AND EXISTS (
                SELECT 1 FROM permission_set_grants o
                WHERE o.permission_set_id = s.id AND o.tenant_id = t
                  AND o.resource_type = 'object' AND o.resource_key = f.resource
                  AND (o.actions_mask & 4) = 4)
        )
        INSERT INTO permission_set_grants
            (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), t, w.set_id, 'field', w.key, w.mask
        FROM (SELECT * FROM general UNION ALL SELECT * FROM cost) w
        WHERE w.mask <> 0
        ON CONFLICT (permission_set_id, resource_type, resource_key) DO NOTHING;

        WITH fresh AS (
            SELECT f.object_id, o.permission_resource AS resource, f.api_name AS name
            FROM field_definitions f
            JOIN object_definitions o ON o.id = f.object_id AND o.tenant_id = f.tenant_id
            WHERE f.tenant_id = t AND f.id = ANY (added)
        ), earlier AS (
            SELECT f.object_id, o.permission_resource AS resource,
                   regexp_replace(f.api_name, '__c$', '') AS name
            FROM field_definitions f
            JOIN object_definitions o ON o.id = f.object_id AND o.tenant_id = f.tenant_id
            WHERE f.tenant_id = t AND f.is_active AND NOT (f.id = ANY (added))
              AND f.object_id IN (SELECT object_id FROM fresh)
        ), taken AS (
            -- Each bit muted on some earlier field; reading `Name` cannot be taken away.
            SELECT m.id AS muting_id, e.object_id,
                   bool_or(e.name <> 'Name' AND (held.mask & 1) = 1) AS reads,
                   bool_or((held.mask & 4) = 4) AS edits
            FROM muting_permission_sets m
            CROSS JOIN earlier e
            CROSS JOIN LATERAL (
                SELECT COALESCE(bit_or(g.actions_mask), 0) AS mask
                FROM muting_permission_set_grants g
                WHERE g.muting_permission_set_id = m.id AND g.tenant_id = t
                  AND g.resource_type = 'field' AND g.resource_key IN
                      (e.resource || '.' || e.name, e.resource || '.' || e.name || '__c')
            ) held
            WHERE m.tenant_id = t
            GROUP BY m.id, e.object_id
        ), general AS (
            SELECT k.muting_id, f.resource || '.' || f.name AS key,
                   CASE WHEN k.reads THEN 1 ELSE 0 END + CASE WHEN k.edits THEN 4 ELSE 0 END AS mask
            FROM taken k
            JOIN fresh f ON f.object_id = k.object_id AND f.name <> 'costCents'
        ), cost AS (
            SELECT m.id AS muting_id, f.resource || '.' || f.name AS key,
                   (price.mask & 5) | CASE WHEN (edit.mask & 4) = 4 THEN 5 ELSE 0 END AS mask
            FROM muting_permission_sets m
            CROSS JOIN fresh f
            CROSS JOIN LATERAL (
                SELECT COALESCE(bit_or(g.actions_mask), 0) AS mask
                FROM muting_permission_set_grants g
                WHERE g.muting_permission_set_id = m.id AND g.tenant_id = t
                  AND g.resource_type = 'object' AND g.resource_key = f.resource
            ) edit
            CROSS JOIN LATERAL (
                SELECT COALESCE(bit_or(g.actions_mask), 0) AS mask
                FROM muting_permission_set_grants g
                WHERE g.muting_permission_set_id = m.id AND g.tenant_id = t
                  AND g.resource_type = 'field'
                  AND g.resource_key IN ('products.priceCents', 'products.priceCents__c')
            ) price
            WHERE m.tenant_id = t AND f.name = 'costCents'
        )
        INSERT INTO muting_permission_set_grants
            (id, tenant_id, muting_permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), t, w.muting_id, 'field', w.key, w.mask
        FROM (SELECT * FROM general UNION ALL SELECT * FROM cost) w
        WHERE w.mask <> 0
        ON CONFLICT (muting_permission_set_id, resource_type, resource_key) DO NOTHING;

        PERFORM grant_system_administrator(t, ARRAY[]::text[], ARRAY[]::text[], true);
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
