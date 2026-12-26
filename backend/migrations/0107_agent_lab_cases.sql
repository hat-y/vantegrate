-- The cases of documents of the Laboratory (odd/tasks/laboratorio.md, L4a).
--
-- `lab_case_suppliers`: the group of each supplier of a company («Para mejorar» / «Reservados»).
-- The group is stored ONLY here, one row per supplier, so a supplier cannot be in both.
--
-- `lab_cases`: a document with its own copy of the file, what should be read from it and, when
-- known, what a model read. It does not depend on the Arconte document it may come from
-- (`source_document_id` is not a foreign key). Deleting is `deleted_at`: the app role never
-- deletes a row, and the file stays.
--
-- Additive: the previous API version ignores both tables.

CREATE TABLE lab_case_suppliers (
    tenant_id    UUID NOT NULL REFERENCES tenants (id),
    -- `tax:<digits of the CUIT>`, else `name:<folded name>`.
    supplier_key TEXT NOT NULL CHECK (supplier_key ~ '^(tax|name):.' AND length(supplier_key) <= 320),
    -- The folded name it was last saved with; '' when it has none.
    name_key     TEXT NOT NULL,
    case_group   TEXT NOT NULL
        CONSTRAINT lab_case_suppliers_group_check CHECK (case_group IN ('improve', 'reserved')),
    PRIMARY KEY (tenant_id, supplier_key)
);

CREATE TABLE lab_cases (
    id                 UUID PRIMARY KEY,
    tenant_id          UUID NOT NULL REFERENCES tenants (id),
    object_id          UUID NOT NULL,
    file_name          TEXT NOT NULL,
    content_type       TEXT NOT NULL,
    size_bytes         BIGINT NOT NULL CHECK (size_bytes > 0),
    sha256             TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    supplier_key       TEXT NOT NULL,
    -- Of this case's own supplier name; '' when it has none. A name alone finds its CUIT by it.
    name_key           TEXT NOT NULL,
    tax_digits         TEXT CHECK (tax_digits IS NULL OR supplier_key = 'tax:' || tax_digits),
    -- Arconte's key of an invoice; NULL = the case is an invoice of its own.
    invoice_key        TEXT,
    -- { "<field of Arconte>": "value" | null }: what should be read.
    fields             JSONB NOT NULL CHECK (jsonb_typeof(fields) = 'object'),
    lines              JSONB NOT NULL CHECK (jsonb_typeof(lines) = 'array'),
    read_model         TEXT,
    read_fields        JSONB CHECK (jsonb_typeof(read_fields) = 'array'),
    read_lines         JSONB CHECK (jsonb_typeof(read_lines) = 'array'),
    severe             BOOLEAN NOT NULL,
    origin             TEXT NOT NULL CHECK (origin IN ('upload', 'document')),
    source_document_id UUID,
    revision           INTEGER NOT NULL DEFAULT 1,
    created_by         UUID NOT NULL,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_by         UUID NOT NULL,
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    deleted_by         UUID,
    deleted_at         TIMESTAMPTZ,
    CHECK ((read_model IS NULL) = (read_fields IS NULL)
        AND (read_model IS NULL) = (read_lines IS NULL)),
    FOREIGN KEY (tenant_id, supplier_key) REFERENCES lab_case_suppliers (tenant_id, supplier_key),
    FOREIGN KEY (object_id, tenant_id) REFERENCES stored_objects (id, tenant_id),
    FOREIGN KEY (created_by, tenant_id) REFERENCES users (id, tenant_id),
    FOREIGN KEY (updated_by, tenant_id) REFERENCES users (id, tenant_id),
    FOREIGN KEY (deleted_by, tenant_id) REFERENCES users (id, tenant_id)
);
CREATE UNIQUE INDEX lab_cases_live_file ON lab_cases (tenant_id, sha256) WHERE deleted_at IS NULL;
CREATE INDEX lab_cases_list_idx ON lab_cases (tenant_id, created_at DESC, id DESC);
CREATE INDEX lab_cases_supplier_idx ON lab_cases (tenant_id, supplier_key);
CREATE INDEX lab_cases_name_idx ON lab_cases (tenant_id, name_key);

ALTER TABLE lab_case_suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE lab_case_suppliers FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON lab_case_suppliers AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON lab_case_suppliers AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE lab_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE lab_cases FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON lab_cases AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON lab_cases AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT ON lab_case_suppliers TO vantegrate_app;
GRANT UPDATE (name_key, case_group) ON lab_case_suppliers TO vantegrate_app;
GRANT SELECT, INSERT ON lab_cases TO vantegrate_app;
GRANT UPDATE (supplier_key, name_key, tax_digits, invoice_key, fields, lines, severe, revision,
    updated_by, updated_at, deleted_by, deleted_at) ON lab_cases TO vantegrate_app;
