//! Saved VantiOS artifacts (`ai_saved_artifacts`, migration 0074): visual statistics
//! reports today and extensible artifact kinds (`canvas`, etc.) later. Every query runs on a
//! [`TenantTx`] (PostgreSQL RLS) and scopes strictly to `owner_id`.

use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::QueryBuilder;
use uuid::Uuid;

use crate::{StoreError, TenantTx, new_id};

#[derive(Debug, Clone, PartialEq)]
pub struct AiSavedArtifact {
    pub id: Uuid,
    pub owner_id: Uuid,
    pub kind: String,
    pub app_slug: String,
    pub title: String,
    pub payload: Value,
    pub refresh_query: Option<Value>,
    pub source_thread_id: Option<Uuid>,
    pub source_message_id: Option<Uuid>,
    pub refreshed_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct NewAiSavedArtifact {
    pub owner_id: Uuid,
    pub kind: String,
    pub app_slug: String,
    pub title: String,
    pub payload: Value,
    pub refresh_query: Option<Value>,
    pub source_thread_id: Option<Uuid>,
    pub source_message_id: Option<Uuid>,
    pub refreshed_at: Option<DateTime<Utc>>,
}

type SavedRow = (
    Uuid,
    Uuid,
    String,
    String,
    String,
    String,
    Option<String>,
    Option<Uuid>,
    Option<Uuid>,
    Option<DateTime<Utc>>,
    DateTime<Utc>,
    DateTime<Utc>,
);

const COLS: &str = "id, owner_id, kind, app_slug, title, payload::text, refresh_query::text, \
                    source_thread_id, source_message_id, refreshed_at, created_at, updated_at";

fn from_row(row: SavedRow) -> AiSavedArtifact {
    let (
        id,
        owner_id,
        kind,
        app_slug,
        title,
        payload,
        refresh_query,
        source_thread_id,
        source_message_id,
        refreshed_at,
        created_at,
        updated_at,
    ) = row;
    AiSavedArtifact {
        id,
        owner_id,
        kind,
        app_slug,
        title,
        payload: serde_json::from_str(&payload).unwrap_or(Value::Null),
        refresh_query: refresh_query.and_then(|raw| serde_json::from_str(&raw).ok()),
        source_thread_id,
        source_message_id,
        refreshed_at,
        created_at,
        updated_at,
    }
}

impl TenantTx {
    /// Lists saved artifacts owned by `owner_id`, optionally filtered by `kind` and `app_slug`,
    /// most recently updated first.
    pub async fn list_ai_saved_artifacts(
        &mut self,
        owner_id: Uuid,
        kind: Option<&str>,
        app_slug: Option<&str>,
        limit: i64,
    ) -> Result<Vec<AiSavedArtifact>, StoreError> {
        let mut q = QueryBuilder::new(format!(
            "SELECT {COLS} FROM ai_saved_artifacts WHERE owner_id = "
        ));
        q.push_bind(owner_id);
        if let Some(k) = kind {
            q.push(" AND kind = ").push_bind(k);
        }
        if let Some(app) = app_slug {
            q.push(" AND app_slug = ").push_bind(app);
        }
        q.push(" ORDER BY updated_at DESC, id DESC LIMIT ")
            .push_bind(limit);
        let rows: Vec<SavedRow> = q.build_query_as().fetch_all(&mut **self).await?;
        Ok(rows.into_iter().map(from_row).collect())
    }

    pub async fn find_ai_saved_artifact(
        &mut self,
        id: Uuid,
        owner_id: Uuid,
    ) -> Result<Option<AiSavedArtifact>, StoreError> {
        let row: Option<SavedRow> = sqlx::query_as(&format!(
            "SELECT {COLS} FROM ai_saved_artifacts WHERE id = $1 AND owner_id = $2"
        ))
        .bind(id)
        .bind(owner_id)
        .fetch_optional(&mut **self)
        .await?;
        Ok(row.map(from_row))
    }

    pub async fn insert_ai_saved_artifact(
        &mut self,
        artifact: &NewAiSavedArtifact,
    ) -> Result<AiSavedArtifact, StoreError> {
        let id = new_id();
        let refresh_json = artifact.refresh_query.as_ref().map(Value::to_string);
        let row: SavedRow = sqlx::query_as(&format!(
            "INSERT INTO ai_saved_artifacts \
                (id, tenant_id, owner_id, kind, app_slug, title, payload, refresh_query, \
                 source_thread_id, source_message_id, refreshed_at) \
             VALUES ($1, $2, $3, $4, $5, $6, $7::text::jsonb, $8::text::jsonb, $9, $10, $11) \
             RETURNING {COLS}"
        ))
        .bind(id)
        .bind(self.tenant_id)
        .bind(artifact.owner_id)
        .bind(&artifact.kind)
        .bind(&artifact.app_slug)
        .bind(&artifact.title)
        .bind(artifact.payload.to_string())
        .bind(refresh_json)
        .bind(artifact.source_thread_id)
        .bind(artifact.source_message_id)
        .bind(artifact.refreshed_at)
        .fetch_one(&mut **self)
        .await?;
        Ok(from_row(row))
    }

    pub async fn update_ai_saved_artifact_payload(
        &mut self,
        id: Uuid,
        owner_id: Uuid,
        title: &str,
        payload: &Value,
        refresh_query: Option<&Value>,
        refreshed_at: DateTime<Utc>,
    ) -> Result<Option<AiSavedArtifact>, StoreError> {
        let refresh_json = refresh_query.map(Value::to_string);
        let row: Option<SavedRow> = sqlx::query_as(&format!(
            "UPDATE ai_saved_artifacts \
             SET title = $3, payload = $4::text::jsonb, refresh_query = $5::text::jsonb, \
                 refreshed_at = $6, updated_at = clock_timestamp() \
             WHERE id = $1 AND owner_id = $2 \
             RETURNING {COLS}"
        ))
        .bind(id)
        .bind(owner_id)
        .bind(title)
        .bind(payload.to_string())
        .bind(refresh_json)
        .bind(refreshed_at)
        .fetch_optional(&mut **self)
        .await?;
        Ok(row.map(from_row))
    }

    pub async fn delete_ai_saved_artifact(
        &mut self,
        id: Uuid,
        owner_id: Uuid,
    ) -> Result<bool, StoreError> {
        Ok(
            sqlx::query("DELETE FROM ai_saved_artifacts WHERE id = $1 AND owner_id = $2")
                .bind(id)
                .bind(owner_id)
                .execute(&mut **self)
                .await?
                .rows_affected()
                > 0,
        )
    }
}
