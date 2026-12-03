use std::sync::Arc;
use std::time::Instant;

use axum::Router;
use axum::middleware::{from_fn, from_fn_with_state};
use axum::routing::get;
use tower_http::catch_panic::CatchPanicLayer;
use vantegrate_core_store::Store;

use crate::config::Config;
use crate::error::ApiError;
use crate::{health, request_context, tenancy};

#[derive(Clone)]
pub struct AppState {
    pub store: Store,
    pub config: Arc<Config>,
    pub started: Instant,
}

pub fn router(state: AppState) -> Router {
    // Business routes (T8+) are added here; everything under /api/v1 is tenant-scoped.
    let v1 = Router::new()
        .fallback(|| async { ApiError::not_found() })
        .layer(from_fn_with_state(state.clone(), tenancy::resolve_tenant));

    Router::new()
        .route("/health", get(health::health))
        .route("/livez", get(health::livez))
        .route("/readyz", get(health::readyz))
        .nest("/api/v1", v1)
        .fallback(|| async { ApiError::not_found() })
        .layer(CatchPanicLayer::new())
        .layer(from_fn(request_context::request_context))
        .with_state(state)
}
