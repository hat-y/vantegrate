//! Background job wiring (T38, ADR-0001 D44): the one place where modules register the handler of
//! their queue. `serve` starts the runner only when a handler is registered.

use std::sync::Arc;
use vantegrate_core_jobs::{JobRunner, RunnerConfig};
use vantegrate_core_outbound::Outbound;
use vantegrate_core_storage::Storage;

use vantegrate_core_store::Store;
use vantegrate_core_store::secrets::SecretKeys;

use crate::chat_bot::TurnSettings;
use crate::chat_dispatch::{DispatchConfig, Dispatcher};

pub fn runner(
    store: Store,
    outbound: Outbound,
    storage: Storage,
    keys: Option<Arc<SecretKeys>>,
    turns: TurnSettings,
) -> JobRunner {
    let runner = JobRunner::new(store, RunnerConfig::default());
    // Chat bot (T63): one n8n call per debounced burst of inbound messages.
    let runner = crate::chat_bot::register(runner, outbound.clone(), Arc::new(turns));
    // Arconte reading (T7 of arconte-os): one OpenRouter call per uploaded or reprocessed document.
    let runner =
        crate::arconte_reading::register(runner, outbound.clone(), storage.clone(), keys.clone());
    // Laboratory tests (L5b): a few readings per job, then the next slice.
    let runner =
        crate::lab_engine::register(runner, outbound.clone(), storage.clone(), keys.clone());
    // Files uploaded to become cases (L7a): one reading per job.
    let runner =
        crate::lab_reading::register(runner, outbound.clone(), storage.clone(), keys.clone());
    // Sessions unused for 90 days (setup-vantegrate-look T13).
    let runner = crate::session_retention::register(runner);
    // Arconte WhatsApp intake (T11): downloads the media of an inbound message into a document.
    crate::arconte_whatsapp::register(runner, outbound, storage, keys)
}

/// The outbound chat dispatcher (T66): the only sender of bot and operator replies. Not a job
/// handler (see `chat_dispatch`): the outbox is its own queue. `None` when switched off.
pub fn dispatcher(
    store: Store,
    outbound: Outbound,
    keys: Option<Arc<SecretKeys>>,
    cfg: DispatchConfig,
) -> Option<Dispatcher> {
    cfg.enabled
        .then(|| Dispatcher::new(store, outbound, keys, cfg))
}
