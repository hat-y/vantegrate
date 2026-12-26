//! Object and field definitions (T10a): the SQL behind `/api/v1/admin/custom-objects`,
//! `/api/v1/objects` and the system-object seed (S27). Runs only on a [`TenantTx`] (RLS scopes
//! every statement). Definitions are never deleted (soft `is_active`); every write bumps the
//! object's `version` and is audited into `custom_object_record_audit` by the caller through
//! [`TenantTx::insert_audit`] (the seed audits its own writes). Migration 0011 grants the app role
//! exactly these writes. JSONB columns travel as text (`::text` / `::text::jsonb`).

use chrono::{DateTime, SecondsFormat, Utc};
use serde_json::Value;
use uuid::Uuid;
use vantegrate_core_metadata::builtin::{BuiltinField, BuiltinObject, builtin_objects};
use vantegrate_core_metadata::field_types::FieldKind;
use vantegrate_core_types::custom_objects::{FieldDefinition, ObjectDefinition, SeedReport};
use vantegrate_core_types::grants::{Action, ActionMask, ResourceType, SETUP_KEY};

use crate::{StoreError, TenantTx, new_id};

pub(crate) fn iso(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Millis, true)
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ObjectRow {
    pub id: Uuid,
    pub api_name: String,
    pub label: String,
    pub plural_label: String,
    pub description: Option<String>,
    pub is_system: bool,
    pub is_active: bool,
    pub permission_resource: String,
    pub owd: String,
    pub version: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl ObjectRow {
    pub fn dto(&self) -> ObjectDefinition {
        ObjectDefinition {
            id: self.id.to_string(),
            api_name: self.api_name.clone(),
            is_system: self.is_system,
            label: self.label.clone(),
            plural_label: self.plural_label.clone(),
            description: self.description.clone(),
            is_active: self.is_active,
            version: self.version,
            created_at: iso(self.created_at),
            updated_at: iso(self.updated_at),
            permission_resource: self.permission_resource.clone(),
            owd: self.owd.clone(),
        }
    }
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct FieldRow {
    pub id: Uuid,
    pub object_id: Uuid,
    pub api_name: String,
    pub label: String,
    pub kind: String,
    pub required: bool,
    pub is_unique: bool,
    default_value: Option<String>,
    config: String,
    pub is_indexed: bool,
    pub is_active: bool,
    pub display_order: i32,
    pub version: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub is_standard: bool,
}

impl FieldRow {
    pub fn default_value(&self) -> Value {
        parse_json(self.default_value.as_deref())
    }

    pub fn config(&self) -> Value {
        parse_json(Some(&self.config))
    }

    pub fn dto(&self) -> FieldDefinition {
        FieldDefinition {
            is_standard: self.is_standard,
            id: self.id.to_string(),
            object_id: self.object_id.to_string(),
            api_name: self.api_name.clone(),
            label: self.label.clone(),
            kind: self.kind.clone(),
            required: self.required,
            is_unique: self.is_unique,
            default_value: self.default_value(),
            config: self.config(),
            is_indexed: self.is_indexed,
            is_active: self.is_active,
            display_order: self.display_order,
            version: self.version,
            created_at: iso(self.created_at),
            updated_at: iso(self.updated_at),
            editable: None,
            section: None,
            help: None,
            system_filled: None,
            ask_on_create: None,
            form_order: None,
            form_span: None,
        }
    }
}

/// jsonb text written by this module; anything unreadable is `null` rather than a panic.
fn parse_json(text: Option<&str>) -> Value {
    text.and_then(|t| serde_json::from_str(t).ok())
        .unwrap_or(Value::Null)
}

const OBJECT_COLS: &str = "id, api_name, label, plural_label, description, is_system, is_active, \
     permission_resource, owd, version, created_at, updated_at";
const FIELD_COLS: &str = "id, object_id, api_name, label, kind, required, is_unique, \
     default_value::text AS default_value, config::text AS config, is_indexed, is_active, \
     display_order, version, created_at, updated_at, is_standard";

pub struct NewObject<'a> {
    pub api_name: &'a str,
    pub label: &'a str,
    pub plural_label: &'a str,
    pub description: Option<&'a str>,
    pub is_system: bool,
    pub permission_resource: &'a str,
    pub owd: &'a str,
}

/// What [`TenantTx::update_object`] changes; `None` leaves a column as it is
/// (`description: Some(None)` clears it).
#[derive(Default)]
pub struct ObjectChanges<'a> {
    pub label: Option<&'a str>,
    pub plural_label: Option<&'a str>,
    pub description: Option<Option<&'a str>>,
    pub owd: Option<&'a str>,
}

