//! Administrator actions on another person's access (user-admin S4, S5): deactivate, reactivate
//! and close sessions. Runs only on a [`TenantTx`] (RLS scopes every statement to the request's
//! tenant, so a user of another tenant is simply not found). Each write appends its
//! `setup_audit_trail` row (section `users`) in the same transaction.

use chrono::{DateTime, Utc};
use serde_json::json;
use sqlx::FromRow;
use uuid::Uuid;

use crate::setup_audit::SetupAuditEntry;
use crate::{StoreError, TenantTx, new_id};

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
    /// "change" it). Deactivating also closes every session of the user (`session_generation`
    /// plus all refresh tokens); reactivating leaves the password and the generation alone, so what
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

/// A pending email change to store (user-admin S2): `new_email` is already canonical and
/// deliverable, `token_hash` is the lowercase hex SHA-256 of the token that goes to it.
#[derive(Debug, Clone)]
pub struct NewEmailChange {
    pub user_id: Uuid,
    pub new_email: String,
    pub token_hash: String,
    pub expires_at: DateTime<Utc>,
}

/// What [`TenantTx::request_email_change`] did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EmailChangeRequest {
    /// No such user in this tenant.
    NotFound,
    /// The user is not active.
    Inactive,
    /// The new address is the one the user already has.
    Same,
    /// Another user of the tenant already has the new address.
    InUse,
    /// The pending change is stored (earlier pending ones are ended) and audited.
    Created {
        current_email: String,
        display_name: String,
    },
}

/// An email-change link as its holder may see it.
#[derive(Debug, Clone)]
pub struct EmailChangeView {
    pub expires_at: DateTime<Utc>,
    pub used: bool,
    pub expired: bool,
    pub user_is_active: bool,
    pub display_name: String,
    pub new_email: String,
}

#[derive(FromRow)]
struct EmailChangeRow {
    expires_at: DateTime<Utc>,
    used: bool,
    expired: bool,
    is_active: bool,
    display_name: String,
    new_email: String,
}

/// What [`TenantTx::confirm_email_change`] did. Only `Confirmed` is committed by the caller.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EmailChangeConfirm {
    /// The email was replaced, the link spent and every session of the user closed.
    Confirmed {
        user_id: Uuid,
        /// Who asked for the change: the person or an administrator.
        asked_by: Option<Uuid>,
        new_email: String,
    },
    /// Known, unused, past its time expiry.
    Expired,
    /// Unknown in this tenant, used, replaced, of another purpose or of an inactive user.
    Invalid,
    /// The address was taken by someone else after the link was issued: nothing changed.
    InUse,
}

