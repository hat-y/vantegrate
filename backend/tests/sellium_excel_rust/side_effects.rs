//! A record written by a load leaves the same rows as one written through the form: the record,
//! its stock and ledger, its field index and its audit trail. The same for taking it back.

use reqwest::Method;
use serde_json::{Value, json};
use sqlx::PgPool;

use crate::import::{IMPORTS, load_csv};
use crate::{admin, create, env, send, tag};

async fn pool() -> PgPool {
    sqlx::postgres::PgPoolOptions::new()
        .max_connections(2)
        .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap()
}

/// Everything stored about the product with this code, without what differs between any two
/// records (ids, times, and the code and name that tell them apart).
async fn stored(pool: &PgPool, sku: &str) -> Value {
    let rows: Value = sqlx::query_scalar(
        "WITH r AS (SELECT r.* FROM custom_object_records r JOIN object_definitions o \
                      ON o.id = r.object_id AND o.api_name = 'Product' \
                    WHERE r.data ->> 'sku' = $1) \
         SELECT jsonb_build_object( \
           'record', (SELECT jsonb_build_object('data', data - 'sku' - 'Name', 'owner', owner_id, \
                        'createdBy', created_by, 'modifiedBy', last_modified_by, \
                        'deleted', deleted_at IS NOT NULL) FROM r), \
           'stock', (SELECT jsonb_agg(s.quantity) FROM product_stock s, r \
                     WHERE s.product_id = r.id), \
           'ledger', (SELECT jsonb_agg(jsonb_build_object('delta', m.delta, 'reason', m.reason, \
                        'left', m.quantity_after, 'actor', m.actor_id, 'note', m.note, \
                        'order', m.order_id) ORDER BY m.created_at, m.id) \
                      FROM stock_movements m, r WHERE m.product_id = r.id), \
           'index', (SELECT jsonb_agg(jsonb_build_object('field', i.field_id, \
                        'number', i.num_value, 'text', i.text_value, 'date', i.date_value, \
                        'bool', i.bool_value, 'deleted', i.deleted) ORDER BY i.field_id) \
                     FROM custom_object_field_index i, r WHERE i.record_id = r.id), \
           'audit', (SELECT jsonb_agg(jsonb_build_object('type', a.target_type, \
                        'operation', a.operation, 'old', a.old_value - 'sku' - 'Name', \
                        'new', a.new_value - 'sku' - 'Name', 'actor', a.actor_id, \
                        'version', a.object_version, 'impersonator', a.impersonator_id) \
                        ORDER BY a.created_at, a.id) \
                     FROM custom_object_record_audit a, r WHERE a.record_id = r.id))",
    )
    .bind(sku)
    .fetch_one(pool)
    .await
    .unwrap();
    assert!(!rows["record"].is_null(), "{sku}");
    rows
}

async fn save(token: &str, csv: &str) -> String {
    let id = load_csv(token, "Product", csv).await;
    let res = crate::get(&format!("{IMPORTS}/{id}/review"), token).await;
    let summary = &res.body["summary"];
    let body = json!({ "expectedNew": summary["new"], "expectedUpdate": summary["update"] });
    let res = send(
        Method::POST,
        &format!("{IMPORTS}/{id}/confirm"),
        token,
        body,
    )
    .await;
    assert_eq!(res.status, 200, "{}", res.body);
    id
}

async fn undo(token: &str, id: &str) {
    let res = send(
        Method::POST,
        &format!("{IMPORTS}/{id}/undo"),
        token,
        json!({}),
    )
    .await;
    assert_eq!(res.status, 200, "{}", res.body);
}

async fn patch(token: &str, id: &str, data: Value) {
    let path = format!("/api/v1/objects/Product/records/{id}");
    let res = send(Method::PATCH, &path, token, json!({ "data": data })).await;
    assert_eq!(res.status, 200, "{}", res.body);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_load_leaves_the_same_rows_as_the_form_when_saved_and_when_undone() {
    let token = admin().await;
    let pool = pool().await;
    let t = tag();
    // One field index to compare: the brand is indexed while this runs.
    let indexed = "UPDATE field_definitions f SET is_indexed = $1 FROM object_definitions o \
                   WHERE o.id = f.object_id AND o.api_name = 'Product' AND f.api_name = 'brand'";
    sqlx::query(indexed)
        .bind(true)
        .execute(&pool)
        .await
        .unwrap();
    let form = |n: &str| format!("{t}-form-{n}");
    let file = |n: &str| format!("{t}-file-{n}");

    // Creation: with stock, with none and with zero.
    let with = |sku: String| json!({ "Name": "x", "sku": sku, "priceCents": 150, "stock": 4, "brand": "Acme" });
    let form_a = create(&token, "Product", with(form("a"))).await;
    let form_z = create(&token, "Product", json!({ "Name": "x", "sku": form("z") })).await;
    let load = save(
        &token,
        &format!(
            "sku;nombre;precio;stock;marca\n{};x;1,50;4;Acme\n{};x;;;\n",
            file("a"),
            file("z")
        ),
    )
    .await;
    for n in ["a", "z"] {
        assert_eq!(
            stored(&pool, &file(n)).await,
            stored(&pool, &form(n)).await,
            "{n}"
        );
    }

    // Update: price, brand and a count of the stock.
    patch(
        &token,
        &form_a,
        json!({ "priceCents": 200, "brand": "Beta", "stock": 9 }),
    )
    .await;
    patch(&token, &form_z, json!({ "stock": 3 })).await;
    let update = save(
        &token,
        &format!(
            "sku;precio;stock;marca\n{};2;9;Beta\n{};;3;\n",
            file("a"),
            file("z")
        ),
    )
    .await;
    for n in ["a", "z"] {
        assert_eq!(
            stored(&pool, &file(n)).await,
            stored(&pool, &form(n)).await,
            "{n}"
        );
    }

    // Undoing the update is editing back.
    undo(&token, &update).await;
    patch(
        &token,
        &form_a,
        json!({ "priceCents": 150, "brand": "Acme", "stock": 4 }),
    )
    .await;
    patch(&token, &form_z, json!({ "stock": 0 })).await;
    for n in ["a", "z"] {
        assert_eq!(
            stored(&pool, &file(n)).await,
            stored(&pool, &form(n)).await,
            "{n}"
        );
    }

    // Undoing the creation is deleting.
    undo(&token, &load).await;
    for id in [&form_a, &form_z] {
        let path = format!("/api/v1/objects/Product/records/{id}/delete");
        let res = send(Method::POST, &path, &token, json!({})).await;
        assert_eq!(res.status, 204, "{}", res.body);
    }
    for n in ["a", "z"] {
        assert_eq!(
            stored(&pool, &file(n)).await,
            stored(&pool, &form(n)).await,
            "{n}"
        );
    }
    sqlx::query(indexed)
        .bind(false)
        .execute(&pool)
        .await
        .unwrap();
}
