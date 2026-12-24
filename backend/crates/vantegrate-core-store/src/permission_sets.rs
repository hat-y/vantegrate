//! Permission sets and their user assignments (T9b2, S21): the SQL behind
//! `/api/v1/permission-sets` and `/api/v1/users`. Runs only on a [`TenantTx`] (RLS scopes every
//! statement). Assigning reuses `assign_permission_set` of the RBAC module (one place owns that
//! row); everything else here is the CRUD the routes need. Migration 0008 grants the app role
//! exactly these writes.

use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use uuid::Uuid;
use vantegrate_core_types::grants::{ActionMask, Grant, ResourceType};

use crate::{StoreError, TenantTx, new_id};

/// A set with its grants, creator and editor as display names.
#[derive(Debug, Clone)]
pub struct PermissionSetRow {
    pub id: Uuid,
    pub key: String,
    pub label: String,
    /// Empty when none (the column is `NOT NULL DEFAULT ''`).
    pub description: String,
    pub grants: Vec<Grant>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub created_by: Option<String>,
    pub last_modified_by: Option<String>,
    /// Declared `managed = true` in the tenant file: `provision` owns its grants.
    pub managed_by_repo: bool,
}

/// People holding a set: directly, through a group, and distinct either way. Only active users
/// with a non-expired assignment count.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SetPeople {
    pub direct: u32,
    pub via_groups: u32,
    pub total: u32,
}

#[derive(Debug, Clone)]
pub struct AssignmentRow {
    pub user_id: Uuid,
    pub email: String,
    pub display_name: String,
    pub granted_at: DateTime<Utc>,
    pub expiration_date: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone)]
pub struct UserRow {
    pub id: Uuid,
    pub email: String,
    pub display_name: String,
    pub is_active: bool,
    pub role_key: Option<String>,
    pub role_label: Option<String>,
    pub created_at: DateTime<Utc>,
    /// SHA-256 of the person's photo, if any.
    pub photo_version: Option<String>,
    /// `None` = never signed in.
    pub last_login_at: Option<DateTime<Utc>>,
    pub job_title: Option<String>,
    pub phone: Option<String>,
}

/// Input of [`TenantTx::create_permission_set`].
pub struct NewPermissionSet<'a> {
    pub key: &'a str,
    pub label: &'a str,
    pub description: &'a str,
    pub grants: &'a [Grant],
    pub actor: Uuid,
}

/// What [`TenantTx::update_permission_set`] changes; `None` leaves a column as it is.
pub struct PermissionSetChanges<'a> {
    pub label: Option<&'a str>,
    pub description: Option<&'a str>,
    pub grants: Option<&'a [Grant]>,
    pub actor: Uuid,
}

const SET_SELECT: &str = "SELECT s.id, s.key, s.label, s.description, s.created_at, s.updated_at, \
        s.managed_by_repo, \
        NULLIF(btrim(c.display_name), '') AS created_by_name, c.email AS created_by_email, \
        NULLIF(btrim(m.display_name), '') AS modified_by_name, m.email AS modified_by_email \
     FROM permission_sets s \
     LEFT JOIN users c ON c.id = s.created_by AND c.tenant_id = s.tenant_id \
     LEFT JOIN users m ON m.id = s.last_modified_by AND m.tenant_id = s.tenant_id";

