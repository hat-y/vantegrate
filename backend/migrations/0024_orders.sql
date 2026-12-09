-- T56 (S2, S27, S33, ADR-0001 D46): storage of orders. The order itself stays a record of the
-- builtin `Order` object (custom_object_records); this migration adds what the generic record
-- cannot hold: order lines with a price snapshot, per-product stock with an append-only ledger,
-- and the per-tenant per-year order number counter. TS (braviktools-back db/schema.ts) kept
-- orders/order_items/product_stock as bespoke tables with a global sequence; here everything is
-- tenant-scoped, UUIDv7 keyed, money in integer cents, timestamps TIMESTAMPTZ.
--
-- Record foreign keys. Records are keyed by (id, tenant_id) and carry `object_id`, so a plain
-- (record_id, tenant_id) FK would let a line point at ANY record of the tenant (a Customer as
-- "order"). Two composite FKs close that in the database, without triggers:
--   1. (record_id, tenant_id, object_id) -> custom_object_records (id, tenant_id, object_id)
--      makes the stored `*_object_id` really the object of that record;
--   2. (object_id, tenant_id, api_name) -> object_definitions (id, tenant_id, api_name) with the
--      api name pinned by CHECK to 'Order' / 'Product' makes that object the builtin one.
-- `api_name` of an object is immutable (the app role cannot UPDATE it, 0011), so the pin cannot
-- drift. The store fills the `*_object_id` columns from the record itself in the same INSERT.

ALTER TABLE custom_object_records ADD CONSTRAINT custom_object_records_id_tenant_object_key
    UNIQUE (id, tenant_id, object_id);
ALTER TABLE object_definitions ADD CONSTRAINT object_definitions_id_tenant_api_name_key
    UNIQUE (id, tenant_id, api_name);

-- Order lines. Added and removed only while the order is a draft (rule enforced by T57; the app
-- role may DELETE here, never UPDATE: a line is replaced, not edited).
CREATE TABLE order_items (
    id                 UUID PRIMARY KEY,
    tenant_id          UUID NOT NULL REFERENCES tenants (id),
    order_id           UUID NOT NULL,
    order_object_id    UUID NOT NULL,
    order_api_name     TEXT NOT NULL DEFAULT 'Order' CHECK (order_api_name = 'Order'),
    product_id         UUID NOT NULL,
    product_object_id  UUID NOT NULL,
    product_api_name   TEXT NOT NULL DEFAULT 'Product' CHECK (product_api_name = 'Product'),
    position           INTEGER NOT NULL CHECK (position >= 0),
    qty                INTEGER NOT NULL CHECK (qty > 0),
    -- Price of one unit when the line was added (cents, never a float); later edits of the
    -- product price do not change an existing order.
    unit_price_cents   BIGINT NOT NULL CHECK (unit_price_cents >= 0),
    created_at         TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (order_id, position),
    FOREIGN KEY (order_id, tenant_id, order_object_id)
        REFERENCES custom_object_records (id, tenant_id, object_id),
    FOREIGN KEY (order_object_id, tenant_id, order_api_name)
        REFERENCES object_definitions (id, tenant_id, api_name),
    FOREIGN KEY (product_id, tenant_id, product_object_id)
        REFERENCES custom_object_records (id, tenant_id, object_id),
    FOREIGN KEY (product_object_id, tenant_id, product_api_name)
        REFERENCES object_definitions (id, tenant_id, api_name)
);
CREATE INDEX order_items_order_idx ON order_items (tenant_id, order_id, position);
CREATE INDEX order_items_product_idx ON order_items (tenant_id, product_id);

-- Stock of a product: created once (seeded from the Product record's `stock` field the first time
-- the product is involved in an order) and then only moved through the ledger below.
CREATE TABLE product_stock (
    tenant_id          UUID NOT NULL REFERENCES tenants (id),
    product_id         UUID NOT NULL,
    product_object_id  UUID NOT NULL,
    product_api_name   TEXT NOT NULL DEFAULT 'Product' CHECK (product_api_name = 'Product'),
    quantity           INTEGER NOT NULL CHECK (quantity >= 0),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id, product_id),
    FOREIGN KEY (product_id, tenant_id, product_object_id)
        REFERENCES custom_object_records (id, tenant_id, object_id),
    FOREIGN KEY (product_object_id, tenant_id, product_api_name)
        REFERENCES object_definitions (id, tenant_id, api_name)
);

-- Append-only ledger of every stock change (S33: "con historial de movimientos"). `delta` is the
-- signed change; quantity = sum of the deltas of the product.
CREATE TABLE stock_movements (
    id                 UUID PRIMARY KEY,
    tenant_id          UUID NOT NULL REFERENCES tenants (id),
    product_id         UUID NOT NULL,
    order_id           UUID,
    order_object_id    UUID,
    order_api_name     TEXT CHECK (order_api_name = 'Order'),
    delta              INTEGER NOT NULL CHECK (delta <> 0),
    reason             TEXT NOT NULL
        CHECK (reason IN ('confirm', 'cancel', 'rollback', 'adjust', 'seed')),
    actor_id           UUID,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    -- Either all three order columns or none.
    CHECK ((order_id IS NULL) = (order_object_id IS NULL)
           AND (order_id IS NULL) = (order_api_name IS NULL)),
    FOREIGN KEY (tenant_id, product_id) REFERENCES product_stock (tenant_id, product_id),
    FOREIGN KEY (order_id, tenant_id, order_object_id)
        REFERENCES custom_object_records (id, tenant_id, object_id),
    FOREIGN KEY (order_object_id, tenant_id, order_api_name)
        REFERENCES object_definitions (id, tenant_id, api_name),
    FOREIGN KEY (actor_id, tenant_id)
        REFERENCES users (id, tenant_id) ON DELETE SET NULL (actor_id)
);
CREATE INDEX stock_movements_product_idx ON stock_movements (tenant_id, product_id, created_at, id);
CREATE INDEX stock_movements_order_idx ON stock_movements (tenant_id, order_id, created_at, id)
    WHERE order_id IS NOT NULL;

-- `ORD-<year>-<NNN>`: one counter row per (tenant, year), advanced with a single
-- `INSERT ... ON CONFLICT DO UPDATE ... RETURNING` inside the order's transaction, so the row
-- lock serializes allocators and a rolled-back order releases its number (no gaps). TS used one
-- global sequence (nextval), which leaked every tenant's volume and never restarted per year.
CREATE TABLE order_number_counters (
    tenant_id   UUID NOT NULL REFERENCES tenants (id),
    year        INTEGER NOT NULL CHECK (year BETWEEN 1970 AND 9999),
    last_value  BIGINT NOT NULL CHECK (last_value >= 1),
    PRIMARY KEY (tenant_id, year)
);

ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_items FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON order_items AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON order_items AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE product_stock ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_stock FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON product_stock AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON product_stock AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_movements FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON stock_movements AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON stock_movements AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE order_number_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_number_counters FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON order_number_counters AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON order_number_counters AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Minimum grants (S19).
GRANT SELECT, INSERT, DELETE ON order_items TO vantegrate_app;
GRANT SELECT, INSERT ON product_stock TO vantegrate_app;
GRANT UPDATE (quantity, updated_at) ON product_stock TO vantegrate_app;
GRANT SELECT, INSERT ON stock_movements TO vantegrate_app;
GRANT SELECT, INSERT ON order_number_counters TO vantegrate_app;
GRANT UPDATE (last_value) ON order_number_counters TO vantegrate_app;
