//! Profile reads and writes (user-profile S1, S2): the main permission set label shown under the name
//! and the display-name update. Runs only on a [`TenantTx`] (RLS scopes every statement).

use serde_json::json;
use uuid::Uuid;
use vantegrate_core_types::auth::{PersonDetails, PersonDetailsPatch};
use vantegrate_core_types::grants::{Action, ActionMask, ResourceType, SETUP_KEY};

use crate::setup_audit::SetupAuditEntry;
use crate::{StoreError, TenantTx};

impl TenantTx {
    /// What to show under the user's name (user-profile S1, L6): the label of their main
    /// permission set, direct or through a group (expired assignments excluded). The set that
    /// grants `setup:manage` comes first, then the first by label; `None` when the user has no
    /// set. The hierarchy role never counts.
    pub async fn main_permission_set_label(
        &mut self,
        user_id: Uuid,
    ) -> Result<Option<String>, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT s.label FROM ( \
                 SELECT a.permission_set_id FROM user_permission_sets a \
                  WHERE a.user_id = $1 AND (a.expiration_date IS NULL OR a.expiration_date > now()) \
                 UNION \
                 SELECT c.permission_set_id FROM user_permission_set_groups g \
                  JOIN permission_set_group_components c \
                    ON c.permission_set_group_id = g.permission_set_group_id \
                   AND c.tenant_id = g.tenant_id \
                  WHERE g.user_id = $1 AND (g.expiration_date IS NULL OR g.expiration_date > now()) \
             ) x JOIN permission_sets s ON s.id = x.permission_set_id \
             ORDER BY EXISTS ( \
                 SELECT 1 FROM permission_set_grants pg WHERE pg.permission_set_id = s.id \
                   AND pg.resource_type = $2 AND pg.resource_key = $3 AND (pg.actions_mask & $4) <> 0 \
             ) DESC, lower(s.label), s.key LIMIT 1",
        )
        .bind(user_id)
        .bind(ResourceType::Setup.as_str())
        .bind(SETUP_KEY)
        .bind(ActionMask::of(&[Action::Manage]).to_db())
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

    /// `(job title, phone)` of a user of this tenant.
    pub async fn job_title_and_phone(
        &mut self,
        user_id: Uuid,
    ) -> Result<(Option<String>, Option<String>), StoreError> {
        Ok(
            sqlx::query_as("SELECT job_title, phone FROM users WHERE id = $1")
                .bind(user_id)
                .fetch_optional(&mut **self)
                .await?
                .unwrap_or_default(),
        )
    }

    /// Writes what `patch` brings over the stored details of `user_id` and appends one
    /// `profile_change` audit row, or neither when nothing changes. The audit says that the phone
    /// changed and never which one it is: that table is never erased. Returns the details as they
    /// are now, `None` when the user does not exist in this tenant.
    pub async fn patch_person_details(
        &mut self,
        actor: Uuid,
        user_id: Uuid,
        patch: PersonDetailsPatch,
    ) -> Result<Option<PersonDetails>, StoreError> {
        let before: Option<(String, Option<String>, Option<String>)> = sqlx::query_as(
            "SELECT display_name, job_title, phone FROM users WHERE id = $1 FOR UPDATE",
        )
        .bind(user_id)
        .fetch_optional(&mut **self)
        .await?;
        let Some((display_name, job_title, phone)) = before else {
            return Ok(None);
        };
        let before = PersonDetails {
            display_name,
            job_title,
            phone,
        };
        let next = PersonDetails {
            display_name: patch
                .display_name
                .unwrap_or_else(|| before.display_name.clone()),
            job_title: patch.job_title.unwrap_or_else(|| before.job_title.clone()),
            phone: patch.phone.unwrap_or_else(|| before.phone.clone()),
        };
        if before == next {
            return Ok(Some(next));
        }
        sqlx::query(
            "UPDATE users SET display_name = $2, job_title = $3, phone = $4, updated_at = now() \
             WHERE id = $1",
        )
        .bind(user_id)
        .bind(&next.display_name)
        .bind(&next.job_title)
        .bind(&next.phone)
        .execute(&mut **self)
        .await?;
        let seen = |d: &PersonDetails| json!({ "displayName": d.display_name, "jobTitle": d.job_title, "hasPhone": d.phone.is_some() });
        let mut after = seen(&next);
        after["phoneChanged"] = json!(before.phone != next.phone);
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: "profile_change",
            section: "users",
            target_type: "user",
            target_key: &user_id.to_string(),
            before: Some(&seen(&before)),
            after: Some(&after),
        })
        .await?;
        Ok(Some(next))
    }
}
