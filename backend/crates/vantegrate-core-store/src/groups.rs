//! Permission set groups, their components and the user assignments of a group (T9c1): the SQL
//! behind `/api/v1/permission-set-groups` and `/api/v1/users/:id/permission-set-groups`. Runs only
//! on a [`TenantTx`] (RLS scopes every statement). Assigning reuses
//! `assign_permission_set_group` of the RBAC module (one place owns that row). Migration 0009
//! grants the app role exactly these writes; muting sets are written in `muting.rs` (T9c2).

use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use uuid::Uuid;

use crate::permission_sets::AssignmentRow;
use crate::{StoreError, TenantTx, new_id};

#[derive(Debug, Clone)]
pub struct ComponentRow {
    pub id: Uuid,
    pub key: String,
    pub label: String,
}

/// A group with its components (ordered by key), creator and editor as display names.
#[derive(Debug, Clone)]
pub struct GroupRow {
    pub id: Uuid,
    pub key: String,
    pub label: String,
    /// Empty when none (the column is `NOT NULL DEFAULT ''`).
    pub description: String,
    pub components: Vec<ComponentRow>,
    pub muting_set_key: Option<String>,
    /// Slug of the app users of this group land on (`None` = no default app).
    pub default_app_slug: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub created_by: Option<String>,
    pub last_modified_by: Option<String>,
}

pub struct NewGroup<'a> {
    pub key: &'a str,
    pub label: &'a str,
    pub description: &'a str,
    pub default_app_slug: Option<&'a str>,
    pub actor: Uuid,
}

/// What [`TenantTx::update_group`] changes; `None` leaves a column as it is.
pub struct GroupChanges<'a> {
    pub label: Option<&'a str>,
    pub description: Option<&'a str>,
    /// Outer `None` leaves the app as it is; `Some(None)` clears it.
    pub default_app_slug: Option<Option<&'a str>>,
    pub actor: Uuid,
}

const GROUP_SELECT: &str = "SELECT g.id, g.key, g.label, g.description, g.created_at, g.updated_at, \
        NULLIF(btrim(c.display_name), '') AS created_by_name, c.email AS created_by_email, \
        NULLIF(btrim(m.display_name), '') AS modified_by_name, m.email AS modified_by_email, \
        (SELECT ms.key FROM muting_permission_sets ms WHERE ms.permission_set_group_id = g.id), \
        g.default_app_slug \
     FROM permission_set_groups g \
     LEFT JOIN users c ON c.id = g.created_by AND c.tenant_id = g.tenant_id \
     LEFT JOIN users m ON m.id = g.last_modified_by AND m.tenant_id = g.tenant_id";

