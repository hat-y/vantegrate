//! S20: every route of Sellium and Arconte that changes something is listed, with what lets a
//! person through, in `backend/tests/fixtures/sellium_arconte_routes.txt`. The routes are read
//! from the router the server runs ([`crate::app::router`]), so it does not matter which file
//! declares one or how it is written. Every changing route of the server outside [`PLATFORM`] must
//! be listed. The listed ones are called against a running server by `orders_rust::read_only`.
//!
//! What stays invisible here:
//! * a change made by a GET or HEAD handler;
//! * an action chosen inside a handler (`{action}`, a field of the body);
//! * whatever a middleware or the router's own fallback answers by itself;
//! * a Sellium or Arconte route mounted under one of the [`PLATFORM`] paths;
//! * the grant a handler asks: the listed text is checked by `orders_rust::read_only`, not here.
//!
//! The reader parses the `Debug` text of axum's router. An axum upgrade that changes that text
//! fails `the_reader_of_the_router_sees_every_way_a_route_is_added` rather than hiding routes.

use std::collections::BTreeSet;
use std::sync::Arc;
use std::time::Instant;

use axum::Router;
use vantegrate_core_auth::{ForgotLimiter, LoginLimiter};
use vantegrate_core_mailer::Mailer;
use vantegrate_core_outbound::Outbound;
use vantegrate_core_storage::Storage;
use vantegrate_core_store::Store;

use crate::abuse_limit::AbuseLimiter;
use crate::app::{AppState, router};
use crate::config::Config;
use crate::web_chat_limit::WebChatLimiter;

const LISTED: &str = include_str!("../../../tests/fixtures/sellium_arconte_routes.txt");

/// The paths of the rest of the platform: identity, permissions, Setup of the platform, VantiOS.
const PLATFORM: &[&str] = &[
    "/api/v1/auth",
    "/api/v1/me",
    "/api/v1/users",
    "/api/v1/roles",
    "/api/v1/permission-sets",
    "/api/v1/permission-set-groups",
    "/api/v1/muting-permission-sets",
    "/api/v1/navigation",
    "/api/v1/ai",
    "/api/v1/admin/users",
    "/api/v1/admin/custom-objects",
    "/api/v1/admin/navigation",
    "/api/v1/admin/external-credentials",
    "/api/v1/admin/vantios",
];

const KINDS: [&str; 6] = ["grant", "owner", "open", "provider", "signature", "public"];

/// `(METHOD, path)` of everything `app` routes that is not a plain read. A route whose methods
/// cannot be told (`any`, a mounted service) is `ANY`, which no line of the list can declare.
fn changing_routes<S>(app: &Router<S>) -> BTreeSet<(String, String)> {
    let text = format!("{app:?}");
    let table = between(
        &text,
        "path_router: PathRouter { routes: {",
        "}, node: Node {",
    );
    let paths = between(&text, "node: Node { paths: {", "} }");
    let path_of = |id: &str| {
        let after = paths
            .split_once(&format!("RouteId({id}): \""))
            .unwrap_or_else(|| panic!("no path for route {id}"))
            .1;
        after
            .split_once('"')
            .expect("end of the path")
            .0
            .to_string()
    };
    let mut out = BTreeSet::new();
    let endpoints: Vec<&str> = table.split("RouteId(").skip(1).collect();
    assert_eq!(
        endpoints.len(),
        paths.matches("RouteId(").count(),
        "every route has an endpoint"
    );
    for endpoint in endpoints {
        let (id, rest) = endpoint.split_once("): ").expect("an endpoint");
        let path = path_of(id);
        let mut add = |method: &str| out.insert((method.to_string(), path.clone()));
        if !rest.starts_with("MethodRouter(") {
            add("ANY");
            continue;
        }
        let value = |name: &str| between(rest, &format!(" {name}: "), ", ");
        if !value("fallback").starts_with("Default(") {
            add("ANY");
        }
        for name in ["delete", "patch", "post", "put", "trace", "connect"] {
            if value(name) != "None" {
                add(&name.to_uppercase());
            }
        }
    }
    out
}

fn between<'a>(text: &'a str, start: &str, end: &str) -> &'a str {
    text.split_once(start)
        .and_then(|(_, rest)| rest.split_once(end))
        .unwrap_or_else(|| panic!("the router no longer prints `{start}`"))
        .0
}

