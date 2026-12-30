//! The versions of the reading rules of the Laboratory (L8a, migration 0118). Every write runs
//! after [`TenantTx::lock_lab_cases`], the company's turn to write in the Laboratory.

use chrono::{DateTime, Utc};
use sqlx::FromRow;
use uuid::Uuid;

use crate::{StoreError, TenantTx};

#[derive(Debug, Clone, FromRow)]
pub struct LabInstructionsRow {
    pub id: Uuid,
    pub name: String,
    pub rules: String,
    pub revision: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
}

/// The newest test that tried a version.
#[derive(Debug, Clone, FromRow)]
pub struct LabInstructionsTestRow {
    pub instructions_id: Uuid,
    pub id: Uuid,
    pub status: String,
    pub verdict: Option<String>,
    pub created_at: DateTime<Utc>,
}

const VERSION: &str = "SELECT id, name, rules, revision, created_at, updated_at, deleted_at \
    FROM lab_instructions WHERE tenant_id = $1";

impl TenantTx {
    /// The live ones, or the deleted ones; the last edited first.
    pub async fn lab_instructions_list(
        &mut self,
        deleted: bool,
    ) -> Result<Vec<LabInstructionsRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "{VERSION} AND (deleted_at IS NOT NULL) = $2 ORDER BY updated_at DESC, id DESC"
        ))
        .bind(self.tenant_id)
        .bind(deleted)
        .fetch_all(&mut **self)
        .await?)
    }

    pub async fn lab_instructions(
        &mut self,
        id: Uuid,
    ) -> Result<Option<LabInstructionsRow>, StoreError> {
        Ok(sqlx::query_as(&format!("{VERSION} AND id = $2"))
            .bind(self.tenant_id)
            .bind(id)
            .fetch_optional(&mut **self)
            .await?)
    }

    /// Whether a live version other than `except` has this name, capitals apart.
    pub async fn lab_instructions_name_taken(
        &mut self,
        name: &str,
        except: Uuid,
    ) -> Result<bool, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM lab_instructions WHERE tenant_id = $1 \
               AND deleted_at IS NULL AND lower(name) = lower($2) AND id <> $3)",
        )
        .bind(self.tenant_id)
        .bind(name)
        .bind(except)
        .fetch_one(&mut **self)
        .await?)
    }

    pub async fn insert_lab_instructions(
        &mut self,
        id: Uuid,
        name: &str,
        rules: &str,
        actor: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO lab_instructions (id, tenant_id, name, rules, created_by, updated_by) \
             VALUES ($1, $2, $3, $4, $5, $5)",
        )
        .bind(id)
        .bind(self.tenant_id)
        .bind(name)
        .bind(rules)
        .bind(actor)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    pub async fn update_lab_instructions(
        &mut self,
        id: Uuid,
        name: &str,
        rules: &str,
        actor: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE lab_instructions SET name = $3, rules = $4, revision = revision + 1, \
               updated_by = $5, updated_at = clock_timestamp() \
             WHERE tenant_id = $1 AND id = $2",
        )
        .bind(self.tenant_id)
        .bind(id)
        .bind(name)
        .bind(rules)
        .bind(actor)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    pub async fn set_lab_instructions_deleted(
        &mut self,
        id: Uuid,
        deleted: bool,
        actor: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE lab_instructions SET \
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

    /// Of every version that was tried.
    pub async fn lab_instructions_last_tests(
        &mut self,
    ) -> Result<Vec<LabInstructionsTestRow>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT DISTINCT ON (instructions_id) instructions_id, id, status, verdict, created_at \
             FROM lab_tests WHERE tenant_id = $1 AND instructions_id IS NOT NULL \
             ORDER BY instructions_id, created_at DESC, id DESC",
        )
        .bind(self.tenant_id)
        .fetch_all(&mut **self)
        .await?)
    }
}
