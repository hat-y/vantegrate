//! RBAC storage (T9a, ADR-0002): the effective-capability query, role nodes with their closure
//! table, and the small write helpers the dev seed and the tests use to build fixtures. Like
//! every other module here it only runs on a [`TenantTx`], so RLS scopes each statement to the
//! request's tenant.
//!
//! Writes: the application role may write only the role tree (`roles`, `role_ancestors`: migration
//! 0007, T9b1); every other RBAC table is SELECT only for it. The remaining write helpers work as
//! the owner role (seed, tests) and become the building blocks of the CRUD routes (T9b2/T9c),
//! which add the DML grants they need.

use std::collections::HashMap;

use chrono::{DateTime, Utc};
use uuid::Uuid;
use vantegrate_core_types::grants::{
    Action, ActionMask, CapabilitySet, Grant, ResourceType, SETUP_KEY,
};

use crate::{StoreError, TenantTx, new_id};

/// Result of [`TenantTx::move_role`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MoveRole {
    Moved,
    /// The role or the new parent does not exist in this tenant.
    NotFound,
    /// The new parent is the role itself or one of its descendants; nothing was changed.
    WouldCycle,
}

/// Result of [`TenantTx::delete_role`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeleteRole {
    Deleted,
    NotFound,
    /// Other roles have it as their parent: deleting it would orphan them.
    HasChildren,
    /// Users are assigned to it: deleting it would silently clear their role.
    HasUsers,
}

/// One role node with the key of its parent, as listed by [`TenantTx::list_roles`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoleRow {
    pub key: String,
    pub label: String,
    pub parent_key: Option<String>,
    /// Distance to the root of its tree (0 = root), from the closure table.
    pub depth: i32,
}

type GrantRow = (String, String, i32);

fn grant_from_row((resource_type, resource_key, mask): GrantRow) -> Result<Grant, StoreError> {
    let invalid = || StoreError::InvalidGrant(format!("{resource_type}/{resource_key}/{mask}"));
    Ok(Grant {
        resource_type: ResourceType::from_db(&resource_type).ok_or_else(invalid)?,
        actions: ActionMask::from_db(mask).ok_or_else(invalid)?,
        resource_key,
    })
}

impl TenantTx {
    /// Effective capabilities of a user (S22, S23, S25, ADR-0002):
    ///
    /// `unexpired direct sets + sum over the user's unexpired groups of
    /// (union(grants of the group's sets) - grants of the group's muting sets)`, as one OR-ed
    /// `actions_mask` per `(resource_type, resource_key)`; resources whose mask ends up empty are
    /// absent. A muting set only subtracts inside its own group, so a permission muted in group A
    /// is still granted when it also comes from a direct set or from group B. Roles and profiles
    /// contribute nothing (no Management Access).
    ///
    /// Cost: ONE statement, one round trip. The user's unexpired groups are read through the
    /// `(user_id, ...)` unique index; from them index-driven joins reach components, grants and
    /// the group's single muting set (unique `(tenant_id, permission_set_group_id)` index), and a final `GROUP BY` runs
    /// over the user's own grants: work is proportional to the user's grants, not to the
    /// tenant's size.
    pub async fn effective_capabilities(
        &mut self,
        user_id: Uuid,
    ) -> Result<CapabilitySet, StoreError> {
        Ok(self
            .effective_capabilities_of(&[user_id])
            .await?
            .remove(&user_id)
            .unwrap_or_default())
    }

