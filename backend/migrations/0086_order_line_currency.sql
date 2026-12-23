-- One order, one currency (setup-vantegrate-look T23, S19h): a line now records the currency it
-- was sold in, frozen like its unit price, so a later change of the product's currency changes
-- nothing that was sold. The rule itself (a new line must be in the currency of the lines the
-- order already has) lives in `TenantTx::insert_order_line`.
--
-- Backfill, per tenant, of the currency each existing line was SOLD in, never the one the product
-- has today:
--   1. `history`: the record audit (`custom_object_record_audit`) keeps the data before and after
--      every record update, and every way the API updates a Product writes it. The first recorded
--      change of the product's currency AFTER the line was created holds, in its "before", the
--      currency at the sale;
--   2. `product`: without such a change, the product's currency today (deleted products included);
--   3. `order`: the product had none, so the order's own `data.currency`;
--   4. `default_at_sale`: else the tenant default in force when the line was created, rebuilt the
--      same way from the settings audit (`setup_audit_trail`, `default_currency`);
--   5. `default_today`: the default never changed since, so today's (ARS without one).
--
-- What cannot be known: a change of a product or of the default made outside the API (SQL, a
-- script) or whose audit rows an operator removed (the application has no purge and no right to
-- delete them) leaves no trace, and such a line gets what it would have got without the change.
--
-- The migration says how many lines it filled from each source (NOTICE, and the transaction
-- setting `vantegrate.backfill_0086`). Only the new column is written: no amount changes. Old
-- orders that mix currencies stay mixed and are shown with one total per currency. Idempotent
-- (only lines without a currency) and tenant-scoped (RLS: `app.tenant_id` is set per tenant).
--
-- Deploy window: the API of before this migration inserts lines without a currency, so a trigger
-- fills a missing one by the same rule as the code (the product's, else the tenant default) and a
-- rollback of the API does not break orders.

ALTER TABLE order_items ADD COLUMN currency TEXT;

CREATE FUNCTION order_items_fill_currency() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    NEW.currency := COALESCE(
        (SELECT substring(upper(btrim(p.data ->> 'currency')) FROM '^[A-Z]{3}$')
         FROM public.custom_object_records p
         WHERE p.id = NEW.product_id AND p.tenant_id = NEW.tenant_id),
        (SELECT s.default_currency FROM public.tenant_settings s
         WHERE s.tenant_id = NEW.tenant_id),
        'ARS');
    RETURN NEW;
END $$;

CREATE TRIGGER order_items_fill_currency BEFORE INSERT ON order_items
    FOR EACH ROW WHEN (NEW.currency IS NULL)
    EXECUTE FUNCTION order_items_fill_currency();

-- @backfill
DO $$
DECLARE
    t uuid;
    today text;
    part record;
    n_history bigint := 0;
    n_product bigint := 0;
    n_order bigint := 0;
    n_default_at_sale bigint := 0;
    n_default_today bigint := 0;
    summary text;
BEGIN
    -- The joins below are by equality over whole tables. With missing or stale statistics the
    -- planner takes them for a few rows and loops one inside the other (35 s instead of 1 s on
    -- 20,000 lines); this keeps them hashed whatever it believes. Local to this transaction.
    PERFORM set_config('enable_nestloop', 'off', true);
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        today := COALESCE(
            (SELECT default_currency FROM tenant_settings WHERE tenant_id = t), 'ARS');

        FOR part IN
            WITH line AS MATERIALIZED (
                SELECT i.id, i.created_at, i.product_id, i.order_id
                FROM order_items i
                WHERE i.tenant_id = t AND i.currency IS NULL
            ), product_change AS MATERIALIZED (
                -- Only the audit rows that change a product's currency, read once per tenant:
                -- reading the audit again for every line held `order_items` for minutes.
                SELECT a.record_id, a.object_id, a.created_at, a.id,
                       substring(upper(btrim(a.old_value ->> 'currency')) FROM '^[A-Z]{3}$')
                           AS before
                FROM custom_object_record_audit a
                WHERE a.tenant_id = t AND a.target_type = 'record' AND a.operation = 'update'
                  AND substring(upper(btrim(a.old_value ->> 'currency')) FROM '^[A-Z]{3}$')
                      IS DISTINCT FROM
                      substring(upper(btrim(a.new_value ->> 'currency')) FROM '^[A-Z]{3}$')
            ), default_change AS MATERIALIZED (
                SELECT s.created_at, s.id, s.before ->> 'currency' AS before
                FROM setup_audit_trail s
                WHERE s.tenant_id = t AND s.target_type = 'setting'
                  AND s.target_key = 'default_currency'
            ), product_then AS MATERIALIZED (
                -- The first change after each line.
                SELECT DISTINCT ON (l.id) l.id, c.before
                FROM line l
                JOIN custom_object_records p ON p.id = l.product_id AND p.tenant_id = t
                JOIN product_change c ON c.record_id = p.id AND c.object_id = p.object_id
                    AND c.created_at > l.created_at
                ORDER BY l.id, c.created_at, c.id
            ), default_then AS MATERIALIZED (
                SELECT DISTINCT ON (l.id) l.id, c.before
                FROM line l
                JOIN default_change c ON c.created_at > l.created_at
                ORDER BY l.id, c.created_at, c.id
            ), known AS (
                SELECT l.id,
                       c.id IS NOT NULL AS changed,
                       CASE WHEN c.id IS NOT NULL THEN c.before
                            ELSE substring(upper(btrim(p.data ->> 'currency')) FROM '^[A-Z]{3}$')
                       END AS product,
                       substring(upper(btrim(o.data ->> 'currency')) FROM '^[A-Z]{3}$') AS own,
                       d.before AS default_then
                FROM line l
                JOIN custom_object_records p ON p.id = l.product_id AND p.tenant_id = t
                JOIN custom_object_records o ON o.id = l.order_id AND o.tenant_id = t
                LEFT JOIN product_then c ON c.id = l.id
                LEFT JOIN default_then d ON d.id = l.id
            ), picked AS (
                SELECT id,
                       COALESCE(product, own, default_then, today) AS currency,
                       CASE
                           WHEN product IS NOT NULL AND changed THEN 'history'
                           WHEN product IS NOT NULL THEN 'product'
                           WHEN own IS NOT NULL THEN 'order'
                           WHEN default_then IS NOT NULL THEN 'default_at_sale'
                           ELSE 'default_today'
                       END AS source
                FROM known
            ), filled AS (
                UPDATE order_items i SET currency = picked.currency
                FROM picked
                WHERE i.tenant_id = t AND i.id = picked.id
                RETURNING picked.source
            )
            SELECT source, count(*) AS lines FROM filled GROUP BY source
        LOOP
            CASE part.source
                WHEN 'history' THEN n_history := n_history + part.lines;
                WHEN 'product' THEN n_product := n_product + part.lines;
                WHEN 'order' THEN n_order := n_order + part.lines;
                WHEN 'default_at_sale' THEN n_default_at_sale := n_default_at_sale + part.lines;
                ELSE n_default_today := n_default_today + part.lines;
            END CASE;
        END LOOP;
    END LOOP;
    PERFORM set_config('enable_nestloop', 'on', true);
    PERFORM set_config('app.tenant_id', '', true);
    summary := format('history=%s product=%s order=%s default_at_sale=%s default_today=%s',
                      n_history, n_product, n_order, n_default_at_sale, n_default_today);
    PERFORM set_config('vantegrate.backfill_0086', summary, true);
    RAISE NOTICE '0086 order line currency, lines filled by source: %', summary;
END $$;

ALTER TABLE order_items ALTER COLUMN currency SET NOT NULL;
ALTER TABLE order_items ADD CONSTRAINT order_items_currency_check CHECK (currency ~ '^[A-Z]{3}$');
