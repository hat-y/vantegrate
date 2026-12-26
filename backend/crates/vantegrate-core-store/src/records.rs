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

/// The object's org-wide default (`object_definitions.owd`, ADR-0002). An unknown stored value
/// reads as `Private` (fail closed).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Owd {
    Private,
    PublicRead,
    PublicReadWrite,
}

impl Owd {
    pub fn parse(stored: &str) -> Self {
        match stored {
            "public_read" => Owd::PublicRead,
            "public_read_write" => Owd::PublicReadWrite,
            _ => Owd::Private,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Owd::Private => "private",
            Owd::PublicRead => "public_read",
            Owd::PublicReadWrite => "public_read_write",
        }
    }
}

/// Which records of an object a user may reach (S24).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Visibility {
    /// Every record of the object (`view_all` / `modify_all` bypass).
    All,
    /// The records `user` reaches through the OWD, ownership, the role hierarchy, manual shares
    /// or sharing rules (`write` = the access needed is edit, not just read).
    Filtered { user: Uuid, write: bool, owd: Owd },
}

/// THE record-visibility function (S24, ADR-0001 D29/D30): every record read or write goes through
/// it. The capabilities are checked by the caller before (`read`, `edit`, ...): this only decides
/// WHICH records. `view_all` on the object reads every record, `modify_all` reads and writes every
/// record (Salesforce: `modify_all` implies `view_all`); `view_all` alone never writes. Everybody
/// else gets [`Visibility::Filtered`], evaluated by [`Visibility::sql`].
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
        Visibility::Filtered {
            user: user_id,
            write: mode == AccessMode::Write,
            owd: Owd::parse(&object.owd),
        }
    }
}

impl Visibility {
    /// The three values to bind, in the order of the placeholders [`Visibility::sql`] was built
    /// with: the acting user (`None` = no filter), whether the access is a write, the OWD text.
    pub fn args(self) -> (Option<Uuid>, bool, &'static str) {
        match self {
            Visibility::All => (None, false, Owd::Private.as_str()),
            Visibility::Filtered { user, write, owd } => (Some(user), write, owd.as_str()),
        }
    }

    /// The visibility condition as ONE SQL expression over `custom_object_records` aliased `r`.
    /// It is built only from the placeholder numbers `user`, `write` and `owd` (bind
    /// [`Visibility::args`] there): no value or key is ever concatenated, sharing-rule criteria
    /// are compared as JSONB data (`jsonb_array_elements` over the stored criteria), so there is
    /// nothing to inject. Salesforce "Grant Access Using Hierarchies" (odd L68): the user acts as
    /// itself AND as every user whose role is strictly below the user's (`role_ancestors` with
    /// depth over 0; the same role grants nothing) - the "actors". Branches, any of which grants access (a
    /// write needs the write form): no filter, OWD, a record owned by an actor, a manual share
    /// with an actor, an active rule that reaches an actor. A rule reaches a user (`user`), the
    /// users in its role and in the roles ABOVE it (`role`), or those plus the roles BELOW it
    /// (`role_and_subordinates`); its criteria must ALL equal the record's data.
    pub fn sql(user: usize, write: usize, owd: usize) -> String {
        let (u, w, o) = (format!("${user}"), format!("${write}"), format!("${owd}"));
        let actors = format!(
            "SELECT act.id, act.role_id FROM users me \
             JOIN users act ON act.tenant_id = me.tenant_id AND (act.id = me.id OR EXISTS ( \
                 SELECT 1 FROM role_ancestors ra WHERE ra.role_id = act.role_id \
                   AND ra.ancestor_id = me.role_id AND ra.depth > 0)) \
             WHERE me.id = {u}"
        );
        let ids = format!("SELECT a.id FROM ({actors}) a");
        // A rule "applies" to the actor when it is active, gives the access needed and its target
        // reaches an actor: nothing here depends on the record row.
        let applies = |r: &str| {
            format!(
                "{r}.active AND (NOT {w} OR {r}.access_level = 'edit') \
                 AND (({r}.target_type = 'user' AND {r}.target_user_id IN ({ids})) \
                   OR ({r}.target_type IN ('role', 'role_and_subordinates') AND EXISTS ( \
                       SELECT 1 FROM ({actors}) a JOIN role_ancestors ra \
                         ON (ra.role_id = {r}.target_role_id AND ra.ancestor_id = a.role_id) \
                         OR ({r}.target_type = 'role_and_subordinates' \
                             AND ra.role_id = a.role_id AND ra.ancestor_id = {r}.target_role_id))))"
            )
        };
        let (any_rule, this_rule) = (applies("sx"), applies("sr"));
        // The first EXISTS does not mention the record, so Postgres evaluates it ONCE and, when
        // no rule applies to the actor (the common case), skips the per-row rule probe entirely
        // (list queries: ~140 ms -> ~15 ms over 20k records, ADR-0001 D31).
        format!(
            "({u}::uuid IS NULL \
             OR {o}::text = 'public_read_write' \
             OR (NOT {w}::bool AND {o}::text = 'public_read') \
             OR r.owner_id = {u} \
             OR r.owner_id IN ({ids}) \
             OR EXISTS (SELECT 1 FROM record_shares s \
                 WHERE s.record_id = r.id AND s.user_id IN ({ids}) \
                   AND (NOT {w} OR s.access_level = 'edit')) \
             OR (EXISTS (SELECT 1 FROM sharing_rules sx WHERE {any_rule}) \
                 AND EXISTS (SELECT 1 FROM sharing_rules sr \
                 WHERE sr.object_id = r.object_id AND {this_rule} \
                   AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(sr.criteria) c \
                       WHERE (r.data -> (c ->> 'field')) IS DISTINCT FROM (c -> 'value')))))"
        )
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
            pictures: None,
        }
    }
}

