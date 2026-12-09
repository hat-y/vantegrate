//! Background job wiring (T38, ADR-0001 D44): the one place where modules register the handler of
//! their queue. `serve` starts the runner only when a handler is registered.

use vantegrate_core_jobs::{JobRunner, RunnerConfig};
use vantegrate_core_outbound::Outbound;
use vantegrate_core_store::Store;

pub fn runner(store: Store, outbound: Outbound) -> JobRunner {
    let runner = JobRunner::new(store, RunnerConfig::default());
    // Chat bot (T63): one n8n call per debounced burst of inbound messages.
    crate::chat_bot::register(runner, outbound)
}
