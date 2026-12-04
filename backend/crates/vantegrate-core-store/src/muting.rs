//! Muting permission sets (T9c2, S22, S25): the SQL behind `/api/v1/muting-permission-sets`.
//! Runs only on a [`TenantTx`] (RLS scopes every statement). A muting set belongs to one group
//! (`UNIQUE (tenant_id, permission_set_group_id)`: at most one per group) and its `mutes` are
//! stored like set grants (S21). Migration 0010 grants the app role exactly these writes.

use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use uuid::Uuid;
use vantegrate_core_types::grants::Grant;

use crate::permission_sets::grant_of;
use crate::{StoreError, TenantTx, new_id};

#[derive(Debug, Clone)]
pub struct MutingSetRow {
    pub id: Uuid,
    pub key: String,
    pub label: String,
    /// Empty when none (the column is `NOT NULL DEFAULT ''`).
    pub description: String,
    pub group_id: Uuid,
    pub group_key: String,
    pub mutes: Vec<Grant>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

pub struct NewMutingSet<'a> {
    pub key: &'a str,
    pub label: &'a str,
    pub description: &'a str,
    pub group_id: Uuid,
    pub mutes: &'a [Grant],
}

/// What [`TenantTx::update_muting_set`] changes; `None` leaves a column as it is.
pub struct MutingSetChanges<'a> {
    pub label: Option<&'a str>,
    pub description: Option<&'a str>,
    pub mutes: Option<&'a [Grant]>,
}

/// Why [`TenantTx::create_muting_set`] wrote nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CreateMuting {
    Created,
    KeyTaken,
    GroupHasOne,
}

const MUTING_SELECT: &str = "SELECT m.id, m.key, m.label, m.description, m.permission_set_group_id, \
        g.key, m.created_at, m.updated_at \
     FROM muting_permission_sets m \
     JOIN permission_set_groups g ON g.id = m.permission_set_group_id AND g.tenant_id = m.tenant_id";

type MutingRecord = (
    Uuid,
    String,
    String,
    String,
    Uuid,
    String,
    DateTime<Utc>,
    DateTime<Utc>,
);

fn row_of(r: MutingRecord, mutes: Vec<Grant>) -> MutingSetRow {
    let (id, key, label, description, group_id, group_key, created_at, updated_at) = r;
    MutingSetRow {
        id,
        key,
        label,
        description,
        group_id,
        group_key,
        mutes,
        created_at,
        updated_at,
    }
}

