//! Permission sets and their user assignments (T9b2, S21): the SQL behind
//! `/api/v1/permission-sets` and `/api/v1/users`. Runs only on a [`TenantTx`] (RLS scopes every
//! statement). Assigning reuses `assign_permission_set` of the RBAC module (one place owns that
//! row); everything else here is the CRUD the routes need. Migration 0008 grants the app role
//! exactly these writes.

use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use uuid::Uuid;
use vantegrate_core_types::grants::{ActionMask, Grant, ResourceType, is_platform_only};

use crate::{StoreError, TenantTx, new_id};

/// Tool keys of the platform-only grants, for SQL `= ANY(..)`.
const PLATFORM_ONLY_TOOL_KEYS: &[&str] = &vantegrate_core_types::vantios::PLATFORM_ONLY_TOOLS;

fn is_platform_grant(g: &Grant) -> bool {
    is_platform_only(g.resource_type, &g.resource_key)
}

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
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

fn set_of(r: SetRecord, grants: Vec<Grant>) -> PermissionSetRow {
    let (id, key, label, description, created_at, updated_at, cn, ce, mn, me) = r;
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
        // A tenant never creates a set holding a platform-only grant (S26).
        if input.grants.iter().any(is_platform_grant) {
            return Err(StoreError::PlatformGrant);
        }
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
            // The platform-only grants of the set must come back exactly as stored (S26): adding
            // one, or leaving out one the set holds, is refused before anything is deleted. The
            // replacement below never touches them (a re-insert would hit the trigger).
            let stored: Vec<(String, String)> = sqlx::query_as(
                "SELECT resource_type, resource_key FROM permission_set_grants \
                 WHERE permission_set_id = $1 AND resource_type = 'tool' AND resource_key = ANY($2)",
            )
            .bind(id)
            .bind(PLATFORM_ONLY_TOOL_KEYS)
            .fetch_all(&mut **self)
            .await?;
            let mut incoming: Vec<&str> = grants
                .iter()
                .filter(|g| is_platform_grant(g))
                .map(|g| g.resource_key.as_str())
                .collect();
            let mut held: Vec<&str> = stored.iter().map(|(_, k)| k.as_str()).collect();
            incoming.sort_unstable();
            incoming.dedup();
            held.sort_unstable();
            if incoming != held {
                return Err(StoreError::PlatformGrant);
            }
            sqlx::query(
                "DELETE FROM permission_set_grants WHERE permission_set_id = $1 \
                 AND NOT (resource_type = 'tool' AND resource_key = ANY($2))",
            )
            .bind(id)
            .bind(PLATFORM_ONLY_TOOL_KEYS)
            .execute(&mut **self)
            .await?;
            let replaceable: Vec<Grant> = grants
                .iter()
                .filter(|g| !is_platform_grant(g))
                .cloned()
                .collect();
            self.insert_grants(id, &replaceable).await?;
        }
        Ok(true)
    }

    /// Whether the set holds a platform-only grant (S26): such a set can be neither assigned,
    /// unassigned, deleted nor put in a group by a tenant.
    pub async fn set_holds_platform_grant(&mut self, set_id: Uuid) -> Result<bool, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM permission_set_grants WHERE permission_set_id = $1 \
             AND resource_type = 'tool' AND resource_key = ANY($2))",
        )
        .bind(set_id)
        .bind(PLATFORM_ONLY_TOOL_KEYS)
        .fetch_one(&mut **self)
        .await?)
    }

    /// Operator side of S26 (`provision`, owner role): `vantegrate_team` holds
    /// `setup:manage` and the platform-only grants (re-added if a tenant dropped `setup:manage`;
    /// the seed adds the VantiOS tools every setup manager gets), and exactly the users with these (canonical)
    /// emails hold it. Idempotent; a user taken out of the list loses it. Does nothing when the
    /// list is empty and the set was never created.
    pub async fn reconcile_vantegrate_team(&mut self, emails: &[String]) -> Result<(), StoreError> {
        use vantegrate_core_types::grants::{Action, SETUP_KEY};
        use vantegrate_core_types::vantios::{
            TOOL_MODELS, VANTEGRATE_TEAM_SET_KEY, VANTEGRATE_TEAM_SET_LABEL,
        };
        let existing = self.find_permission_set_id(VANTEGRATE_TEAM_SET_KEY).await?;
        let set_id = match existing {
            Some(id) => id,
            None if emails.is_empty() => return Ok(()),
            None => {
                self.upsert_permission_set(
                    VANTEGRATE_TEAM_SET_KEY,
                    VANTEGRATE_TEAM_SET_LABEL,
                    "Cuentas del equipo de Vantegrate: acceso a Setup y a la elección de modelos de VantiOS. Lo otorga el alta del cliente; no se asigna desde aquí.",
                )
                .await?
            }
        };
        let team_grants = [
            Grant {
                resource_type: ResourceType::Setup,
                resource_key: SETUP_KEY.to_string(),
                actions: ActionMask::of(&[Action::Manage]),
            },
            Grant {
                resource_type: ResourceType::Tool,
                resource_key: TOOL_MODELS.to_string(),
                actions: ActionMask::of(&[Action::Execute]),
            },
        ];
        for grant in &team_grants {
            self.upsert_permission_set_grant(set_id, grant).await?;
        }
        let mut user_ids: Vec<Uuid> = Vec::new();
        for email in emails {
            let user = self
                .find_user_by_email(email)
                .await?
                .ok_or(StoreError::Db(sqlx::Error::RowNotFound))?;
            user_ids.push(user.id);
            self.assign_permission_set(user.id, set_id, None).await?;
        }
        sqlx::query(
            "DELETE FROM user_permission_sets WHERE permission_set_id = $1 AND user_id <> ALL($2)",
        )
        .bind(set_id)
        .bind(&user_ids)
        .execute(&mut **self)
        .await?;
        Ok(())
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
             WHERE a.permission_set_id = $1 ORDER BY u.email",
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
        );
        let rows: Vec<Record> = sqlx::query_as(
            "SELECT u.id, u.email, u.display_name, u.is_active, r.key, r.label, u.created_at \
             FROM users u LEFT JOIN roles r ON r.id = u.role_id AND r.tenant_id = u.tenant_id \
             ORDER BY u.email",
        )
        .fetch_all(&mut **self)
        .await?;
        Ok(rows
            .into_iter()
            .map(
                |(id, email, display_name, is_active, role_key, role_label, created_at)| UserRow {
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