    /// [`effective_capabilities`](Self::effective_capabilities) for several users in ONE statement
    /// (same rules, same result per user: the single-user form is this with one id). Every id of
    /// `user_ids` is a key of the map; a user with no grants maps to an empty set.
    pub async fn effective_capabilities_of(
        &mut self,
        user_ids: &[Uuid],
    ) -> Result<HashMap<Uuid, CapabilitySet>, StoreError> {
        let rows: Vec<(Uuid, String, String, i32)> = sqlx::query_as(
            "WITH user_groups AS ( \
                 SELECT user_id, permission_set_group_id AS group_id \
                 FROM user_permission_set_groups \
                 WHERE user_id = ANY($1) AND (expiration_date IS NULL OR expiration_date > now()) \
             ), group_added AS ( \
                 SELECT ug.user_id, ug.group_id, g.resource_type, g.resource_key, \
                        bit_or(g.actions_mask) AS mask \
                 FROM user_groups ug \
                 JOIN permission_set_group_components c ON c.permission_set_group_id = ug.group_id \
                 JOIN permission_set_grants g ON g.permission_set_id = c.permission_set_id \
                 GROUP BY ug.user_id, ug.group_id, g.resource_type, g.resource_key \
             ), group_muted AS ( \
                 SELECT ug.user_id, ug.group_id, mg.resource_type, mg.resource_key, \
                        bit_or(mg.actions_mask) AS mask \
                 FROM user_groups ug \
                 JOIN muting_permission_sets m ON m.permission_set_group_id = ug.group_id \
                 JOIN muting_permission_set_grants mg ON mg.muting_permission_set_id = m.id \
                 GROUP BY ug.user_id, ug.group_id, mg.resource_type, mg.resource_key \
             ), granted AS ( \
                 SELECT ups.user_id, g.resource_type, g.resource_key, g.actions_mask AS mask \
                 FROM user_permission_sets ups \
                 JOIN permission_set_grants g ON g.permission_set_id = ups.permission_set_id \
                 WHERE ups.user_id = ANY($1) \
                   AND (ups.expiration_date IS NULL OR ups.expiration_date > now()) \
                 UNION ALL \
                 SELECT a.user_id, a.resource_type, a.resource_key, \
                        (a.mask & ~COALESCE(m.mask, 0)) AS mask \
                 FROM group_added a \
                 LEFT JOIN group_muted m USING (user_id, group_id, resource_type, resource_key) \
             ) \
             SELECT user_id, resource_type, resource_key, bit_or(mask)::int4 AS actions_mask \
             FROM granted GROUP BY user_id, resource_type, resource_key \
             HAVING bit_or(mask) <> 0",
        )
        .bind(user_ids)
        .fetch_all(&mut **self)
        .await?;
        let mut grants: HashMap<Uuid, Vec<Grant>> =
            user_ids.iter().map(|id| (*id, Vec::new())).collect();
        for (user_id, resource_type, resource_key, mask) in rows {
            grants.entry(user_id).or_default().push(grant_from_row((
                resource_type,
                resource_key,
                mask,
            ))?);
        }
        Ok(grants
            .into_iter()
            .map(|(id, g)| (id, CapabilitySet::from_grants(g)))
            .collect())
    }

    /// Last-administrator guard (S26, T22, T9c), step 1 of 2: call it FIRST in every write that can
    /// remove `setup:manage` (before any row lock). Takes the per-tenant advisory lock
    /// `setup-manager:<tenant>` (released at commit/rollback) and returns how many ACTIVE users
    /// hold `setup:manage` through a non-expiring assignment right now. Taking the lock first,
    /// uniformly, keeps a lock order no writer can invert: guarded writes queue on the advisory
    /// lock before they hold any row lock, unguarded writes never wait for it.
    pub async fn lock_setup_managers(&mut self) -> Result<i64, StoreError> {
        sqlx::query(
            "SELECT pg_advisory_xact_lock(hashtextextended('setup-manager:' || $1::text, 0))",
        )
        .bind(self.tenant_id.to_string())
        .execute(&mut **self)
        .await?;
        self.count_setup_managers().await
    }

    /// Step 2 of 2: after applying the write, inside the same [`TenantTx`] and before commit.
    /// `before` is what [`Self::lock_setup_managers`] returned. `false` (the caller drops the
    /// transaction = rollback and answers 409 `LAST_SETUP_MANAGER`) only when the write took the
    /// tenant from having a permanent manager to having none: a write that does not reduce the
    /// permanent managers below one is never refused, so a tenant that only has expiring
    /// managers can still do unrelated writes (L53).
    ///
    /// Same rules as [`Self::effective_capabilities`] (direct sets, plus each group's components
    /// minus that group's muting set, bitwise per group), except that only assignments without an
    /// expiration date count: an assignment with any expiration date, even a future one, will
    /// lapse on its own (L52). Inactive users never count.
    pub async fn ensure_setup_manager_remains(&mut self, before: i64) -> Result<bool, StoreError> {
        Ok(before == 0 || self.count_setup_managers().await? > 0)
    }

