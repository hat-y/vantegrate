//! Sellium Panel summary (ui-espanol-inicio S8, S11): `GET /api/v1/sellium/panel` over HTTP against
//! the running server (`TENANCY_BASE_URL`, tenants `acme` and `globex`) with superuser SQL
//! (`TENANCY_ADMIN_DATABASE_URL`, bypasses RLS: every query filters by the ids the test made) and
//! `CONTRACT_USERNAME`/`CONTRACT_PASSWORD`. Run with `--test-threads=1`: chat counts are
//! tenant-wide and a test flips globex's licences. Counts are compared before/after, so
//! records of other suites never matter; every record a test makes is soft-deleted at the end.

#[path = "../common/onboarding.rs"]
mod onboarding;

#[path = "../common/licence_guard.rs"]
mod licence_guard;

mod stock_migration;

use base64::Engine;
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

const ACME: &str = "acme.localhost";
const GLOBEX: &str = "globex.localhost";
const PANEL: &str = "/api/v1/sellium/panel";

fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

struct Res {
    status: StatusCode,
    content_type: String,
    body: Value,
}

impl Res {
    fn assert_status(&self, status: u16) -> &Self {
        assert_eq!(self.status.as_u16(), status, "{}", self.body);
        self
    }

    fn assert_problem(&self, status: u16, code: &str) -> &Self {
        self.assert_status(status);
        assert_eq!(self.body["code"], code, "{}", self.body);
        assert!(self.content_type.starts_with("application/problem+json"));
        self
    }

    fn id(&self) -> String {
        self.body["id"].as_str().unwrap().to_string()
    }
}

async fn call(method: Method, host: &str, path: &str, t: Option<&str>, json: Option<Value>) -> Res {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .unwrap();
    let url = format!("{}{path}", env("TENANCY_BASE_URL").trim_end_matches('/'));
    let mut b = client.request(method, url).header("host", host);
    if let Some(t) = t {
        b = b.bearer_auth(t);
    }
    if let Some(j) = json {
        b = b.json(&j);
    }
    let res = b.send().await.expect("request");
    let status = res.status();
    let content_type = res
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_string();
    let body = serde_json::from_slice(&res.bytes().await.unwrap()).unwrap_or(Value::Null);
    Res {
        status,
        content_type,
        body,
    }
}

async fn login(host: &str, email: &str, password: &str) -> String {
    let body = json!({ "email": email, "password": password });
    let res = call(Method::POST, host, "/api/v1/auth/login", None, Some(body)).await;
    assert_eq!(res.status, 200, "login {email}: {}", res.body);
    res.body["accessToken"].as_str().unwrap().to_string()
}

async fn admin(host: &str) -> String {
    login(host, &env("CONTRACT_USERNAME"), &env("CONTRACT_PASSWORD")).await
}

fn sub(token: &str) -> Uuid {
    let payload = token.split('.').nth(1).unwrap();
    let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload)
        .unwrap();
    let claims: Value = serde_json::from_slice(&raw).unwrap();
    claims["sub"].as_str().unwrap().parse().unwrap()
}

fn base(prefix: &str) -> String {
    format!("{prefix}{}", &Uuid::now_v7().simple().to_string()[12..])
}

async fn sql() -> PgPool {
    PgPoolOptions::new()
        .max_connections(2)
        .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap()
}

// ── Users and permissions ──────────────────────────────────────────────────────────────────────

async fn field_keys(host: &str, resource: &str) -> Vec<String> {
    let rows: Vec<(String,)> = sqlx::query_as(
        "SELECT f.api_name FROM field_definitions f \
         JOIN object_definitions o ON o.id = f.object_id AND o.tenant_id = f.tenant_id \
         JOIN tenants t ON t.id = o.tenant_id \
         WHERE t.slug = $1 AND o.permission_resource = $2",
    )
    .bind(host.split('.').next().unwrap())
    .bind(resource)
    .fetch_all(&sql().await)
    .await
    .unwrap();
    rows.into_iter()
        .map(|(n,)| n.strip_suffix("__c").unwrap_or(&n).to_string())
        .collect()
}

