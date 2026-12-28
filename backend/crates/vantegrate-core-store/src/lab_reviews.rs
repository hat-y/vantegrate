//! The cases to review of the Laboratory (L7a, migration 0117): files uploaded to become cases,
//! read by a model and waiting for a person. A table of their own, so that nothing that reads
//! `lab_cases` can see one. Every write runs after [`TenantTx::lock_lab_cases`], except the two
//! that start and end a reading.

use chrono::{DateTime, Utc};
use sqlx::FromRow;
use uuid::Uuid;

use crate::{StoreError, TenantTx};

/// JSONB travels as text.
#[derive(Debug, Clone, FromRow)]
pub struct LabReviewRow {
    pub id: Uuid,
    pub object_id: Uuid,
    pub file_name: String,
    pub content_type: String,
    pub size_bytes: i64,
    pub sha256: String,
    /// `pending`, `running`, `read` or `unread`.
    pub state: String,
    /// Why there is no reading; set exactly when `unread`.
    pub no_reading: Option<String>,
    /// The model last asked.
    pub model: Option<String>,
    pub read_fields: Option<String>,
    pub read_lines: Option<String>,
    pub refusals: i16,
    /// Who asked for the reading: its cost goes to the ledger in their name.
    pub read_by: Uuid,
    pub created_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
    /// The case it became once confirmed.
    pub case_id: Option<Uuid>,
}

pub struct NewLabReview<'a> {
    pub id: Uuid,
    pub object_id: Uuid,
    pub file_name: &'a str,
    pub content_type: &'a str,
    pub size_bytes: i64,
    pub sha256: &'a str,
    pub actor: Uuid,
}

/// How a `running` reading ended.
#[derive(Debug, Default)]
pub struct LabReviewEnd {
    /// `pending` (refused without a charge), `read` or `unread`.
    pub state: &'static str,
    pub no_reading: Option<&'static str>,
    pub read_fields: Option<String>,
    pub read_lines: Option<String>,
    pub refusals: i16,
    pub wait_secs: i32,
}

const COLUMNS: &str = "id, object_id, file_name, content_type, size_bytes, sha256, state, \
    no_reading, model, read_fields::text AS read_fields, read_lines::text AS read_lines, \
    refusals, read_by, created_at, deleted_at, case_id";

impl TenantTx {
    pub async fn insert_lab_review(&mut self, new: &NewLabReview<'_>) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO lab_case_reviews (id, tenant_id, object_id, file_name, content_type, \
               size_bytes, sha256, created_by, read_by) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)",
        )
        .bind(new.id)
        .bind(self.tenant_id)
        .bind(new.object_id)
        .bind(new.file_name)
        .bind(new.content_type)
        .bind(new.size_bytes)
        .bind(new.sha256)
        .bind(new.actor)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// The ones waiting in the order they were uploaded, or the deleted ones, the last uploaded first:
    /// only the deleted ones can be more than 500.
    pub async fn lab_reviews(&mut self, deleted: bool) -> Result<Vec<LabReviewRow>, StoreError> {
        let (which, order) = if deleted {
            ("IS NOT NULL", "created_at DESC, id DESC")
        } else {
            ("IS NULL", "created_at, id")
        };
        Ok(sqlx::query_as(&format!(
            "SELECT {COLUMNS} FROM lab_case_reviews \
             WHERE tenant_id = $1 AND case_id IS NULL AND deleted_at {which} \
             ORDER BY {order} LIMIT 500"
        ))
        .bind(self.tenant_id)
        .fetch_all(&mut **self)
        .await?)
    }

