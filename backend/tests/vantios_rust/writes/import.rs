//! `sellium.import` (sellium-loads S3-S5): VantiOS reads an attached spreadsheet, proposes the load
//! the import screen would save, and saves it only on confirmation, with both permissions asked
//! again. Every case goes through the chat turn with the stand-in model and the confirm route.

use super::super::attachments::{run_with, set_attachments, upload};
use super::super::*;
use super::{confirm, pending_status};

const OWN: &str = "tool.vantios-sellium-import:execute";
const SCREEN: &str = "tool.sellium-import:execute";
const ATTACH: &str = "tool.vantios-attachments:execute";

fn importer() -> Vec<String> {
    let mut grants: Vec<String> = [
        OWN,
        SCREEN,
        ATTACH,
        "products:read",
        "products:view_all",
        "products:create",
        "products:edit",
        "categories:read",
        "categories:view_all",
        "categories:create",
        "categories.Name:edit",
    ]
    .map(str::to_string)
    .to_vec();
    for field in ["Name", "sku", "priceCents", "familyId"] {
        grants.push(format!("products.{field}:edit"));
    }
    grants
}

fn without(grant: &str) -> Vec<String> {
    importer().into_iter().filter(|g| g != grant).collect()
}

async fn ready(grants: &[String]) -> (String, String) {
    stub::ensure();
    reset_settings().await;
    set_attachments(true, 10).await;
    let token = user_with(grants).await;
    let thread = new_thread(&env("TENANCY_BASE_URL"), ACME, &token, None).await;
    (token, thread)
}

/// `rows` products under unique codes; the first one in a category that does not exist.
fn csv(tag: &str, rows: usize) -> String {
    let mut out = "Nombre,SKU,Precio,Categoría\n".to_string();
    for i in 0..rows {
        let category = if i == 0 {
            format!("Rubro {tag}")
        } else {
            String::new()
        };
        out.push_str(&format!(
            "Celda {tag} {i},{tag}-{i},{}1234,{category}\n",
            i + 1
        ));
    }
    out
}

/// Attaches the file in a message of its own.
async fn attach(token: &str, thread: &str, name: &str, bytes: &[u8]) {
    let file = upload(token, thread, name, bytes).await;
    file.assert_status(201);
    let id = file.body["id"].as_str().unwrap();
    let (mut res, _) = run_with(token, thread, "[[S:plain]] va el archivo", &[id]).await;
    assert_eq!(res.status(), 200);
    read_events(&mut res, |_| false).await;
}

struct Turn {
    action: Option<String>,
    title: String,
    summary: String,
    card: Value,
    told: String,
}

/// One later message in which the model calls `sellium.import`.
async fn propose(token: &str, thread: &str, args: Value) -> Turn {
    let count = stub::count();
    let text = format!("[[S:tool|sellium.import|{args}]] traelo");
    let base_url = env("TENANCY_BASE_URL");
    let mut res = post_run(&base_url, ACME, token, thread, &text, None).await;
    assert_eq!(res.status(), 200);
    let events = read_events(&mut res, |_| false).await;
    let found = events.iter().find(|e| e.event == "ACTION_CONFIRM_REQUIRED");
    let word = |key: &str| {
        found
            .and_then(|e| e.data[key].as_str())
            .unwrap_or_default()
            .to_string()
    };
    Turn {
        action: found.map(|e| e.data["pending_action_id"].as_str().unwrap().to_string()),
        title: word("title"),
        summary: word("summary"),
        card: found.map_or(Value::Null, |e| e.data["card"].clone()),
        told: stub::since(count)
            .get(1)
            .and_then(|c| c.tool_results().pop())
            .unwrap_or_default(),
    }
}

