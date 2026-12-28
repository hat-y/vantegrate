//! Categories alone from a file (sellium-any-excel S4): the existing one is the one of the same
//! name, the slug is the server's and undo leaves what was changed or is used.

use std::time::Instant;

use reqwest::Method;
use serde_json::{Map, Value, json};
use uuid::Uuid;

use crate::import::{IMPORTS, confirm, load_csv, review, undo, upload};
use crate::{HOST, admin, create, env, get, send, setup_user, tag};

const RECORDS: &str = "/api/v1/objects/Category/records";

fn figures(reviewed: &Value) -> [u64; 4] {
    ["new", "update", "skipped", "problems"].map(|k| reviewed["summary"][k].as_u64().unwrap())
}

fn message(reviewed: &Value, row: u64) -> String {
    let rows = reviewed["rows"].as_array().unwrap();
    let found = rows.iter().find(|r| r["row"] == row).unwrap();
    found["problems"][0]["message"]
        .as_str()
        .unwrap_or_default()
        .to_string()
}

/// The data of the live categories of a test, by name.
async fn categories(token: &str, t: &str) -> Vec<Map<String, Value>> {
    let res = get(&format!("{RECORDS}?q={t}&limit=100&sort=Name"), token).await;
    assert_eq!(res.status, 200, "{}", res.body);
    res.body["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["data"].as_object().unwrap().clone())
        .collect()
}

async fn named(token: &str, name: &str, t: &str) -> Map<String, Value> {
    let all = categories(token, t).await;
    let found = all.iter().find(|c| c["Name"] == name);
    found.unwrap_or_else(|| panic!("{name}: {all:?}")).clone()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn a_category_is_created_or_is_the_one_of_its_name_and_a_repeated_one_is_said() {
    let token = admin().await;
    let t = tag();
    create(
        &token,
        "Category",
        json!({ "Name": format!("Jardín {t}"), "description": "antes" }),
    )
    .await;
    create(&token, "Category", json!({ "Name": format!("Cana {t}") })).await;
    let csv = format!(
        "nombre;descripción;orden\nJARDIN  {t};después;2\nBaño {t};;\nbano {t};;\n\
         Baño  {t};;\nCaña {t};;\nNueva {t};una;\n"
    );
    let id = load_csv(&token, "Category", &csv).await;
    let body = get(&format!("{IMPORTS}/{id}"), &token).await.body;
    assert_eq!(body["object"], "Category");
    let fields: Vec<&Value> = body["columns"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| &c["field"])
        .collect();
    assert_eq!(fields, ["Name", "description", "displayOrder"], "{body}");
    assert!(!body["targets"].to_string().contains("slug"), "{body}");
    assert_eq!(body["matchByNameApplies"], Value::Null, "{body}");

    let reviewed = review(&token, &id).await;
    assert_eq!(figures(&reviewed), [2, 1, 0, 3], "{reviewed}");
    assert_eq!(reviewed["withoutCode"], Value::Null, "{reviewed}");
    // «bano» is like «Baño», which is not the same letter; the second «Baño» is repeated.
    assert!(message(&reviewed, 4).contains("fila 3"), "{reviewed}");
    assert!(message(&reviewed, 4).contains("parecido"), "{reviewed}");
    assert!(message(&reviewed, 5).contains("fila 3"), "{reviewed}");
    let similar = message(&reviewed, 6);
    assert!(
        similar.contains("categoría") && similar.contains(&format!("«Cana {t}»")),
        "{reviewed}"
    );

    let res = confirm(&token, &id, json!({ "leaveOutProblems": true })).await;
    assert_eq!(res.status, 200, "{}", res.body);
    let result = &res.body["result"];
    assert_eq!(
        (
            &result["created"],
            &result["updated"],
            &result["categoriesCreated"]
        ),
        (&json!(2), &json!(1), &json!(0)),
        "{result}"
    );
    // The name stays as it was written.
    let garden = named(&token, &format!("Jardín {t}"), &t).await;
    assert_eq!(garden["description"], "después");
    assert_eq!(garden["displayOrder"], 2);
    assert_eq!(categories(&token, &t).await.len(), 4);

    let listed = get(&format!("{IMPORTS}?object=Category"), &token).await;
    assert_eq!(listed.status, 200, "{}", listed.body);
    let ids: Vec<&Value> = listed.body["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| &i["id"])
        .collect();
    assert!(ids.contains(&&json!(id)), "{}", listed.body);

    let res = undo(&token, &id).await;
    assert_eq!(res.status, 200, "{}", res.body);
    assert_eq!(res.body["undo"]["deleted"], 2, "{}", res.body);
    assert_eq!(res.body["undo"]["restored"], 1, "{}", res.body);
    let garden = named(&token, &format!("Jardín {t}"), &t).await;
    assert_eq!(garden["description"], "antes");
    assert_eq!(categories(&token, &t).await.len(), 2);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn an_existing_category_can_be_left_and_one_in_the_bin_is_not_it() {
    let token = admin().await;
    let t = tag();
    create(&token, "Category", json!({ "Name": format!("Queda {t}") })).await;
    let gone = create(&token, "Category", json!({ "Name": format!("Ida {t}") })).await;
    let res = send(
        Method::POST,
        &format!("{RECORDS}/{gone}/delete"),
        &token,
        json!({}),
    )
    .await;
    assert!(res.status < 300, "{}", res.body);
    let csv = format!("categoria;detalle\nqueda {t};otra\nIda {t};vuelve\n");
    let id = load_csv(&token, "Category", &csv).await;
    let res = send(
        Method::PATCH,
        &format!("{IMPORTS}/{id}"),
        &token,
        json!({ "onExisting": "skip" }),
    )
    .await;
    assert_eq!(res.status, 200, "{}", res.body);
    let reviewed = review(&token, &id).await;
    assert_eq!(figures(&reviewed), [1, 0, 1, 0], "{reviewed}");
    let res = confirm(&token, &id, json!({})).await;
    assert_eq!(res.status, 200, "{}", res.body);
    let kept = named(&token, &format!("Queda {t}"), &t).await;
    assert_eq!(kept.get("description"), None, "{kept:?}");
    assert_eq!(categories(&token, &t).await.len(), 2);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn a_load_leaves_the_rows_the_form_leaves() {
    let token = admin().await;
    let t = tag();
    create(
        &token,
        "Category",
        json!({ "Name": format!("Formulario {t}") }),
    )
    .await;
    // Two names with one slug, as two forms would leave them.
    let csv = format!("nombre\nArchivo {t}\nLuz y Gas {t}\nLuz-y-Gas {t}\n");
    let id = load_csv(&token, "Category", &csv).await;
    let res = confirm(&token, &id, json!({})).await;
    assert_eq!(res.status, 200, "{}", res.body);
    let mut form = named(&token, &format!("Formulario {t}"), &t).await;
    let mut file = named(&token, &format!("Archivo {t}"), &t).await;
    assert_eq!(file["slug"], format!("archivo-{t}"), "{file:?}");
    for row in [&mut form, &mut file] {
        row.remove("Name");
        row.remove("slug");
    }
    assert_eq!(file, form);
    for name in [format!("Luz y Gas {t}"), format!("Luz-y-Gas {t}")] {
        let row = named(&token, &name, &t).await;
        assert_eq!(row["slug"], format!("luz-y-gas-{t}"), "{row:?}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn undo_leaves_and_says_a_category_that_changed_or_has_products() {
    let token = admin().await;
    let t = tag();
    let csv = format!("nombre\nUsada {t}\nCambiada {t}\nLibre {t}\nEn papelera {t}\n");
    let id = load_csv(&token, "Category", &csv).await;
    let res = confirm(&token, &id, json!({})).await;
    assert_eq!(res.status, 200, "{}", res.body);
    let res = get(&format!("{RECORDS}?q={t}&limit=100"), &token).await;
    let id_of = |name: &str| {
        let items = res.body["items"].as_array().unwrap();
        let wanted = format!("{name} {t}");
        let found = items.iter().find(|r| r["data"]["Name"] == wanted.as_str());
        found.unwrap()["id"].as_str().unwrap().to_string()
    };
    create(
        &token,
        "Product",
        json!({ "Name": format!("P {t}"), "familyId": id_of("Usada") }),
    )
    .await;
    let trashed = create(
        &token,
        "Product",
        json!({ "Name": format!("Q {t}"), "familyId": id_of("En papelera") }),
    )
    .await;
    let path = format!("/api/v1/objects/Product/records/{trashed}/delete");
    let gone = send(Method::POST, &path, &token, json!({})).await;
    assert!(gone.status < 300, "{}", gone.body);
    let path = format!("{RECORDS}/{}", id_of("Cambiada"));
    let changed = send(
        Method::PATCH,
        &path,
        &token,
        json!({ "data": { "description": "a mano" } }),
    )
    .await;
    assert_eq!(changed.status, 200, "{}", changed.body);

    let res = undo(&token, &id).await;
    assert_eq!(res.status, 200, "{}", res.body);
    let undone = &res.body["undo"];
    assert_eq!(undone["deleted"], 2, "{undone}");
    let left: Vec<(&str, &str)> = undone["leftAlone"]
        .as_array()
        .unwrap()
        .iter()
        .map(|l| (l["name"].as_str().unwrap(), l["reason"].as_str().unwrap()))
        .collect();
    let (used, edited) = (format!("Usada {t}"), format!("Cambiada {t}"));
    assert_eq!(
        left,
        [
            (used.as_str(), "Todavía tiene productos."),
            (edited.as_str(), "Se cambió después de la carga."),
        ]
    );
    assert_eq!(categories(&token, &t).await.len(), 2);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn categories_ask_the_import_and_their_own_permissions() {
    let token = admin().await;
    let t = tag();
    create(&token, "Category", json!({ "Name": format!("Ajena {t}") })).await;
    let full = [
        "tool.sellium-import:execute",
        "categories:read",
        "categories:view_all",
        "categories:create",
        "categories:edit",
        "categories.Name:edit",
        "categories.description:edit",
    ];
    let csv = format!("nombre;descripcion\nAjena {t};otra\nMia {t};\n");
    let without = |missing: &[&str]| -> Vec<&str> {
        full.iter()
            .copied()
            .filter(|g| !missing.contains(g))
            .collect()
    };
    for missing in [
        &["tool.sellium-import:execute"][..],
        &["categories:read", "categories:view_all"],
        &["categories:create", "categories:edit"],
    ] {
        let person = setup_user::user_with(HOST, &token, &without(missing)).await;
        let res = upload(&person.token, "Category", "c.csv", csv.as_bytes()).await;
        assert_eq!(res.status, 403, "{missing:?}: {}", res.body);
    }
    for (missing, said, expected) in [
        (
            "categories:create",
            "no tenés permiso para crear",
            [0, 1, 0, 1],
        ),
        (
            "categories:edit",
            "no tenés permiso para cambiarlo",
            [1, 0, 0, 1],
        ),
    ] {
        let mut grants = without(&[missing]);
        if missing == "categories:create" {
            // The one that exists is of somebody else.
            grants.push("categories:modify_all");
        }
        let person = setup_user::user_with(HOST, &token, &grants).await;
        let id = load_csv(&person.token, "Category", &csv).await;
        let reviewed = review(&person.token, &id).await;
        assert_eq!(figures(&reviewed), expected, "{missing}: {reviewed}");
        assert!(reviewed.to_string().contains(said), "{reviewed}");
    }
    // A field that cannot be written is not offered.
    let grants = without(&["categories.description:edit"]);
    let person = setup_user::user_with(HOST, &token, &grants).await;
    let id = load_csv(&person.token, "Category", &csv).await;
    let body = get(&format!("{IMPORTS}/{id}"), &person.token).await.body;
    assert!(
        !body["targets"].to_string().contains("description"),
        "{body}"
    );
    assert_eq!(categories(&token, &t).await.len(), 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn a_category_of_another_company_is_nobodys_here() {
    let token = admin().await;
    let t = tag();
    let base = env("TENANCY_BASE_URL");
    let base = base.trim_end_matches('/');
    let client = reqwest::Client::new();
    let theirs = async |path: &str, bearer: &str, body: Value| {
        let res = client
            .post(format!("{base}{path}"))
            .header("host", "globex.localhost")
            .bearer_auth(bearer)
            .json(&body)
            .send()
            .await
            .unwrap();
        (
            res.status().as_u16(),
            res.json::<Value>().await.unwrap_or_default(),
        )
    };
    let login = json!({ "email": env("CONTRACT_USERNAME"), "password": env("CONTRACT_PASSWORD") });
    let (_, session) = theirs("/api/v1/auth/login", "", login).await;
    let other = session["accessToken"].as_str().unwrap().to_string();
    let name = format!("Compartida {t}");
    let (status, made) = theirs(RECORDS, &other, json!({ "data": { "Name": name } })).await;
    assert_eq!(status, 201, "{made}");

    let id = load_csv(&token, "Category", &format!("nombre\n{name}\n")).await;
    assert_eq!(figures(&review(&token, &id).await), [1, 0, 0, 0]);
    let res = client
        .get(format!("{base}{IMPORTS}/{id}"))
        .header("host", "globex.localhost")
        .bearer_auth(&other)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status().as_u16(), 404);
    assert!(Uuid::parse_str(made["id"].as_str().unwrap()).is_ok());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn undo_takes_away_a_description_the_category_did_not_have() {
    let token = admin().await;
    let t = tag();
    create(&token, "Category", json!({ "Name": format!("Jardin {t}") })).await;
    let before = named(&token, &format!("Jardin {t}"), &t).await;
    let csv = format!("nombre;descripcion;orden\nJardin {t};Plantas;4\n");
    let id = load_csv(&token, "Category", &csv).await;
    let res = confirm(&token, &id, json!({})).await;
    assert_eq!(res.status, 200, "{}", res.body);
    let during = named(&token, &format!("Jardin {t}"), &t).await;
    assert_eq!(during["description"], "Plantas");
    let res = undo(&token, &id).await;
    assert_eq!(res.status, 200, "{}", res.body);
    assert_eq!(named(&token, &format!("Jardin {t}"), &t).await, before);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn an_order_that_is_not_one_is_a_problem_of_its_row() {
    let token = admin().await;
    let t = tag();
    let csv = format!("nombre;orden\nA {t};-1\nB {t};uno\nC {t};3\n");
    let id = load_csv(&token, "Category", &csv).await;
    let reviewed = review(&token, &id).await;
    assert_eq!(figures(&reviewed), [1, 0, 0, 2], "{reviewed}");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL"]
async fn ten_thousand_categories_beside_ten_thousand_products_are_undone_in_seconds() {
    let token = admin().await;
    let t = tag();
    let family = create(&token, "Category", json!({ "Name": format!("Otra {t}") })).await;
    let first = create(
        &token,
        "Product",
        json!({ "Name": format!("Mucho {t} 0"), "familyId": family }),
    )
    .await;
    let pool = sqlx::PgPool::connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO custom_object_records (id, tenant_id, object_id, data, owner_id) \
         SELECT gen_random_uuid(), tenant_id, object_id, \
                data || jsonb_build_object('Name', 'Mucho ' || $2 || ' ' || g), owner_id \
         FROM custom_object_records, generate_series(1, 9999) g WHERE id = $1",
    )
    .bind(Uuid::parse_str(&first).unwrap())
    .bind(&t)
    .execute(&pool)
    .await
    .unwrap();
    let mut csv = String::from("nombre\n");
    for g in 0..10_000 {
        csv.push_str(&format!("Rubro {t} {g}\n"));
    }
    let id = load_csv(&token, "Category", &csv).await;
    let start = Instant::now();
    let saved = confirm(&token, &id, json!({})).await;
    let saving = start.elapsed();
    let start = Instant::now();
    let undone = undo(&token, &id).await;
    let undoing = start.elapsed();
    for sql in [
        "DELETE FROM product_stock WHERE product_id IN (SELECT id FROM custom_object_records \
         WHERE data ->> 'Name' LIKE 'Mucho ' || $1 || ' %')",
        "DELETE FROM custom_object_records WHERE data ->> 'Name' LIKE 'Mucho ' || $1 || ' %'",
    ] {
        sqlx::query(sql).bind(&t).execute(&pool).await.unwrap();
    }
    println!("10.000 categories: saved in {saving:?}, undone in {undoing:?}");
    assert_eq!(saved.status, 200, "{}", saved.body);
    assert_eq!(undone.status, 200, "{}", undone.body);
    assert_eq!(
        undone.body["undo"]["deleted"], 10_000,
        "{}",
        undone.body["undo"]
    );
    assert!(undoing.as_secs() < 30, "{undoing:?}");
}
