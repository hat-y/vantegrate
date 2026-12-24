//! Order of the inbox (standard-record-header S8, S9, S11): amounts and confidence as numbers
//! with the sign they are shown with, the status by the life of the document, the supplier as
//! Spanish text, empty values last and pages that neither repeat nor skip rows.

use super::*;

/// One document of this test's set (all share `tag` as their number, which is what `q` finds).
/// `columns` is a SQL `SET` list applied on top of the seed; it only holds literals of the test.
async fn doc(tag: &str, status: &'static str, supplier: &str, columns: &str) -> Uuid {
    let mut seed = Seed::new(status).supplier(supplier);
    seed.number = tag.to_string();
    let (id, _) = insert_doc(ACME, &seed).await;
    if !columns.is_empty() {
        sqlx::query(&format!(
            "UPDATE arconte_documents SET {columns} WHERE id = $1"
        ))
        .bind(id)
        .execute(&sql().await)
        .await
        .unwrap();
    }
    id
}

/// A set tag that fits a document number.
fn tag() -> String {
    Uuid::now_v7().simple().to_string()[20..].to_string()
}

/// The ids of every page (two rows each) of the documents tagged `tag`, in order.
async fn walk(token: &str, tag: &str, sort: &str) -> Vec<Uuid> {
    let mut out = Vec::new();
    for page in 1..20 {
        let url = format!("{API}/documents?q={tag}&sort={sort}&pageSize=2&page={page}");
        let body = get(ACME, &url, token).await.ok(200);
        let docs = body["documents"].as_array().unwrap().clone();
        if docs.is_empty() {
            return out;
        }
        out.extend(
            docs.iter()
                .map(|d| d["id"].as_str().unwrap().parse::<Uuid>().unwrap()),
        );
    }
    panic!("the pages never ended");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_total_is_ordered_as_the_number_shown_and_a_credit_note_is_negative() {
    let t = admin(ACME).await;
    let tag = tag();
    let small = doc(&tag, "review", "a", "total_amount = 50000").await;
    let middle = doc(&tag, "review", "b", "total_amount = 401210").await;
    let big = doc(&tag, "review", "c", "total_amount = 501210").await;
    let credit = doc(
        &tag,
        "review",
        "d",
        "total_amount = 900000, document_type = 'NotaCredito'",
    )
    .await;
    let empty = doc(&tag, "review", "e", "total_amount = NULL").await;
    assert_eq!(
        walk(&t, &tag, "totalAmount:asc").await,
        [credit, small, middle, big, empty]
    );
    assert_eq!(
        walk(&t, &tag, "totalAmount:desc").await,
        [big, middle, small, credit, empty]
    );

    // Without the document type the credit note is shown unsigned, and is ordered so: the order
    // does not tell which document is one.
    let fields: Vec<(&str, &str)> = crate::arconte_fields::ARCONTE_FIELDS
        .iter()
        .filter(|f| **f != "documentType")
        .map(|f| (*f, "read"))
        .collect();
    let blind =
        crate::fls::user_with_fields(&["app.arconte:visible", "arconte_documents:read"], &fields)
            .await;
    assert_eq!(
        walk(&blind, &tag, "totalAmount:asc").await,
        [small, middle, big, credit, empty]
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_confidence_is_ordered_as_a_number() {
    let t = admin(ACME).await;
    let tag = tag();
    let hundred = doc(&tag, "review", "a", "confidence = 100").await;
    let nine = doc(&tag, "review", "b", "confidence = 9").await;
    let ninety = doc(&tag, "review", "c", "confidence = 90").await;
    let empty = doc(&tag, "review", "d", "confidence = NULL").await;
    assert_eq!(
        walk(&t, &tag, "confidence:asc").await,
        [nine, ninety, hundred, empty]
    );
    assert_eq!(
        walk(&t, &tag, "confidence:desc").await,
        [hundred, ninety, nine, empty]
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_status_follows_the_life_of_the_document() {
    let t = admin(ACME).await;
    let tag = tag();
    let mut life = Vec::new();
    for status in [
        "processing",
        "review",
        "validated",
        "approved",
        "exported",
        "error",
        "voided",
    ] {
        // A voided document needs its voiding data, so it is seeded in review and voided after.
        life.push(if status == "voided" {
            let voided = "status = 'voided', voided_at = now(), void_reason = 'orden', \
                voided_by = (SELECT id FROM users u WHERE u.tenant_id = arconte_documents.tenant_id \
                LIMIT 1)";
            doc(&tag, "review", status, voided).await
        } else {
            doc(&tag, status, status, "").await
        });
    }
    assert_eq!(walk(&t, &tag, "status:asc").await, life);
    life.reverse();
    assert_eq!(walk(&t, &tag, "status:desc").await, life);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_supplier_is_ordered_as_spanish_text_with_empty_names_last() {
    let t = admin(ACME).await;
    let tag = tag();
    let zorro = doc(&tag, "review", "Zorro", "").await;
    let arbol = doc(&tag, "review", "Árbol", "").await;
    let alce = doc(&tag, "review", "alce", "").await;
    let nube = doc(&tag, "review", "nube", "").await;
    let nandu = doc(&tag, "review", "ñandú", "").await;
    let oso = doc(&tag, "review", "Oso", "").await;
    let blank = doc(&tag, "review", "", "").await;
    let none = doc(&tag, "review", "x", "supplier_name = NULL").await;
    // Equal names and empty ones fall back to newest first.
    let twin = doc(&tag, "review", "alce", "").await;
    assert_eq!(
        walk(&t, &tag, "supplierName:asc").await,
        [twin, alce, arbol, nube, nandu, oso, zorro, none, blank]
    );
    assert_eq!(
        walk(&t, &tag, "supplierName:desc").await,
        [zorro, oso, nandu, nube, arbol, twin, alce, none, blank]
    );
}
