-- What the AI read (laboratorio A1): one row per reading of a document, before any correction. A
-- correction overwrites `arconte_documents` and sets the confidence of the field to 100, and a new
-- reading overwrites everything; without this table nobody can tell how often the reading is wrong.
--
-- Append-only: the app role adds and reads, it never rewrites or deletes. Readings made before this
-- migration are not here and are not guessed from the current values.

CREATE TABLE arconte_readings (
    id             UUID PRIMARY KEY,
    tenant_id      UUID NOT NULL REFERENCES tenants (id),
    document_id    UUID NOT NULL,
    -- `first` fills the document; `control` is the second reading of a doubtful one.
    kind           TEXT NOT NULL
        CONSTRAINT arconte_readings_kind_check CHECK (kind IN ('first', 'control')),
    model          TEXT NOT NULL,
    -- Start of the SHA-256 of the prompt, to compare only readings made with the same one.
    prompt_version TEXT NOT NULL
        CONSTRAINT arconte_readings_prompt_check CHECK (prompt_version ~ '^[0-9a-f]{16}$'),
    -- [{ "field": "totalAmount", "value": "1210.00", "confidence": 95 }]: what the model gave,
    -- normalised like the document (dates, amounts, CUIT).
    fields         JSONB NOT NULL
        CONSTRAINT arconte_readings_fields_check CHECK (jsonb_typeof(fields) = 'array'),
    lines          JSONB NOT NULL
        CONSTRAINT arconte_readings_lines_check CHECK (jsonb_typeof(lines) = 'array'),
    -- The untouched JSON of the model: what could not be understood is only here. It names every
    -- field, so the API never serves it (field permissions).
    answer         JSONB NOT NULL
        CONSTRAINT arconte_readings_answer_check CHECK (jsonb_typeof(answer) = 'object'),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (document_id, tenant_id) REFERENCES arconte_documents (id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX arconte_readings_document_idx ON arconte_readings (tenant_id, document_id, created_at, id);

ALTER TABLE arconte_readings ENABLE ROW LEVEL SECURITY;
ALTER TABLE arconte_readings FORCE ROW LEVEL SECURITY;
CREATE POLICY allow_all ON arconte_readings AS PERMISSIVE USING (true) WITH CHECK (true);
CREATE POLICY tenant_isolation ON arconte_readings AS RESTRICTIVE
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT ON arconte_readings TO vantegrate_app;
