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
    /// A person saved it; otherwise the screen of before wrote it by itself (migration 0098).
    pub is_saved_by_person: bool,
    pub version: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl ViewRow {
    /// The stored JSON columns `(columns, filters, sort)`; `None` when the database text does not
    /// parse (never expected from `jsonb::text`): callers treat it as a server fault, never as an
    /// empty preference.
    pub fn json(&self) -> Option<(Value, Value, Value)> {
        let parse = |text: &str| serde_json::from_str::<Value>(text).ok();
        Some((
            parse(&self.columns)?,
            parse(&self.filters)?,
            parse(&self.sort)?,
        ))
    }
}

const COLS: &str = "id, user_id, object_id, columns::text AS columns, filters::text AS filters, \
     sort::text AS sort, density, page_size, is_default, is_saved_by_person, version, created_at, \
     updated_at";

/// A complete view to store (create) or the full new state of an existing one (update).
pub struct ViewValues<'a> {
    pub columns: &'a Value,
    pub filters: &'a Value,
    pub sort: &'a Value,
    pub density: &'a str,
    pub page_size: i32,
    pub is_default: bool,
    pub is_saved_by_person: bool,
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

    /// One of the user's views of the object, locked for a following write. The pair is locked
    /// first ([`TenantTx::lock_views`]), because demoting the default touches a sibling row.
    pub async fn find_view_for_update(
        &mut self,
        id: Uuid,
        user_id: Uuid,
        object_id: Uuid,
    ) -> Result<Option<ViewRow>, StoreError> {
        self.lock_views(user_id, object_id).await?;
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
    /// stops being one first. Writers of the pair queue in [`TenantTx::lock_views`]; the partial
    /// unique index still refuses a second default ([`StoreError::is_unique_violation`]).
    pub async fn insert_view(
        &mut self,
        user_id: Uuid,
        object_id: Uuid,
        values: &ViewValues<'_>,
    ) -> Result<ViewRow, StoreError> {
        let id = new_id();
        self.lock_views(user_id, object_id).await?;
        if values.is_default {
            self.demote_default_views(user_id, object_id, id).await?;
        }
        Ok(sqlx::query_as(&format!(
            "INSERT INTO view_preferences \
             (id, tenant_id, user_id, object_id, columns, filters, sort, density, page_size, is_default, \
              is_saved_by_person) \
             VALUES ($1, $2, $3, $4, $5::text::jsonb, $6::text::jsonb, $7::text::jsonb, $8, $9, $10, $11) \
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
        .bind(values.is_saved_by_person)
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
        self.lock_views(current.user_id, current.object_id).await?;
        if values.is_default && !current.is_default {
            self.demote_default_views(current.user_id, current.object_id, current.id)
                .await?;
        }
        Ok(sqlx::query_as(&format!(
            "UPDATE view_preferences SET columns = $2::text::jsonb, filters = $3::text::jsonb, \
             sort = $4::text::jsonb, density = $5, page_size = $6, is_default = $7, \
             is_saved_by_person = $10, \
             version = version + 1, updated_at = greatest(now(), updated_at) \
             WHERE id = $1 AND user_id = $8 AND object_id = $9 RETURNING {COLS}"
        ))
        .bind(current.id)
        .bind(values.columns.to_string())
        .bind(values.filters.to_string())
        .bind(values.sort.to_string())
        .bind(values.density)
        .bind(values.page_size)
        .bind(values.is_default)
        .bind(current.user_id)
        .bind(current.object_id)
        .bind(values.is_saved_by_person)
        .fetch_one(&mut **self)
        .await?)
    }

    /// Deletes one of the user's views of the object; `false` when there is none (the statement
    /// itself is scoped, so a caller can never delete someone else's view).
    pub async fn delete_view(
        &mut self,
        id: Uuid,
        user_id: Uuid,
        object_id: Uuid,
    ) -> Result<bool, StoreError> {
        let done = sqlx::query(
            "DELETE FROM view_preferences WHERE id = $1 AND user_id = $2 AND object_id = $3",
        )
        .bind(id)
        .bind(user_id)
        .bind(object_id)
        .execute(&mut **self)
        .await?;
        Ok(done.rows_affected() == 1)
    }

    /// How many views the user has of the object (the API caps it).
    pub async fn count_views(&mut self, user_id: Uuid, object_id: Uuid) -> Result<i64, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT count(*) FROM view_preferences WHERE user_id = $1 AND object_id = $2",
        )
        .bind(user_id)
        .bind(object_id)
        .fetch_one(&mut **self)
        .await?)
    }

    /// Makes the writers of one (user, object) queue until commit, so a count taken after it holds.
    /// The advisory lock comes first and on its own statement: row locks alone cover only the
    /// views this statement saw, so two writers that saw different ones could wait for each other
    /// (a deadlock answered as a 500), and a pair without views had nothing to lock. The rows are
    /// locked too, in id order. Deleting the user or the object cascades here without this lock;
    /// no request does that today, and one that did would have to take it first.
    pub async fn lock_views(&mut self, user_id: Uuid, object_id: Uuid) -> Result<(), StoreError> {
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(format!("views:{}:{user_id}:{object_id}", self.tenant_id))
            .execute(&mut **self)
            .await?;
        sqlx::query(
            "SELECT id FROM view_preferences WHERE user_id = $1 AND object_id = $2 \
             ORDER BY id FOR UPDATE",
        )
        .bind(user_id)
        .bind(object_id)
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

impl ViewRow {
    /// The wire form; the API passes the JSON columns already narrowed to what the caller may read.
    pub fn dto(
        &self,
        object_api_name: &str,
        columns: Value,
        filters: Value,
        sort: Value,
    ) -> vantegrate_core_types::views::ViewDto {
        vantegrate_core_types::views::ViewDto {
            id: self.id.to_string(),
            user_id: self.user_id.to_string(),
            object_api_name: object_api_name.to_string(),
            columns,
            filters,
            sort,
            density: self.density.clone(),
            page_size: self.page_size,
            is_default: self.is_default,
            saved_by_person: self.is_saved_by_person,
            version: self.version,
            created_at: crate::custom_objects::iso(self.created_at),
            updated_at: crate::custom_objects::iso(self.updated_at),
            dropped_filters: None,
        }
    }
}
