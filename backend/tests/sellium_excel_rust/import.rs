//! S2-S6: a person's file is read, reviewed, corrected, saved whole or not at all, and undone.

use reqwest::Method;
use serde_json::{Value, json};

use crate::{
    HOST, Res, admin, call, create, env, get, raw_http, send, setup_user, sheet, tag, texts,
};

pub(crate) const IMPORTS: &str = "/api/v1/sellium/imports";

/// `object` and `file` as `multipart/form-data`: its content type and bytes.
pub(crate) fn upload_body(object: &str, name: &str, bytes: &[u8]) -> (String, Vec<u8>) {
    let mut body = Vec::new();
    body.extend_from_slice(
        format!(
            "--XyZ\r\nContent-Disposition: form-data; name=\"object\"\r\n\r\n{object}\r\n\
             --XyZ\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(bytes);
    body.extend_from_slice(b"\r\n--XyZ--\r\n");
    ("multipart/form-data; boundary=XyZ".to_string(), body)
}

pub(crate) async fn upload(token: &str, object: &str, name: &str, bytes: &[u8]) -> Res {
    let body = upload_body(object, name, bytes);
    call(Method::POST, IMPORTS, token, Some(body)).await
}

/// Uploads a CSV and returns the id of the load.
pub(crate) async fn load_csv(token: &str, object: &str, text: &str) -> String {
    let res = upload(token, object, "lista.csv", text.as_bytes()).await;
    assert_eq!(res.status, 201, "{}", res.body);
    res.body["id"].as_str().unwrap().to_string()
}

pub(crate) async fn review(token: &str, id: &str) -> Value {
    let res = get(&format!("{IMPORTS}/{id}/review?pageSize=200"), token).await;
    assert_eq!(res.status, 200, "{}", res.body);
    res.body
}

pub(crate) async fn confirm(token: &str, id: &str, extra: Value) -> Res {
    let summary = review(token, id).await["summary"].clone();
    let mut body = json!({ "expectedNew": summary["new"], "expectedUpdate": summary["update"] });
    for (k, v) in extra.as_object().unwrap() {
        body[k] = v.clone();
    }
    send(
        Method::POST,
        &format!("{IMPORTS}/{id}/confirm"),
        token,
        body,
    )
    .await
}

pub(crate) async fn undo(token: &str, id: &str) -> Res {
    send(
        Method::POST,
        &format!("{IMPORTS}/{id}/undo"),
        token,
        json!({}),
    )
    .await
}

/// The live records of an object whose text matches `q`, by name.
async fn records(token: &str, object: &str, q: &str) -> Vec<Value> {
    let path = format!("/api/v1/objects/{object}/records?q={q}&limit=100&sort=Name");
    let res = get(&path, token).await;
    assert_eq!(res.status, 200, "{}", res.body);
    res.body["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["data"].clone())
        .collect()
}

fn problem(row: &Value) -> (&str, &str, &str) {
    let p = &row["problems"][0];
    (
        p["column"].as_str().unwrap(),
        p["value"].as_str().unwrap(),
        p["message"].as_str().unwrap(),
    )
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn a_file_of_any_layout_is_reviewed_first_and_saved_once() {
    let token = admin().await;
    let t = tag();
    create(
        &token,
        "Product",
        json!({ "Name": format!("{t} viejo"), "sku": format!("{t}-1"), "priceCents": 100,
                "currency": "ARS", "brand": "Acme" }),
    )
    .await;
    // Titles on the second line, semicolons, Argentine numbers, an empty cell and a bad one.
    let csv = format!(
        "Lista de precios\nCódigo;Descripción;Precio de venta;Marca;Stock\n\
         {t}-1;{t} nuevo nombre;1.234,50;;\n\
         {t}-2;{t} dos;$ 10;Beta;3\n\
         {t}-3;{t} tres;doce;;\n"
    );
    let res = upload(&token, "Product", "lista.csv", csv.as_bytes()).await;
    assert_eq!(res.status, 201, "{}", res.body);
    let body = res.body;
    assert_eq!(body["headerRow"], 2);
    let fields: Vec<&Value> = body["columns"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| &c["field"])
        .collect();
    assert_eq!(fields, ["sku", "Name", "priceCents", "brand", "stock"]);
    assert_eq!(body["columns"][2]["samples"][0], "1.234,50");
    let id = body["id"].as_str().unwrap();

    let reviewed = review(&token, id).await;
    let summary = &reviewed["summary"];
    assert_eq!(
        (&summary["new"], &summary["update"], &summary["problems"]),
        (&json!(1), &json!(1), &json!(1)),
        "{reviewed}"
    );
    assert_eq!(reviewed["rows"][2]["row"], 5);
    let (column, value, message) = problem(&reviewed["rows"][2]);
    assert_eq!((column, value), ("Precio de venta", "doce"));
    assert!(message.contains("importe"), "{message}");
    // Nothing is saved by looking, nor while there are problems to decide about.
    assert_eq!(records(&token, "Product", &t).await.len(), 1);
    let res = confirm(&token, id, json!({})).await;
    assert_eq!(res.body["code"], "IMPORT_HAS_PROBLEMS", "{}", res.body);
    assert!(
        res.body["detail"]
            .as_str()
            .unwrap()
            .contains("No se guardó nada")
    );

    // Two clicks at once: one load. The second waits 3 s for the first and then says it is still
    // being saved, so on a slow machine it may get that; asked again, it answers what was saved.
    let extra = json!({ "leaveOutProblems": true, "expectedNew": 1, "expectedUpdate": 1 });
    let path = format!("{IMPORTS}/{id}/confirm");
    let (a, b) = tokio::join!(
        send(Method::POST, &path, &token, extra.clone()),
        send(Method::POST, &path, &token, extra.clone())
    );
    let later = send(Method::POST, &path, &token, extra.clone()).await;
    let (waited, saved): (Vec<&Res>, Vec<&Res>) = [&a, &b]
        .into_iter()
        .partition(|res| res.body["code"] == "IMPORT_IN_PROGRESS");
    assert!(waited.len() < 2, "nobody saved it: {}", a.body);
    for res in saved.into_iter().chain([&later]) {
        assert_eq!(res.status, 200, "{}", res.body);
        assert_eq!(res.body["status"], "saved");
        let result = &res.body["result"];
        assert_eq!(
            (&result["created"], &result["updated"], &result["leftOut"]),
            (&json!(1), &json!(1), &json!(1))
        );
    }
    let saved = records(&token, "Product", &t).await;
    assert_eq!(saved.len(), 2, "{saved:?}");
    let by_sku = |sku: &str| saved.iter().find(|r| r["sku"] == sku).unwrap().clone();
    let first = by_sku(&format!("{t}-1"));
    // The empty brand and stock erased nothing.
    assert_eq!(first["priceCents"], 123_450);
    assert_eq!(first["brand"], "Acme");
    assert_eq!(first["Name"], format!("{t} nuevo nombre"));
    assert_eq!(by_sku(&format!("{t}-2"))["stock"], 3);
    // The rows left out are still to be had.
    let file = get(&format!("{IMPORTS}/{id}/problems"), &token).await;
    assert_eq!(file.status, 200, "{}", file.body);
    let rows = sheet(&file.bytes);
    assert_eq!(texts(&rows[0])[5..], ["Fila", "Qué corregir"]);
    assert_eq!(texts(&rows[1])[2], "doce");
    assert_eq!(texts(&rows[1])[5], "5");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn a_row_is_corrected_or_left_out_and_existing_ones_can_be_left_alone() {
    let token = admin().await;
    let t = tag();
    create(
        &token,
        "Product",
        json!({ "Name": format!("{t} ya"), "sku": format!("{t}-1") }),
    )
    .await;
    let csv = format!(
        "sku,nombre,precio\n{t}-1,{t} otro,1\n{t}-2,,\"1,500.25\"\n{t}-2,{t} repetido,2.50\n"
    );
    let id = load_csv(&token, "Product", &csv).await;
    let res = send(
        Method::PATCH,
        &format!("{IMPORTS}/{id}"),
        &token,
        json!({ "onExisting": "skip" }),
    )
    .await;
    assert_eq!(res.status, 200, "{}", res.body);
    let summary = review(&token, &id).await["summary"].clone();
    assert_eq!(
        (&summary["skipped"], &summary["problems"]),
        (&json!(1), &json!(2)),
        "{summary}"
    );
    let row = |n: u32, body: Value| {
        let path = format!("{IMPORTS}/{id}/rows/{n}");
        let token = token.clone();
        async move { send(Method::PATCH, &path, &token, body).await }
    };
    let res = row(3, json!({ "values": { "Name": format!("{t} dos") } })).await;
    assert_eq!(res.status, 200, "{}", res.body);
    assert_eq!(res.body["rows"][0]["action"], "new", "{}", res.body);
    let res = row(4, json!({ "leftOut": true })).await;
    assert_eq!(res.body["rows"][0]["action"], "leftOut", "{}", res.body);
    let res = confirm(&token, &id, json!({})).await;
    assert_eq!(res.status, 200, "{}", res.body);
    let saved = records(&token, "Product", &t).await;
    let names: Vec<&str> = saved.iter().map(|r| r["Name"].as_str().unwrap()).collect();
    assert_eq!(names, [format!("{t} dos"), format!("{t} ya")]);
    assert_eq!(saved[0]["priceCents"], 150_025);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn a_new_category_is_created_on_confirmation_and_the_load_is_undone_whole() {
    let token = admin().await;
    let t = tag();
    let old = create(
        &token,
        "Product",
        json!({ "Name": format!("{t} a"), "sku": format!("{t}-1"), "priceCents": 100,
                "currency": "ARS" }),
    )
    .await;
    let touched = create(
        &token,
        "Product",
        json!({ "Name": format!("{t} b"), "sku": format!("{t}-2") }),
    )
    .await;
    let csv = format!(
        "sku;nombre;precio;rubro;marca\n{t}-1;;5;;Nueva\n{t}-2;;7;;\n\
         {t}-3;{t} c;9;Rubro {t};\n{t}-4;{t} d;9;Rubro {t};\n"
    );
    let id = load_csv(&token, "Product", &csv).await;
    let reviewed = review(&token, &id).await;
    assert_eq!(
        reviewed["newCategories"],
        json!([{ "name": format!("Rubro {t}"), "rows": 2 }]),
        "{reviewed}"
    );
    let res = confirm(&token, &id, json!({})).await;
    assert_eq!(res.body["code"], "IMPORT_NEW_CATEGORIES", "{}", res.body);
    assert_eq!(records(&token, "Category", &t).await.len(), 0);
    let res = confirm(&token, &id, json!({ "createCategories": true })).await;
    assert_eq!(res.status, 200, "{}", res.body);
    assert_eq!(res.body["result"]["categoriesCreated"], 1);
    assert_eq!(records(&token, "Category", &t).await.len(), 1);
    assert_eq!(records(&token, "Product", &t).await.len(), 4);

    // Changed after the load: the undo leaves it alone and says so.
    let res = send(
        Method::PATCH,
        &format!("/api/v1/objects/Product/records/{touched}"),
        &token,
        json!({ "data": { "brand": "A mano" } }),
    )
    .await;
    assert_eq!(res.status, 200, "{}", res.body);
    let res = undo(&token, &id).await;
    assert_eq!(res.status, 200, "{}", res.body);
    assert_eq!(res.body["status"], "undone");
    let done = &res.body["undo"];
    assert_eq!(
        (&done["deleted"], &done["restored"]),
        (&json!(3), &json!(1)),
        "{done}"
    );
    assert_eq!(done["leftAlone"].as_array().unwrap().len(), 1);
    assert_eq!(done["leftAlone"][0]["row"], 3);
    assert_eq!(records(&token, "Category", &t).await.len(), 0);
    let left = records(&token, "Product", &t).await;
    assert_eq!(left.len(), 2, "{left:?}");
    let res = get(&format!("/api/v1/objects/Product/records/{old}"), &token).await;
    assert_eq!(res.body["data"]["priceCents"], 100);
    assert_eq!(res.body["data"].get("brand"), None);
    assert_eq!(left[1]["priceCents"], 700);
    // Again: the same answer, nothing moves.
    let again = undo(&token, &id).await;
    assert_eq!(&again.body["undo"], done);
}

/// A failure half way, whatever its cause, saves nothing and keeps the file.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_cut_in_the_middle_saves_nothing_and_the_load_is_still_there() {
    let token = admin().await;
    let t = tag();
    let pool = sqlx::postgres::PgPoolOptions::new()
        .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap();
    let name = format!("boom_{t}");
    sqlx::raw_sql(&format!(
        "CREATE FUNCTION {name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN \
           IF NEW.data ->> 'Name' = '{t} tres' THEN RAISE 'boom'; END IF; RETURN NEW; END $$; \
         CREATE TRIGGER {name} BEFORE INSERT ON custom_object_records \
           FOR EACH ROW EXECUTE FUNCTION {name}();"
    ))
    .execute(&pool)
    .await
    .unwrap();
    let csv = format!("nombre;sku\n{t} uno;{t}-1\n{t} dos;{t}-2\n{t} tres;{t}-3\n");
    let id = load_csv(&token, "Product", &csv).await;
    let res = confirm(&token, &id, json!({})).await;
    sqlx::raw_sql(&format!(
        "DROP TRIGGER {name} ON custom_object_records; DROP FUNCTION {name}();"
    ))
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(res.status, 500, "{}", res.body);
    assert_eq!(res.body["code"], "IMPORT_NOT_SAVED", "{}", res.body);
    assert!(
        res.body["detail"]
            .as_str()
            .unwrap()
            .contains("No se guardó nada")
    );
    assert_eq!(records(&token, "Product", &t).await.len(), 0);
    assert_eq!(review(&token, &id).await["summary"]["new"], 3);
    let res = confirm(&token, &id, json!({})).await;
    assert_eq!(res.body["result"]["created"], 3, "{}", res.body);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn customers_are_found_by_identification_else_by_email_and_figures_are_checked_again() {
    let token = admin().await;
    let t = tag();
    let digits: String = t.bytes().map(|b| char::from(b'0' + b % 10)).collect();
    create(
        &token,
        "Customer",
        json!({ "Name": format!("{t} cuit"), "identificacion": format!("20-{digits}-9") }),
    )
    .await;
    create(
        &token,
        "Customer",
        json!({ "Name": format!("{t} mail"), "email": format!("{t}@ejemplo.com"),
                "phone": "111" }),
    )
    .await;
    // Windows-1252, tabs.
    let text = format!(
        "Razón social\tCUIT\tEmail\tTeléfono\tCondición IVA\n\
         {t} Cambiado\t20{digits}9\t\t\tRI\n\
         {t} mail\t\t{}@EJEMPLO.com\t222\t\n\
         {t} Nuevo Ñandú\t\tno-es-correo\t\t\n",
        t.to_uppercase()
    );
    let (bytes, _, _) = encoding_rs::WINDOWS_1252.encode(&text);
    let res = upload(&token, "Customer", "clientes.txt", &bytes).await;
    assert_eq!(res.status, 201, "{}", res.body);
    let id = res.body["id"].as_str().unwrap().to_string();
    let reviewed = review(&token, &id).await;
    let actions: Vec<&Value> = reviewed["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| &r["action"])
        .collect();
    assert_eq!(actions, ["update", "update", "problem"], "{reviewed}");
    assert!(problem(&reviewed["rows"][2]).2.contains("correo"));
    let res = send(
        Method::PATCH,
        &format!("{IMPORTS}/{id}/rows/4"),
        &token,
        json!({ "values": { "email": null } }),
    )
    .await;
    assert_eq!(res.body["rows"][0]["action"], "new", "{}", res.body);
    // What the person saw is what is saved.
    let res = send(
        Method::POST,
        &format!("{IMPORTS}/{id}/confirm"),
        &token,
        json!({ "expectedNew": 0, "expectedUpdate": 2 }),
    )
    .await;
    assert_eq!(res.body["code"], "IMPORT_REVIEW_CHANGED", "{}", res.body);
    let res = confirm(&token, &id, json!({})).await;
    assert_eq!(res.status, 200, "{}", res.body);
    let saved = records(&token, "Customer", &t).await;
    assert_eq!(saved.len(), 3, "{saved:?}");
    let changed = saved
        .iter()
        .find(|c| c["Name"] == format!("{t} Cambiado"))
        .unwrap();
    assert_eq!(changed["vatCondition"], "Responsable inscripto");
    assert!(saved.iter().any(|c| c["phone"] == "222"));
    assert!(
        saved
            .iter()
            .any(|c| c["Name"] == format!("{t} Nuevo Ñandú"))
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn bringing_in_needs_its_grant_and_the_permissions_of_the_form() {
    let token = admin().await;
    let t = tag();
    create(
        &token,
        "Product",
        json!({ "Name": format!("{t} a"), "sku": format!("{t}-1"), "stock": 1 }),
    )
    .await;
    let base = [
        "products:read",
        "products:edit",
        "products:view_all",
        "products:modify_all",
        "products.Name:edit",
        "products.sku:edit",
        "products.stock:edit",
    ];
    let without = setup_user::user_with(HOST, &token, &base).await;
    let res = upload(&without.token, "Product", "a.csv", b"sku;nombre\n1;a\n").await;
    assert_eq!(res.status, 403, "{}", res.body);
    assert!(
        res.body["detail"]
            .as_str()
            .unwrap()
            .contains("No se guardó nada")
    );

    let mut grants = base.to_vec();
    grants.push("tool.sellium-import:execute");
    let with = setup_user::user_with(HOST, &token, &grants).await;
    let csv = format!("sku;nombre;stock;precio\n{t}-1;;5;9\n{t}-2;{t} b;;\n");
    let id = load_csv(&with.token, "Product", &csv).await;
    // The price is not theirs to write: the column is not recognised.
    let res = get(&format!("{IMPORTS}/{id}"), &with.token).await;
    assert_eq!(res.body["columns"][3]["field"], Value::Null, "{}", res.body);
    let reviewed = review(&with.token, &id).await;
    assert!(
        problem(&reviewed["rows"][0]).2.contains("Ajustar stock"),
        "{reviewed}"
    );
    assert!(
        problem(&reviewed["rows"][1]).2.contains("no tenés permiso"),
        "{reviewed}"
    );
    // Another person's load does not exist.
    let res = get(&format!("{IMPORTS}/{id}"), &token).await;
    assert_eq!(
        (res.status, res.body["code"].as_str()),
        (404, Some("IMPORT_NOT_FOUND"))
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn a_file_that_cannot_be_taken_says_why_and_what_to_do() {
    let token = admin().await;
    let big = vec![b'a'; 10 * 1024 * 1024 + 1];
    let many = format!("sku;nombre\n{}", "1;a\n".repeat(10_001));
    for (bytes, status, code) in [
        (big.as_slice(), 413, "FILE_TOO_LARGE"),
        (b"PK\x03\x04nada".as_slice(), 422, "FILE_UNREADABLE"),
        (b"".as_slice(), 422, "FILE_EMPTY"),
    ] {
        let res = upload(&token, "Product", "a.xlsx", bytes).await;
        assert_eq!(
            (res.status, res.body["code"].as_str()),
            (status, Some(code)),
            "{}",
            res.body
        );
    }
    // Refused by its declared size, unread: sending the bytes would race with the server closing.
    let res = raw_http::exchange(
        format!(
            "POST {IMPORTS} HTTP/1.1\r\nHost: {HOST}\r\nAuthorization: Bearer {token}\r\n\
             Content-Type: multipart/form-data; boundary=XyZ\r\nContent-Length: {}\r\n\
             Connection: close\r\n\r\n",
            11 * 1024 * 1024
        )
        .as_bytes(),
    )
    .await;
    assert_eq!(
        (res.status, res.json()["code"].as_str()),
        (413, Some("PAYLOAD_TOO_LARGE")),
        "{}",
        res.text()
    );
    let id = load_csv(&token, "Product", &many).await;
    let res = get(&format!("{IMPORTS}/{id}/review"), &token).await;
    assert_eq!(res.body["code"], "SHEET_TOO_LARGE", "{}", res.body);
}
