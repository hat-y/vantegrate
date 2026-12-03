//! Vantegrate API server. Subcommands: `serve` (default), `migrate`, `seed-dev`.

use std::process::ExitCode;
use std::sync::Arc;
use std::time::Instant;

use vantegrate_core_api::app::{AppState, router};
use vantegrate_core_api::config::{AdminConfig, Config};
use vantegrate_core_api::telemetry;
use vantegrate_core_store::{Store, seed};

#[tokio::main]
async fn main() -> ExitCode {
    let cmd = std::env::args().nth(1).unwrap_or_else(|| "serve".into());
    let result = match cmd.as_str() {
        "serve" => serve().await,
        "migrate" => migrate().await,
        "seed-dev" => seed_dev().await,
        other => Err(format!(
            "unknown command '{other}' (expected serve | migrate | seed-dev)"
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
        .map_err(|e| e.to_string())?;
    let listener = tokio::net::TcpListener::bind(config.bind_addr)
        .await
        .map_err(|e| format!("bind {}: {e}", config.bind_addr))?;
    tracing::info!(addr = %config.bind_addr, base_domain = %config.base_domain, "listening");
    let state = AppState {
        store,
        config: Arc::new(config),
        started: Instant::now(),
    };
    axum::serve(listener, router(state))
        .with_graceful_shutdown(shutdown_signal())
        .await
        .map_err(|e| e.to_string())
}

async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
}

async fn admin_store() -> Result<(Store, AdminConfig), String> {
    let cfg = AdminConfig::from_env().map_err(|e| e.to_string())?;
    let store = Store::connect(cfg.migration_database_url.expose(), 2)
        .await
        .map_err(|e| e.to_string())?;
    Ok((store, cfg))
}

async fn migrate() -> Result<(), String> {
    let (store, _) = admin_store().await?;
    store.migrate().await.map_err(|e| e.to_string())?;
    println!("migrations applied");
    Ok(())
}

async fn seed_dev() -> Result<(), String> {
    let (store, cfg) = admin_store().await?;
    let password = cfg
        .seed_password
        .ok_or("missing required environment variable SEED_PASSWORD")?;
    let hash = vantegrate_core_auth::hash_password(password.expose()).map_err(|e| e.to_string())?;
    seed::dev(&store, &hash).await.map_err(|e| e.to_string())?;
    println!("seeded tenants acme, globex");
    Ok(())
}
