-- Sellium duplicates (sellium-records S12, S13).
--
-- A record's e-mail, phone, identification and SKU as they are compared, so a twin is found by an
-- index: under RLS an index on `lower(data ->> ...)` cannot be used (the functions are not
-- leakproof), one on a column can. `left` keeps a long value of a custom object inside an index row.
-- What people type when they have nothing is nobody's twin: a phone or identification of zeros
-- only, and «s/n», «sn», «n/a», «na» as identification.
ALTER TABLE custom_object_records
    ADD COLUMN twin_email text GENERATED ALWAYS AS
        (NULLIF(left(lower(btrim(data ->> 'email')), 200), '')) STORED,
    ADD COLUMN twin_phone text GENERATED ALWAYS AS
        (NULLIF(left(regexp_replace(
            regexp_replace(data ->> 'phone', '[^0-9]', '', 'g'), '^0+$', ''), 200), '')) STORED,
    ADD COLUMN twin_identification text GENERATED ALWAYS AS
        (NULLIF(left(regexp_replace(
            lower(regexp_replace(data ->> 'identificacion', '[^[:alnum:]]', '', 'g')),
            '^(0+|sn|na)$', ''), 200), '')) STORED,
    ADD COLUMN sku_key text GENERATED ALWAYS AS
        (NULLIF(left(lower(btrim(data ->> 'sku')), 200), '')) STORED;

CREATE INDEX custom_object_records_twin_email_idx
    ON custom_object_records (tenant_id, object_id, twin_email)
    WHERE twin_email IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX custom_object_records_twin_phone_idx
    ON custom_object_records (tenant_id, object_id, twin_phone)
    WHERE twin_phone IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX custom_object_records_twin_identification_idx
    ON custom_object_records (tenant_id, object_id, twin_identification)
    WHERE twin_identification IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX custom_object_records_sku_key_idx
    ON custom_object_records (tenant_id, object_id, sku_key)
    WHERE sku_key IS NOT NULL AND deleted_at IS NULL;

-- Two live products cannot have the same SKU. A unique index cannot be built: the repeated ones
-- that exist stay as they are. The trigger checks a row only when it takes a SKU: a new record, a
-- changed SKU or a restore. So an existing repeated product is left alone until one of those, and
-- its SKU is still taken for everyone else.
-- The lock is one of 256 slots of the tenant, not one per SKU: a transaction that writes thousands
-- of products would otherwise fill the server's lock table.
CREATE FUNCTION lock_product_sku(tenant uuid, sku text) RETURNS void
LANGUAGE sql AS $$
    SELECT pg_advisory_xact_lock(
        hashtextextended('product-sku:' || tenant::text || ':'
            || mod(hashtext(left(lower(btrim(sku)), 200)), 256), 0))
$$;

CREATE FUNCTION product_sku_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    wanted text := NULLIF(left(lower(btrim(NEW.data ->> 'sku')), 200), '');
BEGIN
    -- `sku_key` of NEW is not computed yet in a BEFORE trigger.
    IF NEW.deleted_at IS NOT NULL OR wanted IS NULL THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.deleted_at IS NULL AND OLD.sku_key IS NOT DISTINCT FROM wanted THEN
        RETURN NEW;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM object_definitions o
                   WHERE o.id = NEW.object_id AND o.tenant_id = NEW.tenant_id
                     AND o.api_name = 'Product') THEN
        RETURN NEW;
    END IF;
    -- One writer of a SKU at a time: the next one sees what this one committed.
    PERFORM lock_product_sku(NEW.tenant_id, wanted);
    IF EXISTS (SELECT 1 FROM custom_object_records r
               WHERE r.tenant_id = NEW.tenant_id AND r.object_id = NEW.object_id
                 AND r.sku_key = wanted AND r.deleted_at IS NULL AND r.id <> NEW.id) THEN
        RAISE EXCEPTION 'product sku taken'
            USING ERRCODE = 'unique_violation', CONSTRAINT = 'product_sku_taken';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER product_sku_guard
    BEFORE INSERT OR UPDATE OF data, deleted_at ON custom_object_records
    FOR EACH ROW EXECUTE FUNCTION product_sku_guard();
