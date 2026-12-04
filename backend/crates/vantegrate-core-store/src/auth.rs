//! Authentication queries (users and refresh tokens). All of them run on a [`TenantTx`], so RLS
//! scopes every row to the request's tenant; there is deliberately no way to query without one.

use chrono::{DateTime, Utc};
use sqlx::FromRow;
use uuid::Uuid;

use crate::{StoreError, TenantTx, new_id};

/// The columns of `users` that authentication needs.
#[derive(Debug, Clone, FromRow)]
pub struct AuthUser {
    pub id: Uuid,
    pub email: String,
    pub password_hash: String,
    pub display_name: String,
    pub is_active: bool,
}

/// A refresh token to persist: only the hash of the opaque token is stored.
#[derive(Debug, Clone)]
pub struct NewRefreshToken {
    pub user_id: Uuid,
    pub family_id: Uuid,
    pub token_hash: String,
    pub expires_at: DateTime<Utc>,
}

impl TenantTx {
    /// Case-insensitive lookup within this tenant (ADR-0001 D6).
    pub async fn find_user_by_email(
        &mut self,
        email: &str,
    ) -> Result<Option<AuthUser>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT id, email, password_hash, display_name, is_active \
             FROM users WHERE lower(email) = lower($1)",
        )
        .bind(email)
        .fetch_optional(&mut **self)
        .await?)
    }

    pub async fn find_user_by_id(&mut self, id: Uuid) -> Result<Option<AuthUser>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT id, email, password_hash, display_name, is_active FROM users WHERE id = $1",
        )
        .bind(id)
        .fetch_optional(&mut **self)
        .await?)
    }

    pub async fn insert_refresh_token(
        &mut self,
        token: &NewRefreshToken,
    ) -> Result<Uuid, StoreError> {
        let id = new_id();
        let tenant_id = self.tenant_id;
        sqlx::query(
            "INSERT INTO refresh_tokens (id, tenant_id, user_id, family_id, token_hash, expires_at) \
             VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(id)
        .bind(tenant_id)
        .bind(token.user_id)
        .bind(token.family_id)
        .bind(&token.token_hash)
        .bind(token.expires_at)
        .execute(&mut **self)
        .await?;
        Ok(id)
    }

    /// Revokes every live token of the family the presented token belongs to (TS `logout`
    /// semantics). Returns the number of rows revoked; `0` for an unknown hash (or one that
    /// belongs to another tenant, which RLS hides) and for an already revoked family.
    pub async fn revoke_family_of_token(&mut self, token_hash: &str) -> Result<u64, StoreError> {
        Ok(sqlx::query(
            "UPDATE refresh_tokens SET revoked_at = now() \
             WHERE revoked_at IS NULL AND family_id IN \
               (SELECT family_id FROM refresh_tokens WHERE token_hash = $1)",
        )
        .bind(token_hash)
        .execute(&mut **self)
        .await?
        .rows_affected())
    }
}
