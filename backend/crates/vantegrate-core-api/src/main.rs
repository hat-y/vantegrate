//! Vantegrate API server. Subcommands: `serve` (default), `migrate`, `seed-dev`, `provision`.

use std::process::ExitCode;
use std::sync::Arc;
use std::time::Instant;

use vantegrate_core_api::abuse_limit::AbuseLimiter;
use vantegrate_core_api::app::{AppState, router};
use vantegrate_core_api::chat_bot::TurnSettings;
use vantegrate_core_api::config::{AdminConfig, Config};
use vantegrate_core_api::fiscal_code::{READ_QR, read_qr_command};
use vantegrate_core_api::web_chat_limit::WebChatLimiter;
use vantegrate_core_api::{background, shutdown, telemetry};
use vantegrate_core_auth::{ForgotLimiter, LoginLimiter};
use vantegrate_core_mailer::Mailer;
use vantegrate_core_outbound::Outbound;
use vantegrate_core_storage::Storage;
use vantegrate_core_store::{Store, seed};

#[tokio::main]
async fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let cmd = args.first().cloned().unwrap_or_else(|| "serve".into());
    let result = match cmd.as_str() {
        "serve" => serve().await,
        "migrate" => migrate().await,
        "seed-dev" => seed_dev().await,
        "provision" => provision(&args[1..]).await,
        // Run by the server itself, one per file.
        READ_QR => read_qr_command(&args[1..]),
        other => Err(format!(
            "unknown command '{other}' (expected serve | migrate | seed-dev | provision)"
        )),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(msg) => {
            eprintln!("error: {msg}");
            ExitCode::FAILURE
        }
    }
}

