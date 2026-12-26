//! What a tenant's own field is in the files, the currency of a product without one, and how long
//! and how many drafts are kept.

use std::time::Duration;

use reqwest::Method;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

use crate::export::lines;
use crate::import::{IMPORTS, load_csv, review};
use crate::{admin, create, env, get, send, tag};

async fn pool() -> PgPool {
    sqlx::postgres::PgPoolOptions::new()
        .max_connections(2)
        .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_field_of_the_company_named_like_money_is_a_plain_number() {
    let (token, pool, t) = (admin().await, pool().await, tag());
    let object = get(
        "/api/v1/admin/custom-objects/objects/by-api-name/Customer",
        &token,
    )
    .await;
    let id = object.body["id"].as_str().unwrap();
    let path = format!("/api/v1/admin/custom-objects/objects/{id}/fields");
    let body = json!({ "apiName": "priceCents", "label": "Puntos", "kind": "number" });
    let made = send(Method::POST, &path, &token, body).await;
    assert_eq!(made.status, 201, "{}", made.body);
    create(&token, "Customer", json!({ "Name": t, "priceCents": 1234 })).await;
    let query = format!("format=csv&q={t}&columns=Name,priceCents");
    let path = format!("/api/v1/objects/Customer/records/export?{query}");
    let file = get(&path, &token).await;
    let load = load_csv(&token, "Customer", &format!("nombre;Puntos\n{t}-n;1234\n")).await;
    let summary = review(&token, &load).await["summary"].clone();
    let confirm = json!({ "expectedNew": summary["new"], "expectedUpdate": 0 });
    let path = format!("{IMPORTS}/{load}/confirm");
    let saved = send(Method::POST, &path, &token, confirm).await;
    let path = format!("/api/v1/objects/Customer/records?q={t}-n");
    let found = get(&path, &token).await;
    sqlx::query("UPDATE field_definitions SET is_active = false WHERE api_name = 'priceCents' AND NOT is_standard")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        lines(&file),
        ["Nombre;Puntos".to_string(), format!("{t};1234")]
    );
    assert_eq!(saved.status, 200, "{}", saved.body);
    assert_eq!(found.body["items"][0]["data"]["priceCents"], 1234);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_product_without_a_currency_says_the_companys_in_both_files() {
    let (token, pool, t) = (admin().await, pool().await, tag());
    let data = json!({ "Name": t, "priceCents": 100 });
    let id = create(&token, "Product", data).await;
    sqlx::query("UPDATE custom_object_records SET data = data - 'currency' WHERE id = $1::uuid")
        .bind(&id)
        .execute(&pool)
        .await
        .unwrap();
    let path = |format, columns| {
        format!("/api/v1/objects/Product/records/export?format={format}&q={t}&columns={columns}")
    };
    let csv = get(&path("csv", "Name,priceCents"), &token).await;
    assert_eq!(lines(&csv)[1], format!("{t};1,00;ARS"));
    let xlsx = get(&path("xlsx", "Name,currency"), &token).await;
    assert_eq!(
        crate::texts(&crate::sheet(&xlsx.bytes)[1]),
        [t, "ARS".into()]
    );
}

async fn status(token: &str, load: &str) -> u16 {
    get(&format!("{IMPORTS}/{load}"), token).await.status
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_person_keeps_a_few_drafts_and_never_loses_the_one_being_saved() {
    let (token, pool) = (admin().await, pool().await);
    let one = async || load_csv(&token, "Product", "nombre\nx\n").await;
    let saving = one().await;
    let mut held = pool.begin().await.unwrap();
    // What a save holds on its load until it commits.
    sqlx::query(
        "SELECT pg_advisory_xact_lock(hashtextextended( \
         'sellium-import-load:' || tenant_id || ':' || id, 0)) FROM sellium_imports WHERE id = $1",
    )
    .bind(Uuid::parse_str(&saving).unwrap())
    .execute(&mut *held)
    .await
    .unwrap();
    let mut drafts = Vec::new();
    for _ in 0..6 {
        drafts.push(one().await);
    }
    held.rollback().await.unwrap();
    assert_eq!(status(&token, &saving).await, 200);
    assert_eq!(status(&token, &drafts[0]).await, 404);
    for kept in &drafts[1..] {
        assert_eq!(status(&token, kept).await, 200);
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn expired_drafts_of_every_company_are_removed_without_an_upload() {
    const QUEUE: &str = "sellium-imports-retention";
    let pool = pool().await;
    // The server schedules it for each company on its own.
    let scheduled: i64 = sqlx::query_scalar(
        "SELECT count(DISTINCT t.slug) FROM jobs j JOIN tenants t ON t.id = j.tenant_id \
         WHERE j.queue = $1 AND t.slug IN ('acme', 'globex')",
    )
    .bind(QUEUE)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(scheduled, 2);
    let mut expired = Vec::new();
    for company in ["acme", "globex"] {
        let id = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO sellium_imports (id, tenant_id, user_id, object, file_name, sheets, \
               setup, expires_at) \
             SELECT $1, t.id, u.id, 'Customer', 'a.csv', '[]', '{}', now() - interval '1 minute' \
             FROM tenants t JOIN users u ON u.tenant_id = t.id WHERE t.slug = $2 LIMIT 1",
        )
        .bind(id)
        .bind(company)
        .execute(&pool)
        .await
        .unwrap();
        // The next hourly run, brought forward.
        sqlx::query(
            "INSERT INTO jobs (id, tenant_id, queue, payload) \
             SELECT $1, id, $2, $3 FROM tenants WHERE slug = $4",
        )
        .bind(Uuid::now_v7())
        .bind(QUEUE)
        .bind(Value::Object(Default::default()))
        .bind(company)
        .execute(&pool)
        .await
        .unwrap();
        expired.push(id);
    }
    let mut left = 2i64;
    for _ in 0..100 {
        left = sqlx::query_scalar("SELECT count(*) FROM sellium_imports WHERE id = ANY($1)")
            .bind(&expired)
            .fetch_one(&pool)
            .await
            .unwrap();
        if left == 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert_eq!(left, 0);
}
