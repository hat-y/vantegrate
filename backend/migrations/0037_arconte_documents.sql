-- T6 (arconte-os, S6, S8): data model of Arconte documents, ported from the Salesforce objects
-- ArconteDocument__c / ArconteDocumentLine__c / ArconteSettings__c. Tenant-scoped, UUIDv7 keys,
-- money NUMERIC (never float), dates DATE / TIMESTAMPTZ UTC. The pilot tables (0023) stay as they are.
--
-- Statuses are lowercase keys: processing, review (Revisión), validated (Validado),
-- approved (Aprobado), exported (Exportado), error. `validation` and `alerts` are filled by the
-- validation/alert engine (T8); `field_confidence` / `model` / `processing_ms` by the reading (T7).
-- `corrected_fields` lists the API names (camelCase) of the fields a person changed.

CREATE TABLE arconte_documents (
    id               UUID PRIMARY KEY,
    tenant_id        UUID NOT NULL REFERENCES tenants (id),
    -- ARC-000147: per-tenant sequence assigned by the trigger below (never by the caller).
    code             TEXT NOT NULL,
    status           TEXT NOT NULL DEFAULT 'processing'
        CONSTRAINT arconte_documents_status_check
        CHECK (status IN ('processing', 'review', 'validated', 'approved', 'exported', 'error')),
    source           TEXT NOT NULL DEFAULT 'upload'
        CONSTRAINT arconte_documents_source_check CHECK (source IN ('upload', 'whatsapp', 'email')),
    -- Sender / conversation / message the file came from (WhatsApp, email); null for uploads.
    source_reference TEXT,
    -- File in object storage.
    storage_key      TEXT,
    file_name        TEXT,
    content_type     TEXT,
    file_size        BIGINT CHECK (file_size IS NULL OR file_size >= 0),
    -- Same values as the Salesforce picklist: Factura, NotaCredito, NotaDebito, Remito, OrdenCompra, Recibo, Otro.
    document_type    TEXT
        CONSTRAINT arconte_documents_type_check
        CHECK (document_type IS NULL OR document_type IN
            ('Factura', 'NotaCredito', 'NotaDebito', 'Remito', 'OrdenCompra', 'Recibo', 'Otro')),
    letter           VARCHAR(2),
    point_of_sale    VARCHAR(10),
    document_number  VARCHAR(20),
    issue_date       DATE,
    due_date         DATE,
    supplier_name    TEXT,
    supplier_tax_id  VARCHAR(20),
    supplier_foreign BOOLEAN NOT NULL DEFAULT false,
    buyer_name       TEXT,
    buyer_tax_id     VARCHAR(20),
    payment_terms    TEXT,
    currency         VARCHAR(3),
    net_amount           NUMERIC(18, 2),
    non_taxed_amount     NUMERIC(18, 2),
    vat_amount           NUMERIC(18, 2),
    perceptions_amount   NUMERIC(18, 2),
    total_amount         NUMERIC(18, 2),
    cae              VARCHAR(20),
    cae_due_date     DATE,
    -- Overall confidence 0..100 and per-field confidence ({ "totalAmount": 97.5, ... }).
    confidence       NUMERIC(5, 2) CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 100),
    field_confidence JSONB NOT NULL DEFAULT '{}'::jsonb,
    corrected_fields TEXT[] NOT NULL DEFAULT '{}',
    human_touched    BOOLEAN NOT NULL DEFAULT false,
    -- Fiscal code (QR) cross-check: verified, corrected, differs, conflict, accepted, not_found,
    -- not_fiscal, too_large, failed.
    qr_status        TEXT,
    notes            TEXT,
    alert_count      INTEGER NOT NULL DEFAULT 0 CHECK (alert_count >= 0),
    -- T8: list of checks [{ "code", "severity": "ERROR"|"WARN"|"OK", "message", "field"? }] and alerts.
    validation       JSONB NOT NULL DEFAULT '[]'::jsonb,
    alerts           JSONB NOT NULL DEFAULT '[]'::jsonb,
    error_message    TEXT,
    processing_ms    INTEGER CHECK (processing_ms IS NULL OR processing_ms >= 0),
    model            TEXT,
    -- Duplicate key (supplier|type|letter|point of sale|number), computed by the app.
    unique_key       VARCHAR(80),
    approved_at      TIMESTAMPTZ,
    approved_by      UUID,
    exported_at      TIMESTAMPTZ,
    created_by       UUID,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    deleted_at       TIMESTAMPTZ,
    UNIQUE (id, tenant_id),
    UNIQUE (tenant_id, code),
    FOREIGN KEY (created_by, tenant_id) REFERENCES users (id, tenant_id),
    FOREIGN KEY (approved_by, tenant_id) REFERENCES users (id, tenant_id)
);
CREATE INDEX arconte_documents_list_idx ON arconte_documents (tenant_id, created_at DESC, id DESC)
    WHERE deleted_at IS NULL;
CREATE INDEX arconte_documents_status_idx ON arconte_documents (tenant_id, status)
    WHERE deleted_at IS NULL;
