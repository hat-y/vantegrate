//! While a large load is saved or undone, everybody else keeps working: no 500, little waiting,
//! and the SKU stays unique.

use std::time::{Duration, Instant};

use reqwest::Method;
use serde_json::{Value, json};

use crate::import::{IMPORTS, load_csv, review};
use crate::{Res, admin, call, create, get, send, tag};

/// The longest anybody else may take while a load is written. The aim is 2 s; the rest is the
/// slack of a debug build on a loaded runner.
const BOUND: Duration = Duration::from_secs(5);
const ROWS: usize = 8_000;

async fn timed(method: Method, path: &str, token: &str, body: Value) -> (Res, Duration) {
    let at = Instant::now();
    let res = send(method, path, token, body).await;
    (res, at.elapsed())
}

fn check(what: &str, res: &Res, took: Duration) {
    assert!(res.status < 500, "{what}: {} {}", res.status, res.body);
    assert!(took < BOUND, "{what} took {took:?}");
}

/// Another company, which shares only the server and its connections.
const OTHER: &str = "globex.localhost";

/// One request of the other company's administrator: `(status, body)`.
async fn elsewhere(path: &str, token: &str, body: Option<Value>) -> (u16, Value) {
    let url = format!(
        "{}{path}",
        crate::env("TENANCY_BASE_URL").trim_end_matches('/')
    );
    let client = reqwest::Client::new();
    let request = match &body {
        Some(body) => client.post(url).json(body),
        None => client.get(url),
    };
    let res = request
        .header("host", OTHER)
        .bearer_auth(token)
        .send()
        .await
        .unwrap();
    let status = res.status().as_u16();
    (status, res.json().await.unwrap_or(Value::Null))
}

