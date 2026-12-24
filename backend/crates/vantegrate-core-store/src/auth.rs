//! Authentication queries (users and refresh tokens). All of them run on a [`TenantTx`], so RLS
//! scopes every row to the request's tenant; there is deliberately no way to query without one.

use chrono::{DateTime, Utc};
use sqlx::FromRow;
use uuid::Uuid;
use vantegrate_core_types::canonical_email;

use crate::{StoreError, TenantTx, new_id};

/// The columns of `users` that authentication needs.
#[derive(Debug, Clone, FromRow)]
pub struct AuthUser {
    pub id: Uuid,
    pub email: String,
    pub password_hash: String,
    pub display_name: String,
    pub is_active: bool,
    /// A temporary (provisioned) password is still in place: only the change-password route and
    /// the session routes work until it is replaced (S29).
    pub must_change_password: bool,
    /// Counts the "close the sessions" events of the user (migration 0058): a token issued at a
    /// lower generation is refused. Read with the user, so the per-request check costs no extra
    /// query; no clock takes part.
    pub session_generation: i64,
}

/// The user of a request together with whether the session of its token was ended.
#[derive(Debug, Clone, FromRow)]
pub struct SessionUser {
    #[sqlx(flatten)]
    pub user: AuthUser,
    pub session_ended: bool,
}

/// A refresh token to persist: only the hash of the opaque token is stored.
#[derive(Debug, Clone)]
pub struct NewRefreshToken {
    pub user_id: Uuid,
    pub family_id: Uuid,
    pub token_hash: String,
    pub expires_at: DateTime<Utc>,
    /// The user's `session_generation` at issue time.
    pub session_generation: i64,
}

/// A user to create: `password_hash` is an argon2id PHC string, never a plaintext password.
#[derive(Debug, Clone)]
pub struct NewUser {
    pub email: String,
    pub password_hash: String,
    pub display_name: String,
    /// The user cannot use what is stored in `password_hash` (an invited user whose hash is an
    /// unrecoverable random secret): they must set their own password first.
    pub must_change_password: bool,
}

/// What [`TenantTx::rotate_refresh_token`] did with the presented token.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RotateOutcome {
    /// The token was live: it is now revoked and chained to a new token of the same family.
    Rotated { user_id: Uuid, family_id: Uuid },
    /// No such token in this tenant (RLS hides other tenants' rows).
    Unknown,
    /// Past `expires_at`; nothing was changed.
    Expired,
    /// Issued before the user's sessions were last closed (its generation is below the user's):
    /// nothing was changed.
    Stale,
    /// The token was already rotated or revoked (theft signal, ADR-0001 D10): the whole family
    /// is now revoked. **The caller must commit** the transaction for the revocation to stick,
    /// and only then answer 401.
    Reused,
}

#[derive(Debug, FromRow)]
struct RefreshRow {
    id: Uuid,
    user_id: Uuid,
    family_id: Uuid,
    revoked: bool,
    replaced: bool,
    expired: bool,
    /// The token was issued at a lower generation than the user's current one.
    stale: bool,
    /// The user's current generation (what the next token of the family is issued at).
    current_generation: i64,
}

impl TenantTx {
    /// Lookup within this tenant by the canonical email (ADR-0001 D6): exact equality on the value
    /// `canonical_email` produced, so Postgres never case-folds. An email that has no canonical
    /// form matches nobody.
    pub async fn find_user_by_email(
        &mut self,
        email: &str,
    ) -> Result<Option<AuthUser>, StoreError> {
        let Some(email) = canonical_email(email) else {
            return Ok(None);
        };
        Ok(sqlx::query_as(
            "SELECT id, email, password_hash, display_name, is_active, \
                    must_change_password, session_generation FROM users WHERE email = $1",
        )
        .bind(email)
        .fetch_optional(&mut **self)
        .await?)
    }

