//! Background job wiring (T38, ADR-0001 D44): the one place where modules register the handler of
//! their queue. T42 adds the chat inbound batcher here; until then the runner has no handler and
//! `serve` does not start it.

use vantegrate_core_jobs::{JobRunner, RunnerConfig};
use vantegrate_core_store::Store;

pub fn runner(store: Store) -> JobRunner {
    JobRunner::new(store, RunnerConfig::default())
}
