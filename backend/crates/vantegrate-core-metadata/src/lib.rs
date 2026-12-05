//! Metadata engine (T10a, S27): the pure rules of object/field definitions. No I/O.
//!
//! * [`names`]: API-name rules for objects and fields (the TS `resolveStoredApiName` family) and
//!   the capability resource a custom object gets (S21 `object/<resource>`).
//! * [`field_types`]: one strategy per field kind (TS `FieldTypeStrategy`): config validation
//!   (`validateConfigShape`) and value validation (`compileZod`). T10b reuses the value rules.
//! * [`records`]: record data rules (T10b): payload keys, defaults, value validation, patch merge,
//!   `fields=` projection.
//! * [`list`]: the list query rules of the records route (T10c): parameters, filters, the filter
//!   tree, sort and cursor. Pure; the SQL is built by the store.
//! * [`sharing`]: sharing-rule criteria validation (T9d).
//! * [`builtin`]: the core system objects every tenant has (S27).

pub mod builtin;
pub mod field_types;
pub mod list;
pub mod names;
pub mod records;
pub mod sharing;

pub use field_types::{FieldKind, validate_config, validate_value};
