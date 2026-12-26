//! A second request about a load that is still being saved or undone is never told that nothing
//! was saved: it gets the first one's result, or that the load is still in the works.

use std::time::{Duration, Instant};

use reqwest::Method;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

use crate::import::{IMPORTS, load_csv};
use crate::{Res, admin, create, env, get, send, tag};

async fn pool() -> PgPool {
    sqlx::postgres::PgPoolOptions::new()
        .max_connections(2)
        .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap()
}

/// Holds the commit of whatever writes this load for `seconds`; returns the trigger's name.
async fn slow_commit(pool: &PgPool, load: &str, seconds: f32) -> String {
    let name = format!("slow_{}", Uuid::parse_str(load).unwrap().simple());
    sqlx::raw_sql(&format!(
        "CREATE FUNCTION {name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN \
           PERFORM pg_sleep({seconds}); RETURN NULL; END $$; \
         CREATE CONSTRAINT TRIGGER {name} AFTER UPDATE ON sellium_imports \
           DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.id = '{load}') \
           EXECUTE FUNCTION {name}();"
    ))
    .execute(pool)
    .await
    .unwrap();
    name
}

async fn release(pool: &PgPool, name: &str) {
    sqlx::raw_sql(&format!(
        "DROP TRIGGER {name} ON sellium_imports; DROP FUNCTION {name}();"
    ))
    .execute(pool)
    .await
    .unwrap();
}

/// A load of one new product.
async fn one_product(token: &str) -> (String, String) {
    let t = tag();
    let load = load_csv(token, "Product", &format!("sku;nombre\n{t}-1;{t} uno\n")).await;
    (load, t)
}

fn confirm(token: &str, load: &str) -> tokio::task::JoinHandle<Res> {
    let (token, path) = (token.to_string(), format!("{IMPORTS}/{load}/confirm"));
    tokio::spawn(async move {
        let body = json!({ "expectedNew": 1, "expectedUpdate": 0 });
        send(Method::POST, &path, &token, body).await
    })
}

fn undo(token: &str, load: &str) -> tokio::task::JoinHandle<Res> {
    let (token, path) = (token.to_string(), format!("{IMPORTS}/{load}/undo"));
    tokio::spawn(async move { send(Method::POST, &path, &token, json!({})).await })
}

/// Lets a request get to its commit.
async fn under_way() {
    tokio::time::sleep(Duration::from_millis(1_000)).await;
}

fn still_working(what: &str, res: &Res) {
    assert_eq!(
        (res.status, res.body["code"].as_str()),
        (409, Some("IMPORT_IN_PROGRESS")),
        "{what}: {}",
        res.body
    );
    let detail = res.body["detail"].as_str().unwrap();
    assert!(!detail.contains("No se"), "{detail}");
}

/// Every other request about the load, while it is being written.
async fn asked_meanwhile(token: &str, load: &str) {
    let at = Instant::now();
    let base = format!("{IMPORTS}/{load}");
    let read = get(&base, token).await;
    still_working("GET", &read);
    let review = get(&format!("{base}/review"), token).await;
    still_working("review", &review);
    let file = get(&format!("{base}/problems"), token).await;
    still_working("problems", &file);
    let setup = send(Method::PATCH, &base, token, json!({ "onExisting": "skip" })).await;
    still_working("PATCH", &setup);
    let row = send(
        Method::PATCH,
        &format!("{base}/rows/2"),
        token,
        json!({ "leftOut": true }),
    )
    .await;
    still_working("PATCH row", &row);
    assert!(at.elapsed() < Duration::from_secs(3), "{:?}", at.elapsed());
}

async fn products(token: &str, t: &str) -> usize {
    let res = get(&format!("/api/v1/objects/Product/records?q={t}"), token).await;
    res.body["items"].as_array().unwrap().len()
}