/// A fresh user of `host`'s tenant holding `objects` (`(resource, actions)` with read and edit on
/// all their fields) plus `extra` plain grants.
async fn user_with(
    host: &str,
    admin_token: &str,
    objects: &[(&str, &[&str])],
    extra: &[&str],
) -> String {
    let email = format!("{}@example.test", base("panel-user-"));
    let password = env("CONTRACT_PASSWORD");
    let body = json!({ "email": email, "displayName": "Panel user" });
    let path = "/api/v1/auth/register";
    call(Method::POST, host, path, Some(admin_token), Some(body))
        .await
        .assert_status(201);
    crate::onboarding::redeem_latest(&env("TENANCY_BASE_URL"), host, &email, &password).await;
    let token = login(host, &email, &password).await;
    let mut grants: Vec<String> = extra.iter().map(ToString::to_string).collect();
    for (res, acts) in objects {
        grants.extend(acts.iter().map(|a| format!("{res}:{a}")));
        for f in field_keys(host, res).await {
            grants.push(format!("{res}.{f}:read"));
            grants.push(format!("{res}.{f}:edit"));
        }
    }
    if !grants.is_empty() {
        let key = base("panel-set-");
        let body = json!({ "key": key, "label": "Panel set", "grants": grants });
        call(
            Method::POST,
            host,
            "/api/v1/permission-sets",
            Some(admin_token),
            Some(body),
        )
        .await
        .assert_status(201);
        let path = format!("/api/v1/users/{}/permission-sets/{key}", sub(&token));
        call(
            Method::POST,
            host,
            &path,
            Some(admin_token),
            Some(json!({})),
        )
        .await
        .assert_status(201);
    }
    token
}

// ── Fixtures ───────────────────────────────────────────────────────────────────────────────────

async fn record(host: &str, t: &str, object: &str, data: Value) -> Res {
    let path = format!("/api/v1/objects/{object}/records");
    call(
        Method::POST,
        host,
        &path,
        Some(t),
        Some(json!({ "data": data })),
    )
    .await
}

async fn patch(host: &str, t: &str, object: &str, id: &str, data: Value) -> Res {
    let path = format!("/api/v1/objects/{object}/records/{id}");
    call(
        Method::PATCH,
        host,
        &path,
        Some(t),
        Some(json!({ "data": data })),
    )
    .await
}

async fn remove(host: &str, t: &str, object: &str, id: &str) {
    // Soft delete: `POST .../records/{id}/delete` (there is no DELETE method on records).
    let path = format!("/api/v1/objects/{object}/records/{id}/delete");
    call(Method::POST, host, &path, Some(t), Some(json!({})))
        .await
        .assert_status(204);
}

async fn customer(host: &str, t: &str) -> String {
    let res = record(host, t, "Customer", json!({ "Name": base("Cust ") })).await;
    res.assert_status(201);
    res.id()
}

async fn product(host: &str, t: &str, stock: i64, min_stock: i64) -> String {
    let data =
        json!({ "Name": base("Prod "), "stock": stock, "minStock": min_stock, "priceCents": 100 });
    let res = record(host, t, "Product", data).await;
    res.assert_status(201);
    res.id()
}

/// A draft order with one line of `product` for a fresh customer.
async fn draft(host: &str, t: &str, product: &str) -> String {
    let c = customer(host, t).await;
    let body = json!({
        "data": { "Name": base("Ord "), "customerId": c },
        "items": [{ "productId": product, "qty": 1 }],
    });
    let path = "/api/v1/objects/Order/records";
    let res = call(Method::POST, host, path, Some(t), Some(body)).await;
    res.assert_status(201);
    res.id()
}

async fn act(host: &str, t: &str, order: &str, what: &str) {
    let path = format!("/api/v1/objects/Order/records/{order}/actions/{what}");
    call(Method::POST, host, &path, Some(t), Some(json!({})))
        .await
        .assert_status(200);
}