pub struct NewField<'a> {
    pub object_id: Uuid,
    pub api_name: &'a str,
    pub label: &'a str,
    pub kind: &'a str,
    pub required: bool,
    pub is_unique: bool,
    pub default_value: &'a Value,
    pub config: &'a Value,
    pub is_indexed: bool,
    pub display_order: i32,
}

#[derive(Default)]
pub struct FieldChanges<'a> {
    pub label: Option<&'a str>,
    pub display_order: Option<i32>,
    pub config: Option<&'a Value>,
}

/// One audit row (`target_type` object/field; `record_id` is the object or field id).
pub struct AuditEntry<'a> {
    pub record_id: Uuid,
    pub object_id: Uuid,
    pub target_type: &'a str,
    pub operation: &'a str,
    pub old_value: Option<Value>,
    pub new_value: Option<Value>,
    pub actor: Option<Uuid>,
    pub object_version: i32,
}

/// Result of seeding the system objects into a tenant.
pub enum SeedOutcome {
    Done(SeedReport),
    /// A custom object already owns the capability key of this system object.
    Conflict(&'static str),
}

fn json_text(v: &Value) -> String {
    v.to_string()
}

impl TenantTx {
    /// One page of objects ordered by id (UUIDv7: creation order) and the total.
    pub async fn list_objects(
        &mut self,
        include_inactive: bool,
        limit: i64,
        offset: i64,
    ) -> Result<(Vec<ObjectRow>, i64), StoreError> {
        let total: i64 =
            sqlx::query_scalar("SELECT count(*) FROM object_definitions WHERE $1 OR is_active")
                .bind(include_inactive)
                .fetch_one(&mut **self)
                .await?;
        let rows = sqlx::query_as(&format!(
            "SELECT {OBJECT_COLS} FROM object_definitions WHERE $1 OR is_active \
             ORDER BY id LIMIT $2 OFFSET $3"
        ))
        .bind(include_inactive)
        .bind(limit)
        .bind(offset)
        .fetch_all(&mut **self)
        .await?;
        Ok((rows, total))
    }

    /// `lock`: `FOR UPDATE` (every definition write locks its object first, then its field).
    pub async fn find_object(
        &mut self,
        id: Uuid,
        lock: bool,
    ) -> Result<Option<ObjectRow>, StoreError> {
        let lock = if lock { " FOR UPDATE" } else { "" };
        Ok(sqlx::query_as(&format!(
            "SELECT {OBJECT_COLS} FROM object_definitions WHERE id = $1{lock}"
        ))
        .bind(id)
        .fetch_optional(&mut **self)
        .await?)
    }

