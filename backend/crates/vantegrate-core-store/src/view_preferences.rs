//! Saved list views per user and object (T10d2, migration 0014, ADR-0001 D33). Every statement is
//! scoped to the calling user and the object: a view of someone else, or of another object, is
//! simply not found. The API validates the JSON contents; this module stores them. Runs only on a
//! [`TenantTx`] (RLS scopes every statement).

use chrono::{DateTime, Utc};
use serde_json::Value;
use uuid::Uuid;

use crate::{StoreError, TenantTx, new_id};

/// One stored view. The JSONB columns are read as text and parsed on access.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ViewRow {
    pub id: Uuid,
    pub user_id: Uuid,
    pub object_id: Uuid,
    columns: String,
    filters: String,
    sort: String,
    pub density: String,
    pub page_size: i32,
    pub is_default: bool,
    pub version: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl ViewRow {
    pub fn columns(&self) -> Value {
        parse(&self.columns)
    }
    pub fn filters(&self) -> Value {
        parse(&self.filters)
    }
    pub fn sort(&self) -> Value {
        parse(&self.sort)
    }
}

fn parse(text: &str) -> Value {
    serde_json::from_str(text).unwrap_or(Value::Null)
}

const COLS: &str = "id, user_id, object_id, columns::text AS columns, filters::text AS filters, \
     sort::text AS sort, density, page_size, is_default, version, created_at, updated_at";

/// A complete view to store (create) or the full new state of an existing one (update).
pub struct ViewValues<'a> {
    pub columns: &'a Value,
    pub filters: &'a Value,
    pub sort: &'a Value,
    pub density: &'a str,
    pub page_size: i32,
    pub is_default: bool,
}

impl TenantTx {
    /// The user's views of the object, last changed first (id breaks ties).
    pub async fn list_views(
        &mut self,
        user_id: Uuid,
        object_id: Uuid,
    ) -> Result<Vec<ViewRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {COLS} FROM view_preferences WHERE user_id = $1 AND object_id = $2 \
             ORDER BY updated_at DESC, id DESC"
        ))
        .bind(user_id)
        .bind(object_id)
        .fetch_all(&mut **self)
        .await?)
    }

    /// One of the user's views of the object, locked for a following write.
    pub async fn find_view_for_update(
        &mut self,
        id: Uuid,
        user_id: Uuid,
        object_id: Uuid,
    ) -> Result<Option<ViewRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {COLS} FROM view_preferences \
             WHERE id = $1 AND user_id = $2 AND object_id = $3 FOR UPDATE"
        ))
        .bind(id)
        .bind(user_id)
        .bind(object_id)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Stores a new view. When it is the default, the user's previous default of the object
    /// stops being one first. A concurrent default for the same pair fails with a unique
    /// violation ([`StoreError::is_unique_violation`]).
    pub async fn insert_view(
        &mut self,
        user_id: Uuid,
        object_id: Uuid,
        values: &ViewValues<'_>,
    ) -> Result<ViewRow, StoreError> {
        let id = new_id();
        if values.is_default {
            self.demote_default_views(user_id, object_id, id).await?;
        }
        Ok(sqlx::query_as(&format!(
            "INSERT INTO view_preferences \
             (id, tenant_id, user_id, object_id, columns, filters, sort, density, page_size, is_default) \
             VALUES ($1, $2, $3, $4, $5::text::jsonb, $6::text::jsonb, $7::text::jsonb, $8, $9, $10) \
             RETURNING {COLS}"
        ))
        .bind(id)
        .bind(self.tenant_id)
        .bind(user_id)
        .bind(object_id)
        .bind(values.columns.to_string())
        .bind(values.filters.to_string())
        .bind(values.sort.to_string())
        .bind(values.density)
        .bind(values.page_size)
        .bind(values.is_default)
        .fetch_one(&mut **self)
        .await?)
    }

    /// Replaces the state of `current` (a row from [`TenantTx::find_view_for_update`], so the
    /// caller already checked ownership and version under the row lock) and bumps its version.
    pub async fn update_view(
        &mut self,
        current: &ViewRow,
        values: &ViewValues<'_>,
    ) -> Result<ViewRow, StoreError> {
        if values.is_default && !current.is_default {
            self.demote_default_views(current.user_id, current.object_id, current.id)
                .await?;
        }
        Ok(sqlx::query_as(&format!(
            "UPDATE view_preferences SET columns = $2::text::jsonb, filters = $3::text::jsonb, \
             sort = $4::text::jsonb, density = $5, page_size = $6, is_default = $7, \
             version = version + 1, updated_at = greatest(now(), updated_at) \
             WHERE id = $1 RETURNING {COLS}"
        ))
        .bind(current.id)
        .bind(values.columns.to_string())
        .bind(values.filters.to_string())
        .bind(values.sort.to_string())
        .bind(values.density)
        .bind(values.page_size)
        .bind(values.is_default)
        .fetch_one(&mut **self)
        .await?)
    }

    /// Deletes a view locked by [`TenantTx::find_view_for_update`].
    pub async fn delete_view(&mut self, id: Uuid) -> Result<(), StoreError> {
        sqlx::query("DELETE FROM view_preferences WHERE id = $1")
            .bind(id)
            .execute(&mut **self)
            .await?;
        Ok(())
    }

    /// The user's default view of the object other than `except` stops being the default; its
    /// version moves too, so a client holding its old ETag sees the change.
    async fn demote_default_views(
        &mut self,
        user_id: Uuid,
        object_id: Uuid,
        except: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE view_preferences SET is_default = false, version = version + 1, \
             updated_at = greatest(now(), updated_at) \
             WHERE user_id = $1 AND object_id = $2 AND is_default AND id <> $3",
        )
        .bind(user_id)
        .bind(object_id)
        .bind(except)
        .execute(&mut **self)
        .await?;
        Ok(())
    }
}