impl TenantTx {
    /// Stores a pending email change for the user (row locked first) and ends the user's earlier
    /// pending ones, so only the newest link works. The check "is the address free" reads the
    /// tenant's users (RLS); it is repeated, atomically, when the link is confirmed. Audited as
    /// `user_email_change_request`; the audit row names the user and both addresses, never the
    /// token.
    pub async fn request_email_change(
        &mut self,
        actor: Uuid,
        change: &NewEmailChange,
    ) -> Result<EmailChangeRequest, StoreError> {
        let user: Option<(String, String, bool)> = sqlx::query_as(
            "SELECT email, display_name, is_active FROM users WHERE id = $1 FOR UPDATE",
        )
        .bind(change.user_id)
        .fetch_optional(&mut **self)
        .await?;
        let Some((current, display_name, active)) = user else {
            return Ok(EmailChangeRequest::NotFound);
        };
        if !active {
            return Ok(EmailChangeRequest::Inactive);
        }
        if current == change.new_email {
            return Ok(EmailChangeRequest::Same);
        }
        let taken: bool =
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM users WHERE email = $1)")
                .bind(&change.new_email)
                .fetch_one(&mut **self)
                .await?;
        if taken {
            return Ok(EmailChangeRequest::InUse);
        }
        self.retire_email_change_tokens(change.user_id).await?;
        sqlx::query(
            "INSERT INTO password_tokens \
               (id, tenant_id, user_id, purpose, token_hash, expires_at, created_by, new_email) \
             VALUES ($1, $2, $3, 'email_change', $4, $5, $6, $7)",
        )
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(change.user_id)
        .bind(&change.token_hash)
        .bind(change.expires_at)
        .bind(actor)
        .bind(&change.new_email)
        .execute(&mut **self)
        .await?;
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: "user_email_change_request",
            section: "users",
            target_type: "user",
            target_key: &change.user_id.to_string(),
            before: Some(&json!({ "email": current })),
            after: Some(&json!({ "pendingEmail": change.new_email })),
        })
        .await?;
        Ok(EmailChangeRequest::Created {
            current_email: current,
            display_name,
        })
    }

    /// Ends every unused email-change link of the user (they answer "invalid", like a used one).
    /// Also the way to leave no usable link behind when the mail could not be sent.
    pub async fn retire_email_change_tokens(&mut self, user_id: Uuid) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE password_tokens SET used_at = now() \
             WHERE user_id = $1 AND purpose = 'email_change' AND used_at IS NULL",
        )
        .bind(user_id)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// The change still waiting for the person's confirmation: `(new email, expiry)`.
    pub async fn pending_email_change(
        &mut self,
        user_id: Uuid,
    ) -> Result<Option<(String, DateTime<Utc>)>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT new_email, expires_at FROM password_tokens \
             WHERE user_id = $1 AND purpose = 'email_change' AND used_at IS NULL \
               AND expires_at > now() \
             ORDER BY created_at DESC, id DESC LIMIT 1",
        )
        .bind(user_id)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Locks the user's row, in its own statement, so that resending and cancelling a pending
    /// change queue behind each other and each reads what the other left.
    pub async fn lock_email_change(&mut self, user_id: Uuid) -> Result<(), StoreError> {
        sqlx::query("SELECT id FROM users WHERE id = $1 FOR UPDATE")
            .bind(user_id)
            .execute(&mut **self)
            .await?;
        Ok(())
    }

    /// Cancels one's own pending change: its link stops working. Audited only when there was one.
    pub async fn cancel_email_change(&mut self, user_id: Uuid) -> Result<(), StoreError> {
        self.lock_email_change(user_id).await?;
        let pending = self.pending_email_change(user_id).await?;
        self.retire_email_change_tokens(user_id).await?;
        if let Some((new_email, _)) = pending {
            self.insert_setup_audit(&SetupAuditEntry {
                actor: user_id,
                action: "user_email_change_cancel",
                section: "users",
                target_type: "user",
                target_key: &user_id.to_string(),
                before: Some(&json!({ "pendingEmail": new_email })),
                after: None,
            })
            .await?;
        }
        Ok(())
    }

    /// The email-change link with this hash, with its user; `None` when this tenant has none.
    pub async fn find_email_change_token(
        &mut self,
        token_hash: &str,
    ) -> Result<Option<EmailChangeView>, StoreError> {
        let row: Option<EmailChangeRow> = sqlx::query_as(
            "SELECT t.expires_at, t.used_at IS NOT NULL AS used, t.expires_at <= now() AS expired, \
                    u.is_active, u.display_name, t.new_email \
             FROM password_tokens t \
             JOIN users u ON u.id = t.user_id AND u.tenant_id = t.tenant_id \
             WHERE t.token_hash = $1 AND t.purpose = 'email_change'",
        )
        .bind(token_hash)
        .fetch_optional(&mut **self)
        .await?;
        Ok(row.map(|r| EmailChangeView {
            expires_at: r.expires_at,
            used: r.used,
            expired: r.expired,
            user_is_active: r.is_active,
            display_name: r.display_name,
            new_email: r.new_email,
        }))
    }

    /// Confirms an email change in one step. Spending the link locks the user row (`FOR UPDATE`,
    /// same as the password links), so of two concurrent confirmations exactly one wins; then the
    /// address is re-checked as free, `users.email` is replaced, every session of the person is
    /// closed (refresh tokens and access tokens), every other unused link of the user ends (a
    /// password link already mailed to the old address must not outlive it) and
    /// `user_email_change_confirm` is audited with the person as the actor. The caller commits
    /// only on `Confirmed`; any other outcome writes nothing that must be kept.
    pub async fn confirm_email_change(
        &mut self,
        token_hash: &str,
    ) -> Result<EmailChangeConfirm, StoreError> {
        let spent: Option<(Uuid, String, Option<Uuid>)> = sqlx::query_as(
            "UPDATE password_tokens t SET used_at = now() \
             WHERE t.token_hash = $1 AND t.purpose = 'email_change' \
               AND t.used_at IS NULL AND t.expires_at > now() \
               AND EXISTS (SELECT 1 FROM users u \
                           WHERE u.id = t.user_id AND u.tenant_id = t.tenant_id AND u.is_active \
                           FOR UPDATE) \
             RETURNING t.user_id, t.new_email, t.created_by",
        )
        .bind(token_hash)
        .fetch_optional(&mut **self)
        .await?;
        let Some((user_id, new_email, asked_by)) = spent else {
            let known: Option<(bool, bool)> = sqlx::query_as(
                "SELECT used_at IS NOT NULL, expires_at <= now() FROM password_tokens \
                 WHERE token_hash = $1 AND purpose = 'email_change'",
            )
            .bind(token_hash)
            .fetch_optional(&mut **self)
            .await?;
            return Ok(match known {
                Some((false, true)) => EmailChangeConfirm::Expired,
                _ => EmailChangeConfirm::Invalid,
            });
        };
        let old_email: String = sqlx::query_scalar("SELECT email FROM users WHERE id = $1")
            .bind(user_id)
            .fetch_one(&mut **self)
            .await?;
        let taken: bool =
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM users WHERE email = $1 AND id <> $2)")
                .bind(&new_email)
                .bind(user_id)
                .fetch_one(&mut **self)
                .await?;
        if taken {
            return Ok(EmailChangeConfirm::InUse);
        }
        let updated = sqlx::query("UPDATE users SET email = $2, updated_at = now() WHERE id = $1")
            .bind(user_id)
            .bind(&new_email)
            .execute(&mut **self)
            .await;
        match updated {
            Ok(_) => {}
            // Somebody took the address between the check and the write: the transaction is
            // aborted and the caller drops it, so nothing stays.
            Err(e) if is_unique(&e) => {
                return Ok(EmailChangeConfirm::InUse);
            }
            Err(e) => return Err(e.into()),
        }
        let revoked = self.close_all_sessions_of_user(user_id).await?;
        sqlx::query(
            "UPDATE password_tokens SET used_at = now() \
             WHERE user_id = $1 AND used_at IS NULL",
        )
        .bind(user_id)
        .execute(&mut **self)
        .await?;
        self.insert_setup_audit(&SetupAuditEntry {
            actor: user_id,
            action: "user_email_change_confirm",
            section: "users",
            target_type: "user",
            target_key: &user_id.to_string(),
            before: Some(&json!({ "email": old_email })),
            after: Some(&json!({ "email": new_email, "revokedSessions": revoked })),
        })
        .await?;
        Ok(EmailChangeConfirm::Confirmed {
            user_id,
            asked_by,
            new_email,
        })
    }
}

fn is_unique(e: &sqlx::Error) -> bool {
    e.as_database_error().and_then(|d| d.code()).as_deref() == Some("23505")
}