async fn serve() -> Result<(), String> {
    let config = Config::from_env().map_err(|e| e.to_string())?;
    telemetry::init(&config.log_filter);
    let store = Store::connect(config.database_url.expose(), config.database_pool_max)
        .await
        .map_err(|e| e.to_string())?
        .with_tenant_cache(config.tenant_cache_ttl, config.tenant_cache_max_entries);
    let listener = tokio::net::TcpListener::bind(config.bind_addr)
        .await
        .map_err(|e| format!("bind {}: {e}", config.bind_addr))?;
    tracing::info!(addr = %config.bind_addr, base_domain = %config.base_domain, "listening");
    let drain = config.shutdown_drain;
    let outbound =
        Outbound::new(&config.outbound).map_err(|e| format!("outbound HTTP client: {e}"))?;
    let storage =
        Storage::new(config.storage.as_ref()).map_err(|e| format!("object storage client: {e}"))?;
    if !storage.is_configured() {
        tracing::info!("object storage is not configured (STORAGE_S3_*)");
    }
    let mailer = Mailer::new(&config.mailer).map_err(|e| format!("mailer: {e}"))?;
    if !mailer.is_configured() {
        tracing::info!("the mailer is not configured (SMTP_USERNAME / SMTP_PASSWORD)");
    }
    // Background jobs (T38): modules register their queue handlers in `background::runner`
    // (chat bot, T63). With none registered nothing is spawned.
    let jobs = background::runner(
        store.clone(),
        outbound.clone(),
        storage.clone(),
        config.channel_keys.clone(),
        TurnSettings {
            secret: config.jwt_secret.clone(),
            public_url_template: config.public_web_url_template.clone(),
        },
    );
    // VantiOS retention (S16): the handler of its daily purge job, scheduled below.
    let jobs = vantegrate_core_api::vantios::retention::register(jobs, storage.clone());
    // Outbound chat dispatcher (T66): its own loop over the outbox, drained like the runner.
    let dispatcher = background::dispatcher(
        store.clone(),
        outbound.clone(),
        config.channel_keys.clone(),
        config.chat_dispatch.clone(),
    );
    let state = AppState {
        store,
        outbound,
        storage,
        limiter: Arc::new(LoginLimiter::new(config.rate_limit.clone())),
        forgot_limiter: Arc::new(ForgotLimiter::new(config.forgot_limits.clone())),
        mailer,
        web_chat_limiter: Arc::new(WebChatLimiter::new(config.web_chat_limits.clone())),
        abuse_limiter: Arc::new(AbuseLimiter::new(config.abuse_limits.clone())),
        config: Arc::new(config),
        relays: Default::default(),
        started: Instant::now(),
    };
    // Direct IMAP reading of the clients' mailboxes (email-imap-reader T1): its handler needs the
    // whole `AppState` (it delivers through `email_intake::ingest`), so it is registered here.
    let jobs = vantegrate_core_api::email_imap::register(jobs, state.clone());
    let signalled =
        shutdown::signal_listener().map_err(|e| format!("install signal handlers: {e}"))?;
    let (stop_tx, stop_rx) = tokio::sync::watch::channel(false);
    let dispatch_task = dispatcher.map(|d| tokio::spawn(d.run(stop_rx.clone(), drain)));
    let retention_task = tokio::spawn(vantegrate_core_api::vantios::retention::schedule(
        state.store.clone(),
        stop_rx.clone(),
    ));
    let sessions_task = tokio::spawn(vantegrate_core_api::session_retention::schedule(
        state.store.clone(),
        stop_rx.clone(),
    ));
    let email_imap_task = state.config.email_imap_enabled.then(|| {
        tokio::spawn(vantegrate_core_api::email_imap::schedule(
            state.store.clone(),
            stop_rx.clone(),
        ))
    });
    let relays = state.relays.clone();
    let stop_asked = Arc::new(std::sync::OnceLock::new());
    let asked = stop_asked.clone();
    let jobs_task = (!jobs.is_empty()).then(|| tokio::spawn(jobs.run(stop_rx, drain)));
    let outcome = shutdown::serve(
        listener,
        router(state),
        async move {
            let signal = signalled.await;
            tracing::info!(
                signal,
                drain_secs = drain.as_secs(),
                "shutdown requested, draining"
            );
            let _ = asked.set(Instant::now());
            let _ = stop_tx.send(true);
        },
        drain,
    )
    .await
    .map_err(|e| e.to_string())?;
    // The gateway's calls outlive their requests: each stores its cost before the process leaves.
    // Only once no request is left to start another, within what remains of the same limit.
    let left = drain.saturating_sub(stop_asked.get().map_or(drain, Instant::elapsed));
    if !relays.drain(left).await {
        tracing::warn!("model calls drain timed out, they were cut");
    }
    let _ = retention_task.await;
    let _ = sessions_task.await;
    if let Some(task) = email_imap_task {
        let _ = task.await;
    }
    if let Some(task) = jobs_task {
        // The runner drains concurrently with the HTTP server and honours the same timeout.
        match task.await {
            Ok(vantegrate_core_jobs::RunOutcome::Drained) => {
                tracing::info!("job runner drained");
            }
            Ok(vantegrate_core_jobs::RunOutcome::DrainTimedOut) => {
                tracing::warn!("job runner drain timed out, running jobs were released");
            }
            Err(e) => tracing::error!(error = %e, "job runner task failed"),
        }
    }
    if let Some(task) = dispatch_task {
        match task.await {
            Ok(vantegrate_core_api::chat_dispatch::DispatchOutcome::Drained) => {
                tracing::info!("chat dispatcher drained");
            }
            Ok(vantegrate_core_api::chat_dispatch::DispatchOutcome::DrainTimedOut) => {
                tracing::warn!("chat dispatcher drain timed out, claimed rows will be reclaimed");
            }
            Err(e) => tracing::error!(error = %e, "chat dispatcher task failed"),
        }
    }
    match outcome {
        shutdown::Outcome::Drained => tracing::info!("graceful shutdown complete"),
        shutdown::Outcome::DrainTimedOut => {
            tracing::warn!("drain timeout exceeded, abandoning in-flight requests");
        }
    }
    Ok(())
}

async fn admin_store() -> Result<(Store, AdminConfig), String> {
    let cfg = AdminConfig::from_env().map_err(|e| e.to_string())?;
    let store = Store::connect(cfg.migration_database_url.expose(), 2)
        .await
        .map_err(|e| e.to_string())?;
    Ok((store, cfg))
}

