-- Sellium and Excel, import (sellium-excel S2-S6).
--
-- A file a person brings in is read once and kept here between the review and the save, so the
-- browser is never trusted with what is saved and a cut in the middle loses neither the file nor
-- the corrections. The values of the file are stored, not the file. A draft lasts 24 hours and a
-- saved load 30 days (it can be undone meanwhile); expired rows are removed by the next upload of
-- the company.
--
-- `sellium_import_records` is what a saved load changed, so it can be undone whole.
--
-- `tool.sellium-import:execute` goes to «Administrador del sistema» alone: bringing in records by
-- the thousand is new. It never replaces the object's create/edit or the field permissions.
CREATE TABLE sellium_imports (
    id          UUID PRIMARY KEY,
    tenant_id   UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    user_id     UUID NOT NULL,
    object      TEXT NOT NULL CHECK (object IN ('Product', 'Customer')),
    file_name   TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'saved', 'undone')),
    -- The sheets as read; emptied when the load is saved.
    sheets      JSONB NOT NULL,
    -- Sheet, header row, column mapping, what to do with existing ones, corrections, rows left out.
    setup       JSONB NOT NULL,
    -- What the save did, and then what the undo did.
    result      JSONB,
    undo_result JSONB,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at  TIMESTAMPTZ NOT NULL,
    UNIQUE (id, tenant_id),
    FOREIGN KEY (user_id, tenant_id) REFERENCES users (id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX sellium_imports_expiry_idx ON sellium_imports (tenant_id, expires_at);

CREATE TABLE sellium_import_records (
    tenant_id  UUID NOT NULL,
    import_id  UUID NOT NULL,
    seq        INTEGER NOT NULL,
    record_id  UUID NOT NULL,
    action     TEXT NOT NULL CHECK (action IN ('created', 'updated', 'category')),
    row_number INTEGER NOT NULL,
    before     JSONB,
    after      JSONB NOT NULL,
    PRIMARY KEY (import_id, seq),
    FOREIGN KEY (import_id, tenant_id)
        REFERENCES sellium_imports (id, tenant_id) ON DELETE CASCADE
);

ALTER TABLE sellium_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE sellium_imports FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON sellium_imports AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON sellium_imports AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE sellium_import_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE sellium_import_records FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON sellium_import_records
    AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON sellium_import_records AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, DELETE,
      UPDATE (status, sheets, setup, result, undo_result, expires_at)
    ON sellium_imports TO vantegrate_app;
GRANT SELECT, INSERT ON sellium_import_records TO vantegrate_app;

-- One transaction that writes thousands of records leaves the statistics saying the company has
-- none, and the planner then reads all of them to find one (the SKU check of every row: minutes
-- instead of seconds). The save refreshes them on the way. ANALYZE is the table owner's, hence
-- the definer; SKIP_LOCKED so it never waits for another one.
CREATE FUNCTION analyze_imported_records() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    ANALYZE (SKIP_LOCKED) public.custom_object_records;
END $$;
REVOKE ALL ON FUNCTION analyze_imported_records() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION analyze_imported_records() TO vantegrate_app;

-- A load writes thousands of products in one transaction. Taking the SKU lock of each as it is
-- written would hold all 256 of them until the commit, and every product write of the company
-- would wait that long. So it writes them unchecked, and at the very end takes the locks of the
-- codes it wrote, asks in one query whether any has two products, and commits. Only the save sets
-- `app.sku_checked_after`, for its transaction; every other write is checked as before.
CREATE OR REPLACE FUNCTION product_sku_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    wanted text := NULLIF(left(lower(btrim(NEW.data ->> 'sku')), 200), '');
BEGIN
    IF current_setting('app.sku_checked_after', true) = 'on' THEN
        RETURN NEW;
    END IF;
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

-- The locks of several codes, the slots of `lock_product_sku` (0090) in one order.
CREATE FUNCTION lock_product_skus(tenant uuid, skus text[]) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
    slot int;
BEGIN
    FOR slot IN
        SELECT DISTINCT mod(hashtext(left(lower(btrim(s)), 200)), 256) AS n
        FROM unnest(skus) AS s ORDER BY n
    LOOP
        PERFORM pg_advisory_xact_lock(
            hashtextextended('product-sku:' || tenant::text || ':' || slot, 0));
    END LOOP;
END $$;

-- @backfill
DO $$
DECLARE
    t uuid;
BEGIN
    FOR t IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', t::text, true);
        PERFORM grant_system_administrator(
            t, ARRAY['sellium-import'], ARRAY[]::text[], true);
    END LOOP;
    PERFORM set_config('app.tenant_id', '', true);
END $$;