type GroupRecord = (
    Uuid,
    String,
    String,
    String,
    DateTime<Utc>,
    DateTime<Utc>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

fn group_of(r: GroupRecord, components: Vec<ComponentRow>) -> GroupRow {
    let (
        id,
        key,
        label,
        description,
        created_at,
        updated_at,
        cn,
        ce,
        mn,
        me,
        muting_set_key,
        default_app_slug,
    ) = r;
    GroupRow {
        id,
        key,
        label,
        description,
        components,
        muting_set_key,
        default_app_slug,
        created_at,
        updated_at,
        // Display name, or the email when the name is blank (TS: `displayName || username`).
        created_by: cn.or(ce),
        last_modified_by: mn.or(me),
    }
}

impl TenantTx {
    pub async fn list_groups(&mut self) -> Result<Vec<GroupRow>, StoreError> {
        let groups: Vec<GroupRecord> = sqlx::query_as(&format!("{GROUP_SELECT} ORDER BY g.key"))
            .fetch_all(&mut **self)
            .await?;
        let rows: Vec<(Uuid, Uuid, String, String)> = sqlx::query_as(
            "SELECT c.permission_set_group_id, s.id, s.key, s.label \
             FROM permission_set_group_components c \
             JOIN permission_sets s ON s.id = c.permission_set_id AND s.tenant_id = c.tenant_id \
             ORDER BY s.key",
        )
        .fetch_all(&mut **self)
        .await?;
        let mut by_group: BTreeMap<Uuid, Vec<ComponentRow>> = BTreeMap::new();
        for (group_id, id, key, label) in rows {
            by_group
                .entry(group_id)
                .or_default()
                .push(ComponentRow { id, key, label });
        }
        Ok(groups
            .into_iter()
            .map(|r| {
                let components = by_group.remove(&r.0).unwrap_or_default();
                group_of(r, components)
            })
            .collect())
    }

    /// People assigned to every group that has any, from ONE aggregate query: active users with a
    /// non-expired assignment.
    pub async fn group_people(&mut self) -> Result<BTreeMap<Uuid, u32>, StoreError> {
        let rows: Vec<(Uuid, i64)> = sqlx::query_as(
            "SELECT a.permission_set_group_id, count(DISTINCT a.user_id) \
             FROM user_permission_set_groups a \
             JOIN users u ON u.id = a.user_id AND u.tenant_id = a.tenant_id \
             WHERE u.is_active AND (a.expiration_date IS NULL OR a.expiration_date > now()) \
             GROUP BY a.permission_set_group_id",
        )
        .fetch_all(&mut **self)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(id, n)| (id, u32::try_from(n).unwrap_or(u32::MAX)))
            .collect())
    }

    pub async fn find_group(&mut self, key: &str) -> Result<Option<GroupRow>, StoreError> {
        let record: Option<GroupRecord> =
            sqlx::query_as(&format!("{GROUP_SELECT} WHERE g.key = $1"))
                .bind(key)
                .fetch_optional(&mut **self)
                .await?;
        let Some(record) = record else {
            return Ok(None);
        };
        let rows: Vec<(Uuid, String, String)> = sqlx::query_as(
            "SELECT s.id, s.key, s.label FROM permission_set_group_components c \
             JOIN permission_sets s ON s.id = c.permission_set_id AND s.tenant_id = c.tenant_id \
             WHERE c.permission_set_group_id = $1 ORDER BY s.key",
        )
        .bind(record.0)
        .fetch_all(&mut **self)
        .await?;
        let components = rows
            .into_iter()
            .map(|(id, key, label)| ComponentRow { id, key, label })
            .collect();
        Ok(Some(group_of(record, components)))
    }

    pub async fn find_group_id(&mut self, key: &str) -> Result<Option<Uuid>, StoreError> {
        Ok(
            sqlx::query_scalar("SELECT id FROM permission_set_groups WHERE key = $1")
                .bind(key)
                .fetch_optional(&mut **self)
                .await?,
        )
    }

    /// Creates the group. `false` when the key already exists (nothing written).
    pub async fn create_group(&mut self, new: &NewGroup<'_>) -> Result<bool, StoreError> {
        let inserted: Option<Uuid> = sqlx::query_scalar(
            "INSERT INTO permission_set_groups (id, tenant_id, key, label, description, default_app_slug, created_by, last_modified_by) \
             VALUES ($1, $2, $3, $4, $5, $7, $6, $6) ON CONFLICT (tenant_id, key) DO NOTHING RETURNING id",
        )
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(new.key)
        .bind(new.label)
        .bind(new.description)
        .bind(new.actor)
        .bind(new.default_app_slug)
        .fetch_optional(&mut **self)
        .await?;
        Ok(inserted.is_some())
    }

    /// Applies the changes. `false` when the group does not exist.
    pub async fn update_group(
        &mut self,
        key: &str,
        changes: &GroupChanges<'_>,
    ) -> Result<bool, StoreError> {
        Ok(sqlx::query(
            "UPDATE permission_set_groups SET label = COALESCE($2, label), \
                    description = COALESCE($3, description), last_modified_by = $4, \
                    default_app_slug = CASE WHEN $5 THEN $6 ELSE default_app_slug END, \
                    updated_at = now() WHERE key = $1",
        )
        .bind(key)
        .bind(changes.label)
        .bind(changes.description)
        .bind(changes.actor)
        .bind(changes.default_app_slug.is_some())
        .bind(changes.default_app_slug.flatten())
        .execute(&mut **self)
        .await?
        .rows_affected()
            == 1)
    }

    /// Marks the group as edited (a component changed); locks the group row until commit.
    pub async fn touch_group(&mut self, group_id: Uuid, actor: Uuid) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE permission_set_groups SET last_modified_by = $2, updated_at = now() WHERE id = $1",
        )
        .bind(group_id)
        .bind(actor)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Deletes the group; its components, muting set and user assignments go with it (cascading
    /// foreign keys). `false` when it does not exist.
    pub async fn delete_group(&mut self, key: &str) -> Result<bool, StoreError> {
        Ok(
            sqlx::query("DELETE FROM permission_set_groups WHERE key = $1")
                .bind(key)
                .execute(&mut **self)
                .await?
                .rows_affected()
                == 1,
        )
    }

    /// Adds the set to the group; already a component is not an error (TS parity).
    pub async fn add_component(&mut self, group_id: Uuid, set_id: Uuid) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO permission_set_group_components (id, tenant_id, permission_set_group_id, permission_set_id) \
             VALUES ($1, $2, $3, $4) ON CONFLICT (permission_set_group_id, permission_set_id) DO NOTHING",
        )
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(group_id)
        .bind(set_id)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Removes the set from the group; not a component is not an error (TS parity).
    pub async fn remove_component(
        &mut self,
        group_id: Uuid,
        set_id: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "DELETE FROM permission_set_group_components \
             WHERE permission_set_group_id = $1 AND permission_set_id = $2",
        )
        .bind(group_id)
        .bind(set_id)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Users holding the group (expired assignments included, like sets), ordered by email.
    pub async fn list_group_assignments(
        &mut self,
        group_id: Uuid,
    ) -> Result<Vec<AssignmentRow>, StoreError> {
        type Record = (Uuid, String, String, DateTime<Utc>, Option<DateTime<Utc>>);
        let rows: Vec<Record> = sqlx::query_as(
            "SELECT u.id, u.email, u.display_name, a.created_at, a.expiration_date \
             FROM user_permission_set_groups a JOIN users u ON u.id = a.user_id AND u.tenant_id = a.tenant_id \
             WHERE a.permission_set_group_id = $1 ORDER BY u.email COLLATE \"C\"",
        )
        .bind(group_id)
        .fetch_all(&mut **self)
        .await?;
        Ok(rows
            .into_iter()
            .map(
                |(user_id, email, display_name, granted_at, expiration_date)| AssignmentRow {
                    user_id,
                    email,
                    display_name,
                    granted_at,
                    expiration_date,
                },
            )
            .collect())
    }

    /// Sets the expiration of an existing group assignment. `false` when the user lacks the group.
    pub async fn update_group_assignment_expiration(
        &mut self,
        user_id: Uuid,
        group_id: Uuid,
        expiration_date: Option<DateTime<Utc>>,
    ) -> Result<bool, StoreError> {
        Ok(sqlx::query(
            "UPDATE user_permission_set_groups SET expiration_date = $3 \
             WHERE user_id = $1 AND permission_set_group_id = $2",
        )
        .bind(user_id)
        .bind(group_id)
        .bind(expiration_date)
        .execute(&mut **self)
        .await?
        .rows_affected()
            == 1)
    }

    /// Removes the group assignment; nothing to remove is not an error (idempotent, like TS).
    pub async fn revoke_permission_set_group(
        &mut self,
        user_id: Uuid,
        group_id: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "DELETE FROM user_permission_set_groups \
             WHERE user_id = $1 AND permission_set_group_id = $2",
        )
        .bind(user_id)
        .bind(group_id)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Whether the tenant has an app (active or not) with this slug.
    pub async fn app_slug_exists(&mut self, slug: &str) -> Result<bool, StoreError> {
        Ok(
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM meta_apps WHERE slug = $1)")
                .bind(slug)
                .fetch_one(&mut **self)
                .await?,
        )
    }

    /// `(group label, group key, default app slug)` of the groups the user holds right now
    /// (expired assignments excluded) that have a default app. Unordered: the caller sorts.
    pub async fn user_group_default_apps(
        &mut self,
        user_id: Uuid,
    ) -> Result<Vec<(String, String, String)>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT g.label, g.key, g.default_app_slug \
             FROM user_permission_set_groups a \
             JOIN permission_set_groups g \
               ON g.id = a.permission_set_group_id AND g.tenant_id = a.tenant_id \
             WHERE a.user_id = $1 AND g.default_app_slug IS NOT NULL \
               AND (a.expiration_date IS NULL OR a.expiration_date > now())",
        )
        .bind(user_id)
        .fetch_all(&mut **self)
        .await?)
    }
}