impl TenantTx {
    /// Muting sets ordered by key, optionally only the one of the group `group_id`.
    pub async fn list_muting_sets(
        &mut self,
        group_id: Option<Uuid>,
    ) -> Result<Vec<MutingSetRow>, StoreError> {
        let sets: Vec<MutingRecord> = sqlx::query_as(&format!(
            "{MUTING_SELECT} WHERE ($1::uuid IS NULL OR m.permission_set_group_id = $1) ORDER BY m.key"
        ))
        .bind(group_id)
        .fetch_all(&mut **self)
        .await?;
        let grants: Vec<(Uuid, String, String, i32)> = sqlx::query_as(
            "SELECT muting_permission_set_id, resource_type, resource_key, actions_mask \
             FROM muting_permission_set_grants",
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
                let mutes = by_set.remove(&r.0).unwrap_or_default();
                row_of(r, mutes)
            })
            .collect())
    }

    pub async fn find_muting_set(&mut self, key: &str) -> Result<Option<MutingSetRow>, StoreError> {
        let record: Option<MutingRecord> =
            sqlx::query_as(&format!("{MUTING_SELECT} WHERE m.key = $1"))
                .bind(key)
                .fetch_optional(&mut **self)
                .await?;
        let Some(record) = record else {
            return Ok(None);
        };
        let rows: Vec<(String, String, i32)> = sqlx::query_as(
            "SELECT resource_type, resource_key, actions_mask FROM muting_permission_set_grants \
             WHERE muting_permission_set_id = $1",
        )
        .bind(record.0)
        .fetch_all(&mut **self)
        .await?;
        let mutes = rows.into_iter().map(grant_of).collect::<Result<_, _>>()?;
        Ok(Some(row_of(record, mutes)))
    }

    /// What the group's component sets grant (the most a muting set of the group can remove).
    pub async fn group_component_grants(
        &mut self,
        group_id: Uuid,
    ) -> Result<Vec<Grant>, StoreError> {
        let rows: Vec<(String, String, i32)> = sqlx::query_as(
            "SELECT g.resource_type, g.resource_key, g.actions_mask \
             FROM permission_set_group_components c \
             JOIN permission_set_grants g ON g.permission_set_id = c.permission_set_id AND g.tenant_id = c.tenant_id \
             WHERE c.permission_set_group_id = $1",
        )
        .bind(group_id)
        .fetch_all(&mut **self)
        .await?;
        rows.into_iter().map(grant_of).collect()
    }

    /// Creates the muting set with its mutes. Nothing is written when the key is taken or the
    /// group already has its one muting set.
    pub async fn create_muting_set(
        &mut self,
        new: &NewMutingSet<'_>,
    ) -> Result<CreateMuting, StoreError> {
        let id = new_id();
        let inserted: Option<Uuid> = sqlx::query_scalar(
            "INSERT INTO muting_permission_sets (id, tenant_id, permission_set_group_id, key, label, description) \
             VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING id",
        )
        .bind(id)
        .bind(self.tenant_id)
        .bind(new.group_id)
        .bind(new.key)
        .bind(new.label)
        .bind(new.description)
        .fetch_optional(&mut **self)
        .await?;
        if inserted.is_none() {
            let taken: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM muting_permission_sets WHERE key = $1)",
            )
            .bind(new.key)
            .fetch_one(&mut **self)
            .await?;
            return Ok(if taken {
                CreateMuting::KeyTaken
            } else {
                CreateMuting::GroupHasOne
            });
        }
        self.insert_mutes(id, new.mutes).await?;
        Ok(CreateMuting::Created)
    }

    /// Applies the changes. `false` when the muting set does not exist. The row is locked
    /// first, so a concurrent delete either finishes before or waits for this commit.
    pub async fn update_muting_set(
        &mut self,
        key: &str,
        changes: &MutingSetChanges<'_>,
    ) -> Result<bool, StoreError> {
        let id: Option<Uuid> =
            sqlx::query_scalar("SELECT id FROM muting_permission_sets WHERE key = $1 FOR UPDATE")
                .bind(key)
                .fetch_optional(&mut **self)
                .await?;
        let Some(id) = id else {
            return Ok(false);
        };
        sqlx::query(
            "UPDATE muting_permission_sets SET label = COALESCE($2, label), \
                    description = COALESCE($3, description), updated_at = now() WHERE id = $1",
        )
        .bind(id)
        .bind(changes.label)
        .bind(changes.description)
        .execute(&mut **self)
        .await?;
        if let Some(mutes) = changes.mutes {
            sqlx::query(
                "DELETE FROM muting_permission_set_grants WHERE muting_permission_set_id = $1",
            )
            .bind(id)
            .execute(&mut **self)
            .await?;
            self.insert_mutes(id, mutes).await?;
        }
        Ok(true)
    }

    /// Deletes the muting set and its mutes (cascade). `false` when it does not exist.
    pub async fn delete_muting_set(&mut self, key: &str) -> Result<bool, StoreError> {
        Ok(
            sqlx::query("DELETE FROM muting_permission_sets WHERE key = $1")
                .bind(key)
                .execute(&mut **self)
                .await?
                .rows_affected()
                == 1,
        )
    }

    /// One row per `(resource_type, resource_key)`: the actions of repeated resources are OR-ed.
    async fn insert_mutes(&mut self, set_id: Uuid, mutes: &[Grant]) -> Result<(), StoreError> {
        let mut merged: BTreeMap<(&str, &str), i32> = BTreeMap::new();
        for g in mutes {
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
            "INSERT INTO muting_permission_set_grants \
               (id, tenant_id, muting_permission_set_id, resource_type, resource_key, actions_mask) \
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
}