fn saved(res: &Res, status: &str) {
    assert_eq!(res.status, 200, "{}", res.body);
    assert_eq!(res.body["status"], status, "{}", res.body);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_second_confirm_of_a_load_being_saved_is_told_the_truth() {
    let (token, pool) = (admin().await, pool().await);
    let (load, t) = one_product(&token).await;
    let slow = slow_commit(&pool, &load, 12.0).await;
    let first = confirm(&token, &load);
    under_way().await;
    asked_meanwhile(&token, &load).await;
    let second = confirm(&token, &load).await.unwrap();
    still_working("second confirm", &second);
    let undone = undo(&token, &load).await.unwrap();
    still_working("undo", &undone);
    saved(&first.await.unwrap(), "saved");
    release(&pool, &slow).await;
    saved(&confirm(&token, &load).await.unwrap(), "saved");
    assert_eq!(products(&token, &t).await, 1);
}

/// A save that ends while the second request waits: it gets the saved result.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_second_confirm_waits_a_little_and_answers_the_saved_result() {
    let (token, pool) = (admin().await, pool().await);
    let (load, t) = one_product(&token).await;
    let slow = slow_commit(&pool, &load, 2.5).await;
    let first = confirm(&token, &load);
    under_way().await;
    let second = confirm(&token, &load).await.unwrap();
    saved(&second, "saved");
    assert_eq!(second.body["result"]["created"], 1);
    saved(&first.await.unwrap(), "saved");
    release(&pool, &slow).await;
    assert_eq!(products(&token, &t).await, 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_second_undo_of_a_load_being_undone_is_told_the_truth() {
    let (token, pool) = (admin().await, pool().await);
    let (load, t) = one_product(&token).await;
    saved(&confirm(&token, &load).await.unwrap(), "saved");
    let slow = slow_commit(&pool, &load, 12.0).await;
    let first = undo(&token, &load);
    under_way().await;
    still_working("GET", &get(&format!("{IMPORTS}/{load}"), &token).await);
    still_working("second undo", &undo(&token, &load).await.unwrap());
    still_working("confirm", &confirm(&token, &load).await.unwrap());
    saved(&first.await.unwrap(), "undone");
    release(&pool, &slow).await;
    let again = undo(&token, &load).await.unwrap();
    saved(&again, "undone");
    assert_eq!(again.body["undo"]["deleted"], 1);
    assert_eq!(products(&token, &t).await, 0);
}

/// The process dies in the middle of the commit: to the database its connection is gone.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_save_cut_at_the_commit_leaves_nothing_and_can_be_done_again() {
    let (token, pool) = (admin().await, pool().await);
    let (load, t) = one_product(&token).await;
    let slow = slow_commit(&pool, &load, 30.0).await;
    let first = confirm(&token, &load);
    let mut killed = false;
    for _ in 0..100 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        let ended: Vec<bool> = sqlx::query_scalar(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity \
             WHERE datname = current_database() AND wait_event = 'PgSleep' \
               AND pid <> pg_backend_pid()",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        if !ended.is_empty() {
            killed = true;
            break;
        }
    }
    assert!(killed, "the save never reached its commit");
    let cut = first.await.unwrap();
    assert_eq!(cut.body["code"], "IMPORT_UNCONFIRMED", "{}", cut.body);
    release(&pool, &slow).await;
    let read: Value = get(&format!("{IMPORTS}/{load}"), &token).await.body;
    assert_eq!(read["status"], "draft", "{read}");
    assert_eq!(products(&token, &t).await, 0);
    saved(&confirm(&token, &load).await.unwrap(), "saved");
    assert_eq!(products(&token, &t).await, 1);
}

