//! "Ver como" (login-as L4, migrations 0067/0068): the sessions an administrator opens to act as
//! another person, and the seed of the grant that allows it. A session row is created and only ever
//! ended; the request's principal re-reads it on every request, so ending it ends the view at once.
//! Start and end are audited in `setup_audit_trail` (`login_as_start` / `login_as_end`, section
//! `users`) in the same transaction as the change.

use serde_json::json;
use sqlx::FromRow;
use uuid::Uuid;
use vantegrate_core_types::grants::{Action, ActionMask, TOOL_LOGIN_AS};

use crate::setup_audit::SetupAuditEntry;
use crate::{StoreError, TenantTx, new_id};

/// One row of `login_as_sessions`.
#[derive(Debug, Clone, FromRow)]
pub struct LoginAsSession {
    pub id: Uuid,
    pub admin_id: Uuid,
    pub user_id: Uuid,
    /// The administrator's `users.session_generation` when the view started: closing the
    /// administrator's sessions (a higher generation) ends the view.
    pub admin_session_generation: i64,
    /// `ended_at IS NULL`.
    pub open: bool,
}

impl TenantTx {
    /// Opens a view of `user_id` by `admin_id` and audits `login_as_start` (actor = the
    /// administrator, target = the person, `after.sessionId`). Returns the session id.
    pub async fn create_login_as_session(
        &mut self,
        admin_id: Uuid,
        user_id: Uuid,
        admin_session_generation: i64,
    ) -> Result<Uuid, StoreError> {
        // One open view per administrator: serialize concurrent starts, close the previous ones.
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))")
            .bind(admin_id)
            .execute(&mut **self)
            .await?;
        self.end_login_as_sessions_of_admin(admin_id, "replaced")
            .await?;
        let id = new_id();
        let tenant_id = self.tenant_id;
        sqlx::query(
            "INSERT INTO login_as_sessions \
               (id, tenant_id, admin_id, user_id, admin_session_generation) \
             VALUES ($1, $2, $3, $4, $5)",
        )
        .bind(id)
        .bind(tenant_id)
        .bind(admin_id)
        .bind(user_id)
        .bind(admin_session_generation)
        .execute(&mut **self)
        .await?;
        let after = json!({ "sessionId": id });
        self.insert_setup_audit(&SetupAuditEntry {
            actor: admin_id,
            action: "login_as_start",
            section: "users",
            target_type: "user",
            target_key: &user_id.to_string(),
            before: None,
            after: Some(&after),
        })
        .await?;
        Ok(id)
    }

    /// The session, open or not; `None` when it does not exist in this tenant.
    pub async fn find_login_as_session(
        &mut self,
        id: Uuid,
    ) -> Result<Option<LoginAsSession>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT id, admin_id, user_id, admin_session_generation, ended_at IS NULL AS open \
             FROM login_as_sessions WHERE id = $1",
        )
        .bind(id)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Ends an open session (`end_reason = 'exit'`) and audits `login_as_end`. `false` when it was
    /// already ended or does not exist: nothing is written then, so a repeated exit leaves one
    /// audit row. The row is locked, so two concurrent exits write one.
    pub async fn exit_login_as_session(&mut self, id: Uuid) -> Result<bool, StoreError> {
        let ended: Option<(Uuid, Uuid)> = sqlx::query_as(
            "UPDATE login_as_sessions \
             SET ended_at = clock_timestamp(), end_reason = 'exit' \
             WHERE id = $1 AND ended_at IS NULL RETURNING admin_id, user_id",
        )
        .bind(id)
        .fetch_optional(&mut **self)
        .await?;
        let Some((admin_id, user_id)) = ended else {
            return Ok(false);
        };
        let after = json!({ "sessionId": id, "reason": "exit" });
        self.insert_setup_audit(&SetupAuditEntry {
            actor: admin_id,
            action: "login_as_end",
            section: "users",
            target_type: "user",
            target_key: &user_id.to_string(),
            before: None,
            after: Some(&after),
        })
        .await?;
        Ok(true)
    }

    /// Ends every open view of `admin_id` with `reason` (`replaced`, `logout`) and audits
    /// `login_as_end` for each (actor = the administrator). Returns how many were open.
    pub async fn end_login_as_sessions_of_admin(
        &mut self,
        admin_id: Uuid,
        reason: &str,
    ) -> Result<usize, StoreError> {
        let ended: Vec<(Uuid, Uuid)> = sqlx::query_as(
            "UPDATE login_as_sessions \
             SET ended_at = clock_timestamp(), end_reason = $2 \
             WHERE admin_id = $1 AND ended_at IS NULL RETURNING id, user_id",
        )
        .bind(admin_id)
        .bind(reason)
        .fetch_all(&mut **self)
        .await?;
        for (id, user_id) in &ended {
            let after = json!({ "sessionId": id, "reason": reason });
            self.insert_setup_audit(&SetupAuditEntry {
                actor: admin_id,
                action: "login_as_end",
                section: "users",
                target_type: "user",
                target_key: &user_id.to_string(),
                before: None,
                after: Some(&after),
            })
            .await?;
        }
        Ok(ended.len())
    }

    /// Gives `tool.login-as:execute` to every permission set holding `setup:manage` that does not
    /// have it yet (like the console and VantiOS tools; never widens or narrows an existing grant).
    pub async fn seed_login_as_grant(&mut self) -> Result<(), StoreError> {
        self.grant_setup_managers("tool", TOOL_LOGIN_AS, ActionMask::of(&[Action::Execute]))
            .await
    }
}