    pub async fn find_object_by_api_name(
        &mut self,
        api_name: &str,
    ) -> Result<Option<ObjectRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {OBJECT_COLS} FROM object_definitions WHERE api_name = $1"
        ))
        .bind(api_name)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// `None` when the api name or the capability key is already taken in this tenant.
    pub async fn insert_object(
        &mut self,
        o: &NewObject<'_>,
    ) -> Result<Option<ObjectRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "INSERT INTO object_definitions \
             (id, tenant_id, api_name, label, plural_label, description, is_system, permission_resource, owd) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING RETURNING {OBJECT_COLS}"
        ))
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(o.api_name)
        .bind(o.label)
        .bind(o.plural_label)
        .bind(o.description)
        .bind(o.is_system)
        .bind(o.permission_resource)
        .bind(o.owd)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Applies the changes and bumps the version; `None` when the object does not exist.
    pub async fn update_object(
        &mut self,
        id: Uuid,
        c: &ObjectChanges<'_>,
    ) -> Result<Option<ObjectRow>, StoreError> {
        let (set_description, description) = match c.description {
            Some(d) => (true, d),
            None => (false, None),
        };
        Ok(sqlx::query_as(&format!(
            "UPDATE object_definitions SET label = COALESCE($2, label), \
             plural_label = COALESCE($3, plural_label), \
             description = CASE WHEN $4 THEN $5 ELSE description END, owd = COALESCE($6, owd), \
             version = version + 1, updated_at = now() WHERE id = $1 RETURNING {OBJECT_COLS}"
        ))
        .bind(id)
        .bind(c.label)
        .bind(c.plural_label)
        .bind(set_description)
        .bind(description)
        .bind(c.owd)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Flips `is_active` and bumps the version; `None` when the object is not in the opposite state.
    pub async fn set_object_active(
        &mut self,
        id: Uuid,
        active: bool,
    ) -> Result<Option<ObjectRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "UPDATE object_definitions SET is_active = $2, version = version + 1, updated_at = now() \
             WHERE id = $1 AND is_active = NOT $2 RETURNING {OBJECT_COLS}"
        ))
        .bind(id)
        .bind(active)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// The new version of the object (a field change counts as an object change).
    pub async fn bump_object_version(&mut self, id: Uuid) -> Result<i32, StoreError> {
        Ok(sqlx::query_scalar(
            "UPDATE object_definitions SET version = version + 1, updated_at = now() \
             WHERE id = $1 RETURNING version",
        )
        .bind(id)
        .fetch_one(&mut **self)
        .await?)
    }
}

