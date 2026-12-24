-- The fiscal QR codes printed on a document (laboratorio A2), as ARCA defines them, read without AI:
-- [{ "issueDate", "supplierTaxId", "pointOfSale", "typeCode", "documentNumber", "totalAmount",
-- "currency", "buyerTaxId", "cae" }]. They are kept so that a correction is compared again; the
-- outcome is `qr_status`. They name every field, so the API never serves them (field permissions).
-- NULL: not looked for, or none found. The table's RLS and the app role's UPDATE already cover it.
ALTER TABLE arconte_documents ADD COLUMN fiscal_codes JSONB
    CONSTRAINT arconte_documents_fiscal_codes_check
    CHECK (fiscal_codes IS NULL OR jsonb_typeof(fiscal_codes) = 'array');
