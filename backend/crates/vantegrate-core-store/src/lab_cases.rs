//! The cases of documents of the Laboratory (L4a, migration 0107). NUMERIC is not used: values are
//! the text a person wrote; JSONB travels as text. Every write runs after [`TenantTx::lock_lab_cases`].

use chrono::{DateTime, Utc};
use sqlx::FromRow;
use uuid::Uuid;

use crate::{StoreError, TenantTx, new_id};

/// A case as it is listed: with the group of its supplier and how many live cases its invoice has.
#[derive(Debug, Clone, FromRow)]
pub struct LabCaseRow {
    pub id: Uuid,
    pub object_id: Uuid,
    pub file_name: String,
    pub content_type: String,
    pub sha256: String,
    pub supplier_id: Uuid,
    pub name_key: String,
    pub tax_digits: Option<String>,
    pub fields: String,
    pub lines: String,
    pub read_model: Option<String>,
    pub read_fields: Option<String>,
    pub read_lines: Option<String>,
    pub severe: bool,
    pub origin: String,
    pub revision: i32,
    pub created_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
    pub case_group: String,
    pub copies: i64,
    /// What groups the copies of an invoice: its key, else the case itself.
    pub invoice: String,
}

/// What a person can change of a case, and what derives from it.
pub struct LabCaseData {
    pub supplier_id: Uuid,
    pub name_key: String,
    pub tax_digits: Option<String>,
    pub invoice_key: Option<String>,
    pub fields: String,
    pub lines: String,
    pub severe: bool,
}

pub struct NewLabCase<'a> {
    pub id: Uuid,
    pub object_id: Uuid,
    pub file_name: &'a str,
    pub content_type: &'a str,
    pub size_bytes: i64,
    pub sha256: &'a str,
    /// `upload` or `document`.
    pub origin: &'a str,
    pub source_document_id: Option<Uuid>,
    pub read_model: Option<&'a str>,
    pub read_fields: Option<&'a str>,
    pub read_lines: Option<&'a str>,
    pub actor: Uuid,
}

/// An approved document of Arconte whose file is no live case.
#[derive(Debug, Clone, FromRow)]
pub struct LabCandidateRow {
    pub id: Uuid,
    pub file_name: Option<String>,
    pub supplier_name: Option<String>,
    pub document_type: Option<String>,
    pub letter: Option<String>,
    pub point_of_sale: Option<String>,
    pub document_number: Option<String>,
    pub issue_date: Option<chrono::NaiveDate>,
    pub currency: Option<String>,
    pub total_amount: Option<String>,
}

const SELECT: &str = "SELECT c.id, c.object_id, c.file_name, c.content_type, c.sha256, \
    c.supplier_id, c.name_key, c.tax_digits, c.fields::text AS fields, c.lines::text AS lines, \
    c.read_model, c.read_fields::text AS read_fields, c.read_lines::text AS read_lines, c.severe, \
    c.origin, c.revision, c.created_at, c.deleted_at, s.case_group, \
    CASE WHEN c.invoice_key IS NULL THEN 1 ELSE \
      (SELECT count(*) FROM lab_cases o WHERE o.tenant_id = c.tenant_id \
         AND o.invoice_key = c.invoice_key AND o.deleted_at IS NULL AND o.id <> c.id) + 1 \
    END AS copies, \
    COALESCE(c.invoice_key, c.id::text) AS invoice \
    FROM lab_cases c JOIN lab_case_suppliers s \
      ON s.tenant_id = c.tenant_id AND s.id = c.supplier_id \
    WHERE c.tenant_id = $1";

