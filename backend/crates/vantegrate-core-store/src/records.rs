//! Records of object definitions (T10b): the SQL behind `/api/v1/objects/:apiName/records` and the
//! single record-visibility function. Runs only on a [`TenantTx`] (RLS scopes every statement).
//! `data` travels as jsonb text (`::text` / `::text::jsonb`). Records are never deleted (soft
//! `deleted_at`); every write is audited by the caller through [`TenantTx::insert_audit`].

use chrono::{DateTime, Utc};
use serde_json::{Map, Value};
use uuid::Uuid;
use vantegrate_core_metadata::field_types::FieldKind;
use vantegrate_core_metadata::records::RecordField;
use vantegrate_core_types::custom_objects::RecordDto;
use vantegrate_core_types::grants::{Action, CapabilitySet, ResourceType};

use crate::custom_objects::{ObjectRow, iso};
use crate::{StoreError, TenantTx, new_id};

/// Reading or changing a record (decides which bypass capability applies).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccessMode {
    Read,
    Write,
}

/// Which records of an object a user may reach (S24).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Visibility {
    /// Every record of the object.
    All,
    /// Only the records this user owns.
    OwnedBy(Uuid),
}

/// THE record-visibility function (S24, ADR-0001 D29): every record read or write goes through
/// it, so T9d (OWD per object, role hierarchy, shares, sharing rules) replaces this body and
/// the call sites stay as they are.
///
/// Stub until T9d: the default is private (owner only); `view_all` on the object reads every
/// record, `modify_all` reads and writes every record (Salesforce: `modify_all` implies
/// `view_all`); `view_all` alone never writes. The capabilities are checked by the caller before
/// (`read`, `edit`, ...): this only decides WHICH records.
pub fn record_visibility_predicate(
    user_id: Uuid,
    capabilities: &CapabilitySet,
    object: &ObjectRow,
    mode: AccessMode,
) -> Visibility {
    let has =
        |action| capabilities.allows(ResourceType::Object, &object.permission_resource, action);
    let bypass = match mode {
        AccessMode::Read => has(Action::ViewAll) || has(Action::ModifyAll),
        AccessMode::Write => has(Action::ModifyAll),
    };
    if bypass {
        Visibility::All
    } else {
        Visibility::OwnedBy(user_id)
    }
}

impl Visibility {
    /// The owner filter to bind (`$n::uuid IS NULL OR owner_id = $n`): `None` = no filter.
    fn owner(self) -> Option<Uuid> {
        match self {
            Visibility::All => None,
            Visibility::OwnedBy(user) => Some(user),
        }
    }
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct RecordRow {
    pub id: Uuid,
    pub object_id: Uuid,
    data: String,
    pub owner_id: Option<Uuid>,
    pub created_by: Option<Uuid>,
    pub last_modified_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
}

impl RecordRow {
    /// The stored data (always a JSON object).
    pub fn data(&self) -> Map<String, Value> {
        match serde_json::from_str(&self.data) {
            Ok(Value::Object(map)) => map,
            _ => Map::new(),
        }
    }

    /// The wire form; `data` is passed in so the caller can narrow it (projection, FLS).
    pub fn dto(&self, data: Map<String, Value>) -> RecordDto {
        RecordDto {
            id: self.id.to_string(),
            object_id: self.object_id.to_string(),
            data: Value::Object(data),
            created_at: iso(self.created_at),
            updated_at: iso(self.updated_at),
            deleted_at: self.deleted_at.map(iso),
            owner_id: self.owner_id.map(|u| u.to_string()),
            last_modified_by: self.last_modified_by.map(|u| u.to_string()),
        }
    }
}

const RECORD_COLS: &str = "id, object_id, data::text AS data, owner_id, created_by, \
     last_modified_by, created_at, updated_at, deleted_at";

impl TenantTx {
    /// The ACTIVE fields of the object as the record rules need them (display order, then name).
    pub async fn record_fields(&mut self, object_id: Uuid) -> Result<Vec<RecordField>, StoreError> {
        let mut out = Vec::new();
        for f in self.list_fields(object_id).await? {
            // A stored kind the code does not know cannot be validated: skip rather than guess.
            let Some(kind) = FieldKind::parse(&f.kind) else {
                continue;
            };
            if f.is_active {
                out.push(RecordField {
                    api_name: f.api_name.clone(),
                    kind,
                    required: f.required,
                    is_unique: f.is_unique,
                    default_value: f.default_value(),
                    config: f.config(),
                });
            }
        }
        Ok(out)
    }

    /// A record of the object that `visibility` allows; `include_deleted` also finds soft-deleted
    /// ones. `lock` takes `FOR UPDATE`. `None` for a missing and an invisible record alike (the
    /// caller answers the same 404: no enumeration).
    pub async fn find_record(
        &mut self,
        object_id: Uuid,
        id: Uuid,
        visibility: Visibility,
        include_deleted: bool,
        lock: bool,
    ) -> Result<Option<RecordRow>, StoreError> {
        let lock = if lock { " FOR UPDATE" } else { "" };
        Ok(sqlx::query_as(&format!(
            "SELECT {RECORD_COLS} FROM custom_object_records \
             WHERE object_id = $1 AND id = $2 AND ($3 OR deleted_at IS NULL) \
             AND ($4::uuid IS NULL OR owner_id = $4){lock}"
        ))
        .bind(object_id)
        .bind(id)
        .bind(include_deleted)
        .bind(visibility.owner())
        .fetch_optional(&mut **self)
        .await?)
    }

