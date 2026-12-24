//! Object and field definition DTOs (T10a, TS `custom-objects.schema.ts` serializers). Wire format
//! is the TS one (ADR-0001 D28); `permissionResource` and `owd` are additive Rust members.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use typeshare::typeshare;

/// Organization-wide default of an object's records (ADR-0002, S24); enforced by T9d.
pub const OWD_VALUES: [&str; 3] = ["private", "public_read", "public_read_write"];

#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ObjectDefinition {
    pub id: String,
    #[serde(rename = "apiName")]
    pub api_name: String,
    #[serde(rename = "isSystem")]
    pub is_system: bool,
    pub label: String,
    #[serde(rename = "pluralLabel")]
    pub plural_label: String,
    pub description: Option<String>,
    #[serde(rename = "isActive")]
    pub is_active: bool,
    pub version: i32,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
    /// The `object` capability key of this object (`object/<permissionResource>`, S21).
    #[serde(rename = "permissionResource")]
    pub permission_resource: String,
    pub owd: String,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FieldDefinition {
    pub id: String,
    #[serde(rename = "objectId")]
    pub object_id: String,
    #[serde(rename = "apiName")]
    pub api_name: String,
    pub label: String,
    pub kind: String,
    pub required: bool,
    #[serde(rename = "isUnique")]
    pub is_unique: bool,
    #[serde(rename = "defaultValue")]
    pub default_value: Value,
    pub config: Value,
    #[serde(rename = "isIndexed")]
    pub is_indexed: bool,
    #[serde(rename = "isActive")]
    pub is_active: bool,
    #[serde(rename = "displayOrder")]
    pub display_order: i32,
    pub version: i32,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
    /// Only on the discovery schema (T10d1, S28): may the caller edit this field. Absent on the
    /// admin routes, which are not field-level secured.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub editable: Option<bool>,
    /// The platform's own field, not one the tenant made with the same name. Server side only.
    #[serde(skip)]
    pub is_standard: bool,
    // What a standard field is, only on the discovery schema and absent when unknown.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section: Option<FieldSection>,
    /// Spanish hint of what the field is for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub help: Option<String>,
    /// The system fills it, at the moments said here; separate from who may edit it.
    #[serde(
        rename = "systemFilled",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub system_filled: Option<SystemFill>,
    /// A create form asks for it up front: required or commonly filled.
    #[serde(
        rename = "askOnCreate",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub ask_on_create: Option<bool>,
    /// Place among the fields of a form's section, or among those asked up front, when it is not
    /// the display order.
    #[serde(rename = "formOrder", default, skip_serializing_if = "Option::is_none")]
    pub form_order: Option<i32>,
    /// Columns of 12 the field takes in a form; absent = what its kind and size say.
    #[serde(rename = "formSpan", default, skip_serializing_if = "Option::is_none")]
    pub form_span: Option<u8>,
}

/// The part of a record a field belongs to; readers list sections by `order`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FieldSection {
    pub key: String,
    pub label: String,
    pub order: i32,
}

/// When a person does not type a field.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SystemFill {
    /// Never typed: the system moves it (the status of an order, by its steps).
    Always,
    /// Typed on a new record, later changed by its own action (stock).
    AfterCreate,
    /// Made by the system when nobody writes it (the slug, from the name).
    WhenEmpty,
    /// Filled by uploading files; its value is never shown.
    Files,
    /// Never typed: asked by an action and written by it (the reason of a cancellation).
    ByAction,
}

/// `GET /admin/custom-objects/objects` and `GET /objects`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ObjectList {
    pub items: Vec<ObjectDefinition>,
    #[typeshare(serialized_as = "i32")]
    pub total: i64,
    #[typeshare(serialized_as = "i32")]
    pub page: i64,
    #[serde(rename = "pageSize")]
    #[typeshare(serialized_as = "i32")]
    pub page_size: i64,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FieldList {
    pub items: Vec<FieldDefinition>,
    #[typeshare(serialized_as = "i32")]
    pub total: i64,
}

/// `GET /objects/:apiName/schema`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ObjectSchema {
    pub object: ObjectDefinition,
    pub fields: FieldList,
}

/// Which system objects exist after a seed (TS `seeded`).
#[typeshare]
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SeededFlags {
    pub category: bool,
    pub customer: bool,
    pub product: bool,
    pub order: bool,
}

/// `POST /admin/custom-objects/seed-builtin`. The record seeds and the FK-kind upgrades of the TS
/// seed do not exist in Rust (no legacy data, S4): those members are always 0.
#[typeshare]
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SeedReport {
    pub seeded: SeededFlags,
    #[serde(rename = "fieldsInserted")]
    #[typeshare(serialized_as = "i32")]
    pub fields_inserted: i64,
    #[serde(rename = "fieldsUpgraded")]
    #[typeshare(serialized_as = "i32")]
    pub fields_upgraded: i64,
    #[serde(rename = "objectsAlreadyPresent")]
    pub objects_already_present: Vec<String>,
    #[serde(rename = "categoryRecordsSeeded")]
    #[typeshare(serialized_as = "i32")]
    pub category_records_seeded: i64,
    #[serde(rename = "productRecordsSeeded")]
    #[typeshare(serialized_as = "i32")]
    pub product_records_seeded: i64,
}

/// A record (TS `RecordDTO`, T10b): `data` keyed by payload key (the field api name without `__c`).
/// `ownerId` / `lastModifiedBy` are `null` only when that user no longer exists.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RecordDto {
    pub id: String,
    #[serde(rename = "objectId")]
    pub object_id: String,
    pub data: Value,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
    #[serde(rename = "deletedAt")]
    pub deleted_at: Option<String>,
    #[serde(rename = "ownerId")]
    pub owner_id: Option<String>,
    #[serde(rename = "lastModifiedBy")]
    pub last_modified_by: Option<String>,
    /// Only for a Product, to who may see its pictures: the ids of the live ones, the main one
    /// first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pictures: Option<Vec<String>>,
}
/// `GET /objects/:apiName/records` in the default cursor mode: `{items, nextCursor, pageSize}`
/// plus `total` only when `?total=true` (the member is then absent otherwise). `nextCursor` is
/// `null` on the last page.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RecordCursorPage {
    pub items: Vec<RecordDto>,
    #[serde(rename = "nextCursor")]
    pub next_cursor: Option<String>,
    #[serde(rename = "pageSize")]
    #[typeshare(serialized_as = "i32")]
    pub page_size: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[typeshare(serialized_as = "Option<i32>")]
    pub total: Option<i64>,
}

/// `GET /objects/:apiName/records?legacy=offset`: `{items, total, page, pageSize}`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RecordOffsetPage {
    pub items: Vec<RecordDto>,
    #[typeshare(serialized_as = "i32")]
    pub total: i64,
    #[typeshare(serialized_as = "i32")]
    pub page: i64,
    #[serde(rename = "pageSize")]
    #[typeshare(serialized_as = "i32")]
    pub page_size: i64,
}