/// The upsert of the typed index rows of the records `filter` picks (`r`, with `$1`).
fn field_index_sql(filter: &str) -> String {
    format!(
        "INSERT INTO custom_object_field_index \
               (tenant_id, object_id, field_id, record_id, num_value, date_value, text_value, \
                bool_value, deleted) \
             SELECT r.tenant_id, r.object_id, f.id, r.id, \
               CASE WHEN f.kind = 'number' AND pg_input_is_valid(r.data ->> k.key, 'numeric') \
                    THEN (r.data ->> k.key)::numeric END, \
               CASE WHEN f.kind = 'date' AND pg_input_is_valid(r.data ->> k.key, 'timestamptz') \
                    THEN (r.data ->> k.key)::timestamptz END, \
               CASE WHEN f.kind NOT IN ('number', 'date', 'boolean') \
                    THEN left(r.data ->> k.key, 512) END, \
               CASE WHEN f.kind = 'boolean' AND pg_input_is_valid(r.data ->> k.key, 'boolean') \
                    THEN (r.data ->> k.key)::boolean END, \
               r.deleted_at IS NOT NULL \
             FROM custom_object_records r \
             JOIN field_definitions f \
               ON f.object_id = r.object_id AND f.tenant_id = r.tenant_id AND f.is_indexed \
             CROSS JOIN LATERAL (SELECT regexp_replace(f.api_name, '__c$', '') AS key) k \
             WHERE {filter} \
             ON CONFLICT (record_id, field_id) DO UPDATE SET \
               num_value = EXCLUDED.num_value, date_value = EXCLUDED.date_value, \
               text_value = EXCLUDED.text_value, bool_value = EXCLUDED.bool_value, \
               deleted = EXCLUDED.deleted"
    )
}

/// The lock of the whole unique field: a single write shares it, a load takes it alone.
fn unique_field_lock(tenant: Uuid, object_id: Uuid, key: &str) -> String {
    format!("record-unique-field:{tenant}:{object_id}:{key}")
}

