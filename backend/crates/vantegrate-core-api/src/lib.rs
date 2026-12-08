//! Axum routers (foundations: config, problem+json, tenancy, health, hardening).

pub mod app;
pub mod auth;
pub mod capability;
pub mod client_ip;
pub mod config;
pub mod custom_fields;
pub mod custom_objects;
pub mod error;
pub mod groups;
pub mod hardening;
pub mod health;
pub mod muting;
pub mod objects;
pub mod permission_sets;
pub mod record_list;
pub mod records;
pub mod request_context;
pub mod roles;
pub mod sharing;
pub mod sharing_rules;
pub mod shutdown;
pub mod telemetry;
pub mod tenancy;
pub mod users;
pub mod validation;
pub mod views;
