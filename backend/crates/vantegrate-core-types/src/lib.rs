//! Shared contract types (DTOs) used by the API and, via generated bindings, by clients.

pub mod auth;
pub mod problem;

pub use problem::{FieldError, PROBLEM_CONTENT_TYPE, Problem};
