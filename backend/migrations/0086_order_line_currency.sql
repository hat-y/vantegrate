-- One order, one currency (setup-vantegrate-look T23, S19h): a line now records the currency it
-- was sold in, frozen like its unit price, so a later change of the product's currency changes
-- nothing that was sold.
--
-- The rule itself (a new line must be in the currency of the lines the order already has) lives in
-- one place, `TenantTx::insert_order_line`.
--
-- Backfill from the data available, per tenant: the currency of the product, else the order's own
-- `data.currency`, else the tenant default (ARS without one), which is what those lines were
-- counted in. Only the new column is written: no amount changes. Old orders that mix currencies
-- stay mixed and are shown with one total per currency. Idempotent (only lines without a
-- currency) and tenant-scoped (RLS: `app.tenant_id` is set per tenant).

ALTER TABLE order_items ADD COLUMN currency TEXT;

-- @backfill
DO $$
DECLARE
    t uuid;
    fallback text;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        fallback := COALESCE(
            (SELECT default_currency FROM tenant_settings WHERE tenant_id = t), 'ARS');

        UPDATE order_items i SET currency = COALESCE(
            (SELECT NULLIF(substring(upper(btrim(p.data ->> 'currency')) FROM '^[A-Z]{3}$'), '')
             FROM custom_object_records p WHERE p.id = i.product_id AND p.tenant_id = t),
            (SELECT NULLIF(substring(upper(btrim(o.data ->> 'currency')) FROM '^[A-Z]{3}$'), '')
             FROM custom_object_records o WHERE o.id = i.order_id AND o.tenant_id = t),
            fallback)
        WHERE i.tenant_id = t AND i.currency IS NULL;
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;

ALTER TABLE order_items ALTER COLUMN currency SET NOT NULL;
ALTER TABLE order_items ADD CONSTRAINT order_items_currency_check CHECK (currency ~ '^[A-Z]{3}$');
