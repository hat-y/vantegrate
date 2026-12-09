//! Metadata of objects kept in object storage (T37, migration 0021, ADR-0001 D43). The bytes
//! live in the S3-compatible bucket (`vantegrate-core-storage`); this table records which tenant
//! owns which key. The app role can SELECT, INSERT and soft-delete (`UPDATE (deleted_at)`); the
//! store never hard-deletes a row.

use chrono::{DateTime, Utc};
use sqlx::FromRow;
use uuid::Uuid;

use crate::{StoreError, TenantTx, new_id};

/// What the caller knows after a successful upload.
pub struct NewStoredObject<'a> {
    /// One of `vantegrate_core_types::modules::MODULE_KEYS`.
    pub module_key: &'a str,
    /// `<tenant_id>/<module_key>/<uuid>` (the table CHECK enforces the prefix).
    pub object_key: &'a str,
    pub content_type: &'a str,
    pub size_bytes: i64,
    /// Lowercase hex SHA-256 of the bytes.
    pub sha256: &'a str,
    pub created_by: Option<Uuid>,
}

#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct StoredObject {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub module_key: String,
    pub object_key: String,
    pub content_type: String,
    pub size_bytes: i64,
    pub sha256: String,
    pub created_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
}

const COLUMNS: &str = "id, tenant_id, module_key, object_key, content_type, size_bytes, sha256, \
                       created_by, created_at, deleted_at";

impl TenantTx {
    /// Records an uploaded object for this tenant.
    pub async fn record_stored_object(
        &mut self,
        o: &NewStoredObject<'_>,
    ) -> Result<StoredObject, StoreError> {
        Ok(sqlx::query_as(&format!(
            "INSERT INTO stored_objects \
               (id, tenant_id, module_key, object_key, content_type, size_bytes, sha256, created_by) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING {COLUMNS}"
        ))
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(o.module_key)
        .bind(o.object_key)
        .bind(o.content_type)
        .bind(o.size_bytes)
        .bind(o.sha256)
        .bind(o.created_by)
        .fetch_one(&mut **self)
        .await?)
    }

    /// The live (not soft-deleted) object, or `None` (also for another tenant's id).
    pub async fn find_stored_object(
        &mut self,
        id: Uuid,
    ) -> Result<Option<StoredObject>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {COLUMNS} FROM stored_objects WHERE id = $1 AND deleted_at IS NULL"
        ))
        .bind(id)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Marks the object deleted; `false` when it is unknown, foreign or already deleted.
    pub async fn soft_delete_stored_object(&mut self, id: Uuid) -> Result<bool, StoreError> {
        Ok(sqlx::query(
            "UPDATE stored_objects SET deleted_at = clock_timestamp() \
             WHERE id = $1 AND deleted_at IS NULL",
        )
        .bind(id)
        .execute(&mut **self)
        .await?
        .rows_affected()
            == 1)
    }
}
