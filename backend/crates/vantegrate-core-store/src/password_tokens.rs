//! Single-use password links (migration 0054, user-onboarding S4). Only the SHA-256 hex of the
//! token is stored; every query runs on a [`TenantTx`], so RLS scopes it to the request's tenant
//! and a token of another tenant looks exactly like an unknown one. These queries only see the
//! `invite` and `reset` purposes: an `email_change` link (migration 0057, see `user_admin`) can
//! never be redeemed as a password link.

use chrono::{DateTime, Utc};
use sqlx::FromRow;
use uuid::Uuid;

use crate::{StoreError, TenantTx, new_id};

/// What a link is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokenPurpose {
    Invite,
    Reset,
}

impl TokenPurpose {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Invite => "invite",
            Self::Reset => "reset",
        }
    }

    fn parse(raw: &str) -> Option<Self> {
        match raw {
            "invite" => Some(Self::Invite),
            "reset" => Some(Self::Reset),
            _ => None,
        }
    }
}

/// A link to persist: `token_hash` is the lowercase hex SHA-256 of the token.
#[derive(Debug, Clone)]
pub struct NewPasswordToken {
    pub user_id: Uuid,
    pub purpose: TokenPurpose,
    pub token_hash: String,
    pub expires_at: DateTime<Utc>,
    pub created_by: Option<Uuid>,
}

/// What [`TenantTx::consume_password_token`] did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConsumeOutcome {
    /// The token was live: it is now used.
    Consumed {
        user_id: Uuid,
        purpose: TokenPurpose,
    },
    /// Known in this tenant, unused, and past its time expiry. Only a plain expiry.
    Expired,
    /// Unknown in this tenant (including a token of another tenant), already used, replaced by a
    /// newer link, or of a user who is no longer active.
    Invalid,
}

/// A link as its holder may see it.
#[derive(Debug, Clone)]
pub struct PasswordTokenView {
    pub purpose: TokenPurpose,
    pub expires_at: DateTime<Utc>,
    pub used: bool,
    pub expired: bool,
    pub user_id: Uuid,
    pub email: String,
    pub display_name: String,
    pub user_is_active: bool,
}

#[derive(FromRow)]
struct ViewRow {
    purpose: String,
    expires_at: DateTime<Utc>,
    used: bool,
    expired: bool,
    user_id: Uuid,
    email: String,
    display_name: String,
    is_active: bool,
}

