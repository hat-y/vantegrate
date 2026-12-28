//! Categories alone through VantiOS (sellium-any-excel S4): the same permissions, card, approval
//! and undo, and a sheet of something else does not pass for a list of them.

use super::*;

/// [`both`] with every column a sheet of categories and one of products can share.
fn wide() -> Vec<String> {
    let mut grants = both();
    for grant in [
        "categories.description:edit",
        "categories.displayOrder:edit",
        "products.longDescription:edit",
    ] {
        grants.push(grant.into());
    }
    grants
}

async fn count(tag: &str) -> i64 {
    sqlx::query_scalar(
        "SELECT count(*) FROM custom_object_records \
         WHERE deleted_at IS NULL AND data ->> 'Name' LIKE '%' || $1",
    )
    .bind(tag)
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

fn list(tag: &str) -> String {
    format!("Rubro,Descripción\nUno {tag},a\nDos {tag},b\nuno {tag},c\n")
}

fn load_id(card: &Value) -> String {
    let href = card["link"]["href"].as_str().expect("a link to the load");
    assert!(
        href.starts_with("/sellium/categories/import?load="),
        "{href}"
    );
    href.split("load=")
        .nth(1)
        .unwrap()
        .split('&')
        .next()
        .unwrap()
        .to_string()
}

fn ask() -> Value {
    json!({ "object": "Category" })
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn categories_are_proposed_saved_once_and_undone() {
    let (token, thread) = ready(&importer()).await;
    let tag = word("cats");
    attach(&token, &thread, "rubros.csv", list(&tag).as_bytes()).await;
    let t = propose(&token, &thread, ask()).await;
    let action = t.action.clone().unwrap_or_else(|| panic!("{}", t.told));
    assert_eq!(t.title, "Traer categorías desde un Excel");
    assert_eq!(t.card["subject"], "Categorías");
    assert_eq!(value(&t.card, "Nuevas"), Some("2".into()));
    assert_eq!(value(&t.card, "Filas que quedan afuera"), Some("1".into()));
    assert_eq!(value(&t.card, "Categorías que se crean"), None);
    assert!(!notices(&t.card).contains("código"), "{}", t.card);
    assert!(!t.told.contains("categorías por crear"), "{}", t.told);
    assert!(t.told.contains("repetido"), "{}", t.told);
    let load = load_id(&t.card);
    assert_eq!(count(&tag).await, 0);

    let done = confirm(&token, &action).await;
    done.assert_status(200);
    assert_eq!(
        done.body["resultSummary"],
        "Carga guardada: 2 nuevas y 0 actualizadas."
    );
    assert_eq!(count(&tag).await, 2);
    let said = last_message(&thread).await;
    assert!(said.contains("/sellium/categories/import?load="), "{said}");
    confirm(&token, &action).await;
    assert_eq!(count(&tag).await, 2);

    let mut grants = importer();
    grants.push("categories:delete".into());
    set_grants(&token, &grants).await;
    api(&token, &format!("{load}/undo"), None)
        .await
        .assert_status(200);
    assert_eq!(count(&tag).await, 0);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn each_permission_of_categories_is_needed_to_propose_and_to_confirm() {
    let (token, thread) = ready(&importer()).await;
    let tag = word("catperm");
    attach(&token, &thread, "rubros.csv", list(&tag).as_bytes()).await;
    let t = propose(&token, &thread, ask()).await;
    let action = t.action.clone().unwrap_or_else(|| panic!("{}", t.told));
    for missing in [
        OWN,
        SCREEN,
        "categories:read",
        "categories:create",
        "categories.Name:edit",
    ] {
        set_grants(&token, &without(missing)).await;
        let refused = confirm(&token, &action).await;
        assert_eq!(refused.status, 403, "{missing}: {}", refused.body);
        assert_eq!(pending_status(&action).await, "pending", "{missing}");
        let again = propose(&token, &thread, ask()).await;
        assert_eq!(again.action, None, "{missing}: {}", again.told);
        assert_eq!(count(&tag).await, 0, "{missing}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn categories_are_told_only_to_who_may_bring_them_and_only_of_their_sheets() {
    for (grants, told) in [
        (importer(), true),
        (without("categories:create"), false),
        (without("categories:read"), false),
    ] {
        let (token, thread) = ready(&grants).await;
        let tag = word("catout");
        let text = format!("Nombre,Descripción,Orden\nUno {tag},a,1\n");
        let count = stub::count();
        attach(&token, &thread, "rubros.csv", text.as_bytes()).await;
        let sent = requests_since(count);
        assert_eq!(
            sent.contains("Como categorías: campos Nombre"),
            told,
            "{grants:?}: {sent}"
        );
        assert!(!sent.contains(&format!("Uno {tag}")), "{sent}");
    }
    // A sheet of products or of customers is not told as one of categories too.
    let (token, thread) = ready(&wide()).await;
    let tag = word("catnot");
    for text in [
        format!("Nombre,SKU,Precio\nUno {tag},{tag}-1,10\n"),
        format!("Producto,Categoría\nUno {tag},Rubro {tag}\n"),
        format!("Nombre,CUIT,Correo\nUno {tag},{tag}77,{tag}@x.com\n"),
    ] {
        let count = stub::count();
        attach(&token, &thread, "otra.csv", text.as_bytes()).await;
        let sent = requests_since(count);
        assert!(!sent.contains("Como categorías"), "{text}: {sent}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_sheet_of_something_else_is_asked_about_before_loading_categories_and_the_reverse() {
    for (object, text, said) in [
        (
            "Category",
            "Nombre,SKU,Precio\nX {t},{t}-1,10\n",
            "parece de productos",
        ),
        (
            "Category",
            "Producto,Categoría\nX {t},Y {t}\n",
            "parece de productos",
        ),
        (
            "Category",
            "Nombre,CUIT,Correo\nX {t},{t}77,{t}@x.com\n",
            "parece de clientes",
        ),
        (
            "Category",
            "Razón social,CUIT,Correo,Rubro\nX {t},{t}77,{t}@x.com,Y {t}\n",
            "parece de clientes",
        ),
        (
            "Product",
            "Nombre,Descripción,Orden\nX {t},a,1\n",
            "parece de categorías",
        ),
        (
            "Customer",
            "Rubro,Descripción,Orden\nX {t},a,1\n",
            "parece de categorías",
        ),
    ] {
        let (token, thread) = ready(&wide()).await;
        let tag = word("catfit");
        let text = text.replace("{t}", &tag);
        attach(&token, &thread, "lista.csv", text.as_bytes()).await;
        let t = propose(&token, &thread, json!({ "object": object })).await;
        assert_eq!(t.action, None, "{text}: {}", t.told);
        assert!(t.told.contains(said), "{text}: {}", t.told);
        assert!(!t.told.contains(&tag), "{}", t.told);
    }
    // As many columns of each: what was asked is taken.
    for object in ["Category", "Product"] {
        let (token, thread) = ready(&wide()).await;
        let tag = word("cattie");
        let text = format!("Nombre,Descripción\nX {tag},a\n");
        attach(&token, &thread, "lista.csv", text.as_bytes()).await;
        let t = propose(&token, &thread, json!({ "object": object })).await;
        assert!(t.action.is_some(), "{object}: {}", t.told);
    }
    // Without an order, a name and a description may be of anything: customers are not stopped.
    let mut grants = wide();
    grants.push("customers:view_all".into());
    let (token, thread) = ready(&grants).await;
    let tag = word("catcust");
    let text = format!("Nombre,Detalle\nX {tag},a\n");
    attach(&token, &thread, "lista.csv", text.as_bytes()).await;
    let t = propose(&token, &thread, json!({ "object": "Customer" })).await;
    assert!(!t.told.contains("parece de"), "{}", t.told);
    assert!(t.action.is_some(), "{}", t.told);
    // Nor is a list of categories whose description this person may not write.
    let (token, thread) = ready(&both()).await;
    let tag = word("catdesc");
    let text = format!("Categoría,Descripción\nX {tag},a\n");
    attach(&token, &thread, "lista.csv", text.as_bytes()).await;
    let t = propose(&token, &thread, ask()).await;
    assert!(t.action.is_some(), "{}", t.told);
    // Who may not bring categories never hears of them.
    let (token, thread) = ready(&without("categories:read")).await;
    let tag = word("catnone");
    let text = format!("Nombre,Descripción,Orden\nX {tag},a,1\n");
    attach(&token, &thread, "lista.csv", text.as_bytes()).await;
    let t = propose(&token, &thread, json!({ "object": "Product" })).await;
    assert!(!t.told.contains("parece de categorías"), "{}", t.told);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_book_of_products_and_categories_takes_the_sheet_of_each() {
    let (token, thread) = ready(&wide()).await;
    let tag = word("catbook");
    let file = book(&[
        (
            "Rubros",
            vec![
                ["Nombre", "Descripción", "Orden"].map(String::from),
                [format!("Rubro {tag}"), "a".into(), "1".into()],
            ],
        ),
        (
            "Lista",
            vec![
                ["Nombre", "SKU", "Precio"].map(String::from),
                [format!("Uno {tag}"), format!("{tag}-1"), "10".into()],
            ],
        ),
    ]);
    attach(&token, &thread, "todo.xlsx", &file).await;
    for (object, sheet) in [("Category", "Rubros"), ("Product", "Lista")] {
        let t = propose(&token, &thread, json!({ "object": object })).await;
        assert!(t.action.is_some(), "{object}: {}", t.told);
        assert_eq!(value(&t.card, "Hoja"), Some(sheet.into()));
    }
    assert_eq!(waiting_cards(&thread).await, 2);
}
