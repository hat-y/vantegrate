//! The photo of a person (table `user_photos`, migration 0085), one row per person, stored like
//! the company logo. Every change writes a `users` row in the Setup audit trail (metadata only,
//! never the bytes), with the person who did it.

use std::collections::HashMap;

use serde_json::{Value, json};
use sqlx::Row;
use uuid::Uuid;

use crate::setup_audit::SetupAuditEntry;
use crate::{StoreError, TenantTx};

#[derive(Debug, Clone)]
pub struct NewUserPhoto {
    pub content_type: String,
    pub bytes: Vec<u8>,
    pub sha256: String,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone)]
pub struct UserPhotoRow {
    pub content_type: String,
    pub bytes: Vec<u8>,
    pub sha256: String,
}

impl TenantTx {
    pub async fn user_photo(&mut self, user_id: Uuid) -> Result<Option<UserPhotoRow>, StoreError> {
        let row =
            sqlx::query("SELECT content_type, bytes, sha256 FROM user_photos WHERE user_id = $1")
                .bind(user_id)
                .fetch_optional(&mut **self)
                .await?;
        row.map(|r| {
            Ok(UserPhotoRow {
                content_type: r.try_get("content_type")?,
                bytes: r.try_get("bytes")?,
                sha256: r.try_get("sha256")?,
            })
        })
        .transpose()
    }

    /// The version (SHA-256) of one person's photo.
    pub async fn user_photo_version(
        &mut self,
        user_id: Uuid,
    ) -> Result<Option<String>, StoreError> {
        Ok(
            sqlx::query_scalar("SELECT sha256 FROM user_photos WHERE user_id = $1")
                .bind(user_id)
                .fetch_optional(&mut **self)
                .await?,
        )
    }

    /// The photo version of each of these people who has one, in one query (lists).
    pub async fn user_photo_versions(
        &mut self,
        user_ids: &[Uuid],
    ) -> Result<HashMap<Uuid, String>, StoreError> {
        let rows: Vec<(Uuid, String)> =
            sqlx::query_as("SELECT user_id, sha256 FROM user_photos WHERE user_id = ANY($1)")
                .bind(user_ids)
                .fetch_all(&mut **self)
                .await?;
        Ok(rows.into_iter().collect())
    }

    /// Locks the person's row, so two writers of one photo queue (lesson 14); `false` when the
    /// tenant has no such person.
    async fn lock_photo_owner(&mut self, user_id: Uuid) -> Result<bool, StoreError> {
        let found: Option<Uuid> =
            sqlx::query_scalar("SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE")
                .bind(user_id)
                .fetch_optional(&mut **self)
                .await?;
        Ok(found.is_some())
    }

    async fn photo_metadata(&mut self, user_id: Uuid) -> Result<Option<Value>, StoreError> {
        let row = sqlx::query(
            "SELECT content_type, sha256, width, height, octet_length(bytes)::bigint AS size_bytes \
             FROM user_photos WHERE user_id = $1",
        )
        .bind(user_id)
        .fetch_optional(&mut **self)
        .await?;
        row.map(|r| {
            Ok(json!({
                "contentType": r.try_get::<String, _>("content_type")?,
                "sha256": r.try_get::<String, _>("sha256")?,
                "width": r.try_get::<i32, _>("width")?,
                "height": r.try_get::<i32, _>("height")?,
                "sizeBytes": r.try_get::<i64, _>("size_bytes")?,
            }))
        })
        .transpose()
    }

    /// Stores or replaces the photo; `false` when the tenant has no such person.
    pub async fn set_user_photo(
        &mut self,
        actor: Uuid,
        user_id: Uuid,
        photo: &NewUserPhoto,
    ) -> Result<bool, StoreError> {
        if !self.lock_photo_owner(user_id).await? {
            return Ok(false);
        }
        let before = self.photo_metadata(user_id).await?;
        sqlx::query(
            "INSERT INTO user_photos (user_id, tenant_id, content_type, bytes, sha256, width, height) \
             VALUES ($1, $2, $3, $4, $5, $6, $7) \
             ON CONFLICT (user_id) DO UPDATE SET content_type = EXCLUDED.content_type, \
               bytes = EXCLUDED.bytes, sha256 = EXCLUDED.sha256, width = EXCLUDED.width, \
               height = EXCLUDED.height, updated_at = now()",
        )
        .bind(user_id)
        .bind(self.tenant_id)
        .bind(&photo.content_type)
        .bind(&photo.bytes)
        .bind(&photo.sha256)
        .bind(photo.width)
        .bind(photo.height)
        .execute(&mut **self)
        .await?;
        let after = self.photo_metadata(user_id).await?;
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: "photo_change",
            section: "users",
            target_type: "user",
            target_key: &user_id.to_string(),
            before: before.as_ref(),
            after: after.as_ref(),
        })
        .await?;
        Ok(true)
    }

    /// Removes the photo (nothing is audited when there was none); `false` when the tenant has no
    /// such person.
    pub async fn delete_user_photo(
        &mut self,
        actor: Uuid,
        user_id: Uuid,
    ) -> Result<bool, StoreError> {
        if !self.lock_photo_owner(user_id).await? {
            return Ok(false);
        }
        let Some(before) = self.photo_metadata(user_id).await? else {
            return Ok(true);
        };
        sqlx::query("DELETE FROM user_photos WHERE user_id = $1")
            .bind(user_id)
            .execute(&mut **self)
            .await?;
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: "photo_delete",
            section: "users",
            target_type: "user",
            target_key: &user_id.to_string(),
            before: Some(&before),
            after: None,
        })
        .await?;
        Ok(true)
    }
}