impl TenantTx {
    /// Every field of the object (active or not), by display order then api name (TS order).
    pub async fn list_fields(&mut self, object_id: Uuid) -> Result<Vec<FieldRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {FIELD_COLS} FROM field_definitions WHERE object_id = $1 \
             ORDER BY display_order, api_name"
        ))
        .bind(object_id)
        .fetch_all(&mut **self)
        .await?)
    }

    pub async fn find_field(
        &mut self,
        object_id: Uuid,
        id: Uuid,
        lock: bool,
    ) -> Result<Option<FieldRow>, StoreError> {
        let lock = if lock { " FOR UPDATE" } else { "" };
        Ok(sqlx::query_as(&format!(
            "SELECT {FIELD_COLS} FROM field_definitions WHERE object_id = $1 AND id = $2{lock}"
        ))
        .bind(object_id)
        .bind(id)
        .fetch_optional(&mut **self)
        .await?)
    }

    pub async fn find_field_by_api_name(
        &mut self,
        object_id: Uuid,
        api_name: &str,
    ) -> Result<Option<FieldRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {FIELD_COLS} FROM field_definitions WHERE object_id = $1 AND api_name = $2"
        ))
        .bind(object_id)
        .bind(api_name)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// `(id, key)` of every permission set of the tenant holding `setup:manage` directly (the
    /// "administrator" sets that get access to a new field by default, S29). Sets managed from the
    /// repository are left out: `provision` keeps them exactly as the tenant file says, so
    /// nothing is added to them behind its back (their grants change in the file).
    pub async fn setup_manager_sets(&mut self) -> Result<Vec<(Uuid, String)>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT s.id, s.key FROM permission_sets s WHERE NOT s.managed_by_repo AND EXISTS ( \
               SELECT 1 FROM permission_set_grants g WHERE g.permission_set_id = s.id \
                 AND g.resource_type = $1 AND g.resource_key = $2 AND (g.actions_mask & $3) <> 0) \
             ORDER BY s.key",
        )
        .bind(ResourceType::Setup.as_str())
        .bind(SETUP_KEY)
        .bind(ActionMask::of(&[Action::Manage]).to_db())
        .fetch_all(&mut **self)
        .await?)
    }

    /// `(id, key)` of the sets with these keys; unknown keys are simply absent.
    pub async fn find_permission_sets_by_keys(
        &mut self,
        keys: &[String],
    ) -> Result<Vec<(Uuid, String)>, StoreError> {
        Ok(
            sqlx::query_as("SELECT id, key FROM permission_sets WHERE key = ANY($1)")
                .bind(keys)
                .fetch_all(&mut **self)
                .await?,
        )
    }

    /// Sets the field grant `resource_key` (`<object resource>.<field>`) of each set: any older
    /// row of that key is replaced (a new field has none, a re-created name must not inherit it).
    pub async fn replace_field_grants(
        &mut self,
        resource_key: &str,
        grants: &[(Uuid, ActionMask)],
    ) -> Result<(), StoreError> {
        self.replace_grants("field", resource_key, grants).await
    }

    /// Same for the object grant `resource_key` (an object's permission resource, T29).
    pub async fn replace_object_grants(
        &mut self,
        resource_key: &str,
        grants: &[(Uuid, ActionMask)],
    ) -> Result<(), StoreError> {
        self.replace_grants("object", resource_key, grants).await
    }

    async fn replace_grants(
        &mut self,
        resource_type: &str,
        resource_key: &str,
        grants: &[(Uuid, ActionMask)],
    ) -> Result<(), StoreError> {
        let ids: Vec<Uuid> = grants.iter().map(|(id, _)| *id).collect();
        sqlx::query(
            "DELETE FROM permission_set_grants WHERE permission_set_id = ANY($1) \
             AND resource_type = $3 AND resource_key = $2",
        )
        .bind(&ids)
        .bind(resource_key)
        .bind(resource_type)
        .execute(&mut **self)
        .await?;
        let rows: Vec<(Uuid, Uuid, i32)> = grants
            .iter()
            .filter(|(_, m)| !m.is_empty())
            .map(|(set, m)| (new_id(), *set, m.to_db()))
            .collect();
        if rows.is_empty() {
            return Ok(());
        }
        sqlx::query(
            "INSERT INTO permission_set_grants \
               (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask) \
             SELECT i, $1, s, $6, $2, m FROM unnest($3::uuid[], $4::uuid[], $5::int4[]) \
               AS x(i, s, m)",
        )
        .bind(self.tenant_id)
        .bind(resource_key)
        .bind(rows.iter().map(|r| r.0).collect::<Vec<_>>())
        .bind(rows.iter().map(|r| r.1).collect::<Vec<_>>())
        .bind(rows.iter().map(|r| r.2).collect::<Vec<_>>())
        .bind(resource_type)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// `None` when the object already has a field with that api name.
    pub async fn insert_field(&mut self, f: &NewField<'_>) -> Result<Option<FieldRow>, StoreError> {
        let default = (!f.default_value.is_null()).then(|| json_text(f.default_value));
        Ok(sqlx::query_as(&format!(
            "INSERT INTO field_definitions (id, tenant_id, object_id, api_name, label, kind, required, \
             is_unique, default_value, config, is_indexed, display_order) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::text::jsonb, $10::text::jsonb, $11, $12) \
             ON CONFLICT (object_id, api_name) DO NOTHING RETURNING {FIELD_COLS}"
        ))
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(f.object_id)
        .bind(f.api_name)
        .bind(f.label)
        .bind(f.kind)
        .bind(f.required)
        .bind(f.is_unique)
        .bind(default)
        .bind(json_text(f.config))
        .bind(f.is_indexed)
        .bind(f.display_order)
        .fetch_optional(&mut **self)
        .await?)
    }

    pub async fn update_field(
        &mut self,
        object_id: Uuid,
        id: Uuid,
        c: &FieldChanges<'_>,
    ) -> Result<Option<FieldRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "UPDATE field_definitions SET label = COALESCE($3, label), \
             display_order = COALESCE($4, display_order), \
             config = COALESCE($5::text::jsonb, config), version = version + 1, updated_at = now() \
             WHERE object_id = $1 AND id = $2 RETURNING {FIELD_COLS}"
        ))
        .bind(object_id)
        .bind(id)
        .bind(c.label)
        .bind(c.display_order)
        .bind(c.config.map(json_text))
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Flips `is_active`; `None` when the field is not in the opposite state.
    pub async fn set_field_active(
        &mut self,
        object_id: Uuid,
        id: Uuid,
        active: bool,
    ) -> Result<Option<FieldRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "UPDATE field_definitions SET is_active = $3, version = version + 1, updated_at = now() \
             WHERE object_id = $1 AND id = $2 AND is_active = NOT $3 RETURNING {FIELD_COLS}"
        ))
        .bind(object_id)
        .bind(id)
        .bind(active)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Appends one audit row (records are audited into the same table by T10b).
    pub async fn insert_audit(&mut self, e: &AuditEntry<'_>) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO custom_object_record_audit (id, tenant_id, record_id, object_id, target_type, \
             operation, old_value, new_value, actor_id, object_version) \
             VALUES ($1, $2, $3, $4, $5, $6, $7::text::jsonb, $8::text::jsonb, $9, $10)",
        )
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(e.record_id)
        .bind(e.object_id)
        .bind(e.target_type)
        .bind(e.operation)
        .bind(e.old_value.as_ref().map(json_text))
        .bind(e.new_value.as_ref().map(json_text))
        .bind(e.actor)
        .bind(e.object_version)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// [`TenantTx::insert_audit`] of many writes, in their order.
    pub async fn insert_audits(&mut self, entries: &[AuditEntry<'_>]) -> Result<(), StoreError> {
        for chunk in entries.chunks(1_000) {
            let mut query = sqlx::QueryBuilder::new(
                "INSERT INTO custom_object_record_audit (id, tenant_id, record_id, object_id, \
                 target_type, operation, old_value, new_value, actor_id, object_version) ",
            );
            query.push_values(chunk, |mut row, e| {
                row.push_bind(new_id())
                    .push_bind(self.tenant_id)
                    .push_bind(e.record_id)
                    .push_bind(e.object_id)
                    .push_bind(e.target_type)
                    .push_bind(e.operation)
                    .push_bind(e.old_value.as_ref().map(json_text))
                    .push_unseparated("::jsonb")
                    .push_bind(e.new_value.as_ref().map(json_text))
                    .push_unseparated("::jsonb")
                    .push_bind(e.actor)
                    .push_bind(e.object_version);
            });
            query.build().execute(&mut **self).await?;
        }
        Ok(())
    }

    /// Creates the core system objects (S27) this tenant lacks and the fields they lack; existing
    /// rows are never changed. Idempotent and serialized per tenant. The only producer of
    /// `is_system` rows: `seed-dev` calls it for every fixture tenant and the admin route
    /// `POST /admin/custom-objects/seed-builtin` for any tenant. One audit row per row created.
    pub async fn seed_builtin_objects(
        &mut self,
        actor: Option<Uuid>,
    ) -> Result<SeedOutcome, StoreError> {
        sqlx::query(
            "SELECT pg_advisory_xact_lock(hashtextextended('seed-builtin:' || $1::text, 0))",
        )
        .bind(self.tenant_id)
        .execute(&mut **self)
        .await?;
        let mut report = SeedReport::default();
        for spec in builtin_objects() {
            let existing = self.find_object_by_api_name(spec.api_name).await?;
            let present = existing.is_some();
            let object = match existing {
                Some(o) => o,
                None => match self.insert_system_object(&spec, actor).await? {
                    Some(o) => o,
                    None => return Ok(SeedOutcome::Conflict(spec.api_name)),
                },
            };
            if present {
                report
                    .objects_already_present
                    .push(spec.api_name.to_string());
            }
            // What is new here reaches the administrator set; what existed keeps its grants.
            let mut new_fields = Vec::new();
            if !present {
                self.grant_system_administrator_set(
                    "object",
                    &object.permission_resource,
                    ResourceType::Object.allowed(),
                )
                .await?;
            }
            let mut inserted = 0;
            let stored_name = if present {
                self.find_field_by_api_name(object.id, "Name").await?
            } else {
                None
            };
            if !present || stored_name.is_none() {
                let id = self.insert_name_field(object.id, "Name").await?;
                self.mark_field_standard(id).await?;
                new_fields.push("Name");
                inserted += 1;
            }
            for field in &spec.fields {
                // A tenant's own field of that name, suffixed or not, keeps it (as 0092 does).
                let own = format!("{}__c", field.api_name);
                if self
                    .find_field_by_api_name(object.id, field.api_name)
                    .await?
                    .is_none()
                    && self
                        .find_field_by_api_name(object.id, &own)
                        .await?
                        .is_none()
                {
                    // A new object keeps version 1 for all its fields; a reconciled one counts each.
                    let version = if present {
                        self.bump_object_version(object.id).await?
                    } else {
                        1
                    };
                    self.insert_builtin_field(object.id, field, actor, version)
                        .await?;
                    new_fields.push(field.api_name);
                    inserted += 1;
                }
            }
            for field in new_fields {
                let resource = format!("{}.{field}", object.permission_resource);
                self.grant_system_administrator_set(
                    "field",
                    &resource,
                    ResourceType::Field.allowed(),
                )
                .await?;
            }
            report.fields_inserted += inserted;
            match spec.api_name {
                "Category" => report.seeded.category = true,
                "Customer" => report.seeded.customer = true,
                "Product" => report.seeded.product = true,
                _ => report.seeded.order = true,
            }
        }
        Ok(SeedOutcome::Done(report))
    }

    async fn insert_system_object(
        &mut self,
        spec: &BuiltinObject,
        actor: Option<Uuid>,
    ) -> Result<Option<ObjectRow>, StoreError> {
        let created = self
            .insert_object(&NewObject {
                api_name: spec.api_name,
                label: spec.label,
                plural_label: spec.plural_label,
                description: Some(spec.description),
                is_system: true,
                permission_resource: spec.permission_resource,
                owd: "private",
            })
            .await?;
        if let Some(o) = &created {
            let new_value = serde_json::to_value(o.dto()).ok();
            self.insert_audit(&AuditEntry {
                record_id: o.id,
                object_id: o.id,
                target_type: "object",
                operation: "create",
                old_value: None,
                new_value,
                actor,
                object_version: o.version,
            })
            .await?;
        }
        Ok(created)
    }

    async fn insert_builtin_field(
        &mut self,
        object_id: Uuid,
        spec: &BuiltinField,
        actor: Option<Uuid>,
        object_version: i32,
    ) -> Result<(), StoreError> {
        let created = self
            .insert_field(&NewField {
                object_id,
                api_name: spec.api_name,
                label: spec.label,
                kind: spec.kind.as_str(),
                required: spec.required,
                is_unique: false,
                default_value: &spec.default_value,
                config: &spec.config,
                is_indexed: false,
                display_order: spec.display_order,
            })
            .await?
            .ok_or(StoreError::Db(sqlx::Error::RowNotFound))?;
        self.mark_field_standard(created.id).await?;
        self.insert_audit(&AuditEntry {
            record_id: created.id,
            object_id,
            target_type: "field",
            operation: "create",
            old_value: None,
            new_value: serde_json::to_value(created.dto()).ok(),
            actor,
            object_version,
        })
        .await
    }
}

impl TenantTx {
    /// Says a field just inserted by the seed is the platform's (migration 0092: the database
    /// refuses it for a field of an earlier transaction).
    async fn mark_field_standard(&mut self, id: Uuid) -> Result<(), StoreError> {
        sqlx::query("SELECT mark_field_standard($1)")
            .bind(id)
            .execute(&mut **self)
            .await?;
        Ok(())
    }

    /// The auto-injected `Name` field every object has (required text, order 0): `Name` on a
    /// system object, `Name__c` on a custom one. Part of the object's creation, so not audited
    /// on its own (the object's `create` row covers it, as in TS).
    pub async fn insert_name_field(
        &mut self,
        object_id: Uuid,
        stored_name: &str,
    ) -> Result<Uuid, StoreError> {
        self.insert_field(&NewField {
            object_id,
            api_name: stored_name,
            label: "Name",
            kind: FieldKind::Text.as_str(),
            required: true,
            is_unique: false,
            default_value: &Value::Null,
            config: &Value::Object(serde_json::Map::new()),
            is_indexed: false,
            display_order: 0,
        })
        .await?
        .map(|f| f.id)
        .ok_or(StoreError::Db(sqlx::Error::RowNotFound))
    }
}