    /// A new record owned and created by `user`.
    pub async fn insert_record(
        &mut self,
        object_id: Uuid,
        data: &Map<String, Value>,
        user: Uuid,
    ) -> Result<RecordRow, StoreError> {
        Ok(sqlx::query_as(&format!(
            "INSERT INTO custom_object_records \
             (id, tenant_id, object_id, data, owner_id, created_by, last_modified_by) \
             VALUES ($1, $2, $3, $4::text::jsonb, $5, $5, $5) RETURNING {RECORD_COLS}"
        ))
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(object_id)
        .bind(Value::Object(data.clone()).to_string())
        .bind(user)
        .fetch_one(&mut **self)
        .await?)
    }

    /// Replaces the data of a record (the caller holds its row lock) on behalf of `user`.
    pub async fn update_record_data(
        &mut self,
        id: Uuid,
        data: &Map<String, Value>,
        user: Uuid,
    ) -> Result<RecordRow, StoreError> {
        Ok(sqlx::query_as(&format!(
            "UPDATE custom_object_records SET data = $2::text::jsonb, last_modified_by = $3, \
             updated_at = now() WHERE id = $1 RETURNING {RECORD_COLS}"
        ))
        .bind(id)
        .bind(Value::Object(data.clone()).to_string())
        .bind(user)
        .fetch_one(&mut **self)
        .await?)
    }

    /// Soft-deletes (`deleted = true`; the last editor stays) or restores (the restoring `user`
    /// becomes the last editor) a record whose row lock the caller holds.
    pub async fn set_record_deleted(
        &mut self,
        id: Uuid,
        deleted: bool,
        user: Uuid,
    ) -> Result<RecordRow, StoreError> {
        Ok(sqlx::query_as(&format!(
            "UPDATE custom_object_records SET \
             deleted_at = CASE WHEN $2 THEN now() ELSE NULL END, \
             last_modified_by = CASE WHEN $2 THEN last_modified_by ELSE $3 END, \
             updated_at = now() WHERE id = $1 RETURNING {RECORD_COLS}"
        ))
        .bind(id)
        .bind(deleted)
        .bind(user)
        .fetch_one(&mut **self)
        .await?)
    }

    /// Serializes writers of one unique value (create, patch, restore) until the transaction
    /// ends, so "check then write" cannot race into a duplicate. Take locks in a fixed order
    /// (field key order) to avoid deadlocks.
    pub async fn lock_unique_value(
        &mut self,
        object_id: Uuid,
        key: &str,
        value: &Value,
    ) -> Result<(), StoreError> {
        // The lock must be the same for every spelling the uniqueness probe treats as equal:
        // jsonb compares numbers numerically (`1` = `1.0` = `1e0`), so numbers lock on their f64
        // value (distinct numbers that round together only share a lock, which is safe).
        let canonical = match value {
            Value::Number(n) => n
                .as_f64()
                .map_or_else(|| value.to_string(), |f| format!("n:{f:?}")),
            other => other.to_string(),
        };
        let name = format!(
            "record-unique:{}:{object_id}:{key}:{canonical}",
            self.tenant_id
        );
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(name)
            .execute(&mut **self)
            .await?;
        Ok(())
    }

    /// Does another LIVE record of the object (not `except`) hold `value` in `key`?
    pub async fn unique_value_taken(
        &mut self,
        object_id: Uuid,
        key: &str,
        value: &Value,
        except: Option<Uuid>,
    ) -> Result<bool, StoreError> {
        let probe = Value::Object(Map::from_iter([(key.to_string(), value.clone())]));
        Ok(sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM custom_object_records \
             WHERE object_id = $1 AND deleted_at IS NULL AND data @> $2::text::jsonb \
             AND ($3::uuid IS NULL OR id <> $3))",
        )
        .bind(object_id)
        .bind(probe.to_string())
        .bind(except)
        .fetch_one(&mut **self)
        .await?)
    }

    /// Is `id` a live record of the ACTIVE object `target_api_name`? Takes `FOR SHARE` on it, so
    /// a concurrent soft delete waits until the referencing write commits.
    pub async fn lookup_target_is_live(
        &mut self,
        target_api_name: &str,
        id: Uuid,
    ) -> Result<bool, StoreError> {
        let found: Option<Uuid> = sqlx::query_scalar(
            "SELECT r.id FROM custom_object_records r \
             JOIN object_definitions o ON o.id = r.object_id AND o.tenant_id = r.tenant_id \
             WHERE r.id = $1 AND o.api_name = $2 AND o.is_active AND r.deleted_at IS NULL \
             FOR SHARE OF r",
        )
        .bind(id)
        .bind(target_api_name)
        .fetch_optional(&mut **self)
        .await?;
        Ok(found.is_some())
    }
}