    pub async fn find_user_by_id(&mut self, id: Uuid) -> Result<Option<AuthUser>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT id, email, password_hash, display_name, is_active, must_change_password, \
                    session_generation FROM users WHERE id = $1",
        )
        .bind(id)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// [`Self::find_user_by_id`] that also answers, in the same query, whether the session
    /// `session` (the token's `sid`) was ended.
    pub async fn find_session_user(
        &mut self,
        id: Uuid,
        session: Option<Uuid>,
    ) -> Result<Option<SessionUser>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT id, email, password_hash, display_name, is_active, must_change_password, \
                    session_generation, \
                    EXISTS (SELECT 1 FROM user_sessions s \
                            WHERE s.family_id = $2 AND s.ended_at IS NOT NULL) AS session_ended \
             FROM users WHERE id = $1",
        )
        .bind(id)
        .bind(session)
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
            "INSERT INTO refresh_tokens \
               (id, tenant_id, user_id, family_id, token_hash, expires_at, session_generation) \
             VALUES ($1, $2, $3, $4, $5, $6, $7)",
        )
        .bind(id)
        .bind(tenant_id)
        .bind(token.user_id)
        .bind(token.family_id)
        .bind(&token.token_hash)
        .bind(token.expires_at)
        .bind(token.session_generation)
        .execute(&mut **self)
        .await?;
        Ok(id)
    }

    /// The user a live (not revoked) refresh token belongs to; `None` for an unknown, revoked or
    /// other-tenant hash.
    pub async fn live_refresh_token_owner(
        &mut self,
        token_hash: &str,
    ) -> Result<Option<Uuid>, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT user_id FROM refresh_tokens WHERE token_hash = $1 AND revoked_at IS NULL",
        )
        .bind(token_hash)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Revokes every live token of the family the presented token belongs to (TS `logout`
    /// semantics). Returns the number of rows revoked; `0` for an unknown hash (or one that
    /// belongs to another tenant, which RLS hides) and for an already revoked family.
    pub async fn revoke_family_of_token(&mut self, token_hash: &str) -> Result<u64, StoreError> {
        let revoked = sqlx::query(
            "UPDATE refresh_tokens SET revoked_at = now() \
             WHERE revoked_at IS NULL AND family_id IN \
               (SELECT family_id FROM refresh_tokens WHERE token_hash = $1)",
        )
        .bind(token_hash)
        .execute(&mut **self)
        .await?
        .rows_affected();
        sqlx::query(
            "UPDATE user_sessions SET ended_at = now() \
             WHERE ended_at IS NULL AND family_id IN \
               (SELECT family_id FROM refresh_tokens WHERE token_hash = $1)",
        )
        .bind(token_hash)
        .execute(&mut **self)
        .await?;
        Ok(revoked)
    }

    /// Consumes `presented_hash` and stores `next` (same user, same family) in its place; see
    /// [`RotateOutcome`]. The row is locked (`FOR UPDATE`), so two concurrent refreshes of the
    /// same token serialize: the second one sees a rotated token and is treated as reuse.
    pub async fn rotate_refresh_token(
        &mut self,
        presented_hash: &str,
        next_hash: &str,
        next_expires_at: DateTime<Utc>,
    ) -> Result<RotateOutcome, StoreError> {
        let row: Option<RefreshRow> = sqlx::query_as(
            "SELECT t.id, t.user_id, t.family_id, t.revoked_at IS NOT NULL AS revoked, \
                    t.replaced_by IS NOT NULL AS replaced, t.expires_at <= now() AS expired, \
                    t.session_generation < u.session_generation AS stale, \
                    u.session_generation AS current_generation \
             FROM refresh_tokens t JOIN users u ON u.id = t.user_id \
             WHERE t.token_hash = $1 FOR UPDATE OF t",
        )
        .bind(presented_hash)
        .fetch_optional(&mut **self)
        .await?;
        let Some(old) = row else {
            return Ok(RotateOutcome::Unknown);
        };
        if old.revoked || old.replaced {
            sqlx::query(
                "UPDATE refresh_tokens SET revoked_at = now() \
                 WHERE family_id = $1 AND revoked_at IS NULL",
            )
            .bind(old.family_id)
            .execute(&mut **self)
            .await?;
            // Only a rotated token presented again ends the session. One revoked by a logout or
            // a password change already ended what it had to (logout-all spares the caller's).
            if old.replaced {
                sqlx::query(
                    "UPDATE user_sessions SET ended_at = now() \
                     WHERE family_id = $1 AND ended_at IS NULL",
                )
                .bind(old.family_id)
                .execute(&mut **self)
                .await?;
            }
            return Ok(RotateOutcome::Reused);
        }
        if old.expired {
            return Ok(RotateOutcome::Expired);
        }
        if old.stale {
            return Ok(RotateOutcome::Stale);
        }
        let next_id = self
            .insert_refresh_token(&NewRefreshToken {
                user_id: old.user_id,
                family_id: old.family_id,
                token_hash: next_hash.to_string(),
                expires_at: next_expires_at,
                session_generation: old.current_generation,
            })
            .await?;
        sqlx::query("UPDATE refresh_tokens SET revoked_at = now(), replaced_by = $2 WHERE id = $1")
            .bind(old.id)
            .bind(next_id)
            .execute(&mut **self)
            .await?;
        Ok(RotateOutcome::Rotated {
            user_id: old.user_id,
            family_id: old.family_id,
        })
    }

    /// Closes every session of the user: adds one to `session_generation` (the access tokens already
    /// issued stop working at once, user-admin S5) and revokes every live refresh token. Returns how many refresh tokens were revoked. Used by the administrator's
    /// "close sessions" / "deactivate".
    pub async fn close_all_sessions_of_user(&mut self, user_id: Uuid) -> Result<u64, StoreError> {
        self.invalidate_access_tokens(user_id).await?;
        // Whoever asked for it may be who the sessions are being closed against.
        self.retire_email_change_tokens(user_id).await?;
        self.revoke_all_refresh_tokens_of_user(user_id, None).await
    }

    /// Revokes every live refresh token of the user (TS `logout-all`). Returns how many rows
    /// were revoked. The access tokens already issued keep working until they expire (the shared
    /// auth contract, `api_contracts/auth.rs`, calls logout-all twice with one access token);
    /// [`Self::close_all_sessions_of_user`] also ends them. Every session is ended except
    /// `caller`, the one of the access token that asked, so that token keeps working.
    pub async fn revoke_all_refresh_tokens_of_user(
        &mut self,
        user_id: Uuid,
        caller: Option<Uuid>,
    ) -> Result<u64, StoreError> {
        let revoked = sqlx::query(
            "UPDATE refresh_tokens SET revoked_at = now() \
             WHERE user_id = $1 AND revoked_at IS NULL",
        )
        .bind(user_id)
        .execute(&mut **self)
        .await?
        .rows_affected();
        self.end_sessions_of_user(user_id, caller.as_slice())
            .await?;
        Ok(revoked)
    }

    /// Adds one to the user's `session_generation`, atomically (a row-level increment, so two
    /// concurrent events never lose one): every token issued before is refused from now on,
    /// whatever the clocks say. Runs in the caller's transaction, with the state change.
    pub(crate) async fn invalidate_access_tokens(
        &mut self,
        user_id: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query("UPDATE users SET session_generation = session_generation + 1 WHERE id = $1")
            .bind(user_id)
            .execute(&mut **self)
            .await?;
        Ok(())
    }

    /// Creates an active user in this tenant. `None` when the email already exists in the
    /// tenant (canonical form, `users_tenant_email_key`); nothing is written then. Safe under
    /// concurrency: the unique index decides, not a prior lookup.
    pub async fn insert_user(&mut self, user: &NewUser) -> Result<Option<AuthUser>, StoreError> {
        let tenant_id = self.tenant_id;
        let email = canonical_email(&user.email).ok_or(StoreError::InvalidEmail)?;
        Ok(sqlx::query_as(
            "INSERT INTO users (id, tenant_id, email, password_hash, display_name, \
                                must_change_password) \
             VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING \
             RETURNING id, email, password_hash, display_name, is_active, must_change_password, \
                       session_generation",
        )
        .bind(new_id())
        .bind(tenant_id)
        .bind(email)
        .bind(&user.password_hash)
        .bind(&user.display_name)
        .bind(user.must_change_password)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Stores the new argon2id hash of the user, clears `must_change_password` and revokes every
    /// live refresh token of the user except the family `keep_family` (the session that made the
    /// change). Returns how many tokens were revoked. This is the password RESET path (the person
    /// proved they own the mailbox): the access tokens already issued are invalidated too
    /// (`session_generation`, user-admin S5), whatever `keep_family` is. The logged-in
    /// person's own change uses [`Self::change_own_password`], which leaves their session alone.
    pub async fn replace_password(
        &mut self,
        user_id: Uuid,
        password_hash: &str,
        keep_family: Option<Uuid>,
    ) -> Result<u64, StoreError> {
        self.invalidate_access_tokens(user_id).await?;
        self.change_own_password(user_id, password_hash, keep_family, None)
            .await
    }

    /// Like [`Self::replace_password`] for the logged-in user changing their own password: same
    /// hash update and refresh-token revocation, but their access token keeps working (also when
    /// no refresh cookie was presented, so a user unlocking a temporary password with only the
    /// bearer token is not logged out; unchanged behaviour, S29).
    pub async fn change_own_password(
        &mut self,
        user_id: Uuid,
        password_hash: &str,
        keep_family: Option<Uuid>,
        caller: Option<Uuid>,
    ) -> Result<u64, StoreError> {
        sqlx::query(
            "UPDATE users SET password_hash = $2, must_change_password = FALSE, \
                    updated_at = now() WHERE id = $1",
        )
        .bind(user_id)
        .bind(password_hash)
        .execute(&mut **self)
        .await?;
        // A change of address asked with the old password must not survive it: its link would
        // hand the account, and then «forgot password», to whoever asked.
        self.retire_email_change_tokens(user_id).await?;
        let revoked = sqlx::query(
            "UPDATE refresh_tokens SET revoked_at = now() \
             WHERE user_id = $1 AND revoked_at IS NULL \
               AND ($2::uuid IS NULL OR family_id <> $2)",
        )
        .bind(user_id)
        .bind(keep_family)
        .execute(&mut **self)
        .await?
        .rows_affected();
        let spared: Vec<Uuid> = [keep_family, caller].into_iter().flatten().collect();
        self.end_sessions_of_user(user_id, &spared).await?;
        Ok(revoked)
    }

    /// The family of a live (not revoked, not rotated, not expired) refresh token of `user_id`.
    pub async fn live_family_of_token(
        &mut self,
        user_id: Uuid,
        token_hash: &str,
    ) -> Result<Option<Uuid>, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT family_id FROM refresh_tokens WHERE token_hash = $1 AND user_id = $2 \
               AND revoked_at IS NULL AND replaced_by IS NULL AND expires_at > now()",
        )
        .bind(token_hash)
        .bind(user_id)
        .fetch_optional(&mut **self)
        .await?)
    }
}
