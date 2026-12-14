//! Profile reads and writes (user-profile S1, S2): the readable role label shown under the name
//! and the display-name update. Runs only on a [`TenantTx`] (RLS scopes every statement).

use serde_json::json;
use uuid::Uuid;

use crate::setup_audit::SetupAuditEntry;
use crate::{StoreError, TenantTx};

impl TenantTx {
    /// What to show under the user's name: the label of their role; without a role, the label of
    /// their main permission set (direct or through a group, expired assignments excluded; the
    /// system administrator set first, then the oldest assignment); `None` when there is none.
    pub async fn role_display_label(
        &mut self,
        user_id: Uuid,
    ) -> Result<Option<String>, StoreError> {
        let role: Option<String> = sqlx::query_scalar(
            "SELECT r.label FROM users u \
             JOIN roles r ON r.id = u.role_id AND r.tenant_id = u.tenant_id WHERE u.id = $1",
        )
        .bind(user_id)
        .fetch_optional(&mut **self)
        .await?;
        if role.is_some() {
            return Ok(role);
        }
        Ok(sqlx::query_scalar(
            "SELECT s.label FROM ( \
                 SELECT a.permission_set_id, a.created_at FROM user_permission_sets a \
                  WHERE a.user_id = $1 AND (a.expiration_date IS NULL OR a.expiration_date > now()) \
                 UNION ALL \
                 SELECT c.permission_set_id, g.created_at FROM user_permission_set_groups g \
                  JOIN permission_set_group_components c \
                    ON c.permission_set_group_id = g.permission_set_group_id \
                   AND c.tenant_id = g.tenant_id \
                  WHERE g.user_id = $1 AND (g.expiration_date IS NULL OR g.expiration_date > now()) \
             ) x JOIN permission_sets s ON s.id = x.permission_set_id \
             ORDER BY (s.key = 'system_administrator') DESC, x.created_at, s.label LIMIT 1",
        )
        .bind(user_id)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Stores `name` as the display name of `user_id` and appends the `display_name_change`
    /// audit row (actor = who made the change) in the same transaction. `false` when the user
    /// does not exist in this tenant (nothing written).
    pub async fn rename_user(
        &mut self,
        actor: Uuid,
        user_id: Uuid,
        name: &str,
    ) -> Result<bool, StoreError> {
        let before: Option<String> =
            sqlx::query_scalar("SELECT display_name FROM users WHERE id = $1 FOR UPDATE")
                .bind(user_id)
                .fetch_optional(&mut **self)
                .await?;
        let Some(before) = before else {
            return Ok(false);
        };
        sqlx::query("UPDATE users SET display_name = $2, updated_at = now() WHERE id = $1")
            .bind(user_id)
            .bind(name)
            .execute(&mut **self)
            .await?;
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: "display_name_change",
            section: "users",
            target_type: "user",
            target_key: &user_id.to_string(),
            before: Some(&json!({ "displayName": before })),
            after: Some(&json!({ "displayName": name })),
        })
        .await?;
        Ok(true)
    }
}