fn server() -> Router {
    let config = Config::from_lookup(|name| {
        Some(match name {
            "DATABASE_URL" => "postgres://nobody@127.0.0.1:1/nothing".to_string(),
            "JWT_SECRET" => "0123456789abcdef0123456789abcdef".to_string(),
            "BASE_DOMAIN" => "localhost".to_string(),
            _ => return None,
        })
    })
    .expect("a minimal configuration");
    router(AppState {
        store: Store::connect_lazy(config.database_url.expose()).expect("a lazy pool"),
        outbound: Outbound::new(&config.outbound).expect("outbound"),
        storage: Storage::new(None).expect("storage"),
        limiter: Arc::new(LoginLimiter::new(config.rate_limit.clone())),
        forgot_limiter: Arc::new(ForgotLimiter::new(config.forgot_limits.clone())),
        mailer: Mailer::disabled(),
        web_chat_limiter: Arc::new(WebChatLimiter::new(config.web_chat_limits.clone())),
        abuse_limiter: Arc::new(AbuseLimiter::new(config.abuse_limits.clone())),
        config: Arc::new(config),
        relays: Default::default(),
        started: Instant::now(),
    })
}

fn listed() -> BTreeSet<(String, String)> {
    let mut out = BTreeSet::new();
    for line in LISTED.lines() {
        if line.trim().is_empty() || line.starts_with('#') {
            continue;
        }
        let parts: Vec<&str> = line.split_whitespace().collect();
        let [method, path, kind, ..] = parts.as_slice() else {
            panic!("METHOD PATH KIND text: {line}");
        };
        assert!(KINDS.contains(kind), "unknown kind: {line}");
        assert!(
            parts.len() > 3 || matches!(*kind, "provider" | "signature" | "public"),
            "say what lets a person through: {line}"
        );
        assert!(
            out.insert(((*method).to_string(), (*path).to_string())),
            "listed twice: {line}"
        );
    }
    out
}

fn of_the_platform(path: &str) -> bool {
    PLATFORM.iter().any(|prefix| {
        path.strip_prefix(prefix)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    })
}

#[tokio::test]
async fn every_changing_route_of_sellium_and_arconte_is_listed_with_its_grant() {
    let found: BTreeSet<_> = changing_routes(&server())
        .into_iter()
        .filter(|(_, path)| !of_the_platform(path))
        .collect();
    let listed = listed();
    let missing: Vec<_> = found.difference(&listed).collect();
    let gone: Vec<_> = listed.difference(&found).collect();
    assert!(missing.is_empty(), "not listed with a grant: {missing:?}");
    assert!(gone.is_empty(), "listed but not routed: {gone:?}");
}

#[test]
fn the_reader_of_the_router_sees_every_way_a_route_is_added() {
    use axum::routing::{MethodFilter, any_service};
    use axum::routing::{MethodRouter, any, delete, get, on, post, post_service, put};

    async fn nothing() {}
    fn helper() -> MethodRouter {
        put(nothing).patch(nothing)
    }
    let service = tower::service_fn(|_: axum::extract::Request| async {
        Ok::<_, std::convert::Infallible>(axum::response::Response::new(axum::body::Body::empty()))
    });
    let app: Router = Router::new()
        .route("/read", get(nothing))
        .route("/both", get(nothing).post(nothing))
        .route("/helper", helper())
        .route("/filtered", on(MethodFilter::DELETE, nothing))
        .route("/post-service", post_service(service))
        .route("/any", any(nothing))
        .route("/any-service", any_service(service))
        .route_service("/mounted", service)
        .merge(Router::new().route("/merged", delete(nothing)))
        .nest("/nested", Router::new().route("/inside", post(nothing)))
        .layer(axum::middleware::from_fn(
            |request: axum::extract::Request, next: axum::middleware::Next| async move {
                next.run(request).await
            },
        ));
    let found: Vec<String> = changing_routes(&app)
        .into_iter()
        .map(|(method, path)| format!("{method} {path}"))
        .collect();
    assert_eq!(
        found,
        [
            "ANY /any",
            "ANY /any-service",
            "ANY /mounted",
            "DELETE /filtered",
            "DELETE /merged",
            "PATCH /helper",
            "POST /both",
            "POST /nested/inside",
            "POST /post-service",
            "PUT /helper",
        ]
    );
}