CREATE INDEX arconte_documents_unique_key_idx ON arconte_documents (tenant_id, unique_key)
    WHERE unique_key IS NOT NULL AND deleted_at IS NULL;

CREATE TABLE arconte_document_lines (
    id          UUID PRIMARY KEY,
    tenant_id   UUID NOT NULL REFERENCES tenants (id),
    document_id UUID NOT NULL,
    line_number INTEGER NOT NULL CHECK (line_number >= 1),
    code        TEXT,
    description TEXT,
    quantity    NUMERIC(18, 4),
    unit        TEXT,
    unit_price  NUMERIC(18, 4),
    vat_rate    NUMERIC(5, 2),
    amount      NUMERIC(18, 2),
    UNIQUE (document_id, line_number),
    FOREIGN KEY (document_id, tenant_id) REFERENCES arconte_documents (id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX arconte_document_lines_doc_idx ON arconte_document_lines (tenant_id, document_id, line_number);

-- ARC-<NNNNNN>: one counter row per tenant, advanced by the BEFORE INSERT trigger with a single
-- upsert, so the row lock serializes allocators and a rolled-back insert releases its number.
CREATE TABLE arconte_document_counters (
    tenant_id  UUID PRIMARY KEY REFERENCES tenants (id),
    last_value BIGINT NOT NULL CHECK (last_value >= 1)
);

CREATE FUNCTION arconte_documents_assign_code() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    next_value BIGINT;
BEGIN
    INSERT INTO arconte_document_counters (tenant_id, last_value) VALUES (NEW.tenant_id, 1)
    ON CONFLICT (tenant_id) DO UPDATE SET last_value = arconte_document_counters.last_value + 1
    RETURNING last_value INTO next_value;
    NEW.code := 'ARC-' || lpad(next_value::text, 6, '0');
    RETURN NEW;
END;
$$;
CREATE TRIGGER arconte_documents_code BEFORE INSERT ON arconte_documents
    FOR EACH ROW EXECUTE FUNCTION arconte_documents_assign_code();

-- One row per tenant. Only the overrides are stored; the API fills the defaults.
CREATE TABLE arconte_settings (
    tenant_id             UUID PRIMARY KEY REFERENCES tenants (id),
    -- { "AutoApprove": true, ... }: the Salesforce ArconteFeatures keys.
    features              JSONB NOT NULL DEFAULT '{}'::jsonb,
    fiscal_formats        TEXT[] NOT NULL DEFAULT '{AR}',
    confidence_threshold  INTEGER NOT NULL DEFAULT 85 CHECK (confidence_threshold BETWEEN 50 AND 100),
    alert_amount_percent  INTEGER NOT NULL DEFAULT 30 CHECK (alert_amount_percent BETWEEN 5 AND 500),
    alert_price_percent   INTEGER NOT NULL DEFAULT 10 CHECK (alert_price_percent BETWEEN 1 AND 500),
    alert_old_days        INTEGER NOT NULL DEFAULT 180 CHECK (alert_old_days BETWEEN 30 AND 3650),
    due_soon_days         INTEGER NOT NULL DEFAULT 7 CHECK (due_soon_days BETWEEN 1 AND 60),
    default_days          INTEGER NOT NULL DEFAULT 30 CHECK (default_days IN (30, 60, 90, 365)),
    default_export_format TEXT NOT NULL DEFAULT 'xlsx'
        CHECK (default_export_format IN ('xlsx', 'csv', 'csv-semicolon', 'tsv')),
    ask_objects           TEXT[] NOT NULL DEFAULT '{arconte_documents,arconte_document_lines}',
    manual_minutes        INTEGER NOT NULL DEFAULT 5 CHECK (manual_minutes BETWEEN 1 AND 120),
    -- n8n reading: models that read, model that re-reads (control) and the wait per model.
    reading_models        TEXT[] NOT NULL DEFAULT '{google/gemini-2.5-flash}'
        CHECK (cardinality(reading_models) BETWEEN 1 AND 4),
    control_model         TEXT NOT NULL DEFAULT 'openai/gpt-4.1-mini',
    timeout_sec           INTEGER NOT NULL DEFAULT 120 CHECK (timeout_sec BETWEEN 10 AND 600),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE arconte_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE arconte_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON arconte_documents AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON arconte_documents AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE arconte_document_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE arconte_document_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON arconte_document_lines AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON arconte_document_lines AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE arconte_document_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE arconte_document_counters FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON arconte_document_counters AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON arconte_document_counters AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE arconte_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE arconte_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON arconte_settings AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON arconte_settings AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Minimum grants: documents are soft-deleted (no DELETE); lines are replaced as a set.
GRANT SELECT, INSERT, UPDATE ON arconte_documents TO vantegrate_app;
GRANT SELECT, INSERT, DELETE ON arconte_document_lines TO vantegrate_app;
GRANT SELECT, INSERT ON arconte_document_counters TO vantegrate_app;
GRANT UPDATE (last_value) ON arconte_document_counters TO vantegrate_app;
GRANT SELECT, INSERT, UPDATE ON arconte_settings TO vantegrate_app;
