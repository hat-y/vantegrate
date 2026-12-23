//! Where an account is open (setup-vantegrate-look T13): the `user_sessions` row of each
//! refresh-token family, the last sign-in date and the 90-day purge. Whether a session is open is
//! decided by its refresh tokens; the row adds the device, the address and `ended_at`, which is
//! what refuses an access token at once.

use chrono::{DateTime, Duration, Utc};
use sqlx::FromRow;
use uuid::Uuid;

use crate::{Store, StoreError, TenantContext, TenantTx};

/// Sessions unused for longer than this are deleted.
pub const SESSION_RETENTION_DAYS: i64 = 90;
const PURGE_BATCH: i64 = 1000;
const PURGE_MAX_BATCHES: usize = 10;

/// What a sign-in or a renewal knows about the session.
#[derive(Debug, Clone)]
pub struct SessionSeen {
    pub family_id: Uuid,
    pub user_id: Uuid,
    pub device: Option<&'static str>,
    pub address: String,
}

/// A session that can still be used.
#[derive(Debug, Clone, FromRow)]
pub struct OpenSession {
    pub id: Uuid,
    pub device: Option<String>,
    pub address: Option<String>,
    pub started_at: DateTime<Utc>,
    pub last_seen_at: DateTime<Utc>,
}

impl TenantTx {
    /// Creates or refreshes the row of a family; an unknown device keeps the known one. `false`
    /// when the session was ended meanwhile: the caller must not hand out tokens for it.
    pub async fn record_session(&mut self, seen: &SessionSeen) -> Result<bool, StoreError> {
        Ok(sqlx::query_scalar(
            "INSERT INTO user_sessions \
               (family_id, tenant_id, user_id, device, address, started_at) \
             VALUES ($1, $2, $3, $4, $5, COALESCE( \
               (SELECT min(created_at) FROM refresh_tokens WHERE family_id = $1), now())) \
             ON CONFLICT (family_id) DO UPDATE SET \
               device = COALESCE(EXCLUDED.device, user_sessions.device), \
               address = EXCLUDED.address, last_seen_at = now() \
             RETURNING ended_at IS NULL",
        )
        .bind(seen.family_id)
        .bind(self.tenant_id)
        .bind(seen.user_id)
        .bind(seen.device)
        .bind(&seen.address)
        .fetch_one(&mut **self)
        .await?)
    }

    /// Queues the operations that end some of a person's sessions while keeping one, so two of
    /// them cannot end each other's. Its own statement, before anything is read; the caller then
    /// checks that its own session still is open.
    pub async fn lock_user_sessions(&mut self, user_id: Uuid) -> Result<(), StoreError> {
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(format!("user-sessions:{}:{user_id}", self.tenant_id))
            .execute(&mut **self)
            .await?;
        Ok(())
    }

    /// The previous API records no sign-in: before renewing one of its sessions (no row yet), a
    /// person without a date gets the start of that family. Run before the rotation locks the
    /// token, so the user row comes first here as it does when a password changes.
    pub async fn fill_missing_sign_in(&mut self, token_hash: &str) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE users u SET last_login_at = \
               (SELECT min(f.created_at) FROM refresh_tokens f WHERE f.family_id = t.family_id) \
             FROM refresh_tokens t \
             WHERE t.token_hash = $1 AND u.id = t.user_id AND u.last_login_at IS NULL \
               AND NOT EXISTS (SELECT 1 FROM user_sessions s WHERE s.family_id = t.family_id)",
        )
        .bind(token_hash)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    pub async fn record_sign_in(&mut self, user_id: Uuid) -> Result<(), StoreError> {
        sqlx::query("UPDATE users SET last_login_at = now() WHERE id = $1")
            .bind(user_id)
            .execute(&mut **self)
            .await?;
        Ok(())
    }

    /// The sessions of `user_id` that are not ended and still hold a usable refresh token, the
    /// last used first. Those opened before `user_sessions` existed have no device nor address.
    pub async fn open_sessions(&mut self, user_id: Uuid) -> Result<Vec<OpenSession>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT t.family_id AS id, s.device, s.address, \
                    COALESCE(s.started_at, (SELECT min(f.created_at) FROM refresh_tokens f \
                                            WHERE f.family_id = t.family_id)) AS started_at, \
                    COALESCE(s.last_seen_at, t.created_at) AS last_seen_at \
             FROM refresh_tokens t \
             JOIN users u ON u.id = t.user_id \
             LEFT JOIN user_sessions s ON s.family_id = t.family_id AND s.tenant_id = t.tenant_id \
             WHERE t.user_id = $1 AND t.revoked_at IS NULL AND t.replaced_by IS NULL \
               AND t.expires_at > now() AND t.session_generation >= u.session_generation \
               AND s.ended_at IS NULL \
             ORDER BY last_seen_at DESC, id DESC",
        )
        .bind(user_id)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Ends one session of `user_id`: its refresh tokens and, at once, its access tokens.
    pub async fn close_session(&mut self, user_id: Uuid, family: Uuid) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE refresh_tokens SET revoked_at = now() \
             WHERE user_id = $1 AND family_id = $2 AND revoked_at IS NULL",
        )
        .bind(user_id)
        .bind(family)
        .execute(&mut **self)
        .await?;
        sqlx::query(
            "UPDATE user_sessions SET ended_at = now() \
             WHERE user_id = $1 AND family_id = $2 AND ended_at IS NULL",
        )
        .bind(user_id)
        .bind(family)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Ends every session of `user_id` except `keep`.
    pub async fn close_other_sessions(
        &mut self,
        user_id: Uuid,
        keep: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE refresh_tokens SET revoked_at = now() \
             WHERE user_id = $1 AND family_id <> $2 AND revoked_at IS NULL",
        )
        .bind(user_id)
        .bind(keep)
        .execute(&mut **self)
        .await?;
        self.end_sessions_of_user(user_id, &[keep]).await
    }

    /// Marks the sessions of `user_id` ended, except `spared`. Their refresh tokens are revoked by
    /// the caller.
    pub(crate) async fn end_sessions_of_user(
        &mut self,
        user_id: Uuid,
        spared: &[Uuid],
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE user_sessions SET ended_at = now() \
             WHERE user_id = $1 AND ended_at IS NULL AND family_id <> ALL($2)",
        )
        .bind(user_id)
        .bind(spared)
        .execute(&mut **self)
        .await?;
        Ok(())
    }
}

impl Store {
    /// Deletes the sessions of one tenant unused for [`SESSION_RETENTION_DAYS`], in bounded
    /// batches of one transaction each (the next daily run continues). Returns how many.
    pub async fn purge_user_sessions(
        &self,
        tenant: &TenantContext,
        now: DateTime<Utc>,
    ) -> Result<u64, StoreError> {
        let cutoff = now - Duration::days(SESSION_RETENTION_DAYS);
        let mut total = 0;
        for _ in 0..PURGE_MAX_BATCHES {
            let mut tx = self.begin_tenant(tenant).await?;
            let deleted = sqlx::query(
                "DELETE FROM user_sessions WHERE family_id IN \
                   (SELECT family_id FROM user_sessions WHERE last_seen_at < $1 LIMIT $2)",
            )
            .bind(cutoff)
            .bind(PURGE_BATCH)
            .execute(&mut *tx)
            .await?
            .rows_affected();
            tx.commit().await?;
            total += deleted;
            if i64::try_from(deleted).unwrap_or(i64::MAX) < PURGE_BATCH {
                break;
            }
        }
        Ok(total)
    }
}
