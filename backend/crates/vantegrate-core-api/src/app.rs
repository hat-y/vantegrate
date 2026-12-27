use std::sync::Arc;
use std::time::Instant;

use axum::Router;
use axum::middleware::{from_fn, from_fn_with_state};
use axum::routing::get;
use vantegrate_core_auth::{ForgotLimiter, LoginLimiter};
use vantegrate_core_mailer::Mailer;
use vantegrate_core_outbound::Outbound;
use vantegrate_core_storage::Storage;
use vantegrate_core_store::Store;

use crate::abuse_limit::AbuseLimiter;
use crate::relays::Relays;
use crate::web_chat_limit::WebChatLimiter;

use crate::config::Config;
use crate::error::ApiError;
use crate::{
    auth, custom_objects, groups, hardening, health, muting, objects, permission_sets, roles,
    tenancy, users,
};

#[derive(Clone)]
pub struct AppState {
    pub store: Store,
    pub config: Arc<Config>,
    /// Login rate limiter (S18), shared by every request of this process.
    pub limiter: Arc<LoginLimiter>,
    /// Budgets of password recovery requests (user-onboarding S4).
    pub forgot_limiter: Arc<ForgotLimiter>,
    /// SMTP mailer of the invitation and recovery emails; not configured = it refuses to send.
    pub mailer: Mailer,
    /// Abuse limits of the public web chat (T64, D59), shared by every request of this process.
    pub web_chat_limiter: Arc<WebChatLimiter>,
    /// Burst limits of the webhooks and VantiOS.
    pub abuse_limiter: Arc<AbuseLimiter>,
    /// OpenRouter and n8n clients (T36); a section that is not configured answers
    /// `UPSTREAM_NOT_CONFIGURED` when used.
    pub outbound: Outbound,
    /// Object storage (T37); not configured answers `STORAGE_NOT_CONFIGURED` (503) when used.
    pub storage: Storage,
    /// Model calls that may outlive their request; a shutdown waits for them.
    pub relays: Relays,
    pub started: Instant,
}

pub fn router(state: AppState) -> Router {
    // Business routes are added here; everything under /api/v1 is tenant-scoped.
    let v1 = Router::new()
        .nest(
            "/auth",
            auth::routes()
                .merge(crate::onboarding::public_routes())
                .merge(users::email_change_public_routes())
                .merge(crate::login_as::auth_routes())
                .merge(crate::settings::public_brand_routes()),
        )
        .nest("/arconte", crate::arconte::routes())
        .nest("/roles", roles::routes())
        .nest("/permission-sets", permission_sets::routes())
        .nest("/permission-set-groups", groups::routes())
        .nest("/muting-permission-sets", muting::routes())
        .nest(
            "/users",
            users::routes().merge(crate::user_photos::user_routes()),
        )
        .nest(
            "/admin/users",
            crate::onboarding::admin_routes()
                .merge(crate::profile::admin_routes())
                .merge(users::admin_routes())
                .merge(crate::user_photos::admin_routes())
                .merge(crate::login_as::admin_routes()),
        )
        .nest(
            "/me",
            crate::profile::routes()
                .merge(crate::user_photos::me_routes())
                .merge(crate::me_account::routes()),
        )
        .nest("/admin/custom-objects", custom_objects::routes())
        .nest("/objects", objects::routes())
        .nest("/n8n/orders", crate::orders_n8n::routes())
        .nest("/agent/llm", crate::agent_llm::routes())
        .nest("/navigation", crate::navigation::routes())
        .nest("/ai", crate::vantios::routes())
        .nest("/admin/vantios", crate::vantios::admin_routes())
        .nest("/admin/ai-usage", crate::ai_usage::routes())
        .nest("/admin/lab", crate::agent_lab::routes())
        .nest(
            "/admin/external-credentials",
            crate::external_credentials::routes(),
        )
        .nest("/admin/email-mailboxes", crate::email_mailboxes::routes())
        .nest("/admin/navigation", crate::navigation_admin::routes())
        .nest(
            "/sellium",
            crate::sellium_panel::routes()
                .merge(crate::sellium_stock::routes())
                .merge(crate::duplicates::routes())
                .merge(crate::sellium_import::routes()),
        )
        .nest("/admin/settings", crate::settings::routes())
        .nest(
            "/admin/integrations/channels",
            crate::channel_integrations::routes(),
        )
        .fallback(|| async { ApiError::not_found() })
        .layer(from_fn_with_state(state.clone(), tenancy::resolve_tenant));

    // Legacy paths for external consumers (T44, D49): same tenancy and hardening, own prefix.
    // Only the public routes the Bravik landing calls from the browser get CORS (D69); every
    // other route (authenticated, console, n8n, webhooks) stays same-origin without headers.
    let public_cors = crate::cors::apply(
        Router::new()
            .merge(crate::catalog::routes())
            .merge(crate::chat_web::routes()),
        &state.config.cors_allowed_origins,
    );
    let legacy = Router::new()
        .merge(crate::assistant_runtime::routes())
        .merge(public_cors)
        .merge(crate::chat_web::page_routes())
        .merge(crate::customers_agent::routes())
        .merge(crate::chat_console::routes())
        .merge(crate::chat_folders_admin::routes())
        .merge(crate::chat_provider::routes())
        .merge(crate::chat_summary::routes())
        .merge(crate::media::routes())
        .layer(from_fn_with_state(state.clone(), tenancy::resolve_tenant));

    let routes = Router::new()
        .route("/health", get(health::health))
        .route("/livez", get(health::livez))
        .route("/readyz", get(health::readyz))
        // Caddy's on-demand TLS `ask`: internal only (never routed from the public hosts).
        .route("/internal/tenant-status", get(health::tenant_status))
        .nest("/api/v1", v1)
        // Meta's callback names the tenant in the path (S40): no Host-based resolution.
        .merge(crate::meta_webhook::routes())
        // n8n's inbound mail names its tenant by recipient, not by Host: no Host-based resolution.
        .merge(crate::email_intake::routes())
        .merge(legacy)
        .fallback(|| async { ApiError::not_found() })
        .layer(from_fn(crate::origin_guard::guard));
    hardening::harden(routes, &state.config.limits).with_state(state)
}