pub(crate) const RECORD_COLS: &str = "id, object_id, data::text AS data, owner_id, created_by, \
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
                    is_standard: f.is_standard,
                    kind,
                    required: f.required,
                    is_unique: f.is_unique,
                    is_indexed: f.is_indexed,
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
        let lock = if lock { " FOR UPDATE OF r" } else { "" };
        let visible = Visibility::sql(4, 5, 6);
        let (user, write, owd) = visibility.args();
        Ok(sqlx::query_as(&format!(
            "SELECT {RECORD_COLS} FROM custom_object_records r \
             WHERE r.object_id = $1 AND r.id = $2 AND ($3 OR r.deleted_at IS NULL) \
             AND {visible}{lock}"
        ))
        .bind(object_id)
        .bind(id)
        .bind(include_deleted)
        .bind(user)
        .bind(write)
        .bind(owd)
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
        let row: RecordRow = sqlx::query_as(&format!(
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
        .await?;
        self.sync_field_index(row.id).await?;
        if self.start_product_stock(row.id, Some(user)).await? {
            return self.stored_record(row.id).await;
        }
        Ok(row)
    }

    /// The record as stored, for the writes that change it again after their own statement.
    pub(crate) async fn stored_record(&mut self, id: Uuid) -> Result<RecordRow, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {RECORD_COLS} FROM custom_object_records WHERE id = $1"
        ))
        .bind(id)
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
        let stock = self.before_record_write(id, data).await?;
        let row: RecordRow = sqlx::query_as(&format!(
            "UPDATE custom_object_records SET data = $2::text::jsonb, last_modified_by = $3, \
             updated_at = now() WHERE id = $1 RETURNING {RECORD_COLS}"
        ))
        .bind(id)
        .bind(Value::Object(data.clone()).to_string())
        .bind(user)
        .fetch_one(&mut **self)
        .await?;
        self.sync_field_index(row.id).await?;
        if let Some(stock) = stock {
            self.after_record_write(row.id, stock, user).await?;
            return self.stored_record(row.id).await;
        }
        Ok(row)
    }

    /// Soft-deletes (`deleted = true`; the last editor stays) or restores (the restoring `user`
    /// becomes the last editor) a record whose row lock the caller holds.
    pub async fn set_record_deleted(
        &mut self,
        id: Uuid,
        deleted: bool,
        user: Uuid,
    ) -> Result<RecordRow, StoreError> {
        let row: RecordRow = sqlx::query_as(&format!(
            "UPDATE custom_object_records SET \
             deleted_at = CASE WHEN $2 THEN now() ELSE NULL END, \
             last_modified_by = CASE WHEN $2 THEN last_modified_by ELSE $3 END, \
             updated_at = now() WHERE id = $1 RETURNING {RECORD_COLS}"
        ))
        .bind(id)
        .bind(deleted)
        .bind(user)
        .fetch_one(&mut **self)
        .await?;
        self.sync_field_index(row.id).await?;
        Ok(row)
    }

    // ── Writing many at once ────────────────────────────────────────────────────────────────
    // What a load does (sellium-excel): the same rows as the single writes above, in sets, so
    // the transaction that holds them is short.

    /// Lets this transaction write products without the per-row SKU check of the database
    /// (migration 0104): it must call [`TenantTx::check_product_skus`] before committing.
    pub async fn defer_sku_checks(&mut self, on: bool) -> Result<(), StoreError> {
        sqlx::query("SELECT set_config('app.sku_checked_after', $1, true)")
            .bind(if on { "on" } else { "off" })
            .execute(&mut **self)
            .await?;
        Ok(())
    }

    /// How long this transaction waits for one lock from here on.
    pub async fn set_lock_wait(&mut self, wait: std::time::Duration) -> Result<(), StoreError> {
        sqlx::query("SELECT set_config('lock_timeout', $1, true)")
            .bind(format!("{}ms", wait.as_millis()))
            .execute(&mut **self)
            .await?;
        Ok(())
    }

    /// Takes the SKU locks of the codes `ids` hold and returns those whose code has another live
    /// product too. The locks last until the commit: call it last.
    pub async fn check_product_skus(
        &mut self,
        object_id: Uuid,
        ids: &[Uuid],
    ) -> Result<Vec<Uuid>, StoreError> {
        let skus: Vec<String> = sqlx::query_scalar(
            "SELECT sku_key FROM custom_object_records \
             WHERE object_id = $1 AND id = ANY($2) AND deleted_at IS NULL \
               AND sku_key IS NOT NULL",
        )
        .bind(object_id)
        .bind(ids)
        .fetch_all(&mut **self)
        .await?;
        if skus.is_empty() {
            return Ok(Vec::new());
        }
        sqlx::query("SELECT lock_product_skus($1, $2)")
            .bind(self.tenant_id)
            .bind(&skus)
            .execute(&mut **self)
            .await?;
        // One pass over the codes, whatever the planner believes about the table.
        Ok(sqlx::query_scalar(
            "SELECT t.id FROM ( \
               SELECT unnest(array_agg(id)) AS id FROM custom_object_records \
               WHERE tenant_id = $1 AND object_id = $2 AND deleted_at IS NULL \
                 AND sku_key = ANY($3) \
               GROUP BY sku_key HAVING count(*) > 1) t \
             WHERE t.id = ANY($4)",
        )
        .bind(self.tenant_id)
        .bind(object_id)
        .bind(&skus)
        .bind(ids)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Holds every writer of the unique field `key` until the commit, and returns those of `ids`
    /// whose value another live record has too.
    pub async fn check_unique_values(
        &mut self,
        object_id: Uuid,
        key: &str,
        ids: &[Uuid],
    ) -> Result<Vec<Uuid>, StoreError> {
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(unique_field_lock(self.tenant_id, object_id, key))
            .execute(&mut **self)
            .await?;
        Ok(sqlx::query_scalar(
            "SELECT t.id FROM ( \
               SELECT unnest(array_agg(id)) AS id FROM custom_object_records \
               WHERE object_id = $1 AND deleted_at IS NULL AND data ? $2 \
               GROUP BY data -> $2 HAVING count(*) > 1) t \
             WHERE t.id = ANY($3)",
        )
        .bind(object_id)
        .bind(key)
        .bind(ids)
        .fetch_all(&mut **self)
        .await?)
    }

    /// New records, each `(id, data)`, owned and created by `user`.
    pub async fn insert_records(
        &mut self,
        object_id: Uuid,
        ids: &[Uuid],
        data: &[String],
        user: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO custom_object_records \
             (id, tenant_id, object_id, data, owner_id, created_by, last_modified_by) \
             SELECT n.id, $1, $2, n.data::jsonb, $5, $5, $5 \
             FROM unnest($3::uuid[], $4::text[]) AS n(id, data)",
        )
        .bind(self.tenant_id)
        .bind(object_id)
        .bind(ids)
        .bind(data)
        .bind(user)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// The records of `ids` that `visibility` allows, deleted ones included; `lock` takes them
    /// `FOR UPDATE`, in id order.
    pub async fn find_records(
        &mut self,
        object_id: Uuid,
        ids: &[Uuid],
        visibility: Visibility,
        lock: bool,
    ) -> Result<Vec<RecordRow>, StoreError> {
        let lock = if lock { " FOR UPDATE OF r" } else { "" };
        let visible = Visibility::sql(3, 4, 5);
        let (user, write, owd) = visibility.args();
        sqlx::query("SET LOCAL jit = off")
            .execute(&mut **self)
            .await?;
        Ok(sqlx::query_as(&format!(
            "SELECT {RECORD_COLS} FROM custom_object_records r \
             WHERE r.object_id = $1 AND r.id = ANY($2) AND {visible} ORDER BY r.id{lock}"
        ))
        .bind(object_id)
        .bind(ids)
        .bind(user)
        .bind(write)
        .bind(owd)
        .fetch_all(&mut **self)
        .await?)
    }

    /// The records of `ids` as stored.
    pub async fn stored_records(&mut self, ids: &[Uuid]) -> Result<Vec<RecordRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {RECORD_COLS} FROM custom_object_records WHERE id = ANY($1) ORDER BY id"
        ))
        .bind(ids)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Replaces the data of each record, whose row locks the caller holds, on behalf of `user`.
    pub async fn set_records_data(
        &mut self,
        ids: &[Uuid],
        data: &[String],
        user: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE custom_object_records r SET data = n.data::jsonb, last_modified_by = $3, \
             updated_at = now() FROM unnest($1::uuid[], $2::text[]) AS n(id, data) \
             WHERE r.id = n.id",
        )
        .bind(ids)
        .bind(data)
        .bind(user)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Soft-deletes records whose row locks the caller holds; the last editor stays.
    pub async fn bin_records(&mut self, ids: &[Uuid]) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE custom_object_records SET deleted_at = now(), updated_at = now() \
             WHERE id = ANY($1)",
        )
        .bind(ids)
        .execute(&mut **self)
        .await?;
        self.sync_field_indexes(ids).await
    }

    /// [`TenantTx::sync_field_index`] of many records.
    pub async fn sync_field_indexes(&mut self, ids: &[Uuid]) -> Result<(), StoreError> {
        sqlx::query(&field_index_sql("r.id = ANY($1)"))
            .bind(ids)
            .execute(&mut **self)
            .await?;
        Ok(())
    }

    /// Recomputes the typed index rows of the record (T10e1, migrations 0015/0016): one upserted
    /// row per field of its object with `is_indexed`, the value in the column of the field's kind
    /// (NULL when missing or not parseable; text keeps a 512-character prefix so a row always fits
    /// a btree entry) and the record's soft-delete state. Every record write calls it in its
    /// transaction, so the index can never drift from the data.
    pub async fn sync_field_index(&mut self, record_id: Uuid) -> Result<(), StoreError> {
        self.upsert_field_index("r.id = $1", record_id).await
    }

    /// The index rows of a new indexed field for every record its object already has (T10e1),
    /// so "one row per (record, indexed field)" holds from the field's creation.
    pub async fn index_existing_records(&mut self, field_id: Uuid) -> Result<(), StoreError> {
        self.upsert_field_index("f.id = $1", field_id).await
    }

    async fn upsert_field_index(&mut self, filter: &str, id: Uuid) -> Result<(), StoreError> {
        sqlx::query(&field_index_sql(filter))
            .bind(id)
            .execute(&mut **self)
            .await?;
        Ok(())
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
        sqlx::query("SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))")
            .bind(unique_field_lock(self.tenant_id, object_id, key))
            .execute(&mut **self)
            .await?;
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

    /// The `Name` of each of `ids` that `visibility` reaches; the others are left out.
    pub async fn record_names(
        &mut self,
        object_id: Uuid,
        ids: &[Uuid],
        visibility: Visibility,
    ) -> Result<Vec<(Uuid, String)>, StoreError> {
        let visible = Visibility::sql(3, 4, 5);
        let (user, write, owd) = visibility.args();
        Ok(sqlx::query_as(&format!(
            "SELECT r.id, COALESCE(r.data ->> 'Name', '') FROM custom_object_records r \
             WHERE r.object_id = $1 AND r.id = ANY($2) AND r.deleted_at IS NULL AND {visible}"
        ))
        .bind(object_id)
        .bind(ids)
        .bind(user)
        .bind(write)
        .bind(owd)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Today in the time zone `zone`.
    pub async fn today(&mut self, zone: &str) -> Result<chrono::NaiveDate, StoreError> {
        Ok(sqlx::query_scalar("SELECT (now() AT TIME ZONE $1)::date")
            .bind(zone)
            .fetch_one(&mut **self)
            .await?)
    }

    /// Is `id` a live record of the ACTIVE object `target` that `visibility` (the caller's READ
    /// visibility of that object) reaches? Takes `FOR SHARE` on it, so a concurrent soft delete
    /// waits until the referencing write commits. An invisible record is "not found" (no leak).
    pub async fn lookup_target_is_readable(
        &mut self,
        target: &ObjectRow,
        id: Uuid,
        visibility: Visibility,
    ) -> Result<bool, StoreError> {
        let visible = Visibility::sql(3, 4, 5);
        let (user, write, owd) = visibility.args();
        let found: Option<Uuid> = sqlx::query_scalar(&format!(
            "SELECT r.id FROM custom_object_records r \
             WHERE r.id = $1 AND r.object_id = $2 AND r.deleted_at IS NULL AND {visible} \
             FOR SHARE OF r"
        ))
        .bind(id)
        .bind(if target.is_active {
            Some(target.id)
        } else {
            None
        })
        .bind(user)
        .bind(write)
        .bind(owd)
        .fetch_optional(&mut **self)
        .await?;
        Ok(found.is_some())
    }
}