type SetRecord = (
    Uuid,
    String,
    String,
    String,
    DateTime<Utc>,
    DateTime<Utc>,
    bool,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

fn set_of(r: SetRecord, grants: Vec<Grant>) -> PermissionSetRow {
    let (id, key, label, description, created_at, updated_at, managed_by_repo, cn, ce, mn, me) = r;
    PermissionSetRow {
        id,
        key,
        label,
        description,
        grants,
        created_at,
        updated_at,
        // Display name, or the email when the name is blank (TS: `displayName || username`).
        created_by: cn.or(ce),
        last_modified_by: mn.or(me),
        managed_by_repo,
    }
}

pub(crate) fn grant_of(
    (resource_type, resource_key, mask): (String, String, i32),
) -> Result<Grant, StoreError> {
    let invalid = || StoreError::InvalidGrant(format!("{resource_type}/{resource_key}/{mask}"));
    Ok(Grant {
        resource_type: ResourceType::from_db(&resource_type).ok_or_else(invalid)?,
        actions: ActionMask::from_db(mask).ok_or_else(invalid)?,
        resource_key,
    })
}

impl TenantTx {
    pub async fn list_permission_sets(&mut self) -> Result<Vec<PermissionSetRow>, StoreError> {
        let sets: Vec<SetRecord> = sqlx::query_as(&format!("{SET_SELECT} ORDER BY s.key"))
            .fetch_all(&mut **self)
            .await?;
        let grants: Vec<(Uuid, String, String, i32)> = sqlx::query_as(
            "SELECT permission_set_id, resource_type, resource_key, actions_mask \
             FROM permission_set_grants",
        )
        .fetch_all(&mut **self)
        .await?;
        let mut by_set: BTreeMap<Uuid, Vec<Grant>> = BTreeMap::new();
        for (set_id, t, k, m) in grants {
            by_set.entry(set_id).or_default().push(grant_of((t, k, m))?);
        }
        Ok(sets
            .into_iter()
            .map(|r| {
                let grants = by_set.remove(&r.0).unwrap_or_default();
                set_of(r, grants)
            })
            .collect())
    }

    /// People counts of every set that has any, from ONE aggregate query (no per-set request).
    pub async fn permission_set_people(&mut self) -> Result<BTreeMap<Uuid, SetPeople>, StoreError> {
        let rows: Vec<(Uuid, i64, i64, i64)> = sqlx::query_as(
            "SELECT set_id, \
                    count(DISTINCT user_id) FILTER (WHERE direct), \
                    count(DISTINCT user_id) FILTER (WHERE NOT direct), \
                    count(DISTINCT user_id) \
             FROM ( \
                 SELECT a.permission_set_id AS set_id, a.user_id, true AS direct \
                 FROM user_permission_sets a \
                 JOIN users u ON u.id = a.user_id AND u.tenant_id = a.tenant_id \
                 WHERE u.is_active AND (a.expiration_date IS NULL OR a.expiration_date > now()) \
                 UNION ALL \
                 SELECT c.permission_set_id, a.user_id, false \
                 FROM user_permission_set_groups a \
                 JOIN permission_set_group_components c \
                   ON c.permission_set_group_id = a.permission_set_group_id \
                  AND c.tenant_id = a.tenant_id \
                 JOIN users u ON u.id = a.user_id AND u.tenant_id = a.tenant_id \
                 WHERE u.is_active AND (a.expiration_date IS NULL OR a.expiration_date > now()) \
             ) held \
             GROUP BY set_id",
        )
        .fetch_all(&mut **self)
        .await?;
        let n = |v: i64| u32::try_from(v).unwrap_or(u32::MAX);
        Ok(rows
            .into_iter()
            .map(|(id, d, v, t)| {
                let people = SetPeople {
                    direct: n(d),
                    via_groups: n(v),
                    total: n(t),
                };
                (id, people)
            })
            .collect())
    }

    pub async fn find_permission_set(
        &mut self,
        key: &str,
    ) -> Result<Option<PermissionSetRow>, StoreError> {
        let record: Option<SetRecord> = sqlx::query_as(&format!("{SET_SELECT} WHERE s.key = $1"))
            .bind(key)
            .fetch_optional(&mut **self)
            .await?;
        let Some(record) = record else {
            return Ok(None);
        };
        let rows: Vec<(String, String, i32)> = sqlx::query_as(
            "SELECT resource_type, resource_key, actions_mask FROM permission_set_grants \
             WHERE permission_set_id = $1",
        )
        .bind(record.0)
        .fetch_all(&mut **self)
        .await?;
        let grants = rows.into_iter().map(grant_of).collect::<Result<_, _>>()?;
        Ok(Some(set_of(record, grants)))
    }

    /// Whether the set is managed from the repository; `None` when there is no such set.
    pub async fn permission_set_is_managed(
        &mut self,
        key: &str,
    ) -> Result<Option<bool>, StoreError> {
        Ok(
            sqlx::query_scalar("SELECT managed_by_repo FROM permission_sets WHERE key = $1")
                .bind(key)
                .fetch_optional(&mut **self)
                .await?,
        )
    }

    pub async fn find_permission_set_id(&mut self, key: &str) -> Result<Option<Uuid>, StoreError> {
        Ok(
            sqlx::query_scalar("SELECT id FROM permission_sets WHERE key = $1")
                .bind(key)
                .fetch_optional(&mut **self)
                .await?,
        )
    }

    /// Creates the set with its grants. `false` when the key already exists (nothing written).
    pub async fn create_permission_set(
        &mut self,
        input: &NewPermissionSet<'_>,
    ) -> Result<bool, StoreError> {
        let id = new_id();
        let inserted: Option<Uuid> = sqlx::query_scalar(
            "INSERT INTO permission_sets (id, tenant_id, key, label, description, created_by, last_modified_by) \
             VALUES ($1, $2, $3, $4, $5, $6, $6) ON CONFLICT (tenant_id, key) DO NOTHING RETURNING id",
        )
        .bind(id)
        .bind(self.tenant_id)
        .bind(input.key)
        .bind(input.label)
        .bind(input.description)
        .bind(input.actor)
        .fetch_optional(&mut **self)
        .await?;
        if inserted.is_none() {
            return Ok(false);
        }
        self.insert_grants(id, input.grants).await?;
        Ok(true)
    }

    /// Applies the changes in one transaction. `false` when the set does not exist. The row is
    /// locked first, so a concurrent delete either finishes before or waits for this commit.
    pub async fn update_permission_set(
        &mut self,
        key: &str,
        changes: &PermissionSetChanges<'_>,
    ) -> Result<bool, StoreError> {
        let id: Option<Uuid> =
            sqlx::query_scalar("SELECT id FROM permission_sets WHERE key = $1 FOR UPDATE")
                .bind(key)
                .fetch_optional(&mut **self)
                .await?;
        let Some(id) = id else {
            return Ok(false);
        };
        sqlx::query(
            "UPDATE permission_sets SET label = COALESCE($2, label), \
                    description = COALESCE($3, description), last_modified_by = $4, \
                    updated_at = now() WHERE id = $1",
        )
        .bind(id)
        .bind(changes.label)
        .bind(changes.description)
        .bind(changes.actor)
        .execute(&mut **self)
        .await?;
        if let Some(grants) = changes.grants {
            sqlx::query("DELETE FROM permission_set_grants WHERE permission_set_id = $1")
                .bind(id)
                .execute(&mut **self)
                .await?;
            self.insert_grants(id, grants).await?;
        }
        Ok(true)
    }

    /// One row per `(resource_type, resource_key)`: the actions of repeated resources are OR-ed.
    async fn insert_grants(&mut self, set_id: Uuid, grants: &[Grant]) -> Result<(), StoreError> {
        let mut merged: BTreeMap<(&str, &str), i32> = BTreeMap::new();
        for g in grants {
            let slot = merged
                .entry((g.resource_type.as_str(), g.resource_key.as_str()))
                .or_default();
            *slot |= g.actions.to_db();
        }
        if merged.is_empty() {
            return Ok(());
        }
        let ids: Vec<Uuid> = merged.keys().map(|_| new_id()).collect();
        let types: Vec<&str> = merged.keys().map(|(t, _)| *t).collect();
        let keys: Vec<&str> = merged.keys().map(|(_, k)| *k).collect();
        let masks: Vec<i32> = merged.values().copied().collect();
        sqlx::query(
            "INSERT INTO permission_set_grants \
               (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask) \
             SELECT i, $1, $2, t, k, m FROM unnest($3::uuid[], $4::text[], $5::text[], $6::int4[]) \
               AS x(i, t, k, m)",
        )
        .bind(self.tenant_id)
        .bind(set_id)
        .bind(ids)
        .bind(types)
        .bind(keys)
        .bind(masks)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Deletes the set; its grants, user assignments and group components go with it (cascading
    /// foreign keys), groups themselves stay. `false` when it does not exist.
    pub async fn delete_permission_set(&mut self, key: &str) -> Result<bool, StoreError> {
        Ok(sqlx::query("DELETE FROM permission_sets WHERE key = $1")
            .bind(key)
            .execute(&mut **self)
            .await?
            .rows_affected()
            == 1)
    }

    /// Users holding the set (expired assignments included, like TS), ordered by email.
    pub async fn list_set_assignments(
        &mut self,
        set_id: Uuid,
    ) -> Result<Vec<AssignmentRow>, StoreError> {
        type Record = (Uuid, String, String, DateTime<Utc>, Option<DateTime<Utc>>);
        let rows: Vec<Record> = sqlx::query_as(
            "SELECT u.id, u.email, u.display_name, a.created_at, a.expiration_date \
             FROM user_permission_sets a JOIN users u ON u.id = a.user_id AND u.tenant_id = a.tenant_id \
             WHERE a.permission_set_id = $1 ORDER BY u.email COLLATE \"C\"",
        )
        .bind(set_id)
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

    pub async fn user_exists(&mut self, user_id: Uuid) -> Result<bool, StoreError> {
        Ok(
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM users WHERE id = $1)")
                .bind(user_id)
                .fetch_one(&mut **self)
                .await?,
        )
    }

    /// Sets the expiration of an existing assignment. `false` when the user does not hold the set.
    pub async fn update_assignment_expiration(
        &mut self,
        user_id: Uuid,
        set_id: Uuid,
        expiration_date: Option<DateTime<Utc>>,
    ) -> Result<bool, StoreError> {
        Ok(sqlx::query(
            "UPDATE user_permission_sets SET expiration_date = $3 \
             WHERE user_id = $1 AND permission_set_id = $2",
        )
        .bind(user_id)
        .bind(set_id)
        .bind(expiration_date)
        .execute(&mut **self)
        .await?
        .rows_affected()
            == 1)
    }

    /// Removes the assignment; nothing to remove is not an error (idempotent, like TS).
    pub async fn revoke_permission_set(
        &mut self,
        user_id: Uuid,
        set_id: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "DELETE FROM user_permission_sets WHERE user_id = $1 AND permission_set_id = $2",
        )
        .bind(user_id)
        .bind(set_id)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Every user of the tenant with the role (if any), ordered by email.
    pub async fn list_users(&mut self) -> Result<Vec<UserRow>, StoreError> {
        type Record = (
            Uuid,
            String,
            String,
            bool,
            Option<String>,
            Option<String>,
            DateTime<Utc>,
            Option<String>,
            Option<DateTime<Utc>>,
            Option<String>,
            Option<String>,
        );
        let rows: Vec<Record> = sqlx::query_as(
            "SELECT u.id, u.email, u.display_name, u.is_active, r.key, r.label, u.created_at, \
                    p.sha256, u.last_login_at, u.job_title, u.phone \
             FROM users u LEFT JOIN roles r ON r.id = u.role_id AND r.tenant_id = u.tenant_id \
             LEFT JOIN user_photos p ON p.user_id = u.id AND p.tenant_id = u.tenant_id \
             ORDER BY u.email COLLATE \"C\"",
        )
        .fetch_all(&mut **self)
        .await?;
        Ok(rows
            .into_iter()
            .map(
                |(
                    id,
                    email,
                    display_name,
                    is_active,
                    role_key,
                    role_label,
                    created_at,
                    photo_version,
                    last_login_at,
                    job_title,
                    phone,
                )| UserRow {
                    job_title,
                    phone,
                    photo_version,
                    last_login_at,
                    id,
                    email,
                    display_name,
                    is_active,
                    role_key,
                    role_label,
                    created_at,
                },
            )
            .collect())
    }
}