async fn migrate() -> Result<(), String> {
    // What a migration reports (RAISE NOTICE, e.g. 0086's backfill) is shown to who runs it.
    telemetry::init(
        &std::env::var("LOG_FILTER").unwrap_or_else(|_| "warn,sqlx::postgres::notice=info".into()),
    );
    let (store, _) = admin_store().await?;
    store.migrate().await.map_err(|e| e.to_string())?;
    println!("migrations applied");
    // The global knowledge of VantiOS (S1): the Markdown embedded in this binary, written with
    // THIS owner connection because the RLS policies refuse global rows to the app role.
    let report = vantegrate_core_api::vantios::knowledge::sync(&store).await?;
    println!(
        "knowledge synced ({} written, {} deleted)",
        report.written, report.deleted
    );
    embed_knowledge(&store).await;
    Ok(())
}

/// Vectors of the global knowledge (S3, T6). NEVER fails `migrate`: no OpenRouter key or a failed
/// call is a warning, the rows keep no vector (full-text search still answers) and the next
/// `migrate` tries again.
async fn embed_knowledge(store: &Store) {
    let config =
        match vantegrate_core_outbound::OutboundConfig::from_lookup(|k| std::env::var(k).ok()) {
            Ok(config) => config,
            Err(e) => {
                eprintln!("warning: knowledge embeddings skipped ({e}); full-text search only");
                return;
            }
        };
    let Ok(outbound) = Outbound::new(&config) else {
        eprintln!(
            "warning: knowledge embeddings skipped (outbound HTTP client); full-text search only"
        );
        return;
    };
    let Ok(embedder) = outbound.embedder() else {
        eprintln!(
            "warning: knowledge embeddings skipped (no OpenRouter key: CHAT_OPENROUTER_KEY); full-text search only"
        );
        return;
    };
    let model = embedder.default_model().to_string();
    let report =
        vantegrate_core_api::vantios::knowledge::embed_pending(store, embedder, &model).await;
    println!(
        "knowledge embeddings ({} embedded, model {model})",
        report.embedded
    );
    if let Some(why) = report.failed {
        eprintln!(
            "warning: knowledge embeddings incomplete ({why}); the rest are searched by text only"
        );
    }
}

async fn seed_dev() -> Result<(), String> {
    let (store, cfg) = admin_store().await?;
    let password = cfg
        .seed_password
        .ok_or("missing required environment variable SEED_PASSWORD")?;
    let hash = vantegrate_core_auth::hash_password(password.expose()).map_err(|e| e.to_string())?;
    let loaded = seed::load_fixtures(&cfg.seed_tenants_dir).map_err(|e| e.to_string())?;
    for path in &loaded.skipped {
        println!(
            "skipping {}: dev_fixture is not true (not a dev fixture)",
            path.display()
        );
    }
    let fixtures = loaded.fixtures;
    seed::dev(&store, &hash, &fixtures)
        .await
        .map_err(|e| e.to_string())?;
    let slugs: Vec<_> = fixtures.iter().map(|f| f.slug.as_str()).collect();
    println!("seeded dev fixture tenants {}", slugs.join(", "));
    Ok(())
}

/// Production tenant provisioning (see `provision.rs`): `provision --file <tenant.toml> [--dry-run]`. Invites
/// every user it creates by e-mail and prints `invited<TAB>email` on stdout for each mail sent
/// (no secrets); everything else goes to stderr. Exits non-zero if any invitation was not sent.
async fn provision(args: &[String]) -> Result<(), String> {
    let parsed = vantegrate_core_api::provision::parse_args(args)?;
    let file = parsed.file;
    if parsed.dry_run {
        // Prints the plan only: no mailer, nothing written.
        let (store, _) = admin_store().await?;
        return vantegrate_core_api::provision::dry_run(&store, &file).await;
    }
    // Before the database: without a mailer nobody could enter the tenant being created.
    let delivery = vantegrate_core_api::provision::Delivery::from_env()?;
    let (store, _) = admin_store().await?;
    let report = vantegrate_core_api::provision::run(&store, &file, &delivery).await?;
    for email in &report.invited {
        println!("invited\t{email}");
    }
    eprintln!(
        "provisioned {}: {} invitation(s) sent",
        file.display(),
        report.invited.len()
    );
    for (email, reason) in &report.failed {
        eprintln!("invitation not sent to {email}: {reason}");
    }
    if report.failed.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "{} invitation(s) not sent; the data is saved: fix the mailer and run provision again to re-invite them",
            report.failed.len()
        ))
    }
}