    /// The ones among `ids`: waiting, deleted or confirmed.
    pub async fn lab_reviews_by_id(
        &mut self,
        ids: &[Uuid],
    ) -> Result<Vec<LabReviewRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {COLUMNS} FROM lab_case_reviews WHERE tenant_id = $1 AND id = ANY($2) \
             ORDER BY id"
        ))
        .bind(self.tenant_id)
        .bind(ids.to_vec())
        .fetch_all(&mut **self)
        .await?)
    }

    /// `(being read, to review)` among the ones waiting.
    pub async fn lab_review_counts(&mut self) -> Result<(i64, i64), StoreError> {
        Ok(sqlx::query_as(
            "SELECT count(*) FILTER (WHERE state IN ('pending', 'running')), \
                    count(*) FILTER (WHERE state IN ('read', 'unread')) \
             FROM lab_case_reviews \
             WHERE tenant_id = $1 AND case_id IS NULL AND deleted_at IS NULL",
        )
        .bind(self.tenant_id)
        .fetch_one(&mut **self)
        .await?)
    }

    /// Deletes (recoverably) or brings back one. A reading not started yet is cancelled, so that
    /// bringing it back never calls a model.
    pub async fn set_lab_review_deleted(
        &mut self,
        id: Uuid,
        deleted: bool,
        actor: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE lab_case_reviews SET \
               deleted_at = CASE WHEN $3 THEN clock_timestamp() END, \
               deleted_by = CASE WHEN $3 THEN $4::uuid END, \
               state = CASE WHEN $3 AND state = 'pending' THEN 'unread' ELSE state END, \
               no_reading = CASE WHEN $3 AND state = 'pending' THEN 'cancelled' \
                                 ELSE no_reading END \
             WHERE tenant_id = $1 AND id = $2 AND case_id IS NULL",
        )
        .bind(self.tenant_id)
        .bind(id)
        .bind(deleted)
        .bind(actor)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Asks for the reading of an `unread` one again.
    pub async fn queue_lab_review(&mut self, id: Uuid, actor: Uuid) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE lab_case_reviews SET state = 'pending', no_reading = NULL, refusals = 0, \
               file_since = NULL, not_before = clock_timestamp(), read_by = $3 \
             WHERE tenant_id = $1 AND id = $2 AND state = 'unread' AND deleted_at IS NULL \
               AND case_id IS NULL",
        )
        .bind(self.tenant_id)
        .bind(id)
        .bind(actor)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    pub async fn confirm_lab_review(
        &mut self,
        id: Uuid,
        case: Uuid,
        actor: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE lab_case_reviews SET case_id = $3, confirmed_by = $4, \
               confirmed_at = clock_timestamp() \
             WHERE tenant_id = $1 AND id = $2 AND case_id IS NULL",
        )
        .bind(self.tenant_id)
        .bind(id)
        .bind(case)
        .bind(actor)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// The oldest reading that is due.
    pub async fn next_lab_review(&mut self) -> Result<Option<LabReviewRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {COLUMNS} FROM lab_case_reviews \
             WHERE tenant_id = $1 AND state = 'pending' AND not_before <= clock_timestamp() \
             ORDER BY created_at, id LIMIT 1"
        ))
        .bind(self.tenant_id)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Seconds until a pending reading is due; `None` without any.
    pub async fn lab_review_wait(&mut self) -> Result<Option<f64>, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT GREATEST(EXTRACT(EPOCH FROM min(not_before) - clock_timestamp()), 0)::float8 \
             FROM lab_case_reviews WHERE tenant_id = $1 AND state = 'pending' HAVING count(*) > 0",
        )
        .bind(self.tenant_id)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Whether some reading is waiting or being made.
    pub async fn lab_reviews_unfinished(&mut self) -> Result<bool, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM lab_case_reviews \
             WHERE tenant_id = $1 AND state IN ('pending', 'running'))",
        )
        .bind(self.tenant_id)
        .fetch_one(&mut **self)
        .await?)
    }

    pub async fn running_lab_reviews(&mut self) -> Result<Vec<LabReviewRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {COLUMNS} FROM lab_case_reviews WHERE tenant_id = $1 AND state = 'running'"
        ))
        .bind(self.tenant_id)
        .fetch_all(&mut **self)
        .await?)
    }

    /// `pending` → `running`, for `model`; `false` when it is no longer pending. To be committed
    /// before the model is called.
    pub async fn start_lab_review(&mut self, id: Uuid, model: &str) -> Result<bool, StoreError> {
        Ok(sqlx::query(
            "UPDATE lab_case_reviews SET state = 'running', model = $3, file_since = NULL \
             WHERE tenant_id = $1 AND id = $2 AND state = 'pending'",
        )
        .bind(self.tenant_id)
        .bind(id)
        .bind(model)
        .execute(&mut **self)
        .await?
        .rows_affected()
            == 1)
    }

    /// Writes how a reading ended, only while it is `running`: `false` = nothing was written. One
    /// deleted meanwhile does not go back to wait: it is `cancelled`.
    pub async fn end_lab_review(
        &mut self,
        id: Uuid,
        end: &LabReviewEnd,
    ) -> Result<bool, StoreError> {
        Ok(sqlx::query(
            "UPDATE lab_case_reviews SET \
               state = CASE WHEN $3 = 'pending' AND deleted_at IS NOT NULL THEN 'unread' \
                            ELSE $3 END, \
               no_reading = CASE WHEN $3 = 'pending' AND deleted_at IS NOT NULL THEN 'cancelled' \
                                 ELSE $4 END, \
               read_fields = $5::text::jsonb, read_lines = $6::text::jsonb, refusals = $7, \
               not_before = clock_timestamp() + make_interval(secs => $8) \
             WHERE tenant_id = $1 AND id = $2 AND state = 'running'",
        )
        .bind(self.tenant_id)
        .bind(id)
        .bind(end.state)
        .bind(end.no_reading)
        .bind(&end.read_fields)
        .bind(&end.read_lines)
        .bind(end.refusals)
        .bind(f64::from(end.wait_secs))
        .execute(&mut **self)
        .await?
        .rows_affected()
            == 1)
    }

    /// Every pending reading is given up for `why`: nothing is called for them.
    pub async fn give_up_lab_reviews(&mut self, why: &str) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE lab_case_reviews SET state = 'unread', no_reading = $2 \
             WHERE tenant_id = $1 AND state = 'pending'",
        )
        .bind(self.tenant_id)
        .bind(why)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// The file of a pending reading could not be got: it waits `retry_secs`, and is given up once
    /// it has waited `grace_secs`. Nothing was called.
    pub async fn defer_lab_review(
        &mut self,
        id: Uuid,
        retry_secs: i32,
        grace_secs: i32,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE lab_case_reviews SET \
               file_since = COALESCE(file_since, clock_timestamp()), \
               not_before = clock_timestamp() + make_interval(secs => $3), \
               state = CASE WHEN file_since < clock_timestamp() - make_interval(secs => $4) \
                            THEN 'unread' ELSE state END, \
               no_reading = CASE WHEN file_since < clock_timestamp() - make_interval(secs => $4) \
                                 THEN 'file-unavailable' END \
             WHERE tenant_id = $1 AND id = $2 AND state = 'pending'",
        )
        .bind(self.tenant_id)
        .bind(id)
        .bind(f64::from(retry_secs))
        .bind(f64::from(grace_secs))
        .execute(&mut **self)
        .await?;
        Ok(())
    }
}
