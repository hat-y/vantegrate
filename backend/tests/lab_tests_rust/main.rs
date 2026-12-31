//! The tests of the Laboratory (L5b, S22-S25, S32): `/api/v1/admin/lab/tests` against the running
//! server, whose `lab.tests` queue calls a stand-in OpenRouter served by this process
//! (`OPENROUTER_STUB_ADDR`). Every test builds its own company. Run with `--test-threads=1`.

#[path = "../arconte_intake_rust/stub.rs"]
#[allow(dead_code)] // shared with other suites
mod stub;

mod access;
mod engine;
mod instruction_tests;
mod instructions;
mod line_details;
mod migration;
mod models;
mod permissions;
mod publications;
mod reviews;
mod support;
