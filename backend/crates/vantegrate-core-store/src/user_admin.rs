//! Administrator actions on another person's access (user-admin S4, S5): deactivate, reactivate
//! and close sessions. Runs only on a [`TenantTx`] (RLS scopes every statement to the request's
//! tenant, so a user of another tenant is simply not found). Each write appends its
//! `setup_audit_trail` row (section `users`) in the same transaction.

use serde_json::json;
use uuid::Uuid;

use crate::setup_audit::SetupAuditEntry;
use crate::{StoreError, TenantTx};

/// What [`TenantTx::set_user_active`] did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActiveChange {
    /// No such user in this tenant; nothing was written.
    NotFound,
    /// The user already was in the requested state; nothing was written, no audit row.
    Unchanged,
    /// The state was flipped (and, when deactivating, every session closed).
    Changed,
}

impl TenantTx {
    /// Sets `is_active` of `user_id` (row locked first, so two administrators cannot both
    /// "change" it). Deactivating also closes every session of the user (`sessions_valid_after`
    /// plus all refresh tokens); reactivating leaves the password and the marker alone, so what
    /// was revoked stays revoked and only a new login works. Audited as `user_deactivate` /
    /// `user_reactivate` with the before/after state.
    pub async fn set_user_active(
        &mut self,
        actor: Uuid,
        user_id: Uuid,
        active: bool,
    ) -> Result<ActiveChange, StoreError> {
        let current: Option<bool> =
            sqlx::query_scalar("SELECT is_active FROM users WHERE id = $1 FOR UPDATE")
                .bind(user_id)
                .fetch_optional(&mut **self)
                .await?;
        let Some(current) = current else {
            return Ok(ActiveChange::NotFound);
        };
        if current == active {
            return Ok(ActiveChange::Unchanged);
        }
        sqlx::query("UPDATE users SET is_active = $2, updated_at = now() WHERE id = $1")
            .bind(user_id)
            .bind(active)
            .execute(&mut **self)
            .await?;
        let before = json!({ "isActive": current });
        let after = if active {
            json!({ "isActive": true })
        } else {
            let revoked = self.close_all_sessions_of_user(user_id).await?;
            json!({ "isActive": false, "revokedSessions": revoked })
        };
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: if active {
                "user_reactivate"
            } else {
                "user_deactivate"
            },
            section: "users",
            target_type: "user",
            target_key: &user_id.to_string(),
            before: Some(&before),
            after: Some(&after),
        })
        .await?;
        Ok(ActiveChange::Changed)
    }

    /// Closes every session of `user_id` (access tokens at once, refresh tokens revoked) and
    /// audits `user_sessions_revoke` with how many refresh tokens were revoked. `None` when the
    /// user does not exist in this tenant (nothing written). Does not touch `is_active`.
    pub async fn revoke_user_sessions(
        &mut self,
        actor: Uuid,
        user_id: Uuid,
    ) -> Result<Option<u64>, StoreError> {
        let exists: Option<Uuid> =
            sqlx::query_scalar("SELECT id FROM users WHERE id = $1 FOR UPDATE")
                .bind(user_id)
                .fetch_optional(&mut **self)
                .await?;
        if exists.is_none() {
            return Ok(None);
        }
        let revoked = self.close_all_sessions_of_user(user_id).await?;
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: "user_sessions_revoke",
            section: "users",
            target_type: "user",
            target_key: &user_id.to_string(),
            before: None,
            after: Some(&json!({ "revokedSessions": revoked })),
        })
        .await?;
        Ok(Some(revoked))
    }
}