/// Creates, edits, orders and lists until `save` ends.
async fn work_beside(token: &str, t: &str, save: &tokio::task::JoinHandle<Res>) {
    let customer = create(token, "Customer", json!({ "Name": format!("{t} cliente") })).await;
    let edited = create(
        token,
        "Product",
        json!({ "Name": format!("{t} ajeno"), "sku": format!("{t}-AJ"), "priceCents": 100,
                "stock": 5 }),
    )
    .await;
    let login = json!({ "email": crate::env("CONTRACT_USERNAME"),
                        "password": crate::env("CONTRACT_PASSWORD") });
    let (_, session) = elsewhere("/api/v1/auth/login", "", Some(login)).await;
    let other = session["accessToken"].as_str().unwrap().to_string();
    let mut round = 0;
    while !save.is_finished() || round < 1 {
        let creates = (0..10).map(|i| {
            let (token, t) = (token.to_string(), t.to_string());
            tokio::spawn(async move {
                timed(
                    Method::POST,
                    "/api/v1/objects/Product/records",
                    &token,
                    json!({ "data": { "Name": format!("{t} extra"),
                                      "sku": format!("{t}-X{round}-{i}") } }),
                )
                .await
            })
        });
        let creates: Vec<_> = creates.collect();
        let edit_path = format!("/api/v1/objects/Product/records/{edited}");
        let (edit, order, list) = tokio::join!(
            timed(
                Method::PATCH,
                &edit_path,
                token,
                json!({ "data": { "priceCents": 200 + round } })
            ),
            timed(
                Method::POST,
                "/api/v1/objects/Order/records",
                token,
                json!({ "data": { "customerId": customer },
                        "items": [{ "productId": edited, "qty": 1 }] })
            ),
            timed(
                Method::GET,
                "/api/v1/objects/Customer/records?limit=5",
                token,
                Value::Null
            ),
        );
        for (what, (res, took)) in [("edit", &edit), ("order", &order), ("list", &list)] {
            check(what, res, *took);
        }
        let at = Instant::now();
        let (status, body) =
            elsewhere("/api/v1/objects/Customer/records?limit=5", &other, None).await;
        assert!(status < 500, "other company: {status} {body}");
        assert!(
            at.elapsed() < BOUND,
            "other company took {:?}",
            at.elapsed()
        );
        for handle in creates {
            let (res, took) = handle.await.unwrap();
            check("create", &res, took);
        }
        round += 1;
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

fn save(token: &str, path: String, body: Value) -> tokio::task::JoinHandle<Res> {
    let token = token.to_string();
    tokio::spawn(async move { send(Method::POST, &path, &token, body).await })
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn everybody_else_keeps_working_while_eight_thousand_rows_are_saved_and_undone() {
    let token = admin().await;
    let t = tag();
    let mut csv = String::from("sku;nombre;precio;stock\n");
    for i in 0..ROWS {
        csv.push_str(&format!("{t}-{i};{t} fila {i};{};{}\n", i % 90 + 1, i % 7));
    }
    let id = load_csv(&token, "Product", &csv).await;
    assert_eq!(review(&token, &id).await["summary"]["new"], ROWS);
    let saving = save(
        &token,
        format!("{IMPORTS}/{id}/confirm"),
        json!({ "expectedNew": ROWS, "expectedUpdate": 0 }),
    );
    tokio::time::sleep(Duration::from_millis(300)).await;
    work_beside(&token, &t, &saving).await;
    let res = saving.await.unwrap();
    assert_eq!(res.status, 200, "{}", res.body);
    assert_eq!(res.body["result"]["created"], ROWS);

    let t2 = tag();
    let undoing = save(&token, format!("{IMPORTS}/{id}/undo"), json!({}));
    tokio::time::sleep(Duration::from_millis(300)).await;
    work_beside(&token, &t2, &undoing).await;
    let res = undoing.await.unwrap();
    assert_eq!(res.status, 200, "{}", res.body);
    assert_eq!(res.body["undo"]["deleted"], ROWS);
}

/// Somebody takes one of the file's codes while it is being saved: one of the two is told, and
/// the code ends with one product.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn a_code_taken_during_the_save_ends_with_one_product() {
    let token = admin().await;
    let t = tag();
    let mut csv = String::from("sku;nombre\n");
    for i in 0..2_000 {
        csv.push_str(&format!("{t}-{i};{t} fila {i}\n"));
    }
    let id = load_csv(&token, "Product", &csv).await;
    let saving = save(
        &token,
        format!("{IMPORTS}/{id}/confirm"),
        json!({ "expectedNew": 2000, "expectedUpdate": 0 }),
    );
    let mut answers = Vec::new();
    for i in [1999, 1000, 0, 1500, 500] {
        let (res, took) = timed(
            Method::POST,
            "/api/v1/objects/Product/records",
            &token,
            json!({ "data": { "Name": format!("{t} mano"), "sku": format!("{t}-{i}") } }),
        )
        .await;
        check("create", &res, took);
        answers.push(res.status);
    }
    let saved = saving.await.unwrap();
    assert!(saved.status < 500, "{}", saved.body);
    if saved.status == 200 {
        assert!(answers.iter().all(|s| *s != 201), "{answers:?}");
    }
    for i in [1999, 1000, 0, 1500, 500] {
        let path = format!("/api/v1/objects/Product/records?filter%5Bsku%5D={t}-{i}");
        let res = get(&path, &token).await;
        assert!(
            res.body["items"].as_array().unwrap().len() <= 1,
            "{}",
            res.body
        );
    }
}

/// A file whose few bytes unpack to hundreds of megabytes of text.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn a_small_file_that_repeats_one_long_text_is_refused_at_once() {
    let token = admin().await;
    let mut book = rust_xlsxwriter::Workbook::new();
    let sheet = book.add_worksheet();
    let long = "x".repeat(5_000);
    for row in 0..1_000 {
        for col in 0..100 {
            sheet.write_string(row, col, &long).unwrap();
        }
    }
    let bytes = book.save_to_buffer().unwrap();
    assert!(bytes.len() < 1024 * 1024);
    let body = crate::import::upload_body("Product", "a.xlsx", &bytes);
    let at = Instant::now();
    let res = call(Method::POST, IMPORTS, &token, Some(body)).await;
    assert_eq!(
        (res.status, res.body["code"].as_str()),
        (413, Some("FILE_TOO_LARGE")),
        "{}",
        res.body
    );
    assert!(at.elapsed() < BOUND, "{:?}", at.elapsed());
}

/// Whoever meets a row a load is after waits little and is told to try again, never a generic
/// error; the load itself gives up and saves nothing.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_row_held_by_another_write_answers_busy_in_spanish() {
    let token = admin().await;
    let t = tag();
    let id = create(
        &token,
        "Product",
        json!({ "Name": format!("{t} p"), "sku": format!("{t}-1") }),
    )
    .await;
    let load = load_csv(&token, "Product", &format!("sku;marca\n{t}-1;Nueva\n")).await;
    let pool = sqlx::postgres::PgPoolOptions::new()
        .connect(&crate::env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap();
    let mut held = pool.begin().await.unwrap();
    sqlx::query("SELECT 1 FROM custom_object_records WHERE id = $1::uuid FOR UPDATE")
        .bind(&id)
        .execute(&mut *held)
        .await
        .unwrap();
    // The load waits for the row for a few seconds: meanwhile somebody edits it.
    let saving = save(
        &token,
        format!("{IMPORTS}/{load}/confirm"),
        json!({ "expectedNew": 0, "expectedUpdate": 1 }),
    );
    tokio::time::sleep(Duration::from_millis(700)).await;
    let path = format!("/api/v1/objects/Product/records/{id}");
    let body = json!({ "data": { "brand": "x" } });
    let (res, took) = timed(Method::PATCH, &path, &token, body.clone()).await;
    let saved = saving.await.unwrap();
    held.rollback().await.unwrap();
    for res in [&res, &saved] {
        assert_eq!(
            (res.status, res.body["code"].as_str()),
            (503, Some("BUSY")),
            "{}",
            res.body
        );
        assert!(
            res.body["detail"]
                .as_str()
                .unwrap()
                .contains("Probá de nuevo")
        );
    }
    assert!(took < BOUND, "{took:?}");
    assert_eq!(review(&token, &load).await["summary"]["update"], 1);
    let res = send(Method::PATCH, &path, &token, body).await;
    assert_eq!(res.status, 200, "{}", res.body);
}