impl TenantTx {
    /// Stores the link and retires every earlier unused link of the same purpose for the user
    /// (marked ended through `used_at`, so they answer "invalid", not "expired"), so only the
    /// newest one works.
    pub async fn insert_password_token(
        &mut self,
        token: &NewPasswordToken,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE password_tokens SET used_at = now() \
             WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > now()",
        )
        .bind(token.user_id)
        .bind(token.purpose.as_str())
        .execute(&mut **self)
        .await?;
        sqlx::query(
            "INSERT INTO password_tokens \
               (id, tenant_id, user_id, purpose, token_hash, expires_at, created_by) \
             VALUES ($1, $2, $3, $4, $5, $6, $7)",
        )
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(token.user_id)
        .bind(token.purpose.as_str())
        .bind(&token.token_hash)
        .bind(token.expires_at)
        .bind(token.created_by)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Whether the user still has to redeem an invitation that is no longer usable: they must
    /// change their password (never redeemed), an invitation link was issued for them at some
    /// point, and no invitation link is live now (expired, replaced by nothing, or retired because
    /// the mail never went out). A user with no link at all (created with a password) is not.
    pub async fn has_lapsed_invitation(&mut self, user_id: Uuid) -> Result<bool, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT u.must_change_password AND u.is_active \
                AND EXISTS (SELECT 1 FROM password_tokens t \
                            WHERE t.user_id = u.id AND t.purpose = 'invite') \
                AND NOT EXISTS (SELECT 1 FROM password_tokens t \
                                WHERE t.user_id = u.id AND t.purpose = 'invite' \
                                  AND t.used_at IS NULL AND t.expires_at > now()) \
             FROM users u WHERE u.id = $1",
        )
        .bind(user_id)
        .fetch_optional(&mut **self)
        .await?
        .unwrap_or(false))
    }

    /// The link with this hash, with its user; `None` when this tenant has no such link.
    pub async fn find_password_token(
        &mut self,
        token_hash: &str,
    ) -> Result<Option<PasswordTokenView>, StoreError> {
        let row: Option<ViewRow> = sqlx::query_as(
            "SELECT t.purpose, t.expires_at, t.used_at IS NOT NULL AS used, \
                    t.expires_at <= now() AS expired, u.id AS user_id, u.email, \
                    u.display_name, u.is_active \
             FROM password_tokens t \
             JOIN users u ON u.id = t.user_id AND u.tenant_id = t.tenant_id \
             WHERE t.token_hash = $1 AND t.purpose IN ('invite', 'reset')",
        )
        .bind(token_hash)
        .fetch_optional(&mut **self)
        .await?;
        Ok(row.and_then(|r| {
            Some(PasswordTokenView {
                purpose: TokenPurpose::parse(&r.purpose)?,
                expires_at: r.expires_at,
                used: r.used,
                expired: r.expired,
                user_id: r.user_id,
                email: r.email,
                display_name: r.display_name,
                user_is_active: r.is_active,
            })
        }))
    }

    /// Marks the link used if it is unused, unexpired and its user is still active, atomically: of
    /// two concurrent uses exactly one gets [`ConsumeOutcome::Consumed`], and a user deactivated
    /// after the link was issued consumes nothing (the user row is locked `FOR UPDATE` in the same
    /// statement). `FOR UPDATE`, not `FOR SHARE`: two concurrent uses each took a share lock on the
    /// user, then the winner's password UPDATE waited on the loser's share lock while the loser
    /// waited on the winner's token row, a deadlock that surfaced as a 500. With an exclusive lock
    /// the loser waits before touching anything and then finds the token used (410). The caller commits only together with the password change.
    pub async fn consume_password_token(
        &mut self,
        token_hash: &str,
    ) -> Result<ConsumeOutcome, StoreError> {
        let consumed: Option<(Uuid, String)> = sqlx::query_as(
            "UPDATE password_tokens t SET used_at = now() \
             WHERE t.token_hash = $1 AND t.purpose IN ('invite', 'reset') \
               AND t.used_at IS NULL AND t.expires_at > now() \
               AND EXISTS (SELECT 1 FROM users u \
                           WHERE u.id = t.user_id AND u.tenant_id = t.tenant_id AND u.is_active \
                           FOR UPDATE) \
             RETURNING t.user_id, t.purpose",
        )
        .bind(token_hash)
        .fetch_optional(&mut **self)
        .await?;
        if let Some((user_id, purpose)) = consumed {
            let purpose = TokenPurpose::parse(&purpose).ok_or_else(|| {
                StoreError::Db(sqlx::Error::Protocol(
                    "unknown password token purpose".into(),
                ))
            })?;
            return Ok(ConsumeOutcome::Consumed { user_id, purpose });
        }
        let known: Option<(bool, bool)> = sqlx::query_as(
            "SELECT used_at IS NOT NULL, expires_at <= now() FROM password_tokens \
             WHERE token_hash = $1 AND purpose IN ('invite', 'reset')",
        )
        .bind(token_hash)
        .fetch_optional(&mut **self)
        .await?;
        Ok(match known {
            Some((false, true)) => ConsumeOutcome::Expired,
            _ => ConsumeOutcome::Invalid,
        })
    }

    /// Retires every unused link of the user (after a password was set: nothing issued before it
    /// stays usable; they answer "invalid", like a used link).
    pub async fn expire_password_tokens_of_user(
        &mut self,
        user_id: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE password_tokens SET used_at = now() \
             WHERE user_id = $1 AND purpose IN ('invite', 'reset') \
               AND used_at IS NULL AND expires_at > now()",
        )
        .bind(user_id)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// The user was invited (an invitation link exists for them), so a resend is an invitation.
    pub async fn has_invitation(&mut self, user_id: Uuid) -> Result<bool, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM password_tokens WHERE user_id = $1 AND purpose = 'invite')",
        )
        .bind(user_id)
        .fetch_one(&mut **self)
        .await?)
    }
}
