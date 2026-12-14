//! Black-box HTTP conformance suite (odd/tasks/rust-backend-migration.md, T6).
//!
//! The same tests run against the TypeScript baseline (`CONTRACT_TARGET=ts`) and
//! the Rust backend (`CONTRACT_TARGET=rust`). Every deliberate difference between
//! them (docs/adr/0001-rust-api-contract-differences.md) lives in `adapter`;
//! test bodies never branch on the target.
//!
//! Run: `cargo test -p vantegrate-integration-tests --test api_contracts -- --ignored`

#[path = "../common/onboarding.rs"]
mod onboarding;

mod adapter;
mod auth;
mod custom_objects;
mod foundations;
mod groups;
mod muting;
mod permission_sets;
mod records;
mod records_list;
mod roles;
mod sharing;
mod views;