    async fn count_setup_managers(&mut self) -> Result<i64, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT count(*) FROM users u WHERE u.tenant_id = $4 AND u.is_active AND ( \
                     EXISTS ( \
                         SELECT 1 FROM user_permission_sets ups \
                         JOIN permission_set_grants g ON g.permission_set_id = ups.permission_set_id \
                         WHERE ups.user_id = u.id \
                           AND ups.expiration_date IS NULL \
                           AND g.resource_type = $1 AND g.resource_key = $2 \
                           AND (g.actions_mask & $3) <> 0) \
                     OR EXISTS ( \
                         SELECT 1 FROM user_permission_set_groups ug \
                         WHERE ug.user_id = u.id \
                           AND ug.expiration_date IS NULL \
                           AND ((COALESCE((SELECT bit_or(g.actions_mask) \
                                   FROM permission_set_group_components c \
                                   JOIN permission_set_grants g ON g.permission_set_id = c.permission_set_id \
                                   WHERE c.permission_set_group_id = ug.permission_set_group_id \
                                     AND g.resource_type = $1 AND g.resource_key = $2), 0) \
                                & ~COALESCE((SELECT bit_or(mg.actions_mask) \
                                   FROM muting_permission_sets m \
                                   JOIN muting_permission_set_grants mg ON mg.muting_permission_set_id = m.id \
                                   WHERE m.permission_set_group_id = ug.permission_set_group_id \
                                     AND mg.resource_type = $1 AND mg.resource_key = $2), 0)) \
                                & $3) <> 0))",
        )
        .bind(ResourceType::Setup.as_str())
        .bind(SETUP_KEY)
        .bind(ActionMask::of(&[Action::Manage]).to_db())
        .bind(self.tenant_id)
        .fetch_one(&mut **self)
        .await?)
    }

    /// The key of the user's role node, `None` without a role (or without such a user).
    pub async fn find_user_role_key(
        &mut self,
        user_id: Uuid,
    ) -> Result<Option<String>, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT r.key FROM users u \
             JOIN roles r ON r.id = u.role_id AND r.tenant_id = u.tenant_id WHERE u.id = $1",
        )
        .bind(user_id)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Every role of the tenant ordered by `(depth, key)`, so parents come before children and
    /// siblings are sorted by key.
    pub async fn list_roles(&mut self) -> Result<Vec<RoleRow>, StoreError> {
        let rows: Vec<(String, String, Option<String>, i32)> = sqlx::query_as(
            "SELECT r.key, r.label, p.key, \
                    COALESCE((SELECT max(a.depth) FROM role_ancestors a WHERE a.role_id = r.id), 0) AS depth \
             FROM roles r LEFT JOIN roles p ON p.id = r.parent_role_id AND p.tenant_id = r.tenant_id \
             ORDER BY depth, r.key",
        )
        .fetch_all(&mut **self)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(key, label, parent_key, depth)| RoleRow {
                key,
                label,
                parent_key,
                depth,
            })
            .collect())
    }

    /// One role with its parent's key.
    pub async fn find_role(&mut self, key: &str) -> Result<Option<RoleRow>, StoreError> {
        let row: Option<(String, String, Option<String>)> = sqlx::query_as(
            "SELECT r.key, r.label, p.key FROM roles r \
             LEFT JOIN roles p ON p.id = r.parent_role_id AND p.tenant_id = r.tenant_id \
             WHERE r.key = $1",
        )
        .bind(key)
        .fetch_optional(&mut **self)
        .await?;
        Ok(row.map(|(key, label, parent_key)| RoleRow {
            key,
            label,
            parent_key,
            depth: 0,
        }))
    }

    /// Changes the display label. `false` when the role does not exist here.
    pub async fn rename_role(&mut self, key: &str, label: &str) -> Result<bool, StoreError> {
        Ok(
            sqlx::query("UPDATE roles SET label = $2, updated_at = now() WHERE key = $1")
                .bind(key)
                .bind(label)
                .execute(&mut **self)
                .await?
                .rows_affected()
                == 1,
        )
    }

    /// Deletes a leaf role nobody is assigned to; the closure rows go with it (`ON DELETE
    /// CASCADE`). Refuses (nothing changed) when it has child roles or users: the hierarchy is
    /// never orphaned and no user silently loses a role. Takes the per-tenant role lock like
    /// `insert_role`/`move_role`, and locks the role row before the user check, so a concurrent
    /// assignment (whose foreign-key check needs a share lock on that row) either committed
    /// before the check or fails after the delete.
    /// Deletes the role. The sharing rules that target it go with it (FK cascade); each one gets a
    /// `delete` audit row by `actor` first (T24). The role row is locked, so no new rule can
    /// target it before the delete.
    pub async fn delete_role(&mut self, key: &str, actor: Uuid) -> Result<DeleteRole, StoreError> {
        self.lock_roles().await?;
        let id: Option<Uuid> = sqlx::query_scalar("SELECT id FROM roles WHERE key = $1 FOR UPDATE")
            .bind(key)
            .fetch_optional(&mut **self)
            .await?;
        let Some(id) = id else {
            return Ok(DeleteRole::NotFound);
        };
        let has_children: bool =
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM roles WHERE parent_role_id = $1)")
                .bind(id)
                .fetch_one(&mut **self)
                .await?;
        if has_children {
            return Ok(DeleteRole::HasChildren);
        }
        let has_users: bool =
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM users WHERE role_id = $1)")
                .bind(id)
                .fetch_one(&mut **self)
                .await?;
        if has_users {
            return Ok(DeleteRole::HasUsers);
        }
        self.audit_rules_targeting_role(id, actor).await?;
        sqlx::query("DELETE FROM roles WHERE id = $1")
            .bind(id)
            .execute(&mut **self)
            .await?;
        Ok(DeleteRole::Deleted)
    }

    /// The per-tenant lock every writer of the role tree takes first.
    async fn lock_roles(&mut self) -> Result<(), StoreError> {
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended('role-move:' || $1::text, 0))")
            .bind(self.tenant_id.to_string())
            .execute(&mut **self)
            .await?;
        Ok(())
    }

    pub async fn find_role_id_by_key(&mut self, key: &str) -> Result<Option<Uuid>, StoreError> {
        Ok(sqlx::query_scalar("SELECT id FROM roles WHERE key = $1")
            .bind(key)
            .fetch_optional(&mut **self)
            .await?)
    }

    /// Creates a role node under `parent` (a root when `None`) and its closure rows. `None` when
    /// the key already exists in the tenant (nothing written). A parent that is not a role of
    /// this tenant is a foreign-key error.
    ///
    /// The closure is maintained here, in the same transaction as the `roles` change, rather
    /// than by a trigger: the rule (new node = its own row at depth 0 plus the parent's ancestors
    /// at depth + 1; a move rewrites the subtree) is plain SQL that is unit-testable and visible
    /// at the call site, no `SECURITY DEFINER` function is needed (a trigger running as the app
    /// role would need write grants on the closure table, one running as the owner needs
    /// `SECURITY DEFINER` hardening), and the schema itself still rejects malformed rows
    /// (same-tenant composite FKs, `depth = 0 <=> role = ancestor`). The price: every writer must
    /// go through these two functions; the `rbac_engine` test compares the closure with a
    /// recursive walk of `parent_role_id` to catch drift.
    pub async fn insert_role(
        &mut self,
        key: &str,
        label: &str,
        parent: Option<Uuid>,
    ) -> Result<Option<Uuid>, StoreError> {
        let tenant_id = self.tenant_id;
        // Same per-tenant lock as `move_role`: the new role copies its parent's closure rows, so a
        // concurrent move of an ancestor must not commit in between (the move could not see the
        // uncommitted child and the child would keep stale ancestors). Each statement after the lock
        // runs with a fresh READ COMMITTED snapshot, so it sees every move committed before it.
        self.lock_roles().await?;
        let id = new_id();
        let inserted: Option<Uuid> = sqlx::query_scalar(
            "INSERT INTO roles (id, tenant_id, key, label, parent_role_id) \
             VALUES ($1, $2, $3, $4, $5) ON CONFLICT (tenant_id, key) DO NOTHING RETURNING id",
        )
        .bind(id)
        .bind(tenant_id)
        .bind(key)
        .bind(label)
        .bind(parent)
        .fetch_optional(&mut **self)
        .await?;
        let Some(id) = inserted else {
            return Ok(None);
        };
        sqlx::query(
            "INSERT INTO role_ancestors (tenant_id, role_id, ancestor_id, depth) \
             VALUES ($1, $2, $2, 0) \
             UNION ALL \
             SELECT $1, $2, ancestor_id, depth + 1 FROM role_ancestors WHERE role_id = $3",
        )
        .bind(tenant_id)
        .bind(id)
        .bind(parent)
        .execute(&mut **self)
        .await?;
        Ok(Some(id))
    }

    /// Re-parents a role (and with it its whole subtree) and rewrites the affected closure rows.
    /// Role moves of one tenant are serialized with a transaction-scoped advisory lock so two
    /// concurrent moves cannot each pass the cycle check and together create a cycle.
    pub async fn move_role(
        &mut self,
        role_id: Uuid,
        new_parent: Option<Uuid>,
    ) -> Result<MoveRole, StoreError> {
        let tenant_id = self.tenant_id;
        self.lock_roles().await?;
        let role_exists: Option<Uuid> = sqlx::query_scalar("SELECT id FROM roles WHERE id = $1")
            .bind(role_id)
            .fetch_optional(&mut **self)
            .await?;
        if role_exists.is_none() {
            return Ok(MoveRole::NotFound);
        }
        if let Some(parent) = new_parent {
            let parent_exists: Option<Uuid> =
                sqlx::query_scalar("SELECT id FROM roles WHERE id = $1")
                    .bind(parent)
                    .fetch_optional(&mut **self)
                    .await?;
            if parent_exists.is_none() {
                return Ok(MoveRole::NotFound);
            }
            let cycle: Option<i32> = sqlx::query_scalar(
                "SELECT 1 FROM role_ancestors WHERE role_id = $1 AND ancestor_id = $2",
            )
            .bind(parent)
            .bind(role_id)
            .fetch_optional(&mut **self)
            .await?;
            if cycle.is_some() {
                return Ok(MoveRole::WouldCycle);
            }
        }
        sqlx::query("UPDATE roles SET parent_role_id = $2, updated_at = now() WHERE id = $1")
            .bind(role_id)
            .bind(new_parent)
            .execute(&mut **self)
            .await?;
        // Drop every (descendant, ancestor-above-the-moved-role) pair, then add the new ones.
        sqlx::query(
            "DELETE FROM role_ancestors \
             WHERE role_id IN (SELECT role_id FROM role_ancestors WHERE ancestor_id = $1) \
               AND ancestor_id NOT IN (SELECT role_id FROM role_ancestors WHERE ancestor_id = $1)",
        )
        .bind(role_id)
        .execute(&mut **self)
        .await?;
        if let Some(parent) = new_parent {
            sqlx::query(
                "INSERT INTO role_ancestors (tenant_id, role_id, ancestor_id, depth) \
                 SELECT $3, sub.role_id, anc.ancestor_id, anc.depth + sub.depth + 1 \
                 FROM role_ancestors anc CROSS JOIN role_ancestors sub \
                 WHERE anc.role_id = $2 AND sub.ancestor_id = $1",
            )
            .bind(role_id)
            .bind(parent)
            .bind(tenant_id)
            .execute(&mut **self)
            .await?;
        }
        Ok(MoveRole::Moved)
    }

    /// Sets (or clears) the user's role node. `false` when the user does not exist here.
    pub async fn set_user_role(
        &mut self,
        user_id: Uuid,
        role_id: Option<Uuid>,
    ) -> Result<bool, StoreError> {
        Ok(
            sqlx::query("UPDATE users SET role_id = $2, updated_at = now() WHERE id = $1")
                .bind(user_id)
                .bind(role_id)
                .execute(&mut **self)
                .await?
                .rows_affected()
                == 1,
        )
    }

    /// Creates the profile (default app + session policy only, S24) or updates it by slug.
    pub async fn upsert_profile(
        &mut self,
        slug: &str,
        label: &str,
        default_app_slug: Option<&str>,
    ) -> Result<Uuid, StoreError> {
        let tenant_id = self.tenant_id;
        Ok(sqlx::query_scalar(
            "INSERT INTO profiles (id, tenant_id, slug, label, default_app_slug) \
             VALUES ($1, $2, $3, $4, $5) \
             ON CONFLICT (tenant_id, slug) DO UPDATE \
               SET label = EXCLUDED.label, default_app_slug = EXCLUDED.default_app_slug, updated_at = now() \
             RETURNING id",
        )
        .bind(new_id())
        .bind(tenant_id)
        .bind(slug)
        .bind(label)
        .bind(default_app_slug)
        .fetch_one(&mut **self)
        .await?)
    }

    /// Sets (or clears) the user's profile. `false` when the user does not exist here.
    pub async fn set_user_profile(
        &mut self,
        user_id: Uuid,
        profile_id: Option<Uuid>,
    ) -> Result<bool, StoreError> {
        Ok(
            sqlx::query("UPDATE users SET profile_id = $2, updated_at = now() WHERE id = $1")
                .bind(user_id)
                .bind(profile_id)
                .execute(&mut **self)
                .await?
                .rows_affected()
                == 1,
        )
    }

    /// Creates the permission set or, when the key exists, updates its label/description.
    pub async fn upsert_permission_set(
        &mut self,
        key: &str,
        label: &str,
        description: &str,
    ) -> Result<Uuid, StoreError> {
        self.upsert_named("permission_sets", key, label, description, None)
            .await
    }

    /// Marks the set as managed (or not) from the repository; only `provision` calls it.
    pub async fn set_permission_set_managed(
        &mut self,
        permission_set_id: Uuid,
        managed: bool,
    ) -> Result<(), StoreError> {
        sqlx::query("UPDATE permission_sets SET managed_by_repo = $2 WHERE id = $1 AND managed_by_repo <> $2")
            .bind(permission_set_id)
            .bind(managed)
            .execute(&mut **self)
            .await?;
        Ok(())
    }

    /// Makes the grants of the set exactly `desired`: rows of resources not in it are deleted and
    /// the others get the desired actions (insert missing, delete extra).
    pub async fn sync_permission_set_grants(
        &mut self,
        permission_set_id: Uuid,
        desired: &[Grant],
    ) -> Result<(), StoreError> {
        let keep_types: Vec<&str> = desired.iter().map(|g| g.resource_type.as_str()).collect();
        let keep_keys: Vec<&str> = desired.iter().map(|g| g.resource_key.as_str()).collect();
        sqlx::query(
            "DELETE FROM permission_set_grants WHERE permission_set_id = $1 AND (resource_type, resource_key) \
             NOT IN (SELECT t, k FROM unnest($2::text[], $3::text[]) AS x(t, k))",
        )
        .bind(permission_set_id)
        .bind(&keep_types)
        .bind(&keep_keys)
        .execute(&mut **self)
        .await?;
        for g in desired {
            self.upsert_permission_set_grant(permission_set_id, g)
                .await?;
        }
        Ok(())
    }

    pub async fn upsert_permission_set_group(
        &mut self,
        key: &str,
        label: &str,
        description: &str,
    ) -> Result<Uuid, StoreError> {
        self.upsert_named("permission_set_groups", key, label, description, None)
            .await
    }

    /// A muting set always belongs to one group (S22).
    pub async fn upsert_muting_permission_set(
        &mut self,
        group_id: Uuid,
        key: &str,
        label: &str,
    ) -> Result<Uuid, StoreError> {
        self.upsert_named("muting_permission_sets", key, label, "", Some(group_id))
            .await
    }

    async fn upsert_named(
        &mut self,
        table: &'static str,
        key: &str,
        label: &str,
        description: &str,
        group_id: Option<Uuid>,
    ) -> Result<Uuid, StoreError> {
        let tenant_id = self.tenant_id;
        // `table` is one of this module's own literals, never user input.
        let sql = if group_id.is_some() {
            format!(
                "INSERT INTO {table} (id, tenant_id, key, label, description, permission_set_group_id) \
                 VALUES ($1, $2, $3, $4, $5, $6) \
                 ON CONFLICT (tenant_id, key) DO UPDATE SET label = EXCLUDED.label, updated_at = now() \
                 RETURNING id"
            )
        } else {
            format!(
                "INSERT INTO {table} (id, tenant_id, key, label, description) \
                 VALUES ($1, $2, $3, $4, $5) \
                 ON CONFLICT (tenant_id, key) DO UPDATE \
                   SET label = EXCLUDED.label, description = EXCLUDED.description, updated_at = now() \
                 RETURNING id"
            )
        };
        let q = sqlx::query_scalar(&sql)
            .bind(new_id())
            .bind(tenant_id)
            .bind(key)
            .bind(label)
            .bind(description);
        let q = if let Some(g) = group_id { q.bind(g) } else { q };
        Ok(q.fetch_one(&mut **self).await?)
    }

    /// Sets the actions of one resource in a permission set (replaces the previous mask).
    pub async fn upsert_permission_set_grant(
        &mut self,
        permission_set_id: Uuid,
        grant: &Grant,
    ) -> Result<(), StoreError> {
        self.upsert_grant(
            "permission_set_grants",
            "permission_set_id",
            permission_set_id,
            grant,
        )
        .await
    }

    pub async fn upsert_muting_grant(
        &mut self,
        muting_set_id: Uuid,
        grant: &Grant,
    ) -> Result<(), StoreError> {
        self.upsert_grant(
            "muting_permission_set_grants",
            "muting_permission_set_id",
            muting_set_id,
            grant,
        )
        .await
    }

    async fn upsert_grant(
        &mut self,
        table: &'static str,
        parent_column: &'static str,
        parent_id: Uuid,
        grant: &Grant,
    ) -> Result<(), StoreError> {
        let tenant_id = self.tenant_id;
        sqlx::query(&format!(
            "INSERT INTO {table} (id, tenant_id, {parent_column}, resource_type, resource_key, actions_mask) \
             VALUES ($1, $2, $3, $4, $5, $6) \
             ON CONFLICT ({parent_column}, resource_type, resource_key) \
             DO UPDATE SET actions_mask = EXCLUDED.actions_mask"
        ))
        .bind(new_id())
        .bind(tenant_id)
        .bind(parent_id)
        .bind(grant.resource_type.as_str())
        .bind(&grant.resource_key)
        .bind(grant.actions.to_db())
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    pub async fn add_group_component(
        &mut self,
        group_id: Uuid,
        permission_set_id: Uuid,
    ) -> Result<(), StoreError> {
        let tenant_id = self.tenant_id;
        sqlx::query(
            "INSERT INTO permission_set_group_components \
               (id, tenant_id, permission_set_group_id, permission_set_id) \
             VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
        )
        .bind(new_id())
        .bind(tenant_id)
        .bind(group_id)
        .bind(permission_set_id)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Assigns a set to a user (re-assigning updates the expiration).
    pub async fn assign_permission_set(
        &mut self,
        user_id: Uuid,
        permission_set_id: Uuid,
        expiration_date: Option<DateTime<Utc>>,
    ) -> Result<(), StoreError> {
        let tenant_id = self.tenant_id;
        sqlx::query(
            "INSERT INTO user_permission_sets (id, tenant_id, user_id, permission_set_id, expiration_date) \
             VALUES ($1, $2, $3, $4, $5) \
             ON CONFLICT (user_id, permission_set_id) DO UPDATE SET expiration_date = EXCLUDED.expiration_date",
        )
        .bind(new_id())
        .bind(tenant_id)
        .bind(user_id)
        .bind(permission_set_id)
        .bind(expiration_date)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Assigns a group to a user (re-assigning updates the expiration, like direct sets).
    pub async fn assign_permission_set_group(
        &mut self,
        user_id: Uuid,
        group_id: Uuid,
        expiration_date: Option<DateTime<Utc>>,
    ) -> Result<(), StoreError> {
        let tenant_id = self.tenant_id;
        sqlx::query(
            "INSERT INTO user_permission_set_groups \
               (id, tenant_id, user_id, permission_set_group_id, expiration_date) \
             VALUES ($1, $2, $3, $4, $5) \
             ON CONFLICT (user_id, permission_set_group_id) \
             DO UPDATE SET expiration_date = EXCLUDED.expiration_date",
        )
        .bind(new_id())
        .bind(tenant_id)
        .bind(user_id)
        .bind(group_id)
        .bind(expiration_date)
        .execute(&mut **self)
        .await?;
        Ok(())
    }
}