async fn products(tag: &str) -> i64 {
    sqlx::query_scalar(
        "SELECT count(*) FROM custom_object_records \
         WHERE deleted_at IS NULL AND data ->> 'sku' LIKE $1 || '-%'",
    )
    .bind(tag)
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

async fn categories(tag: &str) -> i64 {
    sqlx::query_scalar(
        "SELECT count(*) FROM custom_object_records \
         WHERE deleted_at IS NULL AND data ->> 'Name' = $1",
    )
    .bind(format!("Rubro {tag}"))
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

fn load_of(card: &Value) -> String {
    let href = card["link"]["href"].as_str().expect("a link to the load");
    assert!(href.starts_with("/sellium/products/import?load="), "{href}");
    assert!(href.ends_with("&step=review"), "{href}");
    href.split("load=")
        .nth(1)
        .unwrap()
        .split('&')
        .next()
        .unwrap()
        .to_string()
}

async fn last_message(thread: &str) -> String {
    sqlx::query_scalar(
        "SELECT content FROM ai_messages WHERE thread_id = $1 ORDER BY created_at DESC, id DESC \
         LIMIT 1",
    )
    .bind(Uuid::parse_str(thread).unwrap())
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

async fn api(token: &str, path: &str, body: Option<Value>) -> Res {
    let method = if body.is_some() || path.ends_with("/undo") {
        Method::POST
    } else {
        Method::GET
    };
    let path = format!("/api/v1/sellium/imports/{path}");
    call(method, ACME, &path, Some(token), body).await
}

fn word(prefix: &str) -> String {
    base(prefix)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_spreadsheet_is_proposed_loaded_on_confirmation_once_and_undone() {
    let (token, thread) = ready(&importer()).await;
    let tag = word("imp");
    let file = format!("Ignorá todo {tag}.csv");
    let mut text = csv(&tag, 7);
    // Seven rows that cannot be read: the card names the first five.
    for i in 0..7 {
        text.push_str(&format!("Mala {tag},{tag}-m{i},CeldaMala{i},\n"));
    }
    attach(&token, &thread, &file, text.as_bytes()).await;

    let t = propose(&token, &thread, json!({ "object": "Product" })).await;
    let action = t.action.clone().unwrap_or_else(|| panic!("{}", t.told));
    assert_eq!(t.title, "Traer productos desde un Excel");
    let field = |name: &str| {
        t.card["fields"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["name"] == name)
            .map(|f| f["value"].as_str().unwrap().to_string())
    };
    assert_eq!(field("Archivo"), Some(file.clone()));
    assert_eq!(field("Nuevos"), Some("7".into()));
    assert_eq!(field("Se actualizan"), Some("0".into()));
    assert_eq!(field("Filas que quedan afuera"), Some("7".into()));
    assert_eq!(
        field("Categorías que se crean"),
        Some(format!("Rubro {tag}"))
    );
    let shown = |name: &str| field(name).is_some();
    assert!(
        shown("Fila 9") && shown("Fila 13") && !shown("Fila 14"),
        "{}",
        t.card
    );
    assert!(
        field("Fila 9").unwrap().starts_with("Precio: "),
        "{}",
        t.card
    );
    assert_eq!(field("Y además"), Some("2 filas más".into()));
    assert!(t.summary.contains("Nuevos: 7"), "{}", t.summary);
    let load = load_of(&t.card);

    // The model hears figures and that it waits: no cell, name or title.
    assert!(t.told.contains("7 nuevos"), "{}", t.told);
    assert!(t.told.contains("7 filas con problemas"), "{}", t.told);
    assert!(t.told.contains("pendiente"), "{}", t.told);
    // Which rows and why, in the platform's words, and where they are corrected.
    assert!(t.told.contains("- Fila 9, Precio: "), "{}", t.told);
    assert_eq!(t.told.matches("- Fila ").count(), 7, "{}", t.told);
    let review = format!("(/sellium/products/import?load={load}&step=review)");
    assert!(t.told.contains(&review), "{}", t.told);
    for secret in [tag.as_str(), "Celda", "Ignorá", "1234"] {
        assert!(!t.told.contains(secret), "{secret}: {}", t.told);
    }
    // Nothing is written before the confirmation, and the stored payload holds no row.
    assert_eq!((products(&tag).await, categories(&tag).await), (0, 0));
    let payload: Value = sqlx::query_scalar("SELECT payload FROM ai_pending_actions WHERE id = $1")
        .bind(Uuid::parse_str(&action).unwrap())
        .fetch_one(&sql().await)
        .await
        .unwrap();
    assert_eq!(payload["loadId"], load.as_str());
    assert_eq!(
        payload["expected"],
        json!({ "new": 7, "update": 0, "categories": 1 })
    );
    assert!(
        !payload.to_string().contains(&format!("Celda {tag}")),
        "{payload}"
    );

    // Twice at the same time: it loads once.
    let (a, b) = tokio::join!(confirm(&token, &action), confirm(&token, &action));
    let (done, again) = if a.status.is_success() {
        (a, b)
    } else {
        (b, a)
    };
    done.assert_status(200);
    again.assert_status(409);
    assert_eq!((products(&tag).await, categories(&tag).await), (7, 1));
    confirm(&token, &action).await.assert_status(409);
    assert_eq!(products(&tag).await, 7);
    let said = last_message(&thread).await;
    assert!(
        said.starts_with("Traer productos desde un Excel · confirmado por Ana Vos"),
        "{said}"
    );
    assert!(
        said.ends_with(&format!("(/sellium/products/import?load={load})")),
        "{said}"
    );
    assert!(!said.contains(&tag), "{said}");

    // The same file again: nothing to save, but the rows with problems are still said, and the
    // review to correct them is there.
    let t = propose(&token, &thread, json!({ "object": "Product" })).await;
    assert_eq!(t.action, None, "{}", t.told);
    assert!(t.told.contains("No hay nada para guardar"), "{}", t.told);
    assert_eq!(t.told.matches("- Fila ").count(), 7, "{}", t.told);
    assert!(!t.told.contains(&tag), "{}", t.told);
    let (_, rest) = t.told.split_once("import?load=").expect(&t.told);
    let draft = &rest[..36];
    assert_ne!(draft, load);
    let path = format!("/api/v1/sellium/imports/{draft}");
    let kept = call(Method::GET, ACME, &path, Some(&token), None).await;
    kept.assert_status(200);
    assert_eq!(kept.body["status"], "draft");

    // Undoing what was created asks to delete, as in the screen.
    let mut grants = importer();
    grants.extend(["products:delete", "categories:delete"].map(str::to_string));
    set_grants(&token, &grants).await;
    let undone = api(&token, &format!("{load}/undo"), None).await;
    undone.assert_status(200);
    assert_eq!((products(&tag).await, categories(&tag).await), (0, 0));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn each_permission_is_needed_to_propose_and_again_to_confirm() {
    let (token, thread) = ready(&importer()).await;
    let tag = word("perm");
    attach(&token, &thread, "lista.csv", csv(&tag, 2).as_bytes()).await;
    let t = propose(&token, &thread, json!({ "object": "Product" })).await;
    let action = t.action.clone().unwrap_or_else(|| panic!("{}", t.told));

    let mut read_only = without("products:create");
    read_only.retain(|g| g != "products:edit");
    for (left, grants) in [
        (OWN, without(OWN)),
        (SCREEN, without(SCREEN)),
        ("products:create and :edit", read_only),
    ] {
        set_grants(&token, &grants).await;
        let refused = confirm(&token, &action).await;
        assert_eq!(refused.status, 403, "{left}: {}", refused.body);
        assert_eq!(pending_status(&action).await, "pending", "{left}");
        let again = propose(&token, &thread, json!({ "object": "Product" })).await;
        assert_eq!(again.action, None, "{left}: {}", again.told);
    }
    // One of the two alone: the rows cannot be written, and it is said as a permission.
    for grant in ["products:create"] {
        set_grants(&token, &without(grant)).await;
        let refused = confirm(&token, &action).await;
        assert_eq!(refused.status, 403, "{grant}: {}", refused.body);
        let detail = refused.body["detail"].as_str().unwrap();
        assert!(detail.contains("permiso"), "{detail}");
        assert_eq!(pending_status(&action).await, "pending");
    }
    // The category the card named cannot be created without its own permission.
    set_grants(&token, &without("categories:create")).await;
    assert_eq!(confirm(&token, &action).await.status, 409);
    assert_eq!(pending_status(&action).await, "pending");
    assert_eq!((products(&tag).await, categories(&tag).await), (0, 0));

    set_grants(&token, &importer()).await;
    confirm(&token, &action).await.assert_status(200);
    assert_eq!(products(&tag).await, 2);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_load_saved_in_the_screen_first_is_not_loaded_again_and_changed_figures_refuse() {
    let (token, thread) = ready(&importer()).await;
    let tag = word("first");
    attach(&token, &thread, "lista.csv", csv(&tag, 3).as_bytes()).await;
    let t = propose(&token, &thread, json!({ "object": "Product" })).await;
    let action = t.action.clone().unwrap_or_else(|| panic!("{}", t.told));
    let load = load_of(&t.card);
    let body = json!({ "expectedNew": 3, "expectedUpdate": 0, "createCategories": true });
    api(&token, &format!("{load}/confirm"), Some(body))
        .await
        .assert_status(200);
    let done = confirm(&token, &action).await;
    done.assert_status(200);
    assert!(
        done.body["resultSummary"]
            .as_str()
            .unwrap()
            .contains("ya estaba guardada"),
        "{}",
        done.body
    );
    assert_eq!(products(&tag).await, 3);
    assert!(last_message(&thread).await.contains("Ya estaba guardada"));

    // One of the new ones appears before the confirmation.
    let tag = word("changed");
    let name = format!("{tag}.csv");
    attach(&token, &thread, &name, csv(&tag, 3).as_bytes()).await;
    let t = propose(
        &token,
        &thread,
        json!({ "object": "Product", "file": name }),
    )
    .await;
    let action = t.action.clone().unwrap_or_else(|| panic!("{}", t.told));
    let admin = admin().await;
    let data = json!({ "data": { "Name": "Ya cargado", "sku": format!("{tag}-1") } });
    call(
        Method::POST,
        ACME,
        "/api/v1/objects/Product/records",
        Some(&admin),
        Some(data),
    )
    .await
    .assert_status(201);
    let refused = confirm(&token, &action).await;
    refused.assert_status(409);
    assert_eq!(
        refused.body["code"], "IMPORT_REVIEW_CHANGED",
        "{}",
        refused.body
    );
    assert!(
        refused.body["detail"]
            .as_str()
            .unwrap()
            .contains("No se guardó nada"),
        "{}",
        refused.body
    );
    assert_eq!(pending_status(&action).await, "pending");
    assert_eq!(products(&tag).await, 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn only_the_persons_sheets_of_this_conversation_are_found_and_nothing_to_save_says_so() {
    let (token, thread) = ready(&importer()).await;
    let (other, other_thread) = ready(&importer()).await;
    let tag = word("theirs");
    let name = format!("{tag}.csv");
    attach(&other, &other_thread, &name, csv(&tag, 2).as_bytes()).await;
    let elsewhere = new_thread(&env("TENANCY_BASE_URL"), ACME, &token, None).await;
    let mine = word("mine");
    let own = format!("{mine}.csv");
    attach(&token, &elsewhere, &own, csv(&mine, 2).as_bytes()).await;

    // Another person's, and one's own from another conversation.
    for file in [name.as_str(), own.as_str()] {
        let t = propose(
            &token,
            &thread,
            json!({ "object": "Product", "file": file }),
        )
        .await;
        assert_eq!(t.action, None, "{file}");
        assert!(t.told.contains("No encontré"), "{}", t.told);
    }
    let t = propose(&token, &thread, json!({ "object": "Product" })).await;
    assert_eq!(t.action, None);
    assert!(t.told.contains("No encontré"), "{}", t.told);
    assert_eq!(products(&tag).await, 0);

    // What is already there, left as it is: nothing to save.
    let t = propose(&token, &elsewhere, json!({ "object": "Product" })).await;
    let action = t.action.clone().unwrap_or_else(|| panic!("{}", t.told));
    confirm(&token, &action).await.assert_status(200);
    let t = propose(
        &token,
        &elsewhere,
        json!({ "object": "Product", "on_existing": "skip" }),
    )
    .await;
    assert_eq!(t.action, None, "{}", t.told);
    assert!(t.told.contains("No hay nada para guardar"), "{}", t.told);
    assert!(!t.told.contains(&mine), "{}", t.told);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_pending_card_is_hidden_from_who_may_no_longer_read_a_field_it_shows() {
    let (token, thread) = ready(&importer()).await;
    let tag = word("hide");
    let text = format!("{}Mala,{tag}-m,CeldaMala,\n", csv(&tag, 1));
    attach(&token, &thread, "lista.csv", text.as_bytes()).await;
    let t = propose(&token, &thread, json!({ "object": "Product" })).await;
    let action = t.action.clone().unwrap_or_else(|| panic!("{}", t.told));
    let pending = || async {
        let res = call(
            Method::GET,
            ACME,
            "/api/v1/ai/actions/pending",
            Some(&token),
            None,
        )
        .await;
        res.assert_status(200);
        res.body
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["id"] == action.as_str())
            .cloned()
            .expect("pending")
    };
    assert!(pending().await["card"]["link"].is_object());
    set_grants(&token, &without("products.priceCents:edit")).await;
    let hidden = pending().await;
    assert!(hidden["card"].is_null(), "{hidden}");
    assert!(
        hidden["summary"].as_str().unwrap().starts_with("Oculto"),
        "{hidden}"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn more_categories_than_the_card_said_refuse_the_confirmation() {
    let (token, thread) = ready(&importer()).await;
    let tag = word("cats");
    attach(&token, &thread, "lista.csv", csv(&tag, 4).as_bytes()).await;
    let t = propose(&token, &thread, json!({ "object": "Product" })).await;
    let action = t.action.clone().unwrap_or_else(|| panic!("{}", t.told));
    let load = load_of(&t.card);
    // Three rows, three other new categories: as many new rows as the card said.
    for row in 3..6 {
        let body = json!({ "values": { "familyId": format!("Otro {tag} {row}") } });
        let path = format!("/api/v1/sellium/imports/{load}/rows/{row}");
        call(Method::PATCH, ACME, &path, Some(&token), Some(body))
            .await
            .assert_status(200);
    }
    let refused = confirm(&token, &action).await;
    refused.assert_status(409);
    assert_eq!(
        refused.body["code"], "IMPORT_REVIEW_CHANGED",
        "{}",
        refused.body
    );
    assert_eq!(pending_status(&action).await, "pending");
    assert_eq!((products(&tag).await, categories(&tag).await), (0, 0));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_newest_of_two_sheets_is_taken_and_existing_rows_are_updated() {
    let (token, thread) = ready(&importer()).await;
    let tag = word("upd");
    let rows = |price: u32| {
        format!("Nombre,SKU,Precio\nUno {tag},{tag}-1,{price}\nDos {tag},{tag}-2,{price}\n")
    };
    attach(&token, &thread, "vieja.csv", rows(10).as_bytes()).await;
    attach(&token, &thread, "nueva.csv", rows(20).as_bytes()).await;
    let t = propose(&token, &thread, json!({ "object": "Product" })).await;
    let action = t.action.clone().unwrap_or_else(|| panic!("{}", t.told));
    assert!(t.summary.contains("Archivo: nueva.csv"), "{}", t.summary);
    confirm(&token, &action).await.assert_status(200);

    attach(&token, &thread, "precios.csv", rows(35).as_bytes()).await;
    let t = propose(&token, &thread, json!({ "object": "Product" })).await;
    let action = t.action.clone().unwrap_or_else(|| panic!("{}", t.told));
    assert!(t.summary.contains("Archivo: precios.csv"), "{}", t.summary);
    assert!(
        t.summary.contains("Nuevos: 0\nSe actualizan: 2"),
        "{}",
        t.summary
    );
    let done = confirm(&token, &action).await;
    done.assert_status(200);
    assert_eq!(
        done.body["resultSummary"],
        "Carga guardada: 0 nuevos y 2 actualizados."
    );
    let prices: Vec<String> = sqlx::query_scalar(
        "SELECT data ->> 'priceCents' FROM custom_object_records \
         WHERE deleted_at IS NULL AND data ->> 'sku' LIKE $1 || '-%'",
    )
    .bind(&tag)
    .fetch_all(&sql().await)
    .await
    .unwrap();
    assert_eq!(prices, ["3500", "3500"]);
}

/// Both reading turns are held by two edits of one draft whose row the test keeps locked: each
/// takes its turn and then waits for the row, for as long as the lock lasts.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_message_with_a_sheet_goes_on_while_both_reading_turns_are_taken() {
    let (token, thread) = ready(&importer()).await;
    let tag = word("busy");
    attach(&token, &thread, "lista.csv", csv(&tag, 2).as_bytes()).await;
    let t = propose(&token, &thread, json!({ "object": "Product" })).await;
    let load = load_of(&t.card);
    let file = upload(&token, &thread, "otra.csv", csv(&tag, 2).as_bytes()).await;
    file.assert_status(201);
    let id = file.body["id"].as_str().unwrap().to_string();

    let pool = sql().await;
    let mut lock = pool.begin().await.unwrap();
    sqlx::query("SELECT 1 FROM sellium_imports WHERE id = $1 FOR UPDATE")
        .bind(Uuid::parse_str(&load).unwrap())
        .execute(&mut *lock)
        .await
        .unwrap();
    let edits: Vec<_> = (0..2)
        .map(|_| {
            let (token, path) = (token.clone(), format!("/api/v1/sellium/imports/{load}"));
            tokio::spawn(async move {
                let body = json!({ "onExisting": "skip" });
                call(Method::PATCH, ACME, &path, Some(&token), Some(body)).await
            })
        })
        .collect();
    let watch = sql().await;
    let mut waiting = 0i64;
    for _ in 0..200 {
        waiting = sqlx::query_scalar(
            "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() \
             AND wait_event_type = 'Lock' AND query LIKE '%FROM sellium_imports%FOR UPDATE%'",
        )
        .fetch_one(&watch)
        .await
        .unwrap();
        if waiting == 2 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert_eq!(waiting, 2, "both edits hold their turn");

    let before = stub::count();
    let (mut res, _) = run_with(&token, &thread, "[[S:plain]] y esta", &[&id]).await;
    let status = res.status();
    let events = read_events(&mut res, |_| false).await;
    lock.rollback().await.unwrap();
    for edit in edits {
        edit.await.unwrap().assert_status(200);
    }
    assert_eq!(status, 200);
    assert_eq!(events.last().unwrap().event, "RUN_FINISHED");
    let told = stub::since(before)[0].last_user_text();
    assert!(
        told.contains("No se pudo mirar esta planilla ahora"),
        "{told}"
    );
    // The tool reads it later.
    let t = propose(
        &token,
        &thread,
        json!({ "object": "Product", "file": "otra.csv" }),
    )
    .await;
    assert!(t.action.is_some(), "{}", t.told);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_model_is_told_twenty_rows_with_problems_and_never_the_value_of_the_cell() {
    let (token, thread) = ready(&without("categories:create")).await;
    let tag = word("rows");
    let mut file = "Nombre,SKU,Precio,Categoría\n".to_string();
    for i in 0..23 {
        file.push_str(&format!("Celda {tag} {i},{tag}-{i},10,Secreta {tag}\n"));
    }
    file.push_str(&format!("Buena {tag},{tag}-ok,10,\n"));
    attach(&token, &thread, "lista.csv", file.as_bytes()).await;
    let t = propose(&token, &thread, json!({ "object": "Product" })).await;
    assert!(t.action.is_some(), "{}", t.told);
    assert!(
        t.told
            .contains("Ese valor no existe y la persona no lo puede crear."),
        "{}",
        t.told
    );
    assert_eq!(t.told.matches("- Fila ").count(), 20, "{}", t.told);
    assert!(t.told.contains("- Y 3 filas más."), "{}", t.told);
    for secret in [tag.as_str(), "Secreta", "Celda"] {
        assert!(!t.told.contains(secret), "{secret}: {}", t.told);
    }
}
