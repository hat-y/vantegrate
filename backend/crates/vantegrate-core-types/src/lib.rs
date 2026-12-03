//! Shared contract types (DTOs) used by the API and, via generated bindings, by clients.

pub mod problem;
pub mod tenant;

pub use problem::{FieldError, PROBLEM_CONTENT_TYPE, Problem};
pub use tenant::TenantContext;
