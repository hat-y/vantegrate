//! Shared contract types (DTOs) used by the API and, via generated bindings, by clients.

pub mod agent_lab;
pub mod ai_usage;
pub mod arconte;
pub mod arconte_console;
pub mod arconte_documents;
pub mod assistant_runtime;
pub mod auth;
pub mod catalog;
pub mod channel_integrations;
pub mod chat;
pub mod custom_objects;
pub mod duplicates;
pub mod email;
pub mod email_mailbox;
pub mod external_credentials;
pub mod grants;
pub mod groups;
pub mod media;
pub mod modules;
pub mod muting;
pub mod navigation;
pub mod onboarding;
pub mod orders;
pub mod permission_sets;
pub mod problem;
pub mod roles;
pub mod sellium_import;
pub mod sellium_panel;
pub mod sellium_stock;
pub mod settings;
pub mod sharing;
pub mod users;
pub mod vantios;
pub mod views;

pub use email::canonical_email;
pub use problem::{FieldError, PROBLEM_CONTENT_TYPE, Problem};
