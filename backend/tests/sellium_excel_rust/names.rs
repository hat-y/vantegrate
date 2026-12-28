//! Products without a code (sellium-any-excel S2): found by their name only when chosen.

use std::time::Instant;

use reqwest::Method;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::import::{IMPORTS, confirm, load_csv, review, undo, upload};
use crate::{HOST, admin, create, env, get, send, setup_user, tag};

async fn by_name(token: &str, id: &str) -> Value {
    let path = format!("{IMPORTS}/{id}");
    let res = send(Method::PATCH, &path, token, json!({ "matchByName": true })).await;
    assert_eq!(res.status, 200, "{}", res.body);
    res.body
}

fn figures(reviewed: &Value) -> [u64; 4] {
    ["new", "update", "unchanged", "problems"].map(|k| reviewed["summary"][k].as_u64().unwrap())
}

fn messages(reviewed: &Value) -> Vec<String> {
    reviewed["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| {
            r["problems"][0]["message"]
                .as_str()
                .unwrap_or("")
                .to_string()
        })
        .collect()
}

async fn prices(token: &str, q: &str) -> Vec<(String, i64)> {
    let path = format!("/api/v1/objects/Product/records?q={q}&limit=100&sort=Name");
    let res = get(&path, token).await;
    res.body["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| {
            let data = &r["data"];
            (
                data["Name"].as_str().unwrap().to_string(),
                data["priceCents"].as_i64().unwrap_or(-1),
            )
        })
        .collect()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn without_the_choice_a_name_finds_nothing_and_with_it_it_updates_and_can_be_undone() {
    let token = admin().await;
    let t = tag();
    let name = format!("Azúcar Rubia {t}");
    create(
        &token,
        "Product",
        json!({ "Name": name, "priceCents": 100, "currency": "ARS" }),
    )
    .await;
    let csv = format!("nombre;precio\nAZUCAR  rubia {t};2\n");
    let id = load_csv(&token, "Product", &csv).await;

    let body = get(&format!("{IMPORTS}/{id}"), &token).await.body;
    assert_eq!(body["matchByNameApplies"], true, "{body}");
    assert_eq!(body["matchByName"], Value::Null, "{body}");
    let reviewed = review(&token, &id).await;
    assert_eq!(figures(&reviewed), [1, 0, 0, 0], "{reviewed}");
    assert_eq!(reviewed["withoutCode"], 1, "{reviewed}");

    assert_eq!(by_name(&token, &id).await["matchByName"], true);
    let reviewed = review(&token, &id).await;
    assert_eq!(figures(&reviewed), [0, 1, 0, 0], "{reviewed}");
    let res = confirm(&token, &id, json!({})).await;
    assert_eq!(res.status, 200, "{}", res.body);
    // The name stays as it was written.
    assert_eq!(prices(&token, &t).await, [(name.clone(), 200)]);
    let res = undo(&token, &id).await;
    assert_eq!(res.body["undo"]["restored"], 1, "{}", res.body);
    assert_eq!(prices(&token, &t).await, [(name, 100)]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn a_name_that_does_not_tell_one_product_is_a_problem_and_codes_still_go_by_code() {
    let token = admin().await;
    let t = tag();
    for data in [
        json!({ "Name": format!("Dos {t}") }),
        json!({ "Name": format!("dos {t}") }),
        json!({ "Name": format!("Con {t}"), "sku": format!("{t}-1") }),
    ] {
        create(&token, "Product", data).await;
    }
    let csv = format!(
        "nombre;sku;precio\nDos {t};;1\nRepe {t};;1\nrepé {t};;1\nCon {t};;1\nOtro {t};{t}-1;1\n\
         Par {t};{t}-2;1\nPar {t};;1\n"
    );
    let id = load_csv(&token, "Product", &csv).await;
    by_name(&token, &id).await;
    let reviewed = review(&token, &id).await;
    // Rows 5 (the second row) updates by its code; 7 is new by its code.
    assert_eq!(figures(&reviewed), [1, 1, 0, 5], "{reviewed}");
    let said = messages(&reviewed);
    assert!(
        said[0].contains("varios productos con ese nombre"),
        "{reviewed}"
    );
    assert!(
        said[1].contains("La fila 4 tiene el mismo nombre"),
        "{reviewed}"
    );
    assert!(
        said[2].contains("La fila 3 tiene el mismo nombre"),
        "{reviewed}"
    );
    assert!(
        said[3].contains("ya está en la fila 6, por su código"),
        "{reviewed}"
    );
    assert!(
        said[6].contains("La fila 7 tiene el mismo nombre"),
        "{reviewed}"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn a_name_of_a_product_not_seen_or_not_editable_is_a_problem() {
    let token = admin().await;
    let t = tag();
    create(&token, "Product", json!({ "Name": format!("Ajeno {t}") })).await;
    let base = [
        "tool.sellium-import:execute",
        "products:read",
        "products:create",
        "products.Name:edit",
        "products.shortDescription:edit",
    ];
    let csv = format!("nombre;resumen\nAjeno {t};otro\n");
    for (extra, said) in [
        (&[][..], "que no podés ver"),
        (
            &["products:view_all"][..],
            "no tenés permiso para cambiarlo",
        ),
        // May edit products, but not this one: it is another's and not `modify_all`.
        (
            &["products:view_all", "products:edit"][..],
            "no tenés permiso para cambiarlo",
        ),
    ] {
        let grants: Vec<&str> = base.iter().chain(extra).copied().collect();
        let person = setup_user::user_with(HOST, &token, &grants).await;
        let id = load_csv(&person.token, "Product", &csv).await;
        by_name(&person.token, &id).await;
        let reviewed = review(&person.token, &id).await;
        assert_eq!(figures(&reviewed), [0, 0, 0, 1], "{reviewed}");
        assert!(messages(&reviewed)[0].contains(said), "{reviewed}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn the_choice_is_for_products_and_only_when_a_code_is_missing() {
    let token = admin().await;
    let t = tag();
    let id = load_csv(&token, "Product", &format!("nombre;sku\nA {t};{t}-1\n")).await;
    let body = get(&format!("{IMPORTS}/{id}"), &token).await.body;
    assert_eq!(body["matchByNameApplies"], Value::Null, "{body}");
    assert_eq!(review(&token, &id).await["withoutCode"], Value::Null);

    let id = load_csv(&token, "Customer", &format!("nombre\nCliente {t}\n")).await;
    let path = format!("{IMPORTS}/{id}");
    let res = send(Method::PATCH, &path, &token, json!({ "matchByName": true })).await;
    assert_eq!(res.status, 400, "{}", res.body);
    let body = get(&path, &token).await.body;
    assert_eq!(body["matchByNameApplies"], Value::Null, "{body}");
    assert_eq!(review(&token, &id).await["withoutCode"], 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn the_choice_stays_through_another_sheet_another_title_row_and_reopening() {
    let token = admin().await;
    let t = tag();
    let mut book = rust_xlsxwriter::Workbook::new();
    for name in ["Uno", "Dos"] {
        let sheet = book.add_worksheet();
        sheet.set_name(name).unwrap();
        for (r, cell) in ["nombre", "nombre", &format!("{name} {t}")]
            .into_iter()
            .enumerate()
        {
            sheet.write_string(r as u32, 0, cell).unwrap();
        }
    }
    let res = upload(
        &token,
        "Product",
        "dos.xlsx",
        &book.save_to_buffer().unwrap(),
    )
    .await;
    assert_eq!(res.status, 201, "{}", res.body);
    let path = format!("{IMPORTS}/{}", res.body["id"].as_str().unwrap());
    by_name(&token, res.body["id"].as_str().unwrap()).await;
    for change in [json!({ "sheet": 1 }), json!({ "headerRow": 2 })] {
        let res = send(Method::PATCH, &path, &token, change.clone()).await;
        assert_eq!(res.status, 200, "{}", res.body);
        assert_eq!(res.body["matchByName"], true, "{change}: {}", res.body);
    }
    assert_eq!(get(&path, &token).await.body["matchByName"], true);
    let res = send(
        Method::PATCH,
        &path,
        &token,
        json!({ "matchByName": false }),
    )
    .await;
    assert_eq!(res.body["matchByName"], Value::Null, "{}", res.body);
    assert_eq!(res.body["matchByNameApplies"], true, "{}", res.body);
    assert_eq!(get(&path, &token).await.body["matchByName"], Value::Null);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn a_name_that_differs_only_in_the_n_with_tilde_is_neither_updated_nor_created() {
    let token = admin().await;
    let t = tag();
    // Two older similar names must not hide the one written the same way.
    for name in ["Mono", "Mono", "Moño", "Caña"] {
        let data = json!({ "Name": format!("{name} {t}"), "priceCents": 100, "currency": "ARS" });
        create(&token, "Product", data).await;
    }
    let csv = format!("nombre;precio\nCana {t};2\nPena {t};1\nPeña {t};1\n");
    let id = load_csv(&token, "Product", &csv).await;
    by_name(&token, &id).await;
    let reviewed = review(&token, &id).await;
    assert_eq!(figures(&reviewed), [0, 0, 0, 3], "{reviewed}");
    let said = messages(&reviewed);
    let similar = format!("nombre parecido («Caña {t}»)");
    assert!(said[0].contains(&similar), "{reviewed}");
    assert!(
        said[1].contains("La fila 4 tiene un nombre parecido"),
        "{reviewed}"
    );
    assert!(
        said[2].contains("La fila 3 tiene un nombre parecido"),
        "{reviewed}"
    );

    for name in ["CAÑA", "Can\u{303}a", "Moño"] {
        let csv = format!("nombre;precio\n{name} {t};3\n");
        let id = load_csv(&token, "Product", &csv).await;
        by_name(&token, &id).await;
        let reviewed = review(&token, &id).await;
        assert_eq!(figures(&reviewed), [0, 1, 0, 0], "{name}: {reviewed}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn a_similar_name_of_a_product_not_seen_is_not_said() {
    let token = admin().await;
    let t = tag();
    create(&token, "Product", json!({ "Name": format!("Caña {t}") })).await;
    let grants = [
        "tool.sellium-import:execute",
        "products:read",
        "products:create",
        "products.Name:edit",
    ];
    let person = setup_user::user_with(HOST, &token, &grants).await;
    let id = load_csv(&person.token, "Product", &format!("nombre\nCana {t}\n")).await;
    by_name(&person.token, &id).await;
    let reviewed = review(&person.token, &id).await;
    assert_eq!(figures(&reviewed), [0, 0, 0, 1], "{reviewed}");
    let said = messages(&reviewed);
    assert!(
        said[0].contains("nombre parecido que no podés ver"),
        "{reviewed}"
    );
    assert!(!said[0].contains("Caña"), "{reviewed}");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL"]
async fn ten_thousand_rows_are_looked_up_by_name_in_seconds() {
    let token = admin().await;
    let t = tag();
    let first = create(
        &token,
        "Product",
        json!({ "Name": format!("Grande {t} 0") }),
    )
    .await;
    let pool = sqlx::PgPool::connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO custom_object_records (id, tenant_id, object_id, data, owner_id) \
         SELECT gen_random_uuid(), tenant_id, object_id, \
                jsonb_build_object('Name', 'Grande ' || $2 || ' ' || g), owner_id \
         FROM custom_object_records, generate_series(1, 9999) g WHERE id = $1",
    )
    .bind(Uuid::parse_str(&first).unwrap())
    .bind(&t)
    .execute(&pool)
    .await
    .unwrap();
    let mut csv = String::from("nombre;precio\n");
    for g in 0..10_000 {
        csv.push_str(&format!("grande {t} {g};1\n"));
    }
    let id = load_csv(&token, "Product", &csv).await;
    let start = Instant::now();
    review(&token, &id).await;
    let without = start.elapsed();
    by_name(&token, &id).await;
    let start = Instant::now();
    let reviewed = review(&token, &id).await;
    let with = start.elapsed();
    // The one made by the form has its stock.
    for sql in [
        "DELETE FROM product_stock WHERE product_id IN (SELECT id FROM custom_object_records \
         WHERE data ->> 'Name' LIKE 'Grande ' || $1 || ' %')",
        "DELETE FROM custom_object_records WHERE data ->> 'Name' LIKE 'Grande ' || $1 || ' %'",
    ] {
        sqlx::query(sql).bind(&t).execute(&pool).await.unwrap();
    }
    println!("review of 10.000 rows: {without:?} without the names, {with:?} with them");
    assert_eq!(figures(&reviewed), [0, 10_000, 0, 0]);
    assert!(with.as_secs() < 30, "{with:?} ({without:?} without)");
}