impl TenantTx {
    /// One writer of the company's cases at a time: it counts, chooses a group and moves cases
    /// between suppliers. Its own statement, so what is read next is current (AGENTS.md lesson 14).
    pub async fn lock_lab_cases(&mut self) -> Result<(), StoreError> {
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended('lab-cases:' || $1::text, 0))")
            .bind(self.tenant_id)
            .execute(&mut **self)
            .await?;
        Ok(())
    }

    /// The live cases, or the deleted ones (500 at most), newest first.
    pub async fn lab_cases(&mut self, deleted: bool) -> Result<Vec<LabCaseRow>, StoreError> {
        let which = if deleted { "IS NOT NULL" } else { "IS NULL" };
        Ok(sqlx::query_as(&format!(
            "{SELECT} AND c.deleted_at {which} ORDER BY c.created_at DESC, c.id DESC LIMIT 500"
        ))
        .bind(self.tenant_id)
        .fetch_all(&mut **self)
        .await?)
    }

    /// The case among `ids`, live or deleted.
    pub async fn lab_cases_by_id(&mut self, ids: &[Uuid]) -> Result<Vec<LabCaseRow>, StoreError> {
        Ok(
            sqlx::query_as(&format!("{SELECT} AND c.id = ANY($2) ORDER BY c.id"))
                .bind(self.tenant_id)
                .bind(ids.to_vec())
                .fetch_all(&mut **self)
                .await?,
        )
    }

    /// What the limit counts: live cases and the ones waiting to be reviewed.
    pub async fn live_lab_case_count(&mut self) -> Result<i64, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT (SELECT count(*) FROM lab_cases \
                      WHERE tenant_id = $1 AND deleted_at IS NULL) \
                  + (SELECT count(*) FROM lab_case_reviews \
                      WHERE tenant_id = $1 AND deleted_at IS NULL AND case_id IS NULL)",
        )
        .bind(self.tenant_id)
        .fetch_one(&mut **self)
        .await?)
    }

    /// Whether a live case, or one waiting to be reviewed, already holds this exact file.
    pub async fn lab_file_is_a_case(&mut self, sha256: &str) -> Result<bool, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM lab_cases \
             WHERE tenant_id = $1 AND sha256 = $2 AND deleted_at IS NULL) \
             OR EXISTS (SELECT 1 FROM lab_case_reviews \
             WHERE tenant_id = $1 AND sha256 = $2 AND deleted_at IS NULL AND case_id IS NULL)",
        )
        .bind(self.tenant_id)
        .bind(sha256)
        .fetch_one(&mut **self)
        .await?)
    }

    pub async fn insert_lab_case(
        &mut self,
        new: &NewLabCase<'_>,
        data: &LabCaseData,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO lab_cases (id, tenant_id, object_id, file_name, content_type, \
               size_bytes, sha256, supplier_id, name_key, tax_digits, invoice_key, fields, \
               lines, read_model, read_fields, read_lines, severe, origin, source_document_id, \
               created_by, updated_by) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::text::jsonb, \
               $13::text::jsonb, $14, $15::text::jsonb, $16::text::jsonb, $17, $18, $19, $20, $20)",
        )
        .bind(new.id)
        .bind(self.tenant_id)
        .bind(new.object_id)
        .bind(new.file_name)
        .bind(new.content_type)
        .bind(new.size_bytes)
        .bind(new.sha256)
        .bind(data.supplier_id)
        .bind(&data.name_key)
        .bind(&data.tax_digits)
        .bind(&data.invoice_key)
        .bind(&data.fields)
        .bind(&data.lines)
        .bind(new.read_model)
        .bind(new.read_fields)
        .bind(new.read_lines)
        .bind(data.severe)
        .bind(new.origin)
        .bind(new.source_document_id)
        .bind(new.actor)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    pub async fn update_lab_case(
        &mut self,
        id: Uuid,
        data: &LabCaseData,
        actor: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE lab_cases SET supplier_id = $3, name_key = $4, tax_digits = $5, \
               invoice_key = $6, fields = $7::text::jsonb, lines = $8::text::jsonb, severe = $9, \
               revision = revision + 1, updated_by = $10, updated_at = clock_timestamp() \
             WHERE tenant_id = $1 AND id = $2",
        )
        .bind(self.tenant_id)
        .bind(id)
        .bind(data.supplier_id)
        .bind(&data.name_key)
        .bind(&data.tax_digits)
        .bind(&data.invoice_key)
        .bind(&data.fields)
        .bind(&data.lines)
        .bind(data.severe)
        .bind(actor)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Deletes (recoverably) or brings back one case.
    pub async fn set_lab_case_deleted(
        &mut self,
        id: Uuid,
        deleted: bool,
        actor: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE lab_cases SET \
               deleted_at = CASE WHEN $3 THEN clock_timestamp() END, \
               deleted_by = CASE WHEN $3 THEN $4::uuid END \
             WHERE tenant_id = $1 AND id = $2",
        )
        .bind(self.tenant_id)
        .bind(id)
        .bind(deleted)
        .bind(actor)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// The suppliers, and their groups, of the other live cases with this CUIT or this name.
    pub async fn lab_suppliers_matching(
        &mut self,
        except: Uuid,
        tax_digits: Option<&str>,
        name_key: &str,
    ) -> Result<Vec<(Uuid, String)>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT DISTINCT s.id, s.case_group FROM lab_cases c JOIN lab_case_suppliers s \
               ON s.tenant_id = c.tenant_id AND s.id = c.supplier_id \
             WHERE c.tenant_id = $1 AND c.deleted_at IS NULL AND c.id <> $2 \
               AND (c.tax_digits = $3 OR (c.name_key = $4 AND $4 <> '')) \
             ORDER BY s.id",
        )
        .bind(self.tenant_id)
        .bind(except)
        .bind(tax_digits)
        .bind(name_key)
        .fetch_all(&mut **self)
        .await?)
    }

    pub async fn insert_lab_supplier(&mut self, group: &str) -> Result<Uuid, StoreError> {
        let id = new_id();
        sqlx::query(
            "INSERT INTO lab_case_suppliers (id, tenant_id, case_group) VALUES ($1, $2, $3)",
        )
        .bind(id)
        .bind(self.tenant_id)
        .bind(group)
        .execute(&mut **self)
        .await?;
        Ok(id)
    }

    pub async fn set_lab_supplier_group(
        &mut self,
        id: Uuid,
        group: &str,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE lab_case_suppliers SET case_group = $3 WHERE tenant_id = $1 AND id = $2",
        )
        .bind(self.tenant_id)
        .bind(id)
        .bind(group)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// The live cases of one supplier.
    pub async fn lab_supplier_cases(&mut self, id: Uuid) -> Result<Vec<Uuid>, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT id FROM lab_cases \
             WHERE tenant_id = $1 AND supplier_id = $2 AND deleted_at IS NULL ORDER BY id",
        )
        .bind(self.tenant_id)
        .bind(id)
        .fetch_all(&mut **self)
        .await?)
    }

    /// The live cases of one supplier with what joins them: `(case, CUIT, name)`.
    pub async fn lab_supplier_identities(
        &mut self,
        id: Uuid,
    ) -> Result<Vec<(Uuid, Option<String>, String)>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT id, tax_digits, name_key FROM lab_cases \
             WHERE tenant_id = $1 AND supplier_id = $2 AND deleted_at IS NULL ORDER BY id",
        )
        .bind(self.tenant_id)
        .bind(id)
        .fetch_all(&mut **self)
        .await?)
    }

    /// These cases become a supplier of their own, in the group `from` has.
    pub async fn split_lab_supplier(
        &mut self,
        from: Uuid,
        cases: &[Uuid],
    ) -> Result<(), StoreError> {
        let id = new_id();
        sqlx::query(
            "INSERT INTO lab_case_suppliers (id, tenant_id, case_group) \
             SELECT $1, tenant_id, case_group FROM lab_case_suppliers \
             WHERE tenant_id = $2 AND id = $3",
        )
        .bind(id)
        .bind(self.tenant_id)
        .bind(from)
        .execute(&mut **self)
        .await?;
        sqlx::query("UPDATE lab_cases SET supplier_id = $3 WHERE tenant_id = $1 AND id = ANY($2)")
            .bind(self.tenant_id)
            .bind(cases.to_vec())
            .bind(id)
            .execute(&mut **self)
            .await?;
        Ok(())
    }

    /// Every case of `from`, deleted ones too, becomes one of `to`.
    pub async fn merge_lab_suppliers(&mut self, from: Uuid, to: Uuid) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE lab_cases SET supplier_id = $3 WHERE tenant_id = $1 AND supplier_id = $2",
        )
        .bind(self.tenant_id)
        .bind(from)
        .bind(to)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    pub async fn set_lab_case_supplier(
        &mut self,
        case: Uuid,
        supplier: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query("UPDATE lab_cases SET supplier_id = $3 WHERE tenant_id = $1 AND id = $2")
            .bind(self.tenant_id)
            .bind(case)
            .bind(supplier)
            .execute(&mut **self)
            .await?;
        Ok(())
    }

    /// Live invoices of each group `(improve, reserved)`, without the case `except`.
    pub async fn lab_invoices_by_group(&mut self, except: Uuid) -> Result<(i64, i64), StoreError> {
        Ok(sqlx::query_as(
            "SELECT count(DISTINCT COALESCE(c.invoice_key, c.id::text)) \
                      FILTER (WHERE s.case_group = 'improve'), \
                    count(DISTINCT COALESCE(c.invoice_key, c.id::text)) \
                      FILTER (WHERE s.case_group = 'reserved') \
             FROM lab_cases c JOIN lab_case_suppliers s \
               ON s.tenant_id = c.tenant_id AND s.id = c.supplier_id \
             WHERE c.tenant_id = $1 AND c.deleted_at IS NULL AND c.id <> $2",
        )
        .bind(self.tenant_id)
        .bind(except)
        .fetch_one(&mut **self)
        .await?)
    }

    /// The 50 newest approved or exported documents that are no live case and match `like`
    /// (`%` = all) by supplier, number or file name.
    pub async fn lab_case_candidates(
        &mut self,
        like: &str,
    ) -> Result<Vec<LabCandidateRow>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT d.id, d.file_name, d.supplier_name, d.document_type, d.letter, \
               d.point_of_sale, d.document_number, d.issue_date, d.currency, \
               d.total_amount::text AS total_amount \
             FROM arconte_documents d \
             LEFT JOIN stored_objects o ON o.tenant_id = d.tenant_id \
               AND o.object_key = d.storage_key AND o.deleted_at IS NULL \
             WHERE d.tenant_id = $1 AND d.deleted_at IS NULL \
               AND d.status IN ('approved', 'exported') \
               AND NOT EXISTS (SELECT 1 FROM lab_cases c WHERE c.tenant_id = $1 \
                 AND c.deleted_at IS NULL AND c.sha256 = o.sha256) \
               AND NOT EXISTS (SELECT 1 FROM lab_case_reviews r WHERE r.tenant_id = $1 \
                 AND r.deleted_at IS NULL AND r.case_id IS NULL AND r.sha256 = o.sha256) \
               AND (COALESCE(d.supplier_name, '') ILIKE $2 \
                 OR COALESCE(d.document_number, '') ILIKE $2 \
                 OR COALESCE(d.file_name, '') ILIKE $2) \
             ORDER BY d.created_at DESC, d.id DESC LIMIT 50",
        )
        .bind(self.tenant_id)
        .bind(like)
        .fetch_all(&mut **self)
        .await?)
    }
}
