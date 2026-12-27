//! sellium-loads S1-S2: a person's earlier loads, newest first, and who may ask for them.

use serde_json::{Value, json};
use uuid::Uuid;

use crate::import::{IMPORTS, confirm, load_csv, undo};
use crate::{HOST, admin, env, get, setup_user, tag};

const WRITER: [&str; 9] = [
    "tool.sellium-import:execute",
    "customers:read",
    "products:read",
    "products:create",
    "products:edit",
    "products:view_all",
    "products:modify_all",
    "products.Name:edit",
    "products.sku:edit",
];

async fn saved(token: &str, csv: &str) -> (String, Value) {
    let id = load_csv(token, "Product", csv).await;
    let res = confirm(token, &id, json!({})).await;
    assert_eq!(res.status, 200, "{}", res.body);
    (id, res.body)
}

async fn loads(token: &str, object: &str) -> Vec<Value> {
    let res = get(&format!("{IMPORTS}?object={object}"), token).await;
    assert_eq!(res.status, 200, "{}", res.body);
    res.body["items"].as_array().unwrap().clone()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_person_sees_their_own_finished_loads_newest_saved_first() {
    let (token, t) = (admin().await, tag());
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(1)
        .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap();
    let me = setup_user::user_with(HOST, &token, &WRITER).await;
    let other = setup_user::user_with(HOST, &token, &WRITER).await;
    assert_eq!(loads(&me.token, "Product").await, Vec::<Value>::new());

    // Uploaded in one order, saved in the other.
    let first = load_csv(&me.token, "Product", &format!("nombre;sku\n{t} a;{t}-1\n")).await;
    let csv = format!("nombre;sku\n{t} b;{t}-2\n{t} c;{t}-3\n");
    let (early, _) = saved(&me.token, &csv).await;
    let res = confirm(&me.token, &first, json!({})).await;
    assert_eq!(res.status, 200, "{}", res.body);
    // One that updates, then undone.
    let (gone, _) = saved(&me.token, &format!("sku;nombre\n{t}-1;{t} z\n")).await;
    let res = undo(&me.token, &gone).await;
    assert_eq!(res.status, 200, "{}", res.body);
    // None of these belong in the list.
    let draft = load_csv(&me.token, "Product", "nombre\nx\n").await;
    let (theirs, _) = saved(&other.token, &format!("nombre;sku\n{t} d;{t}-4\n")).await;
    let (expired, _) = saved(&me.token, &format!("nombre;sku\n{t} e;{t}-5\n")).await;
    sqlx::query(
        "UPDATE sellium_imports SET expires_at = now() - interval '1 minute' WHERE id = $1::uuid",
    )
    .bind(&expired)
    .execute(&pool)
    .await
    .unwrap();
    let foreign = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO sellium_imports (id, tenant_id, user_id, object, file_name, status, sheets, \
           setup, result, expires_at) \
         SELECT $1, t.id, u.id, 'Product', 'otra.csv', 'saved', '[]', '{}', \
           '{\"created\":1,\"updated\":0,\"unchanged\":0,\"skipped\":0,\"leftOut\":0,\
             \"categoriesCreated\":0,\"savedAt\":\"2026-01-01T00:00:00Z\"}', \
           now() + interval '1 day' \
         FROM tenants t JOIN users u ON u.tenant_id = t.id WHERE t.slug = 'globex' LIMIT 1",
    )
    .bind(foreign)
    .execute(&pool)
    .await
    .unwrap();

    let list = loads(&me.token, "Product").await;
    let customers = loads(&me.token, "Customer").await;
    let opened = get(&format!("{IMPORTS}/{early}"), &me.token).await;
    sqlx::query("DELETE FROM sellium_imports WHERE id = $1")
        .bind(foreign)
        .execute(&pool)
        .await
        .unwrap();
    setup_user::drop_sets_of(&pool, &[&me, &other]).await;

    let ids: Vec<&str> = list.iter().map(|l| l["id"].as_str().unwrap()).collect();
    assert_eq!(ids, [&gone, &first, &early], "{list:?}");
    for absent in [&draft, &theirs, &expired, &foreign.to_string()] {
        assert!(!ids.contains(&absent.as_str()), "{list:?}");
    }
    let figures: Vec<(&str, u64, u64)> = list
        .iter()
        .map(|l| {
            (
                l["status"].as_str().unwrap(),
                l["created"].as_u64().unwrap(),
                l["updated"].as_u64().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        figures,
        [("undone", 0, 1), ("saved", 1, 0), ("saved", 2, 0)]
    );
    assert_eq!(list[2]["fileName"], "lista.csv");
    assert_eq!(list[2]["savedAt"], opened.body["result"]["savedAt"]);
    assert_eq!(list[2]["expiresAt"], opened.body["expiresAt"]);
    assert!(customers.is_empty(), "{customers:?}");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_list_asks_the_grant_then_the_object_then_reading_it() {
    let token = admin().await;
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(1)
        .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap();
    let no_grant = setup_user::user_with(HOST, &token, &["products:read"]).await;
    let no_read = setup_user::user_with(HOST, &token, &["tool.sellium-import:execute"]).await;
    let mut answers = Vec::new();
    for (who, query) in [
        (&no_grant.token, "?object=Product"),
        (&no_grant.token, "?object=Order"),
        (&no_read.token, "?object=Product"),
        (&no_read.token, "?object=Order"),
        (&token, "?object=Order"),
        (&token, ""),
    ] {
        let res = get(&format!("{IMPORTS}{query}"), who).await;
        answers.push((res.status, res.body["code"].clone()));
    }
    setup_user::drop_sets_of(&pool, &[&no_grant, &no_read]).await;
    let forbidden = (403, json!("FORBIDDEN"));
    let invalid = (400, json!("VALIDATION_ERROR"));
    assert_eq!(
        answers,
        [
            forbidden.clone(),
            forbidden.clone(),
            forbidden,
            invalid.clone(),
            invalid.clone(),
            invalid
        ]
    );
}
