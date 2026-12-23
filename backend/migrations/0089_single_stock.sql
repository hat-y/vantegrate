-- One stock number (sellium-records S1-S6). The ledger (`product_stock`, `stock_movements`) is
-- what the system sells from; the Product record's `stock` becomes its mirror.
--
-- Schema: the ledger gains the three reasons a person writes (`count`, `received`, `lost`), their
-- note, and the quantity each movement left.
ALTER TABLE stock_movements
    ADD COLUMN note TEXT CHECK (char_length(note) BETWEEN 1 AND 500),
    ADD COLUMN quantity_after INTEGER CHECK (quantity_after >= 0),
    DROP CONSTRAINT stock_movements_reason_check,
    ADD CONSTRAINT stock_movements_reason_check CHECK (reason IN
        ('confirm', 'cancel', 'rollback', 'adjust', 'seed', 'count', 'received', 'lost'));

-- Counted back from the quantity of today, per tenant (RLS applies to the owner too).
DO $$
DECLARE
    t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        UPDATE stock_movements m SET quantity_after = x.left_after
        FROM (
            SELECT o.id, GREATEST(s.quantity - COALESCE(sum(o.delta) OVER (
                       PARTITION BY o.product_id ORDER BY o.created_at, o.id
                       ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING), 0), 0)::int AS left_after
            FROM stock_movements o
            JOIN product_stock s ON s.tenant_id = o.tenant_id AND s.product_id = o.product_id
            WHERE o.tenant_id = t
        ) x
        WHERE m.id = x.id AND m.tenant_id = t;
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;

-- Every writer moves `product_stock` before it inserts the movement, so the row already holds what
-- is left. A trigger, so an API rolled back to the previous version keeps confirming orders.
CREATE FUNCTION stock_movement_quantity_after() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.quantity_after IS NULL THEN
        -- 0 only without a stock row, which the foreign key then refuses.
        NEW.quantity_after := COALESCE((SELECT quantity FROM product_stock
            WHERE tenant_id = NEW.tenant_id AND product_id = NEW.product_id), 0);
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER stock_movements_quantity_after BEFORE INSERT ON stock_movements
    FOR EACH ROW EXECUTE FUNCTION stock_movement_quantity_after();
ALTER TABLE stock_movements ALTER COLUMN quantity_after SET NOT NULL;

-- Data. Where a product has a ledger row and its record says another number, the ledger wins and
-- `setup_audit_trail` keeps what the record said (scripts/ops/stock-differences.sql lists them
-- before publishing). Products without a ledger row keep their number.
--
-- Adjusting has its own grant, `tool.sellium-stock-adjust` (execute, 1024): every permission set
-- that edits products (object action 4) receives it, a muting set that takes that edit away takes
-- it too, and «Administrador del sistema» gets it through the rule of 0084.
--
-- Idempotent and tenant-scoped, one tenant at a time like 0087.

-- @backfill
DO $$
DECLARE
    t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);

        INSERT INTO setup_audit_trail
            (id, tenant_id, action, section, target_type, target_key, before, after)
        SELECT public.gen_uuid_v7(), r.tenant_id, 'stock_mirror', 'records', 'product', r.id::text,
               jsonb_build_object('stock', r.data -> 'stock'),
               jsonb_build_object('stock', s.quantity)
        FROM custom_object_records r
        JOIN product_stock s ON s.tenant_id = r.tenant_id AND s.product_id = r.id
        WHERE r.tenant_id = t AND r.data -> 'stock' IS DISTINCT FROM to_jsonb(s.quantity);

        WITH fixed AS (
            UPDATE custom_object_records r
            SET data = jsonb_set(r.data, '{stock}', to_jsonb(s.quantity)), updated_at = now()
            FROM product_stock s
            WHERE r.tenant_id = t AND s.tenant_id = r.tenant_id AND s.product_id = r.id
              AND r.data -> 'stock' IS DISTINCT FROM to_jsonb(s.quantity)
            RETURNING r.id, r.object_id, s.quantity
        )
        UPDATE custom_object_field_index i SET num_value = x.quantity
        FROM fixed x
        JOIN field_definitions f
          ON f.object_id = x.object_id AND f.tenant_id = t AND f.api_name = 'stock'
        WHERE i.tenant_id = t AND i.record_id = x.id AND i.field_id = f.id;

        INSERT INTO permission_set_grants
            (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), s.tenant_id, s.id, 'tool', 'sellium-stock-adjust', 1024
        FROM permission_sets s
        WHERE s.tenant_id = t AND EXISTS (
            SELECT 1 FROM permission_set_grants o
            WHERE o.permission_set_id = s.id AND o.tenant_id = s.tenant_id
              AND o.resource_type = 'object' AND o.resource_key = 'products'
              AND (o.actions_mask & 4) = 4)
        ON CONFLICT (permission_set_id, resource_type, resource_key) DO NOTHING;

        INSERT INTO muting_permission_set_grants
            (id, tenant_id, muting_permission_set_id, resource_type, resource_key, actions_mask)
        SELECT public.gen_uuid_v7(), m.tenant_id, m.id, 'tool', 'sellium-stock-adjust', 1024
        FROM muting_permission_sets m
        WHERE m.tenant_id = t AND EXISTS (
            SELECT 1 FROM muting_permission_set_grants o
            WHERE o.muting_permission_set_id = m.id AND o.tenant_id = m.tenant_id
              AND o.resource_type = 'object' AND o.resource_key = 'products'
              AND (o.actions_mask & 4) = 4)
        ON CONFLICT (muting_permission_set_id, resource_type, resource_key) DO NOTHING;

        PERFORM grant_system_administrator(t, ARRAY['sellium-stock-adjust'], ARRAY[]::text[], true);
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