/// A text field of Product that admits no repeated value: its key.
async fn unique_field(token: &str, t: &str) -> String {
    let object = get(
        "/api/v1/admin/custom-objects/objects/by-api-name/Product",
        token,
    )
    .await;
    assert_eq!(object.status, 200, "{}", object.body);
    let field = format!("Ref{t}");
    let body = json!({ "apiName": field, "label": format!("Ref {t}"), "kind": "text",
                       "isUnique": true, "isIndexed": true });
    let path = format!(
        "/api/v1/admin/custom-objects/objects/{}/fields",
        object.body["id"].as_str().unwrap()
    );
    let made = send(Method::POST, &path, token, body).await;
    assert_eq!(made.status, 201, "{}", made.body);
    field
}

async fn retire_field(pool: &PgPool, field: &str) {
    sqlx::query("UPDATE field_definitions SET is_active = false WHERE api_name = $1")
        .bind(field)
        .execute(pool)
        .await
        .unwrap();
}

/// Somebody took the value a record had before the load: that record stays as it is and is said,
/// and the rest of the load is taken back.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_unique_value_taken_since_the_load_does_not_stop_the_rest_of_its_undo() {
    let (token, pool) = (admin().await, pool().await);
    let t = tag();
    let field = unique_field(&token, &t).await;
    let product = |n: u8, value: &str| json!({ "Name": format!("{t} {n}"), "sku": format!("{t}-{n}"), field.clone(): value });
    create(&token, "Product", product(1, "A1")).await;
    let csv = format!("sku;nombre;Ref {t}\n{t}-1;{t} 1;B1\n{t}-2;{t} 2;C1\n");
    let load = load_csv(&token, "Product", &csv).await;
    let body = json!({ "expectedNew": 1, "expectedUpdate": 1 });
    let saved = send(
        Method::POST,
        &format!("{IMPORTS}/{load}/confirm"),
        &token,
        body,
    )
    .await;
    assert_eq!(saved.status, 200, "{}", saved.body);
    create(&token, "Product", product(3, "A1")).await;
    let undone = send(
        Method::POST,
        &format!("{IMPORTS}/{load}/undo"),
        &token,
        json!({}),
    )
    .await;
    retire_field(&pool, &field).await;
    assert_eq!(undone.status, 200, "{}", undone.body);
    let undo = &undone.body["undo"];
    assert_eq!(undo["deleted"], 1, "{}", undone.body);
    assert_eq!(undo["restored"], 0, "{}", undone.body);
    let left = undo["leftAlone"].as_array().unwrap();
    assert_eq!(left.len(), 1, "{}", undone.body);
    assert!(left[0].to_string().contains("Otro registro"), "{}", left[0]);
}

/// A field of the company that admits no repeated value.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_repeated_value_of_a_unique_field_is_a_problem_of_its_row_in_the_review() {
    let (token, pool) = (admin().await, pool().await);
    let t = tag();
    let field = unique_field(&token, &t).await;
    let key = field.clone();
    create(
        &token,
        "Product",
        json!({ "Name": format!("{t} dueño"), "sku": format!("{t}-1"), key.clone(): "A1" }),
    )
    .await;
    let csv = format!(
        "sku;nombre;Ref {t}\n{t}-1;{t} dueño;A1\n{t}-2;{t} b;A1\n{t}-3;{t} c;B2\n{t}-4;{t} d;B2\n"
    );
    let load = load_csv(&token, "Product", &csv).await;
    let res = get(&format!("{IMPORTS}/{load}/review"), &token).await;
    retire_field(&pool, &field).await;
    let rows = res.body["rows"].as_array().unwrap();
    let actions: Vec<&str> = rows.iter().map(|r| r["action"].as_str().unwrap()).collect();
    assert_eq!(
        actions,
        ["unchanged", "problem", "new", "problem"],
        "{}",
        res.body
    );
    for row in [1, 3] {
        let problem = &rows[row]["problems"][0];
        assert_eq!(problem["column"], format!("Ref {t}"));
        let message = problem["message"].as_str().unwrap();
        assert!(
            message.contains("repetido") || message.contains("Otro registro"),
            "{message}"
        );
    }
}