async fn tenant_id(host: &str) -> Uuid {
    sqlx::query_scalar("SELECT id FROM tenants WHERE slug = $1")
        .bind(host.split('.').next().unwrap())
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

/// A conversation of the tenant: `(closed, assigned)`; returns its id.
async fn conversation(host: &str, closed: bool, assigned: Option<Uuid>) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO console_conversations (id, tenant_id, channel, session_key, display_name, \
            is_human_in_the_loop, needs_human_intervention, is_closed, closed_at, last_message_date, \
            assigned_user_id, assigned_at) \
         VALUES ($1, $2, 'Web', $3, $4, false, false, $5, CASE WHEN $5 THEN now() END, now(), \
                 $6, CASE WHEN $6::uuid IS NULL THEN NULL ELSE now() END)",
    )
    .bind(id)
    .bind(tenant_id(host).await)
    .bind(format!("sp-{}", id.simple()))
    .bind(base("Panel "))
    .bind(closed)
    .bind(assigned)
    .execute(&sql().await)
    .await
    .unwrap();
    id
}

async fn panel(host: &str, t: &str) -> Value {
    let res = call(Method::GET, host, PANEL, Some(t), None).await;
    res.assert_status(200);
    res.body
}

fn n(v: &Value, pointer: &str) -> i64 {
    v.pointer(pointer)
        .and_then(Value::as_i64)
        .unwrap_or_else(|| panic!("{pointer} in {v}"))
}

fn low_ids(v: &Value) -> Vec<String> {
    v["lowStockProducts"]["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["id"].as_str().unwrap().to_string())
        .collect()
}

// ── Tests ──────────────────────────────────────────────────────────────────────────────────────

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn orders_to_confirm_counts_drafts_and_moves_with_every_state_change() {
    let host = ACME;
    let t = admin(host).await;
    let p = product(host, &t, 50, 0).await;
    let before = n(&panel(host, &t).await, "/ordersToConfirm");

    let a = draft(host, &t, &p).await;
    let b = draft(host, &t, &p).await;
    assert_eq!(n(&panel(host, &t).await, "/ordersToConfirm"), before + 2);
    act(host, &t, &a, "confirm").await;
    assert_eq!(n(&panel(host, &t).await, "/ordersToConfirm"), before + 1);
    // A confirmed order moving on does not change the figure; a cancelled draft leaves it.
    act(host, &t, &a, "ship").await;
    assert_eq!(n(&panel(host, &t).await, "/ordersToConfirm"), before + 1);
    act(host, &t, &b, "cancel").await;
    assert_eq!(n(&panel(host, &t).await, "/ordersToConfirm"), before);
    // Rolling a confirmed order back makes it a draft again; deleting a draft removes it.
    let c = draft(host, &t, &p).await;
    act(host, &t, &c, "confirm").await;
    assert_eq!(n(&panel(host, &t).await, "/ordersToConfirm"), before);
    act(host, &t, &c, "rollback").await;
    assert_eq!(n(&panel(host, &t).await, "/ordersToConfirm"), before + 1);
    remove(host, &t, "Order", &c).await;
    assert_eq!(n(&panel(host, &t).await, "/ordersToConfirm"), before);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_user_only_counts_the_orders_and_sections_they_can_see() {
    let host = ACME;
    let t = admin(host).await;
    let all = &["read", "create", "edit"][..];
    // Confirming asks its own grant (sellium-records S19), not only editing.
    let confirms = &["tool.sellium-orders-confirm:execute"];
    let seller = user_with(host, &t, &[("customers", all), ("orders", all)], confirms).await;
    let viewer = user_with(host, &t, &[("orders", &["read"][..])], &[]).await;
    let p = product(host, &t, 50, 0).await;
    let seller_before = panel(host, &seller).await;
    assert_eq!(n(&seller_before, "/ordersToConfirm"), 0, "{seller_before}");

    let admin_before = n(&panel(host, &t).await, "/ordersToConfirm");
    // The seller owns two drafts (private OWD); the admin owns one.
    let mine = draft(host, &seller, &p).await;
    draft(host, &seller, &p).await;
    let theirs = draft(host, &t, &p).await;
    assert_eq!(n(&panel(host, &seller).await, "/ordersToConfirm"), 2);
    assert_eq!(
        n(&panel(host, &t).await, "/ordersToConfirm"),
        admin_before + 3
    );
    // The viewer reads orders but owns none and has no share: it counts none of them.
    let seen = panel(host, &viewer).await;
    assert_eq!(n(&seen, "/ordersToConfirm"), 0, "{seen}");
    act(host, &seller, &mine, "confirm").await;
    assert_eq!(n(&panel(host, &seller).await, "/ordersToConfirm"), 1);
    assert_eq!(n(&panel(host, &viewer).await, "/ordersToConfirm"), 0);

    // Sections without the capability are null, not zero.
    for key in [
        "chat",
        "customersTotal",
        "productsActive",
        "lowStockProducts",
    ] {
        assert_eq!(seen[key], Value::Null, "{key} in {seen}");
    }
    let seller_panel = panel(host, &seller).await;
    assert!(seller_panel["customersTotal"].is_i64(), "{seller_panel}");
    assert_eq!(seller_panel["productsActive"], Value::Null);
    // Without `orders:read` the orders figure is null.
    let no_orders = user_with(host, &t, &[("customers", &["read"][..])], &[]).await;
    assert_eq!(
        panel(host, &no_orders).await["ordersToConfirm"],
        Value::Null
    );
    remove(host, &t, "Order", &theirs).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn low_stock_follows_stock_minimum_status_and_the_inventory_row() {
    let host = ACME;
    let t = admin(host).await;
    let before = panel(host, &t).await;
    let (low0, active0, cust0) = (
        n(&before, "/lowStockProducts/count"),
        n(&before, "/productsActive"),
        n(&before, "/customersTotal"),
    );

    let c = customer(host, &t).await;
    assert_eq!(n(&panel(host, &t).await, "/customersTotal"), cust0 + 1);

    // No minimum (0): active, never low stock, whatever its stock.
    let p = product(host, &t, 0, 0).await;
    let now = panel(host, &t).await;
    assert_eq!(n(&now, "/productsActive"), active0 + 1);
    assert_eq!(n(&now, "/lowStockProducts/count"), low0);
    // available <= minimum counts, equality included; above it does not.
    patch(host, &t, "Product", &p, json!({ "minStock": 5 }))
        .await
        .assert_status(200);
    let now = panel(host, &t).await;
    assert_eq!(n(&now, "/lowStockProducts/count"), low0 + 1);
    if low0 < 5 {
        let item = now["lowStockProducts"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|i| i["id"] == p.as_str())
            .unwrap_or_else(|| panic!("{p} in {now}"))
            .clone();
        assert_eq!(
            (item["available"].as_i64(), item["minimum"].as_i64()),
            (Some(0), Some(5))
        );
        assert!(item["name"].as_str().unwrap().starts_with("Prod "));
    }
    assert!(now["lowStockProducts"]["items"].as_array().unwrap().len() <= 5);
    patch(host, &t, "Product", &p, json!({ "stock": 5 }))
        .await
        .assert_status(200);
    assert_eq!(
        n(&panel(host, &t).await, "/lowStockProducts/count"),
        low0 + 1
    );
    patch(host, &t, "Product", &p, json!({ "stock": 6 }))
        .await
        .assert_status(200);
    assert_eq!(n(&panel(host, &t).await, "/lowStockProducts/count"), low0);

    // The inventory row wins over the record's `stock` (same rule as the catalog).
    sqlx::query("UPDATE product_stock SET quantity = 2 WHERE product_id = $1")
        .bind(p.parse::<Uuid>().unwrap())
        .execute(&sql().await)
        .await
        .unwrap();
    assert_eq!(
        n(&panel(host, &t).await, "/lowStockProducts/count"),
        low0 + 1
    );

    // An inactive product is neither active nor low stock.
    patch(host, &t, "Product", &p, json!({ "status": "inactivo" }))
        .await
        .assert_status(200);
    let now = panel(host, &t).await;
    assert_eq!(n(&now, "/productsActive"), active0);
    assert_eq!(n(&now, "/lowStockProducts/count"), low0);
    patch(host, &t, "Product", &p, json!({ "status": "activo" }))
        .await
        .assert_status(200);
    assert_eq!(
        n(&panel(host, &t).await, "/lowStockProducts/count"),
        low0 + 1
    );

    // Most urgent first: a second product with less stock lists before the first.
    let q = product(host, &t, 1, 5).await;
    let now = panel(host, &t).await;
    assert_eq!(n(&now, "/lowStockProducts/count"), low0 + 2);
    let ids = low_ids(&now);
    if let (Some(pi), Some(qi)) = (
        ids.iter().position(|i| *i == p),
        ids.iter().position(|i| *i == q),
    ) {
        assert!(qi < pi, "available 1 lists before available 2: {ids:?}");
    }

    // Deleting them takes them out of every figure.
    remove(host, &t, "Product", &p).await;
    remove(host, &t, "Product", &q).await;
    remove(host, &t, "Customer", &c).await;
    let end = panel(host, &t).await;
    assert_eq!(n(&end, "/lowStockProducts/count"), low0);
    assert_eq!(n(&end, "/productsActive"), active0);
    assert_eq!(n(&end, "/customersTotal"), cust0);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_product_minimum_stock_is_an_integer_of_at_least_zero() {
    let host = ACME;
    let t = admin(host).await;
    let p = product(host, &t, 3, 4).await;
    for bad in [json!(-1), json!(1.5), json!("mucho")] {
        let res = patch(host, &t, "Product", &p, json!({ "minStock": bad })).await;
        res.assert_status(400);
    }
    let path = format!("/api/v1/objects/Product/records/{p}");
    let kept = call(Method::GET, host, &path, Some(&t), None).await;
    assert_eq!(kept.body["data"]["minStock"], 4, "{}", kept.body);
    patch(host, &t, "Product", &p, json!({ "minStock": 0 }))
        .await
        .assert_status(200);
    let zero = call(Method::GET, host, &path, Some(&t), None).await;
    assert_eq!(zero.body["data"]["minStock"], 0);
    // A new product without it has no minimum.
    let res = record(host, &t, "Product", json!({ "Name": base("Prod ") })).await;
    res.assert_status(201);
    assert_eq!(res.body["data"]["minStock"], 0, "{}", res.body);
    remove(host, &t, "Product", &res.id()).await;
    remove(host, &t, "Product", &p).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn chat_counts_are_the_console_counts_and_move_with_conversations() {
    let host = ACME;
    let t = admin(host).await;
    let counts = || async {
        let res = call(Method::GET, host, "/api/chat/views/counts", Some(&t), None).await;
        res.assert_status(200);
        res.body
    };
    let before = panel(host, &t).await;
    assert_eq!(
        before["chat"],
        counts().await,
        "same figures as the console"
    );

    conversation(host, false, None).await;
    let mine = conversation(host, false, Some(sub(&t))).await;
    conversation(host, true, None).await;
    let after = panel(host, &t).await;
    assert_eq!(after["chat"], counts().await);
    for (key, delta) in [("unassigned", 1), ("mine", 1), ("assigned", 1), ("open", 2)] {
        let pointer = format!("/chat/{key}");
        assert_eq!(n(&after, &pointer), n(&before, &pointer) + delta, "{key}");
    }
    sqlx::query(
        "UPDATE console_conversations SET is_closed = true, closed_at = now() WHERE id = $1",
    )
    .bind(mine)
    .execute(&sql().await)
    .await
    .unwrap();
    let closed = panel(host, &t).await;
    assert_eq!(n(&closed, "/chat/open"), n(&before, "/chat/open") + 1);
    assert_eq!(n(&closed, "/chat/mine"), n(&before, "/chat/mine"));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn another_tenants_data_never_counts() {
    let (acme, globex) = (ACME, GLOBEX);
    let (ta, tg) = (admin(acme).await, admin(globex).await);
    let before = panel(globex, &tg).await;
    let p = product(acme, &ta, 0, 9).await;
    let order = draft(acme, &ta, &p).await;
    conversation(acme, false, None).await;
    let c = customer(acme, &ta).await;
    assert_eq!(
        panel(globex, &tg).await,
        before,
        "acme's records do not reach globex"
    );
    // And the reverse: globex's data is not in acme's counts.
    let acme_before = panel(acme, &ta).await;
    let gp = product(globex, &tg, 0, 9).await;
    let gorder = draft(globex, &tg, &gp).await;
    assert_eq!(panel(acme, &ta).await, acme_before);
    // The tenant's own figure did move (the test is not vacuous).
    assert_eq!(
        n(&panel(globex, &tg).await, "/ordersToConfirm"),
        n(&before, "/ordersToConfirm") + 1
    );
    for (h, t, o, id) in [
        (acme, &ta, "Order", &order),
        (globex, &tg, "Order", &gorder),
    ] {
        remove(h, t, o, id).await;
    }
    remove(acme, &ta, "Product", &p).await;
    remove(acme, &ta, "Customer", &c).await;
    remove(globex, &tg, "Product", &gp).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_panel_needs_a_session_and_a_sellium_licence() {
    // Restores the licences even if an assertion below fails or panics.
    let _chat = licence_guard::LicenceGuard::new("globex", "sellium-chat");
    let _orders = licence_guard::LicenceGuard::new("globex", "sellium-orders");
    let host = GLOBEX;
    let t = admin(host).await;
    call(Method::GET, host, PANEL, None, None)
        .await
        .assert_problem(401, "UNAUTHORIZED");

    let revoke = |module: &'static str| async move {
        sqlx::query("DELETE FROM tenant_modules WHERE tenant_id = $1 AND module_key = $2")
            .bind(tenant_id(GLOBEX).await)
            .bind(module)
            .execute(&sql().await)
            .await
            .unwrap();
    };
    let license = |module: &'static str| async move {
        sqlx::query(
            "INSERT INTO tenant_modules (tenant_id, module_key) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        )
        .bind(tenant_id(GLOBEX).await)
        .bind(module)
        .execute(&sql().await)
        .await
        .unwrap();
    };

    // One licence is enough; the section of the missing one is null.
    revoke("sellium-chat").await;
    let only_orders = panel(host, &t).await;
    assert_eq!(only_orders["chat"], Value::Null, "{only_orders}");
    assert!(only_orders["ordersToConfirm"].is_i64(), "{only_orders}");
    license("sellium-chat").await;
    revoke("sellium-orders").await;
    let only_chat = panel(host, &t).await;
    assert_eq!(only_chat["ordersToConfirm"], Value::Null, "{only_chat}");
    assert!(only_chat["chat"].is_object(), "{only_chat}");

    // Neither: 403 MODULE_NOT_LICENSED, before any capability or data.
    revoke("sellium-chat").await;
    let res = call(Method::GET, host, PANEL, Some(&t), None).await;
    res.assert_problem(403, "MODULE_NOT_LICENSED");
    let nobody = user_with(host, &t, &[], &[]).await;
    call(Method::GET, host, PANEL, Some(&nobody), None)
        .await
        .assert_problem(403, "MODULE_NOT_LICENSED");
    license("sellium-chat").await;
    license("sellium-orders").await;
    // Licensed again: a user with no grants gets an all-null panel.
    let empty = panel(host, &nobody).await;
    for key in [
        "chat",
        "ordersToConfirm",
        "lowStockProducts",
        "customersTotal",
        "productsActive",
    ] {
        assert_eq!(empty[key], Value::Null, "{key} in {empty}");
    }
}
